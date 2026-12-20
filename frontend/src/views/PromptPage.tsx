import { useLocale } from '@/stores/locale'
import { LOCALES, type Locale } from '@/i18n'
import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { ArrowLeft, ArrowRight, Clipboard, Plus, Trash2, X, ImagePlus, Bookmark, LayoutGrid, List, Sparkles } from 'lucide-react'
import { useQuery } from '@tanstack/react-query'
import { createProject } from '@/api/projects'
import type { UploadedAsset } from '@/api/engine'
import {
  createPrompt, deletePrompt, getSystemPrompt, listPrompts, listSystemPrompts,
  markPromptUsed, personalPrompt, promptTitle, promptText, promptVersion, promptLanguage, type LibraryPrompt, type PromptMedia,
} from '@/api/prompts'
import { useStudioStore } from '@/stores/studio'
import { useAuthStore } from '@/stores/auth'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { fullPromptText, PromptCard, useBookmarks } from '@/components/PromptShelf'
import { useStudioUi } from '@/stores/studioUi'
import { workspaceRequest } from '@/stores/workspacePrefs'
import { AnimatedEmpty } from '@/components/AnimatedEmpty'
import { TrailSearch, TrailTabs, TrailTitle } from '@/components/market/Trail'
import { PromptCode, PromptAnalysis } from '@/components/library/PromptCode'
import { Check } from '@/components/ui/switch'
import { UploadZone } from '@/components/ui/cover'
import { uploadFile } from '@/lib/media'
import { imageSrc } from '@/lib/imageUrl'
import { toast } from '@/lib/toast'
import '@/styles/promptLibrary.css'

const categories = '图像生成 文本生成 代码生成 分析 创意写作 广告营销 想法创意 文档 沟通交流 用户体验 社交媒体 语言学习 其他'.split(' ')

function Media({ file, big = false }: { file: PromptMedia; big?: boolean }) {
  if (file.type === 'video') return <video src={file.url} controls={big} muted preload="metadata" />
  return <img src={file.preview || imageSrc(file.url, big ? 800 : 480)} alt="" decoding="async" />
}

