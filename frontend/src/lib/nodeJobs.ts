import http from './http'
import type { AGUIEvent } from './aguiClient'

export interface NodeJob {
  id: string
  opId: string
  owner?: string
  msgId: string
  calls: { id: string; model?: string; outputs?: string[]; error?: string }[]
}

const path = (project: string, id: string) => `/projects/${encodeURIComponent(project)}/node-jobs/${encodeURIComponent(id)}`

export function cancelNodeJob(project: string, id: string) {
  return http.delete(path(project, id), { working: false })
}

// Only the initial invocation submits work. A reload or ambiguous POST response
// always attaches with GET, never with a new billable request.
export async function followNodeJob(project: string, id: string, calls: unknown[] | undefined, signal: AbortSignal,
  receive: (event: AGUIEvent) => void, status: (text: string) => void, accepted?: () => void) {
  const url = path(project, id)
  if (calls) {
    try {
      await http.post(url, { calls }, { signal, working: false })
      accepted?.()
    } catch (e: any) {
      if (signal.aborted || (e.status && e.status < 500)) throw e
    }
  }
  let cursor = 0
  let missing = 0
  let delay = 0
  while (!signal.aborted) {
    if (delay) await new Promise<void>((resolve) => setTimeout(resolve, delay))
    if (signal.aborted) return
    let page: { missing?: boolean; events?: string[] }
    try {
      page = await http.get<unknown, typeof page>(url, { params: { after: cursor }, signal, working: false })
    } catch (e: any) {
      if (signal.aborted) return
      if (e.status && e.status < 500 && e.status !== 429) throw e
      status('连接中断，正在重新获取后台进度…')
      delay = Math.min(15000, Math.max(1500, delay * 2))
      continue
    }
    delay = 1200
    if (page.missing) {
      if (++missing >= 5) throw new Error('未找到后台任务，请先检查素材库再决定是否重试')
      continue
    }
    accepted?.()
    if (!cursor) status('已提交后台，可关闭页面')
    for (const raw of page.events ?? []) {
      const event = JSON.parse(raw) as AGUIEvent
      if (event.type === 'RUN_FINISHED') return
      receive(event)
      cursor++
    }
    if (page.events?.length === 100) delay = 0
  }
}
