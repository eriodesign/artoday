import type { CreateFlowRun, FlowRun, FlowValue } from '@/api/flows'
import type { ExtractedShotFrame, VideoBreakdownShot, VideoPlaybook } from '@/api/videoAnalysis'
import { callPrice } from '@/lib/cost'
import type { ServerGraph } from '@/lib/flowGraph'

type ServerNode = ServerGraph['nodes'][number]
type ServerSlot = ServerGraph['slots'][number]
import { billableUsd, type ModelOption } from '@/lib/models'
import { fitOption, videoCaps } from '@/lib/modelCaps'
import { viralRunMeta } from './viralHistory'
import { fragmentSpeech, toSeconds } from './viralTiming'
import { eventPrompt, validEvents, type ActionEvent } from './viralPerformance'
import {
  viralLanguageLabel, viralTalents, type ViralShot, type ViralVideoForm,
} from './viralVideo'

export const MAX_REMAKE_SHOTS = 8
export const MIN_REMAKE_SHOT_SEC = 0.5
export const MAX_REMAKE_SHOT_SEC = 15

export interface RemakeShot {
  events?: ActionEvent[]
  index: number
  start: number
  end: number
  seconds: number
  camera: string
  action: string
  speech: string
  shotType?: string
  framing?: string
  framePrompt?: string
  motionPrompt?: string
}

export interface SavedRemakeShot {
  events?: ActionEvent[]
  index: number
  start: number
  end: number
  seconds: number
  camera: string
  action: string
  speech: string
  shot_type?: string
  framing?: string
  motion_prompt: string
  ref_frame_url: string
}

export interface SavedShotRemakeMeta {
  model: string
  resolution: string
  aspect_ratio: string
  language: string
  fps: number
  audio_mode?: RemakeAudioMode
  shared_first?: boolean
  render_mode?: 'r2v' | 'i2v'
  shots: SavedRemakeShot[]
}

export interface ShotFrameEntry {
  index: number
  ref: string
  shot: SavedRemakeShot
  status: 'pending' | 'running' | 'done' | 'failed'
  imageUrl?: string
  width?: number
  height?: number
  error?: string
}

const CAMERA_FRAMING: Record<string, string> = {
  auto: '',
  close: 'tight close-up framing',
  medium: 'medium shot framing',
  wide: 'wide environmental shot framing',
  push: 'centered composition ready for a slow push-in',
  follow: 'dynamic tracking composition',
  overhead: 'top-down / overhead angle',
  whip_pan: 'dynamic whip-pan opening frame',
  orbit: 'hero product framing ready for an orbiting camera',
  handheld: 'authentic handheld UGC framing',
}

const CAMERA_MOTION: Record<string, string> = {
  auto: 'Natural, steady camera motion matching the scene rhythm.',
  close: 'Subtle macro micro-movement keeping the product razor-sharp in close-up.',
  medium: 'Steady natural medium-shot movement following the subject smoothly.',
  wide: 'Gentle wide-angle movement preserving full environment stability.',
  push: 'Smooth slow push-in toward the product.',
  follow: 'Fluid tracking movement following the hand or subject.',
  overhead: 'Steady overhead/top-down perspective with minimal shake.',
  whip_pan: 'Crisp energetic horizontal camera movement.',
  orbit: 'Smooth subtle orbital camera arc around the product.',
  handheld: 'Authentic light handheld UGC camera motion.',
}

const round3 = (n: number) => Math.round(n * 1000) / 1000

/**
 * Normalize timeline shots into 1..8 clean remake intervals (>= 0.5s, <= 15s each)
 * so every shot has a crisp reference frame and maps cleanly to `viral_shot_durations`.
 */
