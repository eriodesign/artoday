import type { BoardElement, OpElement } from '@/types/board'
import { assistantIdentity } from './brandMarks'
import { isMaskSource, opSpecFor, outputKind } from './opNodes'

export interface ChoreographyAgent {
  id: string
  client: string
  name: string
}

export interface Point {
  x: number
  y: number
}

export interface NodeSnapshot {
  id: string
  kind: BoardElement['kind']
  x: number
  y: number
  w: number
  h: number
  sig: string
}

export interface BoardSnapshot {
  nodes: Map<string, NodeSnapshot>
  edgeIds: Set<string>
}

export interface AddedItem {
  id: string
  kind: BoardElement['kind']
  x: number
  y: number
  w: number
  h: number
}

export interface MovedItem {
  id: string
  fromX: number
  fromY: number
  toX: number
  toY: number
  w: number
  h: number
}

export interface WiredItem {
  edgeId: string
  sourceId: string
  targetId: string
  targetHandle: string
  sourceHandle: string
  wireKind: string
  from: Point
  to: Point
}

export interface TouchedItem {
  id: string
  x: number
  y: number
  w: number
  h: number
  action: 'select' | 'edit' | 'run' | 'reorder'
}

export interface DeletedItem {
  id: string
  x: number
  y: number
  w: number
  h: number
}

export interface ChoreographyBatch {
  added: AddedItem[]
  moved: MovedItem[]
  wires: WiredItem[]
  touched: TouchedItem[]
  deleted: DeletedItem[]
}

export type ChoreographyStep =
  | {
    kind: 'spawn'
    action: string
    items: AddedItem[]
    duration: number
  }
  | {
    kind: 'drag'
    action: string
    item: MovedItem
    duration: number
  }
  | {
    kind: 'arrange'
    action: string
    items: MovedItem[]
    duration: number
  }
  | {
    kind: 'wire'
    action: string
    wire: WiredItem
    duration: number
  }
  | {
    kind: 'touch'
    action: string
    mode: 'select' | 'edit' | 'run' | 'reorder'
    ids: string[]
    target: Point
    bounds: { x: number; y: number; w: number; h: number }
    duration: number
  }
  | {
    kind: 'delete'
    action: string
    target: Point
    bounds: { x: number; y: number; w: number; h: number }
    duration: number
  }

export interface ChoreographyEvent {
  agent: {
    id: string
    client: string
    name: string
    label: string
    mark?: string
    color: string
  }
  command: string
  steps: ChoreographyStep[]
  /** Immediate visual pins applied before the first paint so nodes/edges never jump prematurely. */
  pins: {
    moves: Map<string, { dx: number; dy: number }>
    hideNodes: Set<string>
    hideEdges: Set<string>
  }
  /** Optional bounding box for gentle offscreen camera follow (never overrides active user pan). */
  focusBounds?: { x: number; y: number; w: number; h: number }
}

const BRAND_COLORS: Record<string, string> = {
  antigravity: '#2563eb',
  claudecode: '#c86442',
  claude: '#c86442',
  anthropic: '#c86442',
  codex: '#0f8c6c',
  openai: '#0f8c6c',
  cursor: '#1d4ed8',
  gemini: '#205eb7',
  geminicli: '#205eb7',
  windsurf: '#0891b2',
  vscode: '#007acc',
  githubcopilot: '#0d7490',
  copilot: '#0284c7',
  cline: '#0f766e',
  opencode: '#087961',
  deepseek: '#2563eb',
  qwen: '#1e6091',
  kimi: '#1d4ed8',
  minimax: '#b45309',
}

const FALLBACK_PALETTE = [
  '#087961',
  '#205eb7',
  '#c86442',
  '#0891b2',
  '#b88d12',
  '#0f766e',
  '#2563eb',
  '#a55110',
]

export const WIRE_COLORS: Record<string, string> = {
  image: '#20bb91',
  video: '#408ffc',
  text: '#f28a38',
  mask: '#7d8895',
  score: '#b88d12',
}

