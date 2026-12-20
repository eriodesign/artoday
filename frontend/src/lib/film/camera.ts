import { clamp01, ease, type Ease } from './transitions'

// Simulated camera moves on a single shot. The compositor (filmFrame.ts) moves
// the canvas origin by `translate × (width, height)` and scales about it, so a
// positive x moves the picture right and a positive y moves it down.

export interface CameraRate {
  /** Change of scale per second: > 0 pushes in, < 0 pulls out. */
  zoom?: number
  /** Picture travel per second, as fractions of the canvas width and height. */
  pan?: [number, number]
  /** Seconds. Written by splits so each piece keeps evaluating the original move. */
  window?: { offset: number; duration: number }
}

export interface CameraMove {
  /** Shot-local frames at the project fps (fractional after a split). */
  from: number
  to: number
  /** At `from` and at `to`. Values below 1 count as 1. */
  scale: [number, number]
  /** Picture point that stays put on screen, as fractions of the frame. Default centre. */
  focus?: [number, number]
  /** Extra offset at `from` and at `to`, as fractions of the canvas. */
  shift?: [[number, number], [number, number]]
  ease?: Ease
  /** Portion of the easing curve this move covers (kept when a move is cut in two). */
  phase?: [number, number]
}

export type CameraSpec = CameraRate | { moves: CameraMove[] }
export interface CameraState { scale: number; translate: [number, number] }
export const STILL_CAMERA: CameraState = Object.freeze({ scale: 1, translate: Object.freeze([0, 0]) as [number, number] })

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const lerp = (a: number, b: number, t: number) => a + (b - a) * t
const pair = (v: unknown, fallback: [number, number]): [number, number] =>
  Array.isArray(v) && finite(v[0]) && finite(v[1]) ? [v[0], v[1]] : fallback
const framesPerSecond = (fps: number | undefined) => finite(fps) && fps > 0 ? fps : 30
const isKeyframed = (spec: CameraSpec): spec is { moves: CameraMove[] } => 'moves' in spec

// A cleaned-up move. `end` is where its ramp stops: a zero-length move still
// ramps over one frame unless the next move starts sooner.
type Move = {
  from: number; to: number; end: number
  scale: [number, number]
  focus: [number, number]
  shift: [[number, number], [number, number]]
  ease: Ease
  phase: [number, number]
  hasFocus: boolean; hasShift: boolean; hasPhase: boolean
}

const cleaned = new WeakMap<object, Move[]>()

function keyframes(moves: unknown): Move[] {
  if (!Array.isArray(moves)) return []
  const hit = cleaned.get(moves)
  if (hit) return hit
  const valid = moves.filter((m): m is CameraMove => !!m && finite(m.from) && finite(m.to) && m.to >= m.from &&
    Array.isArray(m.scale) && finite(m.scale[0]) && finite(m.scale[1]))
  const sorted = valid.map((m, i) => ({ m, i })).sort((a, b) => a.m.from - b.m.from || a.i - b.i).map(x => x.m)
  const out: Move[] = []
  for (const m of sorted) {
    const last = out.at(-1)
    if (last && m.from < last.to) continue
    const shift = Array.isArray(m.shift) ? m.shift : undefined
    const phase = pair(m.phase, [0, 1])
    out.push({
      from: m.from, to: m.to, end: m.to,
      scale: [Math.max(1, m.scale[0]), Math.max(1, m.scale[1])],
      focus: pair(m.focus, [0.5, 0.5]),
      shift: [pair(shift?.[0], [0, 0]), pair(shift?.[1], [0, 0])],
      ease: m.ease === 'in' || m.ease === 'out' || m.ease === 'in-out' ? m.ease : 'linear',
      phase,
      hasFocus: Array.isArray(m.focus), hasShift: !!shift, hasPhase: Array.isArray(m.phase),
    })
  }
  for (let i = 0; i < out.length; i++) {
    const m = out[i]
    if (m.to === m.from) m.end = Math.min(m.from + 1, out[i + 1]?.from ?? Infinity)
  }
  cleaned.set(moves, out)
  return out
}

// Eased position of a move at local progress t, honouring the stored phase.
function curve(m: Move, t: number) {
  if (t <= 0) return 0
  if (t >= 1) return 1
  if (m.ease === 'linear') return t
  const [p0, p1] = m.phase
  if (p0 === 0 && p1 === 1) return ease(m.ease, t)
  const lo = ease(m.ease, p0)
  const hi = ease(m.ease, p1)
  return hi > lo ? (ease(m.ease, p0 + (p1 - p0) * t) - lo) / (hi - lo) : t
}

const progress = (m: Move, n: number) => {
  const span = m.to > m.from ? m.to - m.from : 1
  return clamp01((n - m.from) / span)
}

type Pose = { scale: number; focus: [number, number]; shift: [number, number] }

function poseOf(m: Move, t: number): Pose {
  const e = curve(m, t)
  return {
    scale: lerp(m.scale[0], m.scale[1], e),
    focus: m.focus,
    shift: [lerp(m.shift[0][0], m.shift[1][0], e), lerp(m.shift[0][1], m.shift[1][1], e)],
  }
}

// Split pieces start moves at fractional frames; absorb rounding noise at a move's first frame.
const ON_FRAME = 1e-6

function poseAt(moves: Move[], n: number): Pose | undefined {
  if (!moves.length) return
  let active = moves[0]
  for (const m of moves) {
    if (m.from <= n + ON_FRAME) active = m
    else break
  }
  return poseOf(active, progress(active, n))
}

// Keeps the focus point fixed on screen while scaling about the canvas centre.
const stateOf = ({ scale, focus, shift }: Pose): CameraState => ({
  scale,
  translate: [(1 - scale) * (focus[0] - 0.5) + shift[0] + 0, (1 - scale) * (focus[1] - 0.5) + shift[1] + 0],
})

