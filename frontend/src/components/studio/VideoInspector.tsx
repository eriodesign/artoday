import { FilmSelect, InspectorSelect } from './FilmSelect'
import { cutClock } from './useCutTransport'
import { useMemo, useRef, useState } from 'react'
import { ArrowLeft, ChevronRight, Download, Film, LoaderCircle, Plus, Trash2, Upload } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ScrubField } from '@/components/ui/ScrubField'
import { useBoardStore } from '@/stores/board'
import { useEngineStore } from '@/stores/engine'
import { useT } from '@/stores/locale'
import { imageSrc } from '@/lib/imageUrl'
import { addFilesToBoard } from '@/lib/boardUpload'
import { visibleElements } from '@/lib/layers'
import { VIDEO_ASPECTS, videoCaps } from '@/lib/modelCaps'
import { findModel } from '@/lib/models'
import { opTitle, pickedOutput, VIDEO_CAMERAS, wouldCycle } from '@/lib/opNodes'
import { appendShot, videoSource } from '@/lib/videoEdits'
import type { readTimeline } from '@/lib/videoGraph'
import type { ClipEdit, Range } from '@/lib/timeline'
import type { CameraMove, CameraRate, CameraSpec } from '@/lib/film/camera'
import type { OpElement, OpInput } from '@/types/board'
import { DraftInput, DraftTextarea } from './DraftField'
import { ModelPicker } from './ModelPicker'

export type Track = 'clips' | 'cutaway' | 'soundtrack'
export type SourceMode = Track | 'replace' | 'new'
type Row = ReturnType<typeof readTimeline>['rows'][number]
const board = useBoardStore.getState
export const control = 'mt-1 block min-w-0 w-full rounded-lg border border-line bg-sheet px-2.5 py-2 text-[13px] font-normal leading-5 text-editor-text focus:border-mark outline-none'
const label = 'block min-w-0 text-xs font-medium text-mute'

