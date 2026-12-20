import { viralSegments, toSeconds } from './viralTiming'
import { performancePrompt, validPerformance, type PerformanceEdits, type ReferenceCues } from './viralPerformance'
import type { ShotReport } from '@/api/videoAnalysis'
import type { ModelOption } from '@/lib/models'
import type { ViralProductImage, ViralVideoForm } from '@/lib/viralVideo'
import { isCdnUrl } from '@/lib/cdn'

const STYLE = {
  hook: 'opening hook structure',
  pace: 'cut timing and rhythm',
  camera: 'framing and camera movement',
  action: 'product demonstration choreography',
  lighting: 'lighting and color palette',
}

const CAMERA: Record<string, string> = {
  auto: '',
  close: 'Close-up',
  medium: 'Medium shot',
  wide: 'Wide shot',
  push: 'Slow push-in',
  follow: 'Tracking shot',
  overhead: 'Top-down view',
  whip_pan: 'Whip pan',
  orbit: 'Orbit camera',
  handheld: 'Handheld camera',
}

export interface ViralShot extends PerformanceEdits {
  seconds: number
  camera: string
  action: string
  speech: string
  shotType?: string
  framing?: string
  framePrompt?: string
  motionPrompt?: string
  productState?: 'before' | 'featured'
  // Local seek point only. Never serialize a source report into flow metadata.
  sourceCut?: Pick<ShotReport, 'start' | 'end'> & Partial<Pick<ShotReport, 'transition_in' | 'boundary_score' | 'transition'>>
  cues?: ReferenceCues
  fragmentOffset?: number
  fragmentWindows?: Array<{ start: number; end: number }>
}

export interface ViralDirection {
  director?: boolean
  style: Array<keyof typeof STYLE>
  styleOnly?: boolean
  followSource?: boolean
  garmentLook?: boolean
  continuity?: boolean
  shotContinuity?: boolean
  /** 1-based shot index (>= 2) where a before-and-after reveal transitions into the featured product/glam look. */
  revealShot?: number
  /** Measured or selected transition kind at the reveal cut ("flash" | "fade_white" | "fade_black" | "cut"). */
  revealTransition?: string
  delivery?: string
  presenter: 'auto' | 'talent' | 'image' | 'hands' | 'none'
  productDetail?: ViralProductImage | null
  portrait: ViralProductImage | null
  scene: ViralProductImage | null
  outfit: ViralProductImage | null
  sceneText: string
  outfitText: string
  customShots: boolean
  shots: ViralShot[]
}

const wholeSeconds = (duration: number) => Number.isFinite(duration) ? Math.max(1, Math.min(15, Math.round(duration))) : 1

function emptyShot(seconds: number, camera = 'auto'): ViralShot {
  return { seconds, camera, action: '', speech: '' }
}

export function defaultViralDirection(duration: number): ViralDirection {
  return {
    style: ['hook', 'pace', 'camera', 'action'],
    styleOnly: false,
    presenter: 'auto',
    portrait: null,
    scene: null,
    outfit: null,
    sceneText: '',
    outfitText: '',
    customShots: false,
    shots: [emptyShot(wholeSeconds(duration))],
  }
}

type MeasuredShot = Pick<ShotReport, 'start' | 'end'> & Partial<ShotReport> & { camera_hint?: string }
const transitions = new Set(['fade', 'dissolve', 'wipe', 'zoom', 'whip', 'spin'])

function measuredCamera(shot: MeasuredShot) {
  // Motion events can be animated text or a moving subject. Only import a
  // matching camera hint. The analyzer defaults to static for unknown motion.
  const hint = shot.camera_hint || (shot.transition_in === 'zoom' ? 'push_in' : '')
  if (hint === 'push_in') return 'push'
  if (hint === 'tracking') return 'follow'
  return Object.hasOwn(CAMERA, hint) ? hint : 'auto'
}

