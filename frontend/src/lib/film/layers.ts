import { cuesSrt, separator, spokenCues, type SpokenCue } from '../spokenCaptions'
import type { ClipEdit, Range } from '../timeline'
import { IDENTITY_LOOP, loopState, type LoopPreset, type LoopState } from './loop'
import { filmMotionState, IDENTITY_MOTION, motionName, motionSeconds, type FilmMotion, type MotionState } from './motion'
import { clamp01, type Direction } from './transitions'

// Timed text layers and burned-in captions, painted straight onto a shot's 2D
// context after its picture. Shared by the WebCodecs export, the live monitor
// and rehearsal, so painting depends only on the arguments.

/** Stored on `edit.layers`. Times are shot-local seconds; `from` may be negative after a split. */
export type FilmLayer = {
  text: string
  style: 'title' | 'price' | 'sticker' | 'label' | 'caption' | 'counter'
  motion: FilmMotion
  exit?: FilmMotion
  /** Seconds the layer would have continued past `to` before a split. */
  exitAfter?: number
  direction?: Direction
  loop?: LoopPreset
  loopPeriod?: number
  loopAmount?: number
  from: number
  to: number
  /** Layer centre, percent of canvas width and height. */
  x: number
  y: number
  /** Font size, percent of the canvas' smaller side. */
  size: number
  color: string
}

export type CaptionStyle = 'clean' | 'highlight' | 'pill' | 'typewriter'
export interface CaptionStyleOptions {
  style?: CaptionStyle
  color?: string
  highlight?: string
  span?: Range
  words?: ClipEdit['spokenWords']
}
/** One word or symbol on a caption line. `start` / `end` are on a 0..1 clock for the caption. */
export interface CaptionToken { text: string; width: number; start: number; end: number }
export interface CaptionLine { tokens: CaptionToken[]; width: number }
export interface CaptionPage { lines: CaptionLine[] }

const SANS = 'system-ui,-apple-system,"PingFang SC","Hiragino Sans GB","Microsoft YaHei","Noto Sans CJK SC",sans-serif'
const ACCENT = '#d8ff54'
const MAX_CHARS = 96
const DEFAULT_PERIOD = 1.2
const COUNT_UP_SECONDS = 0.8
const CAPTION_STYLES: readonly CaptionStyle[] = ['clean', 'highlight', 'pill', 'typewriter']
const LAYER_STYLES: readonly FilmLayer['style'][] = ['title', 'price', 'sticker', 'label', 'caption', 'counter']
const WEIGHT: Record<FilmLayer['style'], number> = { title: 800, price: 800, sticker: 500, label: 700, caption: 600, counter: 800 }

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const codePoints = (s: string) => Array.from(s)

/** Split at `seconds`: the left piece keeps the original exit time, the right piece keeps its clocks running. */
export function splitLayers(layers: FilmLayer[], seconds: number): [FilmLayer[], FilmLayer[]] {
  if (!Array.isArray(layers)) return [[], []]
  const valid = layers.filter(l => !!l && typeof l === 'object')
  const left = valid.filter(l => l.from < seconds).map(l => {
    if (l.to <= seconds) return l
    const cut: FilmLayer = { ...l, to: seconds }
    if (l.exit) cut.exitAfter = (l.exitAfter ?? 0) + (l.to - seconds)
    return cut
  })
  const right = valid.filter(l => l.to > seconds).map(l => ({ ...l, from: l.from - seconds, to: l.to - seconds }))
  return [left, right]
}

const NUMBER = /-?\d+(?:,\d{3})*(?:\.\d+)?/

