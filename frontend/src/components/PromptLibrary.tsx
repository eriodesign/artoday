import { useLocale } from '@/stores/locale'
import { LOCALES, type Locale } from '@/i18n'
import { useEffect, useState, type ReactNode } from 'react'
import { Bookmark, Globe2, Library, NotebookText, Plus, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Input } from '@/components/ui/input'
import { PickerDialog } from '@/components/ui/picker'
import { SearchInput } from '@/components/ui/search-field'
import { useConfirm } from '@/components/ui/confirm'
import { AnimatedEmpty } from '@/components/AnimatedEmpty'
import { listSystemPrompts, personalPrompt, type LibraryPrompt } from '@/api/prompts'
import { createPrompt, deletePrompt, listPrompts, markPromptUsed, type SavedPrompt } from '@/api/prompts'
import { PromptCard, fullPromptText, useBookmarks } from './PromptShelf'
import { cleanError } from '@/lib/brand'
import { toast } from '@/lib/toast'
import { cn } from '@/lib/utils'

/** Prompt library icon. */
export function PromptLibraryIcon({ className }: { className?: string }) {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={className}>
      <rect x="5" y="3" width="14" height="18" rx="2" />
      <path d="M10 3v9l2-2 2 2V3M5 17h14" />
    </svg>
  )
}

/**
 * Search, insert or save prompts in a dialog. current supplies the text to save and onInsert receives the
 * selected body. Override trigger for custom buttons such as guest sign-in. Keep side for compatibility.
 */
