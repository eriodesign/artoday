import type { FlowRun, FlowValue } from '@/api/flows'
import { defaultViralDirection, viralTalents, type ViralDirection, type ViralShot, type ViralVideoForm, type ViralVideoRef } from '@/lib/viralVideo'
import { defaultDirectEditOptions, type ViralDirectEditOptions } from '@/lib/viralDirectEdit'
import type { ViralWorkMode } from '@/lib/viralModes'
import { normalizeMediaUrl } from '@/lib/media'
import { validEvents } from './viralPerformance'
import { directorFilm } from './viralAutoEdit'

// A confirmed render has a single input slot. Only associate the earlier
// product and cast if the two runs actually share that exact reviewed frame.
export function viralPreviewId(run: FlowRun) {
  const id = run.meta?.preview_id
  if (run.app_id !== 'viral-video' || run.work_id || run.own_run === false ||
      typeof id !== 'string' || id === run.id || !/^[a-zA-Z0-9_-]+$/.test(id)) return
  if (run.meta?.viral_stage === 'render' && run.items?.[0]?.inputs?.keyframe?.[0]?.url) return id
  if (run.meta?.viral_stage === 'shot_render' && run.items?.[0]?.inputs?.frame_1?.[0]?.url) return id
}

// Use the persisted wires and the actual pack outputs, never the current
// editor, a live talent cover, a provider URL or unverified preview metadata.
export function viralRunSources(run: FlowRun, preview?: FlowRun) {
  if (run.app_id !== 'viral-video' || run.own_run === false) return
  const inputFrame = run.items?.[0]?.inputs?.keyframe?.[0]
  const shotFrame1 = run.items?.[0]?.inputs?.frame_1?.[0]
  const matchPreview = preview && preview.id === viralPreviewId(run) && preview.app_id === run.app_id &&
    !preview.work_id && preview.own_run !== false && preview.status === 'done' &&
    preview.meta?.viral_stage === 'preview' && preview.graph?.outputs?.final === 'node:keyframe' &&
    preview.items?.[0]?.final?.some(v => v.kind === 'image' && !!v.url && v.url === inputFrame?.url)
  const matchShotPreview = preview && preview.id === viralPreviewId(run) && preview.app_id === run.app_id &&
    !preview.work_id && preview.own_run !== false && preview.status === 'done' &&
    preview.meta?.viral_stage === 'shot_frames' && preview.graph?.outputs?.frame1 === 'node:frame1' &&
    preview.items?.[0]?.steps?.some(s => s.ref === 'frame1' && s.status === 'done' &&
      s.outputs?.some(v => v.kind === 'image' && !!v.url && v.url === shotFrame1?.url))
  const source = matchPreview || matchShotPreview ? preview : run
  const item = source.items?.[0]
  if (!item) return
  const nodes = source.graph?.nodes ?? []
  const wires = nodes.filter(n => ['generate_video', 'generate_image', 'analyze_video'].includes(n.tool))
    .flatMap(node => node.inputs ?? [])
  const linked = (from: string, arg: string) => wires.some(i => i.from === from && i.arg === arg)
  const slot = (key: string) => linked('slot:' + key, 'reference_images') ? item.inputs?.[key] : undefined
  const output = (ref: string, tool: string) => item.steps?.findLast(s => s.ref === ref && s.tool === tool)
  const pack = (ref: string) => {
    const step = output(ref, 'talent_pack')
    return step?.status === 'done' && linked('node:' + ref, 'reference_images') ? step.outputs : undefined
  }
  const frame = output('keyframe', 'generate_image')
  const cards: { label: string; urls: string[]; video: boolean }[] = []
  const add = (label: string, values?: FlowValue[] | null, video = false) => {
    const urls = values?.flatMap(v => v.kind === (video ? 'video' : 'image') && v.url ? [normalizeMediaUrl(v.url)] : [])
    if (urls?.length) cards.push({ label, urls, video })
  }
  if (linked('slot:ref_video', 'video') || linked('slot:ref_video', 'reference_videos') || source.meta?.viral_stage === 'shot_frames') {
    add('参考视频', item.inputs?.ref_video, true)
  }
  add('商品', [...slot('product') ?? [], ...slot('productDetail') ?? []])
  const look = output('look', 'generate_image')
  const beforeLook = output('look_before', 'generate_image')
  if (beforeLook?.status === 'done' && linked('node:look_before', 'reference_images')) add('变身前参考图', beforeLook.outputs)
  if (look?.status === 'done' && linked('node:look', 'reference_images')) add(source.meta?.viral_video?.controls?.continuity ? (beforeLook ? '盛装参考图' : '统一参考图') : '试穿定妆图', look.outputs)
  add('模特', slot('presenter') ?? pack('talent'))
  add('配角', pack('supporting'))
  add('场景', slot('scene'))
  add('服装', slot('outfit'))
  const first = run.graph?.nodes?.some(n => n.tool === 'generate_video' && n.inputs?.some(i => i.arg === 'first_frame'))
  if (first) add('首帧', inputFrame ? [inputFrame] : frame?.status === 'done' ? frame.outputs : undefined)
  if (!cards.length) return
  return { cards, firstFrame: first || source.meta?.viral_stage === 'preview' }
}

