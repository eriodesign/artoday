import { createFilmPainter } from './filmFrame'
import type { CaptionStyle } from './film/layers'
import { imageSrc } from './imageUrl'
import { fadeAt, pictureAt, type Range } from './timeline'
import type { readTimeline } from './videoGraph'

type Graph = ReturnType<typeof readTimeline>
type Row = Graph['rows'][number]
// A raw/composite comparison can reopen on shot N. Keep the first shot's
// actual frame size even when the stored asset lacks width and height.
const sizes = new WeakMap<object, { w: number; h: number }>()
export type MonitorSettings = {
  graph: Graph
  plan: NonNullable<Graph['plan']>
  fps: number
  captions: boolean
  captionStyle: CaptionStyle
  mainMuted: boolean
}
export type MonitorStatus = 'waiting' | 'ready' | 'error'
type Callbacks = {
  time: (seconds: number, index: number) => void
  dimensions: (w: number, h: number) => void
  status: (status: MonitorStatus) => void
  running: (playing: boolean) => void
  fallback: (label: string) => void
}
type Slot = {
  url: string
  media: HTMLVideoElement | HTMLImageElement
  gain?: GainNode
  source?: MediaElementAudioSourceNode
  seek?: number
  failed?: boolean
  fetching?: AbortController
  localUrl?: string
}

function painter({ graph, plan, captions, captionStyle, fps }: MonitorSettings) {
  return createFilmPainter(plan, {
    fps, edits: graph.main.map(r => r.edit), inserts: graph.inserts.map(r => ({ edit: r.edit })),
    subtitles: captions ? graph.main.map(r => r.link.subtitle ?? '') : undefined, captionStyle,
  })
}