function CreatePrompt({ saved }: { saved: () => void }) {
  const [titles, setTitles] = useState<Partial<Record<Locale, string>>>({})
  const [lang, setLang] = useState(useLocale())
  const [versions, setVersions] = useState<Partial<Record<Locale, string>>>({})
  const [tags, setTags] = useState('')
  const [cats, setCats] = useState<string[]>([])
  const [files, setFiles] = useState<UploadedAsset[]>([])
  const [auto, setAuto] = useState(true)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const input = useRef<HTMLInputElement>(null)

  const upload = async (items: FileList) => {
    if (busy) return
    const batch = Array.from(items)
    if (!batch.length) return
    if (batch.length + files.length > 12 || batch.some((f) => !/^(image|video)\//.test(f.type))) {
      setError('请添加图片或视频，最多 12 个文件')
      return
    }
    setError('')
    setBusy('上传中…')
    try {
      for (const file of batch) {
        const asset = await uploadFile(file, null, file.name)
        setFiles((prev) => [...prev, asset])
      }
    } catch (e: any) { setError(e.message || '示例上传失败') } finally { setBusy('') }
  }
  const save = async () => {
    if (busy) return
    const allTags = [...new Set([...cats.slice(1), ...tags.split(/[,，]/).map((t) => t.trim()).filter(Boolean)])]
    if (!Object.values(versions).some(value => value?.trim())) return setError('请至少填写一种语言的提示词')
    if (!cats.length) return setError('请选择分类')
    if (allTags.length > 8 || allTags.some((t) => [...t].length > 20)) return setError('含附加分类最多 8 个标签，每个最多 20 字')
    setBusy('保存中…')
    try {
      await createPrompt({ title: titles[lang]?.trim() || Object.values(titles).find(t => t.trim())?.trim() || '', zh_text: versions.zh?.trim() ?? '', en_text: versions.en?.trim() ?? '',
        translations: Object.fromEntries(LOCALES.flatMap(({ code }) => {
          const title = titles[code]?.trim()
          const text = code === 'zh' || code === 'en' ? undefined : versions[code]?.trim()
          return title || text ? [[code, { title, text }]] : []
        })), category: cats[0], tags: allTags,
        asset_ids: files.map((f) => f.id), auto_complete: auto })
      toast.success(auto ? '已保存，正在补齐提示词' : '已保存到我的提示词')
      saved()
    } catch (e: any) { setError(e.message || '未能保存提示词') } finally { setBusy('') }
  }
  return <form className="ps-editor" onSubmit={(e) => { e.preventDefault(); void save() }}
    onPaste={(e) => { if (e.clipboardData.files.length) { e.preventDefault(); void upload(e.clipboardData.files) } }}>
    <fieldset disabled={!!busy} className="sheet col">
      <div className="ps-tags">{LOCALES.map(l => <button type="button" key={l.code} aria-pressed={lang === l.code}
        onClick={() => setLang(l.code)}>{l.native}{versions[l.code]?.trim() && ' ✓'}</button>)}</div>
      <label className="field">标题<input value={titles[lang] ?? ''} onChange={(e) => setTitles({ ...titles, [lang]: e.target.value })} maxLength={120} placeholder="选填，留空时使用正文开头" /></label>
      <label className="field">提示词正文<textarea rows={9} maxLength={20000} value={versions[lang] ?? ''}
        onChange={e => setVersions({ ...versions, [lang]: e.target.value })} placeholder="请至少填写一种语言的提示词" /></label>
      <div>分类 *　<small>首选为主分类，其他分类作为标签保存</small></div>
      <div className="ps-tags">{categories.map((name) => <button type="button" key={name} aria-pressed={cats.includes(name)}
        onClick={() => setCats(cats.includes(name) ? cats.filter((v) => v !== name) : [...cats, name])}>{name}{cats[0] === name && ' · 主'}</button>)}</div>
      <label className="field">标签<input value={tags} onChange={(e) => setTags(e.target.value)} placeholder="用逗号分隔，例如 逆光，日杂，街拍" /></label>
      <div>示例图片或视频　<small>首个文件作为封面</small></div>
      {!!files.length && <div className="ps-files">{files.map((f, i) => <div key={i}><Media file={f} />
        <button type="button" aria-label="移除示例" onClick={() => setFiles(files.filter((_, j) => j !== i))}><X size={15} /></button></div>)}</div>}
      <input hidden ref={input} type="file" accept="image/*,video/*" multiple onChange={(e) => { if (e.target.files) void upload(e.target.files); e.target.value = '' }} />
      {files.length < 12 && <div className="native"><UploadZone title={busy || '选择文件，或拖到这里'} desc="支持粘贴，可添加 12 个文件" thumbs={<ImagePlus size={26} />}
        onDrop={upload} onBrowse={() => input.current?.click()} /></div>}
      <Check className="native ps-auto" checked={auto} onChange={setAuto} label="自动补齐标题与翻译并生成解析" description="开启后会使用模型积分" />
      {error && <p role="alert">{error}</p>}
      <div className="between"><Link className="action" to="/prompts">取消</Link><button className="action primary" type="submit">{busy || '保存提示词'}</button></div>
    </fieldset>
  </form>
}

function Detail({ item, useImage, initialLanguage, removed }: {
  item: LibraryPrompt; useImage: (text: string) => void; initialLanguage: Locale; removed: () => void
}) {
  const nav = useNavigate()
  const [confirm, setConfirm] = useState(false)
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const stars = useBookmarks()
  const [locale, language] = useState(initialLanguage)
  const [idx, show] = useState(0)
  const [busy, setBusy] = useState(false)
  const { data: full, isError, refetch } = useQuery({
    queryKey: ['system-prompt', item.id], queryFn: () => getSystemPrompt(item.id),
    enabled: !item.personal, staleTime: 60000,
  })
  const p = item.personal ? item : full
  if (!p) return <div className="sheet col">{isError ? <button onClick={() => refetch()}>加载失败，点击重试</button> : '正在读取完整提示词…'}</div>
  const media = p.media?.filter(m => !!m?.url?.trim()) ?? []
  const file = media[idx]
  const lang = promptLanguage(p, locale)
  const analysis = p.translations?.[locale]?.analysis || p.translations?.[lang]?.analysis || p.analysis
  const text = drafts[lang] ?? promptText(p, locale)
  const launch = async () => {
    setBusy(true)
    try {
      const project = await createProject({ name: promptTitle(p, locale).slice(0, 90) })
      useStudioStore.getState().queueLaunch({ projectId: project.id, draftOnly: true, mode: 'agent', prompt: text })
      if (item.personal) void markPromptUsed(item.id).catch(() => {})
      nav('/projects/' + project.id)
    } catch { toast.error('新建项目失败') } finally { setBusy(false) }
  }
  const remove = async () => {
    try { await deletePrompt(item.id); if (stars.has(item)) stars.toggle(item); removed() } catch { toast.error('删除失败') }
  }
  return <article className={'sheet ps-detail' + (file ? '' : ' ps-text')}>
    {file && <div className="ps-gallery">
      <Media file={file} big />
      {media.length > 1 && <div className="ps-files">{media.map((m, i) => <button type="button" key={i} aria-label={'示例 ' + (i + 1)} aria-pressed={idx === i}
        onClick={() => show(i)}><Media file={m} /></button>)}</div>}
      <a className="action" href={file.url} target="_blank" rel="noreferrer">查看原文件</a>
    </div>}
    <div className="col">
      <div className="row"><small>{p.category}</small>
        <button className="ps-star" aria-pressed={stars.has(item)} onClick={() => stars.toggle(item)}><Bookmark size={15} fill={stars.has(item) ? 'currentColor' : 'none'} />{stars.has(item) ? '已收藏' : '收藏'}</button>
      </div>
      <h2 data-i18n-skip>{promptTitle(p, locale)}</h2>
      {!!p.tags.length && <div className="ps-tags">{p.tags.map((t) => <span key={t}>#{t}</span>)}</div>}
      <div className="ps-tags">
        {LOCALES.filter(l => promptVersion(p, l.code).trim()).map(l => <button key={l.code}
          aria-pressed={lang === l.code} onClick={() => language(l.code)}>{l.native}</button>)}
      </div>
      <PromptCode key={lang} text={text} original={promptText(p, locale)} change={value => setDrafts({ ...drafts, [lang]: value })} />
      <small className="ps-edit-note">改写仅用于本次创作</small>
      <div className="row actions">
        <button className="action primary" disabled={busy || !text.trim()} onClick={() => useImage(text)}><Sparkles size={15} />带入生图</button>
        <button className="action" disabled={busy || !text.trim()} onClick={launch}>在画布中使用 <ArrowRight size={15} /></button>
        <button className="action" disabled={!text.trim()} onClick={() => navigator.clipboard.writeText(text).then(() => toast.success('已复制完整提示词'), () => toast.error('复制失败，请选择正文复制'))}><Clipboard size={15} />复制</button>
        {item.personal && <button className="action" onClick={() => setConfirm(true)}><Trash2 size={15} />删除</button>}
      </div>
      {confirm && <div role="alert" className="row actions">删除后不能恢复
        <button className="action" onClick={() => setConfirm(false)}>取消</button>
        <button className="action" onClick={remove}>确认删除</button>
      </div>}
      {analysis && <PromptAnalysis source={analysis} />}
    </div>
  </article>
}

export default function PromptPage() {
  const [params, setParams] = useSearchParams()
  const user = useAuthStore((s) => s.user?.id)
  const [q, setQ] = useState('')
  const [query, search] = useState('')
  const [category, filter] = useState('')
  const appLocale = useLocale()
  const [override, language] = useState<Locale>()
  const locale = override ?? appLocale
  const [limit, more] = useState(16)
  const [starred, onlyStars] = useState(false)
  const [compact, setCompact] = useState(false)
  const stars = useBookmarks()
  const nav = useNavigate()
  const space = workspaceRequest()?.headers['X-Workspace-ID']
  const useImage = (item: LibraryPrompt, text: string) => {
    useStudioUi.getState().setPendingForm({ recipeId: 'text_to_image', values: {}, overrides: { image: { prompt: text } }, from: '提示词库' })
    if (item.personal) void markPromptUsed(item.id).catch(() => {})
    nav('/apps/t/text_to_image')
  }
  const personal = params.get('tab') === 'mine'
  const edit = params.has('new')
  const id = params.get('id')
  useEffect(() => {
    const t = window.setTimeout(() => search(q.trim()), 240)
    return () => window.clearTimeout(t)
  }, [q])
  const { data, isError, refetch } = useQuery({
    queryKey: ['library-prompts', user, space, personal, query],
    queryFn: () => personal ? listPrompts(query, 500).then((rows) => rows.map(personalPrompt)) : listSystemPrompts(query),
    enabled: !edit,
    refetchInterval: (q) => q.state.data?.some((p) => p.status === 'pending') ? 6000 : false,
  })
  const list = data || []
  const groups = [...new Set(list.map((p) => p.category))]
  const rows = list.filter((p) => (!category || category === p.category) && (!starred || stars.has(p)))
  const sentinel = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const node = sentinel.current
    if (!node) return
    if (!window.IntersectionObserver) {
      more(rows.length)
      return
    }
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) more(limit + 16)
    }, { rootMargin: '0px 0px 400px' })
    observer.observe(node)
    return () => observer.disconnect()
  }, [limit, rows.length, edit, isError])
  const selected = list.find((p) => p.id === id)
  const tab = (mine: boolean) => {
    setQ(''); search(''); filter(''); onlyStars(false); more(16)
    setParams(mine ? { tab: 'mine' } : {})
  }
  const back = () => setParams(personal ? { tab: 'mine' } : {}, { replace: true, preventScrollReset: true })
  return <div className="cape"><div className="page ps">
    <TrailTitle title={edit ? '新建提示词' : '提示词库'} sub={edit ? undefined : '收藏常用提示词，或从示例中挑选一条带入创作。'}>
      {edit ? <button className="action" onClick={() => edit ? tab(true) : back()}><ArrowLeft size={16} />返回列表</button>
        : <Link className="action primary" to="/prompts?new=1"><Plus size={16} />新建提示词</Link>}
    </TrailTitle>
    {edit ? <CreatePrompt saved={() => { tab(true); if (personal) void refetch() }} />
      : <>
        <div className="resource-toolbar">
          <TrailTabs label="提示词库" value={personal} change={tab}
            items={[[false, '系统提示词'], [true, '我的提示词']]} />
          <button className="resource-toggle" title="仅显示当前分类的本机收藏" aria-pressed={starred} onClick={() => { onlyStars(!starred); more(16) }}><Bookmark size={15} fill={starred ? 'currentColor' : 'none'} />收藏</button>
          <div className="resource-tools">
            <select aria-label="提示词语言" value={locale} onChange={e => language(e.target.value as Locale)} className="w-auto rounded-md border border-line bg-sheet px-2 py-1.5 text-sm">
              {LOCALES.map(l => <option key={l.code} value={l.code}>{l.native}</option>)}
            </select>
            <TrailSearch label="搜索标题、正文或标签" value={q} change={(v) => { filter(''); setQ(v); more(16) }} />
            <TrailTabs className="resource-density" label="提示词视图" value={compact} change={setCompact}
              items={[[false, <LayoutGrid size={16} />, '网格视图'], [true, <List size={16} />, '列表视图']]} />
          </div>
        </div>
        {!!list.length && <div className="ps-tags">
          {['', ...groups].map((g) => <button key={g} aria-pressed={g === category} onClick={() => { filter(g); more(16) }}>{g || '全部'} {g ? list.filter((p) => p.category === g).length : list.length}</button>)}
        </div>}
        {isError ? <button onClick={() => refetch()}>读取失败，点击重试</button> : !data ? <p>正在读取提示词…</p> : !rows.length ?
          <div className="sheet center empty col"><AnimatedEmpty scene={query ? 'search' : 'history'} /><h2>{starred ? '这里还没有收藏' : query || category ? '没有匹配的提示词' : '还没有保存提示词'}</h2><button className="action" onClick={() => tab(personal)}>查看全部</button></div>
          : <div className={'ps-grid' + (compact ? ' ps-compact' : '')}>
            {rows.slice(0, limit).map((p) => <PromptCard key={p.id} item={p} locale={locale} stars={stars}
              open={() => setParams(personal ? { tab: 'mine', id: p.id } : { id: p.id }, { preventScrollReset: true })}
              apply={() => void fullPromptText(p, locale).then((text) => useImage(p, text), () => toast.error('读取完整提示词失败'))}
              label="带入生图" />)}
          </div>}
        <Dialog open={!!id} onOpenChange={(open) => { if (!open) back() }}>
          <DialogContent aria-describedby={undefined} className="ps-modal max-h-[91dvh] max-w-[1120px] overflow-y-auto border-0 p-0">
            <DialogTitle className="sr-only">提示词详情</DialogTitle>
            <div className="cape"><div className="ps">
              {selected ? <Detail key={selected.id} item={selected} useImage={(text) => useImage(selected, text)}
                initialLanguage={locale} removed={() => { back(); void refetch() }} />
                : <p className="ps-loading">{isError ? '读取失败' : data ? '未找到提示词' : '正在加载…'}</p>}
            </div></div>
          </DialogContent>
        </Dialog>
        {rows.length > limit && <div ref={sentinel} className="ps-more" role="status">已显示 {limit} / {rows.length} 条</div>}
      </>}
  </div></div>
}
