import { isLookbook, lookCount, lookPosition, lookSlots, lookSource, lookZone, poseZone, type Look } from './lookbook'
import { wigReferenceSlots } from './wigTryon'
import { letteringStyle, supportsLettering } from './displayLettering'
import { rendererFor } from './marketRenderers'
import type { FlowRun, FlowRunSummary, FlowValue } from '@/api/flows'
import { isHexColor } from './productColors'
import { frameZone, storyRoles } from './storyFrames'
import { selectedEditPreset } from './marketFlow'
import { defaults, formSpecs, outfitComparison, selectedPlacements, type Assets, type Fields, type MarketFormSpec, type Placement } from './marketKit'

// Legacy demo jobs were persisted as done. Free real jobs also exist, so check the actual model.
export function hasPreviewSteps(run: Pick<FlowRun, 'items'>) {
  return run.items.some((item) => item.steps?.some((step) => step.result?.model === 'mock-preview'))
}

export const detailPasses = [
  { ref: 'research', name: '商品与需求分析' },
  { ref: 'direction', name: '美术指导与分镜' },
  { ref: 'plan', name: '审稿与逐屏定稿' },
] as const

export function marketStepText(run: Pick<FlowRun, 'items'>, ref: string) {
  const step = run.items[0]?.steps?.findLast(s => s.ref === ref)
  return step?.status === 'failed' ? '' : step?.text?.trim() || ''
}

// A review must never treat interim research as the approved per-screen copy.
export function marketPlanText(run: Pick<FlowRun, 'items'>) {
  const steps = run.items[0]?.steps
  if (steps?.length === 1 && !steps[0].ref && steps[0].status !== 'failed') return steps[0].text || ''
  return marketStepText(run, 'plan')
}

export function detailRound(run: FlowRun) {
  if (run.meta?.workflow !== 'product_detail' || run.status !== 'running' ||
    !run.graph?.nodes?.some(n => n.ref === 'research')) return
  const index = detailPasses.findIndex(step => !marketStepText(run, step.ref))
  if (index >= 0) return { index: index + 1, name: detailPasses[index].name }
}

export type MarketState = { f: Fields; assets: Assets }
export type ResumedState = MarketState & { proof?: FlowValue; first?: boolean; remake?: boolean; reviewId?: string; placement?: Placement; outfitNumber?: number; frameNumber?: number; lookNumber?: number }

// Steps can finish out of order. Only use positional finals when every
// requested output is present. A failed first image must never borrow #2.
export function frameValue(run: FlowRun, ref: string): FlowValue | undefined {
  const item = run.items[0]
  const step = item?.steps?.findLast(s => s.ref === ref)
  if (step?.status === 'failed') return
  const value = step?.outputs?.find(v => v.url || v.text)
  if (value) return value
  if (step?.text) return { kind: 'text' as const, text: step.text }
  const refs = run.graph?.outputs?.final?.split(',').map(s => s.trim()) ?? []
  const index = refs.indexOf('node:' + ref)
  if (index >= 0 && item?.final?.length === refs.length) return item.final[index]
}

// A continuation takes one image from a readable run. It never reuses
// previous prompts, masks or batch settings and cannot submit on its own.
export function editMarketImage(spec: MarketFormSpec, run: FlowRun, ref: string): MarketState {
  const workflow = run.meta?.workflow
  const image = frameValue(run, ref)
  if (spec.id !== 'single' || !formSpecs.has(workflow) || run.app_id !== 'market:' + workflow ||
    run.meta?.stage !== 'image' || run.items.length !== 1 || !run.graph?.nodes?.some(n => n.ref === ref) ||
    image?.kind !== 'image' || !image.url) throw new Error('无法读取指定图片')
  return { f: { ...defaults(spec), editPreset: 'custom', imageCount: 1, prompt: '' }, assets: { primary: [image] } }
}

