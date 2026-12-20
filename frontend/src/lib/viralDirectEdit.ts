import type { FlowValue } from '@/api/flows'
import { callPrice } from './cost'
import { compileRecipe, type ServerGraph } from './flowGraph'
import { videoCaps } from './modelCaps'
import { billableUsd, type ModelOption } from './models'
import type { Recipe, RecipeInput, RecipeNode } from './recipes'
import { viralImageLimit, viralTalents } from './viralDirection'
import { pauseWindows } from './viralPerformance'
import { fitSourceShots, toSeconds } from './viralTiming'
import type { CompiledViralVideo, ViralProductImage, ViralVideoForm } from './viralVideo'
import { isCdnUrl } from '@/lib/cdn'

export type DirectEditAudioMode = 'source' | 'generated' | 'mute'

export interface ViralDirectEditOptions {
  replaceProduct: boolean
  replacePerson: boolean
  replaceBackground: boolean
  cleanSourceDetails: boolean
  audioMode: DirectEditAudioMode
}

export interface DirectEditSegment {
  start: number
  end: number
  length: number
  duration: number
  /** Start boundary falls inside a continuous take (not a strong native cut), so segment N should chain from segment N-1's tail frame. */
  handoff?: boolean
}

export interface DirectEditRefItem {
  index: number
  from: string
  role: 'product' | 'scene' | 'outfit' | 'presenter' | 'supporting'
  label: string
}

export interface DirectEditCostBreakdown {
  talentUsd: number
  videoUsd: number
  totalUsd: number
  refVideoBilledSec: number
  segmentCount: number
  billedDuration: number
}

export function defaultDirectEditOptions(form?: Partial<ViralVideoForm>): ViralDirectEditOptions {
  const hasPerson = !!form?.talentId || (form?.direction?.presenter === 'image' && !!form?.direction?.portrait?.url)
  const hasBg = !!form?.direction?.scene?.url || !!form?.direction?.sceneText?.trim()
  return {
    replaceProduct: !!(form?.product?.url || form?.direction?.outfit?.url || form?.direction?.outfitText?.trim()),
    replacePerson: hasPerson,
    replaceBackground: hasBg,
    cleanSourceDetails: false,
    audioMode: 'source',
  }
}

function imageIdentity(url: string) {
  const value = url.trim().split('#')[0]
  return isCdnUrl(value) || /^\/storage\//i.test(value) ? value.split('?')[0] : value
}

/**
 * Maximum seconds per direct edit for the selected model, typically 15 seconds or 10 for some models such
 * as Kling.
 */
export function directEditMaxSegmentSeconds(model?: ModelOption): number {
  const durations = videoCaps(model).durations
  if (!durations.length) return 15
  return Math.min(15, model?.maxReferenceVideoSeconds || 15, Math.max(...durations))
}

/**
 * Keep direct edits within a single clip when possible, allowing 0.15 s tolerance. Otherwise use the
 * fewest clips. Prefer transformations or hard cuts for parallel work. Mark weak cuts and continuous
 * shots for a frame handoff.
 */
