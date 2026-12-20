import { useCallback, useEffect, useRef } from 'react'
import { waitForRun, type FlowProgress, type FlowRun } from '@/api/flows'
import { teamRequest, useTeam } from '@/api/work'

type Event =
  | { kind: 'snapshot'; run: FlowRun }
  | { kind: 'progress'; index: number; progress: FlowProgress }
  | { kind: 'refresh' | 'heartbeat' }

// A GET snapshot can already contain a delta that arrived while it was
// being assembled. Only replace a live attempt, never a persisted result.
function merge(run: FlowRun, index: number, next: FlowProgress) {
  const item = run.items.find(row => row.index === index)
  const attempt = next.attempt ?? 1
  if (!item || !['queued', 'running'].includes(item.status) || !run.nodes.some(n => n.ref === next.ref)
    || item.steps?.some(s => s.ref === next.ref && s.attempt >= attempt)) return run
  const active = new Map(item.active_steps?.map(p => [p.ref, p]))
  const prev = active.get(next.ref)
  if (prev && ((prev.attempt ?? 1) > attempt || (prev.attempt ?? 1) === attempt && prev.updated_at && next.updated_at
    && (prev.updated_at === next.updated_at || Date.parse(prev.updated_at) > Date.parse(next.updated_at)))) return run
  active.set(next.ref, next)
  const steps = run.nodes.map(n => active.get(n.ref)).filter((p): p is FlowProgress => !!p)
  // Only the latest draft belongs in the UI, not one log entry per token.
  const events = item.progress_events ?? []
  const changed = !prev || prev.attempt !== next.attempt || prev.text !== next.text || prev.pct !== next.pct || prev.pct_source !== next.pct_source
  const { draft_script, ...event } = next
  const updated = {
    ...item,
    status: 'running' as const,
    active_steps: steps,
    progress: steps[0],
    progress_events: changed ? [...events.slice(-63), event] : events,
  }
  return { ...run, items: run.items.map(row => row === item ? updated : row) }
}

// The first message is always the same authorised snapshot as a normal GET.
// A durable step, including a review gate, closes the stream with "refresh".
// Reopening the GET then retrieves signed output files and reapplies access.
export async function readViralStream(response: Response, id: string, signal: AbortSignal,
  publish: (run: FlowRun) => void, pulse: () => void) {
  const reader = response.body!.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let run: FlowRun | undefined
  try {
    while (true) {
      const { done, value } = await reader.read()
      signal.throwIfAborted()
      if (done) throw Error('stream closed')
      pulse()
      buffer += decoder.decode(value, { stream: true })
      const blocks = buffer.split(/\r?\n\r?\n/)
      buffer = blocks.pop() ?? ''
      for (const block of blocks) {
        signal.throwIfAborted()
        const data = block.split(/\r?\n/).find(line => line.startsWith('data:'))
        if (!data) continue
        const event = JSON.parse(data.slice(5)) as Event
        if (event.kind === 'snapshot') {
          run = event.run
          if (run.id !== id || run.app_id !== 'viral-video' || run.own_run === false) throw Error('unmatched run')
          publish(run)
        } else if (run && event.kind === 'progress') {
          const updated = merge(run, event.index, event.progress)
          if (updated !== run) publish(updated)
          run = updated
        } else if (run && event.kind === 'refresh') return
      }
    }
  } finally {
    void reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}

function delay(signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer)
      reject(signal.reason)
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort)
      resolve()
    }, 1800)
    signal.addEventListener('abort', abort, { once: true })
  })
}

async function requestUpdate(id: string, team: string, signal: AbortSignal, publish?: (run: FlowRun) => void) {
  const timeout = new AbortController()
  const connection = AbortSignal.any([signal, timeout.signal])
  const expire = () => timeout.abort()
  let watchdog = setTimeout(expire, 15_000)
  const pulse = () => {
    clearTimeout(watchdog)
    watchdog = setTimeout(expire, 15_000)
  }
  try {
    const base = import.meta.env.VITE_API_BASE || '/api'
    const token = localStorage.getItem('creator.token')
    const response = await fetch(base + '/flow-runs/' + encodeURIComponent(id), {
      headers: {
        Accept: 'text/event-stream',
        ...teamRequest(team).headers,
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
      },
      signal: connection, cache: 'no-store',
    })
    if (!response.ok || !response.body) throw Error('stream unavailable')
    if (response.headers.get('content-type')?.includes('text/event-stream')) {
      await readViralStream(response, id, connection, snap => publish?.(snap), pulse)
      return
    }
    const body = await response.json()
    if (body.code !== 0 || body.data?.id !== id) throw Error('missing flow snapshot')
    return body.data as FlowRun
  } finally {
    clearTimeout(watchdog)
    timeout.abort()
  }
}

// One transport at a time. Queued, shared and older-server responses are
// plain JSON. Network failures or buffering proxies switch to normal polling.
export function useViralStream(): typeof waitForRun {
  const { team, uid } = useTeam()
  const current = useRef<AbortController | null>(null)
  useEffect(() => () => current.current?.abort(), [team, uid])
  return useCallback(async (id, parent, publish) => {
    parent.throwIfAborted()
    current.current?.abort()
    const controller = new AbortController()
    current.current = controller
    const { signal } = controller
    const notify = (run: FlowRun) => {
      if (!signal.aborted && current.current === controller) publish?.(run)
    }
    const abort = () => controller.abort()
    parent.addEventListener('abort', abort, { once: true })
    try {
      if (typeof ReadableStream === 'undefined' || typeof TextDecoder === 'undefined' || !AbortSignal.any) {
        return await waitForRun(id, signal, notify)
      }
      for (;;) {
        signal.throwIfAborted()
        let run: FlowRun | undefined
        try {
          run = await requestUpdate(id, team, signal, notify)
        } catch {
          signal.throwIfAborted()
          return await waitForRun(id, signal, notify)
        }
        if (!run) continue
        signal.throwIfAborted()
        notify(run)
        signal.throwIfAborted()
        if (run.status === 'done' || run.status === 'awaiting_confirmation') return run
        if (!['queued', 'running'].includes(run.status)) throw new Error(run.items.find(item => item.error)?.error || run.error || '任务未完成，请查看任务详情')
        await delay(signal)
      }
    } finally {
      parent.removeEventListener('abort', abort)
      if (current.current === controller) current.current = null
    }
  }, [team])
}
