import { useLayoutEffect, useRef, useState } from 'react'
import { Check, ChevronDown, ChevronUp, Clapperboard, Copy, Loader2, Wand2 } from 'lucide-react'
import {
  breakdownVideo, extractShotFrames, type ExtractedShotFrame, type VideoBreakdownShot, type VideoPlaybook,
} from '@/api/videoAnalysis'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { cleanError } from '@/lib/brand'
import { normalizeMediaUrl } from '@/lib/media'
import { toast } from '@/lib/toast'
import { formatBreakdownPromptText, MAX_REMAKE_SHOTS } from '@/lib/viralShotRemake'
import { useBillingStore } from '@/stores/billing'
import { useLocaleStore, useT } from '@/stores/locale'

export interface ViralBreakdownData {
  videoUrl: string
  playbook: VideoPlaybook
  shots: VideoBreakdownShot[]
  frames?: ExtractedShotFrame[]
}

interface ButtonProps {
  url: string
  cuts: { start: number; end: number }[]
  hasResult?: boolean
  onResult: (data: ViralBreakdownData) => void
}

// Opt-in multimodal teardown, quoted via dry_run before reserving any credits.
export function ViralBreakdownButton({ url, cuts, hasResult, onResult }: ButtonProps) {
  const t = useT()
  const locale = useLocaleStore(s => s.locale)
  const [open, setOpen] = useState(false)
  const [pending, setPending] = useState<'estimate' | 'run'>()
  const [quote, setQuote] = useState<{ credits: number; model?: string }>()
  const [error, setError] = useState('')
  const request = useRef<AbortController | null>(null)
  const latest = useRef({ onResult })
  useLayoutEffect(() => { latest.current = { onResult } }, [onResult])
  useLayoutEffect(() => () => request.current?.abort(), [])

  const available = cuts.length > 0 && cuts.length <= 24 && cuts[cuts.length - 1].end <= 120

  const run = async (estimate: boolean) => {
    if (request.current || !available || (!estimate && quote == null)) return
    const controller = new AbortController()
    request.current = controller
    setPending(estimate ? 'estimate' : 'run')
    setError('')
    try {
      const windows = cuts.map(({ start, end }) => ({ start, end }))
      const result = await breakdownVideo({
        video_url: url,
        language: locale,
        shots: windows,
        ...(estimate ? { dry_run: true } : { dry_run: false, max_credits: quote!.credits, model: quote!.model }),
      }, controller.signal)
      if (controller.signal.aborted) return
      if (!Number.isFinite(result.credits) || result.credits < 0) throw new Error(t('拆解失败'))
      if (estimate) return setQuote({ credits: result.credits, model: result.model })
      if (!result.playbook || !result.shots?.length) throw new Error(t('拆解结果为空，请重试'))

      // Best-effort 0-credit shot thumbnails (max 8 shots) so the SHOTS cards show crisp stills.
      let frames: ExtractedShotFrame[] | undefined
      if (windows.length <= MAX_REMAKE_SHOTS) {
        try {
          const extracted = await extractShotFrames({ video_url: url, shots: windows }, controller.signal)
          if (!controller.signal.aborted) frames = extracted.frames
        } catch { /* non-blocking thumbnail extraction */ }
      }
      if (controller.signal.aborted) return
      latest.current.onResult({ videoUrl: url, playbook: result.playbook, shots: result.shots, frames })
      setOpen(false)
      toast.success(t('爆款打法与分镜已拆解') + (result.credits > 0 ? ' · ' + result.credits + ' ' + t('积分') : ''))
    } catch (e) {
      if (controller.signal.aborted) return
      setQuote(undefined)
      const message = e instanceof Error ? e.message : ''
      setError(message === t('参考视频未通过内容审核，请检查素材后重试') ? message : cleanError(message) || t('拆解失败'))
      setOpen(true)
    } finally {
      if (!estimate) void useBillingStore.getState().loadSummary().catch(() => {})
      if (!controller.signal.aborted) {
        request.current = null
        setPending(undefined)
      }
    }
  }

  const close = () => {
    setOpen(false)
    if (pending === 'estimate') {
      request.current?.abort()
      request.current = null
      setPending(undefined)
    }
  }

  return <Dialog open={open} onOpenChange={visible => { if (!visible) close() }}>
    <button type="button" className="viral-inline text-mark!" onClick={() => {
      setOpen(true)
      if (pending) return
      setQuote(undefined)
      setError('')
      void run(true)
    }}>
      {pending ? <Loader2 size={14} className="animate-spin" /> : <Clapperboard size={14} />}
      {pending === 'run' ? t('正在拆解打法与分镜…') : t(hasResult ? '重新拆解打法' : '深度拆解打法与分镜')}
    </button>
    <DialogContent className="native">
      <DialogHeader>
        <DialogTitle>{t('深度拆解打法与分镜')}</DialogTitle>
        <DialogDescription>{t('结合视频画面与原声，提炼爆款打法、逐镜镜头类型、首帧构图与运镜提示词。')}</DialogDescription>
      </DialogHeader>
      {!available ? <p className="text-sm">{t('请使用原片切点，最多 24 镜、120 秒。')}</p> : <>
        <p className="text-xs text-mute">{t('拆解结果可直接复制提示词，或一键填入拍摄脚本与逐镜锁构图复刻。')}</p>
        <div role="status" className="flex flex-wrap items-center gap-2 rounded-lg bg-panel px-3 py-3 text-sm">
          {pending ? <><Loader2 size={15} className="animate-spin" />{pending === 'run' ? t('正在拆解打法与分镜…') : t('正在估算')}</>
            : error ? <span className="text-hot">{error}</span>
              : <>{cuts.length} {t('镜头')}<strong className="ml-auto">{t('预计积分')} · {quote?.credits}</strong></>}
        </div>
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={close}>{pending === 'run' ? t('关闭') : t('取消')}</Button>
          <Button type="button" disabled={!!pending} onClick={() => run(quote == null)}>
            {quote == null && error ? t('重试') : t('确认并拆解')}
          </Button>
        </DialogFooter>
      </>}
    </DialogContent>
  </Dialog>
}

