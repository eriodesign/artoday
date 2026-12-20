import { stripModelRoute, publicStatusText } from './brand'
import { wholeCredits } from '@/lib/credits'
import { useAuthStore } from '@/stores/auth'
import { creditUnitFor, intlLocaleFor } from '@/i18n'
import { currentLocale, t } from '@/stores/locale'
/**
 * 引擎模型目录归一化：把网关返回的原始模型条目整理成 UI 可直接使用的选项。
 *
 * - 统一使用 `code` 作为请求时的模型标识（同一个 id 可能对应多条线路）。
 * - 展示名去掉上游渠道前缀，只保留模型家族与版本，并标注所属厂商。
 * - 能力（多图参考、首尾帧、仅图生视频、工具调用）以后端字段为准，缺失时按命名推断。
 */

export type Modality = 'text' | 'vision' | 'image' | 'video' | 'audio'

export interface EngineModel {
  id: string
  code: string
  display_name?: string
  channel?: string
  provider?: string
  vendor?: string
  modality: Modality
  pricing?: {
    unit?: string
    ref?: number
    image?: Record<string, number>
    second?: Record<string, number>
    reference_second?: Record<string, number>
    per_second?: number
    per_1k_chars?: number
    input?: number
    output?: number
  }
  price_source?: 'public' | 'account'
  estimated_usd?: number
  capabilities?: string[]
  max_refs?: number
  max_refs_unknown?: boolean
  max_reference_videos?: number
  max_reference_audios?: number
  max_reference_video_seconds?: number
  bill_reference_video?: boolean
  supports_vision?: boolean
  is_default?: boolean
  /** Routes of the same model share a family (fallbacks switch within it). */
  family?: string
  /** Jobs the gateway prefers this model for: agent, edit, image_to_video… */
  roles?: string[]
  aspect_ratios?: string[]
  resolutions?: string[]
  durations?: number[]
}

export interface ModelOption {
  code: string
  id: string
  modality: Modality
  label: string
  brand: string
  official?: boolean
  variant?: string
  routeRole?: string
  capabilities?: string[]
  pricing?: EngineModel['pricing']
  price: number
  maxRefs: number
  /** Video models may explicitly disallow images. Older catalogs omit this field. */
  referenceImageLimit?: number
  /** 最多支持几条参考视频（0 = 不支持视频直参考，自动走拆解+首帧方案） */
  maxReferenceVideos: number
  /** 最多支持几条参考音频 */
  maxReferenceAudios: number
  /** 参考视频总时长上限（秒） */
  maxReferenceVideoSeconds: number
  /** 上游是否按「生成时长 + 参考视频时长」叠加计费 */
  billReferenceVideo: boolean
  /** 只能图生视频（必须提供首帧） */
  requiresImage: boolean
  /** 支持首尾帧（end frame） */
  endFrame: boolean
  /** 文本模型是否支持工具调用（智能体规划需要） */
  tools: boolean
  vision: boolean
  fast: boolean
  /** 引擎在该模态下的默认模型（「自动」时实际使用它） */
  isDefault: boolean
  family?: string
  roles?: string[]
  /** Catalog-declared options; empty when the catalog predates them. */
  aspectRatios?: string[]
  resolutions?: string[]
  durations?: number[]
}

/** 「自动」= 交给后端按模态选择默认模型 */
export const AUTO_MODEL = ''

const UPPER_WORDS: Record<string, string> = {
  gpt: 'GPT',
  glm: 'GLM',
  flux: 'FLUX',
  llm: 'LLM',
  ai: 'AI',
  minimax: 'MiniMax',
  deepseek: 'DeepSeek',
  happywan: 'HappyWan',
  o3: 'O3',
  h3: 'H3',
  std: 'Std',
  hd: 'HD',
  pro: 'Pro',
  v2: 'V2',
  v3: 'V3',
  v4: 'V4',
  lipsync: 'Lipsync',
  elevenlabs: 'ElevenLabs',
}

function titleWord(w: string): string {
  if (!w) return w
  if (UPPER_WORDS[w]) return UPPER_WORDS[w]
  if (/^v?\d/.test(w)) return w
  return w.charAt(0).toUpperCase() + w.slice(1)
}

