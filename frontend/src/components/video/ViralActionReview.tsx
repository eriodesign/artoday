import { modelNameForCode } from '@/lib/models'
import { useEngineStore } from '@/stores/engine'
import { useEffect, useRef, useState } from 'react'
import { reviewVideoActions, type ActionVerdict } from '@/api/videoAnalysis'
import { Button } from '@/components/ui/button'
import { cleanError } from '@/lib/brand'
import { actionTargets, type DeliveryShot } from '@/lib/viralDelivery'
import { actionVerdictLabels as labels } from '@/lib/viralAutoEdit'
import { useBillingStore } from '@/stores/billing'
import { useLocale, useT } from '@/stores/locale'

type Props = {
  project?: string
  source: string
  url: string
  shots: DeliveryShot[]
  busy: boolean
  select: (index: number, at: number) => void
}

export function ViralActionReview({ project, source, url, shots, busy, select }: Props) {
  const t = useT()
  const language = useLocale()
  const request = useRef<AbortController | null>(null)
  const [pricing, setPricing] = useState(false)
  const models = useEngineStore(s => s.models)
  const [quote, setQuote] = useState<{ credits: number; model: string }>()
  const [error, setError] = useState('')
  const [checks, setChecks] = useState<ActionVerdict[]>()
  const [all, setAll] = useState(false)
  const targets = actionTargets(shots)
  useEffect(() => () => request.current?.abort(), [])
  if (shots.length > 24 || targets.length > 64 || targets.some((x, i) => i && x.at <= targets[i - 1].at)) return null

  const submit = async () => {
    if (busy || request.current) return
    const controller = new AbortController()
    request.current = controller
    setError('')
    setPricing(true)
    try {
      const reply = await reviewVideoActions({
        project_id: project, video_url: url, language, shots: shots.map(({ start, end }) => ({ start, end })),
        action_review: { source_url: source, targets },
        ...(quote ? { dry_run: false, model: quote.model, max_credits: quote.credits } : { dry_run: true }),
      }, controller.signal)
      if (controller.signal.aborted) return
      if (reply.action_review !== true || !Number.isFinite(reply.credits) || reply.credits < 0 || !reply.model) throw new Error(t('核对失败'))
      if (!quote) {
        setQuote({ credits: reply.credits, model: reply.model })
        return
      }
      if (reply.model !== quote.model || reply.checks?.length !== targets.length ||
          reply.checks.some((c, i) => c.index !== i + 1 || !Object.hasOwn(labels, c.status))) throw new Error(t('核对失败'))
      setChecks(reply.checks)
      setAll(reply.checks.every(c => c.status === 'match'))
      setQuote(undefined)
    } catch (e) {
      if (!controller.signal.aborted) {
        setError(cleanError(e instanceof Error ? e.message : '') || t('核对失败'))
        setQuote(undefined)
      }
    } finally {
      if (quote) void useBillingStore.getState().loadSummary().catch(() => {})
      if (!controller.signal.aborted) {
        request.current = null
        setPricing(false)
      }
    }
  }

  const flagged = checks?.filter(c => c.status !== 'match') ?? []
  return <div className="space-y-2 rounded-lg bg-panel p-2.5" data-testid="viral-action-review">
    <div className="flex flex-wrap items-center gap-2">
      <strong className="mr-auto">{t('逐镜动作核对')} · {targets.length}</strong>
      {checks ? <>
        <span>{t('需重看')} · {flagged.length}</span>
        {!!flagged.length && <Button type="button" size="xs" variant="outline" onClick={() => setAll(!all)}>
          {t(all ? '只看异常' : '查看全部')}
        </Button>}
      </> : <>
        {quote && <span>{modelNameForCode(models, quote.model)} · {t('预计积分')} {quote.credits}</span>}
        {quote && !pricing && <Button type="button" size="xs" variant="ghost" onClick={() => setQuote(undefined)}>{t('取消')}</Button>}
        <Button type="button" size="xs" variant={quote ? 'default' : 'outline'} disabled={busy || pricing} onClick={() => void submit()}>
          {t(pricing ? quote ? '正在分析成片…' : '正在估算' : quote ? '确认核对动作' : '预计积分')}
        </Button>
      </>}
    </div>
    <p className="text-mute">{t('把原片和成片并排静音送给模型，检查动作和时机。结果供复核，不自动勾选。')}</p>
    {error && <p role="alert" className="text-hot">{t(error)}</p>}
    {checks && <div className="max-h-64 space-y-1 overflow-y-auto">
      {(all ? checks : flagged).map(c => {
        const x = targets[c.index - 1]
        const timed = shots[x.shot - 1].events.length > 0
        const diff = c.observed_sec == null ? null : c.observed_sec - x.at
        return <div key={c.index} className="flex flex-wrap items-center gap-2 rounded-lg bg-sheet px-2 py-1.5">
          <button type="button" className="min-w-40 flex-1 text-left" onClick={() => select(x.shot - 1, x.at)}>
            <strong className={c.status === 'match' ? '' : 'text-hot'}>{x.shot} · {x.at.toFixed(2)}s · {t(labels[c.status])}</strong>
            {x.note && <span className="ml-2">{x.note}</span>}
            <span className="mt-1 block text-mute">{c.evidence}</span>
          </button>
          {diff != null && timed && <Button type="button" size="xs" variant="outline" onClick={() => select(x.shot - 1, c.observed_sec!)}>
            {c.observed_sec!.toFixed(2)}s ({diff > 0 ? '+' : ''}{diff.toFixed(2)}s)
          </Button>}
        </div>
      })}
    </div>}
  </div>
}
