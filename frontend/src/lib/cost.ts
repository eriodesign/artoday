import { plannedOps } from './runModels'
import { imageRoute, mediaPrice } from '@/lib/mediaRouting'
import { useEngineStore } from '@/stores/engine'
import { useStudioStore } from '@/stores/studio'
import { billableUsd, findModel, quoteModel, formatCost, type ModelOption } from '@/lib/models'
import { OP_BY_TOOL, fixedVideoReference, isStale, needsRun, resolvedPortIds, upstreamOpIds, type GetEl } from '@/lib/opNodes'
import type { BoardElement, OpElement } from '@/types/board'

/**
 * Share the pre-run estimate across node actions, selection tools, the composer, full workflows and agent
 * confirmations. Use catalog pricing for the selected, preferred or default model. Show settled costs on
 * result cards and nodes.
 */

type Modality = 'image' | 'video' | 'text' | 'vision'

/** Conservative per-call estimate when the catalog omits a price. */
const FALLBACK: Record<Modality, number> = { image: 0.045, video: 0.98, text: 0.01, vision: 0.01 }

function defaultModel(models: ModelOption[], modality: Modality): ModelOption | undefined {
  const prefs = useStudioStore.getState().prefs
  const code = modality === 'image' ? prefs.imageModels[0] : modality === 'video' ? prefs.videoModels[0] : modality === 'vision' ? prefs.visionModel : prefs.textModel
  return findModel(models, code) ?? models.find((m) => m.modality === modality && m.isDefault)
}

/** Price of one call. */
export function callPrice(modality: Modality, code?: string, models = useEngineStore.getState().models, resolution?: string, seconds=5, references=0, refVideoSeconds=0): number {
  const list=models.filter(m=>m.modality===modality || (modality==='vision' && m.modality==='text' && m.vision))
  const m = findModel(list, code) ?? defaultModel(list, modality)
  const price=m?quoteModel(m,resolution,seconds,references,refVideoSeconds):0
  return price>0?price:FALLBACK[modality]*(modality==='video'?seconds/5:1)
}

export interface Cost {
  usd: number
  /** Number of model calls. Zero denotes free local processing. */
  calls: number
}

const ZERO: Cost = { usd: 0, calls: 0 }

/**
 * Estimate one tool invocation for the given batch size. The first reference transfer or person
 * replacement includes an analysis that is then cached in node parameters.
 */
export function estimateTool(tool: string, args: Record<string, any>, items = 1, firstRun = true): Cost {
  const spec = OP_BY_TOOL[tool]
  if (spec?.free || spec?.local) return ZERO
  const n = Math.max(1, items)
  const route = tool === 'edit_image' && imageRoute(args)
  if (route) {
    const price = mediaPrice(useEngineStore.getState().media, route, args)
    return { usd: (price ?? NaN) * n, calls: n }
  }
  const refs = (args.reference_images?.length || 0) + (args.reference_image || args.image_url || args.image || tool === 'edit_image' ? 1 : 0)
  const img = () => callPrice('image', args.model, undefined, args.resolution, 5, refs)
  const vis = () => callPrice('vision', (tool==='analyze_image'||tool==='analyze_video')?args.model:args.vision_model)
  const txt = () => {
    if (refs && (tool === 'detail_page' || tool === 'compose_document')) {
      const code = args.text_model || useStudioStore.getState().prefs.visionModel
      const model = findModel(useEngineStore.getState().models, code)
      return callPrice(model?.modality === 'text' && model.vision ? 'text' : 'vision', code)
    }
    return callPrice('text', tool === 'generate_text' ? args.model : args.text_model)
  }
  let usd = 0
  let calls = 0
  switch (tool) {
    case 'generate_image': {
      const c = Math.min(4, Math.max(1, Number(args.count) || 1))
      usd = img() * c * n; calls = c * n; break
    }
    case 'edit_image': {
      if (args.mode === 'model_swap') {
        // The first run identifies the product, extracts a mask and fills the image. A cached mask or disabled pixel lock leaves only the fill edit.
        const singlePass = args.lock === false || !!args.lock_mask_url || !firstRun
        usd = (img() * (singlePass ? 1 : 2) + (args.keep_spec ? 0 : vis())) * n; calls = (singlePass ? 1 : 2) * n
      } else { usd = img() * n; calls = n }
      break
    }
    case 'reference_transfer': {
      const c = Math.min(4, Math.max(1, Number(args.candidates) || 1))
      const analysis = firstRun && !args.attribute_spec ? vis() : 0
      usd = analysis + img() * c * n; calls = c * n; break
    }
    case 'generate_video': {
      const sec = Math.max(4, Number(args.duration) || 5)
      let refSec = Math.max(0, Number(args.reference_video_seconds) || 0)
      if (args.reference_roles) {
        const models = useEngineStore.getState().models
        const model = findModel(models, args.model) ?? defaultModel(models, 'video')
        const span = args.reference_end == null
          ? fixedVideoReference(args).reference_video_seconds
          : Math.round((Number(args.reference_end) - Number(args.reference_start)) * 1e6) / 1e6
        refSec = Math.min(15, model?.maxReferenceVideoSeconds || 15, Math.ceil(span))
      }
      usd = callPrice('video', args.model, undefined, args.resolution, sec, 0, refSec) * n; calls = n; break
    }
    case 'storyboard': {
      const shots = Math.min(6, Math.max(2, Number(args.shots) || 4))
      usd = txt() + img() * shots; calls = shots + 1; break
    }
    case 'detail_page': {
      // Copy approval initially plans text only. Once approved, render images for the planned section count.
      if (args.confirm_plan && !args.plan) { usd = txt(); calls = 1; break }
      const planned = Array.isArray(args.plan?.screens) ? args.plan.screens.length : 0
      const screens = planned || Math.max(1, Number(args.screens) || 5)
      usd = (args.plan ? 0 : txt()) + img() * screens; calls = screens; break
    }
    case 'compose_document': {
      if (args.confirm_plan && !args.plan) { usd = txt(); calls = 1; break }
      const planned = args.plan?.slides ?? args.plan?.sections
      const count = Array.isArray(planned) ? planned.length : Math.max(1, Number(args.count) || 6)
      const imgs = args.with_images === false ? 0 : count
      usd = (args.plan ? 0 : txt()) + img() * imgs; calls = Math.max(1, imgs); break
    }
    case 'split_layers':
      calls = args.subject === false ? 1 : 2; usd = vis() + img() * calls; break
    case 'analyze_image': case 'analyze_video': case 'qa_check': case 'talent_pack': case 'rank_candidates':
      usd = vis() * n; calls = n; break
    case 'generate_text':
      usd = txt() * n; calls = n; break
    default:
      usd = img() * n; calls = n
  }
  return { usd, calls }
}