export function SourcePanel({ mode, final, cancel, add }: {
  mode: SourceMode; final: OpElement; cancel: () => void; add: (source?: OpInput) => void
}) {
  const t = useT()
  const [text, setText] = useState('')
  const [image, setImage] = useState('')
  const [overlay, setOverlay] = useState(mode === 'cutaway')
  const [uploading, setUploading] = useState<File>()
  const busy = !!uploading
  const [query, setQuery] = useState('')
  const [generate, setGenerate] = useState(true)
  const [error, setError] = useState('')
  const file = useRef<HTMLInputElement>(null)
  const elements = useBoardStore(s => s.elements)
  const creating = mode === 'new'
  const { images, videos } = useMemo(() => {
    const visible = visibleElements(elements)
    const images = visible.filter(e => e.kind === 'image')
    const byId = new Map(elements.map(e => [e.id, e]))
    const ownResults = new Set(final.outputIds)
    const videos = visible.flatMap(e => {
      if (e.id === final.id || ownResults.has(e.id)) return []
      if (e.kind !== 'video' && !(e.kind === 'op' && (e.tool === 'generate_video' || e.tool === 'concat_video'))) return []
      const output = e.kind === 'video' ? e : byId.get(pickedOutput(e, id => byId.get(id)) ?? '')
      return [{
        id: e.id, name: e.kind === 'op' ? opTitle(e) : e.name || e.label || e.id,
        poster: output?.kind === 'video' ? output.posterUrl : undefined,
        detail: e.kind === 'op' ? t('节点') : e.duration ? e.duration.toFixed(1) + 's' : '',
      }]
    })
    return { images, videos }
  }, [elements, final, t])
  const matches = query.trim() ? videos.filter(v => v.name.toLowerCase().includes(query.trim().toLowerCase())) : videos
  const preview = image && images.find(e => e.id === image)
  const pending = uploading && elements.find(e => e.kind === 'pending' && e.taskId === 'upload' && e.name === uploading.name && e.status === 'running')
  function choose(id: string) {
    const source = videoSource(id, mode, final)
    if (!source) { setError(t('不能连接到自身或下游节点')); return }
    add(source)
  }
  async function upload(f?: File) {
    if (!f) return
    const session = board().session
    setError('')
    setUploading(f)
    try {
      const [id] = await addFilesToBoard([f])
      // The picker may have closed or switched tracks while the file was uploading.
      if (!file.current || session !== board().session) return
      if (!id) setError(t('上传失败'))
      else if (creating) setImage(id)
      else if (board().get(final.id) === final) choose(id)
    } catch {
      setError(t('上传失败'))
    } finally { setUploading(undefined) }
  }
  return <div className="space-y-3">
    <div className="flex items-center gap-2 font-semibold">
      <Button size="icon" variant="ghost" aria-label={t('返回')} onClick={cancel}><ArrowLeft /></Button>
      {t(creating ? '新增生成镜头' : mode === 'replace' ? '替换素材' : mode === 'soundtrack' ? '提取原声' : mode === 'cutaway' ? '画面覆盖' : '添加片段')}
    </div>
    <p className="text-xs leading-5 text-mute">{t(creating ? '添加节点不扣积分，运行时计费。' : mode === 'soundtrack' ? '只使用所选视频的声音。' :
      mode === 'cutaway' ? '只覆盖画面，保留主视频声音与字幕。' : '支持实拍视频和已有生成节点。')}</p>
    <input ref={file} hidden type="file" accept={creating ? 'image/*' : 'video/*'} onChange={e => { void upload(e.target.files?.[0]); e.target.value = '' }} />
    <Button className="w-full" variant="outline" disabled={busy} onClick={() => file.current?.click()}>
      {busy ? <><LoaderCircle className="animate-spin" />{t('上传中')}{pending?.kind === 'pending' && pending.progress ? ' ' + pending.progress + '%' : ''}</>
        : <><Upload />{t(creating ? '上传图片' : '上传视频')}</>}
    </Button>
    {error && <p role="alert" className="text-xs text-hot">{error}</p>}
    {creating ? <>
      {preview && <img className="h-24 w-full rounded-lg bg-panel object-contain" alt={preview.name || preview.label || ''}
        src={imageSrc(preview.url, 256)} />}
      <InspectorSelect label={t(generate ? '参考图' : '首帧')} value={image} disabled={busy}
        onChange={id => { setError(''); setImage(id) }}
        options={[['', '—'], ...images.map((e): [string, string] => [e.id, e.name || e.label || e.id])]} />
      <label className="flex items-center gap-2"><input type="checkbox" checked={generate} onChange={e => setGenerate(e.target.checked)} />{t('先生成关键帧')}</label>
      <label className={label}>{t('画面与动作')}
        <textarea aria-label={t('画面与动作')} rows={4} maxLength={1800} className={control} value={text} onChange={e => setText(e.target.value)} />
      </label>
      <label className="flex items-center gap-2"><input type="checkbox" checked={overlay} onChange={e => setOverlay(e.target.checked)} />{t('画面覆盖')}</label>
      <Button disabled={!text.trim() || busy || (!generate && !image && !!final.ugc)} className="w-full" onClick={() => {
        if (appendShot(final, text, image, overlay, t(overlay ? '画面覆盖' : '镜头'), generate)) add()
        else setError(t('不能连接到自身或下游节点'))
      }}><Plus />{t('添加镜头')}</Button>
    </> : <>
      {videos.length > 4 && <input type="search" className="cut-input" aria-label={t('搜索素材')} placeholder={t('搜索素材')}
        value={query} onChange={e => setQuery(e.target.value)} />}
      <div className="space-y-1.5">
        {matches.map(v => <button type="button" disabled={busy} key={v.id} title={v.name}
          className="flex w-full items-center gap-2 rounded-lg border border-line bg-sheet p-2 text-left text-xs hover:border-mark" onClick={() => choose(v.id)}>
          <span className="grid size-9 shrink-0 place-items-center overflow-hidden rounded bg-panel text-mute">
            {v.poster ? <img loading="lazy" decoding="async" src={imageSrc(v.poster, 128)} alt="" className="size-full object-cover" /> : <Film size={16} />}
          </span>
          <span className="min-w-0 flex-1 truncate">{v.name}</span>
          <span className="text-xs text-mute">{v.detail}</span>
          <ChevronRight size={14} />
        </button>)}
        {!matches.length && <p className="cut-insp-note">{t('没有匹配的素材')}</p>}
      </div>
    </>}
  </div>
}

export type InspectorTab = 'video' | 'audio' | 'subtitle' | 'layers'

