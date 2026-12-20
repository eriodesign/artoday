// Repeating motion for a text layer while it holds between entrance and exit.
// The stored `loopAmount` uses the units below, so they are part of the format.

export type LoopPreset = 'pulse' | 'float' | 'sway' | 'blink' | 'spin'

export interface LoopState {
  opacity: number
  scale: number
  /** Fractions of the canvas' smaller side. */
  translate: [number, number]
  /** Degrees, clockwise. */
  rotate: number
}

export const IDENTITY_LOOP: LoopState = Object.freeze({ opacity: 1, scale: 1, translate: Object.freeze([0, 0]) as [number, number], rotate: 0 })

/** pulse: extra scale · float: rise (smaller side) · sway: degrees · blink: opacity dip · spin: turns per period. */
export const LOOP_DEFAULTS: Readonly<Record<LoopPreset, number>> = { pulse: 0.06, float: 0.015, sway: 6, blink: 1, spin: 1 }

/** Negative amounts run the motion the other way. */
export const LOOP_AMOUNT_RANGE: Readonly<Record<LoopPreset, [number, number]>> = {
  pulse: [-0.4, 0.4],
  float: [-0.12, 0.12],
  sway: [-45, 45],
  blink: [0, 1],
  spin: [-6, 6],
}

const TAU = Math.PI * 2

export function loopState(preset: LoopPreset | undefined, amount: number | undefined, period: number, t: number): LoopState {
  const range = preset ? LOOP_AMOUNT_RANGE[preset] : undefined
  const state: LoopState = { opacity: 1, scale: 1, translate: [0, 0], rotate: 0 }
  if (!range || !Object.hasOwn(LOOP_AMOUNT_RANGE, preset!)) return state
  const raw = typeof amount === 'number' && Number.isFinite(amount) ? amount : LOOP_DEFAULTS[preset!]
  const size = Math.min(range[1], Math.max(range[0], raw))
  const cycle = Number.isFinite(period) && period > 0 ? period : 1
  const turns = (Number.isFinite(t) ? t : 0) / cycle
  const wave = Math.sin(TAU * turns)
  switch (preset) {
    case 'pulse':
      state.scale = 1 + size * (1 - Math.cos(TAU * turns)) / 2
      break
    case 'float':
      state.translate = [0, -size * wave + 0]
      break
    case 'sway':
      state.rotate = size * wave + 0
      break
    case 'blink':
      if (turns - Math.floor(turns) >= 0.5) state.opacity = 1 - size
      break
    case 'spin':
      state.rotate = 360 * size * turns + 0
      break
  }
  return state
}
