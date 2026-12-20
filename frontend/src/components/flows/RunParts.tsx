import { GenerationLoading } from '@/components/ui/GenerationLoading'
import { imageSrc } from '@/lib/imageUrl'
import { useEffect, useRef, useState } from 'react'
import { Loader2, Play, Type } from 'lucide-react'
import type { FlowProgress, FlowItemStatus, FlowRunStatus, FlowStep, FlowValue } from '@/api/flows'
import { getFlowRun, type FlowRun } from '@/api/flows'
import { formatCost } from '@/lib/models'
import { cleanError } from '@/lib/brand'
import { cn } from '@/lib/utils'
import { Chip } from '@/components/ui/chip'

// Use lime for active runs, ochre text for failures or required actions and outlines for other states.
const RUN_STATUS: Record<FlowRunStatus, { label: string; tone: Tone }> = {
  awaiting_confirmation: { label: '待确认文案', tone: 'warn' },
  queued: { label: '排队中', tone: 'idle' },
  running: { label: '运行中', tone: 'busy' },
  done: { label: '已完成', tone: 'ok' },
  failed: { label: '失败', tone: 'bad' },
  cancelled: { label: '已取消', tone: 'idle' },
  interrupted: { label: '已中断，可继续', tone: 'warn' },
  budget: { label: '达到费用上限', tone: 'warn' },
}

const ITEM_STATUS: Record<FlowItemStatus, { label: string; tone: Tone }> = {
  queued: { label: '排队', tone: 'idle' },
  running: { label: '运行中', tone: 'busy' },
  done: { label: '完成', tone: 'ok' },
  needs_review: { label: '待人工审核', tone: 'warn' },
  failed: { label: '失败', tone: 'bad' },
  cancelled: { label: '已取消', tone: 'idle' },
}

export type Tone = 'idle' | 'busy' | 'ok' | 'warn' | 'bad'
const TONE_TEXT: Record<Tone, string> = { idle: 'text-mute', busy: 'text-mark', ok: 'text-ready', warn: 'text-hot', bad: 'text-hot' }
const TONE_DOT: Record<Tone, string> = { idle: 'border border-mute', busy: '', ok: 'bg-ready', warn: 'bg-hot', bad: 'bg-hot' }

/** Inline status dot with a label, also used for talent status. */
export function StatusDot({ tone, label, className }: { tone: Tone; label: string; className?: string }) {
  return (
    <span className={cn('inline-flex items-center gap-1.5 whitespace-nowrap text-[11px] font-[590]', TONE_TEXT[tone], className)}>
      {tone === 'busy' ? <Loader2 className="size-3 animate-spin" /> : <span className={cn('size-1.5 rounded-full', TONE_DOT[tone])} />}
      {label}
    </span>
  )
}

/** Status chip for task tables. */
export function ToneChip({ tone, label, className }: { tone: Tone; label: string; className?: string }) {
  return <Chip tone={tone === 'busy' ? 'live' : tone === 'bad' || tone === 'warn' ? 'fail' : 'default'} className={className}>{label}</Chip>
}

export function runStatusInfo(status: FlowRunStatus) {
  return RUN_STATUS[status] ?? RUN_STATUS.queued
}

export function RunStatusBadge({ status }: { status: FlowRunStatus }) {
  const s = RUN_STATUS[status] ?? RUN_STATUS.queued
  return <ToneChip tone={s.tone} label={s.label} />
}

export function ItemStatusBadge({ status }: { status: FlowItemStatus }) {
  const s = ITEM_STATUS[status] ?? ITEM_STATUS.queued
  return <ToneChip tone={s.tone} label={s.label} />
}

export const isActive = (s: FlowRunStatus) => s === 'queued' || s === 'running'

/**
 * Poll an active run every two seconds. Prevent overlapping requests, clean up on change and stop at
 * completion.
 */
