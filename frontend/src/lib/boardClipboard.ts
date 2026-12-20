import { foldedBranches } from './videoGraph'
import { nanoid } from 'nanoid'
import { useAuthStore } from '@/stores/auth'
import { useBoardStore } from '@/stores/board'
import type { BoardElement, PersistedElement } from '@/types/board'
import { boundsOf, placeRow } from './boardLayout'
import { effectiveLocked, frameOwnerMap } from './layers'
import { isStale, opSignature } from './opNodes'
import { storyWiring } from './storyFrames'
import { toast } from './toast'

type Point = { x: number; y: number }
type Snapshot = {
  elements: PersistedElement[]
  roots: string[]
  stale: Set<string>
  projectId: string | null
}
type Cut = { session: number; neighbors: Map<string, { before: BoardElement; after: BoardElement }> }
const mime = 'application/x-artoday-selection'
let clipboard: { key: string; data: Snapshot; owner: unknown; count: number; cut?: Cut } | undefined

/** Ordinary artboards own layers by position. Explicit groups own only their members. */
export function captureSelection(elements: BoardElement[], ids: string[], cut = false): Snapshot | undefined {
  const selected = new Set(ids)
  const byId = new Map(elements.map(e => [e.id, e]))
  const roots = elements.filter(e => selected.has(e.id) && e.kind !== 'pending')
  const owners = frameOwnerMap(elements)
  for (const [id, children] of foldedBranches(elements)) {
    if (selected.has(id)) children.forEach(key => selected.add(key))
  }
  for (const [id, owner] of owners) if (selected.has(owner.id)) selected.add(id)
  const group = elements.filter(e => selected.has(e.id))
  if (cut && group.some(e => effectiveLocked(e, owners) || e.kind === 'pending' || (e.kind === 'op' && (e.status === 'running' || e.nodeJob)))) {
    toast.message('选区中有锁定或执行中的元素，暂时无法剪切')
    return
  }
  const src = group.filter((e): e is PersistedElement => e.kind !== 'pending')
  if (!src.length) return
  const stale = new Set(src.filter(e => e.kind === 'op' && isStale(e, id => byId.get(id))).map(e => e.id))
  return { elements: structuredClone(src), roots: roots.map(e => e.id), stale, projectId: useBoardStore.getState().projectId }
}

export function cloneSelection(data: Snapshot, delta: Point) {
  const st = useBoardStore.getState()
  const ids = new Map(data.elements.map(e => [e.id, st.newId()]))
  const internal = (list: string[]) => list.flatMap(id => ids.get(id) ?? [])
  const resolve = (id: string) => ids.get(id) ?? (data.projectId === st.projectId && st.get(id) ? id : undefined)
  const copies = structuredClone(data.elements)
  for (const el of copies) {
    const id = el.id
    el.id = ids.get(id)!
    el.x += delta.x
    el.y += delta.y
    el.createdAt = Date.now()
    if (el.kind === 'film') {
      // A copied plan owns its own shoots. Never overwrite the source nodes.
      for (const plan of [el.plan, ...el.chapters ?? []]) {
        delete plan.master
        delete plan.sync
        for (const asset of [...plan.cast, ...plan.sets, ...(plan.props ?? [])]) {
          delete asset.sheetOp
          asset.image = resolve(asset.image) ?? ''
          asset.portrait = resolve(asset.portrait ?? '')
          asset.fullBody = resolve(asset.fullBody ?? '')
        }
        for (const scene of plan.scenes) {
          scene.nodes = []
          scene.approved = []
          delete scene.sources
          delete scene.replacements
        }
      }
    } else if (el.kind === 'frame') {
      if (el.memberIds) el.memberIds = internal(el.memberIds)
      delete el.reviews
      delete el.reviewOrder
    } else if (el.kind === 'op') {
      const retained = el.inputs.filter(i => resolve(i.fromOp || i.elementId))
      el.args = storyWiring(el, retained)
      const intact = retained.length === el.inputs.length
      el.inputs = retained.map(i => ({
        ...i,
        fromOp: i.fromOp ? resolve(i.fromOp) : undefined,
        elementId: i.fromOp && ids.has(i.fromOp) ? ids.get(i.elementId) ?? '' : resolve(i.elementId) ?? '',
      }))
      el.needs?.forEach(n => { n.internal = n.internal.flatMap(i => resolve(i) ?? []) })
      el.outputIds = internal(el.outputIds)
      el.pick = el.pick && ids.get(el.pick)
      el.lastRun = el.lastRun && internal(el.lastRun)
      const keep = intact && !data.stale.has(id) && el.status === 'success' && el.outputIds.length > 0
      el.status = keep ? 'success' : 'idle'
      delete el.reviewedFrameId
      delete el.runSig
      delete el.nodeJob
      delete el.awaiting
      delete el.progress
      delete el.statusText
      delete el.error
      delete el.costUsd
      delete el.summary
      delete el.compare
    } else if (el.meta) {
      delete el.meta.costUsd
      if (el.meta.sourceIds) el.meta.sourceIds = el.meta.sourceIds.flatMap(i => resolve(i) ?? [])
      if (el.meta.shot) {
        const { index, title, motion, duration } = el.meta.shot
        el.meta.shot = { index, title, motion, duration }
      }
    }
  }
  const byId = new Map(copies.map(e => [e.id, e]))
  for (const el of copies) {
    if (el.kind === 'op' && el.status === 'success') el.runSig = opSignature(el, id => byId.get(id) ?? st.get(id))
  }
  st.addElements(copies, { relabel: true })
  const selected = internal(data.roots)
  st.setSelection(selected)
  return selected
}

