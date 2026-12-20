// Camera moves are JavaScript animations, so the CSS reduce-motion rule cannot stop them.
// Honour both the system preference and the workspace setting (`<html data-reduce-motion>`).
const query = typeof window !== 'undefined' && window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null

export function reducedMotion() {
  return !!query?.matches || (typeof document !== 'undefined' && document.documentElement.hasAttribute('data-reduce-motion'))
}

/** Use zero duration to jump to the target when reduced motion is enabled. */
export function motionMs(ms: number) {
  return reducedMotion() ? 0 : ms
}