export function selectRemakeShots(
  shots: ViralShot[],
  fallbackCuts?: Array<{ start: number; end: number }>,
  maxShots = MAX_REMAKE_SHOTS,
): RemakeShot[] {
  type Draft = {
    events?: ActionEvent[]
    start: number
    end: number
    camera: string
    action: string
    speech: string
    shotType?: string
    framing?: string
    framePrompt?: string
    motionPrompt?: string
  }

  let drafts: Draft[] = []
  if (shots.length > 0) {
    let cursor = 0
    for (let i = 0; i < shots.length; i++) {
      const s = shots[i]
      const fallback = fallbackCuts?.[i]
      const cut = s.sourceCut ?? fallback
      const start = cut && Number.isFinite(cut.start) && cut.start >= 0 ? cut.start : cursor
      const rawDur = Number.isFinite(s.seconds) && s.seconds > 0
        ? s.seconds
        : cut && cut.end > cut.start ? cut.end - cut.start : 2
      const end = cut && Number.isFinite(cut.end) && cut.end > start
        ? cut.end
        : round3(start + rawDur)
      cursor = end
      drafts.push({
        start: round3(start),
        end: round3(end),
        camera: s.camera || 'auto',
        action: (s.action || '').trim(),
        events: s.events,
        speech: (s.speech || '').trim(),
        shotType: s.shotType?.trim() || undefined,
        framing: s.framing?.trim() || undefined,
        framePrompt: s.framePrompt?.trim() || undefined,
        motionPrompt: s.motionPrompt?.trim() || undefined,
      })
    }
  } else if (fallbackCuts?.length) {
    drafts = fallbackCuts
      .filter(c => Number.isFinite(c.start) && Number.isFinite(c.end) && c.end > c.start)
      .map(c => ({
        start: round3(c.start),
        end: round3(c.end),
        camera: 'auto',
        action: '',
        speech: '',
      }))
  }

  if (!drafts.length) return []

  const mergePair = (a: Draft, b: Draft): Draft => ({
    start: a.start,
    end: b.end,
    camera: a.camera !== 'auto' ? a.camera : b.camera,
    action: [a.action, b.action].filter(Boolean).join('; ').slice(0, 300),
    events: [...(a.events ?? []), ...(b.events ?? []).map(e => ({ ...e, at: round3(b.start - a.start + e.at) }))],
    speech: [a.speech, b.speech].filter(Boolean).join(' ').slice(0, 300),
    shotType: a.shotType || b.shotType,
    framing: a.framing || b.framing,
    framePrompt: a.framePrompt || b.framePrompt,
    motionPrompt: [a.motionPrompt, b.motionPrompt].filter(Boolean).join(' ').slice(0, 260) || undefined,
  })

  // 1. Absorb ultra-short slivers (< 0.5s) into their shorter adjacent shot.
  while (drafts.length > 1) {
    const shortIdx = drafts.findIndex(d => d.end - d.start < MIN_REMAKE_SHOT_SEC - 1e-6)
    if (shortIdx < 0) break
    if (shortIdx === 0) {
      drafts.splice(0, 2, mergePair(drafts[0], drafts[1]))
    } else if (shortIdx === drafts.length - 1) {
      drafts.splice(shortIdx - 1, 2, mergePair(drafts[shortIdx - 1], drafts[shortIdx]))
    } else {
      const prevDur = drafts[shortIdx - 1].end - drafts[shortIdx - 1].start
      const nextDur = drafts[shortIdx + 1].end - drafts[shortIdx + 1].start
      if (prevDur <= nextDur) {
        drafts.splice(shortIdx - 1, 2, mergePair(drafts[shortIdx - 1], drafts[shortIdx]))
      } else {
        drafts.splice(shortIdx, 2, mergePair(drafts[shortIdx], drafts[shortIdx + 1]))
      }
    }
  }

  // 2. Collapse down to maxShots (default 8) by merging shortest adjacent pairs first.
  const limit = Math.max(1, Math.min(MAX_REMAKE_SHOTS, maxShots))
  const partCount = (span: number) => Math.max(1, Math.ceil(round3(span) / MAX_REMAKE_SHOT_SEC))
  const count = (d: Draft) => partCount(d.end - d.start)
  while (drafts.length > 1 && drafts.reduce((n, d) => n + count(d), 0) > limit) {
    let bestIdx = 0
    let bestSpan = Infinity
    for (let i = 0; i < drafts.length - 1; i++) {
      const combined = drafts[i + 1].end - drafts[i].start
      const saving = count(drafts[i]) + count(drafts[i + 1]) - partCount(combined)
      const penalty = (saving < 1 ? 10000 : 0) + (combined > MAX_REMAKE_SHOT_SEC ? 1000 : 0)
      const score = combined + penalty
      if (score < bestSpan) {
        bestSpan = score
        bestIdx = i
      }
    }
    drafts.splice(bestIdx, 2, mergePair(drafts[bestIdx], drafts[bestIdx + 1]))
  }

  // A continuous reference can exceed a model take (e.g. 20.5 s). Keep
  // its tail and assign each action only to the interval containing it.
  const pieces = drafts.flatMap(d => {
    const n = count(d)
    if (n === 1) return [d]
    const seconds = round3(d.end - d.start)
    return Array.from({ length: n }, (_, i) => {
      const from = round3(seconds * i / n)
      const to = round3(seconds * (i + 1) / n)
      return {
        ...d, start: round3(d.start + from), end: round3(d.start + to),
        events: d.events?.filter(e => e.at >= from && e.at < to).map(e => ({ ...e, at: round3(e.at - from) })),
        speech: fragmentSpeech({ ...d, seconds }, from, to).speech,
      }
    })
  })
  if (pieces.length > limit) return []
  return pieces.map((d, idx) => {
    const rawSec = toSeconds((d.end - d.start) * 1000)
    const seconds = Math.max(MIN_REMAKE_SHOT_SEC, Math.min(MAX_REMAKE_SHOT_SEC, rawSec))
    return {
      index: idx + 1,
      start: d.start,
      end: round3(d.start + seconds),
      seconds,
      camera: d.camera,
      action: d.action,
      ...(d.events?.length && { events: d.events }),
      speech: d.speech,
      shotType: d.shotType,
      framing: d.framing,
      framePrompt: d.framePrompt,
      motionPrompt: d.motionPrompt,
    }
  })
}

/** Merge breakdown shot analysis into existing ViralShot[] preserving exact timings. */
export function applyBreakdownToShots(
  existing: ViralShot[],
  breakdownShots: VideoBreakdownShot[],
  cuts?: Array<{ start: number; end: number }>,
): ViralShot[] {
  if (!breakdownShots.length) return existing
  const aligned = existing.length === breakdownShots.length
  return breakdownShots.map((b, idx) => {
    const prev = aligned ? existing[idx] : undefined
    const cut = cuts?.[idx] ?? prev?.sourceCut ?? { start: b.start, end: b.end }
    const seconds = prev?.seconds ?? Math.max(0.1, toSeconds((b.end - b.start) * 1000))
    return {
      ...prev,
      seconds,
      camera: b.camera || prev?.camera || 'auto',
      action: b.visual || prev?.action || '',
      speech: b.speech || prev?.speech || '',
      shotType: b.shot_type || prev?.shotType,
      framing: b.framing || prev?.framing,
      framePrompt: b.frame_prompt || prev?.framePrompt,
      motionPrompt: b.motion_prompt || prev?.motionPrompt,
      ...(!prev?.events?.length && validEvents(b.events, seconds) && { events: b.events }),
      sourceCut: cut,
    }
  })
}

/** Format playbook + shots into a clean copyable prompt sheet (ClipCat style). */
export function formatBreakdownPromptText(
  playbook: VideoPlaybook | undefined,
  shots: VideoBreakdownShot[],
): string {
  const lines: string[] = []
  if (playbook) {
    lines.push('=== PLAYBOOK ===')
    if (playbook.hook_type) lines.push(`Hook: ${playbook.hook_type}`)
    if (playbook.presenter_label) lines.push(`Presenter: ${playbook.presenter_label}`)
    if (playbook.speech_type) lines.push(`Speech: ${playbook.speech_type}`)
    if (playbook.promo_mechanic) lines.push(`Promo: ${playbook.promo_mechanic}`)
    if (playbook.opening) lines.push(`Opening: ${playbook.opening}`)
    if (playbook.pain_point) lines.push(`Pain Point: ${playbook.pain_point}`)
    if (playbook.visual_elements?.length) lines.push(`Visual Elements: ${playbook.visual_elements.join(', ')}`)
    if (playbook.summary) lines.push(`Summary: ${playbook.summary}`)
    lines.push('')
  }
  lines.push(`=== SHOTS (${shots.length}) ===`)
  for (const s of shots) {
    lines.push(`Shot ${s.index} (${s.start.toFixed(1)}-${s.end.toFixed(1)}s)${s.shot_type ? ` · ${s.shot_type}` : ''}`)
    if (s.visual) lines.push(`Visual: ${s.visual}`)
    if (s.frame_prompt) lines.push(`Frame Prompt: ${s.frame_prompt}`)
    if (s.motion_prompt) lines.push(`Motion Prompt: ${s.motion_prompt}`)
    if (s.speech) lines.push(`Speech: ${s.speech}`)
    lines.push('')
  }
  return lines.join('\n').trim()
}

