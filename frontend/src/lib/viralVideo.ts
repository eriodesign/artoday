import { viralSegments, toSeconds } from './viralTiming'
import { directorBeforeFrameWindow, directorFrameWindow, directorHandoffs } from './viralDirector'
import { compileRecipe, type ServerGraph } from '@/lib/flowGraph'
import { callPrice } from '@/lib/cost'
import { billableUsd, isGenerationVideoModel, type ModelOption } from '@/lib/models'
import { fitOption, videoCaps } from '@/lib/modelCaps'
import type { TranscriptCue } from '@/api/viralVideo'
import type { FlowValue } from '@/api/flows'
import type { Recipe, RecipeInput, RecipeNode } from '@/lib/recipes'
import {
  usesViralReferenceVideo, viralBeforeLookReferences, viralDirectionError, viralDirectionPrompt, viralImages, viralImageSlots,
  canUseViralLook, VIRAL_LOOK_MODE_ERROR, viralLookReferences, viralReferences, viralReferenceRoles, viralTalents, type ViralDirection,
} from './viralDirection'
import type { ViralDirectEditOptions } from './viralDirectEdit'
import type { ViralWorkMode } from './viralModes'

export { defaultViralDirection, resizeViralShots, viralDirectionError, viralImages, viralTalents, type ViralDirection, type ViralShot } from './viralDirection'

/**
 * Compile reference-based short videos into native Artoday nodes. Use analyze_video and generate_video,
 * adding generate_image for a first frame when video references are unsupported. Run on the server or
 * reopen the steps on the canvas.
 */

export type ViralSourceKind = 'community' | 'link' | 'library' | 'upload'

export interface ViralVideoRef {
  url: string
  assetId?: string
  posterUrl?: string
  name: string
  duration?: number
  fps?: number
  width?: number
  height?: number
  platform?: string
  author?: string
  transcript?: string
  transcriptCues?: TranscriptCue[]
  sourceUrl?: string
  sourceKind: ViralSourceKind
}

export interface ViralProductImage {
  url: string
  name: string
  width?: number
  height?: number
}

export interface ViralVideoForm {
  product: ViralProductImage | null
  refVideo: ViralVideoRef | null
  directorFrame?: Pick<ViralProductImage, 'url' | 'width' | 'height'>
  directorFrameBefore?: Pick<ViralProductImage, 'url' | 'width' | 'height'>
  prompt: string
  model: string
  resolution: string
  duration: number
  language: string
  aspectRatio: string
  talentId?: string
  talentName?: string
  talentCover?: string
  supportingTalentId?: string
  supportingTalentName?: string
  direction?: ViralDirection
  workMode?: ViralWorkMode
  directEdit?: ViralDirectEditOptions
}

export const VIRAL_LANGUAGES: Array<{ value: string; label: string; native: string }> = [
  { value: 'en', label: '英语', native: 'English' },
  { value: 'zh', label: '中文', native: '中文' },
  { value: 'es', label: '西班牙语', native: 'Español' },
  { value: 'ja', label: '日语', native: '日本語' },
  { value: 'ko', label: '韩语', native: '한국어' },
  { value: 'fr', label: '法语', native: 'Français' },
  { value: 'de', label: '德语', native: 'Deutsch' },
  { value: 'th', label: '泰语', native: 'ไทย' },
  { value: 'vi', label: '越南语', native: 'Tiếng Việt' },
  { value: 'id', label: '印尼语', native: 'Bahasa Indonesia' },
]

export function viralLanguageLabel(code: string): string {
  return VIRAL_LANGUAGES.find((l) => l.value === code)?.label ?? (code || '英语')
}

export const VIRAL_ASPECTS = ['9:16', '16:9', '1:1', '3:4', '4:3'] as const

const SOCIAL_VIDEO_HOSTS = [
  /(?:^|\.)tiktok\.com$/i,
  /(?:^|\.)vm\.tiktok\.com$/i,
  /(?:^|\.)vt\.tiktok\.com$/i,
  /(?:^|\.)douyin\.com$/i,
  /(?:^|\.)iesdouyin\.com$/i,
  /(?:^|\.)instagram\.com$/i,
  /(?:^|\.)youtube\.com$/i,
  /(?:^|\.)youtu\.be$/i,
]

