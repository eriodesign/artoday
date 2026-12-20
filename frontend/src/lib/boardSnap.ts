import type { Rect } from './boardLayout'

export interface Guide {
  vertical: boolean
  at: number
  start: number
  end: number
  gap: number
  middle: number
}

interface Match {
  delta: number
  target: Rect
  distance: number
  at: number
}

// Match edges to edges and centers to centers. Break equal-offset ties in favor of the closest object.
function closest(box: Rect, targets: Rect[], vertical: boolean, tolerance: number) {
  const pos = vertical ? 'x' : 'y'
  const size = vertical ? 'w' : 'h'
  const cross = vertical ? 'y' : 'x'
  const length = vertical ? 'h' : 'w'
  let best: Match | undefined
  for (const target of targets) {
    const distance = Math.max(0, target[cross] - box[cross] - box[length], box[cross] - target[cross] - target[length])
    for (const [from, to] of pairs) {
      const at = target[pos] + target[size] * to
      const delta = at - (box[pos] + box[size] * from)
      if (Math.abs(delta) > tolerance) continue
      if (best && (Math.abs(delta) > Math.abs(best.delta) ||
        (Math.abs(delta) === Math.abs(best.delta) && distance >= best.distance))) continue
      best = { delta, at, target, distance }
    }
  }
  return best
}

const pairs = [[0, 0], [1, 1], [0.5, 0.5], [0, 1], [1, 0]] as const

function guide(box: Rect, match: Match, vertical: boolean): Guide {
  const pos = vertical ? 'y' : 'x'
  const size = vertical ? 'h' : 'w'
  const a = box[pos]
  const b = match.target[pos]
  const innerStart = Math.min(a + box[size], b + match.target[size])
  const innerEnd = Math.max(a, b)
  return {
    vertical, at: match.at,
    start: Math.min(a, b),
    end: Math.max(a + box[size], b + match.target[size]),
    gap: Math.max(0, innerEnd - innerStart),
    middle: (innerStart + innerEnd) / 2,
  }
}

export function snapBox(box: Rect, targets: Rect[], zoom: number) {
  const tolerance = 5 / zoom
  const x = closest(box, targets, true, tolerance)
  const y = closest(box, targets, false, tolerance)
  const dx = x?.delta ?? 0
  const dy = y?.delta ?? 0
  const final = { ...box, x: box.x + dx, y: box.y + dy }
  const guides: Guide[] = []
  if (x) guides.push(guide(final, x, true))
  if (y) guides.push(guide(final, y, false))
  return { dx, dy, guides }
}