type ReviewShot = {
  start_sec: number
  end_sec: number
  sample_sec: number
  ordered_cut_sec?: number
  color?: 'visible' | 'weak' | 'unknown'
  cut_drift?: boolean
  motion_source?: number
  motion_output?: number
  motion_loss?: boolean
  motion_at_sec?: number
  score?: number
}

export const qualityAxes = {
  structure: '镜头结构', transition: '转场', camera: '运镜', motion: '画面运动',
  rhythm: '动作节奏', color: '色彩', composition: '构图',
} as const
type Similarity = { axis: keyof typeof qualityAxes; score: number }
type Seam = { at_sec: number; source_delta: number; output_delta: number; jump?: boolean }

export type ViralOutputCheck = {
  status: 'attention' | 'unverified' | 'unavailable'
  issues: string[]
  shots: ReviewShot[]
  colorChange?: { before: number; after: number }
  metrics?: Similarity[]
  worstShot?: number
  seams?: Seam[]
  source: string
  product: string
  canCheck?: boolean
}

function percentage(n: unknown): n is number {
  return typeof n === 'number' && n >= 0 && n <= 100
}

// Optional motion evidence may be unavailable for short shots. Keep usable
// color and cut checks even when there is no reliable point to compare.
function reviewShot(s: ReviewShot) {
  const { motion_source, motion_output, motion_loss, motion_at_sec, score, ...shot } = s
  const motion = percentage(motion_source) && percentage(motion_output)
  return {
    ...shot,
    ...(percentage(score) && { score }),
    ...(motion && { motion_source, motion_output }),
    ...(motion && motion_loss === true && motion_output < motion_source && { motion_loss }),
    ...(motion && typeof motion_at_sec === 'number' && motion_at_sec >= s.start_sec &&
      motion_at_sec < s.end_sec && { motion_at_sec }),
  }
}

export function viralMeasurements(report: Record<string, unknown> | null | undefined) {
  if (report?.status !== 'attention' && report?.status !== 'unverified') return
  const issues = Array.isArray(report.issues) ? report.issues.filter((v: unknown) => typeof v === 'string') : []
  const shots = report.shots
  const valid = Array.isArray(shots) && shots.every((s: ReviewShot, i) =>
    [s?.start_sec, s?.end_sec, s?.sample_sec].every(Number.isFinite) &&
    s.start_sec >= 0 && s.start_sec <= s.sample_sec && s.sample_sec < s.end_sec && s.end_sec <= 180 &&
    (!i || s.start_sec >= shots[i - 1].end_sec - .001))
  const change = report.color_change as { before_sec?: number; after_sec?: number } | undefined
  const before = change?.before_sec
  const after = change?.after_sec
  // Keep the precise sample times for seeking, even when the label is rounded.
  const jump = report.status === 'attention' && issues.includes('product_color_change') &&
    valid && shots.length && typeof before === 'number' && typeof after === 'number' &&
    before >= 0 && before < after && after - before <= .25 && after < shots.at(-1).end_sec
    ? { colorChange: { before, after } } : {}
  const measured = valid ? shots.map(reviewShot) : []
  const values = report.metrics as Record<string, unknown> | undefined
  const metrics = (Object.keys(qualityAxes) as Similarity['axis'][]).flatMap(axis => {
    const score = values?.[axis]
    return percentage(score) ? [{ axis, score }] : []
  })
  const worst = report.worst_shot
  const end = measured.at(-1)?.end_sec ?? 0
  const seams = Array.isArray(report.seams) ? report.seams.filter((s: Seam) =>
    Number.isFinite(s?.at_sec) && s.at_sec > 0 && s.at_sec < end &&
    percentage(s.source_delta) && percentage(s.output_delta)).slice(0, 120) : []
  return { status: report.status, issues, shots: measured, ...jump,
    ...(metrics.length > 0 && { metrics }),
    ...(seams.length > 0 && { seams: seams as Seam[] }),
    ...(typeof worst === 'number' && Number.isInteger(worst) && measured[worst - 1]?.score != null && { worstShot: worst }),
  } as const
}

