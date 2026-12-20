import type { Monitor } from './VideoRehearsal'
import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from 'react'
import type { Range } from '@/lib/timeline'
import type { readTimeline } from '@/lib/videoGraph'

type Graph = ReturnType<typeof readTimeline>

export function cutClock(value: number) {
  const ticks = Math.round(Math.max(0, value) * 100)
  const pad = (v: number) => String(Math.floor(v)).padStart(2, '0')
  return pad(ticks / 6000) + ':' + pad(ticks / 100 % 60) + '.' + pad(ticks % 100)
}

// Keep the media clock outside React. Only changing takes or playback state should render the editor.
export function useCutTransport({ graph, at, range, film, rehearsal, url, fps, activate }: {
  graph: Graph; at: number; range?: Range; film: boolean; rehearsal: boolean
  url?: string; fps: number; activate: (index: number) => void
}) {
  const { main, plan } = graph
  const total = plan?.duration ?? 0
  const monitor = useRef<Monitor | undefined>(undefined)
  const video = useRef<HTMLVideoElement>(null)
  const head = useRef<HTMLSpanElement>(null)
  const readout = useRef<HTMLElement>(null)
  const bar = useRef<HTMLElement>(null)
  const ruler = useRef<HTMLDivElement>(null)
  const time = useRef(0)
  const updateSeek = useRef<((value: number) => void) | undefined>(undefined)
  const audition = useRef<number | undefined>(undefined)
  const target = useRef<number | undefined>(undefined)
  const [running, setRunning] = useState(false)
  const [status, setStatus] = useState<'waiting' | 'ready' | 'error'>('waiting')

  function paint(seconds: number) {
    const t = Math.max(0, Math.min(seconds, total || seconds))
    time.current = t
    updateSeek.current?.(t)
    const pct = total ? t / total * 100 : 0
    const label = cutClock(t)
    if (readout.current && readout.current.textContent !== label) readout.current.textContent = label
    if (bar.current) bar.current.style.transform = 'scaleX(' + pct / 100 + ')'
    const h = head.current
    if (!h) return
    h.style.left = pct + '%'
    const track = ruler.current?.parentElement
    const scroll = track?.parentElement
    if (running && track && scroll && scroll.scrollWidth > scroll.clientWidth) {
      const x = track.clientWidth * pct / 100
      if (x < scroll.scrollLeft || x > scroll.scrollLeft + scroll.clientWidth - 1) {
        scroll.scrollLeft = x - scroll.clientWidth * .2
      }
    }
    const tag = h.firstElementChild
    if (tag && tag.textContent !== label) {
      tag.textContent = label
      ruler.current?.setAttribute('aria-valuenow', String(+t.toFixed(3)))
      ruler.current?.setAttribute('aria-valuetext', label)
    }
    const edge = pct < 5 ? 'start' : pct > 95 ? 'end' : ''
    if (h.dataset.edge !== edge) h.dataset.edge = edge
  }

  function position() {
    const v = video.current
    if (!v?.readyState) return
    v.playbackRate = !film && range ? range.rate : 1
    const source = !film && range ? range.from + (time.current - range.at) * range.rate : time.current
    const limit = Number.isFinite(v.duration) ? v.duration : Infinity
    const next = Math.max(0, Math.min(limit, source))
    if (Math.abs(next - v.currentTime) > .0001) v.currentTime = next
  }

  function jump(seconds: number) {
    audition.current = undefined
    video.current?.pause()
    monitor.current?.seek(seconds)
    paint(seconds)
    position()
  }

  function select(index: number, seconds?: number) {
    video.current?.pause()
    monitor.current?.pause()
    target.current = seconds
    activate(index)
    if (index === at && !film) {
      jump(seconds ?? range?.at ?? 0)
      target.current = undefined
    }
  }

  function seek(seconds: number) {
    if (!plan) return
    const t = Math.max(0, Math.min(total, Math.round(seconds * fps) / fps))
    if (film) return jump(t)
    if (rehearsal && range && t >= range.at && t < range.at + range.length) return jump(t)
    let l = 0, r = main.length
    while (l + 1 < r) {
      const m = (l + r) >>> 1
      if (plan.main[m].at <= t + 1e-8) l = m
      else r = m
    }
    if (main[l].index === at) jump(t)
    else select(main[l].index, t)
  }

  useLayoutEffect(() => {
    setStatus('waiting')
    setRunning(false)
    audition.current = undefined
  }, [rehearsal ? undefined : url, rehearsal, film])

  const previous = useRef({ at, film, rehearsal, start: range?.at, length: range?.length })
  function follow(seconds: number, index: number) {
    paint(seconds)
    if (audition.current != null) {
      if (seconds >= audition.current) {
        audition.current = undefined
        monitor.current?.pause()
      }
      return
    }
    // Playback can cross a cut without issuing a new seek or disturbing an open inspector.
    if (running && at !== index && main.some(r => r.index === at)) {
      const span = plan?.main[main.findIndex(r => r.index === index)]
      previous.current = { at: index, film, rehearsal, start: span?.at, length: span?.length }
      activate(index)
    }
  }
  useLayoutEffect(() => {
    const prev = previous.current
    previous.current = { at, film, rehearsal, start: range?.at, length: range?.length }
    const start = film ? 0 : range?.at ?? 0
    const end = film ? total : start + (range?.length ?? 0)
    const requested = target.current
    target.current = undefined
    if (rehearsal && prev.rehearsal && prev.at === at && requested == null &&
        prev.start === range?.at && prev.length === range?.length && time.current <= total) return
    const position = requested ?? (prev.at !== at ? start : time.current)
    jump(Math.max(start, Math.min(position > end && !film ? start : end, position)))
  }, [at, film, rehearsal, url, range?.at, range?.length, range?.rate, range?.from, total])

  function tick() {
    const v = video.current
    if (!v || (!v.readyState && !v.seeking)) return
    if (film || !range) return paint(v.currentTime)
    const elapsed = (v.currentTime - range.from) / range.rate
    if (elapsed >= range.length && !v.paused) v.pause()
    paint(range.at + Math.min(range.length, Math.max(0, elapsed)))
  }

  useEffect(() => {
    if (!running || rehearsal) return
    let frame: number
    function render() {
      tick()
      frame = requestAnimationFrame(render)
    }
    render()
    return () => cancelAnimationFrame(frame)
  }, [running, film, range, total, url, rehearsal])

  function toggle() {
    const v = video.current
    audition.current = undefined
    if (monitor.current) return monitor.current.toggle()
    if (!v) return
    if (!v.paused) return v.pause()
    if (v.ended || (!film && range && time.current >= range.at + range.length - .001)) jump(film ? 0 : range?.at ?? 0)
    void v.play().catch(e => {
      if (v === video.current && e.name !== 'AbortError') setStatus('error')
    })
  }

  const pending = useRef<number | undefined>(undefined)
  function cancel() {
    if (pending.current != null) cancelAnimationFrame(pending.current)
    pending.current = undefined
  }
  useEffect(() => cancel, [])
  function scrub(e: PointerEvent<HTMLDivElement>) {
    const axis = e.currentTarget
    if (e.type === 'pointerdown') {
      if (e.button !== 0 || !e.isPrimary) return
      axis.setPointerCapture(e.pointerId)
      video.current?.pause()
    } else if (!axis.hasPointerCapture(e.pointerId)) return
    const x = e.clientX
    cancel()
    const apply = () => {
      const rect = axis.getBoundingClientRect()
      if (rect.width) seek((x - rect.left) / rect.width * total)
    }
    if (e.type === 'pointermove') pending.current = requestAnimationFrame(apply)
    else apply()
  }

  return {
    head, readout, bar, time, running, status, toggle, select, seek, monitor, follow, setRunning, updateSeek,
    previewCut(at: number, seconds: number) {
      const preview = monitor.current
      if (!preview) return
      audition.current = Math.min(at + seconds, total)
      preview.seek(Math.max(0, at - seconds))
      preview.toggle()
    },
    pause() { video.current?.pause(); monitor.current?.pause() },
    axis: { ref: ruler, onPointerDown: scrub, onPointerMove: scrub, onPointerUp: scrub, onPointerCancel: cancel },
    media: {
      ref: video, onLoadStart: () => setStatus('waiting'), onLoadedMetadata: position, onTimeUpdate: tick, onClick: toggle,
      // A paused seek need not emit waiting. CSS delays the indicator for fast local seeks.
      onSeeking: () => video.current?.setAttribute('data-seeking', ''),
      onSeeked: () => {
        video.current?.removeAttribute('data-seeking')
        tick()
      },
      onPlay: () => setRunning(true), onPause: () => setRunning(false),
      onWaiting: () => setStatus('waiting'), onCanPlay: () => setStatus('ready'),
      onError: () => { setStatus('error'); setRunning(false) },
    },
  }
}