// Independent frames can be recompiled from the current template. A clone's
// optional stitch is only a consumer and must never become a remake target.
export function canRemakeFrame(run: FlowRun) {
  const id = run.meta?.workflow
  const spec = formSpecs.get(id)
  const nodes = run.graph?.nodes
  if (!spec || run.app_id !== 'market:' + id || run.meta?.stage !== 'image' || !run.meta.input?.assetRoles ||
    outfitComparison(spec, run.meta.input) || run.items.length !== 1 || !nodes?.length ||
    !['done', 'failed', 'cancelled', 'interrupted', 'budget'].includes(run.status) ||
    run.graph.outputs?.final !== nodes.map(n => 'node:' + n.ref).join(',')) return false

  if (isLookbook(spec, run.meta.input)) {
    const f = run.meta.input
    if (lookCount(f) !== nodes.length || nodes.length > 14) return false
    return nodes.every((node, i) => {
      const { look, parent, j } = lookPosition(f.looks, i)
      return node.tool === 'edit_image' && node.ref === 'screen' + (i + 1) &&
        node.inputs?.[0]?.from === (!j && look.anchor ? 'slot:lookAnchor_1' : parent >= 0 ? 'node:screen' + (parent + 1) : 'slot:' + lookZone(look, 'primary') + '_1')
    })
  }
  if (spec.renderer === 'wig') {
    const { scenes } = run.meta.input
    const offset = run.meta.phase === 'rest' ? 2 : 1
    return Array.isArray(scenes) && scenes.length <= 5 && run.meta.phase !== 'first' &&
      nodes.length === scenes.length + 2 - offset && nodes.every((node, i) =>
        node.ref === 'screen' + (i + offset) && node.tool === 'edit_image' &&
        node.inputs?.[0]?.from === (i + offset === 1 ? 'slot:primary_1' : offset === 2 ? 'slot:anchor_1' : 'node:screen1'))
  }

  if (id === 'clone_detail') {
    const last = nodes.at(-1)
    const frames = last?.tool === 'stitch_images' && last.ref === 'long' ? nodes.slice(0, -1) : nodes
    const { primary, auxiliary } = run.meta.input.assetRoles
    return frames.length > 0 && frames.length <= 14 && Array.isArray(auxiliary) && frames.length === auxiliary.length &&
      Array.isArray(primary) && primary.length > 0 && primary.length <= 6 && primary.every((key, i) => key === 'primary_' + (i + 1)) &&
      frames.every((n, i) => n.ref === 'screen' + (i + 1) && n.tool === 'generate_image' && auxiliary[i] === 'aux_' + (i + 1) &&
        n.inputs?.length === primary.length + 1 && n.inputs.every((link, j) => link.arg === 'reference_images' &&
          link.from === 'slot:' + (j ? primary[j - 1] : auxiliary[i])))
  }

  const renderer = rendererFor(spec)
  return !!((renderer.independent || renderer.directPrompt) &&
    nodes.length > 1 && nodes.length <= 14 &&
    nodes.every((n, i) => n.ref === 'screen' + (i + 1) && n.tool === renderer.tool &&
      (n.inputs ?? []).every(link => link.from.startsWith('slot:'))))
}

// Flatten shared settings into the selected set. Only its own poses and
// original continuity source may be sent in the next request.
export function restoreMarketLook(spec: MarketFormSpec, run: FlowRun, number: string) {
  if (!/^[1-4]$/.test(number)) throw new Error('未能恢复这套服装，请从原任务重新选择')
  return restoreLookSelection(spec, run, { group: Number(number) - 1 })
}

