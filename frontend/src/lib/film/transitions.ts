import type { ClipEdit } from '../timeline'

// Shot transitions for the timeline compositor (filmFrame.ts) plus the easing
// vocabulary shared by camera moves and text-layer motion. Every function is
// pure: export, live monitor and rehearsal must paint identical frames.

export type Ease = 'linear' | 'in' | 'out' | 'in-out'
export type Direction = 'left' | 'right' | 'up' | 'down'
export type WipeDirection = Direction | 'center-out' | 'edges-in'
export type TransitionName = 'fade' | 'flash' | 'dissolve' | 'wipe' | 'slide' | 'zoom' | 'spin' | 'blur' | 'glitch' | 'shake' | 'whip'
export type TransitionSide = 'both' | 'after' | 'before'
type Mode = 'push' | 'cover' | 'reveal'
type Via = 'black' | 'white'

export const TRANSITION_NAMES: readonly TransitionName[] =
  ['fade', 'flash', 'dissolve', 'wipe', 'slide', 'zoom', 'spin', 'blur', 'glitch', 'shake', 'whip']

/** Stored on `edit.transitionIn`. Omitted fields fall back to the kind's defaults. */
export interface TransitionSpec {
  kind: TransitionName
  frames?: number
  direction?: WipeDirection
  mode?: Mode
  via?: Via
  ease?: Ease
  side?: TransitionSide
  strength?: number
}

export interface ResolvedTransition {
  kind: TransitionName
  /** First mixed film frame. The span is a … a + frames − 1. */
  a: number
  frames: number
  /** Film frame where the incoming shot starts. */
  boundary: number
  direction: WipeDirection
  mode: Mode
  via: Via
  ease: Ease
  side: TransitionSide
  strength: number
}

export interface LayerClipRect { kind: 'rect'; hidden: [number, number, number, number] }
export interface LayerClipCircle { kind: 'circle'; radius: number }
export type LayerClip = LayerClipRect | LayerClipCircle
export interface LayerState {
  opacity: number
  translate: [number, number]
  scale: number
  rotate: number
  blur: number
  smear: [number, number]
  clip: LayerClip | null
  z: number
}
export interface TransitionState { old: LayerState; next: LayerState; overlay?: { color: string; opacity: number } }
export interface TransitionDefault { frames: number; direction: WipeDirection; mode: Mode; via: Via; ease: Ease }

const preset = (frames: number, ease: Ease, via: Via = 'black'): TransitionDefault =>
  ({ frames, direction: 'left', mode: 'push', via, ease })

/** Frame counts are defined at 30 fps and scaled to the project rate. */
export const TRANSITION_DEFAULTS: Readonly<Record<TransitionName, TransitionDefault>> = {
  fade: preset(12, 'linear'),
  flash: preset(6, 'linear', 'white'),
  dissolve: preset(12, 'in-out'),
  wipe: preset(10, 'in-out'),
  slide: preset(10, 'in-out'),
  zoom: preset(10, 'in-out'),
  spin: preset(12, 'in-out'),
  blur: preset(10, 'in-out'),
  glitch: preset(8, 'linear'),
  shake: preset(10, 'linear'),
  whip: preset(8, 'in-out'),
}

export const DIRECTED_TRANSITIONS: readonly TransitionName[] = ['slide', 'whip']
export const ONE_SIDED_TRANSITIONS: readonly TransitionName[] = ['blur', 'zoom', 'shake', 'flash', 'whip', 'glitch', 'fade', 'spin']

const isName = (v: unknown): v is TransitionName => typeof v === 'string' && (TRANSITION_NAMES as readonly string[]).includes(v)
// Turns -0 into 0 so states compare equal however they were reached.
const num = (v: number) => v + 0

export function clamp01(v: number): number {
  return v > 0 ? (v < 1 ? v : 1) : 0
}

/** Monotonic curves through (0, 0) and (1, 1). `in-out` is point-symmetric about (0.5, 0.5). */
export function ease(kind: Ease, t: number): number {
  const x = clamp01(t)
  switch (kind) {
    case 'in': return x * x
    case 'out': return 1 - (1 - x) * (1 - x)
    case 'in-out': return x * x * (3 - 2 * x)
    default: return x
  }
}

/** Deterministic pseudo-random value in [0, 1) for an integer seed. */
export function hash01(i: number): number {
  let h = Math.imul((i | 0) ^ 0x5bd1e995, 0x2c1b3c6d)
  h ^= h >>> 15
  h = Math.imul(h, 0x297a2d39)
  h ^= h >>> 12
  h = Math.imul(h ^ 0x9e3779b9, 0x85ebca6b)
  h ^= h >>> 16
  return (h >>> 0) / 4294967296
}

