import { imageSrc } from '@/lib/imageUrl'
import { useMemo, useState } from 'react'
import { MessageSquare, MoreHorizontal, PanelRight } from 'lucide-react'
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Chip } from '@/components/ui/chip'
import { Segmented } from '@/components/ui/segmented'
import { StepStatus } from '@/components/ui/status'
import { useBoardStore } from '@/stores/board'
import { useStudioUi } from '@/stores/studioUi'
import { OP_BY_TOOL, isStale, opKindTitle, opTitle, pickedOutput } from '@/lib/opNodes'
import { formatCost } from '@/lib/models'
import { GenerationFailure } from '@/components/studio/GenerationFailure'
import type { BoardElement, OpElement } from '@/types/board'
import { OpBody, OpMenuItems, OpRunButton } from '../OpNode'
import { opState } from './RunHistory'
import { focusOnBoard } from './focus'

function statusChip(op: OpElement, stale: boolean) {
  if (op.status === 'running') return <Chip tone="live">运行中</Chip>
  if (op.status === 'error') return <Chip tone="fail">失败</Chip>
  if (op.awaiting) return <Chip tone="fail">待确认文案</Chip>
  if (op.status === 'success' && stale) return <Chip tone="fail">已改动</Chip>
  if (op.status === 'success') return <Chip tone="ready">完成</Chip>
  return <Chip>待运行</Chip>
}

/**
 * Show the selected node's title, status, properties and run log in the workflow sidebar. Use compact
 * OpBody controls and a fixed full-width run button.
 */
export function FlowInspector({ op, onChat }: { op: OpElement; onChat: () => void }) {
  const [tab, setTab] = useState<'props' | 'log'>('props')
  const elements = useBoardStore((s) => s.elements)
  const byId = useMemo(() => new Map(elements.map((e) => [e.id, e])), [elements])
  const getEl = (x: string) => byId.get(x)
  const stale = isStale(op, getEl)

  return (
    <>
      <div className="flex shrink-0 items-center justify-between gap-2">
        <strong className="min-w-0 truncate text-base font-bold tracking-[-0.045em]" title={opKindTitle(op)}>{opTitle(op)}</strong>
        <div className="flex shrink-0 items-center gap-1">
          {statusChip(op, stale)}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button type="button" aria-label="节点操作" className="grid size-8 place-items-center rounded-md hover:bg-panel"><MoreHorizontal className="size-[15px]" /></button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-[180px]"><OpMenuItems op={op} /></DropdownMenuContent>
          </DropdownMenu>
          <button type="button" onClick={onChat} aria-label="回到对话" title="回到对话" className="grid size-8 place-items-center rounded-md hover:bg-panel"><MessageSquare className="size-[15px]" /></button>
          <button type="button" onClick={() => useStudioUi.getState().setPanelOpen(false)} aria-label="收起面板" title="收起面板" className="grid size-8 place-items-center rounded-md hover:bg-panel"><PanelRight className="size-[15px]" /></button>
        </div>
      </div>
      <Segmented<'props' | 'log'>
        aria-label="节点面板"
        className="self-start"
        value={tab}
        onChange={setTab}
        options={[{ value: 'props', label: '属性' }, { value: 'log', label: '运行日志' }]}
      />
      <div className="-mx-[14px] min-h-0 flex-1 overflow-y-auto px-[14px] pb-2 [scrollbar-width:thin]">
        {tab === 'props' ? (
          <OpBody op={op} inCanvas={false} hideRun className="px-0 pb-0 pt-0" />
        ) : (
          <RunLog op={op} byId={byId} />
        )}
      </div>
      <div className="shrink-0">
        <OpRunButton op={op} />
      </div>
    </>
  )
}

function when(t: number) {
  const d = new Date(t)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

/** Run log with state, errors, output history, selection markers and the exact prompt submitted. */
function RunLog({ op, byId }: { op: OpElement; byId: Map<string, BoardElement> }) {
  const spec = OP_BY_TOOL[op.tool]
  const pick = pickedOutput(op, (x) => byId.get(x))
  const outs = op.outputIds.map((id) => byId.get(id)).filter((e): e is BoardElement => !!e).reverse()
  const latest = outs[0]
  const sent = latest && 'meta' in latest ? latest.meta?.enginePrompt : undefined
  return (
    <div className="grid gap-3 text-xs">
      <dl className="grid grid-cols-[minmax(84px,112px)_minmax(0,1fr)] gap-x-2 gap-y-1.5">
        <dt className="text-mute">状态</dt><dd className="m-0"><StepStatus state={opState(op)} label={op.status === 'idle' ? '未运行' : undefined} /></dd>
        <dt className="text-mute">类型</dt><dd className="m-0">{opKindTitle(op)}{spec?.free ? ' · 本地处理' : ''}</dd>
        <dt className="text-mute">上次花费</dt><dd className="m-0 font-mono">{op.costUsd ? formatCost(op.costUsd) : spec?.free ? '免费' : '—'}</dd>
        <dt className="text-mute">产出</dt><dd className="m-0">{outs.length} 个</dd>
      </dl>
      {op.status === 'error' && op.error && <div className="whitespace-pre-wrap rounded-md border border-hot/40 px-2.5 py-2 leading-relaxed text-hot [overflow-wrap:anywhere]"><GenerationFailure message={op.error} /></div>}
      {op.summary && <div className="rounded-md bg-recess px-2.5 py-2 leading-relaxed text-mute">{op.summary}</div>}
      {outs.length > 0 && (
        <div className="grid gap-[3px]">
          <div className="text-[11px] font-[650] text-mute">每次产出</div>
          {outs.map((el) => {
            const src = el.kind === 'image' ? el.url : el.kind === 'video' ? el.posterUrl : undefined
            return (
              <button key={el.id} type="button" onClick={() => focusOnBoard([el.id])} className="flex items-center gap-2.5 rounded-sm px-1.5 py-1.5 text-left hover:bg-panel">
                <span className="grid h-9 w-8 shrink-0 place-items-center overflow-hidden rounded-[3px] bg-panel">
                  {src ? <img src={imageSrc(src, 128)} alt="" className="size-full object-cover" draggable={false} /> : <span className="text-[10px] text-mute">文本</span>}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-[650]">{el.label || el.name || '产出'}</span>
                  <span className="mono block text-mute">{when(el.createdAt)}</span>
                </span>
                {el.id === pick && <Chip tone="live">选用</Chip>}
              </button>
            )
          })}
        </div>
      )}
      {sent && (
        <div>
          <div className="mb-1 text-[11px] font-[650] text-mute">实际发给模型的提示词</div>
          <div className="max-h-48 select-text overflow-y-auto whitespace-pre-wrap rounded-md border border-field-line bg-recess px-2.5 py-2 font-mono text-[10px] leading-relaxed text-mute">{sent}</div>
        </div>
      )}
      {!outs.length && op.status === 'idle' && <p className="text-mute">这一步还没运行过。</p>}
    </div>
  )
}