/** Counts the first number in `text` up from zero along a decelerating curve. */
export function counterText(text: string, progress: number): string {
  const trimmed = String(text ?? '').trim()
  const found = NUMBER.exec(trimmed)
  if (!found) return trimmed
  const p = clamp01(progress)
  if (p >= 1) return trimmed
  const literal = found[0]
  const target = Number(literal.replaceAll(',', ''))
  const decimals = literal.split('.')[1]?.length ?? 0
  const reached = target * (1 - (1 - p) ** 3)
  let digits = Math.abs(reached).toFixed(decimals)
  if (literal.includes(',')) {
    const [whole, fraction] = digits.split('.')
    digits = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (fraction !== undefined ? '.' + fraction : '')
  }
  const sign = reached < 0 && Number(digits.replaceAll(',', '')) !== 0 ? '-' : ''
  return trimmed.slice(0, found.index) + sign + digits + trimmed.slice(found.index + literal.length)
}

type Pose = { motion: MotionState; loop: LoopState }

function layerPose(layer: FilmLayer, elapsed: number): Pose | undefined {
  const { from, to } = layer
  if (!finite(from) || !finite(to) || !(from <= elapsed && elapsed < to)) return
  if (typeof layer.text !== 'string' || !layer.text.trim()) return
  const opts = { direction: layer.direction }
  const enter = motionSeconds(motionName(layer.motion))
  const exitName = layer.exit ? motionName(layer.exit) : 'none'
  const leave = exitName === 'none' ? 0 : motionSeconds(exitName)
  const exitStart = to + (finite(layer.exitAfter) ? layer.exitAfter : 0) - leave
  let motion: MotionState = IDENTITY_MOTION
  if (enter > 0 && elapsed < from + enter) motion = filmMotionState(layer.motion, 'enter', (elapsed - from) / enter, opts)
  else if (leave > 0 && elapsed >= exitStart) motion = filmMotionState(layer.exit, 'exit', (elapsed - exitStart) / leave, opts)
  // The loop advances only during the hold; it stays frozen through the exit.
  const holdStart = from + enter
  const holdEnd = Math.max(holdStart, exitStart)
  const loop = layer.loop
    ? loopState(layer.loop, layer.loopAmount, layer.loopPeriod ?? DEFAULT_PERIOD, Math.max(0, Math.min(elapsed, holdEnd) - holdStart))
    : IDENTITY_LOOP
  return { motion, loop }
}

const hexColor = (v: unknown) => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v : '#ffffff'

// White text on dark plates, near-black on light ones (WCAG relative luminance).
function inkOn(plate: string) {
  const channel = (i: number) => {
    const c = parseInt(plate.slice(i, i + 2), 16) / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }
  const luminance = 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5)
  return luminance > 0.36 ? '#141414' : '#fff'
}

type Run = { text: string; accent: boolean }

// `*keyword*` marks accent words in plain styles. Unbalanced marks are dropped.
function runsOf(text: string, plate: boolean): Run[] {
  const marks = text.split('*').length - 1
  if (plate || marks % 2) return [{ text: text.replaceAll('*', ''), accent: false }]
  return text.split('*').map((part, i) => ({ text: part, accent: i % 2 === 1 })).filter(r => r.text)
}

function roundedBox(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath()
  if (typeof ctx.roundRect === 'function') ctx.roundRect(x, y, w, h, Math.max(0, Math.min(r, w / 2, h / 2)))
  else ctx.rect(x, y, w, h)
  ctx.fill()
}