export function useFlowRun(id: string | undefined) {
  const [run, setRun] = useState<FlowRun | null>(null)
  const [error, setError] = useState<string | null>(null)
  const inflight = useRef(false)
  const controller = useRef<AbortController | null>(null)
  const currentId = useRef(id)
  currentId.current = id

  const refresh = async (force = false) => {
    if (!id) return
    if (inflight.current && !force) return
    if (force) controller.current?.abort()
    const ac = new AbortController()
    controller.current = ac
    inflight.current = true
    try {
      const data = await getFlowRun(id, ac.signal)
      if (!ac.signal.aborted && currentId.current === id) {
        setRun(data)
        setError(null)
      }
    } catch (err: any) {
      if (!ac.signal.aborted && currentId.current === id) {
        setError(err?.message || '加载失败')
      }
    } finally {
      if (controller.current === ac) inflight.current = false
    }
  }
  useEffect(() => {
    setRun(null)
    setError(null)
    void refresh(true)
    return () => {
      controller.current?.abort()
      inflight.current = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id])
  const active = !!run && (isActive(run.status) || run.items.some((i) => i.status === 'running' || i.status === 'queued'))
  useEffect(() => {
    if (!active) return
    const poll = () => {
      if (!document.hidden) void refresh(false)
    }
    const t = window.setInterval(poll, 2000)
    const onVisible = () => { if (!document.hidden) void refresh(false) }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      window.clearInterval(t)
      document.removeEventListener('visibilitychange', onVisible)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, id])
  return { run, error, refresh: () => refresh(true), active }
}

/** Show a 0–10 score in monospaced digits, ochre below the threshold and a dash when unavailable. */
export function ScoreChip({ label, value, threshold = 6.5 }: { label: string; value: number | null | undefined; threshold?: number }) {
  const na = value == null
  return (
    <span
      className={cn('inline-flex items-baseline gap-1 whitespace-nowrap text-xs', !na && value! < threshold ? 'text-hot' : 'text-editor-text')}
      title={na ? `${label}：不适用（例如背面照看不到脸）` : `${label} ${value!.toFixed(1)} / 10`}
    >
      <span className={cn(!na && value! < threshold ? 'text-hot' : 'text-mute')}>{label}</span>
      <span className="mono text-xs">{na ? '—' : value!.toFixed(1)}</span>
    </span>
  )
}

export { CompareSlider } from '@/components/ui/ImageComparison'

export function valueThumb(v: FlowValue | undefined) {
  if (!v) return undefined
  return v.kind === 'video' ? v.poster_url : v.url
}

function duration(s: FlowStep) {
  const a = Date.parse(s.started_at?.replace(' ', 'T') ?? ''), b = Date.parse(s.finished_at?.replace(' ', 'T') ?? '')
  if (!a || !b || b < a) return ''
  const sec = Math.round((b - a) / 1000)
  return sec >= 60 ? `${Math.floor(sec / 60)} 分 ${sec % 60} 秒` : `${sec} 秒`
}

/** Show an item's intermediate results, actual prompts, costs and duration for each step. */
export function StepStrip({ steps, order, names, running, onOpen }: {
  steps: FlowStep[]
  order: string[]
  names: Record<string, string>
  running?: FlowProgress[]
  onOpen?: (url: string, kind: FlowValue['kind']) => void
}) {
  const byRef = new Map(steps.map((s) => [s.ref, s]))
  return (
    <div className="flex gap-2 overflow-x-auto pb-1">
      {order.map((ref) => {
        const isRunning = running?.find(p => p.ref === ref)
        const s = isRunning ? undefined : byRef.get(ref)
        const out = s?.outputs?.find((o) => o.kind !== 'text')
        const prompt = (s?.args?.instruction ?? s?.args?.prompt ?? '') as string
        return (
          <div key={ref} className={cn('w-[150px] shrink-0 rounded-lg border bg-sheet p-1.5', s?.status === 'failed' ? 'border-hot/50' : isRunning ? 'border-mark' : 'border-line')}>
            <button
              type="button"
              disabled={!out?.url}
              aria-label={out?.kind === 'video' ? '播放' + (names[ref] ?? ref) : undefined}
              onClick={() => out?.url && onOpen?.(out.url, out.kind)}
              className="relative flex aspect-4/3 w-full items-center justify-center overflow-hidden rounded-[3px] bg-panel"
            >
              {out?.kind === 'video' ? <>
                {out.poster_url && <img src={imageSrc(out.poster_url, 480)} alt="" className="absolute inset-0 size-full object-contain" />}
                <span className="relative rounded-full bg-black/65 p-2 text-white"><Play className="size-4" /></span>
              </> : out ? <img src={imageSrc(valueThumb(out), 480)} alt="" className="h-full w-full object-contain" />
                : s?.text ? <span className="line-clamp-5 px-1.5 text-left text-[10px] leading-snug text-mute"><Type className="mb-0.5 inline size-3" /> {s.text}</span>
                : isRunning ? <GenerationLoading compact />
                : <span className="text-[10px] text-mute">{s?.status === 'failed' ? '失败' : '等待'}</span>}
              {s && s.attempt > 1 && <span className="absolute right-1 top-1 rounded-xs bg-onyx/80 px-1 text-[9px] text-inverse">第 {s.attempt} 次</span>}
            </button>
            <div className="mt-1 truncate text-[11px] font-[650]" title={names[ref] ?? ref}>{names[ref] ?? ref}</div>
            <div className="flex items-center gap-1 text-[10px] text-mute">
              {isRunning ? <span className="truncate">{isRunning.text || '运行中…'}</span> : <>
                <span>{s ? duration(s) : ''}</span>
                {s && s.cost_usd > 0 && <span className="mono ml-auto text-[10px]">{formatCost(s.cost_usd)}</span>}
              </>}
            </div>
            {s?.error && <div className="mt-0.5 line-clamp-3 text-[10px] text-hot" title={cleanError(s.error)}>{cleanError(s.error)}</div>}
            {typeof s?.result?.summary === 'string' && !s.error && <div className="mt-0.5 line-clamp-2 text-[10px] text-mute" title={s.result.summary}>{s.result.summary}</div>}
            {prompt && (
              <details className="mt-0.5">
                <summary className="cursor-pointer text-[10px] text-mute">实际提示词</summary>
                <div className="mt-1 max-h-28 overflow-auto whitespace-pre-wrap rounded bg-panel p-1 text-[10px] leading-snug">{prompt}</div>
              </details>
            )}
          </div>
        )
      })}
    </div>
  )
}
