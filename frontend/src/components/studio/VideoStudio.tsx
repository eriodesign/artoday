import { FilmSelect } from './FilmSelect'
import { VideoEntryCard } from '@/components/video/VideoEntryCard'
import { VideoTaskArt } from '@/components/video/VideoTaskArt'
import { openFilm, restoreFilm } from '@/stores/filmDesk'
import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeft, Check, ChevronRight, Clapperboard, Film, FolderOpen, LoaderCircle, Upload, ArrowRight, Plus } from 'lucide-react'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { useStudioUi } from '@/stores/studioUi'
import { useBoardStore } from '@/stores/board'
import { t as translate, useT } from '@/stores/locale'
import { useRecipeStore } from '@/stores/recipes'
import { addFilesToBoard, placeLibraryMedia } from '@/lib/boardUpload'
import { AssetPicker } from '@/components/library/AssetPicker'
import type { LibraryAsset } from '@/api/library'
import { imageSrc } from '@/lib/imageUrl'
import { effectiveLocked, frameOwnerMap, visibleElements } from '@/lib/layers'
import { outputKind } from '@/lib/opNodes'
import { assignSlots, BUILTIN_RECIPES, recipeConnectionError, type Recipe } from '@/lib/recipes'
import { studioActions } from '@/lib/studioActions'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { videoEntries, type VideoEntry } from '@/components/video/entries'
import { upstreamGraph } from '@/lib/videoGraph'
import type { FilmElement, OpElement } from '@/types/board'
import { DramaEditor } from './DramaStudio'
import { UgcEditor } from './UgcStudio'
import { ShotReview } from './ReviewDesk'
import { VideoTimeline } from './VideoTimeline'
import { TalentBoardButton } from './TalentBoardButton'

type Page = 'home' | 'episode' | 'drama' | 'ugc' | 'review' | 'media' | { id: string; parents?: string[] } | { recipe: Recipe }
const store = useBoardStore.getState

function entryPage(entry: VideoEntry): Page {
  if ('recipe' in entry) return { recipe: entry.recipe }
  if (entry.id === 'story_film') return { recipe: BUILTIN_RECIPES.find(r => r.id === entry.id)! }
  switch (entry.id) {
    case 'episode': case 'drama': case 'ugc': case 'media': return entry.id
    default: return 'home'
  }
}

export function VideoStudio() {
  const t = useT()
  const [page, setPage] = useState<Page>()
  const [working, setWorking] = useState(false)
  const session = useBoardStore(s => s.session)
  const [params, setParams] = useSearchParams()
  const mode = params.get('video')
  const timeline = params.get('timeline')
  const disabled = useBoardStore(s => s.teamRole === 'viewer' || !s.projectId || s.loading)
  useEffect(() => {
    setPage(undefined)
    setWorking(false)
    if (disabled) return
    const show = (event: Event) => {
      const id = (event as CustomEvent<string>).detail
      setPage(id ? { id } : 'home')
    }
    window.addEventListener('artoday:video-studio', show)
    return () => window.removeEventListener('artoday:video-studio', show)
  }, [session, disabled])
  useEffect(() => {
    if (disabled || !mode) return
    // Open the deep-linked entry once, then drop ?video= so a later session change does not reopen it.
    // Reuse a film node on reload. Never submit work from a deep link.
    const entry = videoEntries(translate).find(v => v.id === mode)
    if (mode === 'timeline' && timeline) {
      const node = useBoardStore.getState().get(timeline)
      if (node?.kind === 'op' && node.tool === 'concat_video') setPage({ id: timeline })
    } else if (entry?.id === 'episode') {
      restoreFilm()
      if (!store().filmId) openFilm()
    } else if (entry) setPage(entryPage(entry))
    setParams(prev => {
      const next = new URLSearchParams(prev)
      next.delete('video')
      if (mode === 'timeline') next.delete('timeline')
      return next
    }, { replace: true })
  }, [disabled, mode, timeline, setParams])
  if (disabled) return null
  const home = () => setPage('home')
  const created = (id: string) => {
    store().setSelection([id])
    setPage({ id })
  }
  const close = () => setPage(undefined)
  return <Dialog open={!!page} onOpenChange={open => { if (!open && !working) close() }}>
    {page === 'home' && <Home go={setPage} close={close} />}
    {page === 'drama' && <DramaEditor back={home} created={created} dub={dub => { close(); openFilm(dub) }} />}
    {page === 'ugc' && <UgcEditor back={home} created={created} />}
    {page === 'review' && <DialogContent className="review-desk">
      <div className="rd-head">
        <Button variant="ghost" size="icon" disabled={working} aria-label={t('返回')} onClick={home}><ArrowLeft /></Button>
        <DialogTitle>{t('分镜审核')}</DialogTitle>
        <DialogDescription className="sr-only">{t('分镜短片')}</DialogDescription>
      </div>
      <ShotReview onWorking={setWorking} />
    </DialogContent>}
    {page && typeof page === 'object' && 'id' in page && <VideoTimeline key={page.id} id={page.id} close={close}
      back={() => {
        const parent = page.parents?.at(-1)
        if (!parent) return home()
        store().setSelection([parent])
        setPage({ id: parent, parents: page.parents?.slice(0, -1) })
      }}
      open={id => setPage({ id, parents: [...(page.parents ?? []), page.id] })} />}
    {(page === 'media' || (page && typeof page === 'object' && 'recipe' in page)) &&
      <Sources recipe={page === 'media' ? undefined : page.recipe} back={home} created={created} />}
  </Dialog>
}