/** Smallest uniform scale at which the canvas, rotated by `deg` about its centre, still covers it. */
export function coverScale(deg: number, canvas: { width: number; height: number }): number {
  const { width: w, height: h } = canvas
  if (!(w > 0) || !(h > 0) || !Number.isFinite(deg)) return 1
  const snap = (v: number) => v < 1e-12 ? 0 : 1 - v < 1e-12 ? 1 : v
  const rad = deg * Math.PI / 180
  const c = snap(Math.abs(Math.cos(rad)))
  const s = snap(Math.abs(Math.sin(rad)))
  return Math.max(1, (w * c + h * s) / w, (w * s + h * c) / h)
}

export function transitionFrames(kind: TransitionName, fps: number): number {
  const base = TRANSITION_DEFAULTS[kind]?.frames ?? 10
  const rate = Number.isFinite(fps) && fps > 0 ? fps : 30
  return Math.max(1, Math.round(base * rate / 30))
}

export function resolveTransition(spec: TransitionSpec, boundary: number, prevFrames: number, curFrames: number, fps: number): ResolvedTransition | undefined {
  if (!spec || !isName(spec.kind)) return
  const room = Math.min(prevFrames, curFrames)
  if (!(boundary >= prevFrames) || !(room >= 1)) return
  const kind = spec.kind
  const base = TRANSITION_DEFAULTS[kind]
  const asked = typeof spec.frames === 'number' && Number.isFinite(spec.frames) && spec.frames > 0
    ? Math.round(spec.frames) : transitionFrames(kind, fps)
  const frames = Math.min(room, Math.max(1, asked))
  const side: TransitionSide = spec.side === 'after' || spec.side === 'before' ? spec.side : 'both'
  const a = side === 'after' ? boundary : side === 'before' ? boundary - frames : boundary - Math.floor(frames / 2)
  return {
    kind, a, frames, boundary,
    direction: spec.direction ?? base.direction,
    mode: spec.mode ?? base.mode,
    via: spec.via ?? base.via,
    ease: spec.ease ?? (side === 'after' ? 'out' : side === 'before' ? 'in' : base.ease),
    side,
    strength: spec.strength ?? 1,
  }
}

export function timelineTransitions(spans: readonly { at: number; length: number }[], edits: readonly (ClipEdit | undefined)[], fps: number): (ResolvedTransition | undefined)[] {
  const frame = (seconds: number) => Math.round(seconds * fps)
  return spans.map((span, i) => {
    const spec = edits[i]?.transitionIn
    if (!i || !spec) return undefined
    const prev = spans[i - 1]
    return resolveTransition(spec, frame(span.at), frame(prev.at + prev.length) - frame(prev.at),
      frame(span.at + span.length) - frame(span.at), fps)
  })
}

/**
 * Progress of film frame `n` through the transition. A straddling transition
 * never shows either shot unmixed; one-sided ones peak exactly at the cut.
 */
export function transitionProgress(tr: ResolvedTransition, n: number): number {
  const i = n - tr.a
  const f = Math.max(1, tr.frames)
  if (tr.side === 'after') return clamp01(i / f)
  if (tr.side === 'before') return clamp01((i + 1) / f)
  return clamp01((i + 1) / (f + 1))
}

// The integer frame a progress value was derived from (inverse of transitionProgress).
function frameIndex(tr: ResolvedTransition, p: number) {
  const f = Math.max(1, tr.frames)
  const i = tr.side === 'after' ? Math.round(p * f) : tr.side === 'before' ? Math.round(p * f) - 1 : Math.round(p * (f + 1)) - 1
  return Math.max(0, i)
}

const shown = (patch: Partial<LayerState> = {}): LayerState =>
  ({ opacity: 1, translate: [0, 0], scale: 1, rotate: 0, blur: 0, smear: [0, 0], clip: null, z: 0, ...patch })
const gone = (z = 0) => shown({ opacity: 0, z })

function unit(direction: WipeDirection): [number, number] {
  switch (direction) {
    case 'right': return [1, 0]
    case 'up': return [0, -1]
    case 'down': return [0, 1]
    default: return [-1, 0]
  }
}
const along = (d: [number, number], k: number): [number, number] => [num(d[0] * k), num(d[1] * k)]
// Zero at both ends, one in the middle.
const bump = (e: number) => 4 * e * (1 - e)
// A picture scaled by s keeps (s − 1) / 2 of slack on each side.
const hideEdges = (dx: number, dy = 0) => 1 + 2 * Math.max(Math.abs(dx), Math.abs(dy))
const tint = (via: Via) => via === 'white' ? '#ffffff' : '#000000'