// Media lives only for the active cut, its transition partner and the two auxiliary tracks.
// Keep playback, seeking and painting out of React. A paused monitor sleeps until invalidated.
export function filmMonitor(canvas: HTMLCanvasElement, initial: MonitorSettings, events: Callbacks) {
  const ctx = canvas.getContext('2d', { alpha: false })!
  const pool = new Map<string, Slot>()
  let settings = initial
  let film = painter(settings)
  let audio: AudioContext | undefined
  let running = false
  let disposed = false
  let clock = 0
  let last = 0
  let frame = 0
  let timeout = 0
  let status: MonitorStatus | undefined
  let basis = ''
  let provisional = false
  let label = ''
  let paintedAt = -1

  function invalidate() {
    if (!disposed && !frame) frame = requestAnimationFrame(render)
  }
  function stopMedia() {
    for (const { media } of pool.values()) if (media instanceof HTMLVideoElement && !media.paused) media.pause()
    last = 0
  }
  function pause() {
    stopMedia()
    if (running) events.running(false)
    running = false
  }
  function setState(next: MonitorStatus) {
    if (status === next) return
    status = next
    window.clearTimeout(timeout)
    if (next === 'waiting') {
      stopMedia()
      timeout = window.setTimeout(() => setState('error'), 20000)
    }
    if (next === 'error') {
      pause()
      for (const slot of pool.values()) slot.fetching?.abort()
    }
    events.status(next)
  }
  function release(key: string, slot: Slot) {
    pool.delete(key)
    slot.fetching?.abort()
    if (slot.localUrl) URL.revokeObjectURL(slot.localUrl)
    const el = slot.media
    el.onerror = el.onload = null
    if (el instanceof HTMLVideoElement) {
      el.onloadedmetadata = el.onloadeddata = el.oncanplay = el.onseeked = el.onwaiting = null
      el.pause()
      slot.source?.disconnect()
      slot.gain?.disconnect()
      el.removeAttribute('src')
      el.load()
    }
  }
  function load(key: string, url: string, still: boolean) {
    const old = pool.get(key)
    if (old?.url === url) return old
    if (old) release(key, old)
    const media = still ? new Image() : document.createElement('video')
    const slot: Slot = { url, media }
    pool.set(key, slot)
    if (media instanceof HTMLVideoElement) {
      media.crossOrigin = 'anonymous'
      media.playsInline = true
      media.preload = 'auto'
      media.muted = true
      media.onloadedmetadata = media.onloadeddata = media.oncanplay = media.onseeked = media.onwaiting = invalidate
    } else media.onload = invalidate
    media.onerror = () => {
      // Cross-origin media without an ACAO header can still be displayed and
      // played natively. Do not connect it to Web Audio or attempt pixel reads.
      if (media instanceof HTMLVideoElement && media.crossOrigin && new URL(url, location.href).origin !== location.origin) {
        media.removeAttribute('crossorigin')
        media.load()
        return
      }
      slot.failed = true
      invalidate()
    }
    media.src = url
    return slot
  }
  // Servers that ignore Range can finish a seek at zero. Fetch only the
  // affected take and discard its temporary object URL on leaving the shot.
  async function restoreSeek(slot: Slot, v: HTMLVideoElement) {
    const controller = new AbortController()
    slot.fetching = controller
    try {
      const response = await fetch(slot.url, { signal: controller.signal })
      if (!response.ok) throw new Error()
      const data = await response.blob()
      if (controller.signal.aborted) return
      slot.localUrl = URL.createObjectURL(data)
      slot.seek = undefined
      v.src = slot.localUrl
    } catch {
      if (!controller.signal.aborted) slot.failed = true
    } finally {
      slot.fetching = undefined
      if (!controller.signal.aborted) invalidate()
    }
  }
  function mix(slot: Slot, v: HTMLVideoElement, level: number) {
    if (audio?.state === 'running' && level > 0 && !slot.source && v.crossOrigin) {
      slot.gain = audio.createGain()
      slot.source = audio.createMediaElementSource(v)
      slot.source.connect(slot.gain).connect(audio.destination)
    }
    v.muted = level === 0
    if (slot.gain) slot.gain.gain.value = level
    else v.volume = Math.min(1, level)
  }
  function seek(to: number) {
    pause()
    clock = Math.max(0, Math.min(to, settings.plan.duration))
    paintedAt = -1
    invalidate()
  }
  function render(now: number) {
    frame = 0
    if (disposed || status === 'error') return
    try {
      draw(now)
    } catch {
      setState('error')
    }
  }
  function draw(now: number) {
    const { graph, plan, fps, mainMuted } = settings
    if (running && last) {
      if (Math.floor((clock + (now - last) / 1000) * fps) === Math.floor(clock * fps)) return invalidate()
      clock = Math.min(plan.duration, clock + Math.min((now - last) / 1000, .1))
    }
    if (clock >= plan.duration) pause()
    const active = pictureAt(plan, clock)
    const row = graph.main[active.index]
    const visible = graph.inserts[active.overlay] ?? row
    const used = new Set<string>()
    const play: Array<[Slot, number]> = []
    let pending = false
    let missing = ''
    const take = (r: Row) => r.done && !graph.dirty.has(r.clip?.id ?? '') ? r.video : undefined
    function request(key: string, r: Row, sourceTime: number, span: Range, advance: boolean, audible: boolean) {
      if (used.has(key)) return
      const video = take(r)
      const image = r.image ?? r.reference
      const url = video?.url || (image && imageSrc(image.url, 1280, image.remoteUrl))
      if (!video && r === visible) missing = r.image ? '首帧' : image ? '参考图' : '等待执行'
      if (!url) return
      used.add(key)
      const slot = load(key, url, !video)
      const v = slot.media
      if (slot.failed) throw new Error('Media unavailable')
      if (v instanceof HTMLImageElement) {
        if (!v.naturalWidth) pending = true
        return
      }
      if (slot.fetching || v.readyState < 1 || v.seeking) { pending = true; return }
      const pos = Math.max(0, Math.min(sourceTime, v.duration - .001))
      const drift = Math.abs(v.currentTime - pos)
      if (drift > (running && advance && !v.paused ? .12 : .001) && slot.seek !== pos) {
        slot.seek = pos
        v.currentTime = pos
        pending = true
        return
      }
      if (slot.seek === pos && drift > .1 && v.readyState >= 2) {
        if (slot.localUrl) throw new Error('Seek failed')
        void restoreSeek(slot, v)
        pending = true
        return
      }
      if (v.readyState < 2 || (running && advance && v.readyState < 3 && !v.ended && pos < v.duration - .05)) {
        pending = true
        return
      }
      if (!advance || !running || sourceTime >= v.duration) {
        if (!v.paused) v.pause()
        return
      }
      slot.seek = undefined
      if (v.playbackRate !== span.rate) v.playbackRate = span.rate
      const elapsed = clock - span.at
      const fade = fadeAt(span, elapsed)
      play.push([slot, audible && !muted ? span.gain * fade : 0])
    }

    // Main audio continues under an insert even when the main picture isn't requested.
    const main = plan.main[active.index]
    const pictures = film.at(clock)
    const current = pictures.find(p => p.index === active.index && p.overlay < 0)
    request('m' + active.index, row, current?.position ?? main.from + active.elapsed * main.rate, main, true, !mainMuted)
    for (const p of pictures) {
      if (p.overlay >= 0) request('v' + p.overlay, graph.inserts[p.overlay], p.position, plan.inserts[p.overlay], true, false)
      else request('m' + p.index, graph.main[p.index], p.position, plan.main[p.index], p.index === active.index, false)
    }
    const a = plan.sound
    if (graph.sound && a && a.at <= clock && clock < a.at + a.length && a.gain && !muted) {
      request('audio', graph.sound, a.from + (clock - a.at) * a.rate, a, true, true)
    }
    // Warm a single upcoming decoder only when the playhead approaches the cut.
    const next = active.index + 1
    if (running && graph.main[next] && plan.main[next].at - clock < .8 && !used.has('m' + next)) {
      const url = take(graph.main[next])?.url
      if (url) {
        const k = 'm' + next
        used.add(k)
        const v = load(k, url, false).media as HTMLVideoElement
        if (!v.paused) v.pause()
        if (v.readyState && !v.seeking && Math.abs(v.currentTime - plan.main[next].from) > .01) v.currentTime = plan.main[next].from
      }
    }
    for (const [k, s] of pool) if (!used.has(k)) release(k, s)
    if (pending) return setState('waiting')
    const first = graph.main[0]
    const id = take(first)?.url ?? first.image?.url ?? first.reference?.url ?? 'draft'
    const source = pool.get('m0')?.media
    if (basis !== id || (source && provisional)) {
      const asset = take(first) ?? first.image ?? first.reference
      const saved = asset && sizes.get(asset)
      const w = source instanceof HTMLVideoElement ? source.videoWidth : source?.naturalWidth ?? saved?.w ?? asset?.naturalW
      const h = source instanceof HTMLVideoElement ? source.videoHeight : source?.naturalHeight ?? saved?.h ?? asset?.naturalH
      if (asset && w && h) sizes.set(asset, { w, h })
      const width = w || 720, height = h || 1280
      const scale = Math.min(1, 1080 / Math.max(width, height))
      canvas.width = Math.max(2, Math.round(width * scale))
      canvas.height = Math.max(2, Math.round(height * scale))
      events.dimensions(width, height)
      basis = id
      provisional = !(w && h)
      paintedAt = -1
    }
    if (paintedAt !== clock) {
      film.paint(ctx, clock, p => pool.get(p.overlay < 0 ? 'm' + p.index : 'v' + p.overlay)?.media)
      paintedAt = clock
      events.time(clock, row.index)
    }
    if (label !== missing) events.fallback(label = missing)
    setState('ready')
    if (!running) return
    for (const [slot, level] of play) {
      const v = slot.media as HTMLVideoElement
      mix(slot, v, level)
      if (v.paused && !v.ended) void v.play().catch(e => {
        if (!disposed && running && e.name !== 'AbortError' && [...pool.values()].includes(slot)) setState('error')
      })
    }
    last = now
    invalidate()
  }
  let muted = false
  function retry() {
    for (const [k, s] of pool) release(k, s)
    setState('waiting')
    paintedAt = -1
    invalidate()
  }
  function toggle() {
    if (running) { pause(); return }
    if (status === 'error') retry()
    if (clock >= settings.plan.duration) clock = 0
    if (!muted && typeof AudioContext !== 'undefined') {
      try {
        audio ??= new AudioContext()
        void audio.resume().catch(() => {})
      } catch { /* Native media volume is still available without a mixer. */ }
    }
    running = true
    events.running(true)
    invalidate()
  }
  function visibility() { if (document.hidden) pause() }
  document.addEventListener('visibilitychange', visibility)
  return {
    toggle, pause, retry,
    seek(to: number) {
      if (status === 'error') retry()
      seek(to)
    },
    update(next: MonitorSettings, silent: boolean) {
      muted = silent
      if (settings !== next) {
        settings = next
        film = painter(settings)
        paintedAt = -1
        clock = Math.min(clock, settings.plan.duration)
        if (status === 'error') retry()
      }
      invalidate()
    },
    dispose() {
      disposed = true
      document.removeEventListener('visibilitychange', visibility)
      cancelAnimationFrame(frame)
      window.clearTimeout(timeout)
      for (const [k, s] of pool) release(k, s)
      void audio?.close()
    },
  }
}
