import { useEffect, useMemo, useRef, useState } from 'react'
import { estimateFlowRerun, type FlowRun } from '@/api/flows'
import { useTeam } from '@/api/work'
import { Button } from '@/components/ui/button'
import { ViralActionReview } from './ViralActionReview'
import { deliveryPlan, reviewAt, takeTiming } from '@/lib/viralDelivery'
import { completedTakeChoices, type RetryChoice } from '@/lib/viralRetry'
import { useEngineStore } from '@/stores/engine'
import { useT } from '@/stores/locale'
import { useViralCuts } from './useViralCuts'

export type Retake = (ref: string, overrides: Record<string, Record<string, unknown>>, credits: number) => Promise<void>
export type ReviewFocus = { at: number; showRetake?: boolean }
type Props = { source?: string; run: FlowRun; url: string; busy: boolean; focus?: ReviewFocus; compareAt: (at: number) => void; rerun: Retake }
const checks = ['商品一致性', '口播台词', '价格与字幕'] as const
type Marks = Record<string, boolean>

export function ViralAcceptance(props: Props) {
  const { uid, team } = useTeam()
  const item = props.run.items[0]
  const film = item && deliveryPlan(props.run, item)
  if (!film || props.run.own_run === false || props.run.work_id || props.run.items.length !== 1) return null
  const id = JSON.stringify(['viral-qa-1', uid, team, props.run.id, item.index, item.attempts, props.run.finished_at])
  return <Inspector key={id} {...props} film={film} id={id} />
}