export function directEditSegments(form: ViralVideoForm, model?: ModelOption): DirectEditSegment[] {
  const total = toSeconds((form.refVideo?.duration ?? 0) * 1000)
  if (!Number.isFinite(total) || total < 2 || total > 120) return []
  const durations = videoCaps(model).durations
  if (!durations.length) return []
  const maxDur = Math.max(...durations)
  const limit = Math.min(15, model?.maxReferenceVideoSeconds || 15, maxDur)
  // Match VideoReferenceWindow and checkViralShotJoin. AAC padding on a nominal
  // 15 s upload must not add a second generation or force a join.
  const tolerance = 0.15
  if (total <= limit + tolerance) {
    const billed = durations.find((d) => d + tolerance >= total) ?? maxDur
    return [{ start: 0, end: total, length: total, duration: billed }]
  }

  const totalMs = Math.round(total * 1000)
  const limitMs = limit * 1000
  const minMs = 2000
  const count = Math.ceil(totalMs / limitMs)
  if (count > 8 || totalMs < count * minMs) return []

  type Boundary = { atMs: number; isReveal: boolean; strong: boolean; weak: boolean; score: number }
  const boundaries: Boundary[] = []
  const pauses: number[] = []
  const rawShots = form.direction?.shots?.length ? fitSourceShots(form.direction.shots, total) : []
  let cursorMs = 0
  for (let j = 0; j < rawShots.length; j++) {
    const shot = rawShots[j]
    const shotMs = Math.round(shot.seconds * 1000)
    if (j > 0) {
      const cut = shot.sourceCut
      const isReveal = form.direction?.revealShot === j + 1
      const isTransition = !!cut?.transition_in && cut.transition_in !== 'cut'
      const score = isReveal ? 2 : isTransition ? 1.5 : (cut?.boundary_score ?? 0.5)
      const strong = isReveal || isTransition || (cut?.transition_in === 'cut' && (cut.boundary_score ?? 1) >= 0.7)
      const weak = !strong && !!cut
      if (strong || weak) {
        boundaries.push({ atMs: cursorMs, isReveal, strong, weak, score })
      }
    }
    for (const gap of pauseWindows(shot)) {
      pauses.push(cursorMs + Math.round((gap.start + gap.end) * 500))
    }
    cursorMs += shotMs
  }

  const picks: Array<{ atMs: number; handoff: boolean }> = []
  let startMs = 0
  for (let i = 1; i < count; i++) {
    const remSegs = count - i
    const earliest = Math.max(startMs + minMs, totalMs - remSegs * limitMs)
    const latest = Math.min(startMs + limitMs, totalMs - remSegs * minMs)
    const balanced = startMs + Math.round((totalMs - startMs) / (remSegs + 1))
    const inWindow = boundaries.filter((b) => b.atMs >= earliest && b.atMs <= latest)
    const byClosest = (a: Boundary, b: Boundary) =>
      Math.abs(a.atMs - balanced) - Math.abs(b.atMs - balanced) || b.score - a.score

    const reveal = inWindow.find((b) => b.isReveal)
    const strong = inWindow.filter((b) => b.strong).sort(byClosest)[0]
    const weak = inWindow.filter((b) => b.weak).sort(byClosest)[0]

    let chosenMs: number
    let handoff: boolean
    if (reveal) {
      chosenMs = reveal.atMs
      handoff = false
    } else if (strong) {
      chosenMs = strong.atMs
      handoff = false
    } else if (weak) {
      chosenMs = weak.atMs
      handoff = true
    } else {
      const pause = pauses
        .filter((p) => p >= earliest && p <= latest && Math.abs(p - balanced) <= 1500)
        .sort((a, b) => Math.abs(a - balanced) - Math.abs(b - balanced))[0]
      chosenMs = pause ?? Math.max(earliest, Math.min(latest, balanced))
      handoff = true
    }
    picks.push({ atMs: chosenMs, handoff })
    startMs = chosenMs
  }

  const edges = [0, ...picks.map((p) => p.atMs), totalMs]
  return edges.slice(1).map((endMs, idx) => {
    const prevMs = edges[idx]
    const segMs = endMs - prevMs
    const length = toSeconds(segMs)
    const billed = durations.find((d) => d * 1000 >= segMs) ?? maxDur
    const handoff = idx > 0 ? picks[idx - 1].handoff : false
    return {
      start: toSeconds(prevMs),
      end: toSeconds(endMs),
      length,
      duration: billed,
      ...(handoff ? { handoff: true } : {}),
    }
  })
}

/**
 * Return boundaries that need the previous final frame only when continuity requires it and a reference
 * slot is available.
 */