/** Choose the shortest valid video duration tier supported by the model that covers `shotSeconds`. */
export function pickShotClipDuration(shotSeconds: number, model?: ModelOption): number {
  const caps = videoCaps(model)
  const valid = caps.durations
    .filter(d => Number.isInteger(d) && d >= 4 && d <= 15)
    .sort((a, b) => a - b)
  const list = valid.length ? valid : [4, 5, 6, 8, 10]
  const need = Math.max(4, Math.ceil(shotSeconds - 0.15))
  return list.find(d => d >= need) ?? list[list.length - 1]
}

interface RefBindingPlan {
  from: string
  role: 'ref_frame' | 'product' | 'productDetail' | 'scene' | 'outfit' | 'presenter' | 'supporting' | 'continuity'
  index: number
}

function buildShotRefPlan(
  shotIndex: number,
  form: ViralVideoForm,
): RefBindingPlan[] {
  const d = form.direction
  const cast = viralTalents(form)
  const showsPerson = d?.presenter !== 'hands' && d?.presenter !== 'none'

  // Priority order: ref_frame & product are mandatory; presenter comes next so identity is never dropped.
  const ordered: Array<{ from: string; role: RefBindingPlan['role'] }> = [
    { from: `slot:ref_frame_${shotIndex}`, role: 'ref_frame' },
    { from: 'slot:product', role: 'product' },
  ]
  if (d?.presenter === 'image' && d.portrait?.url) {
    ordered.push({ from: 'slot:presenter', role: 'presenter' })
  } else if (cast.length > 0) {
    ordered.push({ from: 'node:talent', role: 'presenter' })
  }
  if (shotIndex === 1 && cast.some(actor => actor.role === 'supporting')) ordered.push({ from: 'node:supporting', role: 'supporting' })
  if (shotIndex > 1 && d?.shotContinuity) ordered.push({ from: 'node:frame1', role: 'continuity' })
  if (d?.productDetail?.url) ordered.push({ from: 'slot:productDetail', role: 'productDetail' })
  if (d?.scene?.url) ordered.push({ from: 'slot:scene', role: 'scene' })
  if (d?.outfit?.url && showsPerson) ordered.push({ from: 'slot:outfit', role: 'outfit' })

  return ordered.map((item, i) => ({ ...item, index: i + 1 }))
}

export function shotReferenceError(form: ViralVideoForm, count: number, imageModel?: ModelOption) {
  const cast = viralTalents(form)
  if (form.direction?.presenter === 'talent' && !cast.length) return '请从模特库选择出镜模特'
  if (form.direction?.presenter === 'image' && !form.direction.portrait?.url) return '请上传模特参考图'
  if (cast.length === 2 && cast[0].id === cast[1].id) return '主角和配角请选择不同的模特'
  const limit = Math.min(10, imageModel?.referenceImageLimit ?? (imageModel?.maxRefs || 6))
  if ([1, count].some(i => buildShotRefPlan(i, form).length > limit)) return '参考图超出模型上限，请更换模型或减少参考图'
  return ''
}

/**
 * Build a high-precision English image-editing prompt that locks Image 1's exact shot
 * composition/camera angle/pose/lighting while swapping the product to Image 2.
 */
