import type { CSSProperties } from 'react'
import { canvasToBlob } from '@/lib/media'
import { boundsOf, type Rect } from '@/lib/boardLayout'
import type { BoardElement, FrameElement, TextElement, TextFont, TextStyle } from '@/types/board'

/**
 * Share text styling, transforms, layout and PNG composition between BoardNodes and exports to keep
 * merged layers and artboards visually consistent.
 */

export const FONT_STACKS: Record<TextFont, string> = {
  sans: '"PingFang SC","Hiragino Sans GB","Microsoft YaHei","Noto Sans SC",system-ui,sans-serif',
  serif: '"Songti SC","STSong","Noto Serif SC","Source Han Serif SC",Georgia,serif',
  kai: '"Kaiti SC","STKaiti","KaiTi","BiauKai",serif',
  rounded: '"Yuanti SC","PingFang SC",ui-rounded,"Arial Rounded MT Bold",system-ui,sans-serif',
  display: 'Impact,"Haettenschweiler","Arial Black","PingFang SC","Microsoft YaHei",sans-serif',
  mono: '"Roboto Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
}

export const FONT_LABELS: Record<TextFont, string> = {
  sans: '黑体',
  serif: '宋体',
  kai: '楷体',
  rounded: '圆体',
  display: '标题粗体',
  mono: '等宽',
}

export function defaultTextStyle(dark: boolean, patch: Partial<TextStyle> = {}): TextStyle {
  return {
    font: 'sans',
    fontSize: 64,
    fontWeight: 700,
    color: dark ? '#F5F5F4' : '#1C1917',
    align: 'left',
    lineHeight: 1.2,
    letterSpacing: 0,
    ...patch,
  }
}

export function textStyleOf(el: TextElement): TextStyle {
  return el.style ?? defaultTextStyle(false)
}

/** Canvas text CSS shares parameters with the compositor. */
export function textCss(s: TextStyle): CSSProperties {
  return {
    fontFamily: FONT_STACKS[s.font] ?? FONT_STACKS.sans,
    fontSize: s.fontSize,
    fontWeight: s.fontWeight,
    fontStyle: s.italic ? 'italic' : undefined,
    color: s.color,
    textAlign: s.align,
    lineHeight: s.lineHeight,
    letterSpacing: s.letterSpacing ? `${s.letterSpacing}px` : undefined,
    WebkitTextStroke: s.stroke ? `${Math.max(1, s.fontSize / 28)}px ${s.stroke}` : undefined,
    paintOrder: s.stroke ? 'stroke fill' : undefined,
    textShadow: s.shadow ? `0 ${Math.round(s.fontSize / 18)}px ${Math.round(s.fontSize / 8)}px rgba(0,0,0,0.35)` : undefined,
    background: s.background || undefined,
    whiteSpace: 'pre-wrap',
    wordBreak: 'break-word',
  }
}

export function layerFilter(el: BoardElement): string | undefined {
  if (el.kind !== 'image' || !el.adjustments) return
  const { brightness = 100, contrast = 100, saturation = 100 } = el.adjustments
  const percent = (v: number) => Math.min(200, Math.max(0, Number.isFinite(v) ? v : 100)) + '%'
  return `brightness(${percent(brightness)}) contrast(${percent(contrast)}) saturate(${percent(saturation)})`
}

/** Rotate and flip about the element center. */
export function transformCss(el: BoardElement): string | undefined {
  const parts: string[] = []
  if (el.rotation) parts.push(`rotate(${el.rotation}deg)`)
  if (el.flipX) parts.push('scaleX(-1)')
  if (el.flipY) parts.push('scaleY(-1)')
  return parts.length ? parts.join(' ') : undefined
}

export function layerName(el: BoardElement, opTitle?: string): string {
  if (el.name) return el.name
  if (el.kind === 'film') return el.plan.title || '影视工作台'
  if (el.kind === 'text') {
    if (el.tone === 'plain') return el.text.split('\n')[0].slice(0, 24) || '文字'
    if (el.label && (el.title === '输入文本' || el.title === '便签')) return el.label
    return el.title || el.label || '文本'
  }
  if (el.kind === 'frame') return el.title
  if (el.kind === 'op') return opTitle ?? 'AI 节点'
  if (el.kind === 'pending') return el.title
  return el.label ?? (el.kind === 'video' ? '视频' : '图片')
}