export function directEditHandoffs(
  form: ViralVideoForm,
  opts: ViralDirectEditOptions,
  model?: ModelOption,
): number[] {
  if (!model?.referenceImageLimit) return []
  const { refs } = directEditReferences(form, opts)
  if (refs.length >= viralImageLimit(model)) return []
  return directEditSegments(form, model)
    .slice(1)
    .filter((seg) => seg.handoff)
    .map((seg) => seg.start)
}

interface DirectEditImageSlot {
  key: 'product' | 'productDetail' | 'scene' | 'outfit' | 'presenter'
  role: 'product' | 'scene' | 'outfit' | 'presenter'
  label: string
  image: ViralProductImage
}

/** Collect direct editing references and talent packs in stable numbering order. */
export function directEditReferences(form: ViralVideoForm, opts: ViralDirectEditOptions) {
  const slots: DirectEditImageSlot[] = []
  const d = form.direction
  if (opts.replaceProduct && form.product?.url) {
    slots.push({ key: 'product', role: 'product', label: '产品图', image: form.product })
    if (d?.productDetail?.url) {
      slots.push({ key: 'productDetail', role: 'product', label: '商品细节图', image: d.productDetail })
    }
  }
  if (opts.replaceBackground && d?.scene?.url) {
    slots.push({ key: 'scene', role: 'scene', label: '场景图', image: d.scene })
  }
  if (opts.replaceProduct && d?.outfit?.url && !['hands', 'none'].includes(d.presenter)) {
    slots.push({ key: 'outfit', role: 'outfit', label: '服装图', image: d.outfit })
  }
  if (opts.replacePerson && d?.presenter === 'image' && d.portrait?.url) {
    slots.push({ key: 'presenter', role: 'presenter', label: '模特参考图', image: d.portrait })
  }
  const talents = opts.replacePerson ? viralTalents(form) : []
  const refs: DirectEditRefItem[] = [
    ...slots.map((s, idx) => ({ index: idx + 1, from: 'in:' + s.key, role: s.role, label: s.label })),
    ...talents.map((t, idx) => ({
      index: slots.length + idx + 1,
      from: 'op:' + t.ref,
      role: t.role,
      label: t.role === 'supporting' ? '出镜配角' : '出镜角色',
    })),
  ]
  return { slots, talents, refs }
}

export const missingEdit = '请至少上传要替换的素材（商品、模特或场景）或输入修改指令'

/** Accept face-only edits, background changes and plain instructions without requiring a product photo. */
export function directEditError(form: ViralVideoForm, opts: ViralDirectEditOptions, model?: ModelOption): string {
  if (!form.refVideo?.url) return '请先选择一条参考视频'
  if (!model) return '请选择视频模型'
  if (!model.maxReferenceVideos) return '原片复刻需要支持参考视频的模型，请从可用列表中选择'
  if (!form.refVideo.duration) return '无法读取原片时长，请重新分析'
  if (form.refVideo.duration < 2) {
    return '原片复刻至少需要 2 秒参考视频，请调整片段'
  }
  if (form.refVideo.duration > 120) {
    return '原片复刻支持 2 至 120 秒的原片，请先裁剪片段'
  }
  const segs = directEditSegments(form, model)
  if (!segs.length) return '原片复刻支持 2 至 120 秒的原片，请先裁剪片段'

  const { slots, refs } = directEditReferences(form, opts)
  if (new Set(slots.map((s) => imageIdentity(s.image.url))).size !== slots.length) {
    return '不同用途请使用不同的参考图'
  }
  if (refs.length > viralImageLimit(model)) {
    return '参考图超出模型上限，请更换模型或减少参考图'
  }

  const hasTextReplace = !!form.prompt.trim()
    || (opts.replaceBackground && !!form.direction?.sceneText?.trim())
    || (opts.replaceProduct && !!form.direction?.outfitText?.trim())
  if (!refs.length && !hasTextReplace && !opts.cleanSourceDetails) {
    return missingEdit
  }
  return ''
}

