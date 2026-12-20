import type { BoardElement, OpElement } from '@/types/board'
import { boundsOf, opCardMinHeight, type Rect } from './boardLayout'
import { opSpecFor } from './opNodes'
import { visibleNodeRect } from '@/components/studio/canvas/format'
import { effectiveHidden, frameOwnerMap, rotatedRect } from './layers'
import { foldedBranches } from './videoGraph'

type View = { scope?: Set<string>; shared?: Set<string> }
type Placement = { x: number; y: number }
const gap = 56

// Standalone design text has a caption and padding outside its stored rectangle.
function footprint(el: BoardElement) {
  return el.kind === 'text' && el.tone === 'plain' && !el.rotation ? visibleNodeRect(el, []) : rotatedRect(el)
}

/** Detect only collisions a user can resolve in this view. Touching edges are fine. */
export function boardOverlaps(elements: BoardElement[], { scope, shared }: View = {}) {
  const owners = frameOwnerMap(elements)
  const folded = new Set<string>()
  foldedBranches(elements).forEach(ids => ids.forEach(id => folded.add(id)))
  const movable = new Map<string, BoardElement>()
  const boxes = []
  for (const el of elements) {
    if ((scope && !scope.has(el.id)) || folded.has(el.id) || effectiveHidden(el, owners) ||
      owners.has(el.id) || el.kind === 'frame') continue
    if (!el.locked && !shared?.has(el.id) && el.kind !== 'pending' && !(el.kind === 'op' && el.status === 'running')) {
      movable.set(el.id, el)
    }
    boxes.push({ id: el.id, rect: footprint(el) })
  }

  const conflicts = new Set<string>()
  const active = new Map<string, Rect>()
  for (const { id, rect } of boxes.sort((a, b) => a.rect.y - b.rect.y)) {
    for (const [other, box] of active) {
      if (box.y + box.h <= rect.y) { active.delete(other); continue }
      if (box.x >= rect.x + rect.w || box.x + box.w <= rect.x) continue
      if (movable.has(id)) conflicts.add(id)
      if (movable.has(other)) conflicts.add(other)
    }
    active.set(id, rect)
  }
  return { conflicts, movable }
}

// Keep a scene together in script order, regardless of the order in which renders finished.
// A partial scene or one containing protected nodes falls back to individual collision repair.
function sceneRows(elements: BoardElement[], { conflicts, movable }: ReturnType<typeof boardOverlaps>) {
  const used = new Set<string>()
  const scenes = []
  for (const film of elements) {
    if (film.kind !== 'film') continue
    for (const plan of [film.plan, ...(film.chapters ?? [])]) for (const scene of plan.scenes) {
      const ops = scene.nodes.map(id => movable.get(id))
      if (ops.length < 3 || ops.length % 2 !== 1 ||
        !ops.every((op, i): op is OpElement => op?.kind === 'op' &&
          op.tool === (i === ops.length - 1 ? 'concat_video' : i % 2 ? 'generate_video' : 'generate_image'))) continue
      const groups = ops.map(op => [op, ...op.outputIds.map(id => movable.get(id))])
      if (!groups.every((group): group is BoardElement[] =>
        group.every(el => el && !el.rotation && !used.has(el.id)))) continue
      const all = groups.flat()
      if (new Set(all).size !== all.length || !all.some(el => conflicts.has(el.id))) continue
      all.forEach(el => used.add(el.id))
      const end = groups.pop()!
      const rows: BoardElement[][] = []
      for (let i = 0; i < groups.length; i += 2) rows.push([...groups[i], ...groups[i + 1]])
      scenes.push({ film: film.id, rows, end, box: boundsOf(all)! })
    }
  }
  return { used, scenes }
}

// Detached renders can still occupy the same output column as the active takes.
// Keep those columns together beside the scene without guessing which shot a render belongs to.
function detachedVideos(elements: BoardElement[], boxes: Rect[], scan: ReturnType<typeof boardOverlaps>) {
  if (!boxes.length) return []
  const linked = new Set<string>()
  for (const el of elements) if (el.kind === 'op') {
    el.outputIds.forEach(id => linked.add(id))
    el.inputs.forEach(input => linked.add(input.elementId))
  }
  const clips = elements.filter(el => el.kind === 'video' && el.meta?.op === 'video' &&
    !linked.has(el.id) && !el.rotation && scan.movable.has(el.id) &&
    boxes.some(b => el.x >= b.x && el.x < b.x + b.w && el.y >= b.y && el.y < b.y + b.h))
  const columns = new Set(clips.filter(el => scan.conflicts.has(el.id)).map(el => el.x))
  return clips.filter(el => columns.has(el.x)).sort((a, b) => a.y - b.y || a.x - b.x)
}

