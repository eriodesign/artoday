import { VisionAction } from '@/components/market/VisionAction'
import { ReferenceGallery } from './ReferenceGallery'
import { AnimatedEmpty } from '@/components/AnimatedEmpty'
import { acceptsLibraryFile, canPickAsset, fileExtension, libraryAccept, libraryKind, matchesLibraryFilter, type LibraryFilter } from '@/lib/libraryMedia'
import { LibraryMedia } from './LibraryMedia'
import { useNavigate } from 'react-router-dom'
import { createProject } from '@/api/projects'
import { useStudioUi } from '@/stores/studioUi'
import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react'
import { Check, Expand, FolderInput, Loader2, MoreHorizontal, PencilLine, Play, Star, Trash2, Upload } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Chip } from '@/components/ui/chip'
import { EmptyBlock } from '@/components/ui/cards'
import { CoverPanel } from '@/components/ui/cover'
import { SearchInput } from '@/components/ui/search-field'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { useConfirm } from '@/components/ui/confirm'
import {
  listAssetGroups, listLibrary, updateLibraryAsset, uploadToLibrary, type LibraryAsset, type LibraryScope,
} from '@/api/library'
import { cleanError } from '@/lib/brand'
import { downloadMedia, normalizeMediaUrl } from '@/lib/media'
import { toast } from '@/lib/toast'
import { cn } from '@/lib/utils'
import { useTeamQuery, type TeamAsset } from '@/api/work'
import { LibraryFilters, LibrarySources, useLibrarySource, type LibraryView } from './LibraryFilters'
export type { LibraryView } from './LibraryFilters'

const SOURCE_LABEL: Record<string, string> = { upload: '上传', external: '链接导入', ai_generated: '画布输出', team: '团队素材库' }

/** Card caption with file type and source. */
export function assetMeta(a: LibraryAsset) {
  const kind = fileExtension(a) || { image: '图片', video: '视频', audio: '音频', pdf: 'PDF', file: '文件' }[libraryKind(a)]
  const dur = libraryKind(a) === 'video' && a.duration && a.duration > 0 ? ` · ${Math.round(a.duration)}s` : ''
  return `${kind}${dur} · ${SOURCE_LABEL[a.source] ?? '素材'}`
}

function LibraryTile({ asset, onClick, selected, actions, badge }: {
  asset: LibraryAsset
  onClick: () => void
  selected?: boolean
  actions?: React.ReactNode
  badge?: React.ReactNode
}) {
  return <div className="lib-tile" data-selected={selected}>
    <button className="lib-face" type="button" onClick={onClick} aria-pressed={selected} aria-label={asset.name} title={asset.name}>
      <LibraryMedia asset={asset} key={asset.url} />
      {badge && <span className="lib-badge">{badge}</span>}
      <strong>{asset.name || '未命名'}</strong>
      <small>{assetMeta(asset)}</small>
    </button>
    {actions && <div className="lib-actions">{actions}</div>}
  </div>
}

function useGroups() {
  const [groups, setGroups] = useState<Array<{ name: string; count: number }>>([])
  const reload = useCallback(() => { listAssetGroups().then(setGroups).catch(() => {}) }, [])
  useEffect(() => { reload() }, [reload])
  return [groups, reload] as const
}

/** Load assets in pages and reset on scope, group or query changes. */
function useLibraryList(params: { scope: LibraryScope; group?: string; q: string; kind?: LibraryFilter }) {
  const [items, setItems] = useState<LibraryAsset[]>([])
  const [next, setNext] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [revision, refresh] = useState(0)
  const reqId = useRef(0)
  const load = useCallback(async (more = false, cursor?: string | null) => {
    const id = ++reqId.current
    setLoading(true)
    try {
      const res = await listLibrary({ scope: params.scope, group: params.group, q: params.q.trim() || undefined, type: params.kind === 'all' ? undefined : params.kind, before_id: more ? cursor ?? undefined : undefined })
      if (id !== reqId.current) return
      const page = res.items.filter(asset => matchesLibraryFilter(asset, params.kind))
      setItems(prev => more ? [...prev, ...page] : page)
      setNext(res.next_before_id)
    } catch (err: any) {
      if (id === reqId.current) toast.error(cleanError(err?.message) || '素材库加载失败')
    } finally {
      if (id === reqId.current) setLoading(false)
    }
  }, [params.scope, params.group, params.q, params.kind])
  useEffect(() => {
    setLoading(true)
    setItems([])
    setNext(null)
    const t = window.setTimeout(() => void load(false), params.q ? 250 : 0)
    return () => { window.clearTimeout(t); reqId.current++ }
  }, [load, params.q, revision])
  return { items, setItems, next, loading, reload: () => refresh((v) => v + 1), more: () => load(true, next) }
}

