import { translateByLatePattern, translateByPattern } from './patterns'

export type Locale = 'zh' | 'en' | 'ko' | 'ja' | 'es' | 'fr' | 'de'
export type TargetLocale = Exclude<Locale, 'zh'>

export interface LocaleInfo {
  code: Locale
  bcp47: string
  native: string
  short: string
}

export const LOCALES: ReadonlyArray<LocaleInfo> = [
  { code: 'zh', bcp47: 'zh-CN', native: '简体中文', short: '中' },
  { code: 'en', bcp47: 'en-US', native: 'English', short: 'EN' },
  { code: 'ko', bcp47: 'ko-KR', native: '한국어', short: '한국어' },
  { code: 'ja', bcp47: 'ja-JP', native: '日本語', short: '日本語' },
  { code: 'es', bcp47: 'es-ES', native: 'Español', short: 'ES' },
  { code: 'fr', bcp47: 'fr-FR', native: 'Français', short: 'FR' },
  { code: 'de', bcp47: 'de-DE', native: 'Deutsch', short: 'DE' },
]

export const LOCALE_MAP: Record<Locale, LocaleInfo> = Object.fromEntries(
  LOCALES.map((item) => [item.code, item]),
) as Record<Locale, LocaleInfo>

export const VALID_LOCALES = new Set<string>(LOCALES.map((l) => l.code))

const CJK_RE = /[\u4e00-\u9fff]/
// formatCost() already writes the unit in the interface language ("5 credits"). Fold it back
// to 积分 so one "{0} 积分" template key serves a Chinese sentence in every locale.
const CREDIT_UNIT_RE = /(\d[\d,.]*)\s*(?:credits?|크레딧|クレジット|créditos?|crédits?|Credits?)(?![\p{L}])/gu
const dictCache = new Map<TargetLocale, Record<string, string>>()
const memoCache = new Map<TargetLocale, Map<string, string>>()
const MAX_MEMO_PER_LOCALE = 4000

function memoFor(locale: TargetLocale): Map<string, string> {
  let m = memoCache.get(locale)
  if (!m) {
    m = new Map()
    memoCache.set(locale, m)
  }
  return m
}

const loaders: Record<TargetLocale, () => Promise<{ default: Record<string, string> }>> = {
  en: () => import('./locales/en'),
  ko: () => import('./locales/ko'),
  ja: () => import('./locales/ja'),
  es: () => import('./locales/es'),
  fr: () => import('./locales/fr'),
  de: () => import('./locales/de'),
}

export function isLocale(value: unknown): value is Locale {
  return typeof value === 'string' && VALID_LOCALES.has(value)
}

export function detectBrowserLocale(fallback: Locale = 'zh'): Locale {
  if (typeof navigator === 'undefined') return fallback
  const langs = [...(navigator.languages ?? []), navigator.language].filter(Boolean)
  for (const raw of langs) {
    const base = raw.toLowerCase().split(/[-_]/)[0]
    if (isLocale(base)) return base
  }
  return fallback
}

export async function loadLocaleDict(locale: Locale): Promise<Record<string, string>> {
  if (locale === 'zh') return {}
  const cached = dictCache.get(locale)
  if (cached) return cached
  const mod = await loaders[locale]()
  const dict = mod.default ?? {}
  dictCache.set(locale, dict)
  memoCache.delete(locale)
  return dict
}

export function getCachedDict(locale: Locale): Record<string, string> {
  if (locale === 'zh') return {}
  return dictCache.get(locale) ?? {}
}

export function setCachedDict(locale: TargetLocale, dict: Record<string, string>) {
  dictCache.set(locale, dict)
  memoCache.delete(locale)
}

