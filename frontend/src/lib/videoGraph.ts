import { splitLayers } from './film/layers'
import { splitCamera } from './film/camera'
import { spokenText } from './spokenCaptions'
import type { BoardElement, OpElement, OpInput } from '@/types/board'
import { needsRun, opSpecFor, pickedOutput, resolveInput, unmetNeeds } from './opNodes'
import { arrangeTimeline, freeInsertAt, segmentRange, type ClipEdit, type Range } from './timeline'

type Lookup = (id: string) => BoardElement | undefined

export function upstreamGraph(root: OpElement, get: Lookup) {
  const ops = new Map([[root.id, root]])
  for (const op of ops.values()) for (const l of op.inputs) {
    const up = l.fromOp && get(l.fromOp)
    if (up && up.kind === 'op' && !ops.has(up.id)) ops.set(up.id, up)
  }
  return [...ops.values()]
}

/** A collapse is a projection of the live wires. Never hide an externally used output or its producer. */
export function foldedBranches(elements: BoardElement[]) {
  const result = new Map<string, Set<string>>()
  const roots = elements.filter((e): e is OpElement => e.kind === 'op' && !!e.collapsed && !e.hidden)
  if (!roots.length) return result
  const byId = new Map(elements.map(e => [e.id, e]))
  const users = new Map<string, Set<string>>()
  const pending = new Map<string, string[]>()
  for (const e of elements) {
    if (e.kind === 'pending' && e.opId) {
      const list = pending.get(e.opId) ?? []
      list.push(e.id)
      pending.set(e.opId, list)
    }
    if (e.kind !== 'op') continue
    for (const input of e.inputs) {
      const key = input.fromOp || input.elementId
      if (!users.has(key)) users.set(key, new Set())
      users.get(key)!.add(e.id)
    }
  }
  for (const root of roots) {
    const inside = new Set([root.id])
    const hidden = new Set<string>()
    const queue = [root]
    for (const op of queue) for (const link of op.inputs) {
      if (!link.fromOp || inside.has(link.fromOp)) continue
      const up = byId.get(link.fromOp)
      if (up?.kind !== 'op' || up.locked || up.hidden) continue
      const keys = [up.id, ...up.outputIds]
      if (keys.some(k => byId.get(k)?.locked || [...(users.get(k) ?? [])].some(id => !inside.has(id)))) continue
      inside.add(up.id)
      queue.push(up)
      for (const k of [...keys, ...(pending.get(up.id) ?? [])]) hidden.add(k)
    }
    result.set(root.id, hidden)
  }
  return result
}

function opAt(id: string | undefined, get: Lookup) {
  const e = id && get(id)
  return e && e.kind === 'op' ? e : undefined
}

export function shotSource(link: OpInput, get: Lookup, output?: string, check = needsRun) {
  const clip = opAt(link.fromOp, get)
  const first = clip?.inputs.find(i => i.port === 'first')
  const frame = opAt(first?.fromOp, get)
  const picture = first && get(frame ? pickedOutput(frame, get) ?? '' : first.elementId)
  const ref = frame?.inputs.find(i => i.port === 'refs')
  const refOp = opAt(ref?.fromOp, get)
  const assetRef = ref && get(refOp ? pickedOutput(refOp, get) ?? '' : ref.elementId)
  const reference = assetRef?.kind === 'image' ? assetRef : undefined
  const asset = get(output ?? (clip ? pickedOutput(clip, get) ?? '' : link.elementId))
  const image = picture?.kind === 'image' ? picture : undefined
  const video = asset?.kind === 'video' ? asset : undefined
  const ready = (!frame || !check(frame, get)) && (!first || !!image)
  const done = ready && !!video && (!clip || !check(clip, get))
  return { clip, frame, first, image, reference, video, ready, done }
}

function sourceDuration(asset: BoardElement | undefined, clip?: OpElement) {
  if (asset?.kind === 'video') {
    for (const value of [asset.duration, asset.meta?.duration]) {
      if (Number.isFinite(Number(value)) && Number(value) > 0) return Number(value)
    }
  }
  const seconds = Number(clip?.args.duration)
  return Number.isFinite(seconds) && seconds > 0 ? seconds : 5
}

