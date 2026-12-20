import type { BoardDoc, BoardElement, OpElement, OpInput, PersistedElement } from '@/types/board'
import { isEpisode } from './episode'
import { storyWiring } from './storyFrames'

export class CanvasFormatError extends Error {
  constructor(readonly raw: unknown, readonly ownerCanvasId?: string) {
    super('无法识别画布格式，已停止自动保存以保护原内容')
  }
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

const id = (value: unknown) => typeof value === 'string' && value.trim().length > 0

// Only infer a missing header from native nodes. In particular, never convert an
// unrelated drawing format or silently filter unknown nodes out of a document.
function nativeElement(el: unknown): el is PersistedElement {
  if (!record(el) || !id(el.id) || ![el.x, el.y, el.w, el.h].every(Number.isFinite) ||
    Number(el.w) <= 0 || Number(el.h) <= 0) return false
  switch (el.kind) {
    case 'image':
    case 'video':
      return id(el.url)
    case 'text':
      return typeof el.text === 'string'
    case 'frame':
      return el.memberIds === undefined || (Array.isArray(el.memberIds) && el.memberIds.every(id))
    case 'op':
      return id(el.tool) && record(el.args) && Array.isArray(el.inputs) &&
        el.inputs.every(i => record(i) && id(i.port) && typeof i.elementId === 'string' &&
          (i.fromOp === undefined || id(i.fromOp))) &&
        Array.isArray(el.outputIds) && el.outputIds.every(id)
    case 'film':
      return true // Episode validation below is shared with versioned boards.
    default:
      return false
  }
}

/** Reading or previewing a version never changes its revision or writes to the server. */
export function readBoardDocument(raw: unknown): BoardDoc | null {
  if (!record(raw) || !Array.isArray(raw.elements)) return null
  const { schema, version, elements } = raw
  if ((schema !== undefined && schema !== 'creator.board') || (version !== undefined && version !== 1)) return null
  const missingHeader = schema === undefined || version === undefined
  if (missingHeader) {
    if (Object.keys(raw).some(k => !['schema', 'version', 'elements'].includes(k)) ||
      !elements.length || !elements.every(nativeElement) || new Set(elements.map(el => el.id)).size !== elements.length) return null
  }
  if (elements.some(el => !record(el) || (el.kind === 'film' && (!isEpisode(el.plan) ||
    (el.chapters !== undefined && (!Array.isArray(el.chapters) || !el.chapters.every(isEpisode)))))) ||
    (raw.episode != null && !isEpisode(raw.episode))) return null
  return missingHeader
    ? { schema: 'creator.board', version: 1, elements, updatedAt: Date.now() }
    : raw as unknown as BoardDoc
}

export function isEmptyBoard(raw: unknown) {
  return raw == null || (record(raw) && !Object.keys(raw).length)
}

/**
 * Only reference existing canvas elements. IDs are unique and fromOp must remain acyclic. Migrations,
 * restores and external writes can leave stale references because the backend treats the canvas as
 * opaque. Remove broken references without deleting elements. Return the original array when unchanged.
 */
export function repairBoardGraph<T extends BoardElement>(elements: T[]): T[] {
  let changed = false
  const seen = new Set<string>()
  const unique = elements.filter((el) => {
    if (seen.has(el.id)) return !(changed = true)
    seen.add(el.id)
    return true
  })
  const byId = new Map<string, BoardElement>(unique.map((el) => [el.id, el]))
  const exists = (id: string | undefined) => !!id && byId.has(id)

  // An input whose upstream chain leads back to its own node can never run.
  const closing = new Set<OpInput>()
  const state = new Map<string, 'open' | 'done'>()
  const visit = (op: OpElement) => {
    state.set(op.id, 'open')
    for (const input of op.inputs) {
      const up = input.fromOp ? byId.get(input.fromOp) : undefined
      if (up?.kind !== 'op') continue
      if (state.get(up.id) === 'open') closing.add(input)
      else if (!state.has(up.id)) visit(up)
    }
    state.set(op.id, 'done')
  }
  for (const el of unique) if (el.kind === 'op' && !state.has(el.id)) visit(el)

  const repaired = unique.map((el): T => {
    if (el.kind === 'frame' && el.memberIds) {
      const memberIds = el.memberIds.filter((id) => id !== el.id && exists(id))
      if (memberIds.length === el.memberIds.length) return el
      changed = true
      return { ...el, memberIds }
    }
    if (el.kind !== 'op') return el
    let rewired = false
    let edited = false
    const inputs = el.inputs.flatMap((input) => {
      if (closing.has(input) || !exists(input.fromOp ?? input.elementId)) return (rewired = true, [])
      // A followed upstream keeps the link even when its last resolved output is gone.
      if (input.fromOp && input.elementId && !exists(input.elementId)) return (rewired = true, [{ ...input, elementId: '' }])
      return [input]
    })
    const outputIds = el.outputIds.filter(exists)
    const lastRun = el.lastRun?.filter(exists)
    const pick = el.pick && exists(el.pick) ? el.pick : undefined
    const needs = el.needs?.map((need) => {
      const internal = need.internal.filter(exists)
      return internal.length === need.internal.length ? need : (edited = true, { ...need, internal })
    })
    if (!rewired && !edited && outputIds.length === el.outputIds.length && lastRun?.length === el.lastRun?.length && pick === el.pick) return el
    changed = true
    return { ...el, inputs, args: rewired ? storyWiring(el, inputs) : el.args, outputIds, lastRun, pick, needs: edited ? needs : el.needs }
  })
  return changed ? repaired : elements
}
