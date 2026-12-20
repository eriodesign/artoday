import { useLayoutEffect, useRef } from 'react'
import { LOCALE_MAP, type Locale } from '@/i18n'
import { useWorkspacePrefs } from '@/stores/workspacePrefs'
import '@/styles/particleHeadline.css'

// Sample the actual typeface. Each letter gets its own cloud, including in
// proportional fonts where equal-width slices would split the glyphs.
function sample(canvas: HTMLCanvasElement, words: HTMLSpanElement) {
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) return
  const style = getComputedStyle(words)
  const text = words.textContent!
  const pad = 76
  const w = words.offsetWidth + pad * 2
  const h = words.offsetHeight + pad * 2
  canvas.width = w
  canvas.height = h
  canvas.style.width = w + 'px'
  canvas.style.height = h + 'px'
  ctx.font = style.fontWeight + ' ' + style.fontSize + ' ' + style.fontFamily
  ctx.letterSpacing = style.letterSpacing
  const metrics = ctx.measureText(text)
  const baseline = h / 2 + (metrics.fontBoundingBoxAscent - metrics.fontBoundingBoxDescent) / 2
  ctx.fillText(text, pad, baseline)
  const edges = Array.from(text, (_, i) => ctx.measureText(text.slice(0, i + 1)).width)
  const pixels = ctx.getImageData(0, 0, w, h).data
  const dots = []
  const spacing = Math.max(2, Math.round(parseFloat(style.fontSize) / 26))
  for (let x = pad; x < w - pad; x += spacing) {
    const letter = edges.findIndex(edge => edge > x - pad)
    if (letter < 0) continue
    for (let y = pad; y < h - pad; y += spacing) {
      if (pixels[4 * (y * w + x) + 3] < 100) continue
      dots.push({
        x, y, letter, dx: 12 + Math.random() * 58, dy: (Math.random() - .5) * 110,
        size: spacing * (.35 + Math.random() * .48),
        tint: Math.random() < .5 ? '#d3f346' : '#9ce9ff',
      })
    }
  }
  const scale = Math.min(devicePixelRatio, 2)
  canvas.width = Math.ceil(w * scale)
  canvas.height = Math.ceil(h * scale)
  ctx.scale(scale, scale)
  return { ctx, dots, edges, w, h, ink: style.color }
}

type Props = {
  as: 'h1' | 'h2'
  className: string
  lines: { text: string; locale: Locale }[]
  initial?: number
  widthRatio?: number
  pauseOnHover?: boolean
}

export function ParticleHeadline({ as: Tag, className, lines, initial = 0, widthRatio = 1, pauseOnHover }: Props) {
  const ref = useRef<HTMLHeadingElement>(null)
  const reduced = useWorkspacePrefs(s => s.general.reducedMotion)

  useLayoutEffect(() => {
    const title = ref.current!
    const panel = title.parentElement!
    const line = title.querySelector('span')!
    const words = line.querySelector('span')!
    const canvas = title.querySelector('canvas')!
    const motion = matchMedia('(prefers-reduced-motion: reduce)')
    let index = initial
    let width = 0
    let hovering = false
    let frame = 0
    let timer = 0

    function stop() {
      cancelAnimationFrame(frame)
      clearTimeout(timer)
      canvas.hidden = true
      title.style.removeProperty('--typed')
      title.removeAttribute('data-typing')
    }

    function play() {
      stop()
      if (!panel.clientWidth || document.hidden) return
      const still = reduced || motion.matches
      const { text, locale: code } = lines[still ? initial : index]
      title.lang = LOCALE_MAP[code].bcp47
      words.textContent = text
      line.style.fontSize = ''
      const fit = panel.clientWidth * widthRatio / line.offsetWidth
      if (fit < 1) line.style.fontSize = parseFloat(getComputedStyle(line).fontSize) * fit + 'px'
      if (still || hovering) return

      const particles = sample(canvas, words)
      if (!particles) return
      const { ctx, dots, edges, w, h, ink } = particles
      const step = 1320 / edges.length
      const settle = 420
      const duration = step * (edges.length - 1) + settle
      let start = performance.now()
      canvas.hidden = false
      title.setAttribute('data-typing', '')

      // Reverse the particle motion to erase the old line before typing the next.
      function draw(now: number, erasing = false) {
        const progress = (now - start) / (erasing ? 820 : duration)
        const elapsed = duration * (erasing ? 1 - progress : progress)
        const count = Math.min(edges.length, Math.max(0, Math.floor((elapsed - settle) / step) + 1))
        title.style.setProperty('--typed', (edges[count - 1] ?? 0) + 'px')
        ctx.clearRect(0, 0, w, h)
        for (const dot of dots) {
          const t = (elapsed - dot.letter * step) / settle
          if (t < 0 || t >= 1) continue
          const spread = (1 - t) ** 2
          ctx.globalAlpha = Math.min(1, t * 2.2)
          ctx.fillStyle = t < .52 ? dot.tint : ink
          ctx.fillRect(dot.x + spread * dot.dx, dot.y + spread * dot.dy, dot.size, dot.size)
        }
        if (progress < 1) {
          frame = requestAnimationFrame(next => draw(next, erasing))
        } else if (erasing) {
          index = (index + 1) % lines.length
          play()
        } else {
          stop()
          timer = window.setTimeout(() => {
            start = performance.now()
            canvas.hidden = false
            title.setAttribute('data-typing', '')
            draw(start, true)
          }, 4500)
        }
      }
      draw(start)
    }

    function pause() {
      hovering = true
      stop()
    }
    function resume() {
      hovering = false
      timer = window.setTimeout(() => {
        index = (index + 1) % lines.length
        play()
      }, 1200)
    }
    if (pauseOnHover) {
      title.addEventListener('mouseenter', pause)
      title.addEventListener('mouseleave', resume)
    }
    const resize = new ResizeObserver(() => {
      if (width === panel.clientWidth) return
      width = panel.clientWidth
      play()
    })
    resize.observe(panel)
    motion.addEventListener('change', play)
    document.addEventListener('visibilitychange', play)
    return () => {
      stop()
      resize.disconnect()
      title.removeEventListener('mouseenter', pause)
      title.removeEventListener('mouseleave', resume)
      motion.removeEventListener('change', play)
      document.removeEventListener('visibilitychange', play)
    }
  }, [initial, lines, pauseOnHover, reduced, widthRatio])

  return <Tag ref={ref} className={className} data-i18n-skip aria-label={lines[initial].text}>
    <span className="particle-line" aria-hidden>
      <span>{lines[initial].text}</span>
      <canvas hidden />
    </span>
  </Tag>
}