/** Snapshot of the *current* graph. Script metadata is only a seed for a new version. */
export function readTimeline(final: OpElement, get: Lookup) {
  const spec = opSpecFor(final)
  const ops = upstreamGraph(final, get)
  const dirty = new Set(ops.filter(o => needsRun(o, get)).map(o => o.id))
  const check = (op: OpElement) => dirty.has(op.id)
  const rows = final.inputs.map((link, index) => {
    const ids = resolveInput(link, spec.inputs.find(p => p.key === link.port), get)
    const source = shotSource(link, get, ids[0], check)
    const series = source.frame?.tool === 'storyboard' && link.subtitle === undefined
    const batch = ids.length > 1 || (series && !source.done)
    const pending = series && !source.done
    const count = pending ? Math.max(1, Number(source.frame?.args.shots) || 1) : Math.max(1, ids.length)
    const memberDurations = ids.length > 1 && !pending ? ids.map(id => sourceDuration(get(id), source.clip)) : undefined
    const duration = memberDurations?.reduce((n, seconds) => n + seconds, 0)
      ?? sourceDuration(pending ? undefined : source.video, source.clip) * count
    return { ...source, index, link, ids, batch, count, duration, memberDurations, edit: link.edit }
  })
  const main = rows.filter(r => r.link.port === 'clips')
  const inserts = rows.filter(r => r.link.port === 'cutaway')
  const sound = rows.find(r => r.link.port === 'soundtrack')
  const byId = new Map(ops.map(o => [o.id, o]))
  const consumers = new Map<string, string[]>()
  let error = ''
  for (const op of ops) {
    if (unmetNeeds(op).length) error = '请补齐节点输入'
    if (op.tool === 'storyboard' && !String(op.args.brief || '').trim() && !op.inputs.some(i => i.port === 'text')) error = '请检查分镜脚本'
    for (const l of op.inputs) {
      if (l.fromOp && byId.has(l.fromOp)) {
        if (!consumers.has(l.fromOp)) consumers.set(l.fromOp, [])
        consumers.get(l.fromOp)!.push(op.id)
      } else if (!get(l.elementId)) error = '请补齐节点输入'
    }
    if (op.tool === 'concat_video' && op.args.ugc_cutaway && !op.inputs.some(l => l.port === 'cutaway')) error = '请连接商品特写'
    if (op.ugcRole && op.tool === 'generate_video' && !op.inputs.some(i => i.port === 'first')) error = '请补齐节点输入'
    if (op.ugcRole && op.tool === 'generate_image') {
      const refs = op.inputs.filter(i => i.port === 'refs')
      const pair = op.ugcRole === 'pair' || op.ugcRole === 'continuity'
      if (refs.length !== (pair ? 2 : 1)) error = '请检查商品和人物参考图的连线'
      if (op.ugcRole === 'continuity') {
        const first = opAt(refs[1]?.fromOp, get)
        const product = first?.inputs.find(l => l.port === 'refs')
        if (!first || !['product', 'pair'].includes(first.ugcRole ?? '') || !product
          || (product.fromOp || product.elementId) !== (refs[0]?.fromOp || refs[0]?.elementId)) error = '请检查商品和人物参考图的连线'
      }
    }
  }
  for (const id of dirty) for (const target of consumers.get(id) ?? []) dirty.add(target)
  const next = ops.filter(o => dirty.has(o.id) && !o.inputs.some(l => l.fromOp && dirty.has(l.fromOp)))
  const frames = next.filter(o => o.tool !== 'generate_video' && o.tool !== 'concat_video')
  const clips = next.filter(o => o.tool === 'generate_video')
  const opening = frames.filter(o => o.ugcRole === 'pair' || o.ugcRole === 'product')
  const jobs = opening.length ? opening : frames.length ? frames : clips.length ? clips : next
  // A parent cannot confirm the unseen first frames of an embedded film.
  const nested = rows.find(r => r.clip?.tool === 'concat_video' && dirty.has(r.clip.id)
    && upstreamGraph(r.clip, get).some(o => o.ugcRole && dirty.has(o.id)))
  const busy = ops.some(o => o.status === 'running' || o.nodeJob)
  let plan
  try {
    if (rows.some(r => r.ids.some(id => get(id)?.kind !== 'video')) || rows.filter(r => r.link.port === 'soundtrack').length > 1) {
      throw new Error('视频素材已失效，请重新连接')
    }
    if (main.length) plan = arrangeTimeline(main, inserts, sound)
  } catch (e) { error = e instanceof Error ? e.message : '请检查时间轴参数' }
  if (!main.length) error = '请添加视频片段'
  if (dirty.size && !jobs.length) error = '请检查分镜脚本'
  return { rows, main, inserts, sound, ops, jobs, busy, dirty, plan, error, nested: nested?.clip }
}