export function buildShotFramePrompt(
  shot: RemakeShot,
  form: ViralVideoForm,
  refs: RefBindingPlan[],
): string {
  const idxOf = (role: RefBindingPlan['role']) => refs.find(r => r.role === role)?.index
  const refIdx = idxOf('ref_frame') ?? 1
  const prodIdx = idxOf('product') ?? 2
  const detailIdx = idxOf('productDetail')
  const presenterIdx = idxOf('presenter')
  const sceneIdx = idxOf('scene')
  const anchor = idxOf('continuity')
  const supporting = idxOf('supporting')
  const outfitIdx = idxOf('outfit')
  const d = form.direction

  const lines: string[] = [
    `Recreate the exact commercial shot composition from Image ${refIdx} as a clean, raw, photorealistic ${form.aspectRatio || '9:16'} still frame for Shot ${shot.index}.`,
    `LOCK Image ${refIdx}'s exact camera angle, lens perspective, crop/framing, lighting direction, shadows, mirror reflections, and spatial layout. Image ${refIdx} is the strict visual authority for pose and prop placement.`,
    `PRODUCT SWAP (MANDATORY): Completely replace the original featured product or worn garment in Image ${refIdx} (both directly on the subject AND inside any mirror reflection) with the EXACT item shown in Image ${prodIdx}${detailIdx ? ` (using Image ${detailIdx} for secondary texture/angle details of the same item)` : ''}. Match Image ${prodIdx}'s exact silhouette, colors, straps/sleeves, neckline, fabric texture, bows/trims/decorations, proportions, and realistic fit/shadows. Ignore any mannequin or studio backdrop in Image ${prodIdx}.`,
    `For a hairpiece use only the product hairline, part, texture, length and density in place of the lead's hair. If the product is not clothing keep all unrelated clothing unchanged. GARMENTS ONLY — ZERO GHOST SLEEVES OR LEFTOVER LAYERS: If Image ${prodIdx} is sleeveless, strappy, short-sleeved, or has a different cut than the original outfit in Image ${refIdx}, COMPLETELY REMOVE every conflicting sleeve, puffy bell-sleeve, lace arm-cover, cuff, wrist ruffle, inner blouse, collar, or layer from Image ${refIdx} down to clean natural bare skin (bare shoulders, upper arms, elbows, forearms, and wrists — including inside mirror reflections). NEVER recolor, adapt, or keep original sleeves/cuffs in the new garment's color.`,
    `HANDS & PROPS CONTACT: Preserve realistic anatomical hand contact with every held prop in Image ${refIdx} (phone, parasol/umbrella handle, bag, bottle, tool). When removing bulky original sleeves around a held prop, render the person's bare forearm and hand naturally and firmly gripping that prop/handle in the exact same position — NEVER leave a prop or handle floating, disconnected, or poking out of clothing with no hand holding it.`,
  ]

  if (presenterIdx) {
    lines.push(`PRESENTER: Replace only the visible lead in Image ${refIdx} with the exact person from Image ${presenterIdx}, keeping face, skin tone and build consistent, with natural hair only if not replaced by the product while matching Image ${refIdx}'s pose and gaze.`)
  } else if (d?.presenter === 'hands') {
    lines.push(`PRESENTER: Show ONLY natural hands/arms/feet interacting with the product as framed in Image ${refIdx}; do NOT show a face.`)
  } else if (d?.presenter === 'none') {
    lines.push('PRESENTER: Product-only shot with no human hands or person visible; place the product cleanly in the same camera angle and lighting.')
  } else if (!anchor) {
    lines.push(`CONTINUITY: Keep the same subject's hair, pose, environment, and ALL non-target accessories (headwear/bonnets, hair clips, socks, shoes, jewelry, phone, umbrella/props) identical in color and style to Image ${refIdx} unless Image ${prodIdx} itself is that accessory. Change ONLY the featured item/garment to Image ${prodIdx}.`)
  }

  if (supporting) lines.push(`The second speaker in the opening is the adult in Image ${supporting}. Keep the two roles distinct. Only the lead demonstrates the product.`)
  if (anchor) lines.push(`Use Image ${anchor} as a continuity reference for the returning lead, styling and recurring background details only. Never copy its crop, pose, hand position or extra people. Explicit product, portrait and setting references have priority. Keep the current shot's framing and any location change.`)
  if (shot.index > 1 && viralTalents(form).some(actor => actor.role === 'supporting')) lines.push('Only the lead is on camera. Do not show the opening guest again.')
  if (sceneIdx) {
    lines.push(`SCENE: Replace the background environment of Image ${refIdx} with the setting in Image ${sceneIdx}, keeping the exact camera angle and foreground geometry.`)
  } else if (d?.sceneText?.trim()) {
    lines.push(`SCENE ADJUSTMENT: ${d.sceneText.trim()}`)
  }

  if (outfitIdx) {
    lines.push(`WARDROBE: Dress the person in the outfit from Image ${outfitIdx}.`)
  } else if (d?.outfitText?.trim() && d.presenter !== 'hands' && d.presenter !== 'none') {
    lines.push(`WARDROBE ADJUSTMENT: ${d.outfitText.trim()}`)
  }

  if (shot.framePrompt?.trim()) {
    lines.push(`SCENE CONTEXT (do not move props or crop away from Image ${refIdx}): ${shot.framePrompt.replace(/\[PRODUCT\]/gi, `the product from Image ${prodIdx}`).trim()}`)
  } else if (shot.action?.trim()) {
    lines.push(`SHOT BEAT: ${shot.action.trim()}`)
  }

  const camHint = CAMERA_FRAMING[shot.camera]
  if (camHint) lines.push(`CAMERA FRAMING: ${camHint}.`)
  if (form.prompt.trim()) {
    lines.push(`PRODUCT NOTES: ${form.prompt.trim().slice(0, 220)}`)
  }

  lines.push('CLEANUP: Remove ALL original on-screen text, subtitles, stickers, TikTok UI icons, watermarks, price tags, and competitor brand marks from Image 1. Output one clean full-bleed photographic frame with zero borders, zero collage, and zero text overlays.')
  return lines.join('\n')
}

/**
 * Build a clean I2V motion-only prompt (separating camera & subject motion from static
 * appearance to prevent visual drift away from the locked keyframe).
 */
export function buildShotMotionPrompt(shot: RemakeShot, form: ViralVideoForm): string {
  const parts: string[] = [
    'Animate directly from the opening frame, starting natural motion immediately from frame 1 (never stay frozen). Strictly preserve the exact product shape, color, texture, lighting, and setting without morphing, distorting, or adding text overlays.',
  ]
  const cam = CAMERA_MOTION[shot.camera] || CAMERA_MOTION.auto
  parts.push(`Camera: ${cam}`)
  if (shot.motionPrompt?.trim()) {
    parts.push(`Motion: ${shot.motionPrompt.trim()}`)
  } else if (shot.action?.trim()) {
    parts.push(`Motion: Execute this beat smoothly and naturally — ${shot.action.trim()}`)
  } else {
    parts.push('Motion: Subtle, natural product showcase movement matching real UGC video pacing.')
  }
  const speech = shot.speech?.trim()
  if (shot.events?.length) parts.push(eventPrompt(shot.events))
  if (speech) {
    const lang = viralLanguageLabel(form.language)
    const delivery = form.direction?.delivery?.trim()
    parts.push(`Dialogue (${lang}${delivery ? `, ${delivery}` : ''}): "${speech}"`)
  } else {
    parts.push('Audio: Natural subtle ambient sound matching the physical movement; no unexpected speech or music jump.')
  }
  return parts.join(' ')
}

export type RemakeAudioMode = 'source' | 'mute' | 'generated'

export interface RemakeR2VSegment {
  index: number
  start: number
  end: number
  seconds: number
  clipDuration: number
  shots: SavedRemakeShot[]
}

export interface ShotRemakeRenderOptions {
  audioMode?: RemakeAudioMode
  resolution?: string
}

function pickNearestResolution(desired: string | undefined, supported: string[]): string {
  const want = desired || '720p'
  if (!supported.length) return want
  if (supported.includes(want)) return want
  const target = parseInt(want, 10) || 720
  return supported.reduce(
    (best, cur) => (Math.abs((parseInt(cur, 10) || 0) - target) < Math.abs((parseInt(best, 10) || 0) - target) ? cur : best),
    supported[0],
  ) || fitOption(want, supported, 'last')
}

export interface ShotRemakeCost {
  shotCount: number
  segmentCount: number
  mode: 'r2v' | 'i2v'
  talentUsd: number
  framesUsd: number
  videoUsd: number
  totalClipSeconds: number
  totalUsd: number
}

function previewInputValue(run: FlowRun | null | undefined, key: string): FlowValue | undefined {
  const fromItem = run?.items?.[0]?.inputs?.[key]?.[0]
  if (fromItem?.url) return fromItem
  const fromBindings = (run as (FlowRun & { bindings?: Record<string, FlowValue[]> }) | null | undefined)?.bindings?.[key]?.[0]
  if (fromBindings?.url) return fromBindings
  return undefined
}