/** Rename or group individual assets or a selection. */
function EditAssetDialog({ assets, groups, onClose, onSave }: {
  assets: LibraryAsset[] | null
  groups: string[]
  onClose: () => void
  onSave: (patch: { name?: string; tags?: string; group: string | null }) => void
}) {
  const one = assets?.length === 1 ? assets[0] : null
  const [tags, setTags] = useState('')
  const [name, setName] = useState('')
  const [group, setGroup] = useState('')
  useEffect(() => {
    if (!assets) return
    setTags(one?.tags || '')
    setName(one?.name ?? '')
    const g = new Set(assets.map((a) => a.group ?? ''))
    setGroup(g.size === 1 ? [...g][0] : '')
  }, [assets, one])
  return (
    <Dialog open={!!assets} onOpenChange={(o) => { if (!o) onClose() }}>
      <DialogContent className="max-w-[420px]">
        <DialogHeader>
          <DialogTitle className="pr-8 text-[17px]">{one ? '编辑素材' : `放进商品分组（${assets?.length ?? 0} 个）`}</DialogTitle>
          <DialogDescription>商品分组让同一个商品的图在应用、画布里都能一下找到。留空 = 不分组。</DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-3"
          onSubmit={(e) => { e.preventDefault(); onSave({ ...(one ? { tags } : {}), ...(one && name.trim() && name.trim() !== one.name ? { name: name.trim() } : {}), group: group.trim() || null }) }}
        >
          {one && (
            <label className="grid gap-1 text-xs font-[620]">名称
              <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="文件名" />
            </label>
          )}
          <label className="grid gap-1 text-xs font-[620]">商品分组
            <Input autoFocus={!one} list="library-groups" value={group} onChange={(e) => setGroup(e.target.value)} placeholder="商品名，例如 GLP007 波西米亚编发" />
            <datalist id="library-groups">{groups.map((g) => <option key={g} value={g} />)}</datalist>
          </label>
          {one && libraryKind(one) === 'image' && <VisionAction key={one.id} images={[{ kind: 'image', url: one.url }]} title="识别标签"
            question="仅返回不超过12个中文搜索标签，空格分隔，不输出其他文字。包括素材类别、商品品类、可见颜色、版型、姿势、场景、光线，不猜测品牌身份和材质成分。"
            apply={text => setTags(text.slice(0, 512))} />}
          {one && <label className="grid gap-2 text-xs">素材标签
            <Input value={tags} maxLength={512} onChange={e => setTags(e.target.value)} placeholder="空格分隔，例如 白色 针织 宽松" />
            <span className="flex flex-wrap gap-1">{['商品','模特','服装','姿势','场景','光影','风格','排版'].map(tag =>
              <Button type="button" key={tag} size="xs" variant="outline" onClick={() => setTags([...new Set([...tags.split(/[,，\s]+/).filter(Boolean), tag])].join(' '))}>{tag}</Button>)}</span>
          </label>}
          <DialogFooter className="pt-1">
            <Button type="button" variant="outline" onClick={onClose}>取消</Button>
            <Button type="submit">保存</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

/** Preview a large image with its name, group and type. */
export function AssetPreview({ asset, onClose, actions, picker }: { picker?: boolean; asset: LibraryAsset | null; onClose: () => void; actions?: React.ReactNode }) {
  const navigate = useNavigate()
  const [busy, setBusy] = useState(false)
  const open = async (a: LibraryAsset) => {
    if (busy) return
    setBusy(true)
    try {
      const p = await createProject({ name: a.name.slice(0, 80) })
      useStudioUi.getState().setPendingImport({ title: '', text: '', source_url: '', images: [{
        url: normalizeMediaUrl(a.url), width: a.width || 0, height: a.height || 0, source_url: '',
      }] })
      navigate('/projects/' + p.id)
    } catch { toast.error('打开画布失败') }
    finally { setBusy(false) }
  }
  const clone = (a: LibraryAsset) => {
    useStudioUi.getState().setPendingForm({
      recipeId: 'clone_detail', from:'素材库', overrides:{},
      values:{ aux:[{ kind:'image', url:normalizeMediaUrl(a.url), width:a.width ?? undefined, height:a.height ?? undefined, label:a.name }] },
    })
    navigate('/apps/t/clone_detail')
  }
  return (
    <Dialog open={!!asset} onOpenChange={o => { if (!o) onClose() }}>
      <DialogContent className="lib-preview max-h-[92dvh] max-w-[860px] gap-3 overflow-auto" data-kind={asset && libraryKind(asset)}>
        <DialogTitle className="truncate pr-9 text-[17px] tracking-normal" title={asset?.name}>{asset?.name || '素材详情'}</DialogTitle>
        <DialogDescription className="truncate">
          {asset && [assetMeta(asset), asset.group, asset.width && asset.height && asset.width + ' × ' + asset.height,
            asset.file_size && (asset.file_size < 1048576 ? Math.ceil(asset.file_size / 1024) + ' KB' : (asset.file_size / 1048576).toFixed(1) + ' MB'),
          ].filter(Boolean).join(' · ')}
        </DialogDescription>
        {asset && <>
          <LibraryMedia key={asset.url} asset={asset} large />
          {asset.tags && <p className="line-clamp-2 break-words text-xs text-mute" title={asset.tags}>{asset.tags}</p>}
          <DialogFooter className="flex-wrap">
            <time className="mr-auto self-center text-xs text-mute">{asset.created_at?.slice(0, 10)}</time>
            {libraryKind(asset) === 'file'
              ? <Button variant="outline" onClick={() => void downloadMedia(normalizeMediaUrl(asset.url), asset.name)}>下载文件</Button>
              : <Button variant="outline" asChild><a href={normalizeMediaUrl(asset.url)} target="_blank" rel="noreferrer">打开原文件</a></Button>}
            {actions}
            {!picker && libraryKind(asset) === 'image' && <>
              <Button variant="outline" onClick={() => clone(asset)}>克隆版式</Button>
              <Button disabled={busy} onClick={() => void open(asset)}>在画布中使用</Button>
            </>}
          </DialogFooter>
        </>}
      </DialogContent>
    </Dialog>
  )
}

export interface LibraryManagerHandle { upload: () => void; detail: () => void }

/**
 * Show one grid per product group, with separate grids for ungrouped photos and favorites. Favorites and
 * generated views use one grid. Item menus offer preview, edits, favorite and remove. Multi-select
 * supports bulk grouping, favorites and removal.
 */
export const LibraryManager = forwardRef<LibraryManagerHandle, { view: LibraryView; kind?: LibraryFilter; q: string; selecting: boolean; onSelectingChange: (v: boolean) => void }>(
  function LibraryManager({ view, kind, q, selecting, onSelectingChange }, ref) {
    const scope: LibraryScope = view === 'groups' ? 'all' : view
    const { items, setItems, next, loading, more, reload } = useLibraryList({ scope, q, kind })
    const [groups, reloadGroups] = useGroups()
    const [picked, setPicked] = useState<string[]>([])
    const [uploading, setUploading] = useState(0)
    const [editing, setEditing] = useState<LibraryAsset[] | null>(null)
    const [preview, setPreview] = useState<LibraryAsset | null>(null)
    const [ask, confirmDialog] = useConfirm()
    const fileRef = useRef<HTMLInputElement>(null)
    const uploadGroup = useRef<string | undefined>(undefined)

    useEffect(() => { if (!selecting) setPicked([]) }, [selecting])
    useEffect(() => { setPicked([]) }, [view, q, kind])
    const startUpload = (group?: string) => { uploadGroup.current = group; fileRef.current?.click() }
    useImperativeHandle(ref, () => ({
      upload: () => startUpload(undefined),
      detail: () => {
        if (items[0]) setPreview(items[0])
        else toast.message('请先上传素材或调整筛选条件')
      },
    }))

    const upload = async (files: File[], group?: string) => {
      const media = files.filter(acceptsLibraryFile)
      if (media.length < files.length) toast.message('支持图片、视频、音频、PDF、TXT 和 ZIP')
      if (!media.length) return
      setUploading((n) => n + media.length)
      const added: LibraryAsset[] = []
      await Promise.all(media.map(async (f) => {
        try {
          const a = await uploadToLibrary(f, f.name, group)
          added.push({ ...a, name: a.name || f.name, group: group ?? null, favorite: false })
        } catch (err: any) {
          toast.error(`${f.name} 上传失败：${cleanError(err?.message) || ''}`)
        } finally {
          setUploading((n) => n - 1)
        }
      }))
      if (added.length) {
        reload()
        reloadGroups()
        toast.success(`已上传 ${added.length} 个${group ? `到「${group}」` : ''}`)
      }
    }

    const patchMany = async (list: LibraryAsset[], patch: Parameters<typeof updateLibraryAsset>[1], done: string) => {
      try {
        const res = await Promise.all(list.map((a) => updateLibraryAsset(a.id, patch)))
        const ids = list.map((a) => a.id)
        setItems((prev) => prev
          .map((x) => res.find((r) => r.id === x.id) ?? x)
          .filter((x) => !(patch.hidden && ids.includes(x.id)) && !(view === 'favorites' && patch.favorite === false && ids.includes(x.id))))
        setPicked([])
        reloadGroups()
        toast.success(done)
      } catch (err: any) {
        toast.error(cleanError(err?.message) || '操作失败')
      }
    }
    const removeMany = async (list: LibraryAsset[]) => {
      if (!(await ask({ title: `从素材库移除 ${list.length} 个？`, description: '只是不在素材库里显示，文件不删：画布和运行里用到的地方照常能看。', confirm: '移除' }))) return
      void patchMany(list, { hidden: true }, '已从素材库移除')
    }
    const toggleFav = (list: LibraryAsset[]) => {
      const all = list.every((x) => x.favorite)
      void patchMany(list, { favorite: !all }, all ? '已取消收藏' : '已收藏')
    }

    const shelves = useMemo(() => {
      if (view !== 'groups') return [{ key: view, title: view === 'favorites' ? '收藏作品' : '全部生成', tag: null as string | null, group: undefined as string | undefined, list: items }]
      const byGroup = new Map<string, LibraryAsset[]>()
      const ungrouped: LibraryAsset[] = []
      const favs: LibraryAsset[] = []
      for (const a of items) {
        if (a.group) { if (!byGroup.has(a.group)) byGroup.set(a.group, []); byGroup.get(a.group)!.push(a) }
        // Group unassigned favorites, including uploaded references, on a separate shelf.
        else if (a.favorite) favs.push(a)
        else ungrouped.push(a)
      }
      return [
        ...[...byGroup.entries()].map(([g, list]) => ({ key: `g:${g}`, title: g, tag: '商品分组', group: g as string | undefined, list })),
        ...(ungrouped.length ? [{ key: 'ungrouped', title: '未分组', tag: null, group: undefined, list: ungrouped }] : []),
        ...(favs.length ? [{ key: 'favorites', title: '收藏作品', tag: null, group: undefined, list: favs }] : []),
      ]
    }, [items, view])

    const pickedSet = useMemo(() => new Set(picked), [picked])
    const pickedAssets = useMemo(() => items.filter((a) => pickedSet.has(a.id)), [items, pickedSet])
    const groupNames = useMemo(() => groups.filter((g) => g.name).map((g) => g.name), [groups])
    const groupCounts = useMemo(() => new Map(groups.map((x) => [x.name, x.count])), [groups])
    const countOf = (g: string) => groupCounts.get(g)

    const card = (a: LibraryAsset) => {
      const on = pickedSet.has(a.id)
      return (
        <LibraryTile
          key={a.id}
          asset={a}
          selected={on}
          onClick={() => (selecting ? setPicked((p) => (on ? p.filter((x) => x !== a.id) : [...p, a.id])) : setPreview(a))}
          badge={selecting
            ? (
              <span className={cn('grid size-5 place-items-center rounded-sm border', on ? 'border-mark bg-lime text-lime-ink' : 'border-line bg-sheet/90 text-transparent')}>
                <Check className="size-3" />
              </span>
            )
            : a.favorite ? <span className="grid size-5 place-items-center rounded-sm bg-sheet/90 text-mark"><Star className="size-3 fill-current" /></span> : undefined}
          actions={selecting ? undefined : (
            <DropdownMenu modal={false}>
              <DropdownMenuTrigger asChild>
                <button type="button" onClick={(e) => e.stopPropagation()} aria-label={`「${a.name}」的更多操作`} className="grid size-6 place-items-center rounded-sm border border-line bg-sheet text-editor-text hover:border-mark">
                  <MoreHorizontal className="size-3.5" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" onClick={(e) => e.stopPropagation()}>
                <DropdownMenuItem onClick={() => setPreview(a)}><Play />预览</DropdownMenuItem>
                <DropdownMenuItem onClick={() => setEditing([a])}><PencilLine />编辑名称与分组</DropdownMenuItem>
                <DropdownMenuItem onClick={() => toggleFav([a])}><Star />{a.favorite ? '取消收藏' : '收藏'}</DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem className="text-hot focus:text-hot" onClick={() => void removeMany([a])}><Trash2 />从素材库移除</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        />
      )
    }

    return (
      <div
        onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) e.preventDefault() }}
        onDrop={(e) => { if (e.dataTransfer.files.length) { e.preventDefault(); void upload(Array.from(e.dataTransfer.files)) } }}
      >
        <input ref={fileRef} type="file" hidden multiple accept={libraryAccept}
          onChange={(e) => { if (e.target.files) void upload(Array.from(e.target.files), uploadGroup.current); e.target.value = '' }} />

        {uploading > 0 && <div className="mb-3 flex items-center gap-2 text-xs text-mute"><Loader2 className="size-3.5 animate-spin" />正在上传 {uploading} 个…</div>}

        {!loading && items.length === 0 ? (
          <EmptyBlock
            title={kind && kind !== 'all' ? '没有匹配的素材' : view === 'favorites' ? '还没有收藏的作品' : view === 'generated' ? '还没有生成过图' : q ? '没有匹配的素材' : '素材库还是空的'}
            desc={kind && kind !== 'all' ? '试试其他关键词或分类' : view === 'favorites' ? '在结果页或画布上点「收藏」，成品会出现在这里。' : view === 'generated' ? '画布和应用生成的图（含绿幕、遮罩这类中间结果）都在这里。' : q ? `没有文件名或商品分组里带「${q}」的素材。` : '可拖入图片、视频、音频、PDF、TXT 和 ZIP'}
            action={['all','photos','groups'].includes(view) && !q ? <Button onClick={() => startUpload(undefined)}><Upload />上传素材</Button> : undefined}
          />
        ) : (
          view!=='groups' ? <div className="lib-grid">{items.map(card)}</div> :
          <div className="flex flex-col gap-[11px]">
            {shelves.map((s) => (
              <CoverPanel key={s.key} pad className="p-3" data-name={s.title}>
                <div className="mb-2.5 flex items-center justify-between gap-[9px]">
                  <h2 className="min-w-0 truncate text-base font-bold tracking-[-0.035em]">{s.title}</h2>
                  <span className="flex shrink-0 items-center gap-1.5">
                    {s.group && !selecting && (
                      <Button size="xs" variant="ghost" onClick={() => startUpload(s.group)} title={`上传到「${s.group}」`}><Upload />上传</Button>
                    )}
                    <Chip>{(s.group && countOf(s.group)) ?? s.list.length} 个</Chip>
                  </span>
                </div>
                <div
                  onDragOver={(e) => { if (s.group && e.dataTransfer.types.includes('Files')) e.preventDefault() }}
                  onDrop={(e) => { if (s.group && e.dataTransfer.files.length) { e.preventDefault(); e.stopPropagation(); void upload(Array.from(e.dataTransfer.files), s.group) } }}
                >
                  <div className="lib-grid">{s.list.map(card)}</div>
                </div>
              </CoverPanel>
            ))}
          </div>
        )}

        {loading && <div aria-busy="true" className="flex justify-center py-6"><Loader2 className="size-4 animate-spin text-mute" /></div>}
        {!loading && next && <div className="flex justify-center py-3"><Button variant="outline" onClick={() => void more()}>加载更多</Button></div>}

        {selecting && (
          <div className="sticky bottom-4 z-10 mx-auto mt-4 flex w-fit max-w-full flex-wrap items-center gap-2 rounded-lg border border-line bg-sheet p-1.5 pl-3 shadow-[0_12px_32px_-14px_rgb(16_20_12/0.35)]">
            <span className="text-xs font-[650]">{picked.length ? `选了 ${picked.length} 个` : '点卡片选择'}</span>
            <Button size="sm" variant="outline" disabled={!picked.length} onClick={() => setEditing(pickedAssets)}><FolderInput />放进分组</Button>
            <Button size="sm" variant="outline" disabled={!picked.length} onClick={() => toggleFav(pickedAssets)}><Star />{pickedAssets.length && pickedAssets.every((x) => x.favorite) ? '取消收藏' : '收藏'}</Button>
            <Button size="sm" variant="destructive" disabled={!picked.length} onClick={() => void removeMany(pickedAssets)}><Trash2 />移除</Button>
            <Button size="sm" variant="ghost" onClick={() => onSelectingChange(false)}>完成</Button>
          </div>
        )}

        <EditAssetDialog
          assets={editing}
          groups={groupNames}
          onClose={() => setEditing(null)}
          onSave={(patch) => {
            const list = editing ?? []
            setEditing(null)
            void patchMany(list, patch, patch.group ? `已放进「${patch.group}」` : '已保存')
          }}
        />
        <AssetPreview
          asset={preview}
          onClose={() => setPreview(null)}
          actions={preview && (
            <>
              <Button variant="outline" onClick={() => { const a = preview; setPreview(null); setEditing([a]) }}><PencilLine />编辑名称与分组</Button>
              <Button variant="outline" onClick={() => { toggleFav([preview]); setPreview(null) }}><Star />{preview.favorite ? '取消收藏' : '收藏'}</Button>

            </>
          )}
        />
        {confirmDialog}
      </div>
    )
  },
)

type TilePicker = {
  picked: LibraryAsset[]
  allowVideo: boolean
  onlyVideo?: boolean
  toggle: (a: LibraryAsset) => void
  preview: (a: LibraryAsset) => void
}

function PickerTile({ asset, picker }: { asset: LibraryAsset; picker: TilePicker }) {
  const n = picker.picked.findIndex(x => x.id === asset.id)
  const eligible = canPickAsset(asset, picker.allowVideo, picker.onlyVideo)
  return <LibraryTile asset={asset} selected={eligible ? n >= 0 : undefined}
    onClick={() => picker.toggle(asset)}
    actions={eligible && <button type="button" title="预览" aria-label={'预览 ' + asset.name} onClick={() => picker.preview(asset)}><Expand size={14} /></button>}
    badge={n >= 0 ? <span className="lib-rank">{n + 1}</span> : undefined} />
}

export function TeamLibrary({ query = '', work, picker, actions }: {
  query?: string
  work?: string
  picker?: TilePicker
  actions?: (file: TeamAsset) => React.ReactNode
}) {
  const [offset, page] = useState(0)
  const [preview, setPreview] = useState<LibraryAsset | null>(null)
  const params = new URLSearchParams({ limit: '41', offset: String(offset) })
  if (query.trim()) params.set('q', query.trim())
  if (work) params.set('work_id', work)
  const { data, isError, error, refetch } = useTeamQuery<TeamAsset[]>('/team/assets?' + params)
  if (isError) return <div className="flex items-center gap-2" role="alert">
    {error.message}<Button variant="outline" onClick={() => void refetch()}>重试</Button>
  </div>
  if (!data) return <Loader2 size={18} className="mx-auto my-6 animate-spin text-mute" />
  return <>
    {!data.length && <div className="rounded-xl border border-dashed border-line py-10 text-center text-[13px] text-mute">
      <AnimatedEmpty width={114} scene={query ? 'search' : 'folder'} />{query ? '没有匹配的素材' : '暂无团队素材'}
    </div>}
    <div className="lib-grid">
      {data.slice(0, 40).map(file => {
        // Personal and team assets have separate ID sequences, but share a selection.
        const asset: LibraryAsset = {
          id: 'team:' + file.id, url: file.url, type: file.media_type, source: 'team', name: file.label,
          group: file.category, favorite: false, width: null, height: null, created_at: file.created_at,
        }
        return picker ? <PickerTile key={file.id} asset={asset} picker={picker} />
          : <LibraryTile key={file.id} asset={asset} onClick={() => setPreview(asset)} actions={actions?.(file)} />
      })}
    </div>
    {(offset > 0 || data.length > 40) && <div className="mt-4 flex justify-center gap-2">
      {offset > 0 && <Button variant="outline" onClick={() => page(offset - 40)}>上一页</Button>}
      {data.length > 40 && <Button variant="outline" onClick={() => page(offset + 40)}>下一页</Button>}
    </div>}
    {preview && <AssetPreview picker asset={preview} onClose={() => setPreview(null)}
      actions={<a className="action" href={preview.url} download={preview.name}>下载</a>} />}
  </>
}

/** Keep selections while browsing other groups, formats and the reference gallery. */
export function LibraryPicker({ max = 12, onPick, onCancel, pickLabel, startInGallery, allowVideo = false, onlyVideo = false }: {
  max?: number
  onPick?: (assets: LibraryAsset[]) => void
  onCancel?: () => void
  pickLabel?: string
  startInGallery?: boolean
  allowVideo?: boolean
  onlyVideo?: boolean
}) {
  const [kind, setKind] = useState<LibraryFilter>(onlyVideo ? 'video' : allowVideo ? 'all' : 'image')
  const [preview, setPreview] = useState<LibraryAsset | null>(null)
  const library = useLibrarySource(startInGallery ? 'references' : 'mine')
  const { source, team, query, search, placeholder, searches } = library
  const mine = source === 'mine'
  const q = searches.mine
  const [group, setGroup] = useState<string | null>(null)
  const [view, setView] = useState<LibraryView>('all')
  const scope = view === 'groups' ? 'all' : view
  const { items, reload, next, loading, more } = useLibraryList({ scope, group: group ?? undefined, q, kind })
  const [groups, reloadGroups] = useGroups()
  const [picked, setPicked] = useState<LibraryAsset[]>([])
  const [uploading, setUploading] = useState(0)
  const fileRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (team) return
    setPicked(p => p.some(a => a.source === 'team') ? p.filter(a => a.source !== 'team') : p)
    setPreview(p => p?.source === 'team' ? null : p)
  }, [team])

  const toggle = (a: LibraryAsset) => {
    if (!canPickAsset(a, allowVideo, onlyVideo)) { setPreview(a); return }
    if (max === 1) { onPick?.([a]); return }
    setPicked((p) => {
      if (p.some((x) => x.id === a.id)) return p.filter((x) => x.id !== a.id)
      if (p.length >= max) { toast.message(`最多选择 ${max} 个`); return p }
      return [...p, a]
    })
  }

  const upload = async (files: File[]) => {
    const media = files.filter(acceptsLibraryFile).slice(0, max === 1 ? 1 : undefined)
    if (!media.length) { toast.message('支持图片、视频、音频、PDF、TXT 和 ZIP'); return }
    if (uploading) return
    setUploading((n) => n + media.length)
    const results = await Promise.all(media.map(async (f) => {
      try {
        const a = await uploadToLibrary(f, f.name, group || undefined)
        return { ...a, name: a.name || f.name, group: group || null, favorite: false }
      } catch (err: any) {
        toast.error(`${f.name} 上传失败：${cleanError(err?.message) || ''}`)
      } finally {
        setUploading((n) => n - 1)
      }
    }))
    const added = results.filter((a) => a !== undefined)
    if (added.length) {
      reload()
      const eligible = added.filter(a => canPickAsset(a, allowVideo, onlyVideo))
      reloadGroups()
      if (max === 1) { toggle(added[0]); return }
      if (!eligible.length) setPreview(added[0])
      setPicked(p => [...p, ...eligible].slice(0, max))
    }
  }

  const picker = { picked, allowVideo, onlyVideo, toggle, preview: setPreview }
  const sections = useMemo(() => {
    if (view !== 'groups' || group) return [[null, items] as const]
    const byGroup = new Map<string | null, LibraryAsset[]>()
    for (const asset of items) {
      const name = asset.group || null
      if (!byGroup.has(name)) byGroup.set(name, [])
      byGroup.get(name)!.push(asset)
    }
    return Array.from(byGroup.entries())
  }, [items, group, view])

  return (
    <div className="library-picker flex min-h-0 flex-col"
      onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) e.preventDefault() }}
      onDrop={(e) => {
        if (!e.dataTransfer.files.length) return
        e.preventDefault()
        e.stopPropagation()
        if (mine) void upload(Array.from(e.dataTransfer.files))
      }}>
      <div className="lib-picker-head">
        <div className="lib-top">
          <LibrarySources {...library} />
          <SearchInput key={source} className="library-search h-9"
            value={query} onChange={search} placeholder={placeholder} />
          {mine && <>
            <input ref={fileRef} type="file" hidden multiple={max !== 1} accept={libraryAccept}
              onChange={e => { if (e.target.files) void upload(Array.from(e.target.files)); e.target.value = '' }} />
            <Button type="button" variant="outline" disabled={!!uploading} onClick={() => fileRef.current?.click()}>
              {uploading ? <Loader2 size={16} className="animate-spin" /> : <Upload size={16} />}
              {uploading || '上传素材'}
            </Button>
          </>}
        </div>
        {mine && <>
          <LibraryFilters view={view} change={next => { setGroup(null); setView(next) }} kind={kind} onKind={setKind} />
          {view === 'groups' && <select aria-label="筛选商品分组" className="h-8 w-full rounded-lg border border-line bg-field px-2 text-xs"
            value={group ?? ''} onChange={(e) => setGroup(e.target.value || null)}>
            <option value="">全部分组</option>
            {groups.filter((g) => g.name).map((g) => <option key={g.name} value={g.name}>{g.name}（{g.count}）</option>)}
          </select>}
        </>}
      </div>
      {source === 'team' ? <TeamLibrary key={query} query={query} picker={picker} />
        : source === 'references' ? <ReferenceGallery columns={8} search={query} clearSearch={() => search('')} pickLabel={pickLabel} picked={picked} max={max} onPick={a => {
        reloadGroups()
        reload()
        toggle(a)
      }} /> : <>
      {sections.map(([name, rows]) => <div key={name ?? ''}>
        {view === 'groups' && !group && <h3 className="mb-2 mt-3 truncate text-xs font-semibold">{name || '未分组'}</h3>}
        <div className="lib-grid">
          {rows.map(a => <PickerTile key={a.id} asset={a} picker={picker} />)}
        </div>
      </div>)}
      {!loading && items.length === 0 && (
        <div className="rounded-md border border-dashed border-line px-4 py-10 text-center text-[13px] text-mute">
          <AnimatedEmpty width={114} scene={q ? 'search' : 'folder'} />{q ? '没有匹配的素材' : scope === 'favorites' ? '还没有收藏的作品' : '可拖入图片、视频、音频、PDF、TXT 和 ZIP'}
        </div>
      )}
      {loading && <div className="flex justify-center py-4"><Loader2 className="size-4 animate-spin text-mute" /></div>}
      {!loading && next && <div className="flex justify-center py-2"><Button size="sm" variant="ghost" onClick={() => void more()}>加载更多</Button></div>}
      </>}
      <AssetPreview picker asset={preview} onClose={() => setPreview(null)}
        actions={preview && canPickAsset(preview, allowVideo, onlyVideo) &&
          <Button onClick={() => { setPreview(null); toggle(preview) }}>{picked.some(a => a.id === preview.id) ? '取消选择' : '选用'}</Button>} />
      {max !== 1 && (
        <div className="sticky bottom-0 z-[3] -mx-1 mt-2.5 flex flex-wrap items-center gap-2 border-t border-line bg-sheet px-1 pt-2.5 text-xs text-mute">
          <span>{picked.length ? `已选 ${picked.length} / ${max}` : `最多选择 ${max} 个`}</span>
          <span className="ml-auto flex gap-2">
            {onCancel && <Button variant="outline" onClick={onCancel}>取消</Button>}
            <Button disabled={!picked.length} onClick={() => onPick?.(picked)}>放进{pickLabel ? `「${pickLabel}」` : '表单'}</Button>
          </span>
        </div>
      )}
    </div>
  )
}

/** Compatibility entry point. pick selects assets and manage shows the product group view. */
export function LibraryBrowser({ mode, max = 12, onPick, onCancel, pickLabel }: {
  mode: 'pick' | 'manage'
  max?: number
  onPick?: (assets: LibraryAsset[]) => void
  onCancel?: () => void
  pickLabel?: string
  height?: string
}) {
  const [selecting, setSelecting] = useState(false)
  if (mode === 'pick') return <LibraryPicker max={max} onPick={onPick} onCancel={onCancel} pickLabel={pickLabel} />
  return <LibraryManager view="groups" q="" selecting={selecting} onSelectingChange={setSelecting} />
}
