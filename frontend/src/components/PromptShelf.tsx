import { LOCALE_MAP, type Locale } from '@/i18n'
import { useMemo, useSyncExternalStore } from 'react'
import { Bookmark, Copy, Text } from 'lucide-react'
import { useAuthStore } from '@/stores/auth'
import { workspaceRequest } from '@/stores/workspacePrefs'
import { promptTitle, promptLanguage, promptText, getSystemPrompt, type LibraryPrompt } from '@/api/prompts'
import { imageSrc } from '@/lib/imageUrl'
import { toast } from '@/lib/toast'
import '@/styles/promptLibrary.css'

const changed = 'artoday:prompt-bookmarks'
function subscribe(update: () => void) {
  window.addEventListener(changed, update)
  window.addEventListener('storage', update)
  return () => {
    window.removeEventListener(changed, update)
    window.removeEventListener('storage', update)
  }
}

export function useBookmarks() {
  const user = useAuthStore((s) => s.user?.id)
  const key = ['artoday', 'prompt-stars', user, workspaceRequest()?.headers['X-Workspace-ID']].join(':')
  const read = () => {
    try { return localStorage.getItem(key) || '[]' } catch { return '[]' }
  }
  const snapshot = useSyncExternalStore(subscribe, read, () => '[]')
  const parse = (value: string): string[] => {
    try {
      const ids = JSON.parse(value)
      return Array.isArray(ids) ? ids : []
    } catch { return [] }
  }
  const id = (p: LibraryPrompt) => (p.personal ? 'mine:' : 'system:') + p.id
  const saved = useMemo(() => new Set(parse(snapshot)), [snapshot])
  return {
    has: (p: LibraryPrompt) => saved.has(id(p)),
    toggle: (p: LibraryPrompt) => {
      const ids = new Set(parse(read()))
      if (!ids.delete(id(p))) ids.add(id(p))
      try {
        localStorage.setItem(key, JSON.stringify([...ids]))
        window.dispatchEvent(new Event(changed))
      } catch { toast.error('当前浏览器无法保存收藏') }
    },
  }
}

export async function fullPromptText(p: LibraryPrompt, locale: Locale) {
  const text = promptText(p.personal ? p : await getSystemPrompt(p.id), locale)
  if (!text?.trim()) throw new Error('提示词为空')
  return text
}

export function PromptCard({ item, locale, stars, open, apply, label }: {
  item: LibraryPrompt
  locale: Locale
  stars: ReturnType<typeof useBookmarks>
  open: () => void
  apply: () => void
  label: string
}) {
  const cover = item.cover || item.media?.[0]?.preview || (item.media?.[0]?.type !== 'video' && item.media?.[0]?.url)
  const saved = stars.has(item)
  const lang = promptLanguage(item, locale)
  const title = promptTitle(item, locale)
  const text = promptText(item, locale)
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(await fullPromptText(item, locale))
      toast.success('已复制完整提示词')
    } catch { toast.error('复制失败，请打开详情复制') }
  }
  return <article className="ps-card">
    <button type="button" className="ps-open" onClick={open} aria-label={title}>
      <span className="ps-cover">
        {cover ? <img src={imageSrc(cover, 480)} alt="" decoding="async" /> :
          <span className="ps-quote"><Text size={24} /><span data-i18n-skip>{text.slice(0, 88)}</span></span>}
        <span className="ps-cat">{item.category || '未分类'}</span>
      </span>
      <span className="ps-caption"><b data-i18n-skip title={title}>{title}</b>
        <span data-i18n-skip>{lang !== locale && <small>{LOCALE_MAP[lang].native} · </small>}{text}</span>
        {item.status === 'pending' ? <small>正在补齐</small> : item.status === 'incomplete' && <small>已保留原文</small>}
      </span>
    </button>
    <div className="ps-card-tools">
      <button type="button" aria-label={(saved ? '取消收藏 ' : '收藏 ') + title} aria-pressed={saved}
        title={saved ? '取消收藏' : '收藏到本机'} onClick={() => stars.toggle(item)}><Bookmark size={16} fill={saved ? 'currentColor' : 'none'} /></button>
      <button type="button" onClick={copy} aria-label={'复制 ' + title} title="复制完整提示词"><Copy size={15} /></button>
      <button type="button" onClick={apply}>{label}</button>
    </div>
  </article>
}