function revealTimestampSec(form: ViralVideoForm): { at: number; transition: string } | undefined {
  const d = form.direction
  if (!d?.revealShot || d.revealShot < 2 || !d.shots?.length || d.revealShot > d.shots.length) return undefined
  const target = d.shots[d.revealShot - 1]
  const at = target?.sourceCut?.start ?? d.shots.slice(0, d.revealShot - 1).reduce((s, sh) => s + sh.seconds, 0)
  if (!Number.isFinite(at) || at <= 0) return undefined
  const tr = d.revealTransition || ''
  const label = tr === 'flash' || tr === 'fade_white'
    ? 'bright white flash transformation transition'
    : tr === 'fade_black'
      ? 'fade-to-black transformation transition'
      : 'transformation transition'
  return { at: +at.toFixed(1), transition: label }
}

/**
 * Describe only the requested replacements and their numbered references. Preserve the camera, action,
 * timing and transitions.
 */
export function buildDirectEditPrompt(
  form: ViralVideoForm,
  opts: ViralDirectEditOptions,
  segment: DirectEditSegment,
  model?: ModelOption,
): string {
  const minimax = !!model && /minimax/i.test(`${model.code} ${model.id}`)
  const V = minimax ? 'reference video 1' : '@Video 1'
  const tag = (idx: number) => (minimax ? `reference image ${idx}` : `@Image ${idx}`)
  const tagList = (items: DirectEditRefItem[]) => items.map((i) => tag(i.index)).join(' and ')

  const { refs } = directEditReferences(form, opts)
  const productRefs = refs.filter((r) => r.role === 'product')
  const presenterRefs = refs.filter((r) => r.role === 'presenter')
  const supportingRefs = refs.filter((r) => r.role === 'supporting')
  const sceneRefs = refs.filter((r) => r.role === 'scene')
  const outfitRefs = refs.filter((r) => r.role === 'outfit')
  const d = form.direction
  const reveal = revealTimestampSec(form)
  const localReveal = reveal ? +(reveal.at - segment.start).toFixed(1) : undefined
  const segState: 'none' | 'before' | 'spans' | 'after' = !reveal
    ? 'none'
    : segment.end <= reveal.at + 0.05
      ? 'before'
      : segment.start >= reveal.at - 0.05
        ? 'after'
        : 'spans'

  const preserved = [
    'exact camera angle and movement',
    !opts.replaceBackground && !form.prompt.trim() ? 'original room/background environment and lighting' : 'natural lighting coherence',
    'body poses, gestures, expressions, pacing',
    segState === 'spans' && reveal ? `the ${reveal.transition} around ${localReveal}s` : 'all original cuts and transitions',
  ].filter(Boolean).join(', ')

  const edits: string[] = []
  let step = 1

  if (opts.replacePerson && (presenterRefs.length || supportingRefs.length)) {
    const parts: string[] = []
    if (presenterRefs.length) {
      parts.push(`Throughout the entire clip, replace the lead person's face, identity, and hair with the adult presenter in ${tagList(presenterRefs)}`)
    }
    if (supportingRefs.length) {
      parts.push(`replace the counterpart with the supporting actor in ${tagList(supportingRefs)}`)
    }
    if (opts.replaceProduct && (segState === 'before' || segState === 'spans')) {
      const span = segState === 'spans' ? `during the first half before the transition (0-${localReveal}s), ` : ''
      parts.push(`${span}preserve the original pre-transition makeup and wardrobe until the reveal`)
    }
    edits.push(`(${step++}) ${parts.join('; ')}.`)
  }

  if (opts.replaceProduct && productRefs.length) {
    const pTag = tagList(productRefs)
    if (segState === 'before') {
      edits.push(`(${step++}) Do NOT show or introduce ${pTag} yet in this pre-transformation segment; keep the original pre-transition styling from ${V}.`)
    } else if (segState === 'spans' && reveal) {
      edits.push(`(${step++}) ONLY after the ${reveal.transition} (from ${localReveal}s onward), replace the original featured outfit/product with the exact item and accessories from ${pTag}, reproducing every silhouette, color, fabric texture, pattern, and detail faithfully. Do not introduce ${pTag} before ${localReveal}s.`)
    } else {
      edits.push(`(${step++}) Replace the featured product/outfit in ${V} with the exact product and accessories from ${pTag}, reproducing every silhouette, color, material, pattern, and visible detail faithfully.`)
    }
  }

  if (opts.replaceProduct && segState !== 'before' && (outfitRefs.length || d?.outfitText?.trim())) {
    const outfitDesc = [
      outfitRefs.length ? `match the wardrobe in ${tagList(outfitRefs)}` : '',
      d?.outfitText?.trim() ? d.outfitText.trim() : '',
    ].filter(Boolean).join('; ')
    const timing = segState === 'spans' ? ` only from ${localReveal}s onward` : ''
    edits.push(`(${step++}) Wardrobe styling${timing}: ${outfitDesc}.`)
  }

  if (opts.replaceBackground && (sceneRefs.length || d?.sceneText?.trim())) {
    const bgDesc = [
      sceneRefs.length ? `replace the background setting with the environment in ${tagList(sceneRefs)}` : '',
      d?.sceneText?.trim() ? `setting description: ${d.sceneText.trim()}` : '',
    ].filter(Boolean).join('; ')
    edits.push(`(${step++}) Background replacement: ${bgDesc}, matching perspective and lighting naturally to the subject.`)
  }

  if (form.prompt.trim()) {
    edits.push(`(${step++}) Additional edit instruction: ${form.prompt.trim()}.`)
  }

  const cleanup = opts.cleanSourceDetails
    ? 'Keep natural bare hands without leftover source gloves, remove unwanted source cartoon prints, logos, or props that conflict with the replacements.'
    : ''
  const audioRule = opts.audioMode === 'generated'
    ? `Generate natural synchronized audio. Use ${form.language || 'en'} for any speech. No text overlays or watermarks.`
    : 'Preserve the original mouth movements and speech timing. Do not add dialogue, text overlays or watermarks.'

  const header = `Directly edit ${V}. Preserve the ${preserved}.`
  const body = edits.length
    ? `Apply ONLY ${edits.length === 1 ? 'this replacement' : `these ${edits.length} replacements`}: ${edits.join(' ')}`
    : ''
  return [header, body, cleanup, `Keep everything else identical to ${V}.`, audioRule].filter(Boolean).join(' ')
}

