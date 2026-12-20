/**
 * Subscribe to live workflow-run updates via the Go Collab WebSocket server.
 *
 * Updates land in both `useWorkflowRunStore` (authoritative run state) AND
 * sync back to `useWorkflowStore.nodes[*]` (status/result/error) so full-graph
 * runs update canvas cards seamlessly in real time.
 */
import { collabWsUrl, socketProtocols } from '@/lib/collabWs'
import { useWorkflowRunStore } from '@/stores/workflowRun'
import type { NodeRunStatus, WorkflowRunDTO } from '@/types/workflow'

interface NodeUpdateMsg {
  type: 'wf_node_update'
  run_id: string
  node_key: string
  status: NodeRunStatus
  output?: Record<string, any> | null
  error_text?: string | null
  started_at?: string | null
  finished_at?: string | null
  duration_ms?: number | null
}

interface RunUpdateMsg {
  type: 'wf_run_update'
  run_id: string
  status: WorkflowRunDTO['status']
  error_text?: string | null
  started_at?: string | null
  finished_at?: string | null
}

interface NodeProgressMsg {
  type: 'wf_node_progress'
  run_id: string
  node_key: string
  partial_text: string
}

export function subscribeRun(runId: string): () => void {
  if (typeof WebSocket === 'undefined') {
    return () => {}
  }
  let closed = false
  let ws: WebSocket | null = null
  try {
    const url = `${collabWsUrl()}?room=workflow:${runId}`
    ws = new WebSocket(url, socketProtocols())
  } catch {
    return () => {}
  }

  ws.addEventListener('open', () => {
    if (!closed) useWorkflowRunStore.getState().setWsConnected(true)
  })

  const onMessage = (ev: MessageEvent) => {
    if (closed) return
    let data: any
    try {
      data = JSON.parse(typeof ev.data === 'string' ? ev.data : '')
    } catch {
      return
    }
    if (!data || typeof data !== 'object') return
    handleMessage(data)
  }

  ws.addEventListener('message', onMessage)

  let warned = false
  const onFail = () => {
    if (closed) return
    useWorkflowRunStore.getState().setWsConnected(false)
    if (warned) return
    warned = true
    console.info('[workflowRunWs] WebSocket 不可达，自动回退到 HTTP 轮询')
  }
  ws.addEventListener('error', onFail)
  ws.addEventListener('close', (ev) => {
    if (closed) return
    useWorkflowRunStore.getState().setWsConnected(false)
    if (ev.code !== 1000) onFail()
  })

  return () => {
    closed = true
    useWorkflowRunStore.getState().setWsConnected(false)
    try { ws?.close(1000) } catch {}
  }
}

function handleMessage(data: any) {
  const store = useWorkflowRunStore.getState()
  if (data.type === 'wf_node_update' && typeof data.node_key === 'string') {
    const msg = data as NodeUpdateMsg
    store.patchNode(msg.node_key, {
      status: msg.status,
      output_json: msg.output ?? undefined,
      error_text: msg.error_text ?? null,
      started_at: msg.started_at ?? null,
      finished_at: msg.finished_at ?? null,
      duration_ms: msg.duration_ms ?? null,
      partial_text: undefined,
    })
  } else if (data.type === 'wf_node_progress' && typeof data.node_key === 'string') {
    const msg = data as NodeProgressMsg
    store.patchNode(msg.node_key, { partial_text: msg.partial_text })
  } else if (data.type === 'wf_run_update') {
    const msg = data as RunUpdateMsg
    store.patchRun({
      status: msg.status,
      error_text: msg.error_text ?? null,
      started_at: msg.started_at ?? null,
      finished_at: msg.finished_at ?? null,
    })
  }
}
