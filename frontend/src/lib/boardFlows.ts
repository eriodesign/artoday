import type { BoardElement, OpElement } from '@/types/board'
import { effectiveHidden, frameOwnerMap } from './layers'
import { buildFlowIndex } from './flowIndex'
import { needsRun, opTitle, pickedOutput } from './opNodes'

export const flowStatus = { idle: '待运行', running: '运行中', awaiting: '待确认', error: '失败', success: '已完成' }
export type FlowState = keyof typeof flowStatus
export type BoardFlow = {
  id: string
  title: string
  search: string
  ops: OpElement[]
  ids: Set<string>
  shared: Set<string>
  source?: BoardElement
  result?: BoardElement
  status: FlowState
  completed: number
}

const referencePort = /^(refs?|reference(s|_images?)?|model|talent|style|prompt|mask|text)$/
const media = (el?: BoardElement) => el?.kind === 'image' || el?.kind === 'video'

/**
 * Build components of operations, not components of images. A model photo
 * connected to 100 different products must not turn them into one big flow.
 * Both pinned results and live links count as upstream operations.
 */
export function boardFlows(elements: BoardElement[]): BoardFlow[] {
  const frameOwners = frameOwnerMap(elements)
  const byId = new Map(elements.map(el => [el.id, el]))
  const lookup = (id: string) => byId.get(id)
  const { producer, intermediate } = buildFlowIndex(elements)
  const ops = elements.filter((el): el is OpElement => el.kind === 'op')
  const links = new Map(ops.map(op => [op.id, new Set<string>()]))
  const pending = new Map<string, string[]>()
  const consumers = new Map<string, Set<string>>()
  const upstream = (i: OpElement['inputs'][number]) => i.fromOp || producer.get(i.elementId)?.id
  for (const el of elements) {
    if (el.kind === 'pending' && el.opId) {
      if (!pending.has(el.opId)) pending.set(el.opId, [])
      pending.get(el.opId)!.push(el.id)
    }
  }
  for (const op of ops) for (const input of op.inputs) {
    const key = upstream(input) || input.elementId
    if (!consumers.has(key)) consumers.set(key, new Set())
    consumers.get(key)!.add(op.id)
  }
  for (const op of ops) for (const input of op.inputs) {
    const parent = upstream(input)
    if (!parent || !links.has(parent)) continue
    // A generated reference reused across products is its own editable source.
    if (referencePort.test(input.port) && consumers.get(parent)!.size > 1) continue
    links.get(parent)!.add(op.id)
    links.get(op.id)!.add(parent)
  }
  const seen = new Set<string>()
  const flows: BoardFlow[] = []
  const owners = new Map<string, BoardFlow>()
  const titles = new Map<string, number>()
  for (const first of ops) {
    if (seen.has(first.id)) continue
    const members = new Set([first.id])
    // Set iteration visits newly added entries; no recursion on long chains.
    for (const id of members) {
      seen.add(id)
      for (const next of links.get(id)!) members.add(next)
    }
    const steps = [...members].map(id => lookup(id) as OpElement)
    const ids = new Set(members)
    let source: BoardElement | undefined
    let sourceScore = -1
    let result: BoardElement | undefined
    let resultScore = -1
    for (const op of steps) {
      for (const input of op.inputs) {
        const parent = upstream(input)
        const up = parent ? lookup(parent) : undefined
        const id = input.fromOp && up?.kind === 'op' ? pickedOutput(up, lookup) || input.elementId : input.elementId
        const el = lookup(id)
        if (!el) continue
        ids.add(id)
        if ((parent && members.has(parent)) || effectiveHidden(el, frameOwners)) continue
        const score = Number(media(el)) + (referencePort.test(input.port) ? 0 : 4) +
          ((consumers.get(parent || id)?.size ?? 0) > 1 ? 0 : 2)
        if (score > sourceScore) { sourceScore = score; source = el }
      }
      for (const id of op.outputIds) if (byId.has(id)) ids.add(id)
      for (const id of pending.get(op.id) ?? []) ids.add(id)
      const picked = pickedOutput(op, lookup)
      const out = picked ? lookup(picked) : undefined
      if (!out || effectiveHidden(out, frameOwners)) continue
      const score = Number(media(out)) + (intermediate.has(out.id) ? 0 : 2)
      if (score > resultScore || (score === resultScore && out.createdAt > (result?.createdAt ?? 0))) {
        resultScore = score
        result = out
      }
    }
    // Only include a group when it is wholly inside this flow.
    const groups = new Set([...ids].map(id => frameOwners.get(id)))
    for (const frame of groups) {
      if (frame?.memberIds?.every(key => ids.has(key))) ids.add(frame.id)
    }
    const completed = steps.filter(op => !op.awaiting && !needsRun(op, lookup)).length
    const status = steps.some(op => op.status === 'running') ? 'running'
      : steps.some(op => op.status === 'error') ? 'error'
      : steps.some(op => op.awaiting) ? 'awaiting'
      : completed === steps.length ? 'success' : 'idle'
    const base = source?.name?.trim() || first.name?.trim() || source?.label || opTitle(first)
    const count = (titles.get(base) ?? 0) + 1
    titles.set(base, count)
    const title = count === 1 ? base : base + ' (' + count + ')'
    const search = [title, ...steps.map(opTitle), ...[...ids].flatMap(id => [lookup(id)?.name, lookup(id)?.label])].join(' ').toLowerCase()
    const flow: BoardFlow = { id: first.id, title, search, ids, ops: steps, source, result, completed, status, shared: new Set() }
    for (const id of ids) {
      const owner = owners.get(id)
      if (owner) {
        flow.shared.add(id)
        owner.shared.add(id)
      } else owners.set(id, flow)
    }
    flows.push(flow)
  }
  return flows
}