// Each report describes the transition INTO that shot. Only use its start,
// so a gap in a partial report doesn't create an extra cut at the other end.
export function measuredViralShots(shots: MeasuredShot[], duration: number, followSource = false): ViralShot[] {
  const valid = shots.filter(s => s && Number.isFinite(s.start) && Number.isFinite(s.end) && s.start >= 0 && s.end > s.start)
    .sort((a, b) => a.start - b.start)
  if (!valid.length || !Number.isFinite(duration)) return []
  if (followSource) {
    const ms = Math.round(duration * 1000)
    const timeline = new Map([[0, valid[0]]])
    for (const shot of valid.slice(1)) {
      const start = Math.round(shot.start * 1000)
      if (start > 0 && start < ms) timeline.set(start, shot)
    }
    return [...timeline].map(([start, shot], i, all) => ({
      ...emptyShot(toSeconds((all[i + 1]?.[0] ?? ms) - start), measuredCamera(shot)),
      sourceCut: shot,
    }))
  }
  const target = wholeSeconds(duration)
  const sourceEnd = valid.reduce((last, shot) => Math.max(last, shot.end), 0)

  // Rank collisions by cut confidence, distinct transitions and how closely
  // the measured position fits a whole second. Preserve the original timestamps.
  const candidates = valid.slice(1).map(shot => {
    const time = shot.start / sourceEnd * target
    const second = Math.round(time)
    const effect = transitions.has(shot.transition_in ?? '')
    const score = Number.isFinite(shot.boundary_score) ? Math.max(0, Math.min(1, shot.boundary_score!)) : 0.5
    const weight = score + (effect ? 0.5 : 0) - 0.3 * Math.abs(second - time)
    // The analyzer considers a cut clean at 0.35. Weaker cuts need more room.
    const spacing = !effect && score < 0.35 ? 1.25 : 0.75
    return { shot, time, second, weight, spacing }
  }).sort((a, b) => b.weight - a.weight || a.time - b.time)
  const kept: typeof candidates = []
  for (const cut of candidates) {
    if (cut.second <= 0 || cut.second >= target) continue
    if (kept.some(other => other.second === cut.second || Math.abs(other.time - cut.time) < cut.spacing)) continue
    kept.push(cut)
  }
  const timeline = [{ shot: valid[0], second: 0 }, ...kept.sort((a, b) => a.second - b.second)]
  return timeline.map(({ shot, second }, i) => ({
    ...emptyShot((timeline[i + 1]?.second ?? target) - second, measuredCamera(shot)),
    sourceCut: shot,
  }))
}

// Apportion whole seconds by remaining deficit. If the shorter model cannot fit
// all shots, keep every shot and let the editor flag the mismatch before submit.
export function resizeViralShots(shots: ViralShot[], duration: number): ViralShot[] {
  if (!shots.length) return []
  const target = Math.max(shots.length, wholeSeconds(duration))
  const weights = shots.map(({ seconds }) => Number.isFinite(seconds) && seconds > 0 ? seconds : 1)
  const total = weights.reduce((sum, v) => sum + v, 0)
  const desired = weights.map(weight => weight * target / total)
  const seconds = weights.map(() => 1)
  for (let left = target - shots.length; left > 0; left--) {
    const next = desired.reduce((best, value, i) => value - seconds[i] > desired[best] - seconds[best] ? i : best, 0)
    seconds[next]++
  }
  return shots.map((shot, i) => ({ ...shot, seconds: seconds[i] }))
}

function showsOutfit(d: ViralDirection) {
  return d.presenter !== 'hands' && d.presenter !== 'none'
}

export function usesViralReferenceVideo(form: ViralVideoForm, model?: ModelOption) {
  return !form.direction?.styleOnly && (model?.maxReferenceVideos ?? 0) > 0
}

// Mirrors agent.MaxVideoSources. Do not infer extra talent views from an unknown cap.
export const VIRAL_REFERENCE_LIMIT = 16