function hashString(input: string): number {
  let h = 2166136261
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

export function resolveAgentPresentation(agent?: Partial<ChoreographyAgent>) {
  const id = agent?.id?.trim() || 'mcp-default'
  const client = agent?.client?.trim() || 'mcp'
  const name = agent?.name?.trim() || 'AI 助手'
  const identity = assistantIdentity({ client, name })
  const label = identity.detail ? `${identity.title} · ${identity.detail}` : identity.title || name
  const color = (identity.mark && BRAND_COLORS[identity.mark])
    || FALLBACK_PALETTE[hashString(`${id}:${client}`) % FALLBACK_PALETTE.length]
  return { id, client, name, label, mark: identity.mark, color }
}

function elementSignature(el: BoardElement): string {
  if (el.kind === 'text') return `t:${el.title ?? ''}|${el.text}|${el.name ?? ''}|${el.locked ?? false}|${el.hidden ?? false}`
  if (el.kind === 'frame') return `f:${el.title ?? ''}|${el.name ?? ''}|${el.locked ?? false}|${el.hidden ?? false}`
  if (el.kind === 'op') {
    const inp = el.inputs.map(i => `${i.port}:${i.fromOp || i.elementId}:${i.slot ?? ''}`).join(',')
    return `o:${el.tool}|${el.status}|${inp}|${JSON.stringify(el.args)}|${el.name ?? ''}|${el.locked ?? false}`
  }
  return `${el.kind}:${el.name ?? ''}|${el.w}x${el.h}|${el.locked ?? false}|${el.hidden ?? false}`
}

function collectOpEdges(elements: BoardElement[]): Map<string, { op: OpElement; sourceId: string; port: string; slot?: string }> {
  const byId = new Map(elements.map(e => [e.id, e]))
  const out = new Map<string, { op: OpElement; sourceId: string; port: string; slot?: string }>()
  for (const el of elements) {
    if (el.kind !== 'op') continue
    for (const input of el.inputs) {
      const sourceId = input.fromOp || input.elementId
      if (!sourceId || !byId.has(sourceId)) continue
      const edgeId = `${sourceId}>${el.id}:${input.port}${input.slot ? ':' + input.slot : ''}`
      if (!out.has(edgeId)) out.set(edgeId, { op: el, sourceId, port: input.port, slot: input.slot })
    }
  }
  return out
}

export function snapshotBoard(elements: BoardElement[]): BoardSnapshot {
  const nodes = new Map<string, NodeSnapshot>()
  for (const el of elements) {
    if (el.kind === 'pending') continue
    nodes.set(el.id, {
      id: el.id,
      kind: el.kind,
      x: el.x,
      y: el.y,
      w: el.w,
      h: el.h,
      sig: elementSignature(el),
    })
  }
  const edgeIds = new Set<string>(collectOpEdges(elements).keys())
  return { nodes, edgeIds }
}

/**
 * Computes exact fallback port coordinates matching `initialHandles` in BoardCanvas.tsx.
 * When the real handle DOM is mounted, AgentChoreographyLayer refines this to sub-pixel DOM center.
 */
export function portPointForElement(el: BoardElement, handleId: string): Point {
  if (handleId === 'out') return { x: el.x + el.w, y: el.y + el.h / 2 }
  if (el.kind === 'op' && handleId.startsWith('in-')) {
    const portKey = handleId.slice(3)
    const spec = opSpecFor(el)
    const idx = spec.inputs.findIndex(p => p.key === portKey)
    const count = Math.max(1, spec.inputs.length)
    const i = idx >= 0 ? idx : 0
    return { x: el.x, y: el.y + el.h * (i + 0.5) / count }
  }
  if (el.kind === 'film') {
    const idx = handleId === 'reels' ? 1 : 0
    return { x: el.x, y: el.y + el.h * (idx + 0.5) / 2 }
  }
  return { x: el.x, y: el.y + el.h / 2 }
}

export function diffBoardMutation(
  before: BoardSnapshot,
  afterElements: BoardElement[],
  command: string,
  args: Record<string, unknown>,
): ChoreographyBatch {
  const afterById = new Map<string, BoardElement>()
  const added: AddedItem[] = []
  const moved: MovedItem[] = []
  const touched: TouchedItem[] = []
  const deleted: DeletedItem[] = []

  for (const el of afterElements) {
    if (el.kind === 'pending') continue
    afterById.set(el.id, el)
    const prev = before.nodes.get(el.id)
    if (!prev) {
      added.push({ id: el.id, kind: el.kind, x: el.x, y: el.y, w: el.w, h: el.h })
      continue
    }
    const dist = Math.hypot(el.x - prev.x, el.y - prev.y)
    if (dist > 1.5) {
      moved.push({
        id: el.id,
        fromX: prev.x,
        fromY: prev.y,
        toX: el.x,
        toY: el.y,
        w: el.w,
        h: el.h,
      })
    } else if (prev.sig !== elementSignature(el)) {
      const isRunStart = command === 'canvas_run' || (command === 'canvas_fulfill' && args.action === 'start')
      const action = isRunStart && el.kind === 'op' ? 'run' : 'edit'
      touched.push({ id: el.id, x: el.x, y: el.y, w: el.w, h: el.h, action })
    }
  }

  for (const [id, prev] of before.nodes) {
    if (!afterById.has(id)) {
      deleted.push({ id, x: prev.x, y: prev.y, w: prev.w, h: prev.h })
    }
  }

  const afterEdges = collectOpEdges(afterElements)
  const wires: WiredItem[] = []
  for (const [edgeId, info] of afterEdges) {
    if (before.edgeIds.has(edgeId)) continue
    const source = afterById.get(info.sourceId)
    if (!source) continue
    const targetHandle = `in-${info.port}`
    const wireKind = isMaskSource(source) ? 'mask' : (outputKind(source) || 'image')
    wires.push({
      edgeId,
      sourceId: info.sourceId,
      targetId: info.op.id,
      sourceHandle: 'out',
      targetHandle,
      wireKind,
      from: portPointForElement(source, 'out'),
      to: portPointForElement(info.op, targetHandle),
    })
  }

  // Handle commands that don't mutate element geometry/signature directly (select, run, reorder).
  if (!added.length && !moved.length && !wires.length && !deleted.length) {
    if ((command === 'canvas_run' || (command === 'canvas_fulfill' && args.action === 'start')) && typeof args.id === 'string') {
      const target = afterById.get(args.id)
      if (target && !touched.some(t => t.id === target.id && t.action === 'run')) {
        touched.push({ id: target.id, x: target.x, y: target.y, w: target.w, h: target.h, action: 'run' })
      }
    } else if ((command === 'canvas_select' || command === 'canvas_reorder') && Array.isArray(args.ids)) {
      for (const rawId of args.ids) {
        const target = afterById.get(String(rawId))
        if (target) {
          touched.push({
            id: target.id,
            x: target.x,
            y: target.y,
            w: target.w,
            h: target.h,
            action: command === 'canvas_reorder' ? 'reorder' : 'select',
          })
        }
      }
    }
  }

  // Remove duplicate in-place "edit" touch when the same node already has explicit new wires.
  if (wires.length && touched.length) {
    const wiredTargets = new Set(wires.map(w => w.targetId))
    for (let i = touched.length - 1; i >= 0; i--) {
      if (touched[i].action === 'edit' && wiredTargets.has(touched[i].id)) touched.splice(i, 1)
    }
  }

  return { added, moved, wires, touched, deleted }
}

function mergeBounds(boxes: Array<{ x: number; y: number; w: number; h: number }>) {
  if (!boxes.length) return undefined
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const b of boxes) {
    minX = Math.min(minX, b.x)
    minY = Math.min(minY, b.y)
    maxX = Math.max(maxX, b.x + b.w)
    maxY = Math.max(maxY, b.y + b.h)
  }
  return { x: minX, y: minY, w: Math.max(1, maxX - minX), h: Math.max(1, maxY - minY) }
}

