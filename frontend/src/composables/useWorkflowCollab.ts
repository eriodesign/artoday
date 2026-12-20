import { useEffect, useRef, useState } from 'react'
import { useAuthStore } from '@/stores/auth'
import { useWorkflowRunStore } from '@/stores/workflowRun'
import { collabWsUrl, socketProtocols } from '@/lib/collabWs'
import type { NodeRunStatus } from '@/types/workflow'

const RETRY_MAX = 3
const RETRY_BASE_MS = 800
const PING_MS = 25_000

interface WfNodeUpdate {
  type: 'wf_node_update'
  run_id: string
  node_key: string
  status: NodeRunStatus
  output?: any
  error_text?: string | null
  started_at?: string | null
  finished_at?: string | null
  duration_ms?: number | null
}

interface WfRunUpdate {
  type: 'wf_run_update'
  run_id: string
  status: 'queued' | 'running' | 'success' | 'partial_failed' | 'failed' | 'canceled'
  error_text?: string | null
  started_at?: string | null
  finished_at?: string | null
}

type WfEvent = WfNodeUpdate | WfRunUpdate | { type: string; [k: string]: any }

/**
 * Subscribe to `workflow:{runId}` on the collaboration WebSocket. Patches
 * `useWorkflowRunStore` incrementally as events arrive. Returns the connection
 * state so the editor can fall back to polling if WS never opens.
 *
 * `runId === null` means no subscription — used to tear down when the page
 * leaves run mode.
 */
export function useWorkflowCollab(runId: string | null) {
  const [connected, setConnected] = useState(false)
  const wsRef = useRef<WebSocket | null>(null)
  const retryRef = useRef(0)
  const closedByUsRef = useRef(false)
  const user = useAuthStore((s) => s.user)

  useEffect(() => {
    if (runId == null) {
      closedByUsRef.current = true
      wsRef.current?.close()
      wsRef.current = null
      setConnected(false)
      return
    }

    let cancelled = false
    let pingTimer: number | null = null
    let retryTimer: number | null = null

    function connect() {
      if (cancelled) return
      closedByUsRef.current = false
      const url = `${collabWsUrl()}?room=workflow:${runId}`
      let ws: WebSocket
      try {
        ws = new WebSocket(url, socketProtocols())
      } catch {
        // Bad URL or browser blocks it — leave polling fallback in charge
        return
      }
      wsRef.current = ws

      ws.onopen = () => {
        if (cancelled) return
        setConnected(true)
        retryRef.current = 0
        pingTimer = window.setInterval(() => {
          try { ws.send(JSON.stringify({ type: 'ping' })) } catch { /* noop */ }
        }, PING_MS)
      }

      ws.onmessage = (msg) => {
        if (cancelled) return
        let evt: WfEvent | null = null
        try { evt = JSON.parse(msg.data as string) } catch { return }
        if (!evt || typeof evt.type !== 'string') return
        applyEvent(evt)
      }

      ws.onerror = () => { /* details surface via onclose */ }

      ws.onclose = () => {
        setConnected(false)
        if (pingTimer != null) { window.clearInterval(pingTimer); pingTimer = null }
        if (cancelled || closedByUsRef.current) return
        // Backoff retry — gives up after RETRY_MAX so polling can take over
        if (retryRef.current >= RETRY_MAX) return
        retryRef.current += 1
        retryTimer = window.setTimeout(connect, RETRY_BASE_MS * 2 ** (retryRef.current - 1))
      }
    }

    connect()

    return () => {
      cancelled = true
      closedByUsRef.current = true
      if (pingTimer != null) window.clearInterval(pingTimer)
      if (retryTimer != null) window.clearTimeout(retryTimer)
      wsRef.current?.close()
      wsRef.current = null
    }
  }, [runId, user?.id])

  return { connected }
}

function applyEvent(evt: WfEvent) {
  const store = useWorkflowRunStore.getState()
  if (evt.type === 'wf_node_update') {
    const e = evt as WfNodeUpdate
    store.patchNode(e.node_key, {
      run_id: e.run_id,
      node_key: e.node_key,
      status: e.status,
      output_json: e.output ?? null,
      error_text: e.error_text ?? null,
      started_at: e.started_at ?? null,
      finished_at: e.finished_at ?? null,
      duration_ms: e.duration_ms ?? null,
    })
  } else if (evt.type === 'wf_run_update') {
    const e = evt as WfRunUpdate
    store.patchRun({
      status: e.status,
      error_text: e.error_text ?? null,
      started_at: e.started_at ?? null,
      finished_at: e.finished_at ?? null,
    })
  }
  // room.joined / peer.join / peer.leave / pong — informational, no-op
}