function Numeric({ title, value, set, min = 0, max = 36000, unit = 's', className }: {
  title: string; value: number; set: (n: number) => void; min?: number; max?: number; unit?: string; className?: string
}) {
  return <label className={'cut-field ' + (className ?? '')}>
    <span className="cut-field-label">{title}</span>
    <span className="cut-input-wrap">
      <DraftInput type="number" aria-label={title} min={min} max={max} step="any" className="cut-input cut-num tabular-nums"
        onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur() }}
        value={String(+value.toFixed(3))} onCommit={v => {
          if (!v.trim()) return
          const n = Number(v)
          if (Number.isFinite(n)) set(Math.max(min, Math.min(max, n)))
        }} />
      {unit && <span className="cut-unit">{unit}</span>}
    </span>
  </label>
}

/** Artoday toggle for burned-in captions, main-track mute and generated audio. */
export function SwitchButton({ checked, onChange, label, disabled }: {
  checked: boolean; onChange: (next: boolean) => void; label: string; disabled?: boolean
}) {
  return <button type="button" role="switch" aria-checked={checked} aria-label={label} disabled={disabled}
    className={'cut-switch' + (checked ? ' on' : '')} onClick={() => onChange(!checked)}><i /></button>
}

const CAMERA_PRESETS: Array<[string, CameraRate]> = [
  ['push', { zoom: 0.04 }], ['pull', { zoom: -0.04 }],
  ['left', { pan: [-0.04, 0] }], ['right', { pan: [0.04, 0] }],
  ['up', { pan: [0, -0.04] }], ['down', { pan: [0, 0.04] }],
]
function cameraPresetOf(camera: CameraSpec | undefined): string {
  if (!camera) return ''
  if ('moves' in camera) return 'moves'
  const match = CAMERA_PRESETS.find(([, p]) => (p.zoom ?? 0) === (camera.zoom ?? 0) &&
    (p.pan?.[0] ?? 0) === (camera.pan?.[0] ?? 0) && (p.pan?.[1] ?? 0) === (camera.pan?.[1] ?? 0))
  return match ? match[0] : 'custom'
}
function CameraControl({ camera, edit, fps, length }: {
  camera?: CameraSpec; edit: (values: ClipEdit) => void; fps: number; length: number
}) {
  const t = useT()
  const rate = camera && !('moves' in camera) ? camera : undefined
  const [custom, setCustom] = useState<CameraRate>()
  const preset = rate && rate === custom ? 'custom' : cameraPresetOf(camera)
  const percent = (n: number | undefined) => +((n ?? 0) * 100).toFixed(2)
  const moves = camera && 'moves' in camera ? camera.moves : undefined
  const frames = Math.max(1, Math.round(length * fps))
  const last = moves?.at(-1)
  const addMove = () => {
    const from = last?.to ?? 0
    const scale = last?.scale[1] ?? 1
    const move: CameraMove = {
      from, to: Math.min(frames, from + Math.round(fps)), scale: [scale, scale > 1 ? 1 : 1.12],
      ...(last?.focus && { focus: last.focus }),
    }
    edit({ camera: { moves: [...(moves ?? []), move] } })
  }
  return <>
    <InspectorSelect label={t('镜头运动')} value={preset} onChange={v => {
      setCustom(v === 'custom' ? rate : undefined)
      if (!v) edit({ camera: undefined })
      else if (v === 'moves') { if (!moves) addMove() }
      else if (v === 'custom') { if (!rate) edit({ camera: { zoom: 0, pan: [0, 0] } }) }
      else edit({ camera: CAMERA_PRESETS.find(([key]) => key === v)?.[1] })
    }} options={[
      ['', t('无运镜')], ['push', t('缓慢推近')], ['pull', t('缓慢拉远')],
      ['left', t('向左移动')], ['right', t('向右移动')], ['up', t('向上移动')], ['down', t('向下移动')],
      ['custom', t('自定义运镜')], ['moves', t('关键帧运镜')],
    ]} />
    {rate && <>
      <Numeric title={t('缩放速度')} unit="%/s" min={-25} max={25} value={percent(rate.zoom)} set={v => edit({ camera: { ...rate, zoom: v / 100 } })} />
      <Numeric title={t('水平移动')} unit="%/s" min={-50} max={50} value={percent(rate.pan?.[0])} set={v => edit({ camera: { ...rate, pan: [v / 100, rate.pan?.[1] ?? 0] } })} />
      <Numeric title={t('垂直移动')} unit="%/s" min={-50} max={50} value={percent(rate.pan?.[1])} set={v => edit({ camera: { ...rate, pan: [rate.pan?.[0] ?? 0, v / 100] } })} />
    </>}
    {moves?.map((move, i) => {
      const patch = (values: Partial<CameraMove>) =>
        edit({ camera: { moves: moves.map((m, j) => i === j ? { ...m, ...values } : m) } })
      return <section key={i} className="cut-span2 cut-form-section">
        <div className="cut-sec-head">
          <h3>{t('关键帧运镜')} · {i + 1}</h3>
          <button type="button" className="cut-icon-btn danger" aria-label={t('删除运镜')}
            onClick={() => edit({ camera: moves.length === 1 ? undefined : { moves: moves.filter((_, j) => i !== j) } })}>
            <Trash2 size={13} />
          </button>
        </div>
        <div className="cut-form-grid">
          <Numeric title={t('开始')} value={move.from / fps} min={(moves[i - 1]?.to ?? 0) / fps}
            max={(Math.min(move.to, frames) - 1) / fps} set={v => patch({ from: Math.round(v * fps) })} />
          <Numeric title={t('结束')} value={move.to / fps} min={(move.from + 1) / fps}
            max={Math.min(moves[i + 1]?.from ?? frames, frames) / fps} set={v => patch({ to: Math.round(v * fps) })} />
          <ScrubField compact label={t('起始缩放')} min={100} max={400} suffix="%" value={percent(move.scale[0])}
            onChange={v => patch({ scale: [v / 100, move.scale[1]] })} />
          <ScrubField compact label={t('结束缩放')} min={100} max={400} suffix="%" value={percent(move.scale[1])}
            onChange={v => patch({ scale: [move.scale[0], v / 100] })} />
          <ScrubField compact label={t('焦点 X')} min={0} max={100} suffix="%" value={percent(move.focus?.[0] ?? .5)}
            onChange={v => patch({ focus: [v / 100, move.focus?.[1] ?? .5] })} />
          <ScrubField compact label={t('焦点 Y')} min={0} max={100} suffix="%" value={percent(move.focus?.[1] ?? .5)}
            onChange={v => patch({ focus: [move.focus?.[0] ?? .5, v / 100] })} />
          <InspectorSelect label={t('缓动')} value={move.ease ?? 'linear'}
            options={[['linear', t('匀速')], ['in', t('渐快')], ['out', t('渐缓')], ['in-out', t('缓入缓出')]]}
            onChange={v => patch({ ease: v as CameraMove['ease'] })} />
        </div>
      </section>
    })}
    {moves && <button className="cut-btn outline sm cut-span2" disabled={(last?.to ?? 0) >= frames} type="button" onClick={addMove}>
      <Plus size={13} />{t('添加运镜')}
    </button>}
  </>
}