// Match the displayed file to the latest final step. A branch's observations,
// an earlier edit or a newly selected product cannot describe this output.
export function viralOutputCheck(run: FlowRun): ViralOutputCheck | undefined {
  const item = run.items?.[0]
  if (run.status !== 'done' || run.items?.length !== 1 || !['done', 'needs_review'].includes(item.status)) return
  const step = item.steps?.findLast(s => 'node:' + s.ref === run.graph?.outputs?.final)
  if (step?.status !== 'done' || !['concat_video', 'generate_video'].includes(step.tool)) return
  const final = item.final?.find(v => v.kind === 'video' && v.url)?.url
  const rendered = step.outputs?.find(v => v.kind === 'video' && v.url)?.url ?? step.result?.url
  const sources = viralRunSources(run)
  const source = sources?.cards.find(c => c.video)?.urls[0]
  const product = sources?.cards.find(c => c.label === '商品')?.urls[0]
  if (!final || !source || !product || sources?.firstFrame || source === normalizeMediaUrl(final)) return
  const match = typeof rendered === 'string' && normalizeMediaUrl(rendered) === normalizeMediaUrl(final) &&
    (!step.result?.url || normalizeMediaUrl(step.result.url) === normalizeMediaUrl(final))
  const report = viralMeasurements(step.result?.viral_review)
  const recorded = match && report ? { ...report, source, product } : undefined
  if (recorded?.metrics) return recorded
  // Earlier follow-source runs have no post-render measurements. Only offer
  // manual navigation if their own saved plan covers the entire video.
  const meta = run.meta?.viral_video
  if (step.tool !== 'concat_video') return recorded
  const join = run.graph?.nodes?.find(n => n.ref === step.ref && n.tool === step.tool)
  const omit = step.args?.viral_omit ?? item.overrides?.[step.ref]?.viral_omit ?? join?.args?.viral_omit
  if (run.meta?.viral_stage === 'shot_render') {
    const lengths = join?.args?.viral_shot_durations
    const saved = run.meta.viral_shot_remake?.shots
    const clips = join?.inputs?.filter(i => i.arg === 'clips') ?? []
    if (run.meta.viral_shot_remake?.render_mode !== 'r2v' || meta?.controls?.styleOnly === true ||
        !Array.isArray(lengths) || !Array.isArray(saved) || !saved.every(s => Number.isFinite(s?.seconds) && s.seconds > 0) ||
        !clips.length || clips.length !== lengths.length || !lengths.every(n => Number.isFinite(n) && n > 0) ||
        Math.abs(saved.reduce((n, s) => n + s.seconds, 0) - lengths.reduce((a, b) => a + b, 0)) >= .05 ||
        !clips.every(c => run.graph?.nodes?.some(n => 'node:' + n.ref === c.from && n.tool === 'generate_video' &&
          n.inputs?.some(i => i.arg === 'reference_videos' && i.from === 'slot:ref_video')))) return recorded
    const canCheck = match && !run.work_id && omit == null && step.result?.url === final
    return { ...(recorded ?? { status: 'unavailable', issues: [], source, product, shots: [] }), canCheck }
  }
  if (meta?.controls?.followSource !== true) return recorded
  const lengths = join?.args?.viral_durations
  const saved = meta.controls.shots
  const manualClock = !!meta.controls.customShots && Array.isArray(lengths) && lengths.length > 0 &&
    lengths.every(n => Number.isFinite(n) && n > 0) && Array.isArray(saved) && saved.length > 0 && saved.length <= 120 &&
    saved.every(s => Number.isFinite(s?.seconds) && s.seconds >= .05) &&
    Math.abs(saved.reduce((n, s) => n + s.seconds, 0) - lengths.reduce((a, b) => a + b, 0)) < .05
  const canCheck = match && !run.work_id && meta.supports_r2v === true &&
    !meta.controls.styleOnly && Array.isArray(meta.controls.style) && meta.controls.style.includes('pace') &&
    Array.isArray(lengths) && (manualClock || (!meta.controls.customShots && step.result?.auto_alignment?.status !== 'manual')) &&
    omit == null
  // Only matching historical joins can be refreshed. The server requires
  // the final URL in the original join result as well as the output slot.
  if (recorded) return canCheck && step.result?.url === final ? { ...recorded, canCheck } : recorded
  let end = 0
  const shots = Array.isArray(saved) && saved.every(s => Number.isFinite(s?.seconds) && s.seconds > 0)
    ? saved.map(({ seconds }) => {
      const start = end
      end += seconds
      return { start_sec: start, end_sec: end, sample_sec: start + seconds / 2 }
    }) : []
  return { status: 'unavailable', issues: [], source, product, canCheck,
    shots: Number.isFinite(meta.duration) && Math.abs(end - meta.duration) < .05 ? shots : [] }
}