export function viralImageLimit(model?: ModelOption) {
  return Math.min(VIRAL_REFERENCE_LIMIT, model?.referenceImageLimit ?? (model?.maxRefs || VIRAL_REFERENCE_LIMIT))
}

interface ViralTalent {
  ref: 'talent' | 'supporting'
  role: 'presenter' | 'supporting'
  id: string
  name?: string
}

export function viralTalents(form: ViralVideoForm): ViralTalent[] {
  const presenter = form.direction?.presenter
  const cast: ViralTalent[] = []
  if (form.talentId && (!presenter || presenter === 'talent')) {
    cast.push({ ref: 'talent', role: 'presenter', id: form.talentId, name: form.talentName })
  }
  // An uploaded lead already occupies the presenter slot. Only library
  // actors require a talent_pack and contribute to its price.
  // Older drafts retained both library IDs after switching to a portrait.
  // A newly bound uploaded lead has no library lead ID.
  const lead = presenter === 'image' ? !form.talentId && form.direction?.portrait?.url : presenter === 'talent' && form.talentId
  if (lead && form.supportingTalentId) {
    cast.push({ ref: 'supporting', role: 'supporting', id: form.supportingTalentId, name: form.supportingTalentName })
  }
  return cast
}

interface ViralImageSlot {
  key: 'product' | 'productDetail' | 'scene' | 'outfit' | 'presenter'
  label: string
  image: ViralProductImage | null
}

// This list is the single ordering used for slots, bindings, image numbering,
// model limits and chat imports. A library talent is a node after these slots.
export function viralImageSlots(form: ViralVideoForm): ViralImageSlot[] {
  // Keep the required product slot when exporting a blank reusable template.
  const items: ViralImageSlot[] = [{ key: 'product', label: '产品图', image: form.product }]
  const d = form.direction
  if (d?.productDetail?.url) items.push({ key: 'productDetail', label: '商品细节图', image: d.productDetail })
  if (d?.scene?.url) items.push({ key: 'scene', label: '场景图', image: d.scene })
  if (d?.outfit?.url && showsOutfit(d)) items.push({ key: 'outfit', label: '服装图', image: d.outfit })
  if (d?.presenter === 'image' && d.portrait?.url) items.push({ key: 'presenter', label: '模特参考图', image: d.portrait })
  return items
}

export function viralImages(form: ViralVideoForm) {
  return viralImageSlots(form).filter((item): item is ViralImageSlot & { image: ViralProductImage } => !!item.image?.url)
}

// A try-on is a generated guide, never a replacement for a product photo or
// a persisted input slot. Keep the model's numbering and wire order together.
export function viralReferences(form: ViralVideoForm) {
  type Role = Exclude<ViralImageSlot['key'], 'productDetail'> | ViralTalent['role'] | 'look' | 'continuity'
  const refs: Array<{ from: string; role: Role }> = [
    ...viralImageSlots(form).map(({ key }) => ({ from: 'in:' + key, role: key === 'productDetail' ? 'product' : key })),
    ...viralTalents(form).map(({ ref, role }) => ({ from: 'op:' + ref, role })),
  ]
  if (form.direction?.garmentLook || form.direction?.continuity) {
    const products = refs.filter(ref => ref.role === 'product').length
    refs.splice(products, 0, { from: 'op:look', role: form.direction.continuity ? 'continuity' : 'look' })
  }
  return refs
}

export function viralLookReferences(form: ViralVideoForm, still?: ModelOption, composing = !!form.directorFrame?.url) {
  const refs = viralReferences(form).filter(({ role }) => form.direction?.continuity
    ? !['continuity', 'supporting'].includes(role)
    : role === 'product' || role === 'presenter')
  if (form.direction?.director && form.direction.continuity && composing &&
    refs.some(r => r.role === 'presenter')) {
    const composition = { from: 'in:director_frame', role: 'composition' as const }
    // Never share a guest across different shots. In one continuous take,
    // supply the actual second identity instead of leaving the source face.
    const guest = viralTalents(form).find(t => t.role === 'supporting')
    if (guest && form.direction.shots.length === 1 && form.duration <= 15 &&
      still && refs.length + 2 <= viralImageLimit(still)) {
      return [...refs, composition, { from: 'op:' + guest.ref, role: guest.role }]
    }
    return [...refs, composition]
  }
  return refs
}

