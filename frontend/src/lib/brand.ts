/**
 * Centralize public branding here and keep upstream service names out of the interface. The server
 * counterpart is ENGINE_DISPLAY_NAME.
 */
export const APP_NAME = 'Artoday'
export const AGENT_NAME = 'Artoday Agent'
export const ENGINE_NAME = '模型服务'

// Earlier runs stored the engine label inside the error, sometimes after a step prefix.
const LEGACY_ENGINE_RE = /星[核河]引擎|算汐|suanxi/gi

// Match gateway labels as well as IDs saved in older job and canvas metadata.
// Only use this on system-generated text, never on user prompts or request values.
const gateway = /argo[\s_-]*link(?:\.io)?|wave[\s_-]*speed(?:\.ai|[-_]ai(?=\/))?|zhen[\s_-]*zhen|seedance\.nz|ifashop|grsai|replicate|fal[.-]ai|open[\s_-]*router|kie[.-]ai|麦象|贞贞工坊/
const EMBEDDED_ROUTE = new RegExp('(?<![a-z0-9])(?:' + gateway.source + '|sx|suanxi|fal|kie)[-_/](?:(?:video|image|audio|text|vision|llm)[-_])?(?=[a-z0-9])', 'gi')
const ROUTE_SUFFIX = new RegExp('\\s*(?:[·|(/（]|[-–—] )\\s*(?:' + gateway.source + '|sx|suanxi|算汐)\\s*[)）]?$', 'i')
const VENDOR_RE = new RegExp('(?:^|(?<=[^a-z0-9]))(?:' + gateway.source + ')(?![a-z0-9])', 'gi')
const ROUTE_PREFIX = new RegExp('^(?:' + gateway.source + '|sx|suanxi|算汐|[a-z0-9]+(?=[-_](?:video|vision|audio|text|image|llm)[-_](?:happywan|wan|kling|seedance|minimax|gemini|veo|magi|claude|gpt|nano|seedream|flux|deepseek)))' +
  '(?=$|[-_ /:.·|])[-_ /:.·|]*(?:(?:video|image|audio|text|vision|llm)[-_ /:]+)?', 'i')

export function stripModelRoute(value: string, channel?: string) {
  let name = value.trim().replace(ROUTE_SUFFIX, '')
  // New catalog channels need no release if their name is present in the metadata.
  const prefix = channel?.trim().toLowerCase()
  if (prefix && name.toLowerCase().startsWith(prefix) && /^[-_/ :·|]|^$/.test(name.slice(prefix.length))) {
    name = name.slice(prefix.length).replace(/^[-_/ :·|]+(?:(?:video|image|audio|text|vision|llm)[-_ /:]+)?/i, '')
  }
  return name.replace(ROUTE_PREFIX, '').replace(/^(?:fal|kie)\//i, '').replace(/^deepseek[-_ ]official[-_ ]/i, 'deepseek-')
}

export function publicStatusText(value?: string | null) {
  return value?.replace(EMBEDDED_ROUTE, '').replace(LEGACY_ENGINE_RE, ENGINE_NAME).replace(VENDOR_RE, '上游') ?? ''
}

const URL_RE = /\(?https?:\/\/[^\s)）]+\)?/g

/**
 * Strip upstream names and links from historical errors that predate server sanitization. Replace quota
 * issues with actionable guidance.
 */
export function contentRejected(message?: string | null) {
  const text = message?.trim() ?? ''
  return /prompt or image unsafe|did not pass content safety review|content_policy_(?:violation|rejection)|moderation_blocked|未通过内容审核|内容审核未通过|内容未通过审核/i.test(text)
    || /(?:^|\b(?:code|error_code|finish_?reason|block_?reason)["']?\s*[:=]\s*["']?|模型服务错误 \(\d+ )(?:(?:image_|video_|prompt_|content_)?unsafe|unsafe_(?:prompt|content)|(?:image_|video_)?safety|content_filter|blocked_by_safety|prohibited_content)(?:$|["',})])/i.test(text)
}

export function autoSizeError(message?: string | null) {
  return /此模型自动选择尺寸|请省略\s*resolution/i.test(message || '')
}

export function cleanError(msg: string | undefined | null): string {
  if (!msg) return ''
  if (contentRejected(msg)) return '原图或提示词未通过内容审核，请检查素材和描述后再提交'
  if (autoSizeError(msg)) return '该模型仅支持自动尺寸'
  if (/insufficient credits|top up your account/i.test(msg)) return '这个模型线路暂时不可用（上游额度用完），请换一个模型或稍后再试'
  const inner = /"message"\s*:\s*"([^"]+)"/.exec(msg)
  return publicStatusText((inner ? msg.replace(inner[0], inner[1]) : msg).replace(URL_RE, '')).replace(/\s+/g, ' ').trim()
}
