import type { FlowEstimate, FlowRun } from '@/api/flows'
import type { ServerGraph } from './flowGraph'
import { imageCaps, imageSizeOptions, videoCaps } from './modelCaps'
import { isGenerationVideoModel, type ModelOption } from './models'
import {
  canUseViralLook, defaultViralDirection, viralImageLimit, viralLookReferences, viralReferences,
  type ViralDirection, type ViralShot,
} from './viralDirection'
import { viralSegments } from './viralTiming'
import type { ViralVideoForm } from './viralVideo'

// Plan only from this upload's measurements. Switching back to the manual
// editor should restore its script, never quietly use it for an automatic job.
export function directorDirection(draft: ViralDirection, shots: ViralShot[]): ViralDirection {
  const revealShot = draft.revealShot && draft.revealShot >= 2 && draft.revealShot <= shots.length ? draft.revealShot : undefined
  return {
    ...draft, director: true, followSource: true, styleOnly: false, style: defaultViralDirection(10).style,
    continuity: false, garmentLook: false, customShots: false, shots,
    revealShot,
    revealTransition: revealShot ? draft.revealTransition : undefined,
  }
}

// A split within one measured shot is a handoff candidate. Camera shake
// can also register as a weak cut between two long parts that couldn't
// share one generation. Ask the server to verify both cases on the actual
// source before extracting a frame. Never suggest a jump cut or transition.
function handoffCandidates(shots: ViralShot[], parts: ReturnType<typeof viralSegments>, model: ModelOption) {
  const half = Math.min(15, model.maxReferenceVideoSeconds || 15, Math.max(...videoCaps(model).durations)) / 2
  return parts.slice(1).filter((p, idx) => p.productState === parts[idx].productState && !p.revealBoundary).map(p => p.start).filter(at =>
    shots.some(({ sourceCut: cut }, i) => {
      if (!cut) return false
      if (at > cut.start + .05 && at < cut.end - .05) return true
      const previous = shots[i - 1]?.sourceCut
      return previous && cut.transition_in === 'cut' && (cut.boundary_score ?? 1) < .7 &&
        Math.abs(previous.end - at) < .005 && Math.abs(cut.start - at) < .005 &&
        previous.end - previous.start > half && cut.end - cut.start > half
    }))
}

export function directorHandoffs(form: ViralVideoForm, model?: ModelOption) {
  const d = form.direction
  if (!d?.director || !d.continuity || !model?.referenceImageLimit ||
      viralReferences(form).length >= viralImageLimit(model)) return []
  return handoffCandidates(d.shots, viralSegments(d.shots, model, d.revealShot), model)
}

// The extractor compares three candidates for a one-second window. Its first
// candidate is at +12%, so avoid frame zero and stay inside the target shot.
// For before-and-after reveals, sample the featured reveal shot (after its
// incoming transition) for `look` rather than the bare-faced opening shot.
export function directorFrameWindow(form: ViralVideoForm, imageModel?: ModelOption) {
  const d = form.direction
  if (!d?.director || !d.continuity || !form.refVideo?.url) return
  const refs = viralLookReferences({ ...form, directorFrame: undefined })
  if (!refs.some(r => r.role === 'presenter') || (imageModel && imageCaps(imageModel).maxRefs <= refs.length)) return
  const total = form.refVideo.duration ?? form.duration
  if (d.revealShot && d.revealShot >= 2 && d.revealShot <= d.shots.length) {
    const target = d.shots[d.revealShot - 1]
    const shotStart = target.sourceCut?.start ?? d.shots.slice(0, d.revealShot - 1).reduce((sum, s) => sum + s.seconds, 0)
    const shotEnd = Math.min(target.sourceCut?.end ?? (shotStart + target.seconds), total)
    if (!(shotEnd > shotStart)) return
    const transEnd = target.sourceCut?.transition?.end
    const cleanStart = transEnd && transEnd > shotStart && transEnd < shotEnd - 0.5
      ? transEnd
      : Math.min(shotEnd - 0.15, shotStart + Math.min(0.5, (shotEnd - shotStart) * 0.18))
    const start = Math.round(Math.max(shotStart, Math.min(shotEnd - 0.1, cleanStart)) * 1000) / 1000
    const end = Math.round(Math.min(shotEnd, start + 1.2) * 1000) / 1000
    return end > start ? { start, end } : undefined
  }
  const first = d.shots[0]
  const end = Math.min(1.4, first?.sourceCut?.end ?? first?.seconds ?? 0, total)
  if (!(end > 0)) return
  return { start: Math.min(.4, Math.max(0, Math.round(end * 1000) - 1000) / 1000), end }
}

