import { useEffect, useRef, useState } from 'react'
import { AudioLines, Play } from 'lucide-react'
import { useT } from '@/stores/locale'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { toast } from '@/lib/toast'
import { validPerformance, type ReferenceCues } from '@/lib/viralPerformance'
import type { ViralShot } from '@/lib/viralDirection'

type Props = {
  url?: string
  shot: ViralShot
  change: (patch: Partial<ViralShot>) => void
  pace: boolean
  action: boolean
  seek: (time: number) => void
}

function CuePreview({ url, cues, seconds }: { url: string; cues: ReferenceCues; seconds: number }) {
  const t = useT()
  const player = useRef<HTMLVideoElement>(null)
  const end = cues.origin + seconds / cues.scale
  const frame = useRef(0)
  useEffect(() => () => cancelAnimationFrame(frame.current), [])
  const watch = () => {
    const video = player.current
    if (!video || video.paused) return
    if (video.currentTime >= end) video.pause()
    else frame.current = requestAnimationFrame(watch)
  }
  const play = (time: number) => {
    const video = player.current
    if (!video) return
    video.currentTime = cues.origin + time / cues.scale
    void video.play().catch(e => {
      if (player.current && e.name !== 'AbortError') toast.error(t('视频无法播放'))
    })
  }
  const row = (title: string, points: number[], labels?: string[]) => points.length > 0 &&
    <div className="flex flex-wrap items-center gap-1 text-xs">
      <strong className="mr-2">{title}</strong>
      {points.map((time, i) => <button key={i} type="button" onClick={() => play(time)}
        className="rounded-md bg-panel px-2 py-1.5 tabular-nums hover:bg-lime/30">{labels?.[i] ?? time}s</button>)}
    </div>
  return <DialogContent className="native max-h-[92dvh] max-w-xl grid-cols-[minmax(0,1fr)] overflow-y-auto">
    <DialogHeader>
      <DialogTitle>{t('原片')} · {cues.origin.toFixed(2)}–{end.toFixed(2)}s</DialogTitle>
      <DialogDescription>{t('以下秒数从成片本镜开始计算，点击时点回放对应原片。')}</DialogDescription>
    </DialogHeader>
    <video className="h-[42dvh] w-full rounded-xl bg-black object-contain" controls playsInline ref={player} src={url}
      onLoadedMetadata={() => play(0)} onPlay={watch} onPause={() => cancelAnimationFrame(frame.current)} />
    <button type="button" className="flex items-center gap-2 justify-self-start text-xs text-mark" onClick={() => play(0)}><Play size={14} />{t('回放本镜')}</button>
    {row(t('低音量区间'), cues.quiet.map(p => p.start), cues.quiet.map(p => p.start + '–' + p.end))}
    {row(t('音量峰值'), cues.energy)}
    {row(t('画面运动峰值'), cues.motion)}
    <p className="text-xs text-mute">{t('数据包含背景声和运镜，需回放确认停顿与人物动作。')}</p>
  </DialogContent>
}