interface PanelProps {
  data: ViralBreakdownData
  duration?: number
  seek: (time: number) => void
  onApply: () => void
  onEnableShotRemake?: () => void
}

export function ViralBreakdownPanel({ data, duration, seek, onApply, onEnableShotRemake }: PanelProps) {
  const t = useT()
  const [expanded, setExpanded] = useState(true)
  const [copiedKey, setCopiedKey] = useState<string>('')
  const { playbook, shots, frames } = data

  const copyText = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text)
      setCopiedKey(key)
      toast.success(t('已复制提示词'))
      window.setTimeout(() => setCopiedKey(k => k === key ? '' : k), 1600)
    } catch {
      toast.error(t('复制失败，请手动选中复制'))
    }
  }

  const totalSec = duration ?? (shots.length ? shots[shots.length - 1].end : 0)
  const facts: Array<[string, string]> = [
    [t('开场钩子'), playbook.hook_type],
    [t('出镜'), playbook.presenter_label],
    [t('口播'), playbook.speech_type],
    [t('促销机制'), playbook.promo_mechanic],
    [t('时长'), totalSec > 0 ? `${totalSec.toFixed(1)}s` : ''],
    [t('开场'), playbook.opening],
    [t('目标痛点'), playbook.pain_point],
  ].filter(([, v]) => !!v?.trim()) as Array<[string, string]>

  return (
    <section className="viral-breakdown rounded-xl border border-line bg-panel/60 p-3.5" aria-label={t('这条视频的打法')}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button
          type="button"
          className="flex items-center gap-1.5 text-left text-xs font-bold text-editor-text"
          onClick={() => setExpanded(v => !v)}
          aria-expanded={expanded}
        >
          <Clapperboard size={14} className="text-mark" />
          <span>{t('这条视频的打法')}</span>
          <span className="rounded bg-sheet px-1.5 py-0.5 text-[10.5px] font-medium text-mute">
            {shots.length} {t('镜头')}
          </span>
          {expanded ? <ChevronUp size={13} className="text-mute" /> : <ChevronDown size={13} className="text-mute" />}
        </button>
        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            type="button"
            size="xs"
            variant="outline"
            onClick={() => void copyText('all', formatBreakdownPromptText(playbook, shots))}
          >
            {copiedKey === 'all' ? <Check size={12} /> : <Copy size={12} />}
            {t('复制全部提示词')}
          </Button>
          <Button type="button" size="xs" onClick={onApply}>
            <Wand2 size={12} />
            {t('一键填入分镜脚本')}
          </Button>
        </div>
      </div>

      {expanded && (
        <div className="mt-3 space-y-3">
          {/* Playbook structured card */}
          <div className="rounded-lg border border-line bg-sheet p-3">
            <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-xs sm:grid-cols-3">
              {facts.map(([label, value]) => (
                <div key={label} className="min-w-0">
                  <dt className="text-[10.5px] text-mute">{label}</dt>
                  <dd className="mt-0.5 font-medium text-editor-text wrap-anywhere">{value}</dd>
                </div>
              ))}
            </dl>
            {!!playbook.visual_elements?.length && (
              <div className="mt-2.5 flex flex-wrap items-center gap-1.5 border-t border-line/70 pt-2.5">
                <span className="text-[10.5px] text-mute">{t('画面元素')}</span>
                {playbook.visual_elements.map(el => (
                  <span key={el} className="rounded-md border border-line bg-panel px-2 py-0.5 text-[11px] text-editor-text">
                    {el}
                  </span>
                ))}
              </div>
            )}
            {playbook.summary && (
              <p className="mt-2.5 border-t border-line/70 pt-2 text-xs leading-relaxed text-mute">
                {playbook.summary}
              </p>
            )}
          </div>

          {/* Per-shot SHOTS breakdown */}
          <div className="space-y-2">
            <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wide text-mute">
              <span>SHOTS · {shots.length}</span>
              {onEnableShotRemake && (
                <button type="button" className="text-mark hover:underline" onClick={onEnableShotRemake}>
                  {t('用这组分镜开启逐镜锁构图复刻')} →
                </button>
              )}
            </div>
            <div className="max-h-[340px] space-y-2 overflow-y-auto pr-0.5">
              {shots.map((shot, i) => {
                const thumb = frames?.[i]
                const shotCopy = [
                  shot.frame_prompt && `Frame: ${shot.frame_prompt}`,
                  shot.motion_prompt && `Motion: ${shot.motion_prompt}`,
                ].filter(Boolean).join('\n')
                return (
                  <div key={shot.index} className="rounded-lg border border-line bg-sheet p-2.5 text-xs">
                    <div className="flex items-start gap-2.5">
                      {thumb?.url && (
                        <button
                          type="button"
                          onClick={() => seek(thumb.at)}
                          title={t('跳到该镜位置')}
                          className="h-16 w-11 shrink-0 overflow-hidden rounded-md border border-line bg-black"
                        >
                          <img src={normalizeMediaUrl(thumb.url)} alt={`Shot ${shot.index}`} className="size-full object-cover" />
                        </button>
                      )}
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => seek(shot.start + Math.min(0.1, (shot.end - shot.start) / 2))}
                            className="font-bold text-editor-text hover:text-mark"
                          >
                            Shot {shot.index}
                          </button>
                          <span className="rounded bg-panel px-1.5 py-0.5 text-[10.5px] tabular-nums text-mute">
                            {shot.start.toFixed(1)}–{shot.end.toFixed(1)}s
                          </span>
                          {shot.shot_type && (
                            <span className="rounded bg-lime/25 px-1.5 py-0.5 text-[10.5px] font-medium text-editor-text">
                              {shot.shot_type}
                            </span>
                          )}
                          {shot.framing && <span className="text-[11px] text-mute">{shot.framing}</span>}
                          {shotCopy && (
                            <button
                              type="button"
                              className="ml-auto inline-flex items-center gap-1 text-[11px] text-mute hover:text-editor-text"
                              onClick={() => void copyText(`shot-${shot.index}`, shotCopy)}
                            >
                              {copiedKey === `shot-${shot.index}` ? <Check size={11} /> : <Copy size={11} />}
                              {t('复制')}
                            </button>
                          )}
                        </div>
                        {shot.visual && (
                          <p className="leading-relaxed text-editor-text">
                            <span className="mr-1.5 font-semibold text-mute">{t('画面')}</span>
                            {shot.visual}
                          </p>
                        )}
                        {shot.speech && (
                          <p className="leading-relaxed text-mute">
                            <span className="mr-1.5 font-semibold text-editor-text">{t('口播')}</span>
                            {shot.speech}
                          </p>
                        )}
                        {(shot.frame_prompt || shot.motion_prompt) && (
                          <details className="pt-0.5">
                            <summary className="cursor-pointer text-[11px] text-mute hover:text-editor-text">
                              {t('查看首帧与运镜英文提示词')}
                            </summary>
                            <div className="mt-1.5 space-y-1 rounded-md bg-panel p-2 font-mono text-[11px] leading-relaxed text-mute" data-i18n-skip>
                              {shot.frame_prompt && <div><strong className="text-editor-text">Frame:</strong> {shot.frame_prompt}</div>}
                              {shot.motion_prompt && <div><strong className="text-editor-text">Motion:</strong> {shot.motion_prompt}</div>}
                            </div>
                          </details>
                        )}
                      </div>
                    </div>
                  </div>
                )
              })}
            </div>
          </div>
        </div>
      )}
    </section>
  )
}