function restoreLookSelection(spec: MarketFormSpec, run: FlowRun, selection: { group: number } | { frameIndex: number }): ResumedState {
  const fail = (): never => { throw new Error('未能恢复这套服装，请从原任务重新选择') }
  if (!canRemakeFrame(run) || spec.id !== run.meta!.workflow || !isLookbook(spec, run.meta!.input)) return fail()
  const { f, assets: original } = restoreMarketRun(spec, run)
  const looks: Look[] = f.looks
  const frameIndex = 'frameIndex' in selection ? selection.frameIndex : undefined
  const group = 'group' in selection ? selection.group : lookPosition(looks, selection.frameIndex).group
  if (!looks[group]) return fail()
  const first = looks.slice(0, group).reduce((sum, l) => sum + l.shots.length, 0)
  const { look, shot, continuity, parent, j } = lookPosition(looks, frameIndex ?? first)
  const product = lookSource(looks, look, 'primary')
  const place = lookSource(looks, look, 'place')
  const shots = frameIndex == null ? look.shots : [shot]
  const base: Look = { id: 1, own: [], name: look.name, style: place.style, setting: place.setting,
    shots: shots.map((s, i) => ({ ...s, id: i + 1 })), styling: lookSource(looks, look, 'aux').styling,
    product: product.product, texture: product.texture }
  const assets: Assets = {}
  for (const role of ['primary', 'model', 'aux', 'place'] as const) assets[role] = original[lookZone(look, role)] ?? []
  shots.forEach((s, i) => { assets[poseZone(base, base.shots[i])] = original[poseZone(look, s)] ?? [] })
  if (continuity !== 'none') {
    const anchor = !j && look.anchor ? original.lookAnchor?.[0] : frameValue(run, 'screen' + (parent + 1))
    if (!anchor?.url || anchor.kind !== 'image') return fail()
    assets.lookAnchor = [anchor]
    base.anchor = continuity === 'look' ? 'look' : 'all'
  }
  return { f: { ...f, looks: [base], imageCount: shots.length }, assets,
    ...(frameIndex == null ? { lookNumber: group + 1 } : { frameNumber: frameIndex + 1 }) }
}

export function restoreMarketFrame(spec: MarketFormSpec, run: FlowRun, ref: string): ResumedState {
  const fail = () => { throw new Error('无法匹配这张图片的原始参数') }
  if (!canRemakeFrame(run)) return fail()
  const index = run.graph.nodes.findIndex(n => n.ref === ref)
  if (index < 0 || ref === 'long' || spec.id !== run.meta?.workflow) return fail()
  if (spec.id === 'clone_detail') {
    // Read the exact slots that fed this frame. Other layouts may be gone,
    // and an old graph's baked-in prompt is never a source of instructions.
    const f = editable(spec, run.meta.input)
    const sources = run.graph.nodes[index].inputs.map(link => {
      const values = run.items[0].inputs[link.from.slice(5)]
      if (values?.length !== 1 || values[0].kind !== 'image' || !values[0].url) return fail()
      return values[0]
    })
    if (f.cloneMode === 'specified') {
      const copy = f.specifiedCopies?.[index]
      if (typeof copy !== 'string' || !copy.trim()) return fail()
      f.specifiedCopies = [copy]
    }
    return { f: { ...f, imageCount: 1, autoStitchLongImage: false }, assets: { aux: sources.slice(0, 1), primary: sources.slice(1) }, frameNumber: index + 1 }
  }
  if (isLookbook(spec, run.meta.input)) return restoreLookSelection(spec, run, { frameIndex: index })
  const { f, assets: original } = restoreMarketRun(spec, run)
  if (spec.renderer === 'wig') {
    const frameNumber = Number(ref.slice(6))
    const scene = f.scenes[frameNumber - 2]
    const proof = frameNumber === 1 ? undefined : run.meta.phase === 'rest'
      ? run.items[0].inputs.anchor_1?.[0] : frameValue(run, 'screen1')
    if (frameNumber > 1 && (!scene || !proof?.url || proof.kind !== 'image')) return fail()
    return { f: { ...f, scenes: scene ? [scene] : [], imageCount: scene ? 2 : 1, proofFirst: false },
      assets: original, proof, frameNumber }
  }
  if (spec.renderer === 'panorama') {
    const view = f.views[index]
    if (!view || !original.primary?.[0]) return fail()
    return { f: { ...f, views: [view, ...defaults(spec).views.slice(1)], imageCount: 1 }, assets: original, frameNumber: index + 1 }
  }
  if (spec.renderer === 'story') {
    const frame = f.frames[index]
    if (!frame) return fail()
    const selected: Assets = {}
    for (const { key } of storyRoles) {
      const values = original[frameZone(frame, index, key)]
      if (values?.length) selected[frameZone(frame, 0, key)] = values
    }
    return { f: { ...f, frames: [frame, ...defaults(spec).frames.slice(1)], imageCount: 1 }, assets: selected, frameNumber: index + 1 }
  }
  const assets: Assets = { primary: [], aux: [] }
  for (const link of run.graph.nodes[index].inputs ?? []) {
    const key = link.from.slice(5)
    const zone = link.arg === 'image' ? 'primary' : link.arg === 'reference_images' ? 'aux' : ''
    const files = run.items[0].inputs[key]
    if (!zone || !key.startsWith(zone + '_') || files?.length !== 1 || files[0]?.kind !== 'image' || !files[0].url) return fail()
    assets[zone].push(files[0])
  }
  if (assets.primary.length !== (spec.renderer === 'prompt' ? 0 : 1)) return fail()
  if (f.singlePromptMode === 'grouped') {
    const prompt = f.singleGroupedPrompts[index]
    if (typeof prompt !== 'string') return fail()
    f.singleGroupedPrompts = [prompt]
  }
  return { f: { ...f, imageCount: 1 }, assets, frameNumber: index + 1 }
}