// Tunable magnitudes, as fractions of the canvas (or degrees).
const FADE_PLATEAU = 1.25
const FLASH_PLATEAU = 2.5
const ZOOM_PUSH = 0.6
const ZOOM_SETTLE = 0.15
const SPIN_DEGREES = 30
const SPIN_BLUR = 0.012
const BLUR_PEAK = 0.05
const GLITCH_JITTER = 0.06
const SHAKE_KICK = 0.035
const WHIP_SMEAR = 0.09
const WHIP_TRAVEL = 0.12

function pickedShots(showNext: boolean, old: Partial<LayerState>, next: Partial<LayerState>) {
  return showNext ? { old: gone(), next: shown({ ...next, z: 1 }) } : { old: shown({ ...old, z: 1 }), next: gone() }
}

function bothSides(tr: ResolvedTransition, p: number, canvas: { width: number; height: number }): TransitionState {
  const e = ease(tr.ease, p)
  const s = Number.isFinite(tr.strength) ? Math.max(0, tr.strength) : 1
  const late = e >= 0.5
  // Progress inside the half that is currently visible.
  const half = late ? (e - 0.5) * 2 : e * 2
  switch (tr.kind) {
    case 'fade':
    case 'flash': {
      const plateau = tr.kind === 'flash' ? FLASH_PLATEAU : FADE_PLATEAU
      const veil = Math.min(1, clamp01((1 - Math.abs(2 * e - 1)) * plateau) * s)
      return { ...pickedShots(late, {}, {}), overlay: { color: tr.kind === 'flash' ? '#ffffff' : tint(tr.via), opacity: veil } }
    }
    case 'dissolve':
      return { old: shown(), next: shown({ opacity: e, z: 1 }) }
    case 'wipe': {
      if (tr.direction === 'center-out') return { old: shown(), next: shown({ z: 1, clip: { kind: 'circle', radius: e } }) }
      if (tr.direction === 'edges-in') {
        return { old: shown({ z: 1, opacity: e < 1 ? 1 : 0, clip: { kind: 'circle', radius: num(1 - e) } }), next: shown() }
      }
      const hidden: [number, number, number, number] = [0, 0, 0, 0]
      const side = tr.direction === 'up' ? 0 : tr.direction === 'right' ? 1 : tr.direction === 'down' ? 2 : 3
      hidden[side] = num(1 - e)
      return { old: shown(), next: shown({ z: 1, clip: { kind: 'rect', hidden } }) }
    }
    case 'slide': {
      const d = unit(tr.direction)
      if (tr.mode === 'cover') return { old: shown(), next: shown({ z: 1, translate: along(d, e - 1) }) }
      if (tr.mode === 'reveal') return { old: shown({ z: 1, translate: along(d, e) }), next: shown() }
      return { old: shown({ translate: along(d, e) }), next: shown({ z: 1, translate: along(d, e - 1) }) }
    }
    case 'zoom':
      return {
        old: shown({ z: 1, opacity: num(1 - e), scale: 1 + ZOOM_PUSH * s * e }),
        next: shown({ scale: 1 + ZOOM_SETTLE * s * (1 - e) }),
      }
    case 'spin': {
      const angle = SPIN_DEGREES * s * (late ? half - 1 : half)
      const turned = { rotate: num(angle), scale: coverScale(angle, canvas), blur: SPIN_BLUR * s * bump(half) }
      return pickedShots(late, turned, turned)
    }
    case 'blur': {
      const amount = BLUR_PEAK * s * (late ? 1 - half : half)
      const soft = { blur: num(amount), scale: 1 + amount * 1.5 }
      return pickedShots(late, soft, soft)
    }
    case 'glitch': {
      const i = frameIndex(tr, p)
      const seed = i * 7919 + tr.frames * 31
      const showNext = hash01(seed) < e
      const dx = (hash01(seed + 1) * 2 - 1) * GLITCH_JITTER * s * bump(e)
      const jolt = { translate: [num(dx), 0] as [number, number], scale: hideEdges(dx), smear: [num(Math.abs(dx) * 0.25), 0] as [number, number] }
      return pickedShots(showNext, jolt, jolt)
    }
    case 'shake': {
      const i = frameIndex(tr, p)
      const amp = SHAKE_KICK * s * bump(e)
      const dx = (i % 2 ? -1 : 1) * amp
      const dy = (hash01(i * 131 + 7) * 2 - 1) * amp * 0.35
      const jolt = { translate: [num(dx), num(dy)] as [number, number], scale: hideEdges(dx, dy) }
      return pickedShots(late, jolt, jolt)
    }
    case 'whip': {
      const d = unit(tr.direction)
      const blur = WHIP_SMEAR * s * bump(e)
      const smear: [number, number] = [num(Math.abs(d[0]) * blur), num(Math.abs(d[1]) * blur)]
      return {
        old: shown({ translate: along(d, e), smear }),
        next: shown({ z: 1, translate: along(d, e - 1), smear: [...smear] }),
      }
    }
  }
  return { old: shown({ opacity: late ? 0 : 1 }), next: shown({ opacity: late ? 1 : 0, z: 1 }) }
}

