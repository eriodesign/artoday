import { AnimatedEmpty } from '@/components/AnimatedEmpty'
import { imageSrc } from '@/lib/imageUrl'
import { useMemo, useState, type ReactNode } from 'react'
import { Clock3 } from 'lucide-react'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { StepStatus, type StepState } from '@/components/ui/status'
import { useBoardStore } from '@/stores/board'
import { opTitle } from '@/lib/opNodes'
import { formatCost } from '@/lib/models'
import { GenerationFailure } from '@/components/studio/GenerationFailure'
import { cn } from '@/lib/utils'
import type { BoardElement, OpElement } from '@/types/board'
import { focusStep } from './focus'

export function opState(op: OpElement): StepState {
  if (op.status === 'running') return 'working'
  if (op.status === 'success') return 'ready'
  if (op.status === 'error') return 'error'
  return 'queued'
}

function lastRunAt(op: OpElement, byId: Map<string, BoardElement>) {
  let t = op.createdAt
  for (const id of op.outputIds) t = Math.max(t, byId.get(id)?.createdAt ?? 0)
  return t
}

function when(t: number) {
  const d = new Date(t)
  const p = (n: number) => String(n).padStart(2, '0')
  const today = new Date()
  return d.toDateString() === today.toDateString() ? `${p(d.getHours())}:${p(d.getMinutes())}` : `${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

/** Show the project's steps newest first. Click to reveal an output or node. */
export function RunHistoryList({ onPick, limit = 40 }: { onPick?: () => void; limit?: number }) {
  const elements = useBoardStore((s) => s.elements)
  const rows = useMemo(() => {
    const byId = new Map(elements.map((e) => [e.id, e]))
    return elements
      .filter((e): e is OpElement => e.kind === 'op' && e.status !== 'idle')
      .map((op) => ({ op, at: lastRunAt(op, byId), thumb: [...op.outputIds].reverse().map((id) => byId.get(id)).find(Boolean) }))
      .sort((a, b) => b.at - a.at)
      .slice(0, limit)
  }, [elements, limit])
  if (!rows.length) return <div className="px-3 py-6 text-center text-xs text-mute"><AnimatedEmpty width={94} scene="history" />还没有运行过的步骤</div>
  return (
    <div className="max-h-[360px] overflow-y-auto py-1">
      {rows.map(({ op, at, thumb }) => {
        const src = thumb?.kind === 'image' ? thumb.url : thumb?.kind === 'video' ? thumb.posterUrl : undefined
        return (
          <button
            key={op.id}
            type="button"
            onClick={() => { focusStep(op); onPick?.() }}
            className="flex w-full items-center gap-2.5 px-3 py-[7px] text-left hover:bg-panel"
          >
            <span className="grid size-8 shrink-0 place-items-center overflow-hidden rounded-sm border border-line bg-panel">
              {src ? <img src={imageSrc(src, 128)} alt="" className="size-full object-cover" draggable={false} /> : <Clock3 className="size-3.5 text-mute" />}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-xs font-[650]">{opTitle(op)}</span>
              <span className={cn('block truncate text-[11px]', op.status === 'error' ? 'text-hot' : 'text-mute')}>
                {op.status === 'error' ? <GenerationFailure message={op.error} compact /> : `${when(at)}${op.costUsd ? ` · ${formatCost(op.costUsd)}` : ''}`}
              </span>
            </span>
            <StepStatus state={opState(op)} />
          </button>
        )
      })}
    </div>
  )
}

/** Run history trigger for the sidebar footer and workflow header. */
export function RunHistoryButton({ children, 'aria-label': label, side = 'right', align = 'end', className }: {
  children: ReactNode
  'aria-label'?: string
  side?: 'right' | 'bottom' | 'top'
  align?: 'start' | 'end'
  className?: string
}) {
  const [open, setOpen] = useState(false)
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button type="button" aria-label={label} title={label} className={className}>{children}</button>
      </PopoverTrigger>
      <PopoverContent side={side} align={align} sideOffset={8} className="w-[300px] overflow-hidden p-0">
        <div className="border-b border-line px-3 py-2 text-xs font-[650]">运行记录</div>
        <RunHistoryList onPick={() => setOpen(false)} />
      </PopoverContent>
    </Popover>
  )
}