type Timeline = ReturnType<typeof readTimeline>
type TimelineRow = Timeline['rows'][number]

/** A clip owns its own edit data even when several clips share one source. */
export function expandTimelineBatch(row: TimelineRow): OpInput[] {
  if (!row.done || !row.batch || row.ids.length < 2) return [row.link]
  return row.ids.map(elementId => ({
    elementId, port: row.link.port, subtitle: row.link.subtitle ?? '',
    ...(row.edit && { edit: structuredClone(row.edit) }),
  }))
}

/** Materialize the export order without changing the editor's wires, selection or undo stack. */
export function expandTimelinePreview(graph: Timeline, get: Lookup): Timeline {
  if (!graph.plan || !graph.main.some(r => r.batch && r.done && r.ids.length > 1)) return graph
  const rows = graph.rows.flatMap(row => {
    if (row.link.port !== 'clips' || !row.batch || !row.done || row.ids.length < 2) return [row]
    return expandTimelineBatch(row).map((link, i) => ({
      ...shotSource(link, get), link, index: row.index, ids: [link.elementId], count: 1, batch: false,
      duration: row.memberDurations![i], memberDurations: undefined, edit: link.edit,
    }))
  })
  const main = rows.filter(r => r.link.port === 'clips')
  // Use the already validated intervals. Never re-anchor implicit inserts or remix
  // the soundtrack while rendering the preview.
  const plan = { ...graph.plan, main: graph.plan.main.flatMap((range, i) =>
    graph.main[i].done && range.members ? range.members : [range]) }
  return { ...graph, rows, main, plan }
}

function withPlacement(input: OpInput, range: Range) {
  return patchEdit(input, { at: range.at, length: range.length, rate: range.rate, trimIn: range.from })
}

export function duplicateTimelineInput(graph: Timeline, row: TimelineRow): OpInput | undefined {
  if (row.link.port === 'clips') return structuredClone(row.link)
  const range = graph.plan?.inserts[graph.inserts.indexOf(row)]
  if (!graph.plan || !range) return
  const at = freeInsertAt(graph.plan.inserts, graph.plan.duration, range.length, range.at + range.length)
  if (at == null) return
  return withPlacement(structuredClone(row.link), { ...range, at })
}

/** Replacement keeps manual captions and effects, but old speech times belong to the old recording. */
export function replaceTimelineSource(row: TimelineRow, input: OpInput, get: Lookup): OpInput {
  const link = { ...row.link, elementId: input.elementId, fromOp: input.fromOp, subtitle: row.link.subtitle ?? input.subtitle }
  if (!row.edit) return link
  const source = shotSource(link, get)
  if (source.video && source.video.id === row.video?.id && !row.batch) return link
  const duration = sourceDuration(source.video, source.clip)
  let next = patchEdit(link, { spokenWords: undefined })
  // Expired trims should not leave the selection (or the entire film) unplayable.
  try { segmentRange({ duration, edit: next.edit }) }
  catch { next = patchEdit(next, { trimIn: undefined, trimOut: undefined, sourceEnd: undefined }) }
  if (next.edit?.length != null) {
    const available = segmentRange({ duration, edit: next.edit }).length
    if (next.edit.length > available) next = patchEdit(next, { length: available })
  }
  return next
}