export function estimateDirectEditCost(
  form: ViralVideoForm,
  opts: ViralDirectEditOptions,
  model: ModelOption | undefined,
  models: ModelOption[],
): DirectEditCostBreakdown {
  const segs = directEditSegments(form, model)
  const caps = videoCaps(model)
  const resolution = caps.resolutions.includes(form.resolution) ? form.resolution : caps.resolutions[0] || form.resolution
  const { talents } = directEditReferences(form, opts)
  const vision = billableUsd(callPrice('vision', undefined, models))
  const talentUsd = talents.length * vision
  const calls = segs.map((seg) => ({
    duration: seg.duration,
    refSec: model?.billReferenceVideo ? Math.min(15, Math.ceil(seg.length)) : 0,
  }))
  const videoUsd = calls.reduce(
    (sum, c) => sum + billableUsd(callPrice('video', model?.code || form.model, models, resolution, c.duration, 0, c.refSec)),
    0,
  )
  return {
    talentUsd,
    videoUsd,
    totalUsd: Math.round((talentUsd + videoUsd) * 1e6) / 1e6,
    refVideoBilledSec: calls.reduce((sum, c) => sum + c.refSec, 0),
    segmentCount: segs.length,
    billedDuration: segs.reduce((sum, s) => sum + s.duration, 0),
  }
}