// Composition frame window for the pre-reveal ("before") opening still.
export function directorBeforeFrameWindow(form: ViralVideoForm, imageModel?: ModelOption) {
  const d = form.direction
  if (!d?.director || !d.continuity || !d.revealShot || d.revealShot < 2 || d.revealShot > d.shots.length || !form.refVideo?.url) return
  const refs = viralLookReferences({ ...form, directorFrame: undefined })
  if (!refs.some(r => r.role === 'presenter') || (imageModel && imageCaps(imageModel).maxRefs < 3)) return
  const first = d.shots[0]
  const nextTransStart = d.shots[1]?.sourceCut?.transition?.start
  const rawEnd = first?.sourceCut?.end ?? first?.seconds ?? 0
  const safeEnd = nextTransStart && nextTransStart > 0.5 && nextTransStart < rawEnd ? nextTransStart : rawEnd
  const end = Math.min(1.4, safeEnd, form.refVideo.duration ?? form.duration)
  if (!(end > 0)) return
  return { start: Math.min(.4, Math.max(0, Math.round(end * 1000) - 1000) / 1000), end }
}

// Prefer the shortest feasible plan. Don't silently drop a source to make
// space for a generated still or a handoff. Never assume extra image slots
// on a route whose catalog doesn't report an explicit limit.
export function directorRoutes(form: ViralVideoForm, models: ModelOption[], preferredStill?: ModelOption) {
  const d = form.direction
  if (!d?.director) return { models: [], still: undefined }
  const count = viralReferences(form).filter(r => r.role !== 'continuity').length
  const lookForm = { ...form, directorFrame: undefined, direction: { ...d, continuity: true } }
  const lookCount = viralLookReferences(lookForm).length
  const stills = canUseViralLook(d, true) && form.product?.url
    ? [preferredStill, ...models.filter(m => m.isDefault), ...models].filter((m): m is ModelOption =>
      m?.modality === 'image' && imageSizeOptions(m).includes('2K') && imageCaps(m).maxRefs >= lookCount)
    : []
  const composed = stills.find(m => directorFrameWindow(lookForm, m))
  // On a tight route preserve the original multi-take continuity still.
  const still = composed ?? stills[0]
  const all = models.filter(m => isGenerationVideoModel(m) && m.maxReferenceVideos > 0)
  const candidates = all.flatMap(model => {
    const capacity = viralImageLimit(model)
    if (count > capacity) return []
    const parts = viralSegments(d.shots, model, d.revealShot)
    if (d.shots.length && !parts.length) return []
    const shared = !!(still && (parts.length > 1 || composed) && model.referenceImageLimit && capacity > count)
    const splits = handoffCandidates(d.shots, parts, model)
    const unresolved = splits.length > 0 && !(shared && capacity >= count + 2)
    const rank = (unresolved ? 100 : 0) + ((parts.length > 1 || composed) && !shared ? 10 : 0) + parts.length
    return [{ model, rank, shared }]
  })
  const best = Math.min(...candidates.map(c => c.rank))
  const options = candidates.filter(c => c.rank === best)
  return {
    // Keep an invalid route visible for a precise length or reference error.
    models: options.length ? options.map(c => c.model) : all,
    still: options[0]?.shared ? still : undefined,
  }
}

export function directorJoin(graph?: ServerGraph) {
  return graph?.nodes?.find(n => n.tool === 'concat_video' && n.args?.viral_director === true &&
    graph.outputs?.final === 'node:' + n.ref)
}

export function isDirectorRun(run?: FlowRun) {
  return !!directorJoin(run?.graph)
}

// One UUID per quote, shared by every submission of that same quote.
export function directorRequestId() {
  if (crypto.randomUUID) return crypto.randomUUID()
  // randomUUID requires HTTPS. Local network previews still have Web Crypto.
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  bytes[6] = (bytes[6] & 15) | 64
  bytes[8] = (bytes[8] & 63) | 128
  return Array.from(bytes, (byte, i) =>
    ([4, 6, 8, 10].includes(i) ? '-' : '') + byte.toString(16).padStart(2, '0')).join('')
}

// A retake permission is scoped to the single quoted request. It never
// enters the saved recipe, history form, or new draft made from the run.
export function withDirectorRetake(graph: ServerGraph): ServerGraph {
  const join = directorJoin(graph)
  if (!join || join.args.viral_preview_first) throw new Error('当前服务不支持自动导演，请切换到专业模式')
  return { ...graph, nodes: graph.nodes.map(n => n !== join ? n :
    { ...n, args: { ...n.args, viral_retake_once: true } }) }
}

export function acceptsDirectorQuote(graph: ServerGraph, estimate: FlowEstimate) {
  const join = directorJoin(graph)
  return !join || (estimate.viral_director === true &&
    (join.args.viral_retake_once === true) === (estimate.viral_retake_once === true))
}