function Home({ go, close }: { go: (p: Page) => void; close: () => void }) {
  const t = useT()
  const navigate = useNavigate()
  const elements = useBoardStore(s => s.elements)
  const selected = useBoardStore(s => s.selectedIds)
  const mine = useRecipeStore(s => s.mine)
  useEffect(() => {
    if (!useRecipeStore.getState().loaded) void useRecipeStore.getState().load()
  }, [])
  const entries = useMemo(() => videoEntries(t, true), [t])
  const cards = entries.filter(e => !['episode', 'media', 'home'].includes(e.id))
  const templates = mine.filter(r => r.nodes.some(n => n.tool === 'concat_video'))
  const recent = useMemo(() => {
    const byId = new Map(elements.map(el => [el.id, el]))
    const ids = new Set(selected)
    return visibleElements(elements).filter((e): e is OpElement => e.kind === 'op' && e.tool === 'concat_video')
      .map(op => ({ op, active: ids.size && upstreamGraph(op, id => byId.get(id)).some(n => ids.has(n.id) || n.outputIds.some(id => ids.has(id))) }))
      .sort((a, b) => Number(b.active) - Number(a.active) || b.op.createdAt - a.op.createdAt)
  }, [elements, selected])
  const films = elements.filter((el): el is FilmElement => el.kind === 'film')
  const owners = frameOwnerMap(elements)
  const available = films.filter(el => !effectiveLocked(el, owners))
  const current = available.find(el => selected.includes(el.id)) ?? available[0]
  const tasks = [
    { title: t('生成视频'), task: 'generate', hint: t('用图片或文字生成单个镜头'), run: () => {
      const id = studioActions.createOp('generate_video', { inputIds: selected })
      if (id) {
        close()
        useStudioUi.getState().inspect(id)
      }
    } },
    { title: t('从已有素材剪辑'), task: 'edit', hint: t('上传视频或选择画布素材'), run: () => go('media') },
    { title: t('影视工作台'), task: 'studio', hint: current
      ? t('继续制作') + ' · ' + (current.plan.title || t('未命名短剧'))
      : [t('分集'), t('剧本'), t('分镜'), t('成片导出')].join(' · '),
      disabled: !!films.length && !current, run: () => { close(); openFilm(undefined, current?.id) } },
  ] as const
  const shots = elements.some(e => e.kind === 'image' && e.meta?.shot)
  function newTimeline() {
    const id = studioActions.createOp('concat_video')
    if (id) go({ id })
  }
  return <DialogContent className="native video-start flex max-h-[94dvh] max-w-[932px] flex-col gap-0 overflow-hidden bg-sheet! p-0">
    <header className="vt-header">
      <div>
        <DialogTitle>{t('视频创作')}</DialogTitle>
        <DialogDescription>{t('添加节点不扣积分，运行时计费。')}</DialogDescription>
      </div>
      {shots && <Button variant="outline" size="sm" onClick={() => go('review')}>{t('分镜审核')}<ChevronRight /></Button>}
    </header>
    <section className="vt-body">
      <div className="vt-choices">
        {tasks.map(item => {
          const disabled = 'disabled' in item && item.disabled
          const hint = disabled ? t('已锁定') : item.hint
          return <button type="button" key={item.task} aria-label={item.title} aria-description={hint}
            data-task={item.task} disabled={disabled} onClick={item.run}>
            <VideoTaskArt task={item.task} />
            <span className="vt-copy">
              <span>{item.title}<ArrowRight size={17} /></span>
              <span title={hint}>{hint}</span>
            </span>
          </button>
        })}
      </div>
      {available.length > 1 && <div className="flex flex-wrap gap-2">
        {available.filter(el => el !== current).map(el =>
          <Button key={el.id} variant="outline" size="sm" className="max-w-full" onClick={() => { close(); openFilm(undefined, el.id) }}>
            <Clapperboard /><span className="truncate">{el.name || el.plan.title || t('未命名短剧')}</span>
          </Button>)}
      </div>}
      {!!recent.length && <div>
        <h3 className="vt-heading mb-3">{t('继续剪辑')}</h3>
        <div className="grid max-h-36 gap-2 overflow-y-auto sm:grid-cols-2">
          {recent.map(({ op, active }) => <button key={op.id} onClick={() => go({ id: op.id })}
            className="flex min-w-0 items-center gap-2.5 rounded-lg border border-line bg-panel p-3 text-left text-[13px] hover:border-mark">
            <Film className="size-4 shrink-0 text-mark" />
            <span className="min-w-0 flex-1 truncate font-medium">{op.name || t('视频剪辑')}</span>
            <span className="shrink-0 text-xs tabular-nums text-mute">{t('镜头')} · {op.inputs.filter(l => l.port === 'clips').length}</span>
            {active ? <Check className="size-4 text-mark" /> : <ChevronRight size={15} />}
          </button>)}
        </div>
      </div>}
      <div>
        <div className="vt-section">
          <h3 className="vt-heading">{t('视频模板')}</h3>
          <button type="button" onClick={newTimeline} aria-label={t('自由分镜')}><Plus size={16} />{t('从空白时间轴开始')}</button>
        </div>
        <div className="vt-templates">
          {cards.map(entry => <VideoEntryCard key={entry.id} entry={entry}
            onOpen={entry => {
              if ('route' in entry && entry.route) {
                close()
                navigate(entry.route)
                return
              }
              go(entryPage(entry))
            }} />)}
        </div>
      </div>
      {!!templates.length && <div>
        <h3 className="vt-heading mb-3 flex items-center gap-2"><FolderOpen size={15} />{t('我的模板')}</h3>
        <div className="flex flex-wrap gap-2">{templates.map(recipe => <Button key={recipe.id} size="sm" variant="outline"
          className="max-w-full" onClick={() => go({ recipe })}><span className="truncate">{recipe.name}</span><ChevronRight /></Button>)}</div>
      </div>}
    </section>
  </DialogContent>
}