// Successful nodes are still useful if the run stopped before writing its final array.
// Never zip a partial result with the list of garments by position.
export function outfitResults(run: FlowRun) {
  const f = run.meta?.input
  const item = run.items[0]
  const nodes = run.graph?.nodes
  const roles = f?.assetRoles
  if (run.app_id !== 'market:single' || run.meta?.workflow !== 'single' || run.meta?.stage !== 'image' ||
    f?.editPreset !== 'outfit' || f.outfitMode !== 'compare' || f.singleEditSubMode !== 'normal' ||
    run.items.length !== 1 || !nodes?.length || nodes.length > 5 || nodes.length !== f.imageCount ||
    roles?.primary?.length !== 1 || roles.primary[0] !== 'primary_1' || roles.auxiliary?.length !== nodes.length ||
    !item.inputs.primary_1?.[0]?.url || run.graph.outputs?.final !== nodes.map(n => 'node:' + n.ref).join(',')) return []
  const results = []
  for (const [i, node] of nodes.entries()) {
    const key = 'aux_' + (i + 1)
    const source = item.inputs[key]?.[0]
    if (node.ref !== 'screen' + (i + 1) || roles.auxiliary[i] !== key || item.inputs[key]?.length !== 1 ||
      !source?.url || source.kind !== 'image' || node.tool !== 'edit_image' || node.inputs.length !== 2 ||
      node.inputs[0].from !== 'slot:primary_1' || node.inputs[1].from !== 'slot:' + key) return []
    const step = item.steps?.findLast(s => s.ref === node.ref)
    const image = frameValue(run, node.ref)
    results.push({ source, image: image?.kind === 'image' && image.url ? image : undefined, failed: step?.status === 'failed' })
  }
  return results
}

export function restoreOutfit(spec: MarketFormSpec, run: FlowRun, number: string): ResumedState {
  const state = restoreMarketRun(spec, run)
  const look = outfitResults(run)[Number(number) - 1]
  if (!/^[1-5]$/.test(number) || !look || !outfitComparison(spec, state.f) ||
    !['done', 'failed', 'cancelled', 'interrupted', 'budget'].includes(run.status)) {
    throw new Error('无法确认这套服装，请返回原任务重新选择')
  }
  return { outfitNumber: Number(number), f: { ...state.f, imageCount: 1 }, assets: { primary: state.assets.primary, aux: [look.source] } }
}