function Inspector({ run, url, source, busy, compareAt, focus, rerun, id, film }: Props & {
  id: string; film: NonNullable<ReturnType<typeof deliveryPlan>>
}) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const retake = useRef<HTMLDivElement>(null)
  const [marks, setMarks] = useState<Marks>(() => {
    try { return JSON.parse(localStorage.getItem(id) || '{}') ?? {} } catch { return {} }
  })
  const models = useEngineStore(s => s.models)
  const [selection, setSelection] = useState('')
  const [quote, setQuote] = useState<{ ref: string; choice?: RetryChoice; credits?: number; error?: boolean }>()
  const { shots } = film
  const timings = takeTiming(run.items[0].steps?.findLast(s => s.ref === film.final.ref && s.status === 'done')?.result)
  const sameClock = run.meta?.viral_video?.controls?.followSource || run.meta?.viral_stage === 'shot_render'
  const location = reviewAt(film, focus?.at ?? 0)
  const { take, shared, range } = location
  const approved = film.final.args?.viral_preview_first === true
  const clips = film.final.inputs?.filter(input => input.arg === 'clips') ?? []
  const link = take && run.items[0].steps?.findLast(s => s.ref === take.ref && s.status === 'done')?.result?.continuation
  const successor = take && run.items[0].steps?.find(s => s.status === 'done' && s.result?.continuation?.from === take.ref)
  const boundary = take && clips.findIndex(input => input.from === 'node:' + take.ref)
  const index = Math.max(0, location.index)
  const shot = shots[index]
  const choices = useMemo(() => take ? completedTakeChoices(run, take.ref, models) : [], [run, take?.ref, models])
  const key = (c: RetryChoice) => c.model.code + ':' + c.resolution
  const choice = choices.find(c => key(c) === selection)
  const current = run.items[0].overrides?.[take?.ref ?? '']?.model ??
    run.graph?.nodes?.find(n => n.ref === take?.ref)?.args?.model
  const report = useViralCuts(open ? { url, name: run.title, sourceKind: 'library' } : null, film.duration, true, true)
  const peaks = report.cuts.flatMap(c => c.performance?.motion_peaks ?? [])
  const status = (i: number) => {
    const actions = shots[i].events.map(e => '@' + e.at)
    const required = [...checks, ...(actions.length ? actions : ['逐镜动作'])]
    return required.some(c => marks[i + c] === false) ? '需重看'
      : required.every(c => marks[i + c] === true) ? '通过' : '待验收'
  }
  const mark = (c: string) => <span className="inline-flex gap-1">
    {[true, false].map(pass => <Button key={String(pass)} size="xs" type="button"
      variant={marks[index + c] === pass ? 'secondary' : 'outline'} aria-pressed={marks[index + c] === pass}
      onClick={() => {
        const next = { ...marks }
        if (next[index + c] === pass) delete next[index + c]
        else next[index + c] = pass
        setMarks(next)
        try { localStorage.setItem(id, JSON.stringify(next)) } catch { /* Private browsing */ }
      }}>{t(pass ? '通过' : '需重看')}</Button>)}
  </span>
  useEffect(() => {
    setSelection('')
    setQuote(undefined)
    if (!focus?.showRetake) return
    setOpen(true)
    const frame = requestAnimationFrame(() => retake.current?.scrollIntoView({ block: 'center' }))
    return () => cancelAnimationFrame(frame)
  }, [focus])
  const select = (_: number, at: number) => compareAt(at)
  const ref = quote?.ref
  const request = quote?.choice
  useEffect(() => {
    if (!ref) return
    const controller = new AbortController()
    void estimateFlowRerun(run.id, run.items[0].index, { from: request?.from ?? ref, overrides: request?.overrides ?? {} }, controller.signal)
      .then(({ credits }) => {
        if (!Number.isFinite(credits) || credits < 0) throw new Error()
        if (!controller.signal.aborted) setQuote({ ref, choice: request, credits })
      }).catch(() => { if (!controller.signal.aborted) setQuote({ ref, choice: request, error: true }) })
    return () => controller.abort()
  }, [ref, request, run.id, run.items[0].index])
  return <>
    <Button type="button" variant="outline" size="sm" aria-expanded={open} onClick={() => {
      setOpen(!open)
      setQuote(undefined)
    }}>{t('成片验收')} · {shots.filter((_, i) => status(i) === '通过').length}/{shots.length}</Button>
    <section hidden={!open} className="w-full min-w-0 space-y-3 rounded-xl border border-line p-3 text-xs">
      {timings.length > 0 && <div className="flex flex-wrap items-center gap-1.5">
        <strong>{t('音画同步调速')}</strong>
        {timings.map(row => <span key={row.take} className="rounded-lg bg-panel px-2 py-1 tabular-nums">
          {row.take} · {row.start.toFixed(2)}–{row.end.toFixed(2)}s · {row.rate.toFixed(2)}×
          {row.check && <span className="ml-1 text-hot">{t('请检查尾音')}</span>}
        </span>)}
      </div>}
      {sameClock && source && <ViralActionReview key={JSON.stringify([url, source])} source={source} url={url}
        project={run.project_id} shots={shots} busy={busy} select={select} />}
      {open && <>
      <div className="flex flex-wrap gap-1">{shots.map((s, i) =>
        <Button key={i} type="button" size="xs" variant={i === index ? 'secondary' : 'outline'}
          aria-pressed={i === index} onClick={() => select(i, s.start)}>
          {i + 1} · {s.start.toFixed(2)}s · {t(status(i))}
        </Button>)}</div>
      <p>{shot.action}</p>
      {shot.speech && <p className="text-mute">{shot.speech}</p>}
      {shot.events.map(e => {
        const at = Math.min(shot.end - .001, shot.start + e.at)
        const nearby = peaks.some(p => p >= shot.start && p < shot.end && Math.abs(p - at) <= .3)
        return <div key={e.at} className="flex flex-wrap items-center gap-2">
          <button type="button" onClick={() => select(index, at)}
            className="flex min-w-40 flex-1 flex-wrap gap-2 rounded-lg bg-panel p-2 text-left hover:bg-lime/20">
            <b className="tabular-nums">{at.toFixed(2)}s</b><span className="flex-1">{e.note}</span>
            <span className="text-mute">{report.loading ? t('正在分析成片…') :
              peaks.length ? t(nearby ? '附近有运动峰值' : '未匹配峰值') : t('待验收')}</span>
          </button>
          {mark('@' + e.at)}
        </div>
      })}
      <p className="text-mute">{t('运动峰值只提示时机，请对照原片确认动作。勾选结果保存在此浏览器。')}</p>
      <div className="grid gap-1 sm:grid-cols-2">{(shot.events.length ? checks : ['逐镜动作', ...checks]).map(c => <div key={c} className="flex items-center gap-1">
        <span className="mr-auto">{t(c)}</span>
        {mark(c)}
      </div>)}</div>
      {approved && !take && (focus?.at ?? 0) < Number(film.final.args?.viral_durations?.[0]) &&
        <p className="text-mute">{t('首段已确认，保留原素材。')}</p>}
      {take && range && run.status === 'done' && <div ref={retake} data-testid="viral-retake" className="flex flex-wrap items-center gap-2 border-t border-line pt-2">
        {approved && boundary != null && boundary > 0 && Number.isFinite(link?.at) &&
          <p className="w-full text-mute">{t('接续上一段')} · {boundary} → {boundary + 1} · {link.at.toFixed(3)} s</p>}
        {approved && successor && <p className="w-full text-hot">
          {t('下一段沿用旧画面。重做后请复查接缝。')}
        </p>}
        {shared.length > 1 && <p className="w-full text-mute">
          {t('这些镜头共用一个生成片段，会一起重做。')} {shared.map(i => i + 1).join(' / ')}
        </p>}
        {range.count > 1 && <p className="w-full text-hot">
          {t('第 {first}–{last} 段一起重做，报价包含按计划接续的全部片段，即使上次跳过了接续。')
            .replace('{first}', String(range.first)).replace('{last}', String(range.last))}
          {choice && <> {t('更换模型仅影响当前段，后续片段沿用各自的模型。')}</>}
        </p>}
        {range.affected.some(i => status(i) === '通过') && <p className="w-full text-hot">
          {t('重做范围包含已通过的镜头。')}
        </p>}
        <span>{t('重做范围')} · {range.start.toFixed(2)}–{range.end.toFixed(2)}s</span>
        {!!choices.length && <select aria-label={t('选择视频模型')} className="max-w-full rounded-lg border border-line bg-panel px-2 py-1"
          disabled={busy} value={selection} onChange={e => { setSelection(e.target.value); setQuote(undefined) }}>
          <option value="">{models.find(m => m.code === current)?.label ?? current ?? t('默认模型')}</option>
          {choices.map(c => <option key={key(c)} value={key(c)}>{c.model.label} · {c.resolution}</option>)}
        </select>}
        {!quote || quote.error ? <Button size="xs" type="button" variant="outline" disabled={busy}
          onClick={() => setQuote({ ref: take.ref, choice })}>{t('估算重做积分')}</Button> :
          quote.credits == null ? t('正在估算') : quote.ref === take.ref && <>
            <span>{t('预计积分')} · {quote.credits}</span>
            <Button size="xs" type="button" disabled={busy} onClick={() => {
              setQuote(undefined)
              void rerun(quote.choice?.from ?? quote.ref, quote.choice?.overrides ?? {}, quote.credits!)
            }}>{range.count > 1 ? t('确认重做 {n} 段').replace('{n}', String(range.count)) : t('确认重做此段')}</Button>
            <Button size="xs" type="button" variant="outline" onClick={() => setQuote(undefined)}>{t('取消')}</Button>
          </>}
        {quote?.error && <span role="alert">{t('暂时无法估算积分')}</span>}
      </div>}
    </>}</section>
  </>
}