function Sources({ recipe, back, created }: { recipe?: Recipe; back: () => void; created: (id: string) => void }) {
  const t = useT()
  const elements = useBoardStore(s => s.elements)
  const [initial] = useState(() => store().selectedIds.map(store().get).filter(e => e?.kind === 'image' || e?.kind === 'video' || e?.kind === 'text'))
  const [mapping, setMapping] = useState(() => recipe ? assignSlots(recipe, initial) : {})
  const [ids, setIds] = useState(() => initial.filter(e => e.kind === 'video').map(e => e.id))
  const [busy, setBusy] = useState(false)
  const [slot, setSlot] = useState('')
  const [batchKey, setBatchKey] = useState('')
  const [batch, setBatch] = useState<string[]>([])
  // Track which input the library is filling. Without a template this is an editing clip.
  const [library, setLibrary] = useState<string | null>(null)
  const primary = recipe?.inputs.find(i => i.key === batchKey)
  const file = useRef<HTMLInputElement>(null)
  const sources = visibleElements(elements).filter(e => e.kind === 'image' || e.kind === 'video' || e.kind === 'text')
  // A storyboard short requires an idea in the storyboard node before it can start.
  const story = recipe?.id === 'story_film'
  const [idea, setIdea] = useState('')
  const [shots, setShots] = useState(3)
  const invalid = recipe && recipeConnectionError(recipe)
  const canAdd = story && !idea.trim() ? false : recipe ? recipe.inputs.every(input => input.key === batchKey
    ? batch.length > 0 && batch.every(id => outputKind(store().get(id)) === input.kind)
    : recipe.id === 'story_film' || (input.optional && !mapping[input.key]) || outputKind(store().get(mapping[input.key])) === input.kind) : !!ids.length
  async function upload(files: File[]) {
    const session = store().session
    setBusy(true)
    try {
      const added = await addFilesToBoard(files)
      if (session !== store().session || !added.length) return
      if (batchKey && slot === batchKey) setBatch(cur => [...new Set([...cur, ...added])])
      else if (recipe) setMapping(m => ({ ...m, [slot]: added[0] }))
      else setIds(cur => [...cur, ...added])
    } finally { setBusy(false) }
  }
  function pickLibrary(key: string, list: LibraryAsset[]) {
    const placed = placeLibraryMedia(list)
    const added = 'mediaIds' in placed ? placed.mediaIds : []
    if (!added.length) return
    if (!recipe) setIds(cur => [...cur, ...added])
    else if (key === batchKey) setBatch(cur => [...new Set([...cur, ...added])])
    else setMapping(m => ({ ...m, [key]: added[0] }))
  }
  const libraryInput = recipe?.inputs.find(i => i.key === library)
  const libraryVideo = library !== null && (!recipe || libraryInput?.kind === 'video')
  function apply() {
    if (!canAdd || invalid || busy) return
    const story_ = story && recipe ? { ...recipe, nodes: recipe.nodes.map(n => n.tool === 'storyboard' ? { ...n, args: { ...n.args, brief: idea.trim(), shots } } : n) } : recipe
    // Remove links for unused optional inputs so the node can leave its waiting state.
    const empty = new Set(recipe?.inputs.filter(i => i.optional && i.key !== batchKey && !mapping[i.key]).map(i => 'in:' + i.key))
    const used = story_ && empty.size ? {
      ...story_, inputs: story_.inputs.filter(i => !empty.has('in:' + i.key)),
      nodes: story_.nodes.map(n => ({ ...n, links: n.links.filter(l => !empty.has(l.from)) })),
    } : story_
    if (used && primary) {
      const films = studioActions.applyVideoBatch(used, batch.map(id => ({ ...mapping, [batchKey]: id })), batchKey)
      if (films.length) back()
      return
    }
    const id = used ? studioActions.applyRecipe(used, { inputIds: Object.values(mapping).filter(Boolean), slotIds: mapping })
      .filter(id => store().get(id)?.kind === 'op' && (store().get(id) as OpElement).tool === 'concat_video').at(-1)
      : studioActions.createOp('concat_video', { inputIds: ids, port: 'clips' })
    if (id) created(id)
  }
  return <DialogContent className="native flex max-h-[90dvh] max-w-[710px] flex-col gap-0 overflow-hidden bg-sheet! p-0">
    <header className="flex items-center gap-2 border-b border-line py-4 pl-4 pr-12">
      <Button variant="ghost" size="icon" aria-label={t('返回')} onClick={back}><ArrowLeft /></Button>
      <div><DialogTitle>{recipe ? t(recipe.name) : t('从已有素材剪辑')}</DialogTitle>
        <DialogDescription className="mt-1 text-xs text-mute">{recipe?.desc ? t(recipe.desc) : t('按点击顺序添加片段')}</DialogDescription>
      </div>
    </header>
    <input hidden multiple={!recipe || !!batchKey && slot === batchKey} type="file" ref={file} accept={recipe ? 'image/*,video/*' : 'video/*'}
      onChange={e => { void upload(Array.from(e.target.files ?? [])); e.target.value = '' }} />
    <div className="space-y-4 overflow-y-auto p-5 text-[13px]">
      {story && <div className="space-y-2">
        <label className="font-medium" htmlFor="story-idea">{t('一句创意')}</label>
        <Textarea id="story-idea" rows={3} value={idea} onChange={e => setIdea(e.target.value)}
          placeholder={t('例如：清晨的城市里，一位女孩穿着橙色夹克骑车去咖啡店')} />
        <div className="flex items-center gap-2 text-xs">
          <span>{t('镜头数')}</span>
          <FilmSelect id="story-shots" label={t('镜头数')} value={String(shots)} className="w-24"
            onChange={v => setShots(Number(v))} options={[2, 3, 4, 5, 6].map((n): [string, string] => [String(n), String(n)])} />
          <span className="text-mute">{t('每个镜头生成一段视频，镜头越多费用越高')}</span>
        </div>
      </div>}
      {recipe ? recipe.inputs.map(input => <div key={input.key} className="flex flex-wrap items-center gap-2">
        <div className="flex w-full items-center gap-2">
          <label className="mr-auto font-medium" htmlFor={'bind-' + input.key}>{t(input.label)}</label>
          {input.kind !== 'text' && <label className="inline-flex items-center gap-1.5 text-xs">
            <input type="checkbox" disabled={busy} checked={batchKey === input.key} onChange={e => {
              setBatchKey(e.target.checked ? input.key : '')
              setBatch([...new Set([...initial.filter(el => el.kind === input.kind).map(el => el.id), mapping[input.key]].filter(Boolean))])
            }} />{t('批量套用')}
          </label>}
        </div>
        {batchKey === input.key ? <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => setBatch(sources.filter(el => el.kind === input.kind).map(el => el.id))}>{t('全选')}</Button>
          <Button variant="ghost" size="sm" onClick={() => setBatch([])}>{t('清空')}</Button>
          <span>{batch.length} × {t('成片')}</span>
        </div> : <FilmSelect id={'bind-' + input.key} label={t(input.label)} value={mapping[input.key] || ''} className="flex-1"
          onChange={id => setMapping({ ...mapping, [input.key]: id })}
          options={[['', '—'], ...sources.filter(e => e.kind === input.kind).map((e): [string, string] => [e.id, e.name || e.label || e.id])]} />}
        {input.kind !== 'text' && <Button variant="outline" disabled={busy} onClick={() => {
          setSlot(input.key)
          if (file.current) { file.current.accept = input.kind + '/*'; file.current.click() }
        }}><Upload />{t('上传')}</Button>}
        {input.kind !== 'text' && <Button variant="outline" disabled={busy} onClick={() => setLibrary(input.key)}><FolderOpen />{t('素材库')}</Button>}
        {/* Place the library front view on the canvas and connect it as the character reference. */}
        {input.person && batchKey !== input.key && <TalentBoardButton disabled={busy} views={['front']}
          onAdded={ids => setMapping(m => ({ ...m, [input.key]: ids[0] }))} />}
        {batchKey === input.key && <div className="grid max-h-64 w-full grid-cols-3 gap-2 overflow-y-auto px-1 py-2 sm:grid-cols-5">
          {sources.filter(el => el.kind === input.kind && el.kind !== 'text').map(el => <button key={el.id} aria-pressed={batch.includes(el.id)}
            className="relative min-w-0 overflow-hidden rounded-lg border border-line bg-panel text-left aria-pressed:ring-2 aria-pressed:ring-mark"
            onClick={() => setBatch(batch.includes(el.id) ? batch.filter(id => id !== el.id) : [...batch, el.id])}>
            {el.kind === 'image' ? <img alt="" src={imageSrc(el.url, 256, el.remoteUrl)} className="h-20 w-full object-cover" /> : <Film className="m-auto h-20" />}
            <span className="block truncate px-2 py-1.5">{el.name || el.label}</span>
            {batch.includes(el.id) && <span className="absolute right-1 top-1 rounded-full bg-lime p-1 text-onyx"><Check size={14} /></span>}
          </button>)}
        </div>}
      </div>) : <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        <button disabled={busy} className="flex min-h-24 flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-line hover:border-mark"
          onClick={() => file.current?.click()}>{busy ? <LoaderCircle className="animate-spin" /> : <Upload size={18} />}{t('上传视频')}</button>
        <button disabled={busy} className="flex min-h-24 flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-line hover:border-mark"
          onClick={() => setLibrary('')}><FolderOpen size={18} />{t('从素材库选')}</button>
        {sources.filter(e => e.kind === 'video').map(e => <button key={e.id} aria-pressed={ids.includes(e.id)}
          className="overflow-hidden rounded-lg border border-line text-left aria-pressed:ring-2 aria-pressed:ring-mark"
          onClick={() => setIds(ids.includes(e.id) ? ids.filter(id => id !== e.id) : [...ids, e.id])}>
          <video preload="metadata" muted playsInline src={e.url} className="h-24 w-full bg-onyx object-contain" />
          <span className="block truncate p-2">{ids.includes(e.id) && (ids.indexOf(e.id) + 1) + ' · '}{e.name || e.label}</span>
        </button>)}
      </div>}
      {recipe && <div className="flex gap-2">{Object.keys(mapping).filter(k => k !== batchKey).map((key, i) => {
        const id = mapping[key]
        const img = store().get(id)
        return img?.kind === 'image' && <img key={i} className="size-16 rounded-lg object-contain" alt={img.label} src={imageSrc(img.url, 128, img.remoteUrl)} />
      })}</div>}
      {invalid && <p role="alert" className="text-hot">{t(invalid)}</p>}
    </div>
    <AssetPicker open={library !== null} onOpenChange={open => { if (!open) setLibrary(null) }}
      allowVideo={libraryVideo} onlyVideo={libraryVideo} max={!recipe || library === batchKey ? 24 : 1}
      label={libraryInput ? t(libraryInput.label) : t('视频片段')} onPick={list => library !== null && pickLibrary(library, list)} />
    <footer className="flex items-center justify-end gap-3 border-t border-line p-4">
      <span className="mr-auto text-xs text-mute">{t('添加节点不扣积分，运行时计费。')}</span>
      <Button disabled={!canAdd || !!invalid || busy} onClick={apply}>{t(batchKey ? '批量套用' : '编辑时间轴')}<ChevronRight /></Button>
    </footer>
  </DialogContent>
}