// Keep media in the ordered flow slots. Save only the active UI controls so a
// hidden wardrobe, alternate face or unused script never travels with the run.
export function viralRunMeta(form: ViralVideoForm, direct: boolean) {
  const d = form.direction
  const edit = form.workMode === 'direct_edit' ? form.directEdit : undefined
  const cast = edit && !edit.replacePerson ? [] : viralTalents(form)
  const lead = cast.find(actor => actor.role === 'presenter')
  const supporting = cast.find(actor => actor.role === 'supporting')
  return {
    model: form.model, resolution: form.resolution, duration: form.duration,
    language: form.language, aspect_ratio: form.aspectRatio, supports_r2v: direct,
    ...(form.workMode === 'direct_edit' && {
      work_mode: 'direct_edit' as ViralWorkMode,
      direct_edit: form.directEdit,
      direct_edit_prompt: form.prompt,
    }),
    source_kind: form.refVideo?.sourceKind, source_url: form.refVideo?.sourceUrl || '',
    clip_duration: form.refVideo?.duration, source_fps: form.refVideo?.fps,
    controls: d && {
      followSource: d.followSource, delivery: d.delivery, customShots: d.customShots,
      ...(d.continuity && direct && d.followSource && { continuity: true }),
      ...(d.garmentLook && direct && d.followSource && { garmentLook: true }),
      ...(d.revealShot && d.revealShot >= 2 && direct && (d.followSource || form.workMode === 'direct_edit') && {
        revealShot: d.revealShot,
        ...(d.revealTransition && { revealTransition: d.revealTransition }),
      }),
      style: d.style, styleOnly: d.styleOnly, presenter: edit && !edit.replacePerson ? 'auto' : d.presenter,
      sceneText: edit && !edit.replaceBackground ? '' : d.sceneText,
      talentName: lead?.name, supportingTalentName: supporting?.name,
      outfitText: (edit && !edit.replaceProduct) || ['none', 'hands'].includes(d.presenter) ? '' : d.outfitText,
      shots: d.customShots || d.followSource ? d.shots.map(({ seconds, camera, action, speech, accent, accentLanguage, tone, pauses, actionBeats, events }) =>
        ({ seconds, camera, action, speech, ...(accent && { accent }), ...(tone && { tone }),
          ...(events?.length && { events }),
          ...(accent && accentLanguage && { accentLanguage }),
          ...(pauses && { pauses }), ...(actionBeats && { actionBeats }) })) : undefined,
    },
  }
}