export type AlignMode = 'left' | 'hcenter' | 'right' | 'top' | 'vcenter' | 'bottom'

/** Align one item to its artboard when available. Align multiple items to the selection bounds. */
export function alignPatches(els: BoardElement[], mode: AlignMode, container?: Rect | null): Record<string, Partial<BoardElement>> {
  const b = container ?? boundsOf(els)
  if (!b) return {}
  const out: Record<string, Partial<BoardElement>> = {}
  for (const e of els) {
    let { x, y } = e
    if (mode === 'left') x = b.x
    else if (mode === 'hcenter') x = b.x + (b.w - e.w) / 2
    else if (mode === 'right') x = b.x + b.w - e.w
    else if (mode === 'top') y = b.y
    else if (mode === 'vcenter') y = b.y + (b.h - e.h) / 2
    else if (mode === 'bottom') y = b.y + b.h - e.h
    out[e.id] = { x: Math.round(x), y: Math.round(y) }
  }
  return out
}

/** Keep the outer two elements fixed and equalize interior gaps. */
export function distributePatches(els: BoardElement[], axis: 'h' | 'v'): Record<string, Partial<BoardElement>> {
  if (els.length < 3) return {}
  const sorted = [...els].sort((a, b) => (axis === 'h' ? a.x - b.x : a.y - b.y))
  const first = sorted[0]
  const last = sorted[sorted.length - 1]
  const span = axis === 'h' ? last.x + last.w - first.x : last.y + last.h - first.y
  const total = sorted.reduce((s, e) => s + (axis === 'h' ? e.w : e.h), 0)
  const gap = (span - total) / (sorted.length - 1)
  const out: Record<string, Partial<BoardElement>> = {}
  let cur = axis === 'h' ? first.x : first.y
  for (const e of sorted) {
    out[e.id] = axis === 'h' ? { x: Math.round(cur) } : { y: Math.round(cur) }
    cur += (axis === 'h' ? e.w : e.h) + gap
  }
  return out
}

/**
 * Assign layers whose centers fall inside the artboard if their size is reasonable. Detected text may
 * extend slightly past the edge to prevent wrapping. Clip at export.
 */
export function inFrame(el: Rect & { id?: string }, f: Rect & { memberIds?: string[] }): boolean {
  if (f.memberIds) return !!el.id && f.memberIds.includes(el.id)
  const cx = el.x + el.w / 2
  const cy = el.y + el.h / 2
  return cx >= f.x && cx <= f.x + f.w && cy >= f.y && cy <= f.y + f.h && el.w <= f.w * 1.25 && el.h <= f.h * 1.25
}

/** Return artboard contents in canvas layer order. */
export function elementsInFrame(frame: Rect & { id: string }, elements: BoardElement[]): BoardElement[] {
  return elements.filter((c) => c.id !== frame.id && c.kind !== 'frame' && c.kind !== 'op' && c.kind !== 'film' && c.kind !== 'pending' && inFrame(c, frame))
}

/**
 * Resolve parents by explicit group membership first and then artboard geometry from top to bottom. Share
 * this mapping across Layers, rendering and inherited locks and visibility.
 */
const ownerMapCache = new WeakMap<BoardElement[], Map<string, FrameElement>>()

export function frameOwnerMap(elements: BoardElement[]): Map<string, FrameElement> {
  const cached = ownerMapCache.get(elements)
  if (cached) return cached
  const frames = elements.filter((e): e is FrameElement => e.kind === 'frame').reverse()
  const owners = new Map<string, FrameElement>()
  for (const frame of frames) {
    frame.memberIds?.forEach((id) => {
      if (!owners.has(id)) owners.set(id, frame)
    })
  }
  const artboards = frames.filter((f) => !f.memberIds)
  for (const el of elements) {
    if (el.kind === 'frame' || owners.has(el.id)) continue
    const hit = artboards.find((f) => inFrame(el, f))
    if (hit) owners.set(el.id, hit)
  }
  ownerMapCache.set(elements, owners)
  return owners
}

