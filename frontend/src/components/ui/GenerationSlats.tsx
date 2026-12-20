import { useEffect, useRef } from 'react'

/**
 * Animated backdrop of the generation overlay: vertical bars whose brightness
 * follows two travelling waves, a slow swell and a faster chop. Canvas 2D,
 * drawn in short segments per bar so it stays cheap at any size.
 */
export const swell = {
  /** Wave length multiplier: larger = broader swells. */
  scale: .85,
  /** Cycles per second of the main wave. */
  speed: .6,
  /** Travel direction of the waves in degrees. */
  direction: 250,
  /** Weight of the faster secondary wave, 0–1. */
  chop: .55,
  /** Strength of the bright highlights on wave crests, 0–1. */
  glint: .6,
  /** Brightness contrast, around 1. */
  contrast: 1.25,
  /** Compresses waves toward the top to suggest depth, 0–1. */
  perspective: .55,
  /** Fades the top of the field, 0–1. */
  fog: .55,
  /** Bar width and gap in CSS pixels. */
  width: 10,
  gap: 3,
}

export type SlatSettings = typeof swell

const SEGMENTS = 24
const TINT = [198, 236, 70] // brand lime

export function Slats({ settings = swell, paused }: { settings?: SlatSettings; paused: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const canvas = ref.current
    const ctx = canvas?.getContext('2d')
    if (!canvas || !ctx) return
    const s = settings
    let width = 0
    let height = 0
    let frame = 0
    const resize = () => {
      const ratio = Math.min(2, window.devicePixelRatio || 1)
      width = canvas.clientWidth
      height = canvas.clientHeight
      canvas.width = Math.max(1, Math.round(width * ratio))
      canvas.height = Math.max(1, Math.round(height * ratio))
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0)
    }
    const angle = (s.direction * Math.PI) / 180
    const dx = Math.cos(angle)
    const dy = Math.sin(angle)
    const wave = 1 / (Math.max(.1, s.scale) * 140)

    const draw = (time: number) => {
      ctx.clearRect(0, 0, width, height)
      const t = time / 1000
      const pitch = Math.max(2, s.width + s.gap)
      for (let x = 0; x < width; x += pitch) {
        // One vertical gradient per bar: smooth along the bar, sampled at SEGMENTS points.
        const bar = ctx.createLinearGradient(0, 0, 0, height)
        for (let i = 0; i < SEGMENTS; i++) {
          const depth = i / (SEGMENTS - 1) // 0 at the top
          const y = Math.pow(depth, 1 + s.perspective) * height
          const along = (x * dx + y * dy) * wave
          const main = Math.sin(2 * Math.PI * (along - s.speed * t))
          const fast = Math.sin(2 * Math.PI * (along * 2.7 + s.speed * 1.6 * t) + 1.3)
          let level = .5 + .5 * ((main + s.chop * fast) / (1 + s.chop))
          level = Math.min(1, Math.max(0, .5 + (level - .5) * s.contrast))
          const crest = s.glint * Math.pow(level, 6)
          const fade = 1 - s.fog * (1 - depth)
          const alpha = (.18 + .72 * level) * fade
          const mix = (c: number) => Math.round(c + (255 - c) * crest)
          bar.addColorStop(depth, `rgba(${mix(TINT[0])},${mix(TINT[1])},${mix(TINT[2])},${alpha.toFixed(3)})`)
        }
        ctx.fillStyle = bar
        ctx.fillRect(x, 0, s.width, height)
      }
    }

    const loop = (time: number) => {
      draw(time)
      frame = requestAnimationFrame(loop)
    }
    const start = () => {
      cancelAnimationFrame(frame)
      if (paused || document.hidden) draw(0)
      else frame = requestAnimationFrame(loop)
    }
    resize()
    start()
    const observer = new ResizeObserver(() => { resize(); if (paused) draw(0) })
    observer.observe(canvas)
    document.addEventListener('visibilitychange', start)
    return () => {
      cancelAnimationFrame(frame)
      observer.disconnect()
      document.removeEventListener('visibilitychange', start)
    }
  }, [settings, paused])

  return <canvas ref={ref} className="generation-slats" aria-hidden data-dw-skip />
}
