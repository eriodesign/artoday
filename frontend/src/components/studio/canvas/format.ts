import { inFrame } from '@/lib/layers'
import type { BoardElement, FrameElement } from '@/types/board'

// Extra space painted outside a layer, in board coordinates.
export const CAPTION_HEIGHT = 34
export const TEXT_CARD_PADDING = 18

/** Only actual artboards need transparent design text. A selection group still shows cards. */
export function isArtboardText(el: BoardElement, frames: FrameElement[]) {
  return el.kind === 'text' && el.tone === 'plain' && frames.some(f => !f.memberIds && !f.hidden && inFrame(el, f))
}

/** The selection toolbar must clear both the caption and the entire card. */
export function visibleNodeRect(el: BoardElement, frames: FrameElement[]) {
  const card = el.kind === 'text' && el.tone === 'plain' && !isArtboardText(el, frames)
  const pad = card ? TEXT_CARD_PADDING : 0
  const caption = el.kind === 'frame' ? 28 : card || el.kind === 'image' || el.kind === 'video' ? CAPTION_HEIGHT : 0
  return { x: el.x - pad, y: el.y - pad - caption, w: el.w + 2 * pad, h: el.h + 2 * pad + caption }
}

/** Monospaced canvas caption for aspect ratio and resolution. */

const RATIOS: Array<[number, number]> = [
  [1, 1], [4, 3], [3, 4], [3, 2], [2, 3], [16, 9], [9, 16], [4, 5], [5, 4], [21, 9], [9, 21], [2, 1], [1, 2], [1, 4], [4, 1], [1, 8], [8, 1],
]

/** Return the nearest common ratio within 2% or null. */
export function ratioLabel(w?: number, h?: number): string | null {
  if (!w || !h) return null
  const r = w / h
  let best: [number, number] | null = null
  let diff = Infinity
  for (const [a, b] of RATIOS) {
    const d = Math.abs(a / b - r) / r
    if (d < diff) { diff = d; best = [a, b] }
  }
  return best && diff < 0.02 ? `${best[0]}:${best[1]}` : null
}

/** Map the long edge to a resolution tier. */
export function resLabel(w?: number, h?: number): string | null {
  if (!w || !h) return null
  const m = Math.max(w, h)
  if (m >= 7600) return '8K'
  if (m >= 3800) return '4K'
  if (m >= 1900) return '2K'
  if (m >= 900) return '1K'
  return `${m}px`
}

/** Show ratio and resolution, or pixel dimensions for uncommon shapes. */
export function sizeMeta(w?: number, h?: number, extra?: string | null): string {
  if (!w || !h) return extra ?? ''
  const ratio = ratioLabel(w, h)
  const parts = ratio ? [ratio, resLabel(w, h)] : [`${w}×${h}`]
  if (extra) parts.push(extra)
  return parts.filter(Boolean).join(' · ')
}