export function effectiveLocked(el: BoardElement | undefined, owners: Map<string, FrameElement>): boolean {
  if (!el) return false
  return Boolean(el.locked || owners.get(el.id)?.locked)
}

export function effectiveHidden(el: BoardElement | undefined, owners: Map<string, FrameElement>): boolean {
  if (!el) return false
  return Boolean(el.hidden || owners.get(el.id)?.hidden)
}

export function visibleElements(elements: BoardElement[], owners = frameOwnerMap(elements)): BoardElement[] {
  return elements.filter((el) => !effectiveHidden(el, owners))
}

export function descendantIdsOf(frameId: string, owners: Map<string, FrameElement>): string[] {
  const out: string[] = []
  for (const [id, owner] of owners) {
    if (owner.id === frameId) out.push(id)
  }
  return out
}

/** Compute rotated bounds to keep corners visible in composite exports. */
export function rotatedRect(e: BoardElement): Rect {
  if (!e.rotation) return e
  const a = (e.rotation * Math.PI) / 180
  const w = Math.abs(e.w * Math.cos(a)) + Math.abs(e.h * Math.sin(a))
  const h = Math.abs(e.w * Math.sin(a)) + Math.abs(e.h * Math.cos(a))
  return { x: e.x + e.w / 2 - w / 2, y: e.y + e.h / 2 - h / 2, w, h }
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('图层图片加载失败'))
    img.src = url
  })
}

function loadVideoPoster(url: string): Promise<HTMLVideoElement> {
  return new Promise((resolve, reject) => {
    const v = document.createElement('video')
    v.crossOrigin = 'anonymous'
    v.muted = true
    v.preload = 'auto'
    v.onloadeddata = () => resolve(v)
    v.onerror = () => reject(new Error('视频图层加载失败'))
    v.src = url
  })
}

/** Follow CSS wrapping rules for Chinese characters and English words. */
function wrapLines(ctx: CanvasRenderingContext2D, text: string, maxW: number, spacing: number): string[] {
  const out: string[] = []
  const width = (s: string) => ctx.measureText(s).width + spacing * s.length
  for (const para of text.split('\n')) {
    const tokens = para.match(/[　-鿿＀-￯]|[^\s　-鿿＀-￯]+|\s+/g) ?? ['']
    let line = ''
    for (const t of tokens) {
      const next = line + t
      if (line && width(next) > maxW) {
        out.push(line.trimEnd())
        line = t.trimStart()
      } else {
        line = next
      }
    }
    out.push(line)
  }
  return out
}

function drawText(ctx: CanvasRenderingContext2D, el: TextElement) {
  const s = textStyleOf(el)
  ctx.save()
  ctx.font = `${s.italic ? 'italic ' : ''}${s.fontWeight} ${s.fontSize}px ${FONT_STACKS[s.font] ?? FONT_STACKS.sans}`
  ctx.textBaseline = 'middle'
  const spacing = s.letterSpacing || 0
  if ('letterSpacing' in ctx) (ctx as any).letterSpacing = `${spacing}px`
  if (s.background) {
    ctx.fillStyle = s.background
    ctx.fillRect(0, 0, el.w, el.h)
  }
  const lines = wrapLines(ctx, el.text, el.w, 'letterSpacing' in ctx ? 0 : spacing)
  const lh = s.fontSize * s.lineHeight
  if (s.shadow) {
    ctx.shadowColor = 'rgba(0,0,0,0.35)'
    ctx.shadowBlur = s.fontSize / 8
    ctx.shadowOffsetY = s.fontSize / 18
  }
  lines.forEach((line, i) => {
    const w = ctx.measureText(line).width
    const x = s.align === 'center' ? (el.w - w) / 2 : s.align === 'right' ? el.w - w : 0
    const y = lh * i + lh / 2
    if (s.stroke) {
      // Match CSS by stroking before filling. For lineWidth w the fill covers the inner half, leaving w/2 visible.
      ctx.strokeStyle = s.stroke
      ctx.lineWidth = Math.max(1, s.fontSize / 28)
      ctx.lineJoin = 'round'
      ctx.strokeText(line, x, y)
    }
    ctx.fillStyle = s.color
    ctx.fillText(line, x, y)
  })
  ctx.restore()
}

