import { useEffect, useMemo, useState } from 'react'
import { Loader2, RefreshCw } from 'lucide-react'
import { estimateFlowRerun, type FlowRun } from '@/api/flows'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { cleanError } from '@/lib/brand'
import { formatCost, type ModelOption } from '@/lib/models'
import { directorRetry, failedViralTakes, pendingViralTakes, viralRetryChoices, type RetryChoice } from '@/lib/viralRetry'
import { useT } from '@/stores/locale'

type Props = {
  run: FlowRun
  models: ModelOption[]
  busy: boolean
  rerun: (from: string, overrides: RetryChoice['overrides'], maxCredits: number) => Promise<void>
}

export function ViralRetry({ run, models, busy, rerun }: Props) {
  const t = useT()
  const takes = useMemo(() => failedViralTakes(run), [run])
  const pending = useMemo(() => pendingViralTakes(run, takes), [run, takes])
  const choices = useMemo(() => viralRetryChoices(takes, models), [takes, models])
  const original = useMemo(() => directorRetry(run), [run])
  const [open, setOpen] = useState(false)
  const [selection, setSelection] = useState('')
  const [quote, setQuote] = useState<{ choice: Pick<RetryChoice, 'from' | 'overrides'>; credits?: number; error?: string }>()
  const key = (choice: RetryChoice) => choice.model.code + ':' + choice.resolution
  const choice = selection === 'original' ? original : choices.find(c => key(c) === selection)
  const result = choice && quote?.choice === choice ? quote : undefined
  const credits = result?.credits
  useEffect(() => {
    if (!open || !choice) return
    const controller = new AbortController()
    const { from, overrides } = choice
    setQuote(undefined)
    void estimateFlowRerun(run.id, run.items[0].index, { from, overrides }, controller.signal).then(data => {
      if (controller.signal.aborted) return
      if (!Number.isFinite(data.credits) || data.credits < 0) throw new Error(t('暂时无法估算积分'))
      setQuote({ choice, credits: data.credits })
    }).catch(e => {
      if (!controller.signal.aborted) setQuote({ choice, error: t(cleanError(e.message) || '暂时无法估算积分') })
    })
    return () => controller.abort()
  }, [open, choice, run, t])
  if (!takes.length && !original) return null
  const title = t(original ? '重试失败项' : '仅为失败片段换模型')
  return <Dialog open={open} onOpenChange={setOpen}>
    <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => {
      setSelection(original ? 'original' : '')
      setQuote(undefined)
      setOpen(true)
    }}><RefreshCw size={14} />{title}</Button>
    <DialogContent className="native">
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>{original
          ? <>{t('报价包含失败项、尚未完成的步骤和受影响的计划接续片段。')}
              {!!pending.length && <> {t('等待生成')} {pending.map(i => '#' + i).join(', ')}</>}</>
          : pending.length
          ? <>{t('继续运行')} · {t('等待生成')} {pending.map(i => '#' + i).join(', ')} · {t('按实际调用结算')}</>
          : t('只重新分析和生成以下片段，保留原切点和已完成片段。不同模型的音色和画面可能不同。')}</DialogDescription>
      </DialogHeader>
      <div className="flex flex-wrap gap-2 text-xs tabular-nums">
        {takes.map(take => <span key={take.index} className="rounded-md bg-panel px-3 py-2">
          {pending.length > 0 && t('失败')} #{take.index} · {take.start}–{take.end}s · {t('生成')} {take.duration}s
        </span>)}
      </div>
      {choices.length || original ? <>
        {!!choices.length && <Select value={selection} onValueChange={value => { setQuote(undefined); setSelection(value) }}>
          <SelectTrigger aria-label={t('选择视频模型')}><SelectValue placeholder={t('选择视频模型')} /></SelectTrigger>
          <SelectContent>
            {original && <SelectItem value="original">{t('沿用原模型')}</SelectItem>}
            {choices.map(c => <SelectItem key={key(c)} value={key(c)}>
            {c.model.label} · {c.resolution}
          </SelectItem>)}</SelectContent>
        </Select>}
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs" role="status">
          {run.max_cost_usd > 0 && <span>{t('任务剩余预算')} · {formatCost(Math.max(0, run.max_cost_usd - run.cost_usd))}</span>}
          {result?.error ? <strong className="text-hot">{result.error}</strong>
            : credits != null ? <strong>{t('预计积分')} · {credits}</strong>
              : choice && <span className="inline-flex gap-2"><Loader2 size={14} className="animate-spin" />{t('正在估算')}</span>}
        </div>
      </> : <p className="text-sm text-mute">{t('没有其他模型能同时支持这些片段的时长和参考素材。')}</p>}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={() => setOpen(false)}>{t('取消')}</Button>
        <Button type="button" disabled={busy || credits == null} onClick={() => {
          if (choice && credits != null) {
            setOpen(false)
            void rerun(choice.from, choice.overrides, credits)
          }
        }}>{t('确认重试')}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
}