export function ViralPerformance({ url, shot, change, pace, action, seek }: Props) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const { cues } = shot
  const contour = cues?.pitch?.contour
  const valid = validPerformance(shot)
  const hasMix = cues?.audio === 'mixed'
  const events = shot.events ?? []
  const hasEdits = shot.accent || shot.tone || shot.pauses || shot.actionBeats || events.length > 0
  const next = cues?.motion.find(at => at > (events.at(-1)?.at ?? -1) && at < shot.seconds)
    ?? (events.length ? Math.round((shot.seconds + events.at(-1)!.at) * 500) / 1000 : 0)
  return <div className="viral-performance">
    <div className="viral-heading">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <AudioLines size={15} /><strong>{t('本镜表演')}</strong>
        {contour?.some(hz => hz > 0) && <span className="viral-note tabular-nums">
          {t('混音音高')} {contour.map(hz => hz > 0 ? Math.round(hz) : '–').join(' → ')} Hz
        </span>}
        {cues && !hasMix && <span className="viral-note">{t('未检测到有效音频')}</span>}
      </div>
      <div className="flex flex-wrap gap-3">
        {hasEdits && <button type="button" className="viral-inline" onClick={() =>
          change({ accent: '', accentLanguage: undefined, tone: '', pauses: '', actionBeats: '', events: [] })}>{t('清除本镜表演设置')}</button>}
        {url && cues && <Dialog open={open} onOpenChange={setOpen}>
          <button type="button" className="viral-inline text-mark!" onClick={() => { seek(cues.origin); setOpen(true) }}>
            <Play size={13} />{t('回放本镜')}
          </button>
          {open && <CuePreview url={url} cues={cues} seconds={shot.seconds} />}
        </Dialog>}
      </div>
    </div>
    <label>{t('本镜语气')}
      <textarea value={shot.tone ?? ''} maxLength={150} rows={2} placeholder={t('例如，惊讶后压低声音')}
        onChange={e => change({ tone: e.target.value })} />
    </label>
    <label>{t('本镜口音')}
      <textarea value={shot.accent ?? ''} maxLength={90} rows={2} placeholder={t('例如，轻微美式南方口音')}
        onChange={e => change({ accent: e.target.value, accentLanguage: undefined })} />
    </label>
    <label>{t('停顿区间')} · s
      <input value={shot.pauses ?? ''} maxLength={120} placeholder={(pace && cues?.quiet.map(p => p.start + '-' + p.end).join(', ')) || t('例如，0.3-0.6')}
        onChange={e => change({ pauses: e.target.value })} />
    </label>
    <label>{t('动作时点')} · s
      <input value={shot.actionBeats ?? ''} maxLength={120} placeholder={(action && cues?.motion.join(', ')) || t('例如，0.2, 0.8')}
        onChange={e => change({ actionBeats: e.target.value })} />
    </label>
    <div className="col-span-full space-y-2">
      <div className="flex items-center justify-between gap-2">
        <strong>{t('逐镜动作')} · {events.length}/8</strong>
        <button type="button" className="viral-inline text-mark!" disabled={events.length >= 8 || next >= shot.seconds}
          onClick={() => change({ events: [...events, { at: next, note: '' }] })}>+ {t('添加动作')}</button>
      </div>
      {events.map((point, i) => {
        const patch = (values: Partial<typeof point>) => change({ events: events.map((e, j) => j === i ? { ...e, ...values } : e) })
        return <div key={i} className="grid grid-cols-[4.6rem_minmax(0,1fr)_auto_auto] items-center gap-1.5">
          <input type="number" min={0} max={shot.seconds - .001} step=".001" aria-label={t('动作时点')}
            value={Number.isFinite(point.at) ? point.at : ''} onChange={e => patch({ at: e.target.valueAsNumber })} />
          <input aria-label={t('镜头动作')} maxLength={120} value={point.note} placeholder={t('例如，转动瓶身展示喷头')}
            onChange={e => patch({ note: e.target.value })} />
          <button type="button" aria-label={t('回放本镜')} disabled={!cues || !Number.isFinite(point.at)}
            onClick={() => cues && seek(cues.origin + point.at / cues.scale)}><Play size={14} /></button>
          <button type="button" aria-label={t('删除')} onClick={() => change({ events: events.filter((_, j) => i !== j) })}>×</button>
        </div>
      })}
    </div>
    <div className="viral-note">
      {!valid && <p className="text-hot" role="alert">{t('请按时间顺序填写本镜内的停顿区间和动作时点')}</p>}
      <p>{t('从本镜 0 秒起算，多项用逗号分隔。填写后覆盖自动提示。')}</p>
      {hasMix && <p>{t('口音请听原片后指定。参考视频模型可听取原声，音高无法判断口音。')}</p>}
    </div>
  </div>
}