function drawLayer(ctx: CanvasRenderingContext2D, layer: FilmLayer, pose: Pose, elapsed: number) {
  const { width, height } = ctx.canvas
  const side = Math.min(width, height)
  const style = LAYER_STYLES.includes(layer.style) ? layer.style : 'title'
  const plate = style === 'price' || style === 'label' || style === 'caption'
  const color = hexColor(layer.color)
  let text = codePoints(layer.text).slice(0, MAX_CHARS).join('')
  if (style === 'counter') text = counterText(text, (elapsed - layer.from) / COUNT_UP_SECONDS)
  const runs = runsOf(text, plate)
  if (!runs.length) return

  let font = Math.max(1, Math.round(side * (finite(layer.size) && layer.size > 0 ? layer.size : 6) / 100))
  const setFont = () => { ctx.font = `${WEIGHT[style]} ${font}px ${SANS}` }
  setFont()
  let widths = runs.map(r => ctx.measureText(r.text).width)
  let textWidth = widths.reduce((a, b) => a + b, 0)
  const room = width * 0.92 - (plate ? font * 1.1 : 0)
  if (textWidth > room && room > 0) {
    font = Math.max(1, Math.floor(font * room / textWidth))
    setFont()
    widths = runs.map(r => ctx.measureText(r.text).width)
    textWidth = widths.reduce((a, b) => a + b, 0)
  }
  const padX = plate ? font * 0.55 : 0
  const padY = plate ? font * 0.3 : 0
  const boxW = textWidth + padX * 2
  const boxH = font * 1.2 + padY * 2
  const half = Math.min(boxW / 2, width / 2)
  const cx = Math.min(width - half, Math.max(half, width * (finite(layer.x) ? layer.x : 50) / 100))
  const cy = height * (finite(layer.y) ? layer.y : 50) / 100

  const { motion, loop } = pose
  const scale = motion.scale * loop.scale
  const alpha = clamp01(motion.opacity * loop.opacity)
  ctx.translate(cx + (motion.translate[0] + loop.translate[0]) * side, cy + (motion.translate[1] + loop.translate[1]) * side)
  if (loop.rotate && typeof ctx.rotate === 'function') ctx.rotate(loop.rotate * Math.PI / 180)
  if (scale !== 1 && typeof ctx.scale === 'function') ctx.scale(scale, scale)
  ctx.globalAlpha = alpha
  if (alpha <= 0.001 || scale <= 1e-4) return

  const [top, right, bottom, left] = motion.clip
  if (top || right || bottom || left) {
    // Plain text has outlines and shadows reaching past its box.
    const margin = plate ? 0 : font * 0.3
    const w = boxW + margin * 2
    const h = boxH + margin * 2
    const shownW = w * (1 - left - right)
    const shownH = h * (1 - top - bottom)
    if (shownW <= 0 || shownH <= 0) return
    if (typeof ctx.clip === 'function') {
      ctx.beginPath()
      ctx.rect(-w / 2 + left * w, -h / 2 + top * h, shownW, shownH)
      ctx.clip()
    }
  }
  const blur = motion.blur * side
  if (blur > 0.3) ctx.filter = `blur(${blur.toFixed(2)}px)`

  if (plate) {
    ctx.fillStyle = style === 'caption' ? 'rgba(10, 10, 10, 0.58)' : color
    roundedBox(ctx, -boxW / 2, -boxH / 2, boxW, boxH, style === 'price' ? boxH / 2 : font * 0.3)
  }

  // Typing reveals code points across all runs; positions follow the full text.
  const total = runs.reduce((n, r) => n + codePoints(r.text).length, 0)
  let budget = motion.chars < 1 ? Math.max(1, Math.ceil(total * motion.chars)) : total
  const shown = runs.map(r => {
    const chars = codePoints(r.text)
    const keep = Math.min(chars.length, budget)
    budget -= keep
    return keep === chars.length ? r.text : chars.slice(0, keep).join('')
  })
  ctx.textAlign = 'left'
  ctx.textBaseline = 'middle'
  const ink = style === 'caption' ? color : plate ? inkOn(color) : color
  const y = font * 0.04
  if (!plate) {
    ctx.shadowColor = 'rgba(0, 0, 0, 0.42)'
    ctx.shadowBlur = font * 0.28
    ctx.shadowOffsetY = font * 0.05
    if ((style === 'title' || style === 'counter') && typeof ctx.strokeText === 'function') {
      ctx.lineJoin = 'round'
      ctx.lineWidth = Math.max(1, font * 0.09)
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.62)'
      let x = -textWidth / 2
      shown.forEach((s, i) => {
        if (s) ctx.strokeText(s, x, y)
        x += widths[i]
      })
      ctx.shadowColor = 'rgba(0, 0, 0, 0)'
    }
  }
  let x = -textWidth / 2
  shown.forEach((s, i) => {
    if (s) {
      ctx.fillStyle = runs[i].accent ? ACCENT : ink
      ctx.fillText(s, x, y)
    }
    x += widths[i]
  })
}