// Pre-reveal ("before") look still references ONLY the presenter, the generated
// after-look (as room/environment anchor) or explicit scene, and the Shot 1
// composition frame — NEVER the product photo.
export function viralBeforeLookReferences(form: ViralVideoForm, maxRefs?: number) {
  const lead = viralReferences(form).filter(({ role }) => role === 'presenter')
  if (!lead.length) return []
  const refs: Array<{ from: string; role: 'presenter' | 'scene' | 'composition' }> = lead.map(({ from }) => ({ from, role: 'presenter' }))
  const cap = maxRefs && maxRefs > 0 ? maxRefs : 16
  if (form.direction?.continuity && refs.length < cap) {
    refs.push({ from: form.direction.scene?.url ? 'in:scene' : 'op:look', role: 'scene' })
  }
  if (form.directorFrameBefore?.url && refs.length < cap) {
    refs.push({ from: 'in:director_frame_before', role: 'composition' })
  }
  return refs
}

export function viralReferenceRoles(form: ViralVideoForm): string {
  return viralReferences(form).map(ref => ref.role).join(',')
}

export const VIRAL_LOOK_MODE_ERROR = '试穿定妆图需要跟随原片并选择出镜人物'

export function canUseViralLook(d: ViralDirection | undefined, supportsR2V: boolean) {
  return supportsR2V && d?.followSource === true && !d.styleOnly && ['auto', 'talent', 'image'].includes(d.presenter)
}

function imageIdentity(url: string) {
  // The same library asset can be selected with different display-size queries.
  const value = url.trim().split('#')[0]
  return isCdnUrl(value) || /^\/storage\//i.test(value) ? value.split('?')[0] : value
}

export function viralDirectionError(form: ViralVideoForm, model?: ModelOption, keyframeModel?: ModelOption): string {
  if (!form.product?.url) return '请先上传你的产品图'
  if (!form.refVideo?.url) return '请先选择一条参考视频'
  if (usesViralReferenceVideo(form, model) && form.refVideo.duration && form.refVideo.duration < 1.9) {
    return '直接参考视频至少需要 2 秒，请调整片段或改用只提取风格'
  }
  const d = form.direction
  const cast = viralTalents(form)
  if (d) {
    if (d.continuity && (d.garmentLook || !canUseViralLook(d, usesViralReferenceVideo(form, model)))) return '统一参考图需要跟随原片并选择出镜人物'
    if (d.garmentLook === true && !canUseViralLook(d, usesViralReferenceVideo(form, model))) return VIRAL_LOOK_MODE_ERROR
    if (!d.style.some(style => Object.hasOwn(STYLE, style))) return '请至少选择一项参考风格'
    if (d.presenter === 'talent' && !cast.length) return '请从模特库选择出镜模特'
    if (cast.length === 2 && cast[0].id === cast[1].id) return '主角和配角请选择不同的模特'
    if (d.presenter === 'image' && !d.portrait?.url) return '请上传模特参考图'
  }
  const images = viralImages(form)
  if (new Set(images.map(({ image }) => imageIdentity(image.url))).size !== images.length) {
    return '不同用途请使用不同的参考图'
  }
  const count = viralReferences(form).length
  const limit = model && usesViralReferenceVideo(form, model)
    ? viralImageLimit(model)
    : keyframeModel?.maxRefs || VIRAL_REFERENCE_LIMIT
  if (count > limit || ((d?.garmentLook || d?.continuity) && viralLookReferences(form, keyframeModel).length > viralImageLimit(keyframeModel))) {
    return '参考图超出模型上限，请更换模型或减少参考图'
  }
  const segments = d?.followSource ? viralSegments(d.shots, model) : []
  if (d?.followSource) {
    if (!usesViralReferenceVideo(form, model)) return '跟随原片需要支持参考视频的模型'
    if (!form.refVideo.duration || !d.shots.length) return '请先完成原片分析，或改用指定时长'
    if (Math.abs(form.refVideo.duration - form.duration) > 0.001 || !segments.length) return '原速复刻支持 2 至 120 秒的原片，请裁剪片段或指定时长'
  }
  if (d?.customShots || d?.followSource) {
    if (!d.shots.length) return '请至少添加一个镜头'
    if (!d.followSource && d.shots.some(s => !Number.isInteger(s.seconds) || s.seconds < 1)) return '每个镜头至少需要 1 秒，且必须为整数'
    if (d.shots.some(s => !Number.isFinite(s.seconds) || s.seconds <= 0) || d.shots.reduce((total, s) => total + Math.round(s.seconds * 1000), 0) !== Math.round(form.duration * 1000)) return '请调整镜头时长，使总和等于成片时长'
    if (d.shots.some(s => !Object.hasOwn(CAMERA, s.camera))) return '请选择有效的运镜方式'
    if (d.shots.some(s => !validPerformance(s))) return '请按时间顺序填写本镜内的停顿区间和动作时点'
    // Leave room for the planner's script and source assignments in a 10k prompt.
    const plans = segments.length ? segments.map(part => ({ ...d, shots: part.shots })) : [d]
    if (plans.some(plan => Array.from(viralDirectionPrompt(plan, cast.some(actor => actor.role === 'supporting'))).length > 5500)) return '分镜内容过长，请缩短镜头动作或口播台词'
  }
  return ''
}