/** Distinguish social video links and direct video files from product pages. */
export function isSocialVideoUrl(raw: string): boolean {
  const s = raw.trim()
  if (!/^https?:\/\//i.test(s)) return false
  try {
    const u = new URL(s)
    const host = u.hostname.toLowerCase()
    const path = u.pathname.toLowerCase()
    if (/\.(mp4|mov|webm|m4v)(?:$|\?)/i.test(path)) return true
    if (SOCIAL_VIDEO_HOSTS.some((re) => re.test(host))) {
      if (host.endsWith('instagram.com')) {
        return /\/(reel|reels|p|tv)\//.test(path)
      }
      if (host.endsWith('youtube.com')) {
        return /\/(shorts|watch|embed|live)/.test(path)
      }
      return true
    }
    return false
  } catch {
    return false
  }
}

const ANY_URL_RE = /https?:\/\/[^\s，。！？；、：”“【】（）《》"'"`<>]+/gi

/** Extract the first social video URL from a message or share text. */
export function extractSocialVideoUrl(text: string): string | undefined {
  const matches = text.match(ANY_URL_RE) ?? []
  for (const raw of matches) {
    const cleaned = raw.replace(/[)\]},.;!?]+$/, '')
    if (isSocialVideoUrl(cleaned)) return cleaned
  }
  return undefined
}

/** Prefer MiniMax H3 V2 when video references carry no additional charge. */
export function pickDefaultViralModel(models: ModelOption[]): ModelOption | undefined {
  const video = models.filter(isGenerationVideoModel)
  if (!video.length) return undefined
  const prefer = [
    (m: ModelOption) => /minimax-h3-v2/i.test(`${m.code} ${m.id}`),
    (m: ModelOption) => /gemini-omni-1\.2-flash/i.test(`${m.code} ${m.id}`),
    (m: ModelOption) => /seedance-2\.0-mini|seedance-2\.0-fast/i.test(`${m.code} ${m.id}`),
    (m: ModelOption) => /seedance-2\.5-flash/i.test(`${m.code} ${m.id}`),
    (m: ModelOption) => m.maxReferenceVideos > 0 && !m.billReferenceVideo,
    (m: ModelOption) => m.maxReferenceVideos > 0,
    (m: ModelOption) => m.isDefault,
  ]
  for (const pred of prefer) {
    const hit = video.find(pred)
    if (hit) return hit
  }
  return video[0]
}

export interface ViralModelGroup {
  key: 'value' | 'r2v_pro' | 'style'
  title: string
  subtitle: string
  models: ModelOption[]
}

/** Group models by reference mode and value while hiding upstream providers. */
export function groupViralModels(models: ModelOption[]): ViralModelGroup[] {
  const video = models.filter(isGenerationVideoModel)
  const value: ModelOption[] = []
  const r2vPro: ModelOption[] = []
  const style: ModelOption[] = []
  for (const m of video) {
    if (m.maxReferenceVideos > 0 && !m.billReferenceVideo) value.push(m)
    else if (m.maxReferenceVideos > 0) r2vPro.push(m)
    else style.push(m)
  }
  const sortOrder = (list: ModelOption[]) => list.sort((a, b) => {
    const score = (m: ModelOption) => {
      const k = `${m.code} ${m.id}`.toLowerCase()
      if (k.includes('minimax-h3-v2')) return 0
      if (k.includes('gemini-omni-1.2-flash')) return 1
      if (k.includes('seedance-2.0-mini') || k.includes('seedance-2.0-fast')) return 2
      if (k.includes('seedance-2.5-flash')) return 3
      if (k.includes('seedance-2.5')) return 4
      if (k.includes('kling-4.0')) return 5
      if (k.includes('veo-3.1') || k.includes('veo3.1')) return 6
      if (k.includes('sora-2')) return 7
      if (k.includes('grok')) return 8
      return 20
    }
    return score(a) - score(b) || a.price - b.price
  })
  const groups: ViralModelGroup[] = [
    {
      key: 'value',
      title: '高性价比推荐 · 参考视频免加费',
      subtitle: '直接吃参考视频运镜与节奏，仅按输出时长计费',
      models: sortOrder(value),
    },
    {
      key: 'r2v_pro',
      title: '高清多参考 · Seedance 2.x',
      subtitle: '多图多视频联合控场（裁剪参考视频至 4–6 秒可大幅省算力）',
      models: sortOrder(r2vPro),
    },
    {
      key: 'style',
      title: '首帧生成',
      subtitle: '该模型只接收首帧和文字，无法直接跟随原片动作。',
      models: sortOrder(style),
    },
  ]
  return groups.filter((g) => g.models.length > 0)
}

export interface ViralCostBreakdown {
  analyzeUsd: number
  talentUsd: number
  keyframeUsd: number
  videoUsd: number
  totalUsd: number
  refVideoBilledSec: number
  supportsR2V: boolean
}

export function viralReferenceWindow(duration: number, maxSeconds = 15) {
  return Math.min(duration, maxSeconds > 0 ? maxSeconds : 15, 15)
}

function viralReferenceSeconds(form: ViralVideoForm, maxSeconds = 15) {
  const limit = viralReferenceWindow(form.duration, maxSeconds)
  return Math.min(form.refVideo?.duration || limit, limit)
}

// A cue crossing a cut belongs to the take with the most overlap. Never repeat
// the entire monologue in every segment or carry unaligned text into a trim.
export function viralCaptions(clip: ViralVideoRef | null, windows: { start: number; end: number }[]): string[] {
  if (!windows.length) return [clip?.transcript?.trim() || '']
  const lines: string[][] = windows.map(() => [])
  if (clip?.transcriptCues?.length) {
    for (const cue of clip.transcriptCues) {
      let best = -1
      let overlap = 0
      windows.forEach(({ start, end }, i) => {
        const match = Math.min(end, cue.end) - Math.max(start, cue.start)
        if (match > overlap) { best = i; overlap = match }
      })
      if (best >= 0 && cue.text?.trim()) lines[best].push(cue.text.trim())
    }
  } else if (windows.length === 1 && !windows[0].start && clip?.duration && windows[0].end + .001 >= clip.duration && clip.transcript) {
    lines[0].push(clip.transcript.trim())
  }
  return lines.map(list => list.join('\n'))
}

function captionSlots(form: ViralVideoForm, supportsR2V: boolean, maxSeconds?: number, model?: ModelOption) {
  const parts = supportsR2V && form.direction?.followSource ? viralSegments(form.direction.shots, model, form.direction.revealShot) : []
  const windows = parts.length ? parts : supportsR2V ? [{ start: 0, end: viralReferenceSeconds(form, maxSeconds) }] : []
  return viralCaptions(form.refVideo, windows).map((text, index) => ({
    text, key: windows.length <= 1 ? 'transcript' : 'transcript' + (index + 1),
  }))
}

export function estimateViralVideoCost(
  form: ViralVideoForm,
  model: ModelOption | undefined,
  models: ModelOption[],
  keyframeModel?: ModelOption,
): ViralCostBreakdown {
  const supportsR2V = usesViralReferenceVideo(form, model)
  const caps = videoCaps(model)
  const resolution = fitOption(form.resolution, caps.resolutions, 'last')
  const duration = caps.durations.includes(form.duration) ? form.duration : caps.durations[caps.durations.length - 1]
  const refSec = supportsR2V && model?.billReferenceVideo
    ? Math.ceil(viralReferenceSeconds(form, model.maxReferenceVideoSeconds))
    : 0
  const parts = supportsR2V && form.direction?.followSource ? viralSegments(form.direction.shots, model, form.direction.revealShot) : []
  const calls = parts.length ? parts.map(p => ({
    duration: p.duration,
    refSec: model?.billReferenceVideo ? Math.min(15, Math.ceil(toSeconds((p.end - p.start) * 1000))) : 0,
  })) : [{ duration, refSec }]
  const vision = billableUsd(callPrice('vision', undefined, models))
  const analyzeUsd = vision * calls.length
  // The server reserves a vision call for a talent_pack and settles actual usage.
  const talentCount = viralTalents(form).length
  const talentUsd = talentCount * vision
  const look = (form.direction?.garmentLook || form.direction?.continuity) && canUseViralLook(form.direction, supportsR2V)
  const hasReveal = parts.some(p => p.productState === 'before') && parts.some(p => p.productState !== 'before')
  const imageCount = look ? viralLookReferences(form, keyframeModel, !!form.directorFrame || !!directorFrameWindow(form, keyframeModel)).length : viralImageSlots(form).length + talentCount
  const beforeRefs = look && hasReveal ? viralBeforeLookReferences(form).length +
    Number(!form.directorFrameBefore && !!directorBeforeFrameWindow(form, keyframeModel)) : 0
  const beforeLookUsd = beforeRefs > 0 ? billableUsd(callPrice('image', keyframeModel?.code, models, '2K', 5, beforeRefs)) : 0
  const keyframeUsd = (supportsR2V && !look ? 0 : billableUsd(callPrice('image', keyframeModel?.code, models, '2K', 5, imageCount))) + beforeLookUsd
  const videoUsd = calls.reduce((sum, c) => sum + billableUsd(callPrice('video', model?.code || form.model, models, resolution, c.duration, 0, c.refSec)), 0)
  return {
    analyzeUsd,
    talentUsd,
    keyframeUsd,
    videoUsd,
    totalUsd: Math.round((analyzeUsd + talentUsd + keyframeUsd + videoUsd) * 1e6) / 1e6,
    refVideoBilledSec: calls.reduce((sum, c) => sum + c.refSec, 0),
    supportsR2V,
  }
}

/**
 * Analyze the video, product images and optional cast. Models with direct reference support receive both
 * video and image inputs. Others generate a first frame and use it for video generation.
 */
export function viralVideoRecipe(form: ViralVideoForm, canUseR2V: boolean, maxRefSeconds?: number, model?: ModelOption, keyframeModel?: ModelOption): Recipe {
  const supportsR2V = canUseR2V && !form.direction?.styleOnly
  const d = form.direction
  const parts = supportsR2V && d?.followSource ? viralSegments(d.shots, model, d.revealShot) : []
  const hasBeforeReveal = parts.some(p => p.productState === 'before') && parts.some(p => p.productState !== 'before')
  if (d?.director && (!parts.length || d.customShots || d.garmentLook)) throw new Error('跟随原片需要支持参考视频的模型')
  const look = d?.garmentLook || d?.continuity
  if (d?.continuity && (d.garmentLook || !canUseViralLook(d, supportsR2V) || !parts.length)) throw new Error('统一参考图需要跟随原片并选择出镜人物')
  if (look && (!canUseViralLook(d, supportsR2V) || !parts.length)) throw new Error(VIRAL_LOOK_MODE_ERROR)
  const captions = captionSlots(form, supportsR2V, maxRefSeconds, model)
  const hasTranscript = captions.length === 1 && !!captions[0].text
  const cast = viralTalents(form)
  const images = viralImageSlots(form)
  const imageLinks = viralReferences(form).map(({ from }) => ({ port: 'refs', from }))
  const roleArgs = { reference_roles: viralReferenceRoles(form) }
  const inputs: RecipeInput[] = [
    { key: 'ref_video', label: '参考视频', kind: 'video' },
    ...images.map(({ key, label }) => ({ key, label, kind: 'image' as const })),
    ...captions.filter(c => c.text).map(({ key }) => ({ key, label: '原视频字幕', kind: 'text' as const })),
  ]
  // Only request optional angles when the catalog explicitly reports spare
  // capacity. First-frame image models quote by reference count.
  const capacity = supportsR2V ? model?.referenceImageLimit ?? model?.maxRefs ?? 0 : 0
  const leadViews = look ? 1 : Math.max(1, Math.min(3, capacity - images.length - cast.length + 1))
  const nodes: RecipeNode[] = cast.map(({ ref, id }, i) => ({
    ref,
    name: ref === 'supporting' ? '出镜配角' : '出镜角色',
    tool: 'talent_pack',
    args: { talent_id: id, max_views: ref === 'talent' ? leadViews : 1 },
    dx: 0,
    dy: -420 * (i + 1),
    links: [],
  }))
  if (look) {
    const refs = viralLookReferences(form, keyframeModel)
    const paired = refs.some(r => r.role === 'supporting')
    const composition = refs.some(r => r.role === 'composition')
    if (composition) inputs.push({ key: 'director_frame', label: '原片构图参考', kind: 'image' })
    const prompt = d.continuity ? [
      paired
        ? 'Match the COMPOSITION frame at full scale, with the same camera, spacing, contact points, backdrop and light. Replace the demonstrator with the adult PRESENTER wearing PRODUCT. Replace the other person with the SUPPORTING ACTOR in the counterpart’s costume. Preserve both positions and distinct faces. No source faces, extra people, graphics or montage.'
        : composition
        ? 'Create one clean photorealistic production still. Match the COMPOSITION frame’s exact camera height, lens, crop, pose, gaze, hand contact, props, light direction and full-color scene. Remove the old product, wearer and any extra people. Show only the adult PRESENTER with the new PRODUCT already in use. No text, graphics or montage.'
        : 'Create a single photorealistic production still for use across all shots. One adult lead only, face clear in a natural three-quarter view, product fully visible in use. No text, graphics, montage or extra people.',
      refs.some(ref => ref.role === 'presenter')
        ? 'Keep the PRESENTER identity. Ignore their background and styling.'
        : 'Create one distinctive adult lead. Never copy the mannequin or the wearer in a product photo.',
      'PRODUCT controls only the featured item, even if it is worn. For hairpieces reproduce its hairline, part, length, strand pattern, fullness and color in place of the lead’s own hair. Preserve visible identifying details.',
      paired && 'Use the SUPPORTING ACTOR photo only for the counterpart, never for the lead.',
      composition
        ? 'Use only the PRESENTER for the lead’s face, skin tone and build. Never copy the source face or hairpiece. For a wig, fit it naturally along the new wearer’s hairline. Preserve the source set, palette and clothing unless replaced by PRODUCT, SETTING or WARDROBE.'
        : 'Use the supplied SETTING and WARDROBE when provided. Otherwise choose a plausible lived-in set and coordinated outfit. Show enough context to establish light direction, palette and background landmarks.',
      d.sceneText.trim() && 'Setting: ' + d.sceneText.trim().slice(0, 320),
      d.outfitText.trim() && 'Outfit: ' + d.outfitText.trim().slice(0, 320),
      form.prompt.trim() && 'Product and styling notes: ' + form.prompt.trim().slice(0, 450),
      composition && !paired && cast.some(actor => actor.role === 'supporting') &&
        'For this still only, omit the counterpart. Keep the demonstrator at the original position and scale with empty space for the counterpart.',
    ].filter(Boolean).join(' ') : [
      'Wear the supplied garment on the lead in one photorealistic, front-facing fitting photograph of a single adult.',
      refs.some(ref => ref.role === 'presenter')
        ? 'Use the exact adult in the PRESENTER photo, preserving face, hair and build. Ignore their clothing.'
        : 'Create one natural-looking adult model. Do not copy the wearer or mannequin in the PRODUCT photos.',
      'Use only the PRODUCT photos for the garment. Match the complete silhouette, neckline, straps or sleeves, hem length, colors, materials, pattern, trim and every decoration in its exact place.',
      'Show the whole garment unobstructed in a relaxed standing pose, arms away from the body, under neutral studio lighting against a plain light gray backdrop. No extra layers over the product, props, text, graphics, collage or alternate views.',
    ].join(' ')
    nodes.push({
      ref: 'look', name: d.continuity ? (hasBeforeReveal ? '盛装统一参考图' : '统一参考图') : '试穿定妆图', tool: 'generate_image', dx: 0, dy: 0,
      args: {
        prompt, reference_roles: refs.map(ref => ref.role).join(','),
        resolution: '2K', count: 1, aspect_ratio: form.aspectRatio || '9:16',
      },
      links: refs.map(({ from }) => ({ port: 'refs', from })),
    })
  }
  const beforeLookRefs = look && hasBeforeReveal ? viralBeforeLookReferences(form) : []
  const hasBeforeLook = beforeLookRefs.length > 0
  if (hasBeforeLook) {
    const hasBeforeComp = beforeLookRefs.some(r => r.role === 'composition')
    const hasBeforeScene = beforeLookRefs.some(r => r.role === 'scene')
    if (hasBeforeComp) inputs.push({ key: 'director_frame_before', label: '变身前构图参考', kind: 'image' })
    const beforePrompt = [
      'Create one clean photorealistic BEFORE-TRANSFORMATION candid still of the exact same adult PRESENTER.',
      hasBeforeScene
        ? 'Preserve the exact room layout, furniture, background landmarks and light direction from SETTING so the before and after shots occur in the same room.'
        : 'Keep the same natural indoor room and lighting.',
      hasBeforeComp
        ? 'Match the COMPOSITION frame’s exact camera height, lens, crop, pose, gaze and hand placement.'
        : 'Show a relaxed, casual everyday portrait pose.',
      'Show the presenter bare-faced or with very minimal natural makeup, relaxed everyday hair and simple plain casual homewear (plain solid-color cotton T-shirt and relaxed shorts).',
      'Completely omit any glam outfit, dress, hat, bag, heels or featured product. Never copy cartoon prints, logos, text or brand graphics from the composition frame. No text, graphics or montage.',
    ].join(' ')
    nodes.push({
      ref: 'look_before', name: '变身前铺垫参考图', tool: 'generate_image', dx: 0, dy: -220,
      args: {
        prompt: beforePrompt, product_state: 'before',
        reference_roles: beforeLookRefs.map(ref => ref.role).join(','),
        resolution: '2K', count: 1, aspect_ratio: form.aspectRatio || '9:16',
      },
      links: beforeLookRefs.map(({ from }) => ({ port: 'refs', from })),
    })
  }
  const sharedNodes = nodes.length
  const analyzeLinks = [
    { port: 'video', from: 'in:ref_video' },
    ...imageLinks,
    ...(hasTranscript ? [{ port: 'transcript', from: 'in:transcript' }] : []),
  ]
  nodes.push({
    ref: 'analyze',
    name: '爆款拆解与脚本',
    tool: 'analyze_video',
    args: {
      ...roleArgs,
      ...(form.direction ? { direction: viralDirectionPrompt(form.direction, cast.some(actor => actor.role === 'supporting')) } : {}),
      brief: form.prompt.trim(),
      language: form.language || 'en',
      duration: String(form.duration || 10),
      aspect_ratio: form.aspectRatio || '9:16',
      mode: supportsR2V ? 'r2v' : 'first_frame',
      reference_intent: d?.styleOnly ? 'style' : 'shots',
      ...(form.model ? { target_model: form.model } : {}),
    },
    dx: 460,
    dy: 0,
    links: analyzeLinks,
  })
  const refVideoSeconds = supportsR2V ? viralReferenceSeconds(form, maxRefSeconds) : 0
  if (supportsR2V) {
    nodes.push({
      ref: 'video',
      name: '复刻同款视频',
      tool: 'generate_video',
      args: {
        prompt: '',
        model: form.model || undefined,
        duration: form.duration || 10,
        resolution: form.resolution || '720p',
        aspect_ratio: form.aspectRatio || '9:16',
        language: form.language || 'en',
        generate_audio: true,
        ...roleArgs,
        // The initial excerpt may be shorter than the source. Retain its
        // uncut length for a later duration or model change on the canvas.
        ...(!parts.length && form.refVideo?.duration ? { reference_source_seconds: form.refVideo.duration } : {}),
        ...(refVideoSeconds > 0 ? { reference_video_seconds: refVideoSeconds } : {}),
      },
      dx: 1220,
      dy: 0,
      links: [
        { port: 'ref_videos', from: 'in:ref_video' },
        ...imageLinks,
        { port: 'prompt_in', from: 'op:analyze' },
      ],
    })
  } else {
    nodes.push({
      ref: 'keyframe',
      name: '原创开场首帧',
      tool: 'generate_image',
      args: {
        prompt: '',
        aspect_ratio: form.aspectRatio || '9:16',
        ...roleArgs,
        resolution: '2K',
        count: 1,
      },
      dx: 1120,
      dy: -160,
      links: [
        ...imageLinks,
        { port: 'prompt_in', from: 'op:analyze' },
      ],
    })
    nodes.push({
      ref: 'video',
      name: '复刻同款视频',
      tool: 'generate_video',
      args: {
        prompt: '',
        model: form.model || undefined,
        duration: form.duration || 10,
        resolution: form.resolution || '720p',
        aspect_ratio: form.aspectRatio || '9:16',
        language: form.language || 'en',
        generate_audio: true,
      },
      dx: 1860,
      dy: 0,
      links: [
        { port: 'first', from: 'op:keyframe' },
        { port: 'prompt_in', from: 'op:analyze' },
      ],
    })
  }

  if (d && parts.length) {
    const [analysis, video] = nodes.splice(sharedNodes)
    const beforeLeadRefs = viralReferences(form).filter(r => r.role === 'presenter')
    const links = parts.map((part, index) => {
      const n = index + 1
      const window = { reference_start: part.start, reference_end: part.end }
      const dy = index * 900
      if (part.productState === 'before') {
        const beforeRefs = [
          ...(hasBeforeLook ? [{ from: 'op:look_before', role: 'continuity' as const }] : []),
          ...beforeLeadRefs,
        ]
        const beforeRoles = { reference_roles: beforeRefs.map(r => r.role).join(','), product_state: 'before' }
        const rawDir = viralDirectionPrompt({ ...d, continuity: hasBeforeLook, shots: part.shots }, false)
        const direction = 'Before-transformation setup segment: show the lead bare-faced or in minimal natural makeup and plain casual homewear. Do NOT show the featured product or glam outfit yet.\n'
          + rawDir.replace(/The supplied product is the only featured product\. ?/g, '').replace(/PRODUCT governs [^\n]+/g, '')
        nodes.push({
          ...analysis, ref: 'analyze' + n, name: analysis.name + ' · ' + n, dy,
          links: [
            { port: 'video', from: 'in:ref_video' },
            ...beforeRefs.map(({ from }) => ({ port: 'refs', from })),
            ...(captions.length > 1 && captions[index].text ? [{ port: 'transcript', from: 'in:' + captions[index].key }] : []),
          ],
          args: { ...analysis.args, ...beforeRoles, ...window, direction, duration: String(part.duration) },
        }, {
          ...video, ref: 'video' + n, name: video.name + ' · ' + n, dy,
          args: { ...video.args, ...beforeRoles, ...window, duration: part.duration, reference_video_seconds: Math.min(15, toSeconds((part.end - part.start) * 1000)) },
          links: [
            { port: 'ref_videos', from: 'in:ref_video' },
            ...beforeRefs.map(({ from }) => ({ port: 'refs', from })),
            { port: 'prompt_in', from: 'op:analyze' + n },
          ],
        })
        return { port: 'clips', from: 'op:video' + n }
      }
      // A portrait in later takes can bring an off-camera speaker back into frame.
      // The duet preset assigns the supporting actor to the opening exchange.
      const offscreen = !d.director && index > 0 && cast.some(actor => actor.role === 'supporting')
      const roles = offscreen ? { reference_roles: roleArgs.reference_roles.replace(/,supporting$/, '') } : {}
      const visible = (link: { from: string }) => !offscreen || link.from !== 'op:supporting'
      let direction = viralDirectionPrompt({ ...d, shots: part.shots }, cast.some(actor => actor.role === 'supporting') && !offscreen)
      if (offscreen) direction = 'Only the lead is visible for this entire clip. All replies from the other speaker are off camera. Keep the lead’s lips still during those replies.\n' + direction
      nodes.push({
        ...analysis, ref: 'analyze' + n, name: analysis.name + ' · ' + n, dy,
        links: [
          ...analysis.links.filter(visible),
          ...(captions.length > 1 && captions[index].text ? [{ port: 'transcript', from: 'in:' + captions[index].key }] : []),
        ],
        args: { ...analysis.args, ...roles, ...window, direction, duration: String(part.duration) },
      }, {
        ...video, ref: 'video' + n, name: video.name + ' · ' + n, dy,
        args: { ...video.args, ...roles, ...window, duration: part.duration, reference_video_seconds: Math.min(15, toSeconds((part.end - part.start) * 1000)) },
        links: video.links.filter(visible).map(link => link.from === 'op:analyze' ? { ...link, from: 'op:analyze' + n } : link),
      })
      return { port: 'clips', from: 'op:video' + n }
    })
    const seamTransitions = hasBeforeReveal
      ? parts.slice(1).map(p => {
        if (!p.revealBoundary) return ''
        const tr = d.revealTransition || ''
        if (tr === 'flash' || tr === 'fade_white' || tr === 'fade_black') return tr
        if (tr === 'fade') return 'fade_white'
        return ''
      })
      : []
    const hasTransitions = seamTransitions.some(Boolean)
    const nonverbalReveal = hasBeforeReveal && !parts.some(p => p.shots.some(s => s.speech.trim())) && !captions.some(c => c.text.trim())
    const joinLinks = nonverbalReveal ? [...links, { port: 'soundtrack', from: 'in:ref_video' }] : links
    nodes.push({
      ref: 'join', name: '成片', tool: 'concat_video', links: joinLinks, dx: 2000, dy: (parts.length - 1) * 450,
      args: {
        fps: form.refVideo?.fps === 24 || form.refVideo?.fps === 25 ? form.refVideo.fps : 30,
        viral_durations: parts.map(p => toSeconds((p.end - p.start) * 1000)),
        ...(hasTransitions && { viral_transitions: seamTransitions }),
        ...(nonverbalReveal && { audio_mode: 'source' }),
        ...(d.director && { viral_director: true, viral_continuous_at: directorHandoffs(form, model) }),
      },
    })
  }
  return {
    id: 'viral-video-clone',
    name: 'TikTok 带货视频爆款复刻',
    desc: '按参考视频的风格拍摄，用自己的商品、模特、场景和服装，逐镜调整动作与口播。',
    category: '视频',
    builtin: true,
    inputs,
    nodes,
  }
}

export interface CompiledViralVideo {
  recipe: Recipe
  graph: ServerGraph
  bindings: Record<string, FlowValue[]>
  supportsR2V: boolean
}

/** Compile the shared FlowRun graph and slot bindings for direct execution and canvas editing. */
export function compileViralVideo(
  form: ViralVideoForm,
  model?: ModelOption,
  defaultModel?: (modality: 'image' | 'video' | 'text' | 'vision') => string | undefined,
  keyframeModel?: ModelOption,
): CompiledViralVideo {
  const error = viralDirectionError(form, model, keyframeModel)
  if (error || !form.refVideo) throw new Error(error)
  const supportsR2V = usesViralReferenceVideo(form, model)
  const recipe = viralVideoRecipe(form, supportsR2V, model?.maxReferenceVideoSeconds, model, keyframeModel)
  // A saved canvas recipe must retain the same paid still model as the quote.
  const stillCode = keyframeModel?.code || defaultModel?.('image')
  if (stillCode) {
    for (const node of recipe.nodes) {
      if (node.ref === 'look' || node.ref === 'look_before') node.args.model = stillCode
    }
  }
  const graph = compileRecipe(recipe, {
    outputs: {
      final: form.direction?.followSource ? 'node:join' : 'node:video',
      blueprint: form.direction?.followSource ? 'node:analyze1' : 'node:analyze',
      ...(supportsR2V ? {} : { keyframe: 'node:keyframe' }),
    },
    defaultModel: kind => kind === 'image' && keyframeModel ? keyframeModel.code : defaultModel?.(kind),
  })
  const bindings: Record<string, FlowValue[]> = {
    ref_video: [{
      kind: 'video',
      url: form.refVideo.url,
      width: form.refVideo.width,
      height: form.refVideo.height,
      label: form.refVideo.name,
    }],
  }
  for (const { key, image, label } of viralImages(form)) {
    bindings[key] = [{
      kind: 'image',
      url: image.url,
      width: image.width,
      height: image.height,
      label: image.name || label,
    }]
  }
  if (form.directorFrame && recipe.inputs.some(input => input.key === 'director_frame')) {
    const { url, width, height } = form.directorFrame
    bindings.director_frame = [{ kind: 'image', url, width, height, label: '原片构图参考' }]
  }
  if (form.directorFrameBefore && recipe.inputs.some(input => input.key === 'director_frame_before')) {
    const { url, width, height } = form.directorFrameBefore
    bindings.director_frame_before = [{ kind: 'image', url, width, height, label: '变身前构图参考' }]
  }
  for (const { key, text } of captionSlots(form, supportsR2V, model?.maxReferenceVideoSeconds, model)) {
    if (text) bindings[key] = [{ kind: 'text', text, label: '原视频字幕' }]
  }
  return { recipe, graph, bindings, supportsR2V }
}

/** Build the opening instruction for the canvas agent in conversation mode. */
export function buildViralAgentPrompt(form: ViralVideoForm, model?: ModelOption): string {
  if (form.direction?.continuity) throw new Error('统一参考图需要跟随原片并选择出镜人物')
  if (form.direction?.garmentLook === true) throw new Error(VIRAL_LOOK_MODE_ERROR)
  const error = viralDirectionError(form, model)
  if (error) throw new Error(error)
  const lang = viralLanguageLabel(form.language)
  const parts = [
    `请帮我复刻画布上的爆款参考视频，用我的产品图（${form.product?.name || '商品图'}）替换原片商品，生成一条原创的 ${form.aspectRatio}、${form.duration} 秒、${form.resolution} ${lang}带货短视频。`,
  ]
  if (model) {
    parts.push(`优先使用视频模型：${model.label}（${usesViralReferenceVideo(form, model) ? '支持参考视频直复刻' : '请先生成原创开场首帧再转视频'}）。`)
  }
  if (!usesViralReferenceVideo(form, model)) {
    const analysis = form.direction?.styleOnly
      ? '参考视频仅供 analyze_video 拆解风格'
      : '请用 analyze_video 拆解原片分镜，将开场构图写入 first_frame_prompt，将逐镜动作与时间写入 video_prompt'
    parts.push(analysis + '，mode=first_frame。请用所有参考图和 first_frame_prompt 生成首帧，视频生成时仅使用这张首帧和 video_prompt，禁止传入原视频。')
  }
  const references = viralImages(form).map(({ label, image }) => label + '「' + image.name + '」')
  if (references.length) parts.push('按顺序绑定参考图：' + references.join('、') + '。每张图只用于指定用途。')
  const cast = viralTalents(form)
  if (cast.length) {
    const roles = cast.map(({ role, name }) => (role === 'presenter' ? '主角' : '配角') + (name ? '「' + name + '」' : ''))
    parts.push(`使用画布上已添加的${roles.join('、')}，按此顺序各取一张正面基准图放在参考图末尾。`)
    if (cast.some(actor => actor.role === 'supporting')) parts.push(form.direction?.director ? '由主角演示或试戴商品，配角按原片的出镜时间和动作参与。' : '由主角演示或试戴商品，配角仅参与开场互动。')
  }
  const imageTool = usesViralReferenceVideo(form, model) ? 'generate_video' : 'generate_image'
  parts.push('analyze_video 使用 reference_intent=' + (form.direction?.styleOnly ? 'style' : 'shots') + '。')
  parts.push('analyze_video 和 ' + imageTool + ' 按相同顺序连接参考图片，同商品多角度按原顺序逐图标注。reference_roles=' + viralReferenceRoles(form))
  if (form.direction?.followSource) {
    const segments = viralSegments(form.direction.shots, model)
    parts.push('按以下原速区间分别拆解和生成，按原片时间裁去片尾余量后顺序合成。' + JSON.stringify(segments.map(s =>
      ({ reference_start: s.start, reference_end: s.end, duration: s.duration }))))
  }
  if (form.direction) parts.push(viralDirectionPrompt(form.direction, cast.some(actor => actor.role === 'supporting')))
  if (form.prompt.trim()) {
    parts.push(`产品卖点与补充要求：${form.prompt.trim()}`)
  }
  parts.push('请先调用 analyze_video 拆解爆款钩子和目标语言口播稿，再完成同款带货视频生成。')
  return parts.join('\n')
}
