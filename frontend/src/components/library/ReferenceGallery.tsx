import { useEffect, useMemo, useRef, useState } from 'react'
import { useQueries, useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query'
import { useNavigate } from 'react-router-dom'
import {
  ArrowRight, Check, ChevronDown, ChevronLeft, ChevronRight, Copy, Download, Expand, Loader2,
  ListFilter, Pause, PersonStanding, Play, Plus, Scan, Shapes, Shirt, UserRound, Volume2, X,
} from 'lucide-react'
import { useStudioUi } from '@/stores/studioUi'
import { TrailTabs } from '@/components/market/Trail'
import { AnimatedEmpty } from '@/components/AnimatedEmpty'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { GenerationLoading } from '@/components/ui/GenerationLoading'
import { SearchInput } from '@/components/ui/search-field'
import { toast } from '@/lib/toast'
import { intlLocaleFor } from '@/i18n'
import { currentLocale, useLocale } from '@/stores/locale'
import type { LibraryAsset } from '@/api/library'
import {
  availableCharacterViews, blendReferences, characterViews, collections, filterReferences,
  isAudioCollection, isPersonCollection, isStylingCollection,
  loadReferences, matchesReference, matchingOutfit, poseForm,
  referenceMediaUrl, referenceName, referenceRoot, saveReference,
  toggleLook, tryOnForm, tryOnSelection, referenceFamilies, referenceLabels, referenceFamily, inClothingStyle, streetStyle,
  type CharacterView, type Collection, type LookReference, type Reference,
} from '@/lib/referenceLibrary'
import './referenceGallery.css'

type Props = {
  columns?: number
  search?: string
  clearSearch?: () => void
  pickLabel?: string
  picked?: LibraryAsset[]
  max?: number
  onPick?: (a: LibraryAsset) => void
}

const pageSize = 48
const parts = { face: '面部特写', styling: '整体造型' }
const angles = ['正面', '斜侧', '侧面', '俯视', '仰视']
const characterViewList: CharacterView[] = ['s', 'p', 'r', 'e']

function ReferenceFilter({ label, icon: Icon, options, value, change, disabled }: {
  label: string
  icon: typeof Shapes
  options: { value: string; label: string }[]
  value: string
  change: (value: string) => void
  disabled: boolean
}) {
  const [expanded, setExpanded] = useState(false)
  return <div className="ref-filter" role="group" aria-label={label}>
    <span className="ref-filter-label"><Icon size={14} aria-hidden />{label}</span>
    <div className="ref-options" data-expanded={expanded}>
      {[{ value: '', label: '全部' }, ...options].map(item =>
        <button type="button" key={item.value} aria-pressed={value === item.value}
          disabled={disabled} onClick={() => change(item.value)}>{item.label}</button>)}
      {options.length > 6 && <button type="button" className="ref-more-tags" aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}>{expanded ? '收起' : '更多'}<ChevronDown size={13} /></button>}
    </div>
  </div>
}

function initialGroupFor(pickLabel?: string): Collection {
  const label = pickLabel || ''
  if (/姿势|动作/.test(label)) return 'pose'
  if (/场景|背景/.test(label)) return 'scenes'
  if (/道具|物品/.test(label)) return 'props'
  if (/风格|画风/.test(label)) return 'styles'
  if (/动物|宠物/.test(label)) return 'animals'
  if (/人脸|脸部/.test(label)) return 'faces'
  if (/角色/.test(label)) return 'characters'
  if (/发型/.test(label)) return 'hair'
  if (/模特|人像|人物/.test(label)) return 'portrait'
  return 'real'
}

function ratioFor(group: Collection, charView: CharacterView): 'portrait' | 'landscape' | 'square' {
  if (group === 'scenes') return 'landscape'
  if (group === 'animals' || group === 'props' || group === 'creatures') return 'landscape'
  if (group === 'characters' && charView === 'r') return 'landscape'
  return 'portrait'
}