export function planChoreographySteps(batch: ChoreographyBatch, command: string): ChoreographyStep[] {
  const steps: ChoreographyStep[] = []
  const wiresByTarget = new Map<string, WiredItem[]>()
  for (const w of batch.wires) {
    const list = wiresByTarget.get(w.targetId) ?? []
    list.push(w)
    wiresByTarget.set(w.targetId, list)
  }
  const emittedWires = new Set<string>()

  // 1. Added nodes: interleave each newly added node with its incoming wires for silky workflow assembly.
  if (batch.added.length > 0 && batch.added.length <= 4) {
    const sorted = [...batch.added].sort((a, b) => a.x - b.x || a.y - b.y)
    for (const item of sorted) {
      steps.push({ kind: 'spawn', action: '添加', items: [item], duration: 420 })
      const incoming = wiresByTarget.get(item.id) ?? []
      for (const wire of incoming) {
        steps.push({ kind: 'wire', action: '连线', wire, duration: 520 })
        emittedWires.add(wire.edgeId)
      }
    }
  } else if (batch.added.length > 4) {
    const sorted = [...batch.added].sort((a, b) => a.y - b.y || a.x - b.x)
    steps.push({
      kind: 'spawn',
      action: '添加',
      items: sorted,
      duration: Math.min(760, 420 + sorted.length * 28),
    })
  }

  // 2. Moved nodes: 1–2 single updates are dragged one by one; canvas_arrange (2+) or 3+ moves glide in a staggered wave.
  if (batch.moved.length > 0 && (batch.moved.length === 1 || (batch.moved.length === 2 && command !== 'canvas_arrange'))) {
    for (const item of batch.moved) {
      const dist = Math.hypot(item.toX - item.fromX, item.toY - item.fromY)
      const duration = Math.round(Math.max(640, Math.min(1080, 520 + dist * 0.45)))
      steps.push({ kind: 'drag', action: '移动', item, duration })
    }
  } else if (batch.moved.length >= 2) {
    steps.push({
      kind: 'arrange',
      action: command === 'canvas_arrange' ? '排版' : '移动',
      items: batch.moved,
      duration: Math.min(1100, 660 + batch.moved.length * 36),
    })
  }

  // 3. Remaining new wires (e.g., wiring existing nodes via canvas_update).
  for (const wire of batch.wires) {
    if (emittedWires.has(wire.edgeId)) continue
    steps.push({ kind: 'wire', action: '连线', wire, duration: 520 })
    emittedWires.add(wire.edgeId)
  }

  // 4. In-place edits, selections, runs, reorders.
  if (batch.touched.length > 0) {
    const primary = batch.touched[0]
    const bounds = mergeBounds(batch.touched)!
    const actionLabel = primary.action === 'run' ? '运行'
      : primary.action === 'select' ? '选中'
      : primary.action === 'reorder' ? '排序'
      : '编辑'
    steps.push({
      kind: 'touch',
      action: actionLabel,
      mode: primary.action,
      ids: batch.touched.map(t => t.id),
      target: { x: bounds.x + bounds.w / 2, y: bounds.y + Math.min(28, bounds.h / 2) },
      bounds,
      duration: primary.action === 'run' ? 420 : 340,
    })
  }

  // 5. Deletions.
  if (batch.deleted.length > 0) {
    const bounds = mergeBounds(batch.deleted)!
    steps.push({
      kind: 'delete',
      action: '删除',
      target: { x: bounds.x + bounds.w / 2, y: bounds.y + bounds.h / 2 },
      bounds,
      duration: 360,
    })
  }

  return steps
}