function rateAt(spec: CameraRate, elapsed: number, length: number): CameraState {
  const zoom = finite(spec.zoom) ? spec.zoom : 0
  const pan: [number, number] = Array.isArray(spec.pan) ? [finite(spec.pan[0]) ? spec.pan[0] : 0, finite(spec.pan[1]) ? spec.pan[1] : 0] : [0, 0]
  const w = spec.window
  const windowed = !!w && finite(w.offset) && finite(w.duration)
  const span = Math.max(0, windowed ? w!.duration : finite(length) ? length : 0)
  const at = (windowed ? w!.offset : 0) + (finite(elapsed) ? elapsed : 0)
  const t = Math.min(span, Math.max(0, at))
  const zoomed = zoom >= 0 ? zoom * t : -zoom * (span - t)
  // Constant extra zoom so a constant pan never uncovers an edge over the shot.
  const margin = Math.max(Math.abs(pan[0]), Math.abs(pan[1])) * span
  const mid = t - span / 2
  return { scale: 1 + zoomed + margin, translate: [pan[0] * mid + 0, pan[1] * mid + 0] }
}

export function cameraAt(spec: CameraSpec | undefined, elapsed: number, length: number, fps = 30): CameraState {
  if (!spec || typeof spec !== 'object') return STILL_CAMERA
  if (!isKeyframed(spec)) return rateAt(spec, elapsed, length)
  const n = Math.max(0, finite(elapsed) ? elapsed : 0) * framesPerSecond(fps)
  const pose = poseAt(keyframes(spec.moves), n)
  return pose ? stateOf(pose) : STILL_CAMERA
}

function persist(m: Move, from: number, to: number, scale: [number, number], shift: Move['shift'], phase?: [number, number]): CameraMove {
  const out: CameraMove = { from, to, scale: [scale[0], scale[1]] }
  if (m.hasFocus) out.focus = [...m.focus]
  if (m.hasShift || shift.flat().some(Boolean)) out.shift = [[...shift[0]], [...shift[1]]]
  if (m.ease !== 'linear') out.ease = m.ease
  if (m.ease !== 'linear' && phase) out.phase = phase
  return out
}

// Moves (or parts of moves) between frames lo and hi, rebased so lo becomes 0.
function sliceMoves(moves: Move[], lo: number, hi: number): CameraMove[] {
  const out: CameraMove[] = []
  for (const m of moves) {
    if (m.end <= lo || m.from >= hi) continue
    const a = Math.max(m.from, lo)
    const b = Math.min(m.end, hi)
    if (a === m.from && b === m.end) {
      // Wholly inside: keep it as stored, only shifted.
      out.push(persist(m, m.from - lo, m.to - lo, m.scale, m.shift, m.hasPhase ? [...m.phase] : undefined))
      continue
    }
    const span = m.to > m.from ? m.to - m.from : 1
    const ta = (a - m.from) / span
    const tb = (b - m.from) / span
    const [p0, p1] = m.phase
    const start = poseOf(m, ta)
    const stop = poseOf(m, tb)
    out.push(persist(m, a - lo, b - lo, [start.scale, stop.scale], [start.shift, stop.shift], [p0 + (p1 - p0) * ta, p0 + (p1 - p0) * tb]))
  }
  // Starting inside a hold: pin the held framing until the next move begins.
  if (moves.length && (!out.length || (out[0].from > 0 && moves[0].from <= lo))) {
    const held = poseAt(moves, lo)!
    const source = moves.findLast(m => m.from <= lo) ?? moves[0]
    out.unshift(persist({ ...source, ease: 'linear' }, 0, out[0]?.from ?? Math.max(0, hi - lo), [held.scale, held.scale], [held.shift, held.shift]))
  }
  return out
}

/** Split a shot of `duration` rendered seconds at `seconds`. Both pieces reproduce the original framing. */
export function splitCamera(spec: CameraSpec, seconds: number, duration: number, fps = 30): [CameraSpec, CameraSpec] {
  if (!isKeyframed(spec)) {
    const window = spec.window ?? { offset: 0, duration }
    return [{ ...spec, window }, { ...spec, window: { ...window, offset: window.offset + seconds } }]
  }
  const rate = framesPerSecond(fps)
  const cut = seconds * rate
  const total = duration * rate
  const moves = keyframes(spec.moves)
  return [{ moves: sliceMoves(moves, 0, cut) }, { moves: sliceMoves(moves, cut, Math.max(cut, total)) }]
}

/** Largest scale the shot reaches (at least 1). */
export function cameraPeak(spec: CameraSpec | undefined, length: number, fps = 30): number {
  if (!spec || typeof spec !== 'object') return 1
  if (!isKeyframed(spec)) {
    return Math.max(1, cameraAt(spec, 0, length, fps).scale, cameraAt(spec, length, length, fps).scale)
  }
  return keyframes(spec.moves).reduce((peak, m) => Math.max(peak, m.scale[0], m.scale[1]), 1)
}

/** How far the raw move uncovers a canvas edge at either endpoint (0 = never). */
export function edgeShown(m: CameraMove): number {
  let worst = 0
  for (const i of [0, 1] as const) {
    const scale = finite(m.scale?.[i]) ? m.scale[i] : 1
    const focus = pair(m.focus, [0.5, 0.5])
    const shift = pair(m.shift?.[i], [0, 0])
    const slack = (scale - 1) / 2
    for (const axis of [0, 1] as const) {
      const offset = (1 - scale) * (focus[axis] - 0.5) + shift[axis]
      worst = Math.max(worst, Math.abs(offset) - slack)
    }
  }
  return worst > 1e-12 ? worst : 0
}