const TONES: Array<[ClipEdit['look'] & string, string, string]> = [
  ['', '原色', '#caa37e'], ['warm', '暖色', '#e0b168'], ['cool', '冷色', '#8ba7b8'], ['mono', '黑白', '#8d918a'],
]

export function ClipInspector({ row, change, edit, start, length, open, update, tab = 'video', fps = 30, total, activeRange,
  captionStyle = 'clean', hideCaptions = false, onCaptionStyle, onHideCaptions, onExportSrt, hasSubtitles = false,
  mainMuted = false, onToggleMainMute }: {
  row: Row; change: (patch: Partial<OpInput>) => void; edit: (values: ClipEdit) => void
  start: number; length: number; open: (id: string) => void; update: (op: OpElement, values: OpElement['args']) => void
  tab?: InspectorTab
  fps?: number
  total?: number
  activeRange?: Range
  captionStyle?: string
  hideCaptions?: boolean
  onCaptionStyle?: (value: string) => void
  onHideCaptions?: (hidden: boolean) => void
  onExportSrt?: () => void
  hasSubtitles?: boolean
  mainMuted?: boolean
  onToggleMainMute?: (muted: boolean) => void
}) {
  const t = useT()
  const { clip, frame, link, edit: settings = {} } = row
  const models = useEngineStore(s => s.models)
  const main = link.port === 'clips'
  const audio = link.port === 'soundtrack'
  const generated = clip?.tool === 'generate_video' && clip
  const caps = videoCaps(findModel(models, clip?.args.model))
  const elements = useBoardStore(s => s.elements)
  const [error, setError] = useState('')
  const [expanded, setExpanded] = useState(false)

  if (tab === 'layers') return null

  if (tab === 'audio') return <div className="cut-form-stack">
    {!row.batch && <section className="cut-form-section">
      <div className="cut-sec-head"><h3>{t('音频')}</h3><span className="cut-meta">{main ? t('主轨片段') : audio ? t('提取原声') : t('画面覆盖')}</span></div>
      {(main || audio) ? <div className="cut-form-grid">
        <Numeric title={t('音量')} unit="%" max={200} value={(settings.gain ?? 1) * 100} set={v => edit({ gain: v / 100 })} />
        {main && <Numeric title={t('淡入淡出')} unit="s" max={Math.min(5, length / 2)} value={activeRange?.fade ?? settings.fade ?? 0} set={fade => edit({ fade })} />}
      </div> : <p className="cut-insp-note">{t('画面覆盖不占用主轨声音。')}</p>}
    </section>}
    {main && onToggleMainMute && <section className="cut-form-section">
      <div className="cut-toggle-row"><span><strong>{t('主轨静音')}</strong><em>{t('只关闭原视频的声音，不影响字幕')}</em></span>
        <SwitchButton checked={mainMuted} onChange={onToggleMainMute} label={t('主轨静音')} /></div>
    </section>}
    {generated && <section className="cut-form-section">
      <div className="cut-toggle-row"><span><strong>{t('生成音频')}</strong><em>{t('生成视频时同时生成口播或环境声')}</em></span>
        <SwitchButton checked={!!clip.args.generate_audio} onChange={next => update(clip, { generate_audio: next })} label={t('生成音频')} /></div>
    </section>}
    {!main && !audio && !generated && <p className="cut-insp-note">{t('这个片段没有独立的音频轨道。')}</p>}
  </div>

  if (tab === 'subtitle') return <div className="cut-form-stack">
    {main && !row.batch ? <>
      <section className="cut-form-section">
        <div className="cut-sec-head"><h3>{t('字幕')}</h3><span className="cut-meta">{t('最多 500 字')}</span></div>
        <DraftTextarea className="cut-input cut-textarea" aria-label={t('字幕')} placeholder={t('无字幕')} rows={3} maxLength={500}
          value={link.subtitle ?? ''} onCommit={subtitle => change({ subtitle })} />
      </section>
      <section className="cut-form-section">
        <div className="cut-sec-head"><h3>{t('字幕样式')}</h3><span className="cut-meta">{t('全片')}</span></div>
        <div className="cut-field">
          <FilmSelect label={t('字幕样式')} className="cut-input" value={captionStyle} onChange={v => onCaptionStyle?.(v)}
            options={[['clean', t('简洁白字')], ['highlight', t('关键词高亮')], ['pill', t('胶囊逐词')], ['typewriter', t('打字机')]]} />
        </div>
        <div className="cut-toggle-row"><span><strong>{t('烧录字幕')}</strong><em>{t('拼接时将对白写入画面。')}</em></span>
          <SwitchButton checked={!hideCaptions} onChange={next => onHideCaptions?.(!next)} label={t('烧录字幕')} /></div>
        {onExportSrt && <button type="button" className="cut-btn outline sm cut-wide-btn" disabled={!hasSubtitles} onClick={onExportSrt}>
          <Download size={14} />{t('导出字幕')} · SRT
        </button>}
      </section>
    </> : <p className="cut-insp-note">{t('字幕只对主轨片段生效')}{row.batch ? ' · ' + t('批量片段请逐个编辑') : ''}</p>}
  </div>

  // Actual placement includes legacy cutaways whose speed and in-point are implicit.
  // Keep both stable on the first manual edit and never ask the decoder for missing frames.
  const duration = row.duration
  const from = activeRange?.from ?? settings.trimIn ?? 0
  const rate = activeRange?.rate ?? settings.rate ?? 1
  const end = settings.sourceEnd ?? duration - (settings.trimOut ?? 0)
  const available = (end - from) / rate
  const room = total == null ? Infinity : total - start
  const placement = main ? {} : { at: start, length, rate, trimIn: from }
  const rates = [...new Set([.25, .5, .75, 1, 1.25, 1.5, 2, 3, 4, rate])].sort((a, b) => a - b)
  // Leave a small margin to protect the 50 ms timeline minimum after FP subtraction.
  const minSource = .05 * rate + 1e-9
  function timing(values: ClipEdit) {
    if (main || !activeRange) return edit(values)
    const next = { ...placement, ...values }
    const remaining = (values.trimOut == null ? end : duration - values.trimOut) - (next.trimIn ?? from)
    next.length = Math.min(next.length ?? length, remaining / (next.rate ?? rate))
    edit(next)
  }

  return <div className="cut-form-stack">
    {frame?.tool === 'storyboard' && <section className="cut-form-section cut-storyboard">
      <div className="cut-sec-head"><h3>{t('分镜脚本')}</h3></div>
      <div className="cut-form-grid">
        <label className="cut-field cut-span2"><span className="cut-field-label">{t('分镜脚本')}</span>
          <DraftTextarea className="cut-input cut-textarea" rows={3} value={frame.args.brief ?? ''} onCommit={brief => update(frame, { brief })} />
        </label>
        <div className="cut-field"><span className="cut-field-label">{t('镜头数')}</span>
          <FilmSelect label={t('镜头数')} className="cut-input" value={String(frame.args.shots ?? 2)} onChange={v => update(frame, { shots: Number(v) })}
            options={[2, 3, 4, 5, 6].map(n => [String(n), String(n)])} />
        </div>
      </div>
    </section>}
    {!row.batch && <section className="cut-form-section">
      <div className="cut-sec-head"><h3>{t('画面')}</h3><span className="cut-meta">{t('成片')} {cutClock(start)} – {cutClock(start + length)}</span></div>
      <div className="cut-form-grid">
        {!main && <>
          <Numeric title={t('开始时间')} value={settings.at ?? start} max={total == null ? undefined : Math.max(0, total - length)}
            set={at => timing({ at, length: settings.length ?? length })} />
          <Numeric title={t('时长')} min={.05} max={Math.min(room, available)} value={settings.length ?? length}
            set={n => timing({ at: settings.at ?? start, length: n })} />
        </>}
        <Numeric title={t('裁掉开头')} value={from} max={Math.max(0, Math.min(duration, end) - minSource)}
          set={trimIn => timing({ trimIn })} />
        <Numeric title={t('裁掉结尾')} value={Math.max(0, duration - end)} max={Math.max(0, duration - from - minSource)}
          set={trimOut => timing({ trimOut })} />
        <InspectorSelect label={t('播放速度')} value={String(rate)} onChange={v => timing({ rate: Number(v) })}
          options={rates.map(r => [String(r), +r.toFixed(3) + '×', (end - from) / r < .05])} />
        {main && <CameraControl camera={settings.camera} edit={edit} fps={fps} length={length} />}
        {!audio && <div className="cut-field cut-span2"><span className="cut-field-label">{t('色调')}</span>
          <div className="cut-tone-pick" role="group" aria-label={t('色调')}>
            {TONES.map(([value, name, color]) => <button key={value || 'native'} type="button" aria-pressed={(settings.look || '') === value}
              className={(settings.look || '') === value ? 'on' : ''} onClick={() => edit({ look: value as ClipEdit['look'] })}>
              <i style={{ background: color }} />{t(name)}
            </button>)}
          </div>
        </div>}
      </div>
    </section>}
    {clip?.tool === 'concat_video' && <Button className="cut-wide-btn" variant="outline" onClick={() => open(clip.id)}>{t('进入子流程')}<ChevronRight /></Button>}
    {generated && <details className="cut-gen" open={expanded} onToggle={e => setExpanded(e.currentTarget.open)}>
      <summary><span>{t('生成参数')}</span><span className="cut-gen-meta">{t('生成视频')} · {String(clip.args.duration ?? 5)}s</span><ChevronRight size={14} className="cut-gen-chev" /></summary>
      {expanded && <div className="cut-gen-body cut-form-grid">
        <div className="cut-field"><span className="cut-field-label">{t('时长')}</span>
          <FilmSelect label={t('时长')} className="cut-input" value={String(clip.args.duration ?? 5)} onChange={duration => update(clip, {
            duration,
            ...(clip.ugcRole ? { prompt: String(clip.args.prompt || '').replace('One continuous eight-second phone take', 'One continuous phone take') } : {}),
          })} options={caps.durations.map(n => [String(n), n + 's'])} />
        </div>
        <div className="cut-field cut-model-cell"><span className="cut-field-label">{t('视频模型')}</span>
          <ModelPicker modalities={['video']} value={clip.args.model ? [clip.args.model] : []} seconds={Number(clip.args.duration)} resolution={clip.args.resolution}
            fieldLabel={t('视频模型')} onChange={v => {
              const { durations, resolutions } = videoCaps(findModel(models, v[0]))
              const seconds = Number(clip.args.duration ?? 5)
              const nearest = durations.reduce((a, b) => Math.abs(seconds - a) <= Math.abs(seconds - b) ? a : b)
              update(clip, {
                model: v[0] || '', duration: String(nearest),
                resolution: resolutions.includes(clip.args.resolution) ? clip.args.resolution : resolutions[0],
              })
            }} />
        </div>
        <div className="cut-field"><span className="cut-field-label">{t('运镜')}</span>
          <FilmSelect label={t('运镜')} className="cut-input" value={clip.args.camera} onChange={v => update(clip, { camera: v })}
            options={VIDEO_CAMERAS.map(c => [c.value, t(c.label)])} />
        </div>
        <div className="cut-field"><span className="cut-field-label">{t('分辨率')}</span>
          <FilmSelect label={t('分辨率')} className="cut-input" value={clip.args.resolution} onChange={v => update(clip, { resolution: v })}
            options={caps.resolutions.map(r => [r, r])} />
        </div>
        <div className="cut-field"><span className="cut-field-label">{t('画幅比例')}</span>
          <FilmSelect label={t('画幅比例')} className="cut-input" value={clip.args.aspect_ratio} onChange={v => update(clip, { aspect_ratio: v })}
            options={VIDEO_ASPECTS.map(r => [r, r])} />
        </div>
        <div className="cut-field"><span className="cut-field-label">{t('生成音频')}</span>
          <div className="cut-inline-switch"><SwitchButton checked={!!clip.args.generate_audio} onChange={next => update(clip, { generate_audio: next })} label={t('生成音频')} /></div>
        </div>
        <label className="cut-field cut-span2"><span className="cut-field-label">{t('视频提示词')}</span>
          <DraftTextarea aria-label={t('视频提示词')} className="cut-input cut-textarea" rows={4} value={clip.args.prompt ?? ''} onCommit={prompt => update(clip, { prompt })} />
        </label>
        <div className="cut-field cut-span2"><span className="cut-field-label">{t('首帧')}</span>
          <FilmSelect label={t('首帧')} className="cut-input" value={row.first?.fromOp || row.first?.elementId || ''} onChange={id => {
            if (wouldCycle(clip.id, id, board().elements)) { setError(t('不能连接到自身或下游节点')); return }
            setError('')
            const source = board().get(id)
            const inputs = clip.inputs.filter(i => i.port !== 'first')
            if (id) inputs.push({ port: 'first', elementId: source?.kind === 'op' ? '' : id, fromOp: source?.kind === 'op' ? id : undefined })
            board().updateElement(clip.id, { inputs, reviewedFrameId: undefined }, { history: true })
          }} options={[
            ...(!clip.ugcRole ? [['', '—'] as [string, string]] : []),
            ...visibleElements(elements).filter(e => e.kind === 'image' || (e.kind === 'op' && (e.tool === 'generate_image' || e.id === frame?.id)))
              .map((e): [string, string] => [e.id, e.kind === 'op' ? opTitle(e) : e.name || e.label || e.id]),
          ]} />
        </div>
        {error && <p role="alert" className="cut-insp-error cut-span2">{error}</p>}
        {frame?.tool === 'generate_image' && <label className="cut-field cut-span2"><span className="cut-field-label">{t('关键帧提示词')}</span>
          <DraftTextarea aria-label={t('关键帧提示词')} className="cut-input cut-textarea" rows={4} value={frame.args.prompt ?? ''} onCommit={prompt => update(frame, { prompt })} />
        </label>}
      </div>}
    </details>}
  </div>
}
