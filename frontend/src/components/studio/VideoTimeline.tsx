import { publicStatusText } from '@/lib/brand'
import { cutClock, useCutTransport } from './useCutTransport'
import { ScrubField } from '@/components/ui/ScrubField'
import { FilmLayerEditor } from './FilmLayerEditor'
import { FilmTransitionEditor } from './TransitionPanel'
import { FilmSelect } from './FilmSelect'
import { ClipInspector, SourcePanel, SwitchButton, type InspectorTab, type SourceMode } from './VideoInspector'
import { VideoRehearsal } from './VideoRehearsal'
import { FramingGuide } from './UgcStudio'
import { DraftInput } from './DraftField'
import { BrandMark } from '@/components/brand/Brand'
import { DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import {
  ArrowLeft, Bookmark, Check, ChevronLeft, ChevronRight, Clapperboard, Copy, Download, Film, FoldHorizontal, ImagePlus, Layers, LoaderCircle,
  Maximize, Minus, Music2, Pause, Play, Plus, Redo2, RefreshCw, Replace, Scissors, Search, Shuffle, Smile, Sparkles, Trash2, Type,
  StepBack, StepForward, Undo2, UnfoldHorizontal, Upload, Volume2, VolumeX, Workflow, X,
} from 'lucide-react'
import { useBoardStore } from '@/stores/board'
import { useStudioStore } from '@/stores/studio'
import { useT } from '@/stores/locale'
import { useEngineStore } from '@/stores/engine'
import { effectiveLocked, frameOwnerMap } from '@/lib/layers'
import { imageSrc } from '@/lib/imageUrl'
import { costLabel, estimateOp } from '@/lib/cost'
import { billableUsd } from '@/lib/models'
import { opSignature, opTitle, pickedOutput } from '@/lib/opNodes'
import {
  canApprove, duplicateTimelineInput, expandTimelineBatch, expandTimelinePreview, patchEdit, readTimeline,
  replaceTimelineSource, splitInput, updateTrack,
} from '@/lib/videoGraph'
import { studioActions } from '@/lib/studioActions'
import { toast } from '@/lib/toast'
import { filmSrt } from '@/lib/film/layers'
import { localVideoFormat } from '@/lib/videoConcat'
import { APP_NAME } from '@/lib/brand'
import type { OpElement, OpInput } from '@/types/board'
import '@/styles/videoEditor.css'

const board = useBoardStore.getState
const sec = (n: number) => +n.toFixed(2) + 's'
type Timeline = ReturnType<typeof readTimeline>
type Row = Timeline['rows'][number]
type Props = { id: string; back: () => void; close: () => void; open: (id: string) => void }
type Shelf = 'media' | 'audio' | 'text' | 'sticker' | 'transition'

const SHOT_DRAG = 'application/x-artoday-shot'
const RAILS: Array<{ id: Shelf; label: string; Icon: typeof Film }> = [
  { id: 'media', label: '素材', Icon: Film },
  { id: 'audio', label: '音频', Icon: Music2 },
  { id: 'text', label: '文字', Icon: Type },
  { id: 'sticker', label: '贴纸', Icon: Smile },
  { id: 'transition', label: '转场', Icon: Shuffle },
]
const INSP_TABS: Array<[InspectorTab, string]> = [['video', '画面'], ['audio', '音频'], ['subtitle', '字幕'], ['layers', '图层']]
const TRANSITION_LABELS: Record<string, string> = {
  fade: '淡入淡出', flash: '闪白', dissolve: '叠化', wipe: '擦除', slide: '滑动',
  zoom: '推拉缩放', spin: '旋转', blur: '模糊', glitch: '故障', shake: '震动', whip: '甩镜',
}

function pad(n: number) { return String(Math.max(0, Math.floor(n))).padStart(2, '0') }
function clock(value: number) {
  const s = Math.max(0, Number.isFinite(value) ? value : 0)
  return pad(s / 60) + ':' + pad(s % 60) + '.' + Math.floor((s % 1) * 10)
}
function rulerClock(value: number, tenths: boolean) {
  return tenths ? clock(value) : pad(value / 60) + ':' + pad(value % 60)
}
function parseAspect(value: unknown): number | undefined {
  const m = String(value ?? '').trim().match(/^(\d+(?:\.\d+)?)\s*[:x×]\s*(\d+(?:\.\d+)?)$/i)
  if (!m) return undefined
  const w = Number(m[1]), h = Number(m[2])
  return w > 0 && h > 0 ? w / h : undefined
}
function gcd(a: number, b: number): number { return b ? gcd(b, a % b) : a }
function ratioText(w: number, h: number) {
  for (const [a, b] of [[9, 16], [16, 9], [4, 3], [3, 4], [1, 1]]) {
    if (Math.abs(w - h * a / b) < 1) return a + ':' + b
  }
  const g = gcd(Math.round(w), Math.round(h)) || 1
  return Math.round(w / g) + ':' + Math.round(h / g)
}
function timelineStep(total: number) {
  const steps = [0.5, 1, 2, 4, 5, 10, 15, 30, 60, 120, 300]
  return steps.find(s => s >= total / 11) ?? 600
}
// Replace the image element when changing shots so the old first frame cannot remain visible while the new one loads.
function StageImage({ src, alt, onSize }: { src?: string; alt: string; onSize?: (w: number, h: number) => void }) {
  const t = useT()
  const [loaded, setLoaded] = useState(false)
  const [failed, setFailed] = useState(false)
  const [retry, setRetry] = useState(0)
  return <>
    {!loaded && <div aria-hidden className="cut-shimmer" />}
    {failed && <div className="cut-screen-empty cut-load-error" role="alert">{alt}
      <button type="button" className="cut-btn outline sm" onClick={() => { setFailed(false); setLoaded(false); setRetry(n => n + 1) }}>{t('重试')}</button>
    </div>}
    <img key={retry} src={src} alt={alt} onLoad={e => {
      setLoaded(true)
      const { naturalWidth, naturalHeight } = e.currentTarget
      if (naturalWidth > 0 && naturalHeight > 0) onSize?.(naturalWidth, naturalHeight)
    }} onError={() => { setFailed(true); setLoaded(true) }}
      hidden={failed} className={'cut-img-fill transition-opacity ' + (loaded ? 'opacity-100' : 'opacity-0')} />
  </>
}

// The shared slider has its own render boundary. Dragging seeks to a frame,
// playback only updates this control and the imperative timecode.
function MonitorSeek({ transport, total, fps }: { transport: ReturnType<typeof useCutTransport>; total: number; fps: number }) {
  const t = useT()
  const [value, setValue] = useState(transport.time.current)
  const { updateSeek } = transport
  useLayoutEffect(() => {
    updateSeek.current = setValue
    return () => { updateSeek.current = undefined }
  }, [updateSeek])
  return <ScrubField className="cut-monitor-seek" label={t('播放进度')} min={0} max={total} seek
    value={Math.min(value, total)} step={1 / fps} onChange={transport.seek} />
}

export function VideoTimeline(props: Props) {
  const t = useT()
  const final = useBoardStore(s => s.get(props.id))
  if (final?.kind !== 'op' || final.tool !== 'concat_video') return <DialogContent>
    <DialogTitle><button type="button" className="cut-btn ghost sm" onClick={props.back}><ArrowLeft size={14} />{t('返回')}</button></DialogTitle>
    <DialogDescription>{t('视频素材已失效，请重新连接')}</DialogDescription>
  </DialogContent>
  return <Editor {...props} final={final} />
}

function Editor({ final, back, close, open }: Props & { final: OpElement }) {
  const t = useT()
  const [index, select] = useState(0)
  const [source, setSourceMode] = useState<SourceMode>()
  const [panel, setPanel] = useState<'media' | 'inspector'>()
  const [layerIndex, setLayerIndex] = useState(0)
  const transitionPanel = useRef<HTMLDivElement>(null)
  function setSource(mode?: SourceMode) {
    setSourceMode(mode)
    if (mode) {
      transport.pause()
      setPanel('inspector')
    }
  }
  const [film, setFilm] = useState(false)
  const [raw, setRaw] = useState(false)
  const [silent, setSilent] = useState(false)
  const [running, setRunning] = useState(false)
  const [saving, setSaving] = useState(false)
  const [downloading, setDownloading] = useState(false)
  const [inspTab, setInspTab] = useState<InspectorTab>('video')
  const [shelf, setShelf] = useState<Shelf>('media')
  const [query, setQuery] = useState('')
  const [libFilter, setLibFilter] = useState<'all' | 'main' | 'overlay'>('all')
  const [zoomValue, setZoom] = useState(1)
  const [mediaDims, setMediaDims] = useState<{ w: number; h: number }>()
  const [exportOpen, setExportOpen] = useState(false)
  const [exportSrt, setExportSrt] = useState(false)
  const saveLabel = useBoardStore(s => s.saveFailed ? '保存失败' : s.saving ? '保存中…' : s.dirty ? '未保存' : '已保存')
  const stageWrapRef = useRef<HTMLDivElement>(null)

  function showFilm(on: boolean) {
    setRaw(false)
    setFilm(on)
  }

  const elements = useBoardStore(s => s.elements)
  const session = useBoardStore(s => s.session)
  const canUndo = useBoardStore(s => s.past.length > 0)
  const canRedo = useBoardStore(s => s.future.length > 0)
  const priced = useEngineStore(s => s.loaded && !s.loading && !!s.models.length)
  useEngineStore(s => s.models)
  const lookup = useMemo(() => {
    const map = new Map(elements.map(e => [e.id, e]))
    return (id: string) => map.get(id)
  }, [elements])
  const graph = useMemo(() => readTimeline(final, lookup), [final, lookup])
  const { rows, main, inserts, sound, jobs, ops, dirty, plan, error, nested } = graph
  const row = rows[Math.min(index, Math.max(0, rows.length - 1))]
  const at = row?.index ?? 0
  const positions = useMemo(() => {
    const positions = new Map<Row, number>()
    for (const track of [main, inserts]) track.forEach((r, i) => positions.set(r, i))
    return positions
  }, [main, inserts])
  const place = row?.link.port === 'clips' ? positions.get(row) ?? -1 : -1
  const total = plan?.duration ?? 0
  const range = rangeFor(row)
  const owners = useMemo(() => frameOwnerMap(elements), [elements])
  const locked = ops.some(o => effectiveLocked(o, owners))
  const busy = running || graph.busy || locked || saving
  const finished = !dirty.size && !error
  const result = lookup(pickedOutput(final, lookup) ?? '')
  const playing = film && finished && result?.kind === 'video'
  const composition = useMemo(() => expandTimelinePreview(graph, lookup), [graph, lookup])
  const rehearse = !!composition.plan && !playing && !raw
  const hasVideo = row?.video && row.done && !dirty.has(row.clip?.id || '')
  const fallback = !row?.image && !final.ugc ? row?.reference : undefined
  const current = ops.find(o => o.status === 'running')
  const failure = ops.find(o => o.status === 'error')
  const title = final.name || t('视频剪辑')
  const fps = Math.max(1, Number(final.args.fps) || 30)
  const frameRates = [...new Set([24, 25, 30, fps])].sort((a, b) => a - b)
  const hideCaptions = !!final.args.hide_captions
  const captionStyle = String(final.args.caption_style || 'clean')
  const mainMuted = !!(final.args.mute_audio ?? final.ugc?.audio === false)
  const ready = (o: OpElement) => !o.inputs.some(l => l.fromOp && dirty.has(l.fromOp))
  const local = (nodes: OpElement[]) => nodes.every(o => o.tool === 'concat_video')
  const quote = (nodes: OpElement[]) => {
    if (local(nodes)) return t('免费')
    if (!priced) return t('待估价')
    return costLabel(nodes.reduce((sum, o) => {
      const c = estimateOp(o, lookup)
      return { usd: sum.usd + billableUsd(c.usd), calls: sum.calls + c.calls }
    }, { usd: 0, calls: 0 }))
  }

  function rangeFor(r: Row | undefined) {
    if (!r || !plan) return undefined
    const i = positions.get(r)
    if (i === undefined) return r === sound ? plan.sound : undefined
    return r.link.port === 'clips' ? plan.main[i] : plan.inserts[i]
  }
  function rowName(r: Row | undefined, fallbackIndex = 1) {
    if (!r) return ''
    const raw = r.clip?.name?.replace(/^\d+\s*·\s*/, '').trim() || r.video?.name?.trim() || r.video?.label?.trim() || r.link.subtitle?.trim()
    if (raw) return raw
    if (r.link.port === 'cutaway') return t('画面覆盖')
    if (r.link.port === 'soundtrack') return t('提取原声')
    return t('镜头') + ' ' + fallbackIndex
  }
  function rowThumb(r: Row) {
    const image = r.image ?? r.reference
    if (image) return imageSrc(image.url, 256, image.remoteUrl)
    if (r.video?.posterUrl) return imageSrc(r.video.posterUrl, 256)
    return undefined
  }
  function mediaLabel(r: Row) {
    return rowName(r, (positions.get(r) ?? 0) + 1)
  }
  const settings = useMemo(() => composition.plan && ({
    graph: composition, plan: composition.plan, fps, captions: !hideCaptions,
    captionStyle: captionStyle as import('@/lib/film/layers').CaptionStyle, mainMuted,
  }), [composition, fps, hideCaptions, captionStyle, mainMuted])
  const preview = playing && result?.kind === 'video' ? result : hasVideo ? row?.video : undefined
  const transport = useCutTransport({
    graph, at, range, film: playing, rehearsal: rehearse, url: preview?.url, fps,
    activate(i) {
      select(Math.max(0, i))
      setFilm(false)
      if (i !== at) setLayerIndex(0)
      setSource(undefined)
    },
  })
  const { running: stagePlaying, toggle: togglePlay } = transport
  function choose(index: number, seconds?: number) {
    setPanel(undefined)
    transport.select(index, seconds)
  }
  function inspectTransition() {
    setInspTab('video')
    setSource(undefined)
    setPanel('inspector')
    requestAnimationFrame(() => transitionPanel.current?.scrollIntoView({ block: 'nearest' }))
  }
  function previewTransition() {
    if (!range) return
    showFilm(false)
    const seconds = Math.max(.75, (row?.edit?.transitionIn?.frames ?? 0) / fps + .2)
    requestAnimationFrame(() => transport.previewCut(range.at, seconds))
  }
  // Coalesce a scrub into a single undo step. Typed and keyboard edits stay independent.
  const scrub = useRef<'first' | 'moving' | undefined>(undefined)
  function patch(values: Partial<OpElement>) {
    const st = board()
    if (busy || session !== st.session || st.teamRole === 'viewer' || st.get(final.id) !== final) return
    st.updateElement(final.id, values, { history: scrub.current !== 'moving' })
    if (scrub.current) scrub.current = 'moving'
    showFilm(false)
  }
  function patchArgs(values: Record<string, unknown>) {
    patch({ args: { ...final.args, ...values } as OpElement['args'] })
  }
  function update(op: OpElement, args: OpElement['args']) {
    const st = board()
    if (busy || session !== st.session || st.teamRole === 'viewer' || st.get(op.id) !== op) return
    st.updateElement(op.id, { args: { ...op.args, ...args } }, { history: true })
    showFilm(false)
  }
  function change(next: OpInput[]) {
    const track = updateTrack(final, next, graph)
    if (plan && next.some(i => i.port === 'clips') && next.some(i => i.port !== 'clips')) {
      const candidate = readTimeline({ ...final, ...track }, board().get)
      if (!candidate.plan) {
        toast.error(t(candidate.error))
        return false
      }
    }
    patch(track)
    return true
  }
  function replace(input: OpInput) {
    change(final.inputs.map((l, i) => i === at ? input : l))
  }
  function move(target: number, from = place) {
    if (busy || from === target || !main[from] || from < 0 || target < 0 || target >= main.length) return
    const slots = main.map(r => r.link)
    slots.splice(target, 0, ...slots.splice(from, 1))
    let cursor = 0
    if (!change(final.inputs.map(l => l.port === 'clips' ? slots[cursor++] : l))) return
    choose(main[target].index)
  }
  function add(input?: OpInput) {
    const live = board().get(final.id)
    if (live?.kind !== 'op') return
    if (!input) { choose(live.inputs.length - 1); return }
    if (source === 'replace' && row) {
      const link = replaceTimelineSource(row, input, board().get)
      if (!change(final.inputs.map((l, i) => i === at ? link : l))) return
      choose(at)
    } else {
      if (!change([...final.inputs, input])) return
      choose(final.inputs.length)
    }
  }
  function deleteSelected() {
    if (busy || !row) return
    if (!change(final.inputs.filter((_, i) => i !== at))) return
    choose(Math.max(0, at - 1))
  }
  function duplicateSelected() {
    if (busy || !row || row.link.port === 'soundtrack') return
    const copy = duplicateTimelineInput(graph, row)
    if (!copy) return toast.error(t('没有足够的空闲时段'))
    const nextInputs = [...final.inputs]
    nextInputs.splice(at + 1, 0, copy)
    if (!change(nextInputs)) return
    choose(at + 1, copy.edit?.at ?? (range ? range.at + range.length : 0))
  }
  const canSplit = !busy && !playing && place >= 0 && range && !row.batch && range.length >= 0.1
  function splitSelected(mode: 'half' | 'split' | 'in' | 'out' = 'split') {
    if (!canSplit || !range || !row) return
    const offset = mode === 'half' ? range.length / 2 : transport.time.current - range.at
    const nextInputs = [...final.inputs]
    try {
      const [left, right] = splitInput(row.link, row.duration, offset, fps)
      if (mode === 'in' || mode === 'out') {
        nextInputs[at] = mode === 'out' ? left : patchEdit(right, { transitionIn: row.edit?.transitionIn })
        const track = updateTrack(final, nextInputs, graph)
        const next = readTimeline({ ...final, ...track }, lookup)
        if (!next.plan) return toast.error(t(next.error))
        patch(track)
        choose(at, range.at)
        return
      }
      nextInputs.splice(at, 1, left, right)
    } catch {
      toast.error(t('请将播放头移到片段内部'))
      return
    }
    if (!change(nextInputs)) return
    choose(at + 1, range.at + offset)
  }
  function expandBatch() {
    if (busy || !row || place < 0 || !row.batch || !row.done || row.ids.length < 2) return
    const nextInputs = [...final.inputs]
    nextInputs.splice(at, 1, ...expandTimelineBatch(row))
    change(nextInputs)
  }
  function focus(fold = false) {
    const ids = ops.map(o => o.id)
    if (fold) patch({ collapsed: !final.collapsed })
    const collapsed = fold ? !final.collapsed : !!final.collapsed
    board().setSelection([final.id])
    board().focus(collapsed ? [final.id] : ids)
    close()
  }
  async function save() {
    setSaving(true)
    try {
      // Upstream first so the terminal output remains the default when a nested template is reopened.
      const ids = ops.map(o => o.id).reverse()
      await studioActions.saveRecipe(ids, title)
    } finally { setSaving(false) }
  }
  async function run(nodes: OpElement[]) {
    const st = board()
    if (busy || error || !nodes.length || session !== st.session || st.teamRole === 'viewer' || (!priced && !local(nodes))) return
    const approvals: Record<string, Partial<OpElement>> = {}
    for (const op of nodes) {
      const live = st.get(op.id)
      if (live?.kind !== 'op' || !ready(op) || opSignature(op, lookup) !== opSignature(live, st.get)) return
      if (op.tool === 'generate_video' && op.ugcRole) {
        const shot = graph.rows.find(r => r.clip?.id === op.id)
        if (!shot?.image || !canApprove(op, live, st.get, shot.image.id)) {
          toast.error(t('请先核对首帧'))
          return
        }
        approvals[op.id] = { reviewedFrameId: shot.image.id }
      }
    }
    st.updateMany(approvals)
    setRunning(true)
    showFilm(false)
    try {
      await useStudioStore.getState().runOps(nodes.map(o => o.id))
      const end = board().get(final.id)
      if (nodes.includes(final) && end?.kind === 'op' && end.status === 'success') showFilm(true)
    } finally { setRunning(false) }
  }
  async function downloadResult() {
    if (downloading || !finished || result?.kind !== 'video') return
    setDownloading(true)
    try { await studioActions.download([result.id]) }
    catch { toast.error(t('下载失败，请检查链接')) }
    finally { setDownloading(false) }
  }
  function downloadSrt() {
    if (!composition.plan) return
    const srt = filmSrt(composition.plan.main, composition.main.map(r => r.link.subtitle ?? ''), composition.main.map(r => r.edit))
    const a = document.createElement('a')
    a.href = URL.createObjectURL(new Blob([srt], { type: 'application/x-subrip;charset=utf-8' }))
    a.download = title + '.srt'
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 5000)
  }
  function selectShelf(next: Shelf) {
    setPanel('media')
    setShelf(next)
    setSource(undefined)
    if (!row) return
    if (next === 'text' || next === 'sticker') setInspTab('layers')
    else if (next === 'transition') setInspTab('video')
    else if (next === 'audio') setInspTab('audio')
  }

  const activeThumb = row ? rowThumb(row) : undefined
  const declaredRaw = String(row?.clip?.args?.aspect_ratio || row?.frame?.args?.aspect_ratio || final.args.aspect_ratio || '').trim()
  const declaredAspect = parseAspect(declaredRaw)
  const aspectLabel = declaredAspect ? declaredRaw.replace(/\s/g, '') : mediaDims ? ratioText(mediaDims.w, mediaDims.h) : '9:16'
  const frameAspect = mediaDims ? mediaDims.w / mediaDims.h : (declaredAspect ?? 9 / 16)
  const screenStyle = { '--cut-hw': String(1 / frameAspect), aspectRatio: String(frameAspect) } as CSSProperties
  const selectedAt = playing ? -1 : at
  const hasSubtitles = main.some(r => r.link.subtitle?.trim())
  const maxZoom = Math.max(2.6, Math.min(16, main.length / 5))
  const zoom = Math.min(maxZoom, zoomValue)
  const step = total > 0 ? timelineStep(total / zoom) : 4
  const ticks = total > 0 ? Array.from({ length: Math.floor(total / step + 1e-6) + 1 }, (_, i) => i * step) : []
  const exportFormat = useMemo(() => localVideoFormat(), [])
  const selectedLabel = row ? rowName(row, place >= 0 ? place + 1 : at + 1) : ''
  const viewLabel = playing ? t('成片') : !row ? t('预览')
    : row.link.port === 'cutaway' ? t('画面覆盖') + ' · ' + selectedLabel
    : row === sound ? t('提取原声') + ' · ' + selectedLabel
    : t('镜头') + ' ' + (place + 1) + ' / ' + main.length + ' · ' + selectedLabel
  const allRows = plan ? [...main, ...inserts, ...(sound ? [sound] : [])] : rows
  const libRows = libFilter === 'main' ? main : libFilter === 'overlay' ? inserts : allRows
  const needle = query.trim().toLowerCase()
  const filteredRows = libRows.filter(r => !needle || (mediaLabel(r) + ' ' + (r.link.subtitle ?? '') + ' ' + r.link.port).toLowerCase().includes(needle))

  const issue = locked ? t('图层已锁定') : (error || failure?.error || '')
  const stageReady = !!(playing || (hasVideo && row?.video) || row?.image || fallback || (row && final.ugc) || rehearse)
  const costText = plan ? (local(jobs) || !jobs.length ? t('本地合成') + ' · ' + t('免费') : quote(jobs)) : '—'

  let exportLabel = t('开始导出')
  let exportAction: (() => void) | undefined
  if (nested) {
    exportLabel = t('进入子流程')
    exportAction = () => { setExportOpen(false); open(nested.id) }
  } else if (busy) {
    exportLabel = t('导出中…')
  } else if (error) {
    exportLabel = t('请先处理错误')
  } else if (finished) {
    exportLabel = t('预览成片')
    exportAction = () => {
      if (exportSrt && hasSubtitles) downloadSrt()
      setExportOpen(false)
      showFilm(true)
    }
  } else {
    exportLabel = local(jobs) ? t('开始导出') : t('生成并导出')
    exportAction = () => {
      if (exportSrt && hasSubtitles) downloadSrt()
      setExportOpen(false)
      void run(jobs)
    }
  }
  const exportBlocked = busy || !exportAction || (!nested && !!error) || (!finished && !nested && (!exportFormat || (!local(jobs) && !priced)))

  useEffect(() => { setMediaDims(undefined) }, [rehearse ? 'live' : preview?.url ?? row?.image?.id ?? fallback?.id])

  function shortcut(e: React.KeyboardEvent) {
    const target = e.target as HTMLElement
    if (exportOpen || source || e.defaultPrevented || e.nativeEvent.isComposing || e.altKey || e.ctrlKey || e.metaKey ||
      !e.currentTarget.contains(target) || target.closest('input, textarea, select, [contenteditable], [role=combobox], [role=spinbutton]')) return
    if (e.code === 'Space' && (!target.closest('button') || target.closest('.cut-clip,.cut-play-btn,.cut-media-card'))) {
      if (!e.repeat) togglePlay()
    } else if (e.code === 'KeyM' && !e.repeat) setSilent(v => !v)
    else if ((e.key === 'Home' || e.key === 'End') && target === transport.axis.ref.current) {
      transport.seek(e.key === 'Home' ? 0 : total)
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      transport.seek(transport.time.current + (e.key === 'ArrowLeft' ? -1 : 1) / fps)
    } else if (e.code === 'KeyS' && !e.repeat && canSplit) splitSelected()
    else if (e.code === 'KeyI' && !e.repeat && canSplit) splitSelected('in')
    else if (e.code === 'KeyO' && !e.repeat && canSplit) splitSelected('out')
    else return
    e.preventDefault()
    e.stopPropagation()
  }

  // Escape closes the innermost layer: an open Select first, then the export sheet — never the editor underneath them.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      const combo = document.querySelector('[role="combobox"][aria-expanded="true"]')
      if (combo) {
        e.preventDefault()
        e.stopPropagation()
        // Radix Select listens for an outside pointerdown to dismiss without marking the key event handled.
        document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerType: 'mouse', button: 0 }))
        return
      }
      if (!exportOpen) {
        if (source || (panel && window.matchMedia('(max-width: 820px)').matches) ||
          (panel === 'media' && window.matchMedia('(max-width: 1180px)').matches)) {
          e.preventDefault()
          e.stopPropagation()
          setSource(undefined)
          setPanel(undefined)
        }
        return
      }
      e.preventDefault()
      e.stopPropagation()
      setExportOpen(false)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [exportOpen, source, panel])

  function expandStage() {
    if (document.fullscreenElement) void document.exitFullscreen()
    else void stageWrapRef.current?.requestFullscreen?.().catch(() => toast.error(t('无法进入全屏')))
  }

  return <DialogContent hideClose className="native cut-editor" data-panel={panel} onKeyDown={shortcut}>
    <DialogTitle className="sr-only">{title}</DialogTitle>
    <DialogDescription className="sr-only">{t('编辑时间轴')}</DialogDescription>

    <header className="cut-topbar" data-name="顶栏">
      <div className="cut-brand"><BrandMark size={27} /><span className="cut-brand-name">{APP_NAME}</span></div>
      <span className="cut-vline" />
      <button type="button" className="cut-icon-btn" aria-label={t('返回')} title={t('返回')} onClick={back}><ArrowLeft size={18} strokeWidth={1.65} /></button>
      <div className="cut-title-wrap">
        <div className="cut-title-line">
          <DraftInput aria-label={t('名称')} className="cut-title-input" style={{ width: Math.min(340, Math.max(140, title.length * 15 + 26)) }}
            value={title} disabled={busy} onCommit={name => { if (name.trim()) patch({ name: name.trim().slice(0, 100) }) }} />
          <span className="cut-saved" data-saved={saveLabel === '已保存'}><i />{t(saveLabel)}</span>
        </div>
        <span className="cut-doc-sub">{t('视频创作')} / {t('编辑时间轴')} / {plan ? sec(plan.duration) : '—'}</span>
      </div>
      <div className="cut-top-center">
        <div className="cut-seg" role="tablist" aria-label={t('视图')}>
          <button type="button" role="tab" aria-selected="true" className="on">{t('剪辑台')}</button>
          <button type="button" role="tab" aria-selected="false" onClick={() => focus()}>{t('画布')}</button>
        </div>
      </div>
      <div className="cut-top-actions">
        <button type="button" className="cut-btn outline" onClick={() => focus()}><Workflow size={14} />{t('在画布上看')}</button>
        <button type="button" className="cut-icon-btn boxed" disabled={busy} aria-label={t(final.collapsed ? '展开节点' : '折叠上游')}
          title={t(final.collapsed ? '展开节点' : '折叠上游')} onClick={() => focus(true)}>
          {final.collapsed ? <UnfoldHorizontal size={15} /> : <FoldHorizontal size={15} />}
        </button>
        <button type="button" className="cut-icon-btn boxed" disabled={busy || !!error} aria-label={t('保存为模板')} title={t('保存为模板')} onClick={save}><Bookmark size={15} /></button>
        {finished && result?.kind === 'video' &&
          <button type="button" className="cut-icon-btn boxed" disabled={downloading} aria-label={t('下载成片')} title={t('下载成片')} onClick={downloadResult}>
            {downloading ? <LoaderCircle size={14} className="cut-spin" /> : <Download size={14} />}
          </button>}
        <button type="button" className="cut-btn primary" disabled={busy} onClick={() => { transport.pause(); setExportOpen(true) }}>
          {current ? <><LoaderCircle size={14} className="cut-spin" />{current.progress != null ? Math.floor(current.progress) + '%' : t('运行中')}</>
            : <><Download size={14} />{t('导出成片')}</>}
        </button>
      </div>
    </header>

    <div className="cut-workspace">
      <aside className="cut-sidebar" data-name="素材库">
        <button type="button" className="cut-library-close cut-icon-btn" aria-label={t('关闭')} onClick={() => setPanel(undefined)}><X size={14} /></button>
        <nav className="cut-rail" aria-label={t('素材分类')}>
          {RAILS.map(({ id, label, Icon }) => <button key={id} type="button" className={'cut-rail-btn' + (shelf === id ? ' on' : '')} aria-pressed={shelf === id} onClick={() => selectShelf(id)}>
            <Icon size={18} strokeWidth={1.6} /><span>{t(label)}</span>
          </button>)}
        </nav>
        <div className="cut-library">
          {shelf === 'media' && <>
            <div className="cut-lib-head"><h2>{t('素材库')}</h2>
              <button type="button" className="cut-text-link" disabled={busy} onClick={() => setSource('clips')}><Upload size={12} />{t('导入')}</button>
            </div>
            <label className="cut-search"><Search size={13} /><input value={query} onChange={e => setQuery(e.target.value)} placeholder={t('搜索素材')} aria-label={t('搜索素材')} /></label>
            <div className="cut-lib-tabs" role="tablist" aria-label={t('素材分类')}>
              <button type="button" role="tab" aria-selected={libFilter === 'all'} className={libFilter === 'all' ? 'on' : ''} onClick={() => setLibFilter('all')}>{t('全部')} <span>{allRows.length}</span></button>
              <button type="button" role="tab" aria-selected={libFilter === 'main'} className={libFilter === 'main' ? 'on' : ''} onClick={() => setLibFilter('main')}>{t('主轨')} <span>{main.length}</span></button>
              <button type="button" role="tab" aria-selected={libFilter === 'overlay'} className={libFilter === 'overlay' ? 'on' : ''} onClick={() => setLibFilter('overlay')}>{t('覆盖')} <span>{inserts.length}</span></button>
            </div>
            {needle && !filteredRows.length && <p className="cut-shelf-hint">{t('没有匹配的素材')}</p>}
            <div className="cut-media-grid">
              {filteredRows.map(r => {
                const rr = rangeFor(r)
                const thumb = rowThumb(r)
                const active = row?.index === r.index
                return <button key={r.index} type="button" className={'cut-media-card' + (active ? ' on' : '')} aria-pressed={active} onClick={() => choose(r.index)} title={mediaLabel(r)}>
                  <span className="cut-m-thumb">
                    {thumb ? <img loading="lazy" decoding="async" src={thumb} alt="" /> : <span className="cut-m-fallback"><Film size={16} /></span>}
                    <span className="cut-m-track">{r === sound ? 'A1' : r.link.port === 'cutaway' ? 'V2' : pad((positions.get(r) ?? 0) + 1)}</span>
                    <span className="cut-m-dur">{rr ? rr.length.toFixed(1) + 's' : sec(r.duration)}</span>
                  </span>
                  <span className="cut-m-name">{mediaLabel(r)}</span>
                </button>
              })}
              <button type="button" className="cut-import-tile" disabled={busy} onClick={() => setSource('clips')}>
                <span className="cut-import-box"><Plus size={17} /></span><span className="cut-m-name">{t('导入素材')}</span>
              </button>
            </div>
            <button type="button" className="cut-ai-card" disabled={busy} onClick={() => setSource('new')}>
              <span className="cut-ai-mark"><Sparkles size={15} /></span>
              <span className="cut-ai-copy"><strong>{t('AI 生成镜头')}</strong><span>{t('用一句话补一个空镜或转场')}</span></span>
              <ChevronRight size={14} />
            </button>
          </>}

          {shelf === 'audio' && <>
            <div className="cut-lib-head"><h2>{t('音频')}</h2></div>
            <p className="cut-shelf-desc">{t('只使用所选视频的声音。')}</p>
            {sound ? <>
              <button type="button" className={'cut-shelf-card' + (row === sound ? ' on' : '')} onClick={() => { choose(sound.index); setInspTab('audio'); setShelf('audio') }}>
                <span className="cut-shelf-ico"><Music2 size={15} /></span>
                <span className="cut-shelf-copy"><strong>{rowName(sound, 1)}</strong><em>{plan?.sound ? clock(plan.sound.at) + ' – ' + clock(plan.sound.at + plan.sound.length) : '—'}</em></span>
                <ChevronRight size={14} />
              </button>
              <button type="button" className="cut-shelf-action" onClick={() => { choose(sound.index); setInspTab('audio'); setShelf('audio') }}><Volume2 size={14} />{t('调整音量与淡入淡出')}</button>
            </> : <button type="button" className="cut-shelf-add" disabled={busy} onClick={() => setSource('soundtrack')}>
              <Music2 size={18} /><strong>{t('提取原声')}</strong><span>{t('只使用所选视频的声音。')}</span>
            </button>}
            <div className="cut-toggle-row cut-shelf-toggle">
              <span><strong>{t('主轨静音')}</strong><em>{t('只关闭原视频的声音，不影响字幕')}</em></span>
              <SwitchButton checked={mainMuted} disabled={busy} label={t('主轨静音')} onChange={next => patchArgs({ mute_audio: next })} />
            </div>
          </>}

          {(shelf === 'text' || shelf === 'sticker') && <>
            <div className="cut-lib-head"><h2>{t(shelf === 'text' ? '文字' : '贴纸')}</h2></div>
            <p className="cut-shelf-desc">{t('先在时间线上选中一个片段，再到右侧「图层」里添加。')}</p>
            {row ? <>
              {(row.edit?.layers ?? []).length > 0
                ? <div className="cut-layer-list">{row.edit!.layers!.map((layer, i) => <button key={i} type="button" className={'cut-layer-item' + (layerIndex === i && inspTab === 'layers' ? ' on' : '')} onClick={() => {
                  showFilm(false)
                  choose(at, (range?.at ?? 0) + (layer.from + layer.to) / 2)
                  setLayerIndex(i)
                  setPanel('inspector')
                  setInspTab('layers')
                }}>
                  <span className="cut-layer-dot" /><span>{layer.text}</span><ChevronRight size={13} />
                </button>)}</div>
                : <div className="cut-shelf-empty"><Layers size={18} /><span>{t('这个片段还没有叠加图层')}</span></div>}
              <button type="button" className="cut-shelf-action" onClick={() => { setPanel('inspector'); setInspTab('layers'); setSource(undefined) }}><Plus size={14} />{t('打开图层工具')}</button>
            </> : <div className="cut-shelf-empty"><Layers size={18} /><span>{t('先选择或添加一个片段')}</span></div>}
          </>}

          {shelf === 'transition' && <>
            <div className="cut-lib-head"><h2>{t('转场')}</h2></div>
            {row && place > 0 ? <>
              <p className="cut-shelf-desc">{t('入场转场会从上一段末尾开始混入当前片段。')}</p>
              <div className="cut-shelf-info"><span>{t('当前片段')}</span><strong>{row.edit?.transitionIn ? t(TRANSITION_LABELS[row.edit.transitionIn.kind] ?? '硬切') : t('硬切')}</strong></div>
              <button type="button" className="cut-shelf-action" onClick={inspectTransition}><Shuffle size={14} />{t('设置入场转场')}</button>
            </> : <div className="cut-shelf-empty"><Shuffle size={18} /><span>{t('第一段没有入场转场，选中后面的片段再设置。')}</span></div>}
          </>}
        </div>
      </aside>

      <main className="cut-stage-wrap" ref={stageWrapRef} data-name="播放器">
        <div className="cut-monitor-head">
          <button type="button" className="cut-tool cut-drawer-media" aria-label={t('素材库')} aria-pressed={panel === 'media'} onClick={() => setPanel(panel === 'media' ? undefined : 'media')}><Film size={16} /></button>
          <div className="cut-seg mini" role="tablist" aria-label={t('预览来源')}>
            <button type="button" role="tab" aria-selected={rehearse} className={rehearse ? 'on' : ''} disabled={!settings} onClick={() => showFilm(false)}>{t('时间线预览')}</button>
            <button type="button" role="tab" aria-selected={!playing && !rehearse} className={!playing && !rehearse ? 'on' : ''} onClick={() => { setRaw(true); setFilm(false) }}>{t('原片')}</button>
            <button type="button" role="tab" aria-selected={playing} className={playing ? 'on' : ''} disabled={!finished || result?.kind !== 'video'} title={t(finished ? '预览成片' : '待更新')} onClick={() => showFilm(true)}>{t('成片')}</button>
          </div>
          <button type="button" className="cut-tool cut-drawer-inspector" aria-label={t('片段属性')} aria-pressed={panel === 'inspector'} onClick={() => setPanel(panel === 'inspector' ? undefined : 'inspector')}><Layers size={16} /></button>
          <span className="cut-monitor-info">{aspectLabel}{mediaDims ? ` · ${mediaDims.w} × ${mediaDims.h}` : ''} · {fps} fps</span>
        </div>
        <div className="cut-stage">
          {current && <span className="cut-stage-job" role="status">
            <LoaderCircle size={13} className="cut-spin" /><span>{publicStatusText(current.statusText) || t('运行中')}</span>
            {current.progress != null && <strong>{Math.floor(current.progress)}%</strong>}
          </span>}
          <span className="cut-stage-chip tl"><i className="cut-chip-dot" /><span className="cut-chip-text">{viewLabel}</span></span>
          <figure className="cut-screen" style={screenStyle}>
            {rehearse && settings
              ? <VideoRehearsal control={transport.monitor} clock={transport.time} settings={settings} muted={silent}
                onTime={transport.follow} onRunning={transport.setRunning} onSize={(w, h) => setMediaDims({ w, h })} />
              : preview
                ? <video key={preview.url} {...transport.media} className="cut-media" playsInline preload="auto" src={preview.url}
                  muted={silent}
                  onLoadedData={e => {
                    const v = e.currentTarget
                    setMediaDims({ w: v.videoWidth, h: v.videoHeight })
                  }} />
                : row?.image ? <StageImage key={row.image.id} src={imageSrc(row.image.url, 1280, row.image.remoteUrl)} alt={t('首帧')} onSize={(w, h) => setMediaDims({ w, h })} />
                : fallback ? <StageImage key={fallback.id} src={imageSrc(fallback.url, 800, fallback.remoteUrl)} alt={t('参考图')} onSize={(w, h) => setMediaDims({ w, h })} />
                : row && final.ugc ? <FramingGuide index={row.link.port === 'cutaway' ? 3 : Math.min(place, 2)} />
                : <div className="cut-screen-empty">
                  <Clapperboard size={30} strokeWidth={1.4} />
                  <span>{row ? row.clip?.name || t('等待执行') : t('添加镜头或已有视频，开始剪辑。')}</span>
                  {!row && <button className="cut-btn primary" type="button" disabled={busy} onClick={() => setSource('clips')}><Plus size={14} />{t('添加片段')}</button>}
                </div>}
              {!rehearse && preview && transport.status !== 'error' && <span className="cut-video-wait" data-loading={transport.status === 'waiting'} role="status"><LoaderCircle className="animate-spin" size={18} />{t('加载中…')}</span>}
              {!rehearse && preview && transport.status === 'error' && <div className="cut-screen-empty cut-load-error" role="alert">
                {t('视频加载失败，请重试。')}
                <button type="button" className="cut-btn outline sm" onClick={() => transport.media.ref.current?.load()}>{t('重试')}</button>
              </div>}
              <span className="cut-progress"><i ref={transport.bar} /></span>
          </figure>
        </div>
        <div className="cut-transport" data-name="播放控制">
          <button type="button" className="cut-play-btn" aria-label={t(stagePlaying ? '暂停' : '播放')} title={t(stagePlaying ? '暂停' : '播放')}
            disabled={!stageReady || !(playing || rehearse || hasVideo)} onClick={togglePlay}>
            {stagePlaying ? <Pause size={14} /> : <Play size={14} />}
          </button>
          <button type="button" className="cut-icon-btn" aria-label={t('上一段')} title={t('上一段')} disabled={busy || place <= 0} onClick={() => choose(main[place - 1].index)}><ChevronLeft size={16} /></button>
          <button type="button" className="cut-icon-btn" aria-label={t('下一段')} title={t('下一段')} disabled={busy || place < 0 || place + 1 >= main.length} onClick={() => choose(main[place + 1].index)}><ChevronRight size={16} /></button>
          <button type="button" className="cut-icon-btn cut-frame-step" disabled={!plan} aria-label={t('上一帧')} title={t('上一帧') + ' ←'} onClick={() => transport.seek(transport.time.current - 1 / fps)}><StepBack size={15} /></button>
          <button type="button" className="cut-icon-btn cut-frame-step" disabled={!plan} aria-label={t('下一帧')} title={t('下一帧') + ' →'} onClick={() => transport.seek(transport.time.current + 1 / fps)}><StepForward size={15} /></button>
          <div className="cut-timecode"><strong ref={transport.readout}>{cutClock(0)}</strong><span>/ {cutClock(total)}</span></div>
          <MonitorSeek transport={transport} total={total} fps={fps} />
          <button type="button" className="cut-icon-btn" aria-label={t('预览静音')} aria-pressed={silent} title={t('预览静音') + ' (M)'} onClick={() => setSilent(v => !v)}>
            {silent ? <VolumeX size={15} /> : <Volume2 size={15} />}
          </button>
          <button type="button" className="cut-icon-btn" aria-label={t('全屏预览')} title={t('全屏预览')} onClick={expandStage}><Maximize size={15} /></button>
        </div>
      </main>

      <aside className="cut-inspector" data-name="片段属性">
        {source ? <div className="cut-insp-body cut-source" key={source}>
          <SourcePanel mode={source} final={final} cancel={() => { setSource(undefined); setPanel(undefined) }} add={add} />
        </div> : !row ? <div className="cut-insp-empty">
          <Clapperboard size={24} strokeWidth={1.5} />
          <strong>{t('还没有可编辑的片段')}</strong>
          <p>{t('从素材库或下方「添加片段」开始。')}</p>
          <button type="button" className="cut-btn outline sm" disabled={busy} onClick={() => setSource('clips')}><ImagePlus size={14} />{t('从已有素材剪辑')}</button>
        </div> : <>
          <div className="cut-insp-head">
            <div className="cut-insp-title">
              <span className="cut-eyebrow">{t('片段属性')}</span>
              <strong>{String(place >= 0 ? place + 1 : at + 1).padStart(2, '0')} · {selectedLabel}</strong>
            </div>
            <div className="cut-insp-nav">
              <button type="button" className="cut-icon-btn" aria-label={t('上移镜头')} title={t('上移镜头')} disabled={busy || place <= 0} onClick={() => move(place - 1)}><ChevronLeft size={14} /></button>
              <button type="button" className="cut-icon-btn" aria-label={t('下移镜头')} title={t('下移镜头')} disabled={busy || place < 0 || place + 1 >= main.length} onClick={() => move(place + 1)}><ChevronRight size={14} /></button>
              <button type="button" className="cut-icon-btn danger" aria-label={t('删除镜头')} title={t('删除镜头')} disabled={busy} onClick={deleteSelected}><Trash2 size={14} /></button>
            </div>
          </div>
          <div className="cut-insp-tabs" role="tablist" aria-label={t('属性分类')}>
            {INSP_TABS.map(([id, label]) => <button key={id} type="button" role="tab" aria-selected={inspTab === id} className={inspTab === id ? 'on' : ''}
              onClick={() => { setInspTab(id); setSource(undefined) }}>{t(label)}</button>)}
          </div>
          <div className="cut-insp-body" key={at}>
            <div className="cut-clip-card">
              <div className="cut-clip-thumb">{activeThumb ? <img src={activeThumb} alt="" /> : <Film size={16} />}</div>
              <div className="cut-clip-info">
                <div className="cut-clip-name-row">
                  <strong>{selectedLabel}</strong>
                  {(row.clip || row.frame) && <span className="cut-ai-badge"><Sparkles size={9} />{t('AI 生成')}</span>}
                </div>
                <p className="cut-clip-meta">{row.clip ? opTitle(row.clip) : row.video?.name || row.video?.label || (row.link.port === 'cutaway' ? t('画面覆盖') : row === sound ? t('提取原声') : t('镜头'))} · {range ? sec(range.length) : '—'}{row.batch ? ` · × ${row.count}` : ''}</p>
                <div className="cut-mini-actions">
                  <button type="button" disabled={busy} onClick={() => { showFilm(false); setSource('replace') }}><Replace size={12} />{t('替换素材')}</button>
                  {place >= 0 && row.batch && row.done && row.ids.length > 1 && <button type="button" disabled={busy} onClick={expandBatch}><Layers size={12} />{t('展开为独立片段')}</button>}
                  {place >= 0 && range && !row.batch && <button type="button" disabled={!canSplit} onClick={() => splitSelected('half')}><Scissors size={12} />{t('平分片段')}</button>}
                  {[row.frame, row.clip].map((op, i) => op && op.tool !== 'concat_video' && <button key={op.id} type="button" className="accent" disabled={busy || !!error || !ready(op) || !priced} onClick={() => void run([op])}>
                    <RefreshCw size={12} />{t(i ? '生成视频' : '关键帧')} · {quote([op])}
                  </button>)}
                </div>
              </div>
            </div>
            {place >= 0 && inspTab === 'video' && !row.batch && <div className="cut-markers">
              <button type="button" disabled={!canSplit} onClick={() => splitSelected('in')}><kbd>I</kbd>{t('标记入点')}</button>
              <button type="button" disabled={!canSplit} onClick={() => splitSelected('out')}><kbd>O</kbd>{t('标记出点')}</button>
            </div>}
            <div className="cut-rule" />
            <fieldset className="cut-fieldset" disabled={busy}
              onPointerDownCapture={e => { if ((e.target as HTMLElement).closest('.num-scrub-hit')) scrub.current = 'first' }}
              onLostPointerCapture={() => { scrub.current = undefined }}
              onPointerUpCapture={() => { scrub.current = undefined }}
              onPointerCancelCapture={() => { scrub.current = undefined }}>
              <ClipInspector row={row} tab={inspTab} fps={fps} total={total} activeRange={range}
                change={values => replace({ ...row.link, ...values })} edit={values => replace(patchEdit(row.link, values))}
                start={range?.at ?? 0} length={range?.length ?? row.duration} open={open} update={update}
                captionStyle={captionStyle} hideCaptions={hideCaptions}
                onCaptionStyle={value => patchArgs({ caption_style: value })}
                onHideCaptions={hidden => patchArgs({ hide_captions: hidden })}
                onExportSrt={downloadSrt} hasSubtitles={hasSubtitles}
                mainMuted={mainMuted} onToggleMainMute={muted => patchArgs({ mute_audio: muted })} />
              {inspTab === 'layers' && (place >= 0 && range && !row.batch
                ? <FilmLayerEditor selected={layerIndex} onSelect={setLayerIndex} layers={row.edit?.layers} length={range.length} change={layers => {
                  replace(patchEdit(row.link, { layers }))
                  const layer = layers?.[layers.length > (row.edit?.layers?.length ?? 0) ? layers.length - 1 : layerIndex]
                  const local = transport.time.current - range.at
                  if (layer && (local <= layer.from || local >= layer.to)) transport.seek(range.at + (layer.from + layer.to) / 2)
                }} />
                : <p className="cut-insp-note">{row.batch ? t('批量片段请逐个编辑') : t('图层只对主轨片段生效')}</p>)}
              {inspTab === 'video' && place > 0 && range && !row.batch && <div ref={transitionPanel}>
                <FilmTransitionEditor spec={row.edit?.transitionIn}
                length={range.length} prevLength={plan?.main[place - 1]?.length ?? main[place - 1]?.duration ?? 0}
                fps={fps} change={transitionIn => {
                  replace(patchEdit(row.link, { transitionIn }))
                  if (transitionIn) transport.select(at, range.at)
                }} />
                {row.edit?.transitionIn && <button type="button" className="cut-shelf-action" onClick={previewTransition}><Play size={14} />{t('预览转场')}</button>}
              </div>}
            </fieldset>
          </div>
        </>}
      </aside>
    </div>

    <section className="cut-timeline" data-name="时间线">
      <div className="cut-tl-toolbar">
        <div className="cut-tl-title"><strong>{t('时间线')}</strong><span>{t('镜头')} × {main.length} · {plan ? sec(plan.duration) : '—'} · {fps} fps</span></div>
        <span className="cut-vline" />
        <div className="cut-tool-group">
          <button type="button" className="cut-tool" aria-label={t('撤销')} title={t('撤销')} disabled={busy || !canUndo} onClick={() => { board().undo(); showFilm(false); setSource(undefined) }}><Undo2 size={15} /></button>
          <button type="button" className="cut-tool" aria-label={t('重做')} title={t('重做')} disabled={busy || !canRedo} onClick={() => { board().redo(); showFilm(false); setSource(undefined) }}><Redo2 size={15} /></button>
        </div>
        <span className="cut-vline" />
        <div className="cut-tool-group">
          <button type="button" className="cut-tool cut-split" title={t('按播放头分割') + ' (S)'} aria-label={t('按播放头分割')} disabled={!canSplit} onClick={() => splitSelected()}><Scissors size={15} /><span>{t('分割')}</span><kbd>S</kbd></button>
          <button type="button" className="cut-tool" aria-label={t('复制片段')} title={t('复制片段')} disabled={busy || !row || row.link.port === 'soundtrack'} onClick={duplicateSelected}><Copy size={15} /></button>
          <button type="button" className="cut-tool" aria-label={t('删除镜头')} title={t('删除镜头')} disabled={busy || !row} onClick={deleteSelected}><Trash2 size={15} /></button>
        </div>
        <span className="cut-spacer" />
        <button type="button" className="cut-btn outline sm" disabled={busy} onClick={() => setSource('clips')}><Plus size={14} />{t('添加片段')}</button>
        <button type="button" className="cut-btn soft-ai sm" disabled={busy} onClick={() => setSource('new')}><Sparkles size={14} />{t('AI 生成镜头')}</button>
        <span className="cut-vline" />
        <div className="cut-zoom">
          <button type="button" className="cut-tool" aria-label={t('缩小时间线')} title={t('缩小时间线')} disabled={zoom <= 1} onClick={() => setZoom(Math.max(1, +(zoom - 0.2).toFixed(2)))}><Minus size={13} /></button>
          <ScrubField compact className="cut-zoom-range" label="" aria-label={t('时间线缩放')}
            min={1} max={maxZoom} step={.05} value={zoom} suffix="×" onChange={setZoom} />
          <button type="button" className="cut-tool" aria-label={t('放大时间线')} title={t('放大时间线')} disabled={zoom >= maxZoom} onClick={() => setZoom(Math.min(maxZoom, +(zoom + 0.2).toFixed(2)))}><Plus size={13} /></button>
          <button type="button" className="cut-fit" disabled={zoom === 1} onClick={() => setZoom(1)}>{t('适合')}</button>
        </div>
      </div>

      <div className="cut-tl-body">
        {plan && total > 0 ? <>
          <div className="cut-tl-labels">
            <div className="cut-tl-ruler-spacer" />
            <div className="cut-tl-label cut-label-main"><span>{t('主视频')}</span><em>V1</em></div>
            <div className="cut-tl-label cut-label-cut"><span>{t('画面覆盖')}</span><em>V2</em></div>
            <div className="cut-tl-label cut-label-audio"><span>{t('原声')}</span><em>A1</em></div>
          </div>
          <div className="cut-tl-scroll">
            <div className="cut-tl-lanes" style={{ width: Math.round(zoom * 100) + '%' }}>
              <div className="cut-tl-ruler" {...transport.axis} role="slider" tabIndex={0}
                aria-label={t('播放头')} title={t('拖动定位 · 左右键逐帧查看')} aria-valuemin={0} aria-valuemax={total} aria-valuenow={0}
                style={{ backgroundSize: `${(step / 2 / total) * 100}% 5px, ${(step / total) * 100}% 8px` }}>
                {ticks.map((tick, i) => <span key={tick} className={i === 0 ? 'first' : i === ticks.length - 1 && tick / total > 0.9 ? 'last' : ''}
                  style={{ left: Math.min(100, (tick / total) * 100) + '%' }}>{rulerClock(tick, step < 1)}</span>)}
              </div>
              <div className="cut-tl-lane cut-tl-main" data-name="主视频轨">
                {main.map((r, i) => {
                  const rr = plan.main[i]
                  if (!rr) return null
                  const thumb = rowThumb(r)
                  const selected = selectedAt === r.index
                  const label = rowName(r, i + 1)
                  const draggable = !busy
                  return <button key={r.index} type="button" data-track="clips" draggable={draggable}
                    className={'cut-clip' + (selected ? ' on' : '')} style={{ flexGrow: rr.length }} aria-pressed={selected}
                    aria-label={String(i + 1).padStart(2, '0') + ' ' + label + '，' + rr.length.toFixed(1) + ' 秒'}
                    onClick={e => {
                      if (!e.detail) return choose(r.index)
                      const rect = e.currentTarget.getBoundingClientRect()
                      const offset = Math.round((e.clientX - rect.left) / rect.width * rr.length * fps) / fps
                      choose(r.index, rr.at + Math.max(0, Math.min(rr.length, offset)))
                    }}
                    onDragStart={e => {
                      if (!draggable) return
                      e.dataTransfer.setData(SHOT_DRAG, String(i))
                      e.dataTransfer.effectAllowed = 'move'
                    }}
                    onDragOver={e => { if (draggable && e.dataTransfer.types.includes(SHOT_DRAG)) e.preventDefault() }}
                    onDrop={e => {
                      if (!draggable || !e.dataTransfer.types.includes(SHOT_DRAG)) return
                      e.preventDefault()
                      e.stopPropagation()
                      const from = Number(e.dataTransfer.getData(SHOT_DRAG))
                      if (Number.isInteger(from)) move(i, from)
                    }}>
                    <span className="cut-filmstrip">{thumb
                      ? <img src={thumb} alt="" loading="lazy" decoding="async" draggable={false} />
                      : <Film size={16} />}</span>
                    <span className="cut-clip-no">{String(i + 1).padStart(2, '0')}</span>
                    <span className="cut-clip-name">{label}</span>
                    <span className="cut-clip-tools">
                      {r.edit?.camera && <Maximize size={12} />}
                      {!!r.edit?.layers?.length && <Layers size={12} />}
                      {!hideCaptions && r.link.subtitle && <Type size={12} />}
                      {r.edit?.gain === 0 && <VolumeX size={12} />}
                    </span>
                    <span className="cut-clip-dur">{rr.rate !== 1 && rr.rate + '× · '}{sec(rr.length)}</span>
                  </button>
                })}
              </div>
              {main.map((r, i) => i > 0 && r.edit?.transitionIn ? <button key={r.index} type="button" className="cut-junction"
                style={{ left: (plan.main[i].at / total) * 100 + '%' }}
                title={t(TRANSITION_LABELS[r.edit.transitionIn.kind])} aria-label={t('转场') + ' ' + (i + 1)}
                onClick={() => { choose(r.index); inspectTransition() }}><Shuffle size={12} /></button> : null)}
              <div className="cut-tl-lane cut-tl-cut" data-name="画面覆盖轨">
                {inserts.length > 0 ? inserts.map((r, i) => {
                  const rr = plan.inserts[i]
                  if (!rr) return null
                  const thumb = rowThumb(r)
                  const label = rowName(r, i + 1)
                  const selected = selectedAt === r.index
                  return <button key={r.index} type="button" data-track="cutaway" className={'cut-cut-clip' + (selected ? ' on' : '')} aria-pressed={selected}
                    style={{ left: (rr.at / total) * 100 + '%', width: (rr.length / total) * 100 + '%' }}
                    title={label + ' · ' + rr.length.toFixed(1) + 's'} onClick={() => choose(r.index)}>
                    {thumb ? <img loading="lazy" decoding="async" src={thumb} alt="" /> : <Layers size={13} />}
                    <span className="cut-cut-name">{label}</span>
                    <span className="cut-cut-dur">{rr.length.toFixed(1)}s</span>
                  </button>
                }) : <button type="button" className="cut-lane-add" disabled={busy} onClick={() => { showFilm(false); setSource('cutaway') }}>
                  <Plus size={12} />{t('画面覆盖')}
                </button>}
              </div>
              <div className="cut-tl-lane cut-tl-audio" data-name="原声轨">
                {sound && plan.sound
                  ? <button type="button" className={'cut-audio-clip' + (selectedAt === sound.index ? ' on' : '')} onClick={() => choose(sound.index)}
                    style={{ left: (plan.sound.at / total) * 100 + '%', width: (plan.sound.length / total) * 100 + '%' }}
                    aria-label={rowName(sound, 1) + ' · ' + plan.sound.length.toFixed(1) + ' 秒'}>
                    <span className="cut-audio-ico"><Music2 size={12} /></span>
                    <span className="cut-audio-name">{rowName(sound, 1)}</span>
                    <span className="cut-audio-line" aria-hidden="true" />
                    <span className="cut-audio-val">{Math.round(plan.sound.gain * 100)}%</span>
                  </button>
                  : <button type="button" className="cut-audio-empty" disabled={busy} onClick={() => { showFilm(false); setSource('soundtrack') }}>
                    <Music2 size={12} /><span>{t('主轨原声')}</span><em>{t('提取原声')}</em><Plus size={12} />
                  </button>}
              </div>
              <span className="cut-playhead" data-edge="start" ref={transport.head} aria-hidden="true">
                <span className="cut-playhead-time">{cutClock(0)}</span>
              </span>
            </div>
          </div>
        </> : <div className="cut-tl-empty"><Film size={18} /><span>{t('添加片段后，时间线会出现在这里')}</span>
          <button type="button" className="cut-btn outline sm" disabled={busy} onClick={() => setSource('clips')}><Plus size={14} />{t('添加片段')}</button>
        </div>}
      </div>

      <div className="cut-tl-footer">
        <button type="button" className={'cut-check' + (mainMuted ? ' on' : '')} aria-pressed={mainMuted} disabled={busy} onClick={() => patchArgs({ mute_audio: !mainMuted })}>
          <span className="cut-check-box"><Check size={9} /></span>{t('主轨静音')}
        </button>
        <div className="cut-fps"><span>{t('帧率')}</span>
          <FilmSelect label={t('帧率')} className="cut-fps-select" disabled={busy} value={String(fps)} onChange={v => patchArgs({ fps: Number(v) })}
            options={frameRates.map(n => [String(n), String(n)])} />
        </div>
        <button type="button" className={'cut-check' + (!hideCaptions ? ' on' : '')} aria-pressed={!hideCaptions} disabled={busy} onClick={() => patchArgs({ hide_captions: !hideCaptions })}>
          <span className="cut-check-box"><Check size={9} /></span>{t('烧录字幕')}
        </button>
        <span className="cut-note">{t('拼接时将对白写入画面。')}</span>
        <div className="cut-tl-right">
          {issue
            ? <span className="cut-status hot" role="alert" title={issue}><span className="cut-status-text">{issue}</span></span>
            : current
            ? <span className="cut-status"><LoaderCircle size={12} className="cut-spin" /><span className="cut-status-text">{publicStatusText(current.statusText) || t('运行中')}</span></span>
            : running || saving
            ? <span className="cut-status"><LoaderCircle size={12} className="cut-spin" /><span className="cut-status-text">{t(running ? '运行中' : '保存中…')}</span></span>
            : finished
            ? <span className="cut-status"><i className="cut-dot ok" />{t('已完成')}</span>
            : <span className="cut-status"><i className="cut-dot ok" />{t('仅运行需要更新的节点')} · {dirty.size}/{ops.length}</span>}
          <span className="cut-vline" />
          <span className="cut-total">{t('成片')} {clock(total)}</span>
          <span className="cut-cost-pill">{costText}</span>
        </div>
      </div>
    </section>

    {exportOpen && <div className="cut-export-backdrop" data-name="导出成片弹窗" onMouseDown={e => { if (e.target === e.currentTarget) setExportOpen(false) }}>
      <div className="cut-export-modal" role="dialog" aria-modal="true" aria-labelledby="cut-export-title">
        <div className="cut-ex-head">
          <div><span className="cut-ex-eyebrow">{t('成片导出')}</span><h2 id="cut-export-title">{t('导出成片')}</h2><p>{title}</p></div>
          <button type="button" className="cut-icon-btn" aria-label={t('关闭')} onClick={() => setExportOpen(false)}><X size={16} /></button>
        </div>
        <div className="cut-ex-body">
          <div className="cut-ex-summary">
            <div className="cut-ex-thumb">{activeThumb ? <img src={activeThumb} alt="" /> : <Film size={16} />}</div>
            <div className="cut-ex-suminfo"><strong>{aspectLabel} · {clock(total)}</strong><p>{main.length} {t('个片段')} · {fps} fps · {hideCaptions ? t('不烧录字幕') : t('烧录字幕')}</p></div>
            <span className={'cut-ex-ready' + (finished ? '' : ' pending')}><i />{finished ? t('已就绪') : t('待更新')}</span>
          </div>
          {issue && <p className="cut-ex-error" role="alert">{issue}</p>}
          <div className="cut-ex-sec">
            <div className="cut-ex-label"><span>{t('格式')}</span><small>{t('由浏览器自动选择')}</small></div>
            <div className="cut-ex-seg" role="group" aria-label={t('格式')}>
              <div className={'cut-ex-opt' + (exportFormat === 'mp4' ? ' on' : '')} aria-current={exportFormat === 'mp4'}><b>MP4</b><em>{t('通用视频')}</em></div>
              <div className={'cut-ex-opt' + (exportFormat === 'webm' ? ' on' : '')} aria-current={exportFormat === 'webm'}><b>WebM</b><em>{t('网页轻量预览')}</em></div>
            </div>
            {!exportFormat && <p className="cut-ex-error">{t('当前浏览器不支持本地视频录制，请使用新版 Chrome / Edge')}</p>}
          </div>
          <div className="cut-ex-grid">
            <div className="cut-ex-field"><span className="lbl">{t('帧率')}</span>
              <FilmSelect label={t('帧率')} className="cut-input" disabled={busy} value={String(fps)} onChange={v => patchArgs({ fps: Number(v) })}
                options={frameRates.map(n => [String(n), n + ' fps'])} />
            </div>
            <div className="cut-ex-field"><span className="lbl">{t('画幅')}</span>
              <div className="cut-ex-val"><span>{aspectLabel}</span><em>{t('按第一段画幅')}</em></div>
            </div>
          </div>
          <div className="cut-ex-options">
            <div className={'cut-ex-opt-row' + (hasSubtitles ? '' : ' is-disabled')}>
              <div><strong>{t('烧录字幕')}</strong><span className="desc">{hasSubtitles ? t('将对白写入画面，分享后也能看到字幕') : t('主轨还没有字幕')}</span></div>
              <SwitchButton checked={!hideCaptions} disabled={busy || !hasSubtitles} label={t('烧录字幕')} onChange={next => patchArgs({ hide_captions: !next })} />
            </div>
            <div className={'cut-ex-opt-row' + (hasSubtitles ? '' : ' is-disabled')}>
              <div><strong>{t('同时导出 SRT')}</strong><span className="desc">{hasSubtitles ? t('外挂字幕文件，方便二次编辑') : t('主轨还没有字幕')}</span></div>
              <SwitchButton checked={exportSrt && hasSubtitles} disabled={!hasSubtitles} label={t('同时导出 SRT')} onChange={setExportSrt} />
            </div>
            <div className="cut-ex-opt-row">
              <div><strong>{t('主轨静音')}</strong><span className="desc">{t('只关闭原视频的声音，不影响字幕')}</span></div>
              <SwitchButton checked={mainMuted} disabled={busy} label={t('主轨静音')} onChange={next => patchArgs({ mute_audio: next })} />
            </div>
          </div>
        </div>
        <div className="cut-ex-foot">
          <span className="cut-ex-cost"><i />{costText}</span>
          <div className="cut-ex-actions">
            <button type="button" className="cut-btn outline" onClick={() => setExportOpen(false)}>{t('取消')}</button>
            <button type="button" className="cut-btn primary" disabled={exportBlocked} onClick={() => exportAction?.()}>
              {busy ? <LoaderCircle size={14} className="cut-spin" /> : <Download size={14} />}{exportLabel}
            </button>
          </div>
        </div>
      </div>
    </div>}
  </DialogContent>
}