/**
 * Mirror agent/video_lines.go. Without a first frame, quote the same text-to-video model selected by the
 * backend for image-only video routes.
 */
export function textVideoModel(models: ModelOption[], code?: string): string | undefined {
  const video = models.filter((m) => m.modality === 'video')
  const current = findModel(video, code) ?? defaultModel(video, 'video')
  if (!current?.capabilities || current.capabilities.includes('t2v')) return code
  const family = (m: ModelOption) => m.family ?? /-video-([a-z]+)/.exec(m.code)?.[1]
  const usable = video.filter((m) => m.capabilities?.includes('t2v'))
  return (usable.find((m) => family(m) === family(current)) ?? usable[0])?.code ?? code
}

/** Estimate one node run using the number of connected items on batch ports. */
export function estimateOp(op: OpElement, getEl: GetEl): Cost {
  const spec = OP_BY_TOOL[op.tool]
  if (!spec) return ZERO
  const batch = spec.inputs.find((p) => p.batch)
  const items = batch ? Math.max(1, resolvedPortIds(op, batch, getEl).length) : 1
  const refs = spec.inputs.find((p) => p.argKey === 'reference_images')
  let args = refs ? { ...op.args, reference_images: resolvedPortIds(op, refs, getEl) } : op.args
  // A wired port counts even before its upstream has produced anything (a keyframe still to run).
  const wired = (argKey: string) => op.inputs.some((i) => spec.inputs.find((p) => p.key === i.port)?.argKey === argKey)
  if (op.tool === 'generate_video' && !op.args.first_frame && !wired('first_frame') && !wired('reference_videos')) {
    args = { ...args, model: textVideoModel(useEngineStore.getState().models, op.args.model) }
  }
  if (op.tool === 'generate_video' && args.reference_roles && args.reference_end == null) {
    const port = spec.inputs.find(p => p.argKey === 'reference_videos')
    const id = port && resolvedPortIds(op, port, getEl)[0]
    if (id) args = { ...args, ...fixedVideoReference(args, getEl(id)) }
  }
  // buildOpRuns submits a separate job for each batch input. Multiple outputs
  // inside one job share a settlement, so only round after estimating that job.
  const unit = estimateTool(op.tool, args, 1, op.status !== 'success' || isStale(op, getEl))
  return { usd: billableUsd(unit.usd) * items, calls: unit.calls * items }
}

/** Estimate the total with required upstream steps and return their count in ups. */
export function estimateOpRun(op: OpElement, getEl: GetEl): Cost & { ups: number } {
  const seen = new Set<string>()
  let usd = 0
  let calls = 0
  let ups = 0
  const visit = (o: OpElement, self: boolean) => {
    if (seen.has(o.id)) return
    seen.add(o.id)
    for (const u of upstreamOpIds(o, getEl)) {
      const up = getEl(u)
      if (up?.kind === 'op' && needsRun(up, getEl)) { visit(up, false); ups++ }
    }
    const c = estimateOp(o, getEl)
    usd += c.usd; calls += c.calls
    void self
  }
  visit(op, true)
  return { usd, calls, ups }
}

/**
 * Run All charges only steps that have never succeeded, have changed parameters or lack outputs. Skip
 * current steps.
 */
export function estimateFlow(elements: BoardElement[], targets?: Set<string>): Cost & { toRun: OpElement[]; upToDate: number } {
  const byId = new Map(elements.map((e) => [e.id, e]))
  const getEl: GetEl = (x) => byId.get(x)
  const ops = elements.filter((e): e is OpElement => e.kind === 'op' && (!targets || targets.has(e.id)))
  const pending = ops.filter((o) => needsRun(o, getEl))
  // Live inputs can come from shared producers outside the current view.
  const toRun = targets ? plannedOps(elements, pending.map(o => o.id)) : pending
  let usd = 0
  let calls = 0
  for (const o of toRun) { const c = estimateOp(o, getEl); usd += c.usd; calls += c.calls }
  return { usd, calls, toRun, upToDate: ops.length - pending.length }
}

/** Format approximate credits or show Free for local processing. */
export function costLabel(c: Cost, prefix = '≈ '): string {
  if (!Number.isFinite(c.usd)) return '待估价'
  if (c.calls === 0) return '免费'
  return `${prefix}${formatCost(c.usd)}`
}