/**
 * Compile the reference and replacements to one or more native video edits, followed by local trimming
 * and original audio assembly at no credit cost.
 */
export function compileDirectEditVideo(
  form: ViralVideoForm,
  opts: ViralDirectEditOptions,
  model?: ModelOption,
): CompiledViralVideo {
  const err = directEditError(form, opts, model)
  if (err || !form.refVideo || !model) throw new Error(err || '无法构建原片复刻任务')
  const segments = directEditSegments(form, model)
  const { slots, talents, refs } = directEditReferences(form, opts)

  const inputs: RecipeInput[] = [
    { key: 'ref_video', label: '参考视频', kind: 'video' },
    ...slots.map(({ key, label }) => ({ key, label, kind: 'image' as const })),
  ]
  const nodes: RecipeNode[] = talents.map(({ ref, id }, i) => ({
    ref,
    name: ref === 'supporting' ? '出镜配角' : '出镜角色',
    tool: 'talent_pack',
    args: { talent_id: id, max_views: 1 },
    dx: 0,
    dy: -420 * (i + 1),
    links: [],
  }))

  const clipLinks = segments.map((seg, i) => {
    const n = i + 1
    const ref = 'edit' + n
    const prompt = buildDirectEditPrompt(form, opts, seg, model)
    nodes.push({
      ref,
      name: segments.length > 1 ? `原片复刻 · ${n}` : '原片复刻',
      tool: 'generate_video',
      args: {
        prompt,
        model: model.code,
        duration: seg.duration,
        resolution: form.resolution || videoCaps(model).resolutions[0] || '720p',
        aspect_ratio: form.aspectRatio || '9:16',
        generate_audio: opts.audioMode === 'generated',
        raw: true,
        reference_start: seg.start,
        reference_end: seg.end,
        reference_video_seconds: Math.min(15, Math.ceil(seg.length)),
      },
      dx: 640,
      dy: i * 480,
      links: [
        { port: 'ref_videos', from: 'in:ref_video' },
        ...refs.map(({ from }) => ({ port: 'refs', from })),
      ],
    })
    return { port: 'clips', from: 'op:' + ref }
  })

  const fps = form.refVideo.fps === 24 || form.refVideo.fps === 25 ? form.refVideo.fps : 30
  const handoffs = directEditHandoffs(form, opts, model)
  const joinLinks = opts.audioMode === 'source'
    ? [...clipLinks, { port: 'soundtrack', from: 'in:ref_video' }]
    : clipLinks
  nodes.push({
    ref: 'join',
    name: '成片',
    tool: 'concat_video',
    args: {
      fps,
      viral_shot_durations: segments.map((s) => s.length),
      ...(handoffs.length ? { viral_continuous_at: handoffs } : {}),
      audio_mode: opts.audioMode,
    },
    dx: 1320,
    dy: Math.max(0, (segments.length - 1) * 240),
    links: joinLinks,
  })

  const recipe: Recipe = {
    id: 'viral-video-direct-edit',
    name: '原片复刻',
    desc: '在原片像素、机位与转场上直接定点替换人物、商品或背景，并保留原片节奏与音轨。',
    category: '视频',
    builtin: true,
    inputs,
    nodes,
  }
  const graph: ServerGraph = compileRecipe(recipe, { outputs: { final: 'node:join' } })
  const bindings: Record<string, FlowValue[]> = {
    ref_video: [{
      kind: 'video',
      url: form.refVideo.url,
      width: form.refVideo.width,
      height: form.refVideo.height,
      label: form.refVideo.name,
    }],
  }
  for (const { key, image, label } of slots) {
    bindings[key] = [{
      kind: 'image',
      url: image.url,
      width: image.width,
      height: image.height,
      label: image.name || label,
    }]
  }
  return { recipe, graph, bindings, supportsR2V: true }
}
