import { useEffect, useRef } from 'react'

export type FilmstripProgress = { ready: number; failed: number; total: number }

function paint(canvas: HTMLCanvasElement, frame: HTMLCanvasElement) {
  canvas.width = frame.width
  canvas.height = frame.height
  canvas.getContext('2d')!.drawImage(frame, 0, 0)
  canvas.dataset.ready = 'true'
}

// Share one decoder across visible takes, keeping both main players ahead of
// thumbnail work. Switching timeline modes reuses sampled frames in memory.
export function useFilmstrip(signature: string, report?: (progress: FilmstripProgress) => void, enabled = true) {
  const track = useRef<HTMLDivElement>(null)
  const cache = useRef(new Map<string, HTMLCanvasElement>())
  useEffect(() => {
    const row = track.current
    if (!row || !enabled) return
    return sampleFilmstrip(row, cache.current, report)
  }, [signature, report, enabled])
  return track
}

export function sampleFilmstrip(
  row: HTMLElement, frames: Map<string, HTMLCanvasElement>, report?: (progress: FilmstripProgress) => void,
) {
  const cells = [...row.querySelectorAll<HTMLCanvasElement>('canvas[data-film]')]
  const visible = new Set<HTMLCanvasElement>()
  const video = document.createElement('video')
  video.muted = video.playsInline = true
  video.preload = 'metadata'
  let source = ''
  let disposed = false
  let current: HTMLCanvasElement | undefined
  let timer: number | undefined
  const key = (cell: HTMLCanvasElement) => cell.dataset.film + ':' + cell.dataset.at
  const publish = () => {
    if (!report) return
    const targets = [...visible]
    report({
      ready: targets.filter(c => c.dataset.ready).length,
      failed: targets.filter(c => c.dataset.failed).length,
      total: targets.length,
    })
  }
  const release = () => {
    window.clearTimeout(timer)
    current = undefined
    if (!source) return
    source = ''
    video.removeAttribute('src')
    video.load()
  }
  const fail = () => {
    if (!source) return
    for (const cell of cells) {
      if (cell.dataset.film === source && !cell.dataset.ready) cell.dataset.failed = 'true'
    }
    release()
    advance()
  }
  const seek = () => {
    if (!current) return
    if (!Number.isFinite(video.duration) || !video.duration) return fail()
    const at = Number(current.dataset.at)
    video.currentTime = Math.max(.001, Math.min(at, video.duration - .035))
  }
  function advance() {
    publish()
    if (current) return
    const waiting = cells.filter(c => visible.has(c) && !c.dataset.ready && !c.dataset.failed)
    current = waiting.find(c => c.dataset.film === source) ?? waiting[0]
    if (!current) return release()
    // A stalled byte-range request must not keep the entire timeline busy.
    window.clearTimeout(timer)
    timer = window.setTimeout(fail, 12_000)
    if (current.dataset.film === source) return seek()
    source = current.dataset.film!
    video.src = source
  }
  video.onerror = fail
  video.onloadedmetadata = seek
  video.onseeked = () => {
    if (!current) return
    if (!video.videoWidth) return fail()
    try {
      // A detached canvas can be reused without ever reading CORS pixels.
      const frame = document.createElement('canvas')
      frame.width = 128
      frame.height = Math.min(320, Math.round(128 * video.videoHeight / video.videoWidth))
      frame.getContext('2d')!.drawImage(video, 0, 0, frame.width, frame.height)
      paint(current, frame)
      frames.set(key(current), frame)
      if (frames.size > 64) frames.delete(frames.keys().next().value!)
    } catch {
      return fail()
    }
    current = undefined
    advance()
  }
  // Offscreen shots and desktop-only cells on narrow screens are deferred.
  const observer = new IntersectionObserver(entries => {
    if (disposed) return
    for (const entry of entries) {
      const cell = entry.target as HTMLCanvasElement
      if (entry.isIntersecting && entry.boundingClientRect.width) visible.add(cell)
      else visible.delete(cell)
    }
    advance()
  }, { root: row, rootMargin: '0px 100px' })
  for (const cell of cells) {
    delete cell.dataset.failed
    const frame = frames.get(key(cell))
    if (frame && !cell.dataset.ready) {
      try { paint(cell, frame) } catch { frames.delete(key(cell)) }
    }
    if (cell.dataset.film && Number.isFinite(Number(cell.dataset.at))) observer.observe(cell)
  }
  if (!cells.length) publish()
  return () => {
    disposed = true
    observer.disconnect()
    video.onloadedmetadata = video.onseeked = video.onerror = null
    release()
  }
}