export function PromptLibrary({ current, onInsert, className, trigger }: {
  current: string
  onInsert: (text: string) => void
  className?: string
  side?: 'top' | 'bottom' | 'left' | 'right'
  trigger?: (open: () => void) => ReactNode
}) {
  const [open, setOpen] = useState(false)
  const [q, setQ] = useState('')
  const [list, setList] = useState<SavedPrompt[]>([])
  const [tab, setTab] = useState<'mine' | 'system' | 'saved'>('mine')
  const appLocale = useLocale()
  const [override, language] = useState<Locale>()
  const locale = override ?? appLocale
  const [presets, setPresets] = useState<LibraryPrompt[]>([])
  const [failed, setFailed] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const [saving, setSaving] = useState(false)
  const [title, setTitle] = useState('')
  const [tags, setTags] = useState('')
  const [limit, more] = useState(12)
  const stars = useBookmarks()
  const mine = list.map(personalPrompt)
  const rows = tab === 'saved' ? [...mine, ...presets].filter(p => stars.has(p)) : tab === 'system' ? presets : mine
  const [ask, confirmDialog] = useConfirm()

  useEffect(() => {
    if (!open) return
    let live = true
    setLoaded(false)
    more(12)
    setFailed(false)
    const t = window.setTimeout(() => {
      const result = Promise.all([
        tab !== 'mine' && listSystemPrompts(q).then(rows => live && setPresets(rows)),
        tab !== 'system' && listPrompts(q, 500).then(rows => live && setList(rows)),
      ])
      result.catch(() => live && setFailed(true)).finally(() => live && setLoaded(true))
    }, q.trim() ? 250 : 0)
    return () => { live = false; window.clearTimeout(t) }
  }, [open, q, tab])

  const insert = async (p: LibraryPrompt) => {
    try {
      onInsert(await fullPromptText(p, locale))
      setOpen(false)
      if (p.personal) void markPromptUsed(p.id).catch(() => {})
    } catch { toast.error('无法读取完整提示词') }
  }
  const save = async () => {
    const content = current.trim()
    if (!content) return
    try {
      const p = await createPrompt({ title: (title.trim() || content.slice(0, 24)),
        category: '未分类', asset_ids: [], auto_complete: false,
        zh_text: locale === 'zh' ? content : '', en_text: locale === 'en' ? content : '',
        translations: locale === 'zh' || locale === 'en' ? {} : { [locale]: { text: content } },
        tags: tags.split(/[,，\s]+/).filter(Boolean).slice(0, 8) })
      setTab('mine')
      setQ('')
      setList((l) => [p, ...l])
      setSaving(false); setTitle(''); setTags('')
      toast.success('已存进提示词库')
    } catch (err: any) {
      toast.error(cleanError(err?.message) || '保存失败')
    }
  }
  // Close the library before confirming to avoid locking the page behind overlapping dialogs.
  const remove = async (p: SavedPrompt) => {
    setOpen(false)
    if (!(await ask({ title: `删除提示词「${p.title}」？`, description: '删除后不能恢复。', confirm: '删除', danger: true }))) return
    try {
      await deletePrompt(p.id)
      setList((l) => l.filter((x) => x.id !== p.id))
    } catch (err: any) {
      toast.error(cleanError(err?.message) || '删除失败')
    }
  }
  const stop = (e: React.KeyboardEvent) => e.stopPropagation()

  return (
    <>
      {trigger ? trigger(() => setOpen(true)) : (
        <button type="button" title="提示词库：插入或保存常用提示词" aria-label="提示词库" onClick={() => setOpen(true)}
          className={cn('flex size-[31px] shrink-0 items-center justify-center rounded-md text-mute transition-colors hover:bg-panel hover:text-editor-text', className)}>
          <PromptLibraryIcon />
        </button>
      )}
      <PickerDialog wide className="rounded-2xl sm:p-6"
        open={open}
        onOpenChange={(v) => { setOpen(v); if (!v) setSaving(false) }}
        title="提示词库"
        desc="插入已有提示词，或保存当前输入。"
        tools={(
          <div className="grid w-full min-w-0 gap-3" onKeyDown={stop}>
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 border-b border-line pb-3">
              <div role="group" aria-label="提示词来源" className="flex max-w-full items-center gap-1 overflow-x-auto rounded-xl bg-panel p-1">
                {([
                  ['mine', '我的提示词', '我的', NotebookText],
                  ['system', '系统提示词', '系统', Library],
                  ['saved', '收藏', '收藏', Bookmark],
                ] as const).map(([key, name, short, Icon]) => (
                  <button key={key} type="button" data-prompt-tab={key} aria-pressed={tab === key}
                    onClick={() => setTab(key)}
                    className="inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-lg px-2 text-xs font-medium text-mute transition hover:text-editor-text aria-pressed:bg-sheet aria-pressed:text-editor-text aria-pressed:shadow-sm sm:px-3 sm:text-[13px]">
                    <Icon size={15} className={cn('hidden sm:block', tab === key && 'text-mark')} />
                    <span className="hidden sm:inline">{name}</span><span className="sm:hidden">{short}</span>
                  </button>
                ))}
              </div>
              <Select value={locale} onValueChange={v => language(v as Locale)}>
                <SelectTrigger aria-label="提示词语言" className="h-10 w-auto gap-1 rounded-lg px-2 text-xs sm:h-9 sm:gap-2">
                  <Globe2 className="hidden size-4 text-mute sm:block" /><SelectValue />
                </SelectTrigger>
                <SelectContent>{LOCALES.map(l => <SelectItem key={l.code} value={l.code}>{l.native}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div className="flex min-w-0 items-center gap-2">
              <SearchInput className="h-10 rounded-xl" value={q} onChange={setQ} placeholder="搜索提示词库" autoFocus />
              <Button className="h-10 shrink-0 rounded-xl" variant="outline" disabled={!current.trim()} title={current.trim() ? '把当前内容存进提示词库' : '先写点内容再保存'} onClick={() => setSaving(v => !v)}>
                <Plus />保存当前
              </Button>
            </div>
          </div>
        )}
      >
        <div onKeyDown={stop}>
          {saving && (
            <form className="mb-[7px] grid gap-2 rounded-md border border-mark bg-panel p-[9px]" onSubmit={(e) => { e.preventDefault(); void save() }}>
              <Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder={`标题（默认：${current.trim().slice(0, 16)}…）`} className="h-[35px] bg-sheet" />
              <Input value={tags} onChange={(e) => setTags(e.target.value)} placeholder="标签，用逗号分隔（选填）" className="h-[35px] bg-sheet" />
              <p className="line-clamp-2 text-xs text-mute">{current.trim()}</p>
              <div className="flex justify-end gap-2">
                <Button size="sm" variant="ghost" type="button" onClick={() => setSaving(false)}>取消</Button>
                <Button size="sm" type="submit">保存</Button>
              </div>
            </form>
          )}
          {failed && <p role="alert">提示词读取失败，请重新打开</p>}
          {!loaded && <p className="p-5 text-center text-sm text-mute">正在读取提示词…</p>}
          {loaded && !failed && !rows.length && (
            <div className="flex flex-col items-center gap-2 rounded-xl bg-panel/50 px-5 py-6 text-center text-[13px] leading-6 text-mute">
              <AnimatedEmpty scene={q ? 'search' : 'history'} width={115} />
              <p>{q || tab === 'system' ? '没有匹配的提示词' : tab === 'saved' ? '这里还没有收藏' : '还没有保存的提示词。写好一段提示词后点「保存当前」。'}</p>
              {!q && tab !== 'system' && <Button type="button" variant="outline" className="mt-1 rounded-lg" onClick={() => setTab('system')}>
                <Library />浏览系统提示词
              </Button>}
            </div>
          )}
          {loaded && !failed && <div className="ps ps-picker">
            <div className="ps-grid">{rows.slice(0, limit).map((p) => (
              <div key={(p.personal ? 'mine-' : 'system-') + p.id} className="relative grid min-w-0">
                <PromptCard item={p} stars={stars} locale={locale} label="插入" open={() => void insert(p)} apply={() => void insert(p)} />
                {p.personal && <button type="button" aria-label={'删除 ' + p.title}
                  onClick={() => void remove(list.find((v) => v.id === p.id)!)}
                  className="absolute top-2 right-2 rounded-md bg-sheet p-2 text-mute hover:text-hot">
                  <Trash2 className="size-3.5" />
                </button>}
              </div>
            ))}</div>
            {rows.length > limit && <Button className="mx-auto mt-4 flex" variant="outline" onClick={() => more(limit + 12)}>显示更多</Button>}
          </div>}
        </div>
      </PickerDialog>
      {confirmDialog}
    </>
  )
}