export function viralFormFromRun(run: FlowRun): ViralVideoForm | undefined {
  const input = run.items?.[0]?.inputs
  const clip = input?.ref_video?.[0]
  const meta = run.meta?.viral_video ?? {}
  const isDirectEdit = meta.work_mode === 'direct_edit' || run.meta?.viral_stage === 'direct_edit'
  if (!clip?.url || (!isDirectEdit && !input?.product?.[0]?.url)) return
  const nodes = run.graph?.nodes ?? run.nodes ?? []
  const analyze = nodes.find(n => n.tool === 'analyze_video')?.args ?? {}
  const video = nodes.find(n => n.tool === 'generate_video')?.args ?? {}
  const packs = nodes.filter(n => n.tool === 'talent_pack')
  // References identify the roles even if parallel steps finish in a different order.
  const lead = packs.find(n => n.ref === 'talent') ?? packs.find(n => n.ref !== 'supporting')
  const duration = Number(meta.controls?.followSource ? meta.duration : video.duration || meta.duration || 10)
  const image = (key: string) => {
    const obj = input[key]?.[0]
    return obj?.url ? { url: normalizeMediaUrl(obj.url), name: obj.label ?? key, width: obj.width, height: obj.height } : null
  }
  const refVideo: ViralVideoRef = {
    url: normalizeMediaUrl(clip.url), name: clip.label || 'Video', width: clip.width, height: clip.height,
    fps: meta.source_fps ?? nodes.find(n => n.ref === 'join')?.args?.fps,
    sourceKind: meta.source_kind ?? 'library', sourceUrl: meta.source_url, duration: meta.clip_duration,
    transcript: input.transcript?.[0]?.text?.replace(/^参考视频原字幕：\n/, ''),
  }
  // Rebuild time-bounded text from the persisted input wires. No private
  // transcript or full analysis report is duplicated into run metadata.
  const cues = nodes.flatMap(n => {
    if (n.tool !== 'analyze_video' || !n.args?.reference_end) return []
    const key = n.inputs?.find(i => i.arg === 'source_text')?.from.replace(/^slot:/, '')
    const text = key && input[key]?.[0]?.text
    return text ? [{ start: Number(n.args?.reference_start), end: Number(n.args?.reference_end), text }] : []
  })
  if (cues.length) refVideo.transcriptCues = cues
  const controls = meta.controls
  const direction: ViralDirection = defaultViralDirection(duration)
  if (run.meta?.viral_shot_remake) direction.shotContinuity = run.meta.viral_shot_remake.shared_first === true
  if (controls) {
    if (Array.isArray(controls.style)) direction.style = controls.style
    direction.followSource = !!controls.followSource
    if (direction.followSource && controls.garmentLook === true &&
      nodes.some(n => n.ref === 'look' && n.tool === 'generate_image')) direction.garmentLook = true
    if (direction.followSource && !direction.garmentLook && controls.continuity === true &&
      nodes.some(n => n.ref === 'look' && n.tool === 'generate_image')) direction.continuity = true
    if ((direction.followSource || isDirectEdit) && Number.isInteger(controls.revealShot) && controls.revealShot >= 2) {
      direction.revealShot = controls.revealShot
      if (typeof controls.revealTransition === 'string') direction.revealTransition = controls.revealTransition
    }
    direction.delivery = typeof controls.delivery === 'string' ? controls.delivery : ''
    direction.styleOnly = !!controls.styleOnly
    direction.sceneText = typeof controls.sceneText === 'string' ? controls.sceneText : ''
    direction.outfitText = typeof controls.outfitText === 'string' ? controls.outfitText : ''
    if (Array.isArray(controls.shots) && controls.shots.length && controls.shots.every((s: any) =>
      Number.isFinite(s?.seconds) && s.seconds > 0 && typeof s.camera === 'string' && typeof s.action === 'string' && typeof s.speech === 'string' &&
      [s.accent, s.accentLanguage, s.tone, s.pauses, s.actionBeats].every(value => value == null || typeof value === 'string'))) {
      direction.customShots = controls.customShots !== false
      direction.shots = controls.shots.map(({ events, ...shot }: ViralShot) =>
        validEvents(events, shot.seconds) ? { ...shot, events } : shot)
    }
  }
  direction.presenter = ['auto', 'talent', 'image', 'hands', 'none'].includes(controls?.presenter)
    ? controls.presenter : lead?.args?.talent_id ? 'talent' : input.presenter?.[0]?.url ? 'image' : 'auto'
  direction.productDetail = image('productDetail')
  direction.scene = image('scene')
  if (['hands', 'none'].includes(direction.presenter)) direction.outfitText = ''
  else direction.outfit = image('outfit')
  if (direction.presenter === 'image') direction.portrait = image('presenter')
  const talentId = direction.presenter === 'talent' ? lead?.args?.talent_id : undefined
  const supportingTalentId = talentId || (direction.presenter === 'image' && direction.portrait?.url) ? packs.find(n => n.ref === 'supporting')?.args?.talent_id : undefined
  const directEdit: ViralDirectEditOptions | undefined = isDirectEdit
    ? {
        ...defaultDirectEditOptions(),
        ...(meta.direct_edit && typeof meta.direct_edit === 'object' ? meta.direct_edit : {}),
      }
    : undefined
  return {
    refVideo, direction, duration, product: image('product'),
    prompt: isDirectEdit ? (typeof meta.direct_edit_prompt === 'string' ? meta.direct_edit_prompt : '') : (analyze.brief ?? ''),
    ...(isDirectEdit && { workMode: 'direct_edit' as ViralWorkMode, directEdit }),
    talentId, talentName: talentId ? controls?.talentName : undefined,
    supportingTalentId, supportingTalentName: supportingTalentId ? controls?.supportingTalentName : undefined,
    resolution: video.resolution || meta.resolution || '720p', model: video.model || meta.model || '',
    language: analyze.language || meta.language || 'en', aspectRatio: video.aspect_ratio || meta.aspect_ratio || '9:16',
  }
}