// --- Pure Curve & Easing Math (used by DOM rAF renderer & verified in Node unit tests) ---

export function easeOutCubic(t: number): number {
  const c = Math.max(0, Math.min(1, t))
  return 1 - (1 - c) ** 3
}

export function easeInOutCubic(t: number): number {
  const c = Math.max(0, Math.min(1, t))
  return c < 0.5 ? 4 * c * c * c : 1 - ((-2 * c + 2) ** 3) / 2
}

/**
 * Generates an organic curved trajectory between two board points so the AI cursor
 * moves with human-like sweep rather than a rigid straight line.
 */
export function curvedCursorPoint(from: Point, to: Point, t: number, lift = 1): Point {
  const u = Math.max(0, Math.min(1, t))
  const dx = to.x - from.x
  const dy = to.y - from.y
  const dist = Math.hypot(dx, dy)
  if (dist < 1) return { x: to.x, y: to.y }
  const arc = Math.min(72, Math.max(12, dist * 0.16)) * lift
  // Curve gently upward/perpendicular to travel direction.
  const nx = -dy / dist
  const ny = dx / dist
  const upBias = ny > 0 ? -1 : 1
  const cx = (from.x + to.x) / 2 + nx * arc * 0.45 * upBias
  const cy = (from.y + to.y) / 2 + ny * arc * 0.45 * upBias - arc * 0.35
  const inv = 1 - u
  return {
    x: inv * inv * from.x + 2 * inv * u * cx + u * u * to.x,
    y: inv * inv * from.y + 2 * inv * u * cy + u * u * to.y,
  }
}