function oneSide(tr: ResolvedTransition, p: number, canvas: { width: number; height: number }): TransitionState {
  const before = tr.side === 'before'
  const s = Number.isFinite(tr.strength) ? Math.max(0, tr.strength) : 1
  // Strongest at the cut on either side of it.
  const k = (before ? ease(tr.ease, p) : 1 - ease(tr.ease, p)) * s
  const i = frameIndex(tr, p)
  let effect: Partial<LayerState> = {}
  let overlay: TransitionState['overlay']
  switch (tr.kind) {
    case 'blur': {
      const amount = BLUR_PEAK * k
      effect = { blur: num(amount), scale: 1 + amount * 1.5 }
      break
    }
    case 'zoom':
      effect = { scale: 1 + (before ? ZOOM_PUSH * 0.6 : ZOOM_PUSH * 0.3) * k }
      break
    case 'shake': {
      const dx = (i % 2 ? -1 : 1) * SHAKE_KICK * k
      const dy = (hash01(i * 131 + 7) * 2 - 1) * SHAKE_KICK * k * 0.35
      effect = { translate: [num(dx), num(dy)], scale: hideEdges(dx, dy) }
      break
    }
    case 'glitch': {
      const dx = (hash01(i * 7919 + tr.frames * 31 + 1) * 2 - 1) * GLITCH_JITTER * k
      effect = { translate: [num(dx), 0], scale: hideEdges(dx), smear: [num(Math.abs(dx) * 0.25), 0] }
      break
    }
    case 'whip': {
      const d = unit(tr.direction)
      const travel = WHIP_TRAVEL * k
      const blur = WHIP_SMEAR * k
      effect = {
        translate: along(d, before ? travel : -travel),
        smear: [num(Math.abs(d[0]) * blur), num(Math.abs(d[1]) * blur)],
        scale: hideEdges(travel),
      }
      break
    }
    case 'spin': {
      const angle = SPIN_DEGREES * k * (before ? 1 : -1)
      effect = { rotate: num(angle), scale: coverScale(angle, canvas) }
      break
    }
    case 'flash':
      overlay = { color: '#ffffff', opacity: Math.min(1, k) }
      break
    case 'fade':
      overlay = { color: tint(tr.via), opacity: Math.min(1, k) }
      break
  }
  const state = pickedShots(!before, effect, effect)
  return overlay && overlay.opacity > 0 ? { ...state, overlay } : state
}

export function transitionState(tr: ResolvedTransition, p: number, canvas: { width: number; height: number }): TransitionState {
  const progress = clamp01(p)
  return tr.side === 'after' || tr.side === 'before' ? oneSide(tr, progress, canvas) : bothSides(tr, progress, canvas)
}

/** What gets persisted: only the fields that differ from the kind's defaults (frames at 30 fps). */
export function compactTransition(kind: TransitionName, spec: Partial<TransitionSpec>): TransitionSpec {
  const base = TRANSITION_DEFAULTS[kind]
  const out: TransitionSpec = { kind }
  if (spec.frames !== undefined && spec.frames !== base?.frames) out.frames = spec.frames
  if (spec.direction !== undefined && spec.direction !== base?.direction) out.direction = spec.direction
  if (spec.mode !== undefined && spec.mode !== base?.mode) out.mode = spec.mode
  if (spec.via !== undefined && spec.via !== base?.via) out.via = spec.via
  if (spec.ease !== undefined && spec.ease !== base?.ease) out.ease = spec.ease
  if (spec.side !== undefined && spec.side !== 'both') out.side = spec.side
  if (spec.strength !== undefined && spec.strength !== 1) out.strength = spec.strength
  return out
}