export function duplicateSelection(ids: string[], delta?: Point) {
  const st = useBoardStore.getState()
  const data = captureSelection(st.elements, ids)
  if (!data) return
  if (!delta) {
    const box = boundsOf(data.elements)!
    const [at] = placeRow(st.elements, [box], { anchor: box })
    delta = { x: at.x - box.x, y: at.y - box.y }
  }
  return cloneSelection(data, delta)
}

// Only a lookup key leaves the tab. Never deserialize arbitrary graph JSON,
// private asset links or executable node arguments from the system clipboard.
export function writeBoardClipboard(transfer: DataTransfer | null, cut: boolean) {
  const st = useBoardStore.getState()
  const data = captureSelection(st.elements, st.selectedIds, cut)
  if (!data) return false
  const key = 'Artoday · ' + data.elements.length + ' 个画布元素 · ' + nanoid()
  transfer?.setData('text/plain', key)
  transfer?.setData(mime, key)
  clipboard = { key, data, owner: useAuthStore.getState().user?.id, count: 0 }
  if (cut) {
    st.removeElements(data.elements.map(e => e.id))
    // Reconnect surviving neighbors on the first move. Never undo edits
    // the user made to those neighbors between cut and paste.
    const neighbors: Cut['neighbors'] = new Map()
    const after = useBoardStore.getState()
    for (const before of st.elements) {
      const next = after.get(before.id)
      if (next && next !== before) neighbors.set(before.id, { before, after: next })
    }
    clipboard.cut = { session: st.session, neighbors }
  }
  return true
}

export function canPasteBoard() {
  return !!clipboard && clipboard.owner === useAuthStore.getState().user?.id
}

export function pasteBoardClipboard(transfer: DataTransfer | null, inPlace: boolean, at?: Point) {
  const clip = clipboard
  if (!clip || clip.owner !== useAuthStore.getState().user?.id ||
    (transfer && (transfer.getData(mime) || transfer.getData('text/plain')) !== clip.key)) return false
  const st = useBoardStore.getState()
  const { data, cut } = clip
  const box = boundsOf(data.elements)!
  const offset = at ? 0 : 32 * ++clip.count
  const center = at ?? st.viewCenter
  const delta = inPlace ? { x: 0, y: 0 } : {
    x: Math.round(center.x - box.w / 2 - box.x) + offset,
    y: Math.round(center.y - box.h / 2 - box.y) + offset,
  }
  if (cut && cut.session === st.session && data.projectId === st.projectId && data.elements.every(e => !st.get(e.id))) {
    const moved = data.elements.map(e => ({ ...e, x: e.x + delta.x, y: e.y + delta.y }))
    st.addElements(moved)
    const patches: Record<string, Partial<BoardElement>> = {}
    for (const [id, pair] of cut.neighbors) if (st.get(id) === pair.after) patches[id] = pair.before
    st.updateMany(patches)
    st.setSelection(data.roots)
  } else {
    cloneSelection(data, delta)
  }
  clip.cut = undefined
  st.focus(useBoardStore.getState().selectedIds, true)
  return true
}
