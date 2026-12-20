import type { ModelOption } from '@/lib/models'

/**
 * Derive ratios, quality tiers, reference limits and video sizes from the active model. Prefer published
 * resolution prices and fall back to family defaults.
 */

/** Fourteen Nano Banana ratios, including extra-wide and extra-tall formats. */
export const BANANA_ASPECTS = ['1:1', '2:3', '3:2', '3:4', '4:3', '4:5', '5:4', '9:16', '16:9', '21:9', '1:4', '4:1', '1:8', '8:1']
export const COMMON_ASPECTS = ['1:1', '3:4', '4:3', '9:16', '16:9', '2:3', '3:2', '21:9']
export const VIDEO_ASPECTS = ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9']
export const VIDEO_DURATIONS = [4, 5, 6, 8, 10, 12, 15]

export type ImageRes = '1K' | '2K' | '4K' | '8K'

export interface ImageCaps {
  aspects: string[]
  resolutions: ImageRes[]
  maxRefs: number
  /** Reliable text rendering for posters and text edits. */
  text: boolean
  /** Recommended newer models such as Nano Banana 3. */
  flagship: boolean
}

export interface VideoCaps {
  resolutions: string[]
  durations: number[]
  endFrame: boolean
  requiresImage: boolean
  maxReferenceVideos: number
  maxReferenceAudios: number
  billReferenceVideo: boolean
}

function key(m?: ModelOption | null): string {
  return m ? `${m.code} ${m.id}`.toLowerCase() : ''
}

export function isBanana(m?: ModelOption | null): boolean {
  return /nano-banana|gemini/.test(key(m))
}

export function imageCaps(m?: ModelOption | null): ImageCaps {
  const caps = familyCaps(m)
  // Catalogs that declare their options are authoritative.
  if (m?.aspectRatios?.length) caps.aspects = m.aspectRatios
  const declared = (m?.resolutions ?? []).map((r) => r.toUpperCase()).filter((r): r is ImageRes => ['1K', '2K', '4K', '8K'].includes(r))
  if (declared.length) return { ...caps, resolutions: declared }
  const tiers = m?.pricing?.image
  if (!tiers) return caps
  const available = new Set(Object.entries(tiers).filter(([, price]) => price > 0).map(([tier]) => tier.toUpperCase()))
  const resolutions = (['1K', '2K', '4K', '8K'] as ImageRes[]).filter(tier => available.has(tier))
  return resolutions.length ? { ...caps, resolutions } : caps
}

// Mirror rustai.AutomaticImageSize. Only these routes reject fixed tiers.
// Other flat-price models still accept explicit resolutions.
export function automaticImageSize(code?: string): boolean {
  return /^(?:sx-)?(?:muse-image|anima-v1)$/i.test(code?.trim() ?? '')
}

export function imageSizeOptions(model?: ModelOption): string[] {
  return automaticImageSize(model?.code) ? ['auto'] : imageCaps(model).resolutions
}

export function imageSizeLabel(size: string) {
  return size === 'auto' ? '自动尺寸' : size
}

/** Prefer common tiers in apps and show the actual tier when only lower resolutions exist. */
export function marketResolutions(model?: ModelOption, code = model?.code): string[] {
  if (automaticImageSize(code)) return ['auto']
  const { resolutions } = imageCaps(model)
  const common = resolutions.filter(v => v === '2K' || v === '4K')
  return common.length ? common : resolutions
}