const PRESENTER: Record<ViralDirection['presenter'], string> = {
  auto: 'Use an original presenter if needed for the demonstration.',
  talent: 'Preserve the supplied presenter identity across shots.',
  image: 'Preserve the supplied presenter identity across shots.',
  hands: 'Show hands only when demonstrating the product. Keep faces and bodies out of frame. Use off-camera narration.',
  none: 'Show the product alone. No people, hands or faces, including in reflections. Use off-camera narration.',
}

// Duration controls timing only. A first-frame model can still follow the
// analyzed shots. Go reads the selected cues from the first line.
function referenceDirection(d: ViralDirection): string {
  const cues = d.style.filter(style => Object.hasOwn(STYLE, style)).map(style => STYLE[style]).join(', ')
  if (d.styleOnly) {
    return 'Reference style only: ' + cues + '. Create all other elements independently. Explicit shot and source instructions take priority.'
  }
  const timing = d.followSource
    ? 'Match this real-time reference interval beat for beat: ' + cues + '. Keep pauses, interruptions and gestures in sync.'
    : 'Match the reference shot sequence within the target duration: ' + cues + '. Follow the supplied shot timings.'
  const base = timing + ' The supplied product is the only featured product. Use each visual source only for its assigned role. Preserve the reference staging and setting unless overridden by the sources, shots or brief.'
  if (!showsOutfit(d)) return base
  if (d.continuity) return base + ' The CONTINUITY STILL defines the returning lead, hair, wardrobe, layout and lighting, including after occlusion. Preserve shot-specific camera angles and explicit location changes. PRODUCT governs the item even if worn, including hairpieces. Only show it when framed by this shot.'
  // A garment can be the product itself, with no separate outfit slot.
  const product = d.garmentLook === true
    ? ' The lead wears the exact garment in the PRODUCT photos from the start and in every shot. Use the WEARING REFERENCE for consistent fit across shots. PRODUCT photos decide all garment details. Ignore the studio, pose and framing in the still.'
    : ' If the product itself is a garment, the lead wears that exact garment in every shot showing that body area, already dressed from the first frame and unchanged across cuts. Only the product defines the clothing on that area.'
  if (d.outfit?.url || d.outfitText.trim()) {
    return base + product + ' The specified outfit overrides the reference wardrobe wherever it does not cover or change the product.'
  }
  return base + product + (d.garmentLook === true ? '' : ' For other products, keep the reference wardrobe unless the shots or brief change it.')
}