function translateCore(text: string, locale: TargetLocale, dict: Record<string, string>, depth = 0): string {
  if (!text || !CJK_RE.test(text)) return text
  const exact = dict[text]
  if (exact) return exact

  const rec = (sub: string) => (depth < 5 ? translateCore(sub.trim(), locale, dict, depth + 1) : sub)

  const patterned = translateByPattern(text, locale, rec)
  if (patterned) return patterned

  // Match only registered message templates. Quoted names may contain numbers
  // and punctuation, and must survive language changes verbatim.
  if (/[0-9「]/.test(text) && !/[{}]/.test(text)) {
    const args: string[] = []
    const key = text.replace(CREDIT_UNIT_RE, '$1 积分').replace(/「([^「」]+)」|\d+(?:\.\d+)?/g, (value, name) => {
      const slot = `{${args.length}}`
      args.push(name ?? value)
      return name == null ? slot : `「${slot}」`
    })
    const template = dict[key]
    if (template) return template.replace(/\{(\d+)\}/g, (_, index) => args[Number(index)])
  }

  const late = translateByLatePattern(text, locale, rec)
  if (late) return late

  // Leading decorative symbol prefix: e.g. "+ 选用", "· 选用后保存到素材库", "→ 查看应用", "↵ 开始"
  const leadSym = text.match(/^([+×•·←→↗↵⏎]\s+)([\s\S]+)$/)
  if (leadSym && depth < 4) {
    const [, prefix, rest] = leadSym
    const next = translateCore(rest, locale, dict, depth + 1)
    if (next !== rest) return prefix + next
  }

  // Trailing punctuation / arrow / middot normalization: e.g. "来源与授权 ↗", "查看同款 ·", "保存…"
  const punct = text.match(/^([\s\S]+?)(\s*[↗→←·•]+|[…：:？?！!。]+)$/)
  if (punct && depth < 4) {
    const [, head, tail] = punct
    const hit = translateCore(head, locale, dict, depth + 1)
    if (hit !== head) {
      const normTail =
        locale === 'ja'
          ? tail
          : tail
              .replaceAll('：', ':')
              .replaceAll('？', '?')
              .replaceAll('！', '!')
              .replaceAll('。', '.')
      return hit + normTail
    }
  }

  // Trailing parenthetical suffix: e.g. "收藏 (3)" or "昵称（选填）"
  const paren = text.match(/^([\s\S]+?)\s*[（(]([^（）()]+)[）)]$/)
  if (paren && depth < 4) {
    const [, main, inner] = paren
    const tMain = rec(main)
    const tInner = rec(inner)
    if (tMain !== main || tInner !== inner) {
      return locale === 'ja' ? `${tMain}（${tInner}）` : `${tMain} (${tInner})`
    }
  }

  // Composite delimiters: " · ", "　/　", " / ", " → ", " — ", "："
  if (depth < 4) {
    for (const sep of [' · ', '　/　', ' / ', ' → ', ' — ', '：', ': ']) {
      if (!text.includes(sep)) continue
      const parts = text.split(sep)
      let changed = false
      const mapped = parts.map((part) => {
        const trimmed = part.trim()
        if (!trimmed || !CJK_RE.test(trimmed)) return part
        const next = rec(trimmed)
        if (next !== trimmed) changed = true
        return part.replace(trimmed, next)
      })
      if (changed) {
        const outSep = sep === '：' && locale !== 'ja' ? ': ' : sep === '　/　' ? ' / ' : sep
        return mapped.join(outSep)
      }
    }
  }

  return text
}

/**
 * Translates any Simplified Chinese UI string into the target locale, preserving
 * leading/trailing whitespace and falling back gracefully to the original text.
 */
export function translateText(raw: string, locale: Locale, dict?: Record<string, string>): string {
  if (locale === 'zh' || !raw || !CJK_RE.test(raw)) return raw
  const defaultDict = dictCache.get(locale)
  const useMemo = !dict || dict === defaultDict
  if (useMemo && defaultDict) {
    const hit = memoCache.get(locale)?.get(raw)
    if (hit !== undefined) return hit
  }
  const map = dict ?? defaultDict ?? {}
  const match = raw.match(/^(\s*)([\s\S]*?)(\s*)$/)
  if (!match) return raw
  const [, lead, core, trail] = match
  const translated = translateCore(core, locale, map, 0)
  const result = translated === core ? raw : lead + translated + trail
  if (useMemo && defaultDict) {
    const cache = memoFor(locale)
    if (cache.size >= MAX_MEMO_PER_LOCALE) cache.clear()
    cache.set(raw, result)
  }
  return result
}

export function intlLocaleFor(locale: Locale): string {
  return LOCALE_MAP[locale]?.bcp47 ?? 'zh-CN'
}

export { creditUnitFor } from './credits'
