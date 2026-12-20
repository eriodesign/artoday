import { useState } from 'react'
import { placeRow } from '@/lib/boardLayout'
import { locateResults, mediaKey } from '@/lib/resultLocation'
import { checkSavedMedia } from '@/api/library'
import { useBoardStore } from '@/stores/board'
import { useStudioStore, type StudioPart } from '@/stores/studio'
import { estimateTool } from '@/lib/cost'
import { formatCost } from '@/lib/models'
import { focusOnBoard } from './shell/focus'
import { isCdnUrl } from '@/lib/cdn'

type Tool = Extract<StudioPart, { type: 'tool' }>
type Media = NonNullable<Tool['savedMedia']>[number]
const board = useBoardStore.getState

function RepeatOutput({ part, missing, index }: { part: Tool; missing: number; index: number }) {
  const [confirm, setConfirm] = useState(false)
  const [busy, setBusy] = useState(false)
  if (!['generate_image', 'edit_image', 'generate_video'].includes(part.toolName)) return null
  const args = part.toolName === 'generate_image' ? { ...part.args, count: missing } : part.args
  const estimate = estimateTool(part.toolName, args)
  const sources = part.savedMedia?.[0]?.meta?.sourceIds ?? []
  if (sources.some((id) => !board().get(id))) return <p>请先恢复原始输入，再重新生成。</p>
  const run = async () => {
    if (busy) return
    setBusy(true)
    try {
      await useStudioStore.getState().runTool(part.toolName, args, { summary: '重新生成 · ' + part.title, refIds: sources })
    } finally { setBusy(false); setConfirm(false) }
  }
  return <div className="mt-2 border-t border-line pt-2">
    {confirm ? <>
      <p>将生成 {missing} 个新结果，预计 {formatCost(estimate.usd)}。已有结果保留。</p>
      <button disabled={busy} onClick={() => setConfirm(false)}>取消</button>
      <button disabled={busy} className="ml-3 font-bold text-editor-text" onClick={run}>{busy ? '生成中…' : '确认生成'}</button>
    </> : <button onClick={() => setConfirm(true)}>{index ? '第 ' + index + ' 项 · ' : ''}重新生成 · 预计 {formatCost(estimate.usd)}</button>}
  </div>
}

export function RecoverResults({ part, locations }: { part: Tool & { members?: Tool[] }; locations: ReturnType<typeof locateResults> }) {
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState<Awaited<ReturnType<typeof checkSavedMedia>>>({})
  const { live, missing, removed: saved } = locations
  const local = saved.filter((el) => isCdnUrl(el.url) ||
    (el.url.startsWith('/storage/') && !el.url.startsWith('/storage/private/')))
  const path = (el: Media) => mediaKey(el.url)
  const check = async (selected: Media[]) => {
    const session = board().session
    setBusy(true)
    setNotice('')
    try {
      const states = await checkSavedMedia(local.map(path))
      if (board().session !== session) return
      setStatus(Object.fromEntries(local.map((el) => [path(el), states[path(el)] ?? 'unknown'])))
      const current = locateResults(part, board().elements)
      const media: Media[] = []
      for (const el of selected) {
        if (states[path(el)] !== 'available' || !current.missing.includes(el.id)) continue
        const occupied = board().get(el.id)
        const [pos] = placeRow([...board().elements, ...media], [el], { origin: { x: el.x + el.w / 2, y: el.y + el.h / 2 } })
        media.push({ ...el, ...pos, ...(occupied ? { id: board().newId(), label: board().nextLabel(el.kind) } : {}) })
      }
      if (media.length) {
        board().addElements(media, { select: true })
        board().saveSoon()
        focusOnBoard(media.map((el) => el.id))
      }
    } catch { setNotice('暂时无法核对素材，请稍后重试。') }
    finally { setBusy(false) }
  }
  const ready = local.filter((el) => status[path(el)] === 'available')
  const unit = part.result?.kind === 'image' ? '张' : part.result?.kind === 'video' ? '段' : '个'
  return <div className="mt-2 grid min-w-0 gap-1 text-xs text-mute">
    <span role="status">画布 {live.length} {unit} · 已移除 {missing.length} {unit}</span>
    {local.length > 0 && <div className="flex flex-wrap gap-2">
      <button disabled={busy} className="underline" onClick={() => check([])}>{busy ? '正在核对…' : '检查素材库'}</button>
      {ready.length > 1 && <button disabled={busy} className="underline" onClick={() => check(ready)}>全部恢复 · 免费</button>}
    </div>}
    {local.map((el) => <div key={el.id} className="flex min-w-0 items-center gap-2">
      <span className="min-w-0 flex-1 truncate">{el.label || el.name || '作品'}</span>
      {status[path(el)] === 'available'
        ? <button disabled={busy} className="underline" onClick={() => check([el])}>恢复到画布 · 免费</button>
        : <span>{{ missing: '素材库无可用副本', unknown: '暂时无法读取', available: '' }[status[path(el)]] ?? '待核对'}</span>}
    </div>)}
    {local.length < missing.length && <p>部分结果没有可核对的素材记录。</p>}
    {notice && <p role="alert">{notice}</p>}
    {(part.members ?? [part]).map((item, i) => {
      const absent = item.elementIds.filter((id) => missing.includes(id))
      return absent.length ? <RepeatOutput key={JSON.stringify([item.id, absent])} index={part.members ? i + 1 : 0} part={item} missing={absent.length} /> : null
    })}
  </div>
}
