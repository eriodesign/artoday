import { isGenerationVideoModel, type ModelOption } from './models'
import { pickDefaultViralModel, type ViralModelGroup } from './viralVideo'

export type ViralWorkMode = 'remake' | 'direct_edit'

export interface ViralModeModelConfig {
  default_model?: string
  allowed_models?: string[]
}

export type ViralModesConfig = Partial<Record<ViralWorkMode, ViralModeModelConfig>>

const DIRECT_EDIT_DEFAULT_FAMILY_RE = /(?:^|[-_/])(wan-3|happywan|magi-2|seedance|muse-video-2-reference)(?:$|[-_./\d])/i

export function matchViralModelKey(model: ModelOption, key?: string): boolean {
  const target = key?.trim().toLowerCase()
  if (!target) return false
  return model.code.toLowerCase() === target || model.id.toLowerCase() === target
}

/**
 * Default direct editing candidates include Wan 3.0, Magi-2, HappyWan, Seedance and Muse Video 2
 * Reference when they support video input.
 */
export function isDefaultDirectEditModel(model: ModelOption): boolean {
  if (!isGenerationVideoModel(model) || model.maxReferenceVideos <= 0) return false
  if (/seedance-2\.6(-flash)?-(edit|extend|motion-control)/.test(model.id)) return false
  return DIRECT_EDIT_DEFAULT_FAMILY_RE.test(model.id) || DIRECT_EDIT_DEFAULT_FAMILY_RE.test(model.code)
}

/** All models an administrator can enable for a mode. */
export function viralModeEligibleModels(mode: ViralWorkMode, allModels: ModelOption[]): ModelOption[] {
  // An operation that requires a specific source cannot replace a general remake model.
  const video = allModels.filter(m => isGenerationVideoModel(m) &&
    !/seedance-2\.6(-flash)?-(edit|extend|motion-control|talking-avatar)/.test(m.id))
  return mode === 'direct_edit' ? video.filter((m) => m.maxReferenceVideos > 0) : video
}

/** Default models for a mode when the administrator has no custom selection. */
export function viralModeDefaultPool(mode: ViralWorkMode, allModels: ModelOption[]): ModelOption[] {
  const eligible = viralModeEligibleModels(mode, allModels)
  return mode === 'direct_edit' ? eligible.filter(isDefaultDirectEditModel) : eligible
}

/** Combine admin configuration and built-in rules to determine the user-facing choices. */
export function viralModeAllowedModels(
  mode: ViralWorkMode,
  allModels: ModelOption[],
  config?: ViralModesConfig,
): ModelOption[] {
  const eligible = viralModeEligibleModels(mode, allModels)
  const configured = config?.[mode]?.allowed_models?.filter((k) => k.trim())
  if (configured?.length) {
    const matched = eligible.filter((m) => configured.some((key) => matchViralModelKey(m, key)))
    if (matched.length) return matched
  }
  const fallback = viralModeDefaultPool(mode, allModels)
  return fallback.length ? fallback : eligible
}

export function directEditModelRank(model: ModelOption): number {
  const k = `${model.id} ${model.code}`.toLowerCase()
  const isPrime = k.includes('prime')
  if (k.includes('wan-3') && !isPrime) return 0
  if (k.includes('magi-2')) return 1
  if (k.includes('happywan') && !isPrime) return 2
  if (k.includes('seedance-2.5-flash') || k.includes('seedance-25-flash')) return 3
  if (k.includes('wan-3') && isPrime) return 4
  if (k.includes('happywan') && isPrime) return 5
  if (k.includes('seedance-2.5') || k.includes('seedance-25')) return 6
  if (k.includes('seedance-2.0-fast') || k.includes('seedance-20-fast')) return 7
  if (k.includes('seedance-2.0-mini') || k.includes('seedance-20-mini')) return 9
  if (k.includes('seedance-2.0') || k.includes('seedance-20')) return 8
  return 20
}

/**
 * Prefer tested direct editing models in cost and quality order, starting with Wan 3.0, Magi-2, HappyWan
 * and Seedance 2.5 Flash.
 */
export function pickDefaultDirectEditModel(candidates: ModelOption[]): ModelOption | undefined {
  const pool = candidates.filter((m) => isGenerationVideoModel(m) && m.maxReferenceVideos > 0)
  if (!pool.length) return undefined
  return [...pool].sort((a, b) => directEditModelRank(a) - directEditModelRank(b) || a.price - b.price)[0]
}

/** Resolve the configured default with the mode's built-in fallback order. */
export function pickDefaultViralModeModel(
  mode: ViralWorkMode,
  candidates: ModelOption[],
  config?: ViralModesConfig,
): ModelOption | undefined {
  if (!candidates.length) return undefined
  const configuredDefault = config?.[mode]?.default_model
  if (configuredDefault) {
    const hit = candidates.find((m) => matchViralModelKey(m, configuredDefault))
    if (hit) return hit
  }
  return mode === 'direct_edit' ? pickDefaultDirectEditModel(candidates) : pickDefaultViralModel(candidates)
}

/** Group model options for direct video editing. */
export function groupDirectEditModels(models: ModelOption[]): ViralModelGroup[] {
  const r2v = models.filter((m) => isGenerationVideoModel(m) && m.maxReferenceVideos > 0)
  const sort = (list: ModelOption[]) =>
    [...list].sort((a, b) => directEditModelRank(a) - directEditModelRank(b) || a.price - b.price)

  const value: ModelOption[] = []
  const seedance: ModelOption[] = []
  const extra: ModelOption[] = []
  for (const m of r2v) {
    if (!isDefaultDirectEditModel(m)) extra.push(m)
    else if (m.billReferenceVideo) seedance.push(m)
    else value.push(m)
  }
  const groups: ViralModelGroup[] = [
    {
      key: 'value',
      title: '原片复刻推荐 · 参考视频免加费',
      subtitle: '直接吃参考视频运镜与节奏，仅按输出时长计费',
      models: sort(value),
    },
    {
      key: 'r2v_pro',
      title: '多参考控场 · Seedance 系列',
      subtitle: 'Seedance 2.6 / 2.5 / 2.0，参考视频与输出时长合并计费',
      models: sort(seedance),
    },
    {
      key: 'style',
      title: '平台新增原片复刻模型',
      subtitle: '由管理后台额外开放给原片复刻模式的参考视频模型',
      models: sort(extra),
    },
  ]
  return groups.filter((g) => g.models.length > 0)
}