/** Choose the cleanest default soundtrack mode for a shot-remake run. */
export function defaultRemakeAudioMode(previewRun: FlowRun | null | undefined): RemakeAudioMode {
  const remake = previewRun?.meta?.viral_shot_remake as SavedShotRemakeMeta | undefined
  const hasSpeech = remake?.shots?.some(s => Boolean(s.speech?.trim())) ?? false
  if (hasSpeech) return 'generated'
  return previewInputValue(previewRun, 'ref_video')?.url ? 'source' : 'mute'
}

/**
 * Pack 1..8 approved shots into contiguous Keyframe-Guided R2V segments
 * (each >= 2s, <= model limit, and carrying all shot keyframes + optional product photo
 * within the model's reference-image limit). Returns null if the model does not support R2V
 * or the timeline is too short for R2V intervals, signaling fallback to per-shot I2V.
 */
export function packRemakeR2VSegments(
  shots: SavedRemakeShot[],
  videoModel?: ModelOption,
  hasProduct = true,
): RemakeR2VSegment[] | null {
  if (!shots.length || !videoModel) return null
  const caps = videoCaps(videoModel)
  if (caps.maxReferenceVideos <= 0) return null

  const validDurs = caps.durations
    .filter(d => Number.isInteger(d) && d >= 4 && d <= 15)
    .sort((a, b) => a - b)
  const maxDur = Math.min(
    validDurs[validDurs.length - 1] ?? 10,
    videoModel.maxReferenceVideoSeconds > 0 ? videoModel.maxReferenceVideoSeconds : 15,
  )
  if (maxDur < 4) return null

  const rawRefLimit = videoModel.referenceImageLimit ?? videoModel.maxRefs
  const maxRefs = rawRefLimit && rawRefLimit > 0 ? Math.min(10, rawRefLimit) : 6
  const maxFramesPerSeg = Math.max(1, Math.min(4, maxRefs - (hasProduct ? 1 : 0)))
  const softCap = Math.min(maxDur, 8.5)

  // Normalize contiguous durations so start/end align to 0.001s with zero floating drift.
  let cursor = 0
  const norm = shots.map((s) => {
    const sec = toSeconds(s.seconds * 1000)
    const start = round3(cursor)
    cursor = round3(cursor + sec)
    return { ...s, start, end: cursor, seconds: sec }
  })
  if (cursor < 2 - 1e-6) return null

  const groups: SavedRemakeShot[][] = []
  for (const s of norm) {
    const cur = groups[groups.length - 1]
    const curSec = cur ? round3(cur[cur.length - 1].end - cur[0].start) : 0
    if (cur && cur.length < maxFramesPerSeg && curSec + s.seconds <= softCap + 0.05) {
      cur.push(s)
    } else {
      groups.push([s])
    }
  }

  // Ensure every segment is >= 2.0s (required by R2V reference_start..end).
  for (let i = groups.length - 1; i >= 0; i--) {
    const g = groups[i]
    const dur = round3(g[g.length - 1].end - g[0].start)
    if (dur >= 2 - 1e-6) continue
    if (i > 0) {
      const prev = groups[i - 1]
      const mergedDur = round3(g[g.length - 1].end - prev[0].start)
      if (mergedDur <= maxDur + 0.15 && prev.length + g.length <= maxRefs - (hasProduct ? 1 : 0)) {
        prev.push(...g)
        groups.splice(i, 1)
        continue
      }
      if (prev.length > 1) {
        const moved = prev[prev.length - 1]
        const nextPrevDur = round3(prev[prev.length - 2].end - prev[0].start)
        const nextCurDur = round3(g[g.length - 1].end - moved.start)
        if (nextPrevDur >= 2 - 1e-6 && nextCurDur >= 2 - 1e-6 && nextCurDur <= maxDur + 0.15) {
          g.unshift(prev.pop()!)
          continue
        }
      }
    } else if (groups.length > 1) {
      const next = groups[1]
      const mergedDur = round3(next[next.length - 1].end - g[0].start)
      if (mergedDur <= maxDur + 0.15 && g.length + next.length <= maxRefs - (hasProduct ? 1 : 0)) {
        next.unshift(...g)
        groups.splice(0, 1)
        continue
      }
      if (next.length > 1) {
        const moved = next[0]
        const nextCurDur = round3(moved.end - g[0].start)
        const nextRestDur = round3(next[next.length - 1].end - next[1].start)
        if (nextCurDur >= 2 - 1e-6 && nextCurDur <= maxDur + 0.15 && nextRestDur >= 2 - 1e-6) {
          g.push(next.shift()!)
          continue
        }
      }
    }
    return null
  }

  const out: RemakeR2VSegment[] = []
  for (let i = 0; i < groups.length; i++) {
    const g = groups[i]
    const start = g[0].start
    const end = g[g.length - 1].end
    const seconds = round3(end - start)
    if (seconds < 2 - 1e-6 || seconds > 15.15 + 1e-6) return null
    const clipDuration = pickShotClipDuration(seconds, videoModel)
    if (clipDuration + 0.150001 < seconds) return null
    out.push({ index: i + 1, start, end, seconds, clipDuration, shots: g })
  }
  return out
}

/**
 * Build a concise, model-tag-aware R2V prompt pairing Stage 1's approved 2K
 * keyframes (`frame1..frameK` + optional product photo) with the real full-color
 * reference video segment so the R2V model transfers exact motion, camera rhythm,
 * and cut timing while wearing/showing the exact swapped product.
 */