// A targeted remake must never fall back to a full (more expensive) batch.
export function restoreMarketPlacement(spec: MarketFormSpec, run: FlowRun, id: string): ResumedState {
  const state = restoreMarketRun(spec, run)
  const formats = selectedPlacements(spec, state.f)
  const index = formats.findIndex(item => item.id === id)
  const placement = formats[index]
  const node = run.graph?.nodes[index]
  if (spec.id !== 'promo_banner' || run.meta?.stage !== 'image' || run.items.length !== 1 ||
      !['done', 'failed', 'cancelled', 'interrupted', 'budget'].includes(run.status) || !placement || !node ||
      (run.status === 'done' && run.items[0].final?.length !== formats.length) ||
      formats.length !== state.f.placements.length || formats.length !== run.graph?.nodes.length ||
      new Set(state.f.placements).size !== formats.length || node.args.aspect_ratio !== placement.ratio ||
      node.ref !== 'screen' + (index + 1) || (node.args.market_placement && node.args.market_placement !== id)) {
    throw new Error('无法确认原图的投放用途，请返回原任务重新选择')
  }
  return { ...state, placement, f: { ...state.f, placements: [id], imageCount: 1, aspectRatio: placement.ratio } }
}

export function proofPath(run: FlowRunSummary) {
  const workflow = run.meta?.workflow
  if (run.status !== 'done' || run.failed_count || run.app_id !== 'market:' + workflow ||
      !workflow || run.meta?.stage !== 'image' || run.meta?.phase !== 'first') return ''
  return '/apps/t/' + encodeURIComponent(workflow) + '?proof=' + encodeURIComponent(run.id)
}

// Only the explicit continuation path restores approved copy and its associated first image.
// Ordinary reuse and browser drafts always start without a reviewed or billable state.
export function restoreProof(spec: MarketFormSpec, run: FlowRun): ResumedState {
  const state = restoreMarketRun(spec, run)
  const input = run.meta?.input
  const proof = run.items[0]?.final?.[0]
  if (spec.renderer === 'wig' && proofPath(run) && run.items.length === 1 && run.items[0].status === 'done' &&
    proof?.url && proof.kind === 'image' && run.items[0].final?.length === 1 && run.graph.nodes.length === 1 &&
    run.graph.nodes[0].ref === 'screen1' && Array.isArray(state.f.scenes) && state.f.scenes.length > 0 &&
    state.f.scenes.length + 1 === state.f.imageCount) return { ...state, proof }
  if (!proofPath(run) || !spec.shotEditor || run.items.length !== 1 || run.items[0].status !== 'done' ||
      !proof?.url || proof.kind !== 'image' || run.items[0].final?.length !== 1 ||
      !Array.isArray(input.confirmed) || input.confirmed.length !== state.f.imageCount ||
      state.f.imageCount < 2 || input.confirmed.some((s: Fields) => typeof s?.visual !== 'string' || typeof s?.copy !== 'string')) {
    throw new Error('未找到完整的首图和逐屏策划')
  }
  state.f.confirmed = structuredClone(input.confirmed)
  state.f.layerCopy = input.layerCopy === true
  state.f.autoStitchLongImage = !state.f.layerCopy && run.meta?.stitchAfterProof === true
  return { ...state, proof, reviewId: run.meta?.reviewId }
}