// Go extracts just the opening shot for the still image. Keep each shot on
// one line, quoting user material so newlines cannot introduce a new shot.
export function viralDirectionPrompt(d: ViralDirection, hasSupporting = false): string {
  const lines = [
    referenceDirection(d),
    'Presenter: ' + (d.continuity && d.presenter === 'auto'
      ? d.director ? 'Only where the lead is visible in the source, use the adult from the CONTINUITY STILL. Keep product-only shots free of people.'
        : 'Keep the same adult lead from the CONTINUITY STILL in all shots.'
      : d.garmentLook === true && d.presenter === 'auto'
      ? 'Use the adult in the WEARING REFERENCE as the lead. Keep the same face, hair and build in every shot.'
      : PRESENTER[d.presenter]),
  ]
  if (d.director && hasSupporting) {
    lines.push('Use the supporting actor only in the exact moments the counterpart appears in this reference interval. When both remain visible, track each separately from their starting screen position through profile, back view and return. Keep their turn directions, foot plants, hand contacts, spacing and timing distinct. Preserve full-body framing and room for the second actor. Keep off-camera replies off camera. Do not swap faces, voices, lip movements or product ownership.')
  } else if (hasSupporting) {
    lines.push('Only the lead presenter demonstrates the product and is already wearing it if it is clothing. The supporting actor appears only in the opening exchange and never wears the product. Keep both identities and roles distinct.')
  }
  if (d.followSource && hasSupporting && !d.director) lines.push('After the opening the other speaker can still respond off camera. Do not move the lead’s lips for those lines.')
  if (d.delivery?.trim()) lines.push('Vocal direction: ' + JSON.stringify(d.delivery.trim()))
  if (d.sceneText.trim()) lines.push('Setting: ' + JSON.stringify(d.sceneText.trim()))
  if (showsOutfit(d) && d.outfitText.trim()) lines.push('Outfit: ' + JSON.stringify(d.outfitText.trim()))
  if (d.customShots || d.followSource) {
    const pace = d.style.includes('pace')
    const action = d.style.includes('action')
    const fallback = d.styleOnly ? 'Plan this shot within the selected style.'
      : d.followSource ? 'Match the corresponding performance and dialogue timing.'
        : 'Match the corresponding reference shot within this time window.'
    if (d.shots.some(s => s.cues || s.pauses || s.actionBeats || s.accent || s.tone)) {
      lines.push('Shot overrides win. Time lists use this clip’s clock. Times inside quoted action or tone notes start at the original shot. Never speak directions or measurements. Use mix and motion peaks only as cues. Verify speech, stresses and gestures against the reference.')
    }
    let start = 0
    d.shots.forEach((shot, i) => {
      const end = toSeconds((start + shot.seconds) * 1000)
      const instructions = [
        CAMERA[shot.camera] ? CAMERA[shot.camera] + '.' : '',
        shot.fragmentOffset != null && (shot.action.trim() || shot.tone?.trim())
          ? `Use only action and tone notes from ${shot.fragmentOffset} to ${toSeconds((shot.fragmentOffset + shot.seconds) * 1000)}s of this shot.` : '',
        shot.action.trim() ? 'Action: ' + JSON.stringify(shot.action.trim()) + '.' : '',
        performancePrompt(shot, start, pace, action),
        shot.speech.trim() ? 'Spoken words (verbatim): ' + JSON.stringify(shot.speech.trim()) + '.' : '',
      ].filter(Boolean)
      lines.push(`Shot ${i + 1} [${start}-${end}s]: ${instructions.join(' ') || fallback}`)
      start = end
    })
  }
  return lines.join('\n')
}