/** Explicit action only. Never reconstruct nodes, edges, picks or episode data. */
export function repairBoardOverlaps(elements: BoardElement[], view?: View) {
  const scan = boardOverlaps(elements, view)
  if (!scan.conflicts.size) return { patches: {}, focus: [] }
  const { used, scenes } = sceneRows(elements, scan)
  const detached = detachedVideos(elements, scenes.map(s => s.box), scan)
  detached.forEach(el => used.add(el.id))
  const loose = elements.filter(el => scan.conflicts.has(el.id) && !used.has(el.id)).sort((a, b) => a.y - b.y)
  const obstacles = elements.filter(el => !used.has(el.id) && !scan.conflicts.has(el.id)).map(footprint)
  const patches: Record<string, Placement> = {}
  const focus: string[] = []
  function move(el: BoardElement, x: number, y: number) {
    if (x !== el.x || y !== el.y) patches[el.id] = { x, y }
  }
  // Search down the same column. Each obstacle can only advance the cursor once.
  function reserve(area: Rect) {
    let y = area.y
    for (const box of obstacles) {
      if (box.x >= area.x + area.w || box.x + box.w <= area.x || box.y + box.h <= y) continue
      if (box.y >= y + area.h) break
      y = box.y + box.h + gap
    }
    const at = obstacles.findIndex(box => box.y > y)
    obstacles.splice(at < 0 ? obstacles.length : at, 0, { ...area, y })
    return y
  }
  obstacles.sort((a, b) => a.y - b.y)
  // Unmounted recipe cards still carry a 330px placeholder. Align their live ports with
  // the previews, while reserving enough room for both stored and measured bounds.
  const centerOffset = (el: BoardElement) => el.kind === 'op' && el.h === 330
    ? opCardMinHeight(opSpecFor(el)?.inputs.length ?? 0) / 2 : el.h / 2
  const above = (row: BoardElement[]) => Math.max(...row.map(centerOffset))
  const below = (row: BoardElement[]) => Math.max(...row.map(el => el.h - centerOffset(el)))
  const height = (row: BoardElement[]) => above(row) + below(row)
  const width = (row: BoardElement[]) => row.reduce((w, el) => w + el.w + gap, -gap)
  function place(row: BoardElement[], x: number, center: number) {
    for (const el of row) {
      move(el, x, center - centerOffset(el))
      x += el.w + gap
    }
  }
  const nextTop = new Map<string, number>()
  let right = -Infinity
  for (const { film, rows, end, box } of scenes) {
    const span = Math.max(...rows.map(width))
    const h = Math.max(2 * above(end), 2 * below(end), rows.reduce((total, row) => total + height(row) + gap, -gap))
    const w = span + gap * 2 + width(end)
    const top = reserve({ x: box.x, y: Math.max(box.y, nextTop.get(film) ?? box.y), w, h })
    nextTop.set(film, top + h + gap * 2)
    right = Math.max(right, box.x + w + gap * 3)
    let y = top
    for (const row of rows) {
      place(row, box.x, y + above(row))
      y += height(row) + gap
    }
    place(end, box.x + span + gap * 2, top + h / 2)
    if (!focus.length) focus.push(...rows.flat().map(el => el.id), end[0].id, ...detached.slice(0, rows.length).map(el => el.id))
  }
  if (detached.length) {
    let y = scenes[0].box.y
    for (const el of detached) {
      y = reserve({ x: right, y, w: el.w, h: el.h })
      move(el, right, y)
      y += el.h + gap
    }
  }
  for (const el of loose) {
    const rect = footprint(el)
    const y = reserve(rect)
    if (y !== rect.y) move(el, el.x, el.y + (y - rect.y))
  }
  return { patches, focus: focus.length ? focus : Object.keys(patches).slice(0, 1) }
}