// Only restore editable fields. A new run must not carry approval or billing state.
function editable(spec: MarketFormSpec, source: Fields) {
  const f = defaults(spec)
  if (spec.id === 'product_detail' && source.detailUseProductRatio === true) f.detailUseProductRatio = true
  if (supportsLettering(spec.id, source) && letteringStyle(source.detailLettering)) f.detailLettering = source.detailLettering
  // Existing try-on / pose jobs preserved the original crop before framing options existed.
  if (spec.renderer === 'editor' && !source.outfitFraming && selectedEditPreset(spec, source) === 'outfit') f.outfitFraming = 'original'
  if (spec.renderer === 'editor' && !source.poseFraming && selectedEditPreset(spec, source) === 'pose') f.poseFraming = 'original'
  for (const key of [...Object.keys(f), 'customDirection', 'shots', 'referenceRoles', 'direction', 'reviewShots', 'featureGroupText', 'skuSpecs', 'category', 'mainTitle', 'subTitle', 'fontPresetEnabled']) {
    if (Object.hasOwn(source, key) && source[key] != null) f[key] = structuredClone(source[key])
  }
  if (!spec.ratios.includes(f.aspectRatio)) f.aspectRatio = spec.ratios[0]
  if (Array.isArray(spec.counts) && !spec.counts.includes(f.imageCount)) f.imageCount = spec.defaultCount ?? spec.counts[0]
  if (isLookbook(spec, f)) f.imageCount = lookCount(f)
  if (spec.renderer === 'panorama') f.views = defaults(spec).views.map((base: Fields, i: number) => ({ ...base, ...f.views?.[i] }))
  for (const field of spec.fields) {
    if (field.o && !field.o.includes(f[field.n])) f[field.n] = field.d
    if (field.widget === 'color' && !isHexColor(f[field.n])) f[field.n] = field.d
  }
  return f
}

export function restoreMarketRun(spec: MarketFormSpec, run: FlowRun): MarketState {
  const source = run.meta?.input
  const inputs = run.items?.[0]?.inputs ?? (!spec.assets.some(s => s.required) && run.items?.length === 1 ? {} : undefined)
  if (run.app_id !== 'market:' + spec.id || run.meta?.workflow !== spec.id || !source?.assetRoles || !inputs) {
    throw new Error('这条任务缺少可复用的表单记录')
  }
  const f = editable(spec, source)
  const assets: Assets = {}
  const resolve = (keys: string[] = []) => keys.flatMap((key) => {
    const values = inputs[key]
    if (!values?.length || values.some((v) => v.kind !== 'image' || !v.url)) throw new Error('原任务的素材不完整，请重新选择素材')
    return values
  })
  for (const key of ['primary', 'model', 'auxiliary', 'reference']) {
    assets[key === 'auxiliary' ? 'aux' : key] = resolve(source.assetRoles[key])
  }
  if (isLookbook(spec, f)) {
    for (const { zone } of lookSlots(spec, f)) {
      if (source.assetRoles[zone]) assets[zone] = resolve(source.assetRoles[zone])
    }
  } else if (spec.renderer === 'wig') {
    for (const { zone } of wigReferenceSlots(spec, f)) {
      if (source.assetRoles[zone]) assets[zone] = resolve(source.assetRoles[zone])
    }
  }
  if (spec.renderer === 'story') {
    for (const key of Object.keys(source.assetRoles)) {
      if (/^(model|primary|aux)[1-6]$/.test(key)) assets[key] = resolve(source.assetRoles[key])
    }
    f.frames = defaults(spec).frames.map((base: Fields, i: number) => ({ ...base, ...f.frames?.[i] }))
  }
  if (spec.id === 'sku') {
    for (const variant of f.skuVariants) {
      assets[variant.id] = resolve(variant.assetIds)
      variant.assetIds = []
    }
    f.skuMasterAssetIds = []
    f.skuSpecs = source.skuSpecs ?? source.skuSpecifications?.join('\n') ?? ''
  }
  if (spec.renderer === 'editor' && (f.singleEditSubMode === 'batch' || outfitComparison(spec, f))) f.imageCount = 1
  return { f, assets }
}

