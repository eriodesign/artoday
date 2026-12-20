import { LOCALES, type Locale } from '@/i18n'
import http from '@/lib/http'

/** Save personal prompts for one-click insertion into inputs, nodes and template forms. */
export interface SavedPrompt {
  id: string
  title: string
  content: string
  tags: string[]
  details?: PromptDetails
  use_count: number
  created_at: string
  updated_at: string
}

export const listPrompts = (q = '', limit = 50) =>
  http.get<SavedPrompt[], SavedPrompt[]>('/prompts', { params: { q: q || undefined, limit } } as any)

export const createPrompt = (body: { title: string; content: string; tags?: string[] } | NewPrompt) =>
  http.post<SavedPrompt, SavedPrompt>('/prompts', body)

export const deletePrompt = (id: string) => http.delete(`/prompts/${id}`)

export const markPromptUsed = (id: string) => http.post<SavedPrompt, SavedPrompt>(`/prompts/${id}/use`)

export type PromptMedia = { type?: string; url: string; preview?: string }
export interface PromptDetails {
  translations?: Partial<Record<Locale, { title?: string; text?: string; analysis?: string }>>
  zh_text: string
  en_text: string
  category: string
  media?: PromptMedia[]
  analysis?: string
  status?: 'pending' | 'incomplete' | 'done'
}
export type NewPrompt = Pick<PromptDetails, 'zh_text' | 'en_text' | 'category' | 'translations'> & {
  title: string
  tags: string[]
  asset_ids: string[]
  auto_complete: boolean
}
export interface LibraryPrompt extends PromptDetails {
  id: string
  title: string
  tags: string[]
  cover?: string | null
  personal?: boolean
}

export const listSystemPrompts = (q = '') =>
  http.get<LibraryPrompt[], LibraryPrompt[]>('/prompts/system', { params: { q: q || undefined } })

export const getSystemPrompt = (id: string) =>
  http.get<LibraryPrompt, LibraryPrompt>('/prompts/system/' + encodeURIComponent(id))

export function personalPrompt(p: SavedPrompt): LibraryPrompt {
  return { id: p.id, title: p.title, tags: p.tags, category: '未分类', zh_text: p.content, en_text: '', ...p.details, personal: true }
}

export function promptVersion(p: PromptDetails, lang: Locale) {
  const legacy = lang === 'zh' ? p.zh_text : lang === 'en' ? p.en_text : ''
  return legacy?.trim() ? legacy : p.translations?.[lang]?.text || ''
}

export function promptLanguage(p: PromptDetails, requested: Locale): Locale {
  const order: Locale[] = [requested, 'en', ...LOCALES.map(l => l.code)]
  return order.find(code => promptVersion(p, code).trim()) ?? requested
}

export function promptText(p: PromptDetails, locale: Locale) {
  return promptVersion(p, promptLanguage(p, locale))
}

export function promptTitle(p: LibraryPrompt, locale: Locale) {
  return p.translations?.[locale]?.title?.trim() || p.translations?.[promptLanguage(p, locale)]?.title?.trim() || p.title
}