export function prettyModelName(id: string, channel?: string): string {
  if (/^mock-(agent|image|video|speech)$/i.test(id)) return 'Demo ' + titleWord(id.slice(5))
  const raw = stripModelRoute(id, channel).toLowerCase().replace(/_/g, '-')
    .replace(/^(kling|wan|veo|seedance)-?(\d)(\d)(?=-|$)/, '$1-$2.$3')
  const parts = raw.split('/')
  let core = parts.length >= 2 && !/^(?:edit|text-to-image|image-to-video|text-to-video|reference-to-video)$/.test(parts[1]) ? parts[1] : parts[0]
  const tail = parts.length >= 3 ? parts.slice(2).join('-') : ''
  if (parts.length >= 2 && core === 'any-llm') core = tail ? `any-llm-${tail}` : core
  if (tail.includes('flash') && !core.includes('flash')) core += '-flash'
  if (tail.includes('avatar') && !core.includes('avatar')) core += '-avatar'
  // claude-sonnet-5-5 → claude-sonnet-5.5
  core = core.replace(/(\D)-(\d+)-(\d+)$/, '$1-$2.$3')
  const name = core.split(/[- ]+/).filter(Boolean).map(titleWord).join(' ')
  return !name || publicStatusText(name) !== name ? '模型' : name
}

const BRAND_RULES: Array<[RegExp, string]> = [
  [/muse-(image|video)-2/, 'Meta'],
  [/flux|black-forest-labs/, 'Black Forest Labs'],
  [/glm|zhipu/, '智谱'],
  [/kimi|moonshot/, '月之暗面'],
  [/nano-banana|gemini|imagen|veo/, 'Google'],
  [/seedream|seedance|doubao/, '字节跳动'],
  [/kling/, '快手可灵'],
  [/claude/, 'Anthropic'],
  [/gpt|openai|sora|dall/, 'OpenAI'],
  [/happywan|wan-|wan\b|qwen|alibaba/, '阿里通义'],
  [/grok/, 'xAI'],
  [/deepseek/, 'DeepSeek'],
  [/minimax|hailuo/, 'MiniMax'],
  [/elevenlabs|eleven-v/, 'ElevenLabs'],
  [/sync\/lipsync|lipsync/, 'Sync'],
  [/magi/, 'Sand AI'],
  [/any-llm/, '聚合模型'],
]

function modelKey(m: Pick<ModelOption, 'id' | 'code'>) {
  return `${m.id || ''} ${m.code || ''}`.toLowerCase()
}

function hasCap(m: Pick<ModelOption, 'capabilities'>, cap: string) {
  return !!m.capabilities?.includes(cap)
}

export function isSpeechModel(m: Pick<ModelOption, 'id' | 'code' | 'modality' | 'capabilities'>) {
  return m.modality === 'audio' && (hasCap(m, 'speech') || hasCap(m, 'tts') || /speech-|eleven-v/.test(modelKey(m)))
}

export function isVoiceCloneModel(m: Pick<ModelOption, 'id' | 'code' | 'modality' | 'capabilities'>) {
  return m.modality === 'audio' && (hasCap(m, 'voice_clone') || /voice-clone/.test(modelKey(m)))
}

export function isVoiceDesignModel(m: Pick<ModelOption, 'id' | 'code' | 'modality' | 'capabilities'>) {
  return m.modality === 'audio' && (hasCap(m, 'voice_design') || /voice-design/.test(modelKey(m)))
}

export function isLipsyncModel(m: Pick<ModelOption, 'id' | 'code' | 'modality' | 'capabilities'>) {
  return m.modality === 'video' && (hasCap(m, 'lipsync') || /lipsync/.test(modelKey(m)))
}

export function isDubbingModel(m: Pick<ModelOption, 'id' | 'code' | 'modality' | 'capabilities'>) {
  return hasCap(m, 'audio_dubbing') || hasCap(m, 'video_dubbing') || /\/dubbing(?:-audio)?(?:\b|$)/.test(modelKey(m)) || /dubbing/.test((m.id || '').toLowerCase())
}

export function isGenerationVideoModel(m: Pick<ModelOption, 'id' | 'code' | 'modality' | 'capabilities'>) {
  return m.modality === 'video' && !isLipsyncModel(m) && !isDubbingModel(m)
}

export function modelBrand(idOrCode: string): string {
  const s = idOrCode.toLowerCase()
  for (const [re, brand] of BRAND_RULES) if (re.test(s)) return brand
  return '其他'
}

function isFast(s: string): boolean {
  return /flash|fast|mini|haiku|lite|turbo/.test(s)
}