// An explicit return from Tasks reconstructs the submitted phase, including
// the approved input image. Never re-use the old review ID or settle it again.
export function restoreMarketTask(spec: MarketFormSpec, run: FlowRun): ResumedState {
  const state: ResumedState = restoreMarketRun(spec, run)
  if (run.meta?.remake === true) state.remake = true
  if (spec.renderer === 'wig' && !isLookbook(spec, state.f) && !run.meta?.phase && run.meta?.stage === 'image' &&
      state.f.imageCount > 1) state.f.proofFirst = false
  const source = run.meta!.input
  if (Array.isArray(source.confirmed)) {
    if (source.confirmed.length !== state.f.imageCount ||
        source.confirmed.some((s: Fields) => typeof s?.visual !== 'string' || typeof s?.copy !== 'string')) {
      throw new Error('未找到完整的首图和逐屏策划')
    }
    state.f.confirmed = structuredClone(source.confirmed)
    state.f.layerCopy = source.layerCopy === true
  }
  if (run.meta?.phase === 'rest') {
    const proof = run.items[0]?.inputs.anchor_1?.[0]
    if (proof?.kind !== 'image' || !proof.url || (!state.f.confirmed && spec.renderer !== 'wig')) {
      throw new Error('未找到完整的首图和逐屏策划')
    }
    return { ...state, proof }
  }
  if (run.meta?.phase === 'first') {
    state.f.autoStitchLongImage = run.meta.stitchAfterProof === true
    if (spec.renderer === 'wig') state.f.proofFirst = true
    else if (state.f.confirmed) return { ...state, first: true }
  }
  return state
}

export function marketSessionKey(user: string, space: string, id: string, project: string, inputs: string[], reuse: string) {
  return 'creator.market.v1.' + JSON.stringify([user, space, id, project, inputs, reuse])
}

export function readMarketDraft(key: string, spec: MarketFormSpec): MarketState | null {
  try {
    const raw = key && sessionStorage.getItem(key)
    if (!raw) return null
    const { f, assets } = JSON.parse(raw)
    if (!f || !assets || !Object.values(assets).every((arr) => Array.isArray(arr) && arr.every((v: FlowValue) => v?.kind === 'image' && v.url))) return null
    return { f: editable(spec, f), assets }
  } catch { return null }
}

const DRAFT_PREFIX = 'creator.market.v1.'

function evictOldestDrafts(keepKey: string, count = 4) {
  const entries: Array<{ key: string; ts: number }> = []
  for (let i = 0; i < sessionStorage.length; i++) {
    const k = sessionStorage.key(i)
    if (!k || k === keepKey || !k.startsWith(DRAFT_PREFIX)) continue
    let ts = 0
    try { ts = Number(JSON.parse(sessionStorage.getItem(k) || '{}').ts) || 0 } catch { ts = 0 }
    entries.push({ key: k, ts })
  }
  entries.sort((a, b) => a.ts - b.ts)
  for (const item of entries.slice(0, count)) {
    sessionStorage.removeItem(item.key)
  }
  return entries.length > 0
}

export function writeMarketDraft(key: string, state: MarketState | null) {
  if (!key) return false
  try {
    if (!state) sessionStorage.removeItem(key)
    else {
      const assets = Object.fromEntries(Object.entries(state.assets).filter(([k]) =>
        ['primary', 'reference', 'aux', 'model'].includes(k) || /^(model|aux|primary)[1-6]$/.test(k) ||
        /^(?:wigAlternate|place[2-4]?|lookPose[1-4][1-6]|lookAnchor)$/.test(k) || /^wig(?:Setting|Pose|Outfit)[a-z]+[2-5]?$/.test(k) || state.f.skuVariants?.some((v: Fields) => v.id === k)))
      const temporary = Object.values(assets).some((values) =>
        values.some((v) => !v.url || /^(blob|data):/i.test(v.url)))
      if (temporary) {
        sessionStorage.removeItem(key)
        return false
      }
      const payload = JSON.stringify({ f: state.f, assets, ts: Date.now() })
      try {
        sessionStorage.setItem(key, payload)
      } catch {
        if (evictOldestDrafts(key, 6)) sessionStorage.setItem(key, payload)
        else throw new Error('quota')
      }
    }
    return true
  } catch {
    try { sessionStorage.removeItem(key) } catch { /* storage may be disabled */ }
    return false
  }
}