export function paintLayers(ctx: CanvasRenderingContext2D, layers: FilmLayer[] | undefined, elapsed: number): void {
  if (!Array.isArray(layers) || !finite(elapsed) || !(Math.min(ctx.canvas.width, ctx.canvas.height) > 0)) return
  for (const layer of layers) {
    if (!layer || typeof layer !== 'object') continue
    const pose = layerPose(layer, elapsed)
    if (!pose) continue
    ctx.save()
    try {
      drawLayer(ctx, layer, pose, elapsed)
    } finally {
      ctx.restore()
    }
  }
}

// ---- Captions ----

type Piece = { word: string; space: boolean; start: number; end: number }

// Letter runs of spaced scripts, numbers with one decimal part, or any single other character.
const PIECES = /(?:(?![\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}])[\p{L}\p{M}])+(?:['’](?:(?![\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}])[\p{L}\p{M}])+)*|\p{Nd}+(?:[.,]\p{Nd}+)?|\S/gu

function piecesOf(text: string, cue?: SpokenCue): Piece[] {
  if (cue) {
    const span = cue.end - cue.start > 0 ? cue.end - cue.start : 1
    return cue.words.filter(w => typeof w?.text === 'string' && w.text.trim()).map((w, i, all) => ({
      word: w.text.trim(),
      space: i > 0 && separator(all[i - 1].text.trim(), w.text.trim()) === ' ',
      start: (w.start - cue.start) / span,
      end: (w.end - cue.start) / span,
    }))
  }
  const pieces: Piece[] = []
  const weights: number[] = []
  for (const match of text.matchAll(PIECES)) {
    const at = match.index ?? 0
    pieces.push({ word: match[0], space: at > 0 && text[at - 1] === ' ', start: 0, end: 0 })
    const spoken = match[0].match(/[\p{L}\p{N}]/gu)?.length ?? 0
    weights.push(spoken || 0.35)
  }
  // Share the caption's time by spoken characters, cumulatively across pages.
  const total = weights.reduce((a, b) => a + b, 0)
  let acc = 0
  pieces.forEach((p, i) => {
    p.start = acc / total
    acc += weights[i]
    p.end = acc / total
  })
  if (pieces.length) {
    pieces[0].start = 0
    pieces[pieces.length - 1].end = 1
  }
  return pieces
}

function layoutPages(text: string, measure: (text: string) => number, maxWidth: number, maxLines: number, cue: SpokenCue | undefined, splitWide: boolean): CaptionPage[] {
  const normal = String(text ?? '').replace(/\s+/g, ' ').trim()
  if (!normal) return []
  const queue = piecesOf(normal, cue)
  const lines: CaptionLine[] = []
  let line: CaptionLine = { tokens: [], width: 0 }
  for (let i = 0; i < queue.length; i++) {
    const piece = queue[i]
    let token = piece.space && line.tokens.length ? ' ' + piece.word : piece.word
    let width = measure(token)
    if (line.tokens.length && line.width + width > maxWidth) {
      lines.push(line)
      line = { tokens: [], width: 0 }
      token = piece.word
      width = measure(token)
    }
    const chars = codePoints(piece.word)
    if (splitWide && !line.tokens.length && width > maxWidth && chars.length > 1) {
      // Too wide for any line: break it into characters with the same timing.
      const step = (piece.end - piece.start) / chars.length
      queue.splice(i, 1, ...chars.map((word, k) => ({
        word, space: k === 0 && piece.space, start: piece.start + step * k, end: piece.start + step * (k + 1),
      })))
      i--
      continue
    }
    line.tokens.push({ text: token, width, start: piece.start, end: piece.end })
    line.width += width
  }
  if (line.tokens.length) lines.push(line)
  const per = Math.max(1, Math.floor(maxLines) || 2)
  const pages: CaptionPage[] = []
  for (let i = 0; i < lines.length; i += per) pages.push({ lines: lines.slice(i, i + per) })
  return pages
}

/** Word-wrapped caption pages with per-token timing (from the cue's words when given). */
export function captionPages(text: string, measure: (text: string) => number, maxWidth: number, maxLines = 2, cue?: SpokenCue): CaptionPage[] {
  return layoutPages(text, measure, maxWidth, maxLines, cue, false)
}

// Specs are immutable, so derived cues are cached per word list.
const cueMemo = new WeakMap<object, Map<string, SpokenCue[] | undefined>>()
function cuesFor(span: Pick<Range, 'from' | 'length' | 'rate'>, text: string, words: NonNullable<ClipEdit['spokenWords']>) {
  let memo = cueMemo.get(words)
  if (!memo) cueMemo.set(words, memo = new Map())
  const key = [span.from, span.length, span.rate, text].join('\u0001')
  if (memo.has(key)) return memo.get(key)
  const cues = spokenCues(span, text, words)
  if (memo.size > 64) memo.clear()
  memo.set(key, cues)
  return cues
}

type Layout = { text: string; style: CaptionStyle; cue?: SpokenCue; width: number; font: string; pages: CaptionPage[]; space: number }
// A transition paints two shots alternately on one scratch context, so keep a few.
const layouts = new WeakMap<object, Layout[]>()
const KEEP_LAYOUTS = 4

function layoutFor(ctx: CanvasRenderingContext2D, text: string, style: CaptionStyle, cue: SpokenCue | undefined, maxWidth: number): Layout {
  const width = ctx.canvas.width
  const font = ctx.font
  let list = layouts.get(ctx)
  if (!list) layouts.set(ctx, list = [])
  const index = list.findIndex(l => l.text === text && l.style === style && l.cue === cue && l.width === width && l.font === font)
  if (index >= 0) {
    const [hit] = list.splice(index, 1)
    list.unshift(hit)
    return hit
  }
  const measure = (s: string) => ctx.measureText(s).width
  const pages = layoutPages(text, measure, maxWidth, 2, cue, style === 'clean')
  const layout: Layout = { text, style, cue, width, font, pages, space: style === 'clean' ? 0 : measure(' ') }
  list.unshift(layout)
  list.length = Math.min(list.length, KEEP_LAYOUTS)
  return layout
}

const normalized = (text: string) => text.trim().replace(/[\r\n]+/g, '\n')

export function paintCaption(ctx: CanvasRenderingContext2D, text: string | undefined, elapsed: number, length: number, opts: CaptionStyleOptions = {}): void {
  if (typeof text !== 'string' || !text.trim()) return
  const { width, height } = ctx.canvas
  const side = Math.min(width, height)
  if (!(side > 0) || !finite(elapsed)) return
  let body = normalized(text)
  let origin = 0
  let span = length
  let cue: SpokenCue | undefined
  if (opts.span && Array.isArray(opts.words) && opts.words.length) {
    const cues = cuesFor(opts.span, body, opts.words)
    if (cues?.length) {
      // Measured speech: show each phrase only while it is spoken.
      cue = cues.find(c => c.start <= elapsed && elapsed < c.end)
      if (!cue) return
      body = cue.text
      origin = cue.start
      span = cue.end - cue.start
    }
  }
  const style = opts.style && CAPTION_STYLES.includes(opts.style) ? opts.style : 'clean'
  const base = opts.color ?? '#ffffff'
  const accent = opts.highlight ?? ACCENT
  const font = Math.max(10, Math.round(side * 0.052))
  ctx.font = `700 ${font}px ${SANS}`
  const pad = font * 0.45
  const layout = layoutFor(ctx, body, style, cue, width * 0.86 - (style === 'pill' ? pad * 2 : 0))
  const pages = layout.pages
  if (!pages.length) return
  const local = elapsed - origin
  const t = span > 0 ? clamp01(local / span) : 0
  let page = pages[0]
  if (style === 'clean') page = pages[Math.min(pages.length - 1, Math.floor(t * pages.length))]
  else for (const p of pages) if (p.lines[0].tokens[0].start <= t) page = p

  const lineHeight = font * 1.32
  const lastY = height * 0.885
  const firstY = lastY - (page.lines.length - 1) * lineHeight
  const stroke = typeof ctx.strokeText === 'function'
  ctx.textBaseline = 'middle'
  ctx.lineJoin = 'round'
  ctx.lineWidth = Math.max(2, font * 0.15)
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.8)'

  if (style === 'clean') {
    ctx.textAlign = 'center'
    ctx.fillStyle = base
    page.lines.forEach((line, i) => {
      const s = line.tokens.map(tk => tk.text).join('')
      const y = firstY + i * lineHeight
      if (stroke) ctx.strokeText(s, width / 2, y)
      ctx.fillText(s, width / 2, y)
    })
    return
  }

  ctx.textAlign = 'left'
  // Word boxes skip the token's leading space.
  const placed = page.lines.flatMap((line, i) => {
    let x = (width - line.width) / 2
    return line.tokens.map(token => {
      const lead = token.text.startsWith(' ') ? layout.space : 0
      const item = { token, x, lead, y: firstY + i * lineHeight }
      x += token.width
      return item
    })
  })
  const active = (tk: CaptionToken) => tk.start <= t && t < tk.end

  if (style === 'pill') {
    const widest = Math.max(...page.lines.map(l => l.width))
    ctx.fillStyle = 'rgba(12, 12, 12, 0.66)'
    roundedBox(ctx, (width - widest) / 2 - pad, firstY - lineHeight / 2 - pad * 0.35, widest + pad * 2,
      page.lines.length * lineHeight + pad * 0.7, font * 0.42)
    for (const { token, x, y } of placed) {
      ctx.fillStyle = active(token) ? accent : base
      ctx.fillText(token.text, x, y)
    }
    return
  }

  if (style === 'highlight') {
    for (const { token, x, lead, y } of placed) {
      if (!active(token)) continue
      ctx.fillStyle = accent
      roundedBox(ctx, x + lead - font * 0.14, y - font * 0.62, token.width - lead + font * 0.28, font * 1.24, font * 0.22)
    }
    for (const { token, x, y } of placed) {
      if (active(token)) {
        ctx.fillStyle = '#121212'
      } else {
        ctx.fillStyle = base
        if (stroke) ctx.strokeText(token.text, x, y)
      }
      ctx.fillText(token.text, x, y)
    }
    return
  }

  // Typewriter: words appear at their start time, the newest in the accent colour.
  let caret: { x: number; y: number } | undefined
  for (const { token, x, y } of placed) {
    if (token.start > t) continue
    ctx.fillStyle = active(token) ? accent : base
    if (stroke) ctx.strokeText(token.text, x, y)
    ctx.fillText(token.text, x, y)
    caret = { x: x + token.width, y }
  }
  const blinkOn = Math.floor(Math.max(0, local) * 2) % 2 === 1
  if (caret && blinkOn && typeof ctx.fillRect === 'function') {
    ctx.fillStyle = accent
    ctx.fillRect(caret.x + font * 0.08, caret.y - font * 0.46, Math.max(2, font * 0.08), font * 0.92)
  }
}

/** One SRT for the film: measured phrases where the words still match, otherwise one cue per shot. */
export function filmSrt(ranges: Range[], subtitles: string[], edits?: (ClipEdit | undefined)[]): string {
  const cues: { at: number; to: number; text: string }[] = []
  ranges.forEach((range, i) => {
    const text = normalized(String(subtitles[i] ?? ''))
    if (!text) return
    const words = edits?.[i]?.spokenWords
    const spoken = Array.isArray(words) && words.length ? cuesFor(range, text, words) : undefined
    if (spoken?.length) for (const c of spoken) cues.push({ at: range.at + c.start, to: range.at + c.end, text: c.text })
    else cues.push({ at: range.at, to: range.at + range.length, text })
  })
  return cuesSrt(cues)
}
