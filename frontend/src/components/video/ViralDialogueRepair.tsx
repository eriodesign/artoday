import { useEffect, useState } from 'react'
import { Loader2, Speech } from 'lucide-react'
import { estimateFlowRerun, type FlowRun } from '@/api/flows'
import { useTeam } from '@/api/work'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { cleanError } from '@/lib/brand'
import { directorDialogueRepair } from '@/lib/viralRetry'
import { useT } from '@/stores/locale'
import type { Retake } from './ViralAcceptance'

type Props = { run: FlowRun; busy: boolean; rerun: Retake }

export function ViralDialogueRepair(props: Props) {
  const { run, rerun } = props
  const { uid, team } = useTeam()
  const item = run.items?.[0]
  if (!rerun || run.own_run === false || run.work_id || run.status !== 'done' || run.items?.length !== 1 ||
    !item?.final?.some(out => out.kind === 'video' && out.url)) return null
  const repair = directorDialogueRepair(run)
  if (!repair) return null
  // A refreshed film can use the same run ID. Never transfer its old quote.
  const key = JSON.stringify([uid, team, run.id, item.index, item.attempts, run.finished_at, repair.from, repair.count])
  return <RepairQuote key={key} {...props} {...repair} />
}

function RepairQuote({ run, busy, rerun, from, count }: Props & { from: string; count: number }) {
  const t = useT()
  const index = run.items[0].index
  const [open, setOpen] = useState(false)
  const [quote, setQuote] = useState<{ credits: number } | { error: string }>()
  const credits = quote && 'credits' in quote ? quote.credits : undefined
  useEffect(() => {
    if (!open) return
    const controller = new AbortController()
    void estimateFlowRerun(run.id, index, { from, overrides: {} }, controller.signal).then(result => {
      if (controller.signal.aborted) return
      if (!Number.isFinite(result.credits) || result.credits < 0) throw new Error()
      setQuote({ credits: result.credits })
    }).catch(error => {
      if (!controller.signal.aborted) setQuote({ error: cleanError(error?.message) || '暂时无法估算积分' })
    })
    return () => controller.abort()
  }, [open, run.id, index, from])

  return <div data-testid="viral-dialogue-repair" className="flex flex-wrap items-center gap-2 rounded-lg bg-editor-surface-2 p-3 text-xs leading-relaxed">
    <Speech size={15} className="shrink-0 text-mark" />
    <span className="min-w-0 flex-1 basis-40">{t('相邻片段的口播草稿可能重复')}</span>
    <Dialog open={open} onOpenChange={next => { setQuote(undefined); setOpen(next) }}>
      <DialogTrigger asChild>
        <Button type="button" size="xs" variant="outline" disabled={busy} className="max-w-full whitespace-normal">
          {t('估算口播修复积分')}
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t('修复重复口播')}</DialogTitle>
          <DialogDescription>
            {count === 1 ? t('将重新编排口播，重新生成并替换 1 个片段。')
              : t('将重新编排口播，重新生成并替换 {n} 个片段。').replace('{n}', String(count))}
            {' '}{t('请先下载保存原版。')}
          </DialogDescription>
        </DialogHeader>
        <div className="text-sm tabular-nums" role="status">
          {quote && 'error' in quote ? <span className="text-hot">{t(quote.error)}</span>
            : credits != null ? <strong>{t('预计额外积分')} · {credits}</strong>
              : <span className="inline-flex items-center gap-2"><Loader2 size={14} className="animate-spin" />{t('正在估算')}</span>}
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => setOpen(false)}>{t('取消')}</Button>
          <Button type="button" disabled={busy || credits == null} onClick={() => {
            if (busy || credits == null) return
            setOpen(false)
            void rerun(from, {}, credits)
          }}>{t('确认修复')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </div>
}
