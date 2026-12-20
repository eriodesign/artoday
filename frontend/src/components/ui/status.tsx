import { useState, type ReactNode } from 'react'
import { Check, ChevronDown, Clock3, Sparkle, Square, TriangleAlert } from 'lucide-react'
import { cn } from '@/lib/utils'

export type StepState = 'ready' | 'working' | 'queued' | 'error' | 'stopped'

const STEP_LABEL: Record<StepState, string> = { ready: '完成', working: '生成中', queued: '等待中', error: '失败', stopped: '已停止' }

/**
 * Use a green check for completion, lime for active work, a clock for queued work and ochre for failure
 * or cancellation.
 */
export function StepStatus({ state, label, className }: { state: StepState; label?: ReactNode; className?: string }) {
  const Icon = state === 'ready' ? Check : state === 'working' ? Sparkle : state === 'queued' ? Clock3 : state === 'stopped' ? Square : TriangleAlert
  return (
    <span
      data-state={state}
      className={cn(
        'inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-[11px] font-[590] [&_svg]:size-3',
        state === 'ready' ? 'text-ready'
          : state === 'working' ? 'rounded-xs bg-[color-mix(in_srgb,rgb(var(--c-lime))_30%,rgb(var(--c-editor-surface)))] px-[5px] py-0.5 text-mark dark:bg-[#373f23]'
          : state === 'queued' ? 'text-mute'
          : 'text-hot',
        className,
      )}
    >
      <Icon aria-hidden />{label ?? STEP_LABEL[state]}
    </span>
  )
}

/** Collapsible execution plan with a title, completion count and one row per step. */
export function TraceList({
  title = '执行计划', steps, defaultOpen = true, className,
}: {
  title?: ReactNode
  steps: Array<{ key: string; label: ReactNode; state: StepState; statusLabel?: ReactNode; onClick?: () => void }>
  defaultOpen?: boolean
  className?: string
}) {
  const [open, setOpen] = useState(defaultOpen)
  const done = steps.filter((s) => s.state === 'ready').length
  return (
    <div className={cn('rounded-lg border border-line px-2.5 py-2', className)}>
      <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className="flex w-full items-center gap-2 text-left text-xs font-[650]">
        <span>{title}</span>
        <span className="mono ml-auto text-mute">{done} / {steps.length}</span>
        <ChevronDown className={cn('size-3.5 text-mute transition-transform', !open && '-rotate-90')} aria-hidden />
      </button>
      {open && steps.map((s, i) => (
        <div
          key={s.key}
          className={cn('flex items-center justify-between gap-[7px] border-t border-line py-[7px] text-xs', i === 0 && 'mt-[7px]', s.onClick && 'cursor-pointer hover:text-mark')}
          onClick={s.onClick}
        >
          <span className="min-w-0 [overflow-wrap:anywhere]">{s.label}</span>
          <StepStatus state={s.state} label={s.statusLabel} />
        </div>
      ))}
    </div>
  )
}

/** One progress segment per step. Completed steps are green and active steps lime. */
export function RunBars({ states, className }: { states: StepState[]; className?: string }) {
  return (
    <div className={cn('ad-run-bars', className)} aria-hidden>
      {states.map((s, i) => <i key={i} className={s === 'ready' ? 'ok' : s === 'working' ? 'doing' : ''} />)}
    </div>
  )
}

/** Animate the 3 × 3 activity pixels in sequence while the agent works. */
export function Pixels({ live, className }: { live?: boolean; className?: string }) {
  return (
    <span className={cn('ad-pixels', live && 'is-live', className)} aria-hidden>
      {[1, 6, 3, 8, 4, 7, 2, 9, 5].map((v, i) => <i key={i} style={{ ['--v' as string]: v }} />)}
    </span>
  )
}

/** A 68 px progress bar with a monospaced completed count. */
export function RunProgress({ value, max, className }: { value: number; max: number; className?: string }) {
  const pct = max > 0 ? Math.min(100, Math.round((value / max) * 100)) : 0
  return (
    <span className={cn('flex items-center gap-[9px]', className)}>
      <span className="h-[5px] w-[68px] shrink-0 overflow-hidden rounded bg-panel" role="progressbar" aria-valuenow={value} aria-valuemax={max}>
        <span className="block h-full rounded bg-ready" style={{ width: `${pct}%` }} />
      </span>
      <span className="mono">{value} / {max}</span>
    </span>
  )
}