export function buildSegmentR2VPrompt(
  seg: RemakeR2VSegment,
  modelCode: string,
  language: string,
  hasProduct: boolean,
  audioMode: RemakeAudioMode,
): string {
  const isMiniMax = /minimax/i.test(modelCode)
  const vid = isMiniMax ? 'reference video 1' : '@Video 1'
  const img = (n: number) => (isMiniMax ? `reference image ${n}` : `@Image ${n}`)
  const hasSpeech = seg.shots.some(s => Boolean(s.speech?.trim()))
  const frameTags = seg.shots.map((_, i) => img(i + 1)).join(', ')
  const prodTag = hasProduct ? img(seg.shots.length + 1) : ''

  const lines: string[] = [
    hasSpeech
      ? `Real-time performance at 1x. Spoken dialogue language: ${viralLanguageLabel(language)}. Deliver each assigned line naturally in sync with the gestures and timing of ${vid}.`
      : 'Real-time performance at 1x. Nonverbal visual product showcase; no spoken dialogue or voiceover.',
    `${vid} is the strict motion, pacing, camera-movement, prop-handling, and cut-timing reference (${seg.start.toFixed(2)}–${seg.end.toFixed(2)}s, ${seg.shots.length} ${seg.shots.length === 1 ? 'shot' : 'hard-cut shots'}).`,
    `APPEARANCE & PRODUCT SWAP (MANDATORY): Replace the original featured item/garment in ${vid} with the EXACT item and worn appearance already rendered in ${frameTags}${prodTag ? ` (with crisp item details in ${prodTag})` : ''}. Keep each approved frame's subject, location and lighting. Preserve silhouette, colors and texture, including hairline and curl pattern for hairpieces. For clothing only, match straps/sleeves and exposed bare shoulders/arms (NEVER keep conflicting sleeves, cuffs, or original garment colors from ${vid}), trim, and consistent accessories across every shot.`,
    `Per-shot appearance anchors (local clock from 0.000s; follow ${vid}'s exact live motion, hand grip on props, gaze, and cut timing):`,
  ]

  for (let i = 0; i < seg.shots.length; i++) {
    const s = seg.shots[i]
    const localStart = round3(s.start - seg.start)
    const localEnd = round3(s.end - seg.start)
    const motion = (s.action || s.motion_prompt || '').replace(/\s+/g, ' ').trim().slice(0, 170)
    let line = `Shot ${i + 1} [${localStart.toFixed(3)}-${localEnd.toFixed(3)}s]: Lock visual appearance to ${img(i + 1)}.`
    if (motion) line += ` ${motion}`
    if (s.events?.length) line += ' ' + eventPrompt(s.events, localStart)
    if (s.speech?.trim()) line += ' Spoken words (verbatim): ' + JSON.stringify(s.speech.trim())
    lines.push(line)
  }

  if (seg.clipDuration > seg.seconds + 0.05) {
    lines.push(`Hold the final pose naturally for the remaining ${(seg.clipDuration - seg.seconds).toFixed(2)}s without extra cuts or new actions.`)
  }
  if (!hasSpeech && audioMode !== 'generated') {
    lines.push('Keep audio silent or subtle ambient only; no singing or voiceover.')
  }
  return lines.join('\n')
}

export function estimateShotRemakeCost(
  shots: RemakeShot[],
  form: ViralVideoForm,
  imageModel: ModelOption | undefined,
  videoModel: ModelOption | undefined,
  models: ModelOption[],
): ShotRemakeCost {
  const count = shots.length
  const visionUsd = billableUsd(callPrice('vision', undefined, models))
  const talentUsd = viralTalents(form).length * visionUsd
  const framesUsd = Math.round(shots.reduce((sum, _, i) => sum +
    billableUsd(callPrice('image', imageModel?.code, models, '2K', 5, buildShotRefPlan(i + 1, form).length)), 0) * 1e6) / 1e6

  const savedStub: SavedRemakeShot[] = shots.map(s => ({
    index: s.index,
    start: s.start,
    end: s.end,
    seconds: s.seconds,
    camera: s.camera,
    action: s.action,
    speech: s.speech,
    motion_prompt: s.motionPrompt || '',
    ref_frame_url: '',
  }))
  const r2vSegs = packRemakeR2VSegments(savedStub, videoModel, Boolean(form.product?.url))
  const targetRes = videoModel
    ? pickNearestResolution(form.resolution, videoCaps(videoModel).resolutions)
    : (form.resolution || '720p')

  let videoUsd = 0
  let totalClipSeconds = 0
  if (r2vSegs) {
    for (const seg of r2vSegs) {
      totalClipSeconds += seg.clipDuration
      const refSec = videoModel?.billReferenceVideo ? Math.min(15, Math.ceil(seg.seconds - 1e-6)) : 0
      videoUsd += billableUsd(callPrice('video', videoModel?.code || form.model, models, targetRes, seg.clipDuration, 0, refSec))
    }
  } else {
    for (const s of shots) {
      const clipDur = pickShotClipDuration(s.seconds, videoModel)
      totalClipSeconds += clipDur
      videoUsd += billableUsd(callPrice('video', videoModel?.code || form.model, models, targetRes, clipDur, 0, 0))
    }
  }
  videoUsd = Math.round(videoUsd * 1e6) / 1e6
  return {
    shotCount: count,
    segmentCount: r2vSegs ? r2vSegs.length : count,
    mode: r2vSegs ? 'r2v' : 'i2v',
    talentUsd,
    framesUsd,
    videoUsd,
    totalClipSeconds,
    totalUsd: Math.round((talentUsd + framesUsd + videoUsd) * 1e6) / 1e6,
  }
}

/**
 * Stage 1: Compile 2K composition-locked shot keyframes (`frame1..frameK`).
 * Users inspect every shot side-by-side against the original video frame and can re-roll
 * individual shots before committing video generation credits.
 */
