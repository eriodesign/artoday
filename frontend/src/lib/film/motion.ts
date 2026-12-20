import { clamp01, ease, type Direction, type Ease } from './transitions'

// Entrance and exit presets for timed text layers. A state describes how far
// the layer is from rest; `t = 1` of an entrance and `t = 0` of an exit are rest.

export type MotionName = 'none' | 'fade' | 'pop' | 'scale-in' | 'slide' | 'wipe' | 'type' | 'blur'
/** Stored on `FilmLayer.motion` / `.exit`. `still` and `rise` are older spellings. */
export type FilmMotion = 'still' | 'rise' | MotionName

export interface MotionState {
  opacity: number
  /** Fractions of the canvas' smaller side. */
  translate: [number, number]
  /** About the layer's own centre. */
  scale: number
  /** Gaussian radius as a fraction of the smaller side. */
  blur: number
  /** Hidden fractions of the layer's own box: top, right, bottom, left. */
  clip: [number, number, number, number]
  /** Fraction of characters shown. */
  chars: number
}

export const IDENTITY_MOTION: MotionState = Object.freeze({
  opacity: 1, translate: Object.freeze([0, 0]) as [number, number], scale: 1, blur: 0,
  clip: Object.freeze([0, 0, 0, 0]) as [number, number, number, number], chars: 1,
})

export interface MotionDefault {
  frames: number
  ease: { enter: Ease; exit: Ease }
  overshoot: number
  direction: Direction
  distance: number
}

const motion = (frames: number, enter: Ease, exit: Ease, extra: Partial<MotionDefault> = {}): MotionDefault =>
  ({ frames, ease: { enter, exit }, overshoot: 0, direction: 'up', distance: 0, ...extra })

/** Durations are frames at 30 fps; they are not persisted. */
export const MOTION_DEFAULTS: Readonly<Record<MotionName, MotionDefault>> = {
  none: motion(0, 'linear', 'linear'),
  fade: motion(9, 'out', 'in'),
  pop: motion(13, 'linear', 'linear', { overshoot: 0.14 }),
  'scale-in': motion(11, 'out', 'in'),
  slide: motion(13, 'out', 'in', { distance: 0.07 }),
  wipe: motion(15, 'in-out', 'in-out', { direction: 'right' }),
  type: motion(27, 'linear', 'linear'),
  blur: motion(13, 'out', 'in'),
}

const NAMES = Object.keys(MOTION_DEFAULTS) as MotionName[]
const DIRECTIONS: readonly Direction[] = ['left', 'right', 'up', 'down']
const BLUR_START = 0.035
const POP_FROM = 0.35

export function motionName(value: FilmMotion | undefined): MotionName {
  if (value === 'rise') return 'slide'
  return typeof value === 'string' && (NAMES as string[]).includes(value) ? value as MotionName : 'none'
}

export function motionSeconds(preset: MotionName): number {
  return (MOTION_DEFAULTS[preset]?.frames ?? 0) / 30
}

export interface MotionOptions { direction?: Direction; overshoot?: number; distance?: number }

const rest = (): MotionState => ({ opacity: 1, translate: [0, 0], scale: 1, blur: 0, clip: [0, 0, 0, 0], chars: 1 })
const mirror: Record<Direction, Direction> = { left: 'right', right: 'left', up: 'down', down: 'up' }
const toward: Record<Direction, [number, number]> = { left: [-1, 0], right: [1, 0], up: [0, -1], down: [0, 1] }
const smooth = (x: number) => x * x * (3 - 2 * x)

// Pose of an arriving layer that is `v` of the way to rest (v = 1 is rest).
function arriving(name: MotionName, v: number, direction: Direction, overshoot: number, distance: number): MotionState {
  const state = rest()
  if (v >= 1) return state
  switch (name) {
    case 'fade':
      state.opacity = v
      break
    case 'pop': {
      // Grow past full size during the first part, then settle back.
      const peak = 0.62
      state.scale = v < peak
        ? POP_FROM + (1 + overshoot - POP_FROM) * (1 - (1 - v / peak) ** 2)
        : 1 + overshoot * (1 - smooth((v - peak) / (1 - peak)))
      state.opacity = clamp01(v / 0.3)
      break
    }
    case 'scale-in':
      state.scale = v
      break
    case 'slide': {
      const [x, y] = toward[direction]
      state.translate = [-x * distance * (1 - v) + 0, -y * distance * (1 - v) + 0]
      state.opacity = clamp01(v / 0.55)
      break
    }
    case 'wipe': {
      // Reveal in `direction`: the part still hidden sits ahead of the edge.
      const index = direction === 'up' ? 0 : direction === 'right' ? 1 : direction === 'down' ? 2 : 3
      state.clip[index] = 1 - v
      break
    }
    case 'type':
      state.chars = v
      break
    case 'blur':
      state.blur = BLUR_START * (1 - v)
      state.opacity = v
      break
  }
  return state
}

/**
 * Entrance (`enter`) or exit state at phase progress t ∈ [0, 1]. An exit is the
 * entrance reversed with its direction mirrored, so the layer keeps travelling.
 */
export function filmMotionState(value: FilmMotion | undefined, phase: 'enter' | 'exit', t: number, opts?: MotionOptions): MotionState {
  const name = motionName(value)
  if (name === 'none') return rest()
  const preset = MOTION_DEFAULTS[name]
  const asked = opts?.direction
  const direction = asked && DIRECTIONS.includes(asked) ? asked : value === 'rise' ? 'up' : preset.direction
  const overshoot = Number.isFinite(opts?.overshoot) ? opts!.overshoot! : preset.overshoot
  const distance = Number.isFinite(opts?.distance) ? opts!.distance! : preset.distance
  const x = clamp01(t)
  if (phase === 'exit') return arriving(name, 1 - ease(preset.ease.exit, x), mirror[direction], overshoot, distance)
  return arriving(name, ease(preset.ease.enter, x), direction, overshoot, distance)
}
