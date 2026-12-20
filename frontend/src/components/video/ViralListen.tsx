import { useLayoutEffect, useRef, useState } from 'react'
import { AudioLines, Loader2 } from 'lucide-react'
import { interpretVideo } from '@/api/videoAnalysis'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { cleanError } from '@/lib/brand'
import { toast } from '@/lib/toast'
import { alignedPerformance, applyPerformance } from '@/lib/viralPerformance'
import type { ViralShot } from '@/lib/viralDirection'
import { useBillingStore } from '@/stores/billing'
import { useLocaleStore, useT } from '@/stores/locale'

interface Props {
  url: string
  language: string
  shots: ViralShot[]
  cuts: { start: number; end: number }[]
  apply: (shots: ViralShot[]) => void
}

// This optional multimodal pass is billed separately. Never start it on
// upload, mount, dialog open, or after a failed request without confirmation.
export function ViralListen({ url, language, shots, cuts, apply }: Props) {
  const t = useT()
  const locale = useLocaleStore(s => s.locale)
  const [open, setOpen] = useState(false)
  const [pending, setPending] = useState<'estimate' | 'listen'>()
  const [quote, setQuote] = useState<{ credits: number; model?: string }>()
  const [error, setError] = useState('')
  const request = useRef<AbortController | null>(null)
  const latest = useRef({ shots, apply })
  useLayoutEffect(() => { latest.current = { shots, apply } }, [shots, apply])
  useLayoutEffect(() => () => request.current?.abort(), [])
  const ready = alignedPerformance(shots, cuts)
  const available = cuts.length > 0 && cuts.length <= 24 && cuts[cuts.length - 1].end <= 120
  const filled = shots.every(s => s.tone?.trim() && s.action.trim() && s.accent?.trim())
  const run = async (estimate: boolean) => {
    if (request.current || !ready || !available || filled || (!estimate && quote == null)) return
    const controller = new AbortController()
    request.current = controller
    setPending(estimate ? 'estimate' : 'listen')
    setError('')
    try {
      const result = await interpretVideo({
        video_url: url, language: locale, shots: cuts.map(({ start, end }) => ({ start, end })),
        ...(estimate ? { dry_run: true } : { dry_run: false, max_credits: quote!.credits, model: quote!.model }),
      }, controller.signal)
      if (controller.signal.aborted) return
      if (!Number.isFinite(result.credits) || result.credits < 0) throw new Error(t('分析失败'))
      if (estimate) return setQuote({ credits: result.credits, model: result.model })
      const merged = applyPerformance(latest.current.shots, result.shots ?? [], language)
      if (!merged) throw new Error(t('分镜已变化，未应用听辨结果'))
      latest.current.apply(merged)
      setOpen(false)
      toast.success(t('已带入逐镜控制') + ' · ' + result.credits + ' ' + t('积分'))
    } catch (e) {
      if (controller.signal.aborted) return
      setQuote(undefined)
      const message = e instanceof Error ? e.message : ''
      setError(message === t('参考视频未通过内容审核，请检查素材后重试') ? message : cleanError(message) || t('分析失败'))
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
      {pending ? <Loader2 size={14} className="animate-spin" /> : <AudioLines size={14} />}
      {pending === 'listen' ? t('正在听辨原片…') : t('听辨口播与动作')}
    </button>
    <DialogContent className="native">
      <DialogHeader>
        <DialogTitle>{t('听辨口播与动作')}</DialogTitle>
        <DialogDescription>{t('逐镜分析原片，只补全空白的语气、口音和动作。保留现有编辑，不复制台词。')}</DialogDescription>
      </DialogHeader>
      {!available || !ready || filled ? <p className="text-sm">{filled ? t('本次分镜已全部填写') : t('请使用原片切点，最多 24 镜、120 秒。')}</p>
        : <>
          <p className="text-xs text-mute">{t('仅在口播语言一致时带入口音。模型可能误判，请回放核对。')}</p>
          <div role="status" className="flex flex-wrap items-center gap-2 rounded-lg bg-panel px-3 py-3 text-sm">
            {pending ? <><Loader2 size={15} className="animate-spin" />{pending === 'listen' ? t('正在听辨原片…') : t('正在估算')}</>
              : error ? <span className="text-hot">{error}</span>
                : <>{cuts.length} {t('镜头')}<strong className="ml-auto">{t('预计积分')} · {quote?.credits}</strong></>}
          </div>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={close}>{pending === 'listen' ? t('关闭') : t('取消')}</Button>
            <Button type="button" disabled={!!pending} onClick={() => run(quote == null)}>
              {quote == null && error ? t('重试') : t('确认并运行')}
            </Button>
          </DialogFooter>
        </>}
    </DialogContent>
  </Dialog>
}