export function compileShotFramePreview(
  form: ViralVideoForm,
  shots: RemakeShot[],
  refFrames: ExtractedShotFrame[],
  imageModel?: ModelOption,
  videoModel?: ModelOption,
): CreateFlowRun {
  if (!form.product?.url) throw new Error('请先上传你的产品图')
  if (!form.refVideo?.url) throw new Error('请先选择一条参考视频')
  if (!shots.length || shots.length > MAX_REMAKE_SHOTS || refFrames.length !== shots.length) {
    throw new Error('逐镜首帧数量与原片分镜不一致，请重新提取')
  }

  const error = shotReferenceError(form, shots.length, imageModel)
  if (error) throw new Error(error)
  const slots: ServerSlot[] = [
    { key: 'ref_video', kind: 'video', label: '参考视频' },
    { key: 'product', kind: 'image', label: '产品图' },
  ]
  const bindings: Record<string, FlowValue[]> = {
    ref_video: [{
      kind: 'video',
      url: form.refVideo.url,
      width: form.refVideo.width,
      height: form.refVideo.height,
      label: form.refVideo.name,
    }],
    product: [{
      kind: 'image',
      url: form.product.url,
      width: form.product.width,
      height: form.product.height,
      label: form.product.name || '产品图',
    }],
  }

  const d = form.direction
  const cast = viralTalents(form)
  const showsPerson = d?.presenter !== 'hands' && d?.presenter !== 'none'
  if (d?.productDetail?.url) {
    slots.push({ key: 'productDetail', kind: 'image', label: '商品细节图' })
    bindings.productDetail = [{ kind: 'image', url: d.productDetail.url, width: d.productDetail.width, height: d.productDetail.height, label: d.productDetail.name || '商品细节图' }]
  }
  if (d?.scene?.url) {
    slots.push({ key: 'scene', kind: 'image', label: '场景图' })
    bindings.scene = [{ kind: 'image', url: d.scene.url, width: d.scene.width, height: d.scene.height, label: d.scene.name || '场景图' }]
  }
  if (d?.outfit?.url && showsPerson) {
    slots.push({ key: 'outfit', kind: 'image', label: '服装图' })
    bindings.outfit = [{ kind: 'image', url: d.outfit.url, width: d.outfit.width, height: d.outfit.height, label: d.outfit.name || '服装图' }]
  }
  if (d?.presenter === 'image' && d.portrait?.url) {
    slots.push({ key: 'presenter', kind: 'image', label: '模特参考图' })
    bindings.presenter = [{ kind: 'image', url: d.portrait.url, width: d.portrait.width, height: d.portrait.height, label: d.portrait.name || '模特参考图' }]
  }

  const nodes: ServerNode[] = []
  for (const actor of cast) {
    nodes.push({
      ref: actor.ref,
      name: actor.ref === 'supporting' ? '配角' : '出镜角色',
      tool: 'talent_pack',
      args: { talent_id: actor.id, max_views: 1 },
      inputs: [],
    })
  }

  const outputs: Record<string, string> = {}
  const savedShots: SavedRemakeShot[] = []

  for (let i = 0; i < shots.length; i++) {
    const shot = shots[i]
    const frame = refFrames[i]
    const n = i + 1
    const slotKey = `ref_frame_${n}`
    slots.push({ key: slotKey, kind: 'image', label: `原片第 ${n} 镜` })
    bindings[slotKey] = [{
      kind: 'image',
      url: frame.url,
      width: frame.width,
      height: frame.height,
      label: `原片第 ${n} 镜`,
    }]

    const plan = buildShotRefPlan(n, form)
    const prompt = buildShotFramePrompt(shot, form, plan)
    const ref = `frame${n}`
    nodes.push({
      ref,
      name: `第 ${n} 镜首帧`,
      tool: 'generate_image',
      args: {
        prompt,
        raw: true,
        resolution: '2K',
        count: 1,
        aspect_ratio: form.aspectRatio || '9:16',
        ...(imageModel?.code ? { model: imageModel.code } : {}),
      },
      inputs: plan.map(p => ({ arg: 'reference_images', from: p.from, multi: true })),
    })
    outputs[ref] = `node:${ref}`
    if (i === 0) outputs.final = `node:${ref}`

    savedShots.push({
      ...(shot.events?.length && { events: shot.events }),
      index: n,
      start: shot.start,
      end: shot.end,
      seconds: shot.seconds,
      camera: shot.camera,
      action: shot.action,
      speech: shot.speech,
      ...(shot.shotType ? { shot_type: shot.shotType } : {}),
      ...(shot.framing ? { framing: shot.framing } : {}),
      motion_prompt: buildShotMotionPrompt(shot, form),
      ref_frame_url: frame.url,
    })
  }

  const graph: ServerGraph = { version: 1, slots, nodes, outputs }
  const remakeMeta: SavedShotRemakeMeta = {
    model: videoModel?.code || form.model,
    resolution: form.resolution || '720p',
    aspect_ratio: form.aspectRatio || '9:16',
    language: form.language || 'en',
    fps: form.refVideo?.fps === 24 || form.refVideo?.fps === 25 ? form.refVideo.fps : 30,
    ...(d?.shotContinuity && shots.length > 1 && { shared_first: true }),
    shots: savedShots,
  }

  return {
    app_id: 'viral-video',
    title: `逐镜复刻首帧 · ${(form.product.name || form.refVideo.name).replace(/\.[^.]+$/, '').slice(0, 18)}`,
    graph,
    bindings,
    meta: {
      viral_stage: 'shot_frames',
      viral_video: viralRunMeta(form, false),
      viral_shot_remake: remakeMeta,
    },
  }
}

/** Extract current status and latest approved keyframe URL per shot from a `shot_frames` run. */
export function shotFrameEntries(run: FlowRun | null | undefined): ShotFrameEntry[] {
  if (!run || run.meta?.viral_stage !== 'shot_frames') return []
  const remake = run.meta?.viral_shot_remake as SavedShotRemakeMeta | undefined
  if (!remake || !Array.isArray(remake.shots) || !remake.shots.length) return []
  const item = run.items?.[0]
  const steps = item?.steps ?? []
  const active = item?.active_steps ?? []

  return remake.shots.map((shot, idx) => {
    const ref = `frame${idx + 1}`
    const latestDone = [...steps].reverse().find(s => s.ref === ref && s.status === 'done')
    const latestAny = [...steps].reverse().find(s => s.ref === ref)
    const running = active.some(a => a.ref === ref) || (run.status === 'running' && !latestAny)
    const out = latestDone?.outputs?.find(v => v.kind === 'image' && v.url)
    let status: ShotFrameEntry['status'] = 'pending'
    if (running) status = 'running'
    else if (latestAny?.status === 'failed' && !out) status = 'failed'
    else if (out?.url) status = 'done'
    return {
      index: idx + 1,
      ref,
      shot,
      status,
      imageUrl: out?.url,
      width: out?.width,
      height: out?.height,
      error: latestAny?.status === 'failed' ? latestAny.error : undefined,
    }
  })
}

/**
 * Stage 2: Compile approved shot keyframes (`frame1..frameK`) into the final remake video.
 * - For R2V-capable models (Wan 3, Seedance 2.0/2.5, MiniMax H3 v2, Kling 4.0, Gemini Omni):
 *   packs shots into contiguous Keyframe-Guided R2V segments passing approved 2K keyframes +
 *   product photo alongside the full-color reference video segment for faithful live motion,
 *   prop handling, and exact cut rhythm at half the billed video duration.
 * - For pure-I2V models (Veo, Sora, Grok) or ultra-short (< 2s) clips:
 *   renders parallel per-shot `first_frame` I2V clips trimmed to exact shot lengths.
 * - Always joins via `concat_video` with exact `viral_shot_durations` and configurable
 *   continuous audio (`source` unbroken BGM, `mute`, or `generated` dialogue).
 */