function formatDuration(seconds?: number): string {
  if (!seconds || !Number.isFinite(seconds)) return ''
  if (seconds < 60) return `${seconds.toFixed(1)}s`
  const m = Math.floor(seconds / 60)
  const s = Math.round(seconds % 60)
  return `${m}:${String(s).padStart(2, '0')}`
}

function PoseSwitch({ depth, disabled, onChange }: { depth: boolean; disabled: boolean; onChange: (depth: boolean) => void }) {
  return <TrailTabs label="姿势图类型" value={depth} disabled={disabled} change={onChange}
    items={[[false, '素体白模'], [true, '深度图 Depth']]} />
}

function CharacterViewSwitch({
  view, available, disabled, onChange,
}: {
  view: CharacterView
  available?: CharacterView[]
  disabled: boolean
  onChange: (view: CharacterView) => void
}) {
  return <TrailTabs<CharacterView> label="角色视图" value={view} change={onChange}
    disabled={v => disabled || (!!available && !available.includes(v))}
    items={characterViewList.map(v => [v, characterViews[v]])} />
}

function ReferencePhoto({ src, alt, large }: { src: string; alt: string; large?: boolean }) {
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading')
  const [attempt, setAttempt] = useState(0)
  return <span className="ref-photo" data-state={state}>
    <img key={attempt} loading={large ? 'eager' : 'lazy'} decoding="async" referrerPolicy="no-referrer"
      src={src} alt={alt} onLoad={() => setState('ready')} onError={() => setState('failed')} />
    {state === 'loading' && !large && <span className="library-shimmer" aria-hidden />}
    {state === 'loading' && large && <GenerationLoading className="generation-overlay" label="正在加载图片" />}
    {state === 'failed' && (large
      ? <button type="button" className="ref-action" onClick={() => {
        setState('loading')
        setAttempt(i => i + 1)
      }}>图片加载失败，点击重试</button>
      : <span>预览失败，点击查看原图</span>)}
  </span>
}

function collectionQuery(group: Collection) {
  return {
    queryKey: ['references', referenceRoot(group), group],
    queryFn: ({ signal }: { signal: AbortSignal }) => loadReferences(group, signal), staleTime: Infinity, retry: 1,
  }
}

function combineCatalogs(results: UseQueryResult<Reference[]>[]) {
  return {
    lists: results.map(result => result.data),
    isPending: results.some(result => result.isPending),
    isError: results.some(result => result.isError),
  }
}