/** Explicit arrange command. No changes to graph membership or shared references. */
export function flowRowLayout(elements: BoardElement[], flows: BoardFlow[]) {
  const owners = frameOwnerMap(elements)
  const { producer } = buildFlowIndex(elements)
  const lookup = new Map(elements.map(el => [el.id, el]))
  const widths = new Map<number, number>()
  const movable = new Set<string>()
  const rows: Map<number, BoardElement[]>[] = []
  let left = Infinity
  let top = Infinity
  for (const flow of flows) {
    const local = [...flow.ids].filter(id => !flow.shared.has(id)).map(id => lookup.get(id)!)
    if (flow.status === 'running' || local.some(el => !el || el.hidden || el.locked || el.kind === 'frame' ||
      el.kind === 'pending' || owners.has(el.id))) continue
    const depths = new Map<string, number>()
    const parents = new Map<string, Set<string>>()
    const children = new Map<string, string[]>()
    for (const op of flow.ops) {
      const incoming = new Set<string>()
      for (const input of op.inputs) {
        const id = input.fromOp || producer.get(input.elementId)?.id
        if (id && flow.ids.has(id)) incoming.add(id)
      }
      parents.set(op.id, incoming)
      for (const id of incoming) {
        if (!children.has(id)) children.set(id, [])
        children.get(id)!.push(op.id)
      }
    }
    const ready = flow.ops.map(op => op.id).filter(id => !parents.get(id)!.size)
    for (const id of ready) {
      const level = depths.get(id) ?? 0
      for (const child of children.get(id) ?? []) {
        depths.set(child, Math.max(depths.get(child) ?? 0, level + 1))
        const remaining = parents.get(child)!
        remaining.delete(id)
        if (!remaining.size) ready.push(child)
      }
    }
    if (ready.length !== flow.ops.length) continue
    const cols = new Map<number, BoardElement[]>()
    for (const el of local) {
      const from = producer.get(el.id)
      const col = el.kind === 'op' ? (depths.get(el.id) ?? 0) * 2 + 1
        : from && parents.has(from.id) ? (depths.get(from.id) ?? 0) * 2 + 2 : 0
      if (!cols.has(col)) cols.set(col, [])
      cols.get(col)!.push(el)
      movable.add(el.id)
      widths.set(col, Math.max(widths.get(col) ?? 0, el.w))
      left = Math.min(left, el.x)
      top = Math.min(top, el.y)
    }
    if (cols.size) rows.push(cols)
  }

  let right = left
  const x = new Map<number, number>()
  for (const col of [...widths.keys()].sort((a, b) => a - b)) {
    x.set(col, right)
    right += widths.get(col)! + 96
  }
  const obstacles = elements.filter(el => !movable.has(el.id) && el.x + el.w > left - 32 && el.x < right - 64)
    .sort((a, b) => a.y - b.y)
  let cursor = 0
  const patches: Record<string, { x: number; y: number }> = {}
  const first: string[] = []
  const height = (col: BoardElement[]) => col.reduce((h, el) => h + el.h + 40, -40)
  for (const cols of rows) {
    const h = Math.max(...[...cols.values()].map(height))
    while (cursor < obstacles.length && obstacles[cursor].y < top + h + 40) {
      const obstacle = obstacles[cursor++]
      top = Math.max(top, obstacle.y + obstacle.h + 40)
    }
    for (const [column, layers] of cols) {
      let y = top + (h - height(layers)) / 2
      for (const el of layers) {
        const position = { x: Math.round(x.get(column)!), y: Math.round(y) }
        if (el.x !== position.x || el.y !== position.y) patches[el.id] = position
        if (cols === rows[0]) first.push(el.id)
        y += el.h + 40
      }
    }
    top += h + 112
  }
  return { patches, first, count: rows.length }
}