function familyCaps(m?: ModelOption | null): ImageCaps {
  const k = key(m)
  const maxRefs = m?.maxRefs || 14
  if (/muse-image-2/.test(k)) return { aspects: COMMON_ASPECTS, resolutions: ['1K', '2K'], maxRefs: 10, text: false, flagship: false }
  if (/nano-banana-2-lite/.test(k)) return { aspects: BANANA_ASPECTS, resolutions: ['1K'], maxRefs: 8, text: true, flagship: false }
  if (/nano-banana|gemini/.test(k)) {
    const eightK = /wavespeed/.test(k) && /nano-banana-3/.test(k)
    return {
      aspects: BANANA_ASPECTS,
      resolutions: eightK ? ['1K', '2K', '4K', '8K'] : ['1K', '2K', '4K'],
      maxRefs,
      text: true,
      flagship: /nano-banana-3|nano-banana-pro/.test(k),
    }
  }
  if (/seedream|grok-imagine-image/.test(k)) return { aspects: COMMON_ASPECTS, resolutions: ['1K', '2K'], maxRefs, text: false, flagship: false }
  if (/gpt-image-2\.6-economy/.test(k)) return { aspects: COMMON_ASPECTS, resolutions: ['1K'], maxRefs, text: true, flagship: false }
  if (/gpt-image|gpt26|gpt25/.test(k)) return { aspects: COMMON_ASPECTS, resolutions: ['1K', '2K', '4K'], maxRefs, text: true, flagship: false }
  return { aspects: m ? COMMON_ASPECTS : BANANA_ASPECTS, resolutions: ['1K', '2K', '4K'], maxRefs, text: false, flagship: false }
}

/** Intersect capabilities across all comparison selections. */
export function sharedImageCaps(models: Array<ModelOption | undefined>): ImageCaps {
  const list = models.filter(Boolean) as ModelOption[]
  if (!list.length) return imageCaps(null)
  return list.map(imageCaps).reduce((a, b) => ({
    aspects: a.aspects.filter((x) => b.aspects.includes(x)),
    resolutions: a.resolutions.filter((x) => b.resolutions.includes(x)),
    maxRefs: Math.min(a.maxRefs, b.maxRefs),
    text: a.text && b.text,
    flagship: a.flagship && b.flagship,
  }))
}

export function videoCaps(m?: ModelOption | null): VideoCaps {
  const k = key(m)
  const tierKeys = Object.entries(m?.pricing?.second ?? {})
    .filter(([, price]) => price > 0)
    .map(([tier]) => tier.toLowerCase())
    .sort((a, b) => (parseInt(a, 10) || 0) - (parseInt(b, 10) || 0))
  let resolutions = tierKeys.length ? tierKeys : ['480p', '720p', '1080p']
  if (!tierKeys.length) {
    if (/minimax-h3-v2/.test(k)) resolutions = ['480p', '768p', '1080p']
    else if (/minimax/.test(k)) resolutions = ['768p']
    else if (/magi/.test(k)) resolutions = ['1080p']
    else if (/seedance-2\.0-(mini|fast)|seedance-2\.5-flash/.test(k)) resolutions = ['480p', '720p']
    else if (/kling-4\.0-flash/.test(k)) resolutions = ['720p']
    else if (/kling/.test(k)) resolutions = ['720p', '1080p']
    else if (/gemini-omni|veo/.test(k)) resolutions = ['720p', '1080p']
  }
  let durations = VIDEO_DURATIONS
  if (/muse-video-2/.test(k)) {
    resolutions = ['720p']
    durations = Array.from({length: 27}, (_, i) => i + 4)
  } else if (/seedance-2\.6/.test(k)) {
    resolutions = ['720p', '1080p', '4k'].filter(r => tierKeys.includes(r) || (!tierKeys.length && r === '720p'))
    durations = Array.from({length: 27}, (_, i) => i + 4)
  } else if (/veo/.test(k)) durations = [4, 6, 8]
  else if (/sora/.test(k)) durations = [4, 8, 12]
  else if (/grok/.test(k)) durations = [5, 8, 10]
  else if (/kling/.test(k)) durations = [5, 10]
  if (m?.resolutions?.length) resolutions = m.resolutions.map((r) => r.toLowerCase())
  if (m?.durations?.length) durations = m.durations
  return {
    resolutions,
    durations,
    endFrame: !!m?.endFrame,
    requiresImage: !!m?.requiresImage,
    maxReferenceVideos: m?.maxReferenceVideos ?? 0,
    maxReferenceAudios: m?.maxReferenceAudios ?? 0,
    billReferenceVideo: !!m?.billReferenceVideo,
  }
}

/**
 * Replace unsupported settings after a model change. Prefer the highest quality and the first aspect
 * ratio.
 */
export function fitOption<T extends string>(value: T, options: T[], prefer: 'first' | 'last' = 'first'): T {
  if (options.includes(value)) return value
  return prefer === 'last' ? options[options.length - 1] : options[0]
}