function inferVideoRefCaps(m: EngineModel): {
  maxReferenceVideos: number
  maxReferenceAudios: number
  maxReferenceVideoSeconds: number
  billReferenceVideo: boolean
} {
  if (m.modality !== 'video') {
    return { maxReferenceVideos: 0, maxReferenceAudios: 0, maxReferenceVideoSeconds: 0, billReferenceVideo: false }
  }
  const key = `${m.id} ${m.code}`.toLowerCase()
  let maxVideos = m.max_reference_videos ?? 0
  let maxAudios = m.max_reference_audios ?? 0
  let maxSeconds = m.max_reference_video_seconds ?? 0
  let billRef = !!m.bill_reference_video
  // A zero from the catalog disables video references for this specific route,
  // even when another endpoint for the same model family accepts them.
  if (m.max_reference_videos == null) {
    if (key.includes('minimax-h3-v2')) {
      maxVideos = 3; maxAudios = maxAudios || 3; maxSeconds = maxSeconds || 15
    } else if (key.includes('seedance-2.5-flash') || key.includes('seedance-2-5-flash')) {
      maxVideos = 5; maxAudios = maxAudios || 3; maxSeconds = maxSeconds || 15; billRef = true
    } else if (key.includes('seedance-2.5') || key.includes('seedance-2-5')) {
      maxVideos = 10; maxAudios = maxAudios || 3; maxSeconds = maxSeconds || 15; billRef = true
    } else if (key.includes('seedance-2.0') || key.includes('seedance-2-0')) {
      maxVideos = 3; maxAudios = maxAudios || 3; maxSeconds = maxSeconds || 15; billRef = true
    } else if (key.includes('gemini-omni-1.2-flash') || key.includes('minimax-h3')) {
      maxVideos = 3; maxAudios = maxAudios || 3; maxSeconds = maxSeconds || 15
    } else if (key.includes('happywan')) {
      maxVideos = 10; maxSeconds = maxSeconds || 15
    } else if (key.includes('wan-3') || key.includes('kling-4.0') || key.includes('magi-2')) {
      maxVideos = 5; maxSeconds = maxSeconds || 15
    }
  } else if (maxVideos > 0 && (key.includes('seedance-2.') || key.includes('seedance-2-'))) {
    billRef = m.bill_reference_video ?? true
  }
  return {
    maxReferenceVideos: maxVideos,
    maxReferenceAudios: maxAudios,
    maxReferenceVideoSeconds: maxSeconds,
    billReferenceVideo: billRef,
  }
}

export function normalizeModels(raw: EngineModel[]): ModelOption[] {
  const out: ModelOption[] = raw
    .filter((m) => m && m.code)
    .map((m) => {
      const key = `${m.id} ${m.code}`.toLowerCase()
      const caps = new Set((m.capabilities ?? []).map((c) => c.toLowerCase()))
      const videoCapsListed = caps.has('t2v') || caps.has('i2v')
      const modality = (m.modality || 'text') as Modality
      const codeLower = m.code.toLowerCase()
      const refCaps = inferVideoRefCaps(m)
      return {
        code: m.code,
        id: m.id,
        modality,
        label: prettyModelName(m.id || m.code, m.channel) + (/\/edit$/i.test(m.id || m.code) ? ' · 编辑' : ''),
        brand: modelBrand(`${key} ${m.family ?? ''} ${m.vendor ?? ''}`.toLowerCase()),
        official: m.channel === 'official',
        capabilities: [...caps],
        pricing: m.pricing,
        price: Number(m.estimated_usd ?? 0) || 0,
        maxRefs: modality === 'image' ? (m.max_refs && m.max_refs > 0 ? m.max_refs : 6) : (m.max_refs ?? 0),
        ...(modality === 'video' && m.max_refs != null && !m.max_refs_unknown ? { referenceImageLimit: m.max_refs } : {}),
        ...refCaps,
        requiresImage: modality === 'video' && (videoCapsListed ? caps.has('i2v') && !caps.has('t2v') : /image-to-video/.test(key)),
        endFrame: modality === 'video' && (caps.has('first_last_frame') || (!m.capabilities && codeLower.startsWith('argolink-video-'))),
        tools:
          (modality === 'text' || modality === 'vision') &&
          (caps.has('tools') || (!m.capabilities && /^(argolink-|openai-|gpt-|claude-)/.test(codeLower))),
        vision: modality === 'vision' || !!m.supports_vision || caps.has('vision'),
        fast: isFast(key),
        isDefault: !!m.is_default,
        family: m.family || undefined,
        roles: m.roles?.length ? m.roles : undefined,
        aspectRatios: m.aspect_ratios?.length ? m.aspect_ratios : undefined,
        resolutions: m.resolutions?.length ? m.resolutions : undefined,
        durations: m.durations?.length ? m.durations : undefined,
      }
    })

  // Keep channel identity stable when prices or catalog order change.
  const groups = new Map<string, ModelOption[]>()
  const roles = new Map<string, Set<string>>()
  for (const m of out) {
    const family = m.label
    const variants = roles.get(family) ?? new Set<string>()
    variants.add(m.modality)
    roles.set(family, variants)
    const key = [m.label, m.modality, m.official].join(':')
    const list = groups.get(key) ?? []
    list.push(m)
    groups.set(key, list)
  }
  for (const list of groups.values()) {
    const codes = [...new Set(list.map((m) => m.code))].sort()
    if (codes.length > 1) {
      for (const m of list) m.variant = String.fromCharCode(65 + codes.indexOf(m.code))
    }
  }

  for (const m of out) {
    if ((roles.get(m.label)?.size ?? 0) > 1) {
      m.routeRole = { text: '文本', vision: '识图', image: '生图', video: '视频', audio: '音频' }[m.modality]
    }
  }

  return out.sort((a, b) => {
    if (a.modality !== b.modality) return a.modality.localeCompare(b.modality)
    if (a.brand !== b.brand) return a.brand.localeCompare(b.brand, intlLocaleFor(currentLocale()))
    return a.label.localeCompare(b.label) || a.price - b.price
  })
}

