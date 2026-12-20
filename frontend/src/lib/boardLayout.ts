import type { BoardElement } from '@/types/board'

export interface Rect {
  x: number
  y: number
  w: number
  h: number
}

export const GAP = 32

export function opCardMinHeight(portCount: number) {
  return Math.max(75, portCount * 29 + 2)
}

const IMAGE_BASE = 520
const VIDEO_BASE = 640

export function parseRatio(ratio: string | undefined | null): number | null {
  if (!ratio) return null
  const m = /^(\d+(?:\.\d+)?)\s*[:x×/]\s*(\d+(?:\.\d+)?)$/.exec(ratio.trim())
  if (!m) return null
  const a = Number(m[1])
  const b = Number(m[2])
  return a > 0 && b > 0 ? a / b : null
}

/** Preserve the aspect ratio and fix the long edge when placing an asset. */
export function sizeForRatio(ratio: number, kind: 'image' | 'video' | 'text' = 'image'): { w: number; h: number } {
  if (kind === 'text') return { w: 420, h: 300 }
  const base = kind === 'video' ? VIDEO_BASE : IMAGE_BASE
  const r = Number.isFinite(ratio) && ratio > 0 ? ratio : 1
  return r >= 1
    ? { w: Math.round(base), h: Math.round(base / r) }
    : { w: Math.round(base * r), h: Math.round(base) }
}

export function sizeForNatural(w: number, h: number, kind: 'image' | 'video' = 'image') {
  return sizeForRatio(w > 0 && h > 0 ? w / h : 1, kind)
}

export function nearestRatioLabel(w: number, h: number): string {
  if (!(w > 0 && h > 0)) return '1:1'
  const r = w / h
  const options = ['1:1', '3:4', '4:3', '9:16', '16:9', '2:3', '3:2', '21:9']
  let best = options[0]
  let bestDiff = Infinity
  for (const o of options) {
    const d = Math.abs(Math.log(parseRatio(o)!) - Math.log(r))
    if (d < bestDiff) {
      bestDiff = d
      best = o
    }
  }
  return best
}

function overlaps(a: Rect, b: Rect, pad = GAP / 2): boolean {
  return a.x < b.x + b.w + pad && a.x + a.w + pad > b.x && a.y < b.y + b.h + pad && a.y + a.h + pad > b.y
}

export function boundsOf(rects: Rect[]): Rect | null {
  if (rects.length === 0) return null
  let x1 = Infinity
  let y1 = Infinity
  let x2 = -Infinity
  let y2 = -Infinity
  for (const r of rects) {
    x1 = Math.min(x1, r.x)
    y1 = Math.min(y1, r.y)
    x2 = Math.max(x2, r.x + r.w)
    y2 = Math.max(y2, r.y + r.h)
  }
  return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 }
}

/**
 * Find room for a group of new elements. Search to the right of an anchor and then below it, or scan
 * right from origin, usually the viewport center. Return a position for each item.
 */
export function placeRow(
  elements: BoardElement[],
  sizes: Array<{ w: number; h: number }>,
  opts: { anchor?: Rect | null; origin?: { x: number; y: number }; skip?: (e: BoardElement) => boolean } = {},
): Array<{ x: number; y: number }> {
  if (sizes.length === 0) return []
  const rowW = sizes.reduce((s, z) => s + z.w, 0) + GAP * (sizes.length - 1)
  const rowH = Math.max(...sizes.map((z) => z.h))
  const obstacles = elements.filter((e) => e.kind !== 'frame' && !e.hidden && !opts.skip?.(e)) as Rect[]

  let start: { x: number; y: number }
  if (opts.anchor) {
    start = { x: opts.anchor.x + opts.anchor.w + GAP * 1.5, y: opts.anchor.y }
  } else {
    const o = opts.origin ?? { x: 0, y: 0 }
    start = { x: Math.round(o.x - rowW / 2), y: Math.round(o.y - rowH / 2) }
  }

  let cand: Rect = { x: start.x, y: start.y, w: rowW, h: rowH }
  for (let i = 0; i < 400; i++) {
    const hit = obstacles.find((o) => overlaps(cand, o))
    if (!hit) break
    if (opts.anchor) {
      // Try the anchor row first and wrap below the anchor if it gets too wide.
      cand = { ...cand, x: hit.x + hit.w + GAP }
      if (cand.x - start.x > 4000) cand = { ...cand, x: start.x, y: Math.max(cand.y, opts.anchor.y + opts.anchor.h) + GAP }
    } else {
      cand = { ...cand, x: hit.x + hit.w + GAP }
      if (cand.x - start.x > 6000) cand = { ...cand, x: start.x, y: cand.y + rowH + GAP }
    }
  }

  const out: Array<{ x: number; y: number }> = []
  let x = cand.x
  for (const s of sizes) {
    out.push({ x: Math.round(x), y: Math.round(cand.y) })
    x += s.w + GAP
  }
  return out
}

/** Place hidden design-view AI nodes below the anchor and keep moving down to avoid obstacles. */
export function placeBelow(obstacles: Rect[], size: { w: number; h: number }, anchor: Rect): { x: number; y: number } {
  let cand: Rect = { x: anchor.x, y: anchor.y + anchor.h + GAP * 2, ...size }
  for (let i = 0; i < 200; i++) {
    const hit = obstacles.find((o) => overlaps(cand, o))
    if (!hit) break
    cand = { ...cand, y: hit.y + hit.h + GAP }
  }
  return { x: Math.round(cand.x), y: Math.round(cand.y) }
}

/** Arrange selected elements in a grid. */
export function gridLayout(items: Rect[], columns?: number): Array<{ x: number; y: number }> {
  if (items.length === 0) return []
  const b = boundsOf(items)!
  const cols = columns ?? Math.ceil(Math.sqrt(items.length))
  const out: Array<{ x: number; y: number }> = []
  let y = b.y
  for (let i = 0; i < items.length; i += cols) {
    const row = items.slice(i, i + cols)
    let x = b.x
    const rowH = Math.max(...row.map((r) => r.h))
    for (const r of row) {
      out.push({ x, y })
      x += r.w + GAP
    }
    y += rowH + GAP
  }
  return out
}

/**
 * Restore the viewport from visible content, prioritizing recent outputs with at least 40% zoom for
 * readability.
 */
export function openingViewport(
  visible: BoardElement[], saved: { x: number; y: number; zoom: number } | null,
  width: number, height: number,
) {
  const minZoom = 0.4
  if (saved && Number.isFinite(saved.x) && Number.isFinite(saved.y) && saved.zoom >= minZoom && saved.zoom <= 6 &&
    (!visible.length || visible.some((e) =>
      e.x * saved.zoom + saved.x < width && (e.x + e.w) * saved.zoom + saved.x > 0 &&
      e.y * saved.zoom + saved.y < height && (e.y + e.h) * saved.zoom + saved.y > 0
    ))) return saved
  if (!visible.length) return { x: width / 2, y: height / 2, zoom: 0.8 }

  const newest = [...visible].sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0))
  const fit = (b: Rect) => Math.min(width / (b.w * 1.24), height / (b.h * 1.24))
  let bounds: Rect = newest[0]
  for (let i = 1; i < newest.length; i++) {
    const next = boundsOf([bounds, newest[i]])!
    if (fit(next) < minZoom) break
    bounds = next
  }
  const zoom = Math.min(1, Math.max(minZoom, fit(bounds)))
  return {
    x: width / 2 - (bounds.x + bounds.w / 2) * zoom,
    y: height / 2 - (bounds.y + bounds.h / 2) * zoom,
    zoom,
  }
}