export function compileShotRemakeRender(
  previewRun: FlowRun | null | undefined,
  videoModel?: ModelOption,
  options?: ShotRemakeRenderOptions,
): CreateFlowRun | undefined {
  if (!previewRun || previewRun.own_run === false || previewRun.app_id !== 'viral-video') return
  if (previewRun.meta?.viral_stage !== 'shot_frames' || previewRun.status !== 'done') return
  const remake = previewRun.meta?.viral_shot_remake as SavedShotRemakeMeta | undefined
  if (!remake || !Array.isArray(remake.shots) || !remake.shots.length || remake.shots.length > MAX_REMAKE_SHOTS) return

  const entries = shotFrameEntries(previewRun)
  if (entries.length !== remake.shots.length || entries.some(e => e.status !== 'done' || !e.imageUrl)) return

  const modelCode = videoModel?.code || remake.model
  if (!modelCode) return
  const targetRes = videoModel
    ? pickNearestResolution(options?.resolution || remake.resolution, videoCaps(videoModel).resolutions)
    : (options?.resolution || remake.resolution || '720p')

  const refVideo = previewInputValue(previewRun, 'ref_video')
  const productVal = previewInputValue(previewRun, 'product')
  const requestedAudio = options?.audioMode ?? defaultRemakeAudioMode(previewRun)
  const audioMode: RemakeAudioMode = requestedAudio === 'source' && !refVideo?.url ? 'mute' : requestedAudio

  const slots: ServerSlot[] = []
  const bindings: Record<string, FlowValue[]> = {}
  const nodes: ServerNode[] = []
  const joinInputs: Array<{ arg: string; from: string; multi?: boolean }> = []
  const durations: number[] = []

  const needRefVideoSlot = Boolean(refVideo?.url) && (
    audioMode === 'source' || Boolean(videoModel && videoCaps(videoModel).maxReferenceVideos > 0)
  )
  if (needRefVideoSlot && refVideo?.url) {
    slots.push({ key: 'ref_video', kind: 'video', label: '参考视频' })
    bindings.ref_video = [{
      kind: 'video',
      url: refVideo.url,
      width: refVideo.width,
      height: refVideo.height,
      label: refVideo.label || '参考视频',
    }]
  }

  for (const entry of entries) {
    const n = entry.index
    const slotKey = `frame_${n}`
    slots.push({ key: slotKey, kind: 'image', label: `第 ${n} 镜首帧` })
    bindings[slotKey] = [{
      kind: 'image',
      url: entry.imageUrl!,
      width: entry.width,
      height: entry.height,
      label: `第 ${n} 镜首帧`,
    }]
  }

  const r2vSegments = refVideo?.url
    ? packRemakeR2VSegments(entries.map(e => e.shot), videoModel, Boolean(productVal?.url))
    : null

  if (r2vSegments && refVideo?.url) {
    if (productVal?.url) {
      slots.push({ key: 'product', kind: 'image', label: '产品图' })
      bindings.product = [{
        kind: 'image',
        url: productVal.url,
        width: productVal.width,
        height: productVal.height,
        label: productVal.label || '产品图',
      }]
    }
    for (const seg of r2vSegments) {
      const videoRef = `video${seg.index}`
      const segInputs: Array<{ arg: string; from: string; multi?: boolean }> = [
        { arg: 'reference_videos', from: 'slot:ref_video', multi: true },
        ...seg.shots.map(s => ({ arg: 'reference_images', from: `slot:frame_${s.index}`, multi: true })),
      ]
      if (productVal?.url) {
        segInputs.push({ arg: 'reference_images', from: 'slot:product', multi: true })
      }
      nodes.push({
        ref: videoRef,
        name: r2vSegments.length === 1 ? '原片动作引导成片' : `第 ${seg.index} 段视频`,
        tool: 'generate_video',
        args: {
          model: modelCode,
          duration: seg.clipDuration,
          resolution: targetRes,
          aspect_ratio: remake.aspect_ratio || '9:16',
          language: remake.language || 'en',
          generate_audio: audioMode === 'generated',
          raw: true,
          reference_start: seg.start,
          reference_end: seg.end,
          prompt: buildSegmentR2VPrompt(seg, modelCode, remake.language || 'en', Boolean(productVal?.url), audioMode),
        },
        inputs: segInputs,
      })
      joinInputs.push({ arg: 'clips', from: `node:${videoRef}`, multi: true })
      durations.push(seg.seconds)
    }
  } else {
    for (const entry of entries) {
      const n = entry.index
      const slotKey = `frame_${n}`
      const clipDur = pickShotClipDuration(entry.shot.seconds, videoModel)
      const videoRef = `video${n}`
      nodes.push({
        ref: videoRef,
        name: `第 ${n} 镜视频`,
        tool: 'generate_video',
        args: {
          model: modelCode,
          duration: clipDur,
          resolution: targetRes,
          aspect_ratio: remake.aspect_ratio || '9:16',
          language: remake.language || 'en',
          generate_audio: audioMode === 'generated',
          prompt: entry.shot.motion_prompt,
        },
        inputs: [{ arg: 'first_frame', from: `slot:${slotKey}` }],
      })
      joinInputs.push({ arg: 'clips', from: `node:${videoRef}`, multi: true })
      durations.push(toSeconds(entry.shot.seconds * 1000))
    }
  }

  if (audioMode === 'source' && refVideo?.url) {
    joinInputs.push({ arg: 'audio_source', from: 'slot:ref_video' })
  }

  nodes.push({
    ref: 'join',
    name: '逐镜成片合成',
    tool: 'concat_video',
    args: {
      fps: remake.fps === 24 || remake.fps === 25 ? remake.fps : 30,
      viral_shot_durations: durations,
      audio_mode: audioMode,
    },
    inputs: joinInputs,
  })

  const graph: ServerGraph = {
    version: 1,
    slots,
    nodes,
    outputs: { final: 'node:join' },
  }

  return {
    app_id: 'viral-video',
    title: previewRun.title.replace(/^逐镜复刻首帧/, '逐镜复刻成片'),
    graph,
    bindings,
    meta: {
      viral_stage: 'shot_render',
      preview_id: previewRun.id,
      viral_video: previewRun.meta?.viral_video,
      viral_shot_remake: { ...remake, model: modelCode, audio_mode: audioMode, render_mode: r2vSegments ? 'r2v' : 'i2v' },
    },
  }
}