export function ReferenceGallery({ columns = 8, search, clearSearch, pickLabel, picked = [], max = 1, onPick }: Props) {
  const navigate = useNavigate()
  const [group, setGroup] = useState<Collection>(() => initialGroupFor(pickLabel))
  const [combined, setCombined] = useState(() => !pickLabel || initialGroupFor(pickLabel) === 'real')
  const [street, setStreet] = useState(false)
  const family = referenceFamily(group)
  const pose = group === 'pose'
  const isAudio = isAudioCollection(group)
  const canStyle = isStylingCollection(group)
  const [depth, setDepth] = useState(false)
  const [charView, setCharView] = useState<CharacterView>('s')
  const [zoomView, setZoomView] = useState<CharacterView>('s')
  const [adult, setAdult] = useState(false)
  const locale = useLocale()
  const rowTitle = (row: Reference, g: Collection) => {
    const [, , title, words, , , , extra] = row
    if (locale !== 'zh') {
      if (extra) {
        if (locale === 'ja' && extra.ja) return extra.ja
        if (locale === 'ko' && extra.ko) return extra.ko
        if (locale === 'fr' && extra.fr) return extra.fr
        if (extra.en) return extra.en
      }
      if (words) {
        if (g === 'real' || g === 'anime') {
          return words.charAt(0).toUpperCase() + words.slice(1)
        }
        if (g === 'portrait') {
          const idx = words.indexOf(title)
          if (idx >= 0) {
            const tail = words.slice(idx + title.length).trim()
            const split = tail.match(/^([A-Za-z0-9\s(),./'"&-]+?)\s+(?=2way|[^\x00-\x7f])([\s\S]+)$/)
            if (split) return locale === 'ja' ? split[2].trim() : split[1].trim()
          }
        }
      }
    }
    return title
  }
  const [category, setCategory] = useState('')
  const [part, setPart] = useState('')
  const [q, setQ] = useState('')
  const [zoom, setZoom] = useState<Reference>()
  const [alternate, setAlternate] = useState(false)
  const [busy, setBusy] = useState('')
  const [saved, setSaved] = useState<Set<string>>(new Set())
  const [styling, setStyling] = useState(false)
  const [looks, setLooks] = useState<LookReference[]>([])
  const [playingId, setPlayingId] = useState('')
  const [loadingAudioId, setLoadingAudioId] = useState('')
  const audioRef = useRef<HTMLAudioElement | null>(null)
  const portrait = looks.find(item => isPersonCollection(item.group))
  const outfits = looks.filter(item => !isPersonCollection(item.group))
  const query = search ?? q
  const top = useRef<HTMLDivElement>(null)
  const dismissed = useRef(false)

  const stopAudio = () => {
    if (audioRef.current) {
      audioRef.current.pause()
      audioRef.current.src = ''
      audioRef.current = null
    }
    setPlayingId('')
    setLoadingAudioId('')
  }

  useEffect(() => () => { stopAudio() }, [])

  const toggleAudio = (row: Reference, group: Collection) => {
    const id = group + '/' + row[0]
    if (playingId === id || loadingAudioId === id) {
      stopAudio()
      return
    }
    stopAudio()
    const url = referenceMediaUrl(group, row, { large: true })
    if (!url) return toast.error('音频链接不可用')
    const el = new Audio(url)
    audioRef.current = el
    setLoadingAudioId(id)
    el.onplaying = () => {
      if (audioRef.current !== el) return
      setLoadingAudioId('')
      setPlayingId(id)
    }
    el.onended = () => {
      if (audioRef.current !== el) return
      setPlayingId('')
      setLoadingAudioId('')
    }
    el.onerror = () => {
      if (audioRef.current !== el) return
      stopAudio()
      toast.error('音频加载失败，请重试')
    }
    void el.play().catch(() => {
      if (audioRef.current !== el) return
      stopAudio()
      toast.error('音频无法播放，请重试')
    })
  }

  const downloadAudio = async (row: Reference, group: Collection) => {
    const url = referenceMediaUrl(group, row, { large: true })
    if (!url || busy) return
    const key = 'dl:' + row[0]
    setBusy(key)
    try {
      const res = await fetch(url, { referrerPolicy: 'no-referrer' })
      if (!res.ok) throw new Error('download failed')
      const blob = await res.blob()
      const objectUrl = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = objectUrl
      a.download = `${rowTitle(row, group).replace(/[\\/:*?"<>|]+/g, '_')}.mp3`
      document.body.appendChild(a)
      a.click()
      a.remove()
      setTimeout(() => URL.revokeObjectURL(objectUrl), 1500)
    } catch {
      toast.error('音频下载失败，请重试')
    } finally { setBusy('') }
  }

  const copyText = async (text: string, message: string) => {
    try {
      await navigator.clipboard.writeText(text)
      toast.success(message)
    } catch {
      toast.error('复制失败，请手动复制')
    }
  }

  const mixed = combined && family.groups.length > 1
  const sources = useMemo(() => mixed ? family.groups : [group], [mixed, family, group])
  const { lists, isPending, isError } = useQueries({ queries: sources.map(collectionQuery), combine: combineCatalogs })
  const { rows: data, source } = useMemo(() => blendReferences(sources, lists), [sources, lists])
  const origin = zoom ? source.get(zoom) ?? group : group
  const canPairOutfit = origin === 'real' || origin === 'anime'
  const other: Collection = origin === 'real' ? 'anime' : 'real'
  const pairs = useQuery({ ...collectionQuery(other), enabled: !!zoom && canPairOutfit })
  const match = zoom && canPairOutfit && pairs.data ? matchingOutfit(zoom, pairs.data) : undefined
  const shown = alternate && match ? match : zoom
  const shownGroup = alternate && match ? other : origin
  const visible = useMemo(() => {
    if (mixed) return data
    if (group === 'clothing') return data.filter(row => inClothingStyle(row, street))
    if (pose && !adult) return data.filter(row => !row[1].includes('18+'))
    if (group === 'characters' && charView !== 's') return data.filter(row => !!row[7]?.v?.[charView])
    return data
  }, [data, pose, adult, group, charView, street, mixed])
  const categories = useMemo(() => {
    // Keep seasons in catalogue order even when the cards are interleaved.
    const rows = mixed ? lists.flatMap(list => list || []) : visible
    return [...new Set(rows.map(row => row[1]).filter(label => label && label !== streetStyle && label !== '全部'))]
  }, [mixed, lists, visible])
  const sections = useMemo(() => {
    if (pose) return angles
    const scope = category ? visible.filter(row => row[1] === category) : visible
    return [...new Set(scope.map(row => row[4]).filter(Boolean))]
  }, [visible, category, pose])
  const filtered = useMemo(() => {
    if (!mixed || !query.trim()) return filterReferences(visible, query, category, part, group)
    const matches = sources.map((key, i) => filterReferences(lists[i] || [], query, category, part, key))
    return blendReferences(sources, matches).rows
  }, [visible, query, category, part, group, mixed, sources, lists])
  const portraitFilters = !mixed && group === 'portrait'
  const detailLabel = mixed ? '细分' : pose ? '拍摄角度' : group === 'characters' ? '性别'
    : group === 'voices' ? '年龄段' : group === 'hair' ? '发色' : portraitFilters ? '构图' : '细分'
  const filterKey = JSON.stringify([group, mixed, street, category, part, query, adult, charView])
  const [cursor, setCursor] = useState({ key: '', page: 0 })
  const pages = Math.max(1, Math.ceil(filtered.length / pageSize))
  const page = cursor.key === filterKey ? Math.min(cursor.page, pages - 1) : 0
  const jump = (offset: number) => {
    setCursor({ key: filterKey, page: page + offset })
    top.current?.scrollIntoView({ block: 'nearest' })
  }
  const position = zoom ? filtered.indexOf(zoom) : -1
  const shownViews = shown && shownGroup === 'characters' ? availableCharacterViews(shown) : undefined
  const activeZoomView: CharacterView = shownViews && !shownViews.includes(zoomView) ? (shownViews[0] || 's') : zoomView

  const switchGroup = (key: Collection, nextStreet = false, all = false) => {
    setCombined(all)
    setStreet(nextStreet)
    stopAudio()
    setGroup(key)
    if (!isStylingCollection(key)) setStyling(false)
    setCategory('')
    setPart('')
    setCharView('s')
    if (styling) clearSearch?.()
  }

  const openZoom = (row: Reference) => {
    setZoom(row)
    setAlternate(false)
    if (source.get(row) === 'characters') {
      const views = availableCharacterViews(row)
      setZoomView(views.includes(charView) ? charView : (views[0] || 's'))
    }
  }

  const launch = async () => {
    if (busy || !looks.length) return
    setBusy('looks')
    try {
      const assets: LibraryAsset[] = []
      for (let i = 0; i < looks.length; i += 2) {
        assets.push(...await Promise.all(looks.slice(i, i + 2).map(item => saveReference(item.group, item.row, false, item.view))))
        if (!top.current) return
      }
      // toggleLook keeps the optional person first, independent of pick order.
      useStudioUi.getState().setPendingForm(tryOnSelection(portrait ? assets.shift() : undefined, assets))
      navigate(assets.length > 1 ? '/apps/edit/outfit-compare' : '/apps/edit/outfit')
    } catch {
      toast.error('部分参考图未能导入，已保留选择，请重试')
    } finally { setBusy('') }
  }

  const move = (step: number) => {
    const index = position + step
    if (busy || !filtered[index]) return
    const next = filtered[index]
    setZoom(next)
    setAlternate(false)
    if (source.get(next) === 'characters') {
      const views = availableCharacterViews(next)
      setZoomView(views.includes(zoomView) ? zoomView : (views[0] || 's'))
    }
    setCursor({ key: filterKey, page: Math.floor(index / pageSize) })
  }

  const select = async (row: Reference, collection: Collection, openEditor = false, view?: CharacterView) => {
    if (busy) return
    const v = collection === 'characters' ? (view ?? charView) : undefined
    const name = referenceName(collection, row, depth, v)
    const selected = picked.find(a => matchesReference(a, name))
    if (!selected && onPick && picked.length >= max) return toast.message('最多选择 ' + max + ' 张图片')
    dismissed.current = false
    setBusy(name)
    try {
      const asset = selected || await saveReference(collection, row, depth, v)
      if (top.current && !dismissed.current) {
        setZoom(undefined)
        if (openEditor) {
          useStudioUi.getState().setPendingForm(pose ? poseForm(asset) : tryOnForm(collection, asset))
          navigate(pose ? '/apps/edit/pose' : '/apps/edit/outfit')
        } else if (onPick) onPick(asset)
        else {
          setSaved(prev => new Set([...prev, name]))
          toast.success('已保存到素材库')
        }
      }
    } catch {
      toast.error('没能导入参考图，请重试')
    } finally { setBusy('') }
  }

  const action = (row: Reference, collection = group, view?: CharacterView) => {
    const v = collection === 'characters' ? (view ?? charView) : undefined
    const name = referenceName(collection, row, depth, v)
    if (styling && isStylingCollection(collection)) {
      const isPerson = isPersonCollection(collection)
      const index = (isPerson ? looks : outfits).findIndex(item => item.group === collection && item.row[0] === row[0])
      return <button type="button" className="ref-action" aria-pressed={index >= 0} disabled={!!busy} onClick={() => {
        const next = toggleLook(looks, collection, row, v)
        if (next === looks) return toast.message('一次最多试穿 5 套，请先移除一套')
        setLooks(next)
        setZoom(undefined)
      }}>
        {index >= 0 ? <Check size={14} /> : <Plus size={14} />}
        {isPerson ? index >= 0 ? '已选人物' : portrait ? '替换人物' : '选人物' : index >= 0 ? '第 ' + (index + 1) + ' 套' : '选这套'}
      </button>
    }
    const i = picked.findIndex(a => matchesReference(a, name))
    const done = onPick ? i >= 0 : saved.has(name)
    const label = onPick ? done ? '已选 ' + (i + 1) : '选用' : done ? '已加入' : '加入素材库'
    return <button type="button" className="ref-action" disabled={!!busy || (!onPick && done)} title={label} aria-label={label}
      aria-pressed={done} onClick={() => void select(row, collection, false, v)}>
      {busy === name ? <Loader2 size={14} className="animate-spin" /> : done ? <Check size={14} /> : <Plus size={14} />}
      {!isAudioCollection(collection) && <span>{label}</span>}
    </button>
  }

  const queryClient = useQueryClient()
  const countLocale = intlLocaleFor(currentLocale())
  const metaSummary = pose
    ? data && `共 ${data.length.toLocaleString(countLocale)} 组 · 当前 ${filtered.length.toLocaleString(countLocale)} 组`
    : isAudio
      ? `${filtered.length.toLocaleString(countLocale)} 条音频`
      : group === 'characters'
        ? `${filtered.length.toLocaleString(countLocale)} 位角色`
        : `${filtered.length.toLocaleString(countLocale)} 张`

  return <section className="ref-gallery" data-density={columns} data-ratio={ratioFor(group, charView)} aria-label="灵感图库">
    <div ref={top} className="ref-toolbar">
      {search === undefined && <SearchInput value={q} onChange={setQ} placeholder="搜索角色、服装、场景、道具、音效或编号" />}
      <TrailTabs<Collection> className="ref-families" label="图库分类" value={family.groups[0]} disabled={!!busy}
        items={referenceFamilies.map(({ title, groups: [key] }) =>
          [key, isAudioCollection(key) ? <><Volume2 size={13} />{title}</> : title])}
        change={key => { if (key !== family.groups[0]) switchGroup(key, false, true) }}
      />
      {pose && <PoseSwitch depth={depth} disabled={!!busy} onChange={setDepth} />}
      {group === 'characters' && <CharacterViewSwitch view={charView} disabled={!!busy} onChange={setCharView} />}
      {canStyle && !onPick && <button className="ref-action ref-mode" type="button" aria-pressed={styling} disabled={!!busy}
        onClick={() => setStyling(!styling)}><Shirt size={16} />{styling ? '收起搭配台' : '搭配试穿'}{!styling && looks.length > 0 && ' · ' + looks.length}</button>}
    </div>
    {styling && <section className="ref-looks" aria-label="搭配台">
      <div className="ref-looks-line">
        <div className="ref-looks-slots">
          {[portrait, ...outfits, ...(outfits.length < 5 ? [undefined] : [])].map((item, i) => item ?
            <button type="button" key={item.group + item.row[0]} disabled={!!busy}
              aria-label={i ? '移除第 ' + i + ' 套' : '移除人物'} title={item.row[2]}
              onClick={() => setLooks(toggleLook(looks, item.group, item.row, item.view))}>
              <img src={referenceMediaUrl(item.group, item.row, { view: item.view })} alt={item.row[2]} />
              <span>{i || '人物'}</span><X size={14} />
            </button>
            : <button type="button" key={'slot-' + i} className="ref-looks-empty" disabled={!!busy}
              onClick={() => switchGroup(i ? 'real' : 'portrait')}>
              {i ? <Shirt size={17} /> : <UserRound size={17} />}{i ? '选服装' : '选人物'}
            </button>)}
        </div>
        <button type="button" className="ref-action ref-proceed" disabled={!!busy || !looks.length} onClick={() => void launch()}>
          {busy === 'looks' ? <><Loader2 size={14} className="animate-spin" />导入中</> : <>去试穿{outfits.length > 0 && ' ' + outfits.length + ' 套'}<ArrowRight size={15} /></>}
        </button>
      </div>
      <p>可跨图库选 1 位人物和最多 5 套服装。进入表单时保存素材，提交后才扣积分。</p>
    </section>}
    <div className="ref-filters">
      {family.groups.length > 1 && <ReferenceFilter label="类型" icon={Shapes} disabled={!!busy}
        options={[
          ...family.groups.map(key => ({ value: key, label: referenceLabels[key] })),
          ...(family.groups.includes('clothing') ? [{ value: 'street', label: streetStyle }] : []),
        ]}
        value={mixed ? '' : street ? 'street' : group}
        change={key => {
          const target = key === 'street' ? 'clothing' : family.groups.find(g => g === key)
          switchGroup(target ?? family.groups[0], key === 'street', !key)
        }} />}
      {!street && categories.length > 0 && <ReferenceFilter label={portraitFilters ? '发长' : '分类'} icon={ListFilter}
        key={group + String(mixed)} disabled={!!busy} options={categories.map(value => ({ value, label: value }))}
        value={category} change={next => { setCategory(next); setPart(''); stopAudio() }} />}
      {sections.length > 0 && <ReferenceFilter label={detailLabel} icon={Scan} disabled={!!busy}
        key={group + String(mixed) + ':' + category} value={part} change={next => { setPart(next); stopAudio() }}
        options={sections.map(value => ({ value, label: parts[value as keyof typeof parts] || value }))} />}
      {pose && <label className="ref-mature">
        <input type="checkbox" checked={adult} onChange={e => {
          setAdult(e.target.checked)
          setCategory('')
          setPart('')
        }} />我已满 18 岁，显示成人分类
      </label>}
    </div>
    <div className="ref-meta">
      <span>{metaSummary}{group === 'portrait' && ' · 400 px 宽预览图'}{onPick && ' · 选用后保存到素材库'}</span>
      {pose && <span className="ref-license">仅供学习与动作参考，不得商用</span>}
      <a target="_blank" rel="noreferrer" href={referenceRoot(group) + 'NOTICE.txt'}>来源与授权 ↗</a>
    </div>
    {isError && <button className="ref-action" type="button"
      onClick={() => sources.forEach(key => void queryClient.refetchQueries({ queryKey: collectionQuery(key).queryKey, stale: true }))}>图库加载失败，点击重试</button>}
    {isPending ? <Loader2 className="mx-auto my-6 animate-spin" /> : isError && !data.length ? null : !filtered.length ?
      <div className="py-8 text-center text-sm"><AnimatedEmpty width={112} scene="search" />试试其他关键词或分类</div> :
      isAudio ? <div className="ref-audio-grid">
        {filtered.slice(page * pageSize, (page + 1) * pageSize).map(row => {
          const group = source.get(row)!
          const [id, type, , , sec, , , extra] = row
          const title = rowTitle(row, group)
          const playing = playingId === group + '/' + id
          const loading = loadingAudioId === group + '/' + id
          const dur = formatDuration(extra?.d)
          const url = referenceMediaUrl(group, row, { large: true })
          return <article className="ref-audio-card" key={group + "/" + id} data-playing={playing || undefined}>
            <button type="button" className="ref-audio-play" aria-label={playing ? '暂停试听' : '试听音频'}
              onClick={() => toggleAudio(row, group)}>
              {loading ? <Loader2 size={16} className="animate-spin" /> : playing ? <Pause size={16} /> : <Play size={16} />}
            </button>
            <div className="ref-audio-info">
              <p title={title}>{title}</p>
              <div className="ref-audio-tags">
                <span>{type}</span>
                {sec && <span>{sec}</span>}
                {extra?.desc && <span>{extra.desc}</span>}
                {dur && <span>{dur}</span>}
              </div>
            </div>
            <div className="ref-audio-ops">
              {!onPick && action(row, group)}
              <button type="button" className="ref-action" title="下载 MP3" aria-label="下载 MP3" disabled={busy === 'dl:' + id}
                onClick={() => void downloadAudio(row, group)}>
                {busy === 'dl:' + id ? <Loader2 size={13} className="animate-spin" /> : <Download size={15} />}
              </button>
              <button type="button" className="ref-action" title="复制音频链接" aria-label="复制音频链接"
                onClick={() => void copyText(url, '已复制音频链接')}>
                <Copy size={13} />
              </button>
            </div>
          </article>
        })}
      </div> : <div className="ref-grid">
        {filtered.slice(page * pageSize, (page + 1) * pageSize).map(row => {
          const group = source.get(row)!
          const [id, type] = row
          const title = rowTitle(row, group)
          const photoKey = pose ? String(depth) : group === 'characters' ? charView : ''
          return <article className="ref-card" key={group + "/" + id}>
            <button type="button" className="ref-art" onClick={() => openZoom(row)} aria-label={'查看 ' + id}>
              <ReferencePhoto key={photoKey} src={referenceMediaUrl(group, row, { large: false, depth, view: charView })} alt={title} />
              <Expand size={25} />
            </button>
            <p title={title}>{title}</p>
            <div><span>{type}</span>{action(row, group)}</div>
          </article>
        })}
      </div>}
    {pages > 1 && <nav aria-label="图库分页" className="ref-pages">
      <button type="button" disabled={!page} onClick={() => jump(-1)} aria-label="上一页"><ChevronLeft size={16} /></button>
      <span>{page + 1} / {pages}</span>
      <button type="button" disabled={page >= pages - 1} onClick={() => jump(1)} aria-label="下一页"><ChevronRight size={16} /></button>
    </nav>}
    <Dialog open={!!zoom} onOpenChange={open => { if (!open) { dismissed.current = true; setZoom(undefined) } }}>
      {shown && <DialogContent className="ref-dialog max-w-[min(92vw,660px)]" onKeyDown={e => {
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
        e.preventDefault()
        e.stopPropagation()
        move(e.key === 'ArrowLeft' ? -1 : 1)
      }}>
        <DialogTitle>
          {pose ? depth ? '深度图' : '素体白模' : shownGroup === 'characters' ? `${collections[shownGroup]} · ${characterViews[activeZoomView]}` : collections[shownGroup]} · {shown[0]}
        </DialogTitle>
        <DialogDescription>
          {rowTitle(shown, shownGroup)}{!pose && shown[5] > 0 && shown[6] > 0 && ` · ${shown[5]} × ${shown[6]} px`}
        </DialogDescription>
        <div className="ref-view">
          <button type="button" aria-label="上一张参考图" disabled={!!busy || position <= 0} onClick={() => move(-1)}><ChevronLeft size={18} /></button>
          <ReferencePhoto
            key={shownGroup + shown[0] + String(depth) + activeZoomView}
            large
            src={referenceMediaUrl(shownGroup, shown, { large: true, depth, view: activeZoomView })}
            alt={rowTitle(shown, shownGroup)}
          />
          <button type="button" aria-label="下一张参考图" disabled={!!busy || position >= filtered.length - 1} onClick={() => move(1)}><ChevronRight size={18} /></button>
        </div>
        <div className="ref-dialog-row">
          <span>{position + 1} / {filtered.length}</span>
          {pose && <PoseSwitch depth={depth} disabled={!!busy} onChange={setDepth} />}
          {shownGroup === 'characters' && <CharacterViewSwitch view={activeZoomView} available={shownViews} disabled={!!busy} onChange={setZoomView} />}
          {match && <button className="ref-action" type="button" disabled={!!busy} onClick={() => setAlternate(!alternate)}>
            查看同款 · {collections[alternate ? origin : other]}
          </button>}
        </div>
        {shown[7]?.desc && <p className="ref-dialog-desc">{shown[7].desc}</p>}
        {shown[7]?.prompt && <div className="ref-dialog-prompt">
          <code>{shown[7].prompt}</code>
          <button type="button" className="ref-action" onClick={() => void copyText(shown[7]!.prompt!, '已复制提示词')}>
            <Copy size={13} />复制提示词
          </button>
        </div>}
        <div className="ref-dialog-row">
          {action(shown, shownGroup, activeZoomView)}
          {!onPick && !styling && (pose || isStylingCollection(shownGroup)) && <button type="button" className="ref-action ref-try" disabled={!!busy} onClick={() => void select(shown, shownGroup, true, activeZoomView)}>
            {pose ? <PersonStanding size={16} /> : <Shirt size={16} />}
            {pose ? '用此姿势' : isPersonCollection(shownGroup) ? '用此人物试穿' : '试穿这套搭配'}
          </button>}
        </div>
        {!onPick && !styling && (pose || isStylingCollection(shownGroup)) && <p className="text-xs text-mute">{pose ? '选用后会将姿势图保存为辅助参考，请在图片编辑中添加原图。' : <>试穿会将参考图保存到素材库，进入图片编辑后可补充{isPersonCollection(shownGroup) ? '服装' : '人物'}照片。</>}</p>}
      </DialogContent>}
    </Dialog>
  </section>
}