/** Keep native image dimensions when canvas coordinates round to logical pixels. */
export function layerPixels(el: BoardElement) {
  if (el.kind !== 'image' || el.rotation || !el.naturalW || !el.naturalH) return
  if (Math.abs(el.w * el.naturalH / el.naturalW - el.h) > 1) return
  return { w: el.naturalW, h: el.naturalH }
}

/** Choose the export scale so neither side exceeds maxSide. */
function exportScale(els: BoardElement[], box: Rect, maxSide: number): number {
  let scale = 1
  for (const e of els) {
    if ((e.kind === 'image' || e.kind === 'video') && e.naturalW && e.w > 0) scale = Math.max(scale, e.naturalW / e.w)
  }
  scale = Math.min(scale, 4)
  return Math.min(scale, maxSide / Math.max(box.w, box.h))
}

/**
 * Composite layers into a PNG using canvas position, order, rotation, flips and opacity. clip limits the
 * export area. Omit background for transparency.
 */
export async function composeLayers(
  els: BoardElement[],
  opts: { clip?: (Rect & { pixelSize?: { w: number; h: number } }) | null; background?: string; maxSide?: number } = {},
): Promise<{ blob: Blob; w: number; h: number; box: Rect }> {
  const layers = els.filter((e) => !e.hidden && (e.kind === 'image' || e.kind === 'video' || (e.kind === 'text' && e.tone === 'plain')))
  const box = opts.clip ?? boundsOf(layers.map(rotatedRect))
  if (!box || !layers.length) throw new Error('没有可以合并的图层（支持图片、视频画面和设计文字）')
  const maxSide = opts.maxSide ?? 4096
  const size = opts.clip?.pixelSize
  const fixed = size && size.w > 0 && size.h > 0 && Number.isFinite(size.w + size.h)
  const scale = fixed ? Math.min(1, maxSide / Math.max(size.w, size.h)) : exportScale(layers, box, maxSide)
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round((fixed ? size.w : box.w) * scale))
  canvas.height = Math.max(1, Math.round((fixed ? size.h : box.h) * scale))
  const ctx = canvas.getContext('2d')!
  ctx.imageSmoothingQuality = 'high'
  if (opts.background) {
    ctx.fillStyle = opts.background
    ctx.fillRect(0, 0, canvas.width, canvas.height)
  }
  const sources = await Promise.all(layers.map((e) =>
    e.kind === 'image' ? loadImage(e.url) : e.kind === 'video' ? loadVideoPoster(e.url) : Promise.resolve(null)))
  ctx.scale(canvas.width / box.w, canvas.height / box.h)
  layers.forEach((e, i) => {
    ctx.save()
    ctx.globalAlpha = e.opacity ?? 1
    ctx.translate(e.x - box.x + e.w / 2, e.y - box.y + e.h / 2)
    if (e.rotation) ctx.rotate((e.rotation * Math.PI) / 180)
    ctx.scale(e.flipX ? -1 : 1, e.flipY ? -1 : 1)
    ctx.translate(-e.w / 2, -e.h / 2)
    const src = sources[i]
    if (src && (e.kind === 'image' || e.kind === 'video')) {
      // Match object-cover on the canvas.
      const nw = src instanceof HTMLVideoElement ? src.videoWidth : src.naturalWidth
      const nh = src instanceof HTMLVideoElement ? src.videoHeight : src.naturalHeight
      // Don't resample the edges of an unmodified 1200×800 layer just because the board shows it at 520×347.
      const samePixels = !e.rotation && Math.abs(e.w * canvas.width / box.w - nw) < .001 && Math.abs(e.h * canvas.height / box.h - nh) < .001
      const r = Math.max(e.w / nw, e.h / nh)
      const sw = samePixels ? nw : e.w / r
      const sh = samePixels ? nh : e.h / r
      ctx.filter = layerFilter(e) || 'none'
      ctx.drawImage(src, (nw - sw) / 2, (nh - sh) / 2, sw, sh, 0, 0, e.w, e.h)
    } else if (e.kind === 'text') {
      drawText(ctx, e)
    }
    ctx.restore()
  })
  const blob = await canvasToBlob(canvas, 'image/png')
  return { blob, w: canvas.width, h: canvas.height, box }
}
