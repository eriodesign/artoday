import { useLayoutEffect, useRef, useState, type MutableRefObject } from 'react'
import { LoaderCircle } from 'lucide-react'
import { useT } from '@/stores/locale'
import { filmMonitor, type MonitorSettings, type MonitorStatus } from '@/lib/filmMonitor'

export type Monitor = ReturnType<typeof filmMonitor>

export function VideoRehearsal({ control, clock, settings, muted, onTime, onSize, onRunning }: {
  control: MutableRefObject<Monitor | undefined>
  clock: { current: number }
  settings: MonitorSettings
  muted: boolean
  onTime: (time: number, index: number) => void
  onSize: (width: number, height: number) => void
  onRunning: (playing: boolean) => void
}) {
  const t = useT()
  const canvas = useRef<HTMLCanvasElement>(null)
  const [status, setStatus] = useState<MonitorStatus>('waiting')
  const [fallback, setFallback] = useState('')
  const callbacks = useRef({ onTime, onSize, onRunning })
  useLayoutEffect(() => { callbacks.current = { onTime, onSize, onRunning } })
  useLayoutEffect(() => {
    const monitor = filmMonitor(canvas.current!, settings, {
      time: (time, index) => callbacks.current.onTime(time, index),
      dimensions: (w, h) => callbacks.current.onSize(w, h),
      status: setStatus, fallback: setFallback, running: value => callbacks.current.onRunning(value),
    })
    monitor.seek(clock.current)
    control.current = monitor
    return () => { control.current = undefined; monitor.dispose() }
  }, [control, clock])
  useLayoutEffect(() => control.current?.update(settings, muted), [settings, muted, control])
  return <>
    <canvas ref={canvas} className="cut-media" data-state={status} aria-label={t('时间线预览')} onClick={() => control.current?.toggle()} />
    {status === 'waiting' && <span className="cut-video-wait" role="status"><LoaderCircle className="animate-spin" size={18} />{t('加载中…')}</span>}
    {status === 'error' && <div className="cut-screen-empty cut-load-error" role="alert">
      {t('视频加载失败，请重试。')}
      <button type="button" className="cut-btn outline sm" onClick={() => control.current?.retry()}>{t('重试')}</button>
    </div>}
    {status === 'ready' && fallback && <span className="cut-fallback">{t(fallback)}</span>}
  </>
}
