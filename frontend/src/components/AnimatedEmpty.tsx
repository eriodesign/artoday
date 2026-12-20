import { useEffect, useRef } from 'react'
import type { AnimationItem } from 'lottie-web'
import { useWorkspacePrefs } from '@/stores/workspacePrefs'

type Scene = 'canvas' | 'folder' | 'search' | 'history'
const fixed = (k: number | number[]) => ({ a: 0, k })
function oscillate(from: number[], to: number[]) {
  const ease = { i: { x: 0.45, y: 1 }, o: { x: 0.55, y: 0 } }
  return { a: 1, k: [{ t: 0, s: from, e: to, ...ease }, { t: 48, s: to, e: from, ...ease }, { t: 96, s: from }] }
}

// Bodymovin shape layers. Create fresh objects per player because Lottie mutates the data.
function artwork(scene: Scene) {
  const ink = [0.21, 0.24, 0.17, 1]
  const green = [0.82, 0.95, 0.26, 1]
  const paper = [1, 1, 0.96, 1]
  const gray = [0.79, 0.82, 0.75, 1]
  const layers: object[] = []
  function tile(x: number, y: number, w: number, h: number, radius: number, fill: number[], rotation = 0, dy = 0, dx = 0, outline = 0) {
    layers.push({
      ty: 4, ind: layers.length + 1, ip: 0, op: 96, st: 0, sr: 1,
      ks: {
        p: dx || dy ? oscillate([x, y, 0], [x + dx, y + dy, 0]) : fixed([x, y, 0]),
        o: fixed(100), s: fixed([100, 100, 100]), a: fixed([0, 0, 0]), r: fixed(rotation),
      },
      shapes: [
        { ty: 'rc', d: 1, p: fixed([0, 0]), s: fixed([w, h]), r: fixed(radius) },
        ...(outline ? [{ ty: 'st', c: fixed(ink), o: fixed(100), w: fixed(outline), lc: 2, lj: 2 }] : []),
        { ty: 'fl', c: fixed(fill), o: fixed(100), r: 1 },
      ],
    })
  }
  tile(125, 21, 3, 15, 2, green, 12, 5)
  tile(125, 21, 15, 3, 2, green, 12, 5)
  tile(32, 41, 6, 6, 3, gray, 0, -7)
  if (scene === 'canvas') {
    const sky = [0.41, 0.69, 1, 1]
    const coral = [1, 0.54, 0.36, 1]
    // Floating photo prints with a sun and two hills.
    tile(94, 51, 11, 11, 6, coral, 0, -9, 2)
    tile(68, 69, 23, 23, 5, green, 45, -9, 2)
    tile(88, 72, 19, 19, 5, sky, 45, -9, 2)
    tile(80, 63, 66, 55, 9, paper, 0, -9, 2, 2)
    tile(88, 64, 67, 56, 9, sky, 13, -3, 6, 2)
    tile(71, 64, 67, 56, 9, coral, -13, -4, -6, 2)
  } else if (scene === 'folder') {
    tile(66, 73, 24, 3, 2, ink)
    tile(80, 79, 78, 40, 9, green, 0, -2, 0, 2)
    tile(80, 58, 54, 48, 6, paper, 8, -12, 4, 2)
    tile(73, 60, 52, 48, 6, gray, -11, -6, -4, 2)
    tile(62, 52, 40, 24, 7, ink)
    tile(80, 71, 78, 49, 9, ink)
  } else {
    if (scene === 'search') {
      tile(99, 58, 33, 33, 17, green, 0, 12, -24, 3)
      tile(116, 75, 22, 6, 3, ink, 45, 12, -24)
    } else {
      tile(102, 80, 11, 2.5, 1, ink, 25, -7)
      tile(98, 73, 2.5, 12, 1, ink, 0, -7)
      tile(98, 78, 34, 34, 17, green, 0, -7, 0, 2)
    }
    tile(68, 46, 22, 4, 2, ink, -6, -4)
    tile(73, 57, 30, 3, 2, gray, -6, -4)
    tile(69, 68, 20, 3, 2, gray, -6, -4)
    tile(75, 61, 55, 67, 8, paper, -6, -4, 0, 2)
    tile(85, 62, 54, 67, 8, gray, 9, 1, 0, 2)
  }
  tile(80, 106, 76, 5, 3, gray)
  return { v: '5.12.2', fr: 30, w: 160, h: 120, ip: 0, op: 96, assets: [], layers }
}

export function AnimatedEmpty({ scene = 'folder', width = 156 }: { scene?: Scene; width?: number }) {
  const container = useRef<HTMLSpanElement>(null)
  const reduce = useWorkspacePrefs((s) => s.general.reducedMotion)
  useEffect(() => {
    const media = window.matchMedia('(prefers-reduced-motion: reduce)')
    let player: AnimationItem | undefined
    let disposed = false
    const motion = () => {
      if (reduce || media.matches || document.hidden) player?.pause()
      else player?.play()
    }
    void import('lottie-web/build/player/lottie_light').then(({ default: lottie }) => {
      if (disposed || !container.current) return
      player = lottie.loadAnimation({ container: container.current, renderer: 'svg', loop: true, autoplay: false, animationData: artwork(scene) })
      motion()
    }).catch(() => {})
    media.addEventListener('change', motion)
    document.addEventListener('visibilitychange', motion)
    return () => {
      disposed = true
      media.removeEventListener('change', motion)
      document.removeEventListener('visibilitychange', motion)
      player?.destroy()
    }
  }, [scene, reduce])
  return <span ref={container} data-empty={scene} aria-hidden style={{ width, display: 'block', maxWidth: '100%', aspectRatio: '4 / 3', marginInline: 'auto' }} />
}
