import { withWorking } from './working'

/**
 * Open-source AG-UI 1.0 SSE Client (ag-ui-protocol/ag-ui).
 * Uses Fetch + ReadableStream + AbortController so POST requests with JWT auth
 * stream reasoning tokens, text chunks, tool progress, generative results, and
 * live canvas STATE_DELTA mutations in real time.
 */

export type AGUIEvent =
  | { type: 'RUN_STARTED'; protocolVersion?: string; threadId: string; runId: string; timestamp?: number }
  | { type: 'RUN_FINISHED'; threadId: string; runId: string; timestamp?: number }
  | { type: 'RUN_ERROR'; message: string; code?: string; timestamp?: number }
  | { type: 'STEP_STARTED'; stepName: string; timestamp?: number }
  | { type: 'STEP_FINISHED'; stepName: string; timestamp?: number }
  | { type: 'REASONING_START'; messageId: string; timestamp?: number }
  | { type: 'REASONING_CONTENT'; messageId: string; delta: string; timestamp?: number }
  | { type: 'REASONING_END'; messageId: string; timestamp?: number }
  | { type: 'TEXT_MESSAGE_START'; messageId: string; role?: string; timestamp?: number }
  | { type: 'TEXT_MESSAGE_CONTENT'; messageId: string; delta: string; timestamp?: number }
  | { type: 'TEXT_MESSAGE_END'; messageId: string; timestamp?: number }
  | { type: 'TOOL_CALL_START'; toolCallId: string; toolName: string; title?: string; timestamp?: number }
  | { type: 'TOOL_CALL_ARGS'; toolCallId: string; delta: string; timestamp?: number }
  | { type: 'TOOL_CALL_PROGRESS'; toolCallId: string; statusText: string; percent?: number; timestamp?: number }
  | { type: 'TOOL_CALL_RESULT'; toolCallId: string; toolName: string; result?: Record<string, any> | null; error?: string; errorCode?: string; timestamp?: number }
  | { type: 'TOOL_CALL_END'; toolCallId: string; timestamp?: number }
  | { type: 'STATE_DELTA'; delta: Array<Record<string, any>>; timestamp?: number }
  | { type: 'CUSTOM'; name: string; value: any; timestamp?: number }
  | {
      type: 'CONFIRMATION_REQUIRED'
      continuation?: string
      toolCallId: string
      toolName: string
      title: string
      description: string
      args: Record<string, any>
      timestamp?: number
    }

const API_BASE = (import.meta.env.VITE_API_BASE || '/api').replace(/\/+$/, '')

export function streamAGUI(...args: Parameters<typeof consumeStream>) {
  return withWorking(() => consumeStream(...args))
}

async function consumeStream(
  endpoint: '/agent/stream' | '/agent/tool/execute',
  body: Record<string, any>,
  onEvent: (ev: AGUIEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const token = localStorage.getItem('creator.token')
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'text/event-stream',
  }
  if (token) {
    headers.Authorization = `Bearer ${token}`
  }

  const resp = await fetch(`${API_BASE}${endpoint}`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal,
  })

  if (!resp.ok) {
    let msg = `请求失败 (${resp.status})`
    try {
      const json = await resp.json()
      if (json?.message) msg = json.message
    } catch {
      const text = await resp.text().catch(() => '')
      if (text) msg = text.slice(0, 200)
    }
    throw new Error(msg)
  }

  if (!resp.body) {
    throw new Error('浏览器不支持流式响应')
  }

  const reader = resp.body.getReader()
  const decoder = new TextDecoder('utf-8')
  let buffer = ''

  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })

    // Split on SSE frame boundary (\n\n)
    const frames = buffer.split(/\r?\n\r?\n/)
    buffer = frames.pop() ?? ''

    for (const frame of frames) {
      const lines = frame.split(/\r?\n/)
      for (const rawLine of lines) {
        const line = rawLine.trim()
        if (!line || line.startsWith(':')) continue
        if (!line.startsWith('data:')) continue
        const payload = line.slice(5).trim()
        if (!payload || payload === '[DONE]') continue
        try {
          const ev = JSON.parse(payload) as AGUIEvent
          if (ev && typeof ev.type === 'string') {
            onEvent(ev)
          }
        } catch {
          // ignore partial malformed frames
        }
      }
    }
  }
}