// Use the same unit, fallback tier and rounding contract as the server.
export function quoteModel(m: ModelOption, resolution = '', seconds = 5, references = 0, refVideoSeconds = 0) {
  let refSec = m.modality === 'video' && m.billReferenceVideo && refVideoSeconds > 0
    ? Math.min(Math.ceil(refVideoSeconds), m.maxReferenceVideoSeconds || 30) : 0
  const key = modelKey(m)
  let output = seconds > 0 ? seconds : 5
  if (refSec && /seedance-2\.6/.test(key)) {
    if (/-(edit|motion-control)\b/.test(key)) output = refSec = Math.max(4, refSec)
    else refSec = Math.max(refSec, Math.ceil(output * 2 / 3))
  } else if (refSec && /muse-video-2-edit/.test(key)) output = refSec
  const billSec = output + refSec
  if (m.pricing?.per_second && m.pricing.per_second > 0) {
    return Math.round(m.pricing.per_second * billSec * 1e6) / 1e6
  }
  if (m.pricing?.per_1k_chars && m.pricing.per_1k_chars > 0) {
    return m.pricing.per_1k_chars
  }
  const video = m.modality === 'video'
  const tiers = video ? (refSec && m.pricing?.reference_second ? m.pricing.reference_second : m.pricing?.second) : m.pricing?.image
  const hasTiers = tiers && Object.keys(tiers).length
  if (!hasTiers && (video || !(m.price > 0))) return m.price
  const rate = hasTiers
    ? tiers[resolution.trim().toLowerCase()] ?? tiers[video ? '720p' : '2k'] ?? tiers[Object.keys(tiers).sort()[0]]
    : m.price
  const amount = video
    ? rate * billSec
    : rate + (m.pricing?.ref ?? 0) * Math.max(0, Math.min(m.maxRefs || references, references))
  return Math.round(amount * 1e6) / 1e6
}

/** Quote one output at the selected tier. Missing tariffs must not look free. */
export function modelPriceLabel(m: ModelOption, resolution = '', seconds = 5, references = 0) {
  if (m.pricing?.per_1k_chars && m.pricing.per_1k_chars > 0) {
    return formatCost(m.pricing.per_1k_chars) + ' / 千字'
  }
  if (m.pricing?.per_second && m.pricing.per_second > 0) {
    return formatCost(m.pricing.per_second) + ' / 秒'
  }
  const tiers = m.modality === 'video' ? m.pricing?.second : m.pricing?.image
  const tiered = !!tiers && !!Object.keys(tiers).length
  if (!tiered && !(m.price > 0)) return '待估价'
  const cost = quoteModel(m, resolution, seconds, references)
  const unit = m.modality === 'image' ? '张' : m.modality === 'video' && tiered ? (seconds || 5) + ' 秒' : '次'
  return (tiered || m.pricing?.unit === 'request' ? '' : '≈ ') + formatCost(cost) + ' / ' + unit
}