export function updateTrack(final: OpElement, inputs: OpInput[], previous?: ReturnType<typeof readTimeline>) {
  // Freeze implicit legacy positions before a reorder/split changes the anchor shot.
  if (previous?.plan && previous.inserts.length) {
    const ranges = new Map(previous.inserts.map((r, i) => [r.link, previous.plan!.inserts[i]]))
    inputs = inputs.map(link => {
      if (link.port !== 'cutaway' || link.edit?.at !== undefined || link.edit?.length !== undefined) return link
      const range = ranges.get(link)
      return range ? withPlacement(link, range) : link
    })
  }
  // Removing the optional picture track in the editor is explicit. Lost wires on the canvas still warn.
  const args = { ...final.args }
  if (!inputs.some(l => l.port === 'cutaway')) delete args.ugc_cutaway
  return { args, inputs }
}

export function patchEdit(input: OpInput, patch: ClipEdit): OpInput {
  const edit = { ...input.edit, ...patch }
  for (const key of Object.keys(patch) as (keyof ClipEdit)[]) if (patch[key] === undefined) delete edit[key]
  if ('trimOut' in patch) delete edit.sourceEnd
  if (!('fadeWindow' in patch) && ('fade' in patch || 'rate' in patch || 'trimIn' in patch || 'trimOut' in patch)) delete edit.fadeWindow
  return { ...input, edit: Object.keys(edit).length ? edit : undefined }
}

export function openVideoStudio(target?: string) {
  window.dispatchEvent(new CustomEvent('artoday:video-studio', { detail: target }))
}

export function splitInput(input: OpInput, duration: number, seconds: number, fps = 30) {
  const { sourceEnd, layers, spokenWords, camera } = input.edit ?? {}
  const { from, length, rate, fade, fadeWindow } = segmentRange({ duration, edit: input.edit })
  const split = from + seconds * rate
  const end = from + length * rate
  // Keep both halves valid in source seconds AND at the chosen playback rate.
  if (!Number.isFinite(seconds) || Math.min(seconds, length - seconds, split - from, Math.min(duration, end) - split) < .05 - 1e-9) {
    throw new Error('裁切后没有可用片段')
  }
  const left: ClipEdit = sourceEnd != null ? { sourceEnd: split } : { trimOut: duration - split }
  const right: ClipEdit = { trimIn: split, transitionIn: undefined }
  if (fade) {
    left.fadeWindow = fadeWindow ?? { offset: 0, duration: length }
    right.fadeWindow = { ...left.fadeWindow, offset: left.fadeWindow.offset + seconds }
  }
  if (layers) [left.layers, right.layers] = splitLayers(layers, seconds)
  if (camera) [left.camera, right.camera] = splitCamera(camera, seconds, length, fps)
  const timed = spokenWords?.length && input.subtitle === spokenText(spokenWords)
  if (timed) {
    const before: typeof spokenWords = [], after: typeof spokenWords = []
    // Word times use source seconds. Assign straddling words once to the half with more speech.
    for (const word of spokenWords) {
      const start = Math.max(from, word.start)
      const stop = Math.min(end, word.end)
      if (stop <= start) continue
      if ((start + stop) / 2 < split) before.push(word)
      else after.push(word)
    }
    left.spokenWords = before.length ? before : undefined
    right.spokenWords = after.length ? after : undefined
  }
  const a = patchEdit(input, left)
  const b = patchEdit(input, right)
  if (timed) {
    a.subtitle = spokenText(left.spokenWords ?? [])
    b.subtitle = spokenText(right.spokenWords ?? [])
  }
  return [a, b]
}

/** Never approve a take the user hasn't seen, even if a background run finishes mid-click. */
export function canApprove(op: OpElement, live: OpElement, get: Lookup, seen?: string) {
  if (op.id !== live.id || live.tool !== 'generate_video' || live.status === 'running') return false
  const first = live.inputs.filter(i => i.port === 'first')
  if (!first.length) return !live.ugcRole
  const port = opSpecFor(live).inputs.find(p => p.key === 'first')
  const ids = first.flatMap(i => resolveInput(i, port, get))
  return !!seen && (ids.length === 1 || !live.ugcRole) && ids.includes(seen)
    && !first.some(i => {
      const frame = opAt(i.fromOp, get)
      return frame && needsRun(frame, get)
    })
}
