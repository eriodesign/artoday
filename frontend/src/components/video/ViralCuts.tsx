import { useRef, useState } from 'react'
import { Scissors } from 'lucide-react'
import type { ViralCutPlan } from './useViralCuts'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import type { ViralVideoRef } from '@/lib/viralVideo'
import { useT } from '@/stores/locale'

/** Free shot detection. Preview before replacing any edits; no vision or video generation. */
export function ViralCuts({ clip, duration, plan, edited, apply }: {
  clip: ViralVideoRef
  duration: number
  plan: ViralCutPlan
  edited: boolean
  apply: () => void
}) {
  const t = useT()
  const video = useRef<HTMLVideoElement>(null)
  const [open, setOpen] = useState(false)
  const [time, setTime] = useState(0)
  const { cuts, shots } = plan
  let end = 0
  return <>
    <button type="button" className="viral-inline text-mark!" onClick={() => { setTime(0); setOpen(true) }}>
      <Scissors size={14} />{edited ? t('还原智能分镜') : t('查看原片节奏')}
    </button>
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="native max-h-[92dvh] max-w-xl grid-cols-[minmax(0,1fr)] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="pr-7">{t('原片切点')}</DialogTitle>
          <DialogDescription>{t('不消耗积分')} · {plan.followSource ? t('已保留手动分镜。应用原片节奏会替换当前编辑。') : t('按成片时长分配整秒，过短的镜头会合并。应用后将替换当前分镜和台词。')}</DialogDescription>
        </DialogHeader>
        <video controls muted playsInline ref={video} className="h-[34dvh] w-full rounded-xl bg-black object-contain"
          onTimeUpdate={e => setTime(e.currentTarget.currentTime)} src={clip.url} />
        <section>
          <h3 className="text-sm font-semibold">{t('原片')} · {cuts.length} {t('镜头')}</h3>
          <div className="mt-2 flex max-h-24 flex-wrap gap-1 overflow-y-auto">
            {cuts.map((cut, i) => <button key={i} type="button"
              aria-pressed={cut.start <= time && time < cut.end}
              className="rounded-md bg-panel px-2 py-2 text-xs tabular-nums aria-pressed:bg-lime aria-pressed:text-black"
              onClick={() => {
                if (!video.current) return
                video.current.pause()
                video.current.currentTime = cut.start + Math.min(.04, (cut.end - cut.start) / 2)
              }}>{cut.start.toFixed(1)}–{cut.end.toFixed(1)}s</button>)}
          </div>
        </section>
        <section>
          <h3 className="text-sm font-semibold">{t('成片')} · {duration}s</h3>
          <div className="mt-2 flex flex-wrap gap-1">
            {shots.map((shot, i) => {
              const start = end
              end = +(end + shot.seconds).toFixed(3)
              return <span key={i} style={{ flexGrow: shot.seconds }}
                className="rounded-md bg-panel px-2 py-2 text-center text-xs tabular-nums">{start}–{end}s</span>
            })}
          </div>
        </section>
        <DialogFooter className="flex-wrap">
          <Button variant="outline" onClick={() => setOpen(false)}>{t('取消')}</Button>
          <Button onClick={() => { apply(); setOpen(false) }}>{t('应用到分镜')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </>
}