const creditRate = () => useAuthStore.getState().user?.credits_per_usd || 100

export function costCredits(usd: number) {
  return wholeCredits(usd * creditRate())
}

// One independently settled tool call, matching billing.Service.BillableUSD.
export function billableUsd(usd: number) {
  return Number.isFinite(usd) ? costCredits(usd) / creditRate() : usd
}

export function formatCost(usd: number | null | undefined, unit = true): string {
  if (usd == null || !Number.isFinite(usd)) return '—'
  const loc = currentLocale()
  const amount = costCredits(usd)
  if (unit && useAuthStore.getState().user?.demo_mode) return amount.toLocaleString(intlLocaleFor(loc)) + ' ' + t('模拟积分')
  return amount.toLocaleString(intlLocaleFor(loc)) + (unit ? ' ' + creditUnitFor(loc, amount) : '')
}

/** 美元原值（只给调试 / 管理用，界面上一律用 formatCost） */
export function formatUsd(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return '—'
  if (v === 0) return '$0'
  if (v < 0.01) return `$${v.toFixed(4).replace(/0+$/, '')}`
  if (v < 1) return `$${v.toFixed(3).replace(/0+$/, '').replace(/\.$/, '')}`
  return `$${v.toFixed(2)}`
}

// Historical messages can contain raw provider codes or labels saved by older clients.
export function publicModelText(value: string) {
  if (!value) return ''
  if (/^mock[- ](agent|image|video|speech)$/i.test(value)) return prettyModelName(value.replace(' ', '-'))
  const clean = stripModelRoute(value)
  if (!clean || (clean !== value.trim() && /^(?:flash|pro|standard|fast|turbo|lite)$/i.test(clean))) return '模型'
  if (clean !== value.trim() || /^[\w.-]+\/[\w./-]+$/.test(clean)) return prettyModelName(clean)
  return publicStatusText(clean) !== clean || /官方|自动渠道|渠道未标明/.test(clean) ? '模型' : clean
}

export function modelDisplay(m: ModelOption | undefined | null, fallback = '自动'): string {
  if (!m) return publicModelText(fallback)
  return [publicModelText(m.label), m.variant, m.routeRole].filter(Boolean).join(' · ')
}

/** Resolve at render time, including historical runs opened before the catalog loads. */
export function modelNameForCode(models: ModelOption[], code: unknown, fallback = '') {
  if (typeof code !== 'string' || !code.trim()) return fallback
  return modelDisplay(findModel(models, code), code)
}

/** 智能体规划默认模型：目录里 `agent` 角色的模型优先，其次任何能调用工具的对话模型。 */
export function pickDefaultAgentModel(models: ModelOption[]): string {
  const planners = models.filter((m) => m.modality === 'text' && m.tools)
  return (planners.find((m) => m.roles?.includes('agent')) ?? planners[0])?.code ?? AUTO_MODEL
}

interface ModelIndex {
  byCode: Map<string, ModelOption>
  byId: Map<string, ModelOption[]>
  legacy: Map<string, ModelOption>
}

const modelIndexCache = new WeakMap<ModelOption[], ModelIndex>()

function modelIndex(models: ModelOption[]): ModelIndex {
  const cached = modelIndexCache.get(models)
  if (cached) return cached
  const byCode = new Map<string, ModelOption>()
  const byId = new Map<string, ModelOption[]>()
  for (const m of models) {
    if (!byCode.has(m.code)) byCode.set(m.code, m)
    const list = byId.get(m.id)
    if (list) list.push(m)
    else byId.set(m.id, [m])
  }
  const idx: ModelIndex = { byCode, byId, legacy: new Map() }
  modelIndexCache.set(models, idx)
  return idx
}

export function findModel(models: ModelOption[], code: string | undefined | null): ModelOption | undefined {
  if (!code || !models.length) return undefined
  const idx = modelIndex(models)
  const exact = idx.byCode.get(code)
  if (exact) return exact
  const aliases = idx.byId.get(code)
  if (!aliases?.length) return undefined
  if (aliases.length < 2) return aliases[0]
  let legacy = idx.legacy.get(code)
  if (!legacy) {
    // Legacy ID-only selections still request gateway routing. Never pin a cheaper
    // channel simply because the picker is sorted by price.
    legacy = { ...aliases[0], code, official: false, variant: undefined, routeRole: undefined }
    idx.legacy.set(code, legacy)
  }
  return legacy
}
