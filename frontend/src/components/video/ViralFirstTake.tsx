import { useEffect, useRef, useState, type RefObject } from 'react'
import { Loader2 } from 'lucide-react'
import { estimateFlowRerun } from '@/api/flows'
import { Button } from '@/components/ui/button'
import { cleanError } from '@/lib/brand'
import { firstApproval, type pendingFirstTake } from '@/lib/viralFirstTake'
import { normalizeMediaUrl } from '@/lib/media'
import { useT } from '@/stores/locale'

type Preview = NonNullable<ReturnType<typeof pendingFirstTake>>

// Keyed by run and approval token. Opening a link never submits work or even
// requests a quote. A new attempt or failed submission needs a fresh estimate.
export function ViralFirstTake({ preview, player, busy, proceed }: {
  player: RefObject<HTMLVideoElement | null>
  preview: Preview
  busy: boolean
  proceed: (from: string, overrides: Preview['overrides'], maxCredits: number) => Promise<void>
}) {
  const t = useT()
  const [choices, setChoices] = useState<Record<string, number | 'tail'>>(() =>
    Object.fromEntries(preview.boundaries.filter(b => b.suggested).map(b => [b.ref, 'tail' as const])))
  const [credits, setCredits] = useState<number>()
  const overrides = firstApproval(preview.from, preview.token, choices)
  const update = (ref: string, value?: number | 'tail') => {
    if (busy || request.current) return
    setCredits(undefined)
    setError('')
    const next = { ...choices }
    if (value == null) delete next[ref]
    else next[ref] = value
    setChoices(next)
  }
  const pick = (ref: string) => {
    const video = player.current
    if (!video || video.seeking || video.readyState < 2 || video.currentTime >= video.duration) {
      setError('请先暂停在要接续的画面')
      return
    }
    video.pause()
    update(ref, Math.floor(video.currentTime * 1000) / 1000)
  }
  const [pricing, setPricing] = useState(false)
  const [error, setError] = useState('')
  const request = useRef<AbortController | null>(null)
  useEffect(() => () => request.current?.abort(), [])

  const estimate = async () => {
    if (busy || request.current) return
    const controller = new AbortController()
    request.current = controller
    setPricing(true)
    setError('')
    try {
      const { runId, index, from } = preview
      const quote = await estimateFlowRerun(runId, index, { from, overrides }, controller.signal)
      if (controller.signal.aborted) return
      if (!Number.isFinite(quote.credits) || quote.credits < 0) throw new Error('暂时无法估算积分')
      setCredits(quote.credits)
    } catch (err: any) {
      if (!controller.signal.aborted) setError(cleanError(err?.message) || '暂时无法估算积分')
    } finally {
      request.current = null
      if (!controller.signal.aborted) setPricing(false)
    }
  }
  return <div className="space-y-3 rounded-xl border border-line bg-panel p-3" data-testid="viral-first-take">
    {preview.guide ? <div className="flex items-center gap-3">
      <img src={normalizeMediaUrl(preview.guide)} alt={t('统一参考图')} className="h-28 w-20 shrink-0 rounded-lg bg-black object-contain" />
      <p className="text-sm leading-relaxed">{t('对照参考图核对首段的人物、商品和场景。确认后保留首段，只生成剩余片段。')}</p>
    </div> : <p className="text-sm leading-relaxed">{t('请核对首段的服装和动作。继续后沿用此片段，只生成剩余部分。')}</p>}
    {preview.boundaries.length > 0 && <fieldset disabled={busy || pricing} className="space-y-2 border-t border-line pt-3 text-xs">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <strong className="text-sm">{t('接续上一段')}</strong>
        <span className="text-muted-foreground">{t('仅选连续动作。换景或切换人物时留空。')}</span>
      </div>
      {preview.boundaries.map(({ ref, at, index, available }) => {
        const value = choices[ref]
        return <div key={ref} className="flex flex-wrap items-center gap-x-3 gap-y-1 tabular-nums">
          <label className="flex items-center gap-2">
            <input type="checkbox" className="size-4 accent-current" checked={value != null} disabled={!available}
              onChange={e => update(ref, e.target.checked ? 'tail' : undefined)} />
            <span>{index} → {index + 1} · {at.toFixed(2)} s</span>
          </label>
          {!available ? <span>{t('模型没有可用的额外参考图位置')}</span> : value != null && <>
            <span>{value === 'tail' ? t('自动取剪辑尾帧') : value.toFixed(3) + ' s'}</span>
            {index === 1 && <button type="button" className="text-mark hover:underline" onClick={() => pick(ref)}>
              {t('使用播放器当前帧')}
            </button>}
            {typeof value === 'number' && <button type="button" className="text-mark hover:underline" onClick={() => update(ref, 'tail')}>
              {t('恢复自动')}
            </button>}
          </>}
        </div>
      })}
      {!!Object.keys(choices).length && <p className="leading-relaxed text-muted-foreground">
        {t('将上一段的画面作为下一段的起始姿势参考。相连片段会依次生成。')}
      </p>}
    </fieldset>}
    {error && <p role="alert" className="text-xs text-hot">{t(error)}</p>}
    <div className="flex flex-wrap items-center gap-3">
      {credits == null ? <Button size="sm" type="button" disabled={busy || pricing} onClick={() => void estimate()}>
        {pricing && <Loader2 size={14} className="animate-spin" />}
        {t(pricing ? '正在估算' : '估算剩余积分')}
      </Button> : <>
        <strong role="status" className="text-sm tabular-nums">{t('预计积分')} · {credits}</strong>
        <Button size="sm" type="button" disabled={busy} onClick={() => {
          setCredits(undefined)
          void proceed(preview.from, overrides, credits)
        }}>{t('确认生成剩余片段')}</Button>
        <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => setCredits(undefined)}>{t('取消')}</Button>
      </>}
    </div>
  </div>
}
