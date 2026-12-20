import { publicStatusText } from './brand'
import type { StudioMessage } from '@/stores/studio'

// Older streams and saved event logs include a percentage in the stage text.
// Prefer that upstream value to a fixed tool milestone.
export function toolProgress(text = '', percent?: number) {
  text = publicStatusText(text)
  const match = text.match(/(?:^|\s)(\d{1,3})[%％]/)
  if (match && +match[1] <= 100) return { text: text.replace(match[0], '').trim(), percent: +match[1] }
  return { text: text.trim(), percent: Number.isFinite(percent) ? Math.max(0, Math.min(100, Math.round(percent!))) : undefined }
}

export function turnActivity(msg: StudioMessage) {
  const running = msg.parts.filter(p => p.type === 'tool' && p.status === 'running')
  if (running.length > 1) return { title: '并行处理中', detail: running.map(p => p.type === 'tool' ? p.title : '').join(' · ') }
  const tool = running[0]
  if (tool?.type === 'tool') {
    const stage = toolProgress(tool.statusText, tool.progress)
    return { title: tool.title, detail: stage.text || '处理中…', percent: stage.percent }
  }
  const pending = msg.parts.find(p => p.type === 'confirm' && p.decision === 'pending')
  if (pending?.type === 'confirm') return { title: '等待确认', detail: pending.title }
  const status = msg.parts.findLast(p => p.type === 'status' && !p.done)
  // Only surface the stage, never the model's subsequent reasoning.
  const stage = status?.type === 'status' ? status.text.split('\n', 1)[0].trim() : ''
  const step = msg.plan?.steps.find(s => s.status === 'running')
  return { title: stage || step?.title || (msg.parts.length ? '正在处理…' : '正在理解需求并规划…'),
    detail: stage ? step?.title : undefined }
}