// A rendered clip may combine several scripted shots. Offer the original
// plan for another take, without guessing timing from the rendered clip.
export function viralReviewPlan(run: FlowRun) {
  const form = viralFormFromRun(run)
  if (!form?.direction) return []
  if (form.direction.followSource) return form.direction.shots
  const saved = form.direction.customShots ? form.direction.shots : []
  const report = run.items?.[0]?.steps?.find(step => step.tool === 'analyze_video')?.result?.blueprint?.shots
  if (!Array.isArray(report) || !report.length || report.length > form.duration) return saved
  const plan: ViralDirection['shots'] = []
  let start = 0
  for (const [i, entry] of report.entries()) {
    const match = /^(\d+)\s*[-–]\s*(\d+)s?$/.exec(String(entry?.time ?? '').trim())
    if (!match || Number(match[1]) !== start || Number(match[2]) <= start) return saved
    const seconds = Number(match[2]) - start
    const original = saved[i]
    if (saved.length && seconds !== original?.seconds) return saved
    const action = typeof entry.action === 'string' ? entry.action.trim().slice(0, 300) : ''
    plan.push({ ...original, seconds, camera: original?.camera || 'auto', action: original?.action || action, speech: original?.speech || '' })
    start += seconds
  }
  return start === form.duration && (!saved.length || saved.length === plan.length) ? plan : saved
}

// A rerun can reuse the graph while producing a different file. Only the
// measurements on the actual final step describe the downloadable movie.
export function directorOutcome(run: FlowRun) {
  const film = directorFilm(run)
  if (!film) return
  const { item, clips, report, autoEdit } = film
  const checks = viralMeasurements(film.review)
  const compared = Array.isArray(report.candidates) && report.candidates.length <= 5 &&
    ['original', 'motion', 'gesture', 'cuts', 'reframe', 'hybrid'].includes(report.selected) &&
    report.candidates.some((a: { method?: unknown }) => a?.method === report.selected)
  if (!autoEdit && (!checks?.shots.length || !compared)) return
  const links = clips.filter(i => item.steps?.some(s =>
    i.from === 'node:' + s.ref && s.tool === 'generate_video' && s.status === 'done' &&
    s.result?.continuation?.from && Number.isFinite(s.result.continuation.at))).length
  const issues = checks?.issues ?? []
  const speechWarning = issues.includes('speech_repeat') ? '部分口播仍有重复'
    : issues.includes('speech_missing') ? '部分台词未在成片中听到'
    : issues.includes('speech_extra') ? '实录口播可能多出未计划的内容'
    : issues.includes('speech_unverified') || autoEdit?.speech === 'unavailable' ? '口播核对证据不足'
    : autoEdit?.speech === 'attention' ? '口播与台词仍有差异' : undefined
  const actionWarning = issues.includes('action_missing') || autoEdit?.missing ? '部分动作未在成片中找到'
    : issues.includes('action_different') || autoEdit?.different ? '部分动作与原片仍有差异'
    : issues.includes('action_drift') || autoEdit?.drift ? '部分动作时机与原片有偏差'
    : issues.includes('action_unverified') || autoEdit?.unclear ? '动作核对证据不足' : undefined
  const visualWarning = issues.includes('blank_frames') ? '部分画面可能为空白'
    : issues.includes('seam_jump') ? '部分画面衔接仍有跳变'
    : issues.some(i => i.startsWith('product_color')) ? '商品颜色可能与参考图有差异'
    : issues.includes('cut_drift') || issues.includes('cut_count') ? '部分切镜与原片仍有差异'
    : issues.includes('motion_loss') ? '部分动作幅度仍小于原片'
    : issues.includes('wind_missing') || issues.includes('opposite_motion') ? '部分动作与原片仍有差异'
    : undefined
  const incomplete = report.incomplete || !checks?.shots.length || !compared || (report.auto_edit != null && !autoEdit)
  const warning = issues.includes('blank_frames') ? visualWarning : speechWarning ?? actionWarning ?? visualWarning ??
    (incomplete || issues.length ? '部分检查未完成，已保留可播放版本' : undefined)
  return {
    method: compared ? String(report.selected) : '', versions: compared ? report.candidates.length : 0,
    links, shots: checks?.shots.length ?? 0,
    ...(autoEdit && { autoEdit, speechWarning, actionWarning, visualWarning }),
    retake: String(report.retake ?? ''), warning,
  }
}