/** Smooth horizontal-tangent cubic Bezier SVG path matching node-graph connection aesthetics. */
export function smoothWirePath(from: Point, to: Point): string {
  const dx = to.x - from.x
  const bend = Math.max(44, Math.min(220, Math.abs(dx) * 0.45 + (dx < 0 ? 70 : 28)))
  const c1x = from.x + bend
  const c1y = from.y
  const c2x = to.x - bend
  const c2y = to.y
  return `M ${from.x.toFixed(1)} ${from.y.toFixed(1)} C ${c1x.toFixed(1)} ${c1y.toFixed(1)}, ${c2x.toFixed(1)} ${c2y.toFixed(1)}, ${to.x.toFixed(1)} ${to.y.toFixed(1)}`
}

/** Adaptive speed multiplier when multiple MCP mutations arrive in rapid bursts. */
export function burstSpeedMultiplier(queuedSteps: number): number {
  if (queuedSteps <= 4) return 1
  if (queuedSteps <= 8) return 1.2
  if (queuedSteps <= 12) return 1.65
  return 2.2
}

// --- Zero-React Pub/Sub Event Bus ---

type Listener = (event: ChoreographyEvent) => void
type CancelListener = (nodeIds?: string[]) => void

const listeners = new Set<Listener>()
const cancelListeners = new Set<CancelListener>()

export function subscribeChoreography(fn: Listener) {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}

export function subscribeChoreographyCancel(fn: CancelListener) {
  cancelListeners.add(fn)
  return () => { cancelListeners.delete(fn) }
}

/** Immediately releases any animated transform/mask on specific nodes (e.g. when user drags them). */
export function cancelChoreographyNodes(nodeIds?: string[]) {
  for (const fn of cancelListeners) fn(nodeIds)
}

export function emitBoardChoreography(
  before: BoardSnapshot,
  afterElements: BoardElement[],
  command: string,
  args: Record<string, unknown>,
  agent?: Partial<ChoreographyAgent>,
): ChoreographyEvent | null {
  if (!listeners.size) return null
  const batch = diffBoardMutation(before, afterElements, command, args)
  const steps = planChoreographySteps(batch, command)
  if (!steps.length) return null

  const moves = new Map<string, { dx: number; dy: number }>()
  for (const m of batch.moved) {
    moves.set(m.id, { dx: m.fromX - m.toX, dy: m.fromY - m.toY })
  }
  const hideNodes = new Set<string>(batch.added.map(a => a.id))
  const hideEdges = new Set<string>(batch.wires.map(w => w.edgeId))

  const focusBoxes: Array<{ x: number; y: number; w: number; h: number }> = [
    ...batch.added,
    ...batch.moved.map(m => ({ x: m.toX, y: m.toY, w: m.w, h: m.h })),
    ...batch.touched,
  ]
  const event: ChoreographyEvent = {
    agent: resolveAgentPresentation(agent),
    command,
    steps,
    pins: { moves, hideNodes, hideEdges },
    focusBounds: mergeBounds(focusBoxes),
  }
  for (const fn of listeners) fn(event)
  return event
}
