import { FilmSelect } from './FilmSelect'
import { TalentBoardButton } from './TalentBoardButton'
import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeft, Check, ChevronRight, ImagePlus, LoaderCircle, Smartphone, Sparkles, Upload, UserRound, Workflow, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Switch } from '@/components/ui/switch'
import { addFilesToBoard } from '@/lib/boardUpload'
import { costLabel, estimateTool, type Cost } from '@/lib/cost'
import { nodeDefaults } from '@/lib/creationDefaults'
import { imageSrc } from '@/lib/imageUrl'
import { visibleElements } from '@/lib/layers'
import { imageCaps, videoCaps, VIDEO_DURATIONS } from '@/lib/modelCaps'
import { billableUsd, findModel, type ModelOption } from '@/lib/models'
import { OP_BY_TOOL } from '@/lib/opNodes'
import { studioActions } from '@/lib/studioActions'
import { completeUgc, isUgc, newUgc, readUgcLines, speechSeconds, ugcInstruction, ugcRecipe, ugcShots, type UgcDraft } from '@/lib/ugcVideo'
import { useBoardStore } from '@/stores/board'
import { useEngineStore } from '@/stores/engine'
import { currentLocale, useT } from '@/stores/locale'
import { useStudioStore } from '@/stores/studio'
import type { ImageElement } from '@/types/board'
import { ModelPicker } from './ModelPicker'

const field = 'mt-1.5 block w-full rounded-lg border border-line bg-sheet px-3 py-2 text-[13px] font-normal leading-5 placeholder:text-faint focus:border-mark outline-none'
function useCatalogReady() {
  // Both editor and review need to reprice when the async catalog or default route changes.
  const models = useEngineStore(s => s.models)
  const ready = useEngineStore(s => s.loaded && !s.loading)
  return ready && models.length > 0
}

const sum = (costs: Cost[]) => costs.reduce((total, c) => ({
  calls: total.calls + c.calls, usd: total.usd + billableUsd(c.usd),
}), { calls: 0, usd: 0 })

function fresh(): UgcDraft {
  const prefs = useStudioStore.getState().prefs
  const models = useEngineStore.getState().models
  const veo = models.find(m => m.modality === 'video' && /veo[-.]?3\.1/i.test(m.id) && m.requiresImage)
  return {
    ...newUgc(),
    imageModel: String(nodeDefaults(OP_BY_TOOL.generate_image, prefs).model || ''),
    videoModel: veo?.code || String(nodeDefaults(OP_BY_TOOL.generate_video, prefs).model || ''),
  }
}

function initialState() {
  const board = useBoardStore.getState()
  const selected = board.selectedIds.map(board.get)
  const images = selected.flatMap(el => el?.kind === 'image' ? [el.id] : [])
  const key = board.draftScope && 'artoday.ugc.v1.' + board.draftScope
  let draft = fresh()
  let refs = ['', '']
  try {
    const saved = key && JSON.parse(sessionStorage.getItem(key) || 'null')
    if (saved && isUgc(saved.draft) && Array.isArray(saved.refs) && saved.refs.length === 2 && saved.refs.every((id: unknown) => typeof id === 'string')) {
      draft = saved.draft
      refs = saved.refs.slice(0, 2)
    }
  } catch { /* The board still contains completed briefs when browser storage is disabled. */ }
  if (images.length && !images.every(id => refs.includes(id))) refs = [images[0], images[1] || '']
  return { key, draft, refs: refs.map(id => board.get(id)?.kind === 'image' ? id : '') }
}

export function UgcEditor({ back, created }: { back: () => void; created: (id: string) => void }) {
  const t = useT()
  const [initial] = useState(initialState)
  const [draft, setDraft] = useState(initial.draft)
  const [refs, setRefs] = useState(initial.refs)
  useEffect(() => {
    if (!initial.key) return
    try { sessionStorage.setItem(initial.key, JSON.stringify({ draft, refs })) } catch { /* Optional draft cache. */ }
  }, [initial.key, draft, refs])
  return <DialogContent className="native flex max-h-[92dvh] max-w-[1010px] flex-col gap-0 overflow-hidden bg-sheet! p-0 text-[13px]">
    <header className="flex shrink-0 flex-wrap items-center gap-3 border-b border-line py-4 pl-5 pr-14">
      <Button size="icon" variant="ghost" aria-label={t('返回')} onClick={back}><ArrowLeft /></Button>
      <span className="grid size-10 place-items-center rounded-xl bg-onyx text-lime"><Smartphone size={21} /></span>
      <div className="mr-auto min-w-0">
        <DialogTitle className="text-base">{t('UGC 商品视频')}</DialogTitle>
        <DialogDescription className="text-xs text-mute">{draft.ratio || '9:16'} · {draft.lines.length} × {draft.seconds || 8}s · {draft.lines.length * (draft.seconds || 8)}s</DialogDescription>
      </div>
    </header>
    <Editor draft={draft} patch={next => setDraft(d => ({ ...d, ...next }))} refs={refs} setRefs={setRefs} created={created} />
  </DialogContent>
}

function Images({ refs, change }: { refs: string[]; change: (ids: string[]) => void }) {
  const t = useT()
  const [role, setRole] = useState(0)
  const [uploading, setUploading] = useState(false)
  const file = useRef<HTMLInputElement>(null)
  const elements = useBoardStore(s => s.elements)
  const images = useMemo(() => visibleElements(elements).filter((e): e is ImageElement => e.kind === 'image'), [elements])
  const labels = [t('商品原图'), t('出镜人参考图')]
  function assign(id: string) {
    const next = refs.map((r, i) => i === role ? id : id === r ? refs[role] : r)
    change(next)
    if (id && !next[1 - role]) setRole(1 - role)
  }
  async function upload(image?: File) {
    if (!image) return
    setUploading(true)
    try {
      const [id] = await addFilesToBoard([image])
      if (id && useBoardStore.getState().get(id)?.kind === 'image') assign(id)
    } finally { setUploading(false) }
  }

  return <div>
    <div className="grid grid-cols-2 gap-2.5">
      {labels.map((label, i) => {
        const img = images.find(el => el.id === refs[i])
        return <div key={i} className="relative">
          <button type="button" disabled={uploading} onClick={() => setRole(i)} aria-pressed={role === i}
            className="flex w-full flex-col items-center gap-2 rounded-xl border border-line bg-sheet p-2 transition hover:border-mark/60 aria-pressed:border-mark aria-pressed:ring-2 aria-pressed:ring-mark/10">
            {img ? <img className="h-[92px] w-full rounded-md bg-panel object-contain" src={imageSrc(img.url, 256, img.remoteUrl)} alt={label} />
              : <span className="grid h-[92px] w-full place-items-center rounded-md border border-dashed border-line bg-panel text-mute">
                {i ? <UserRound size={24} /> : <ImagePlus size={24} />}
              </span>}
            <span className="text-xs font-medium">{label}{!i && ' *'}</span>
          </button>
          {img && <button type="button" className="absolute right-3 top-3 rounded-full border border-line bg-sheet p-1" aria-label={t('移除') + ' ' + label}
            onClick={() => { change(refs.map((s, j) => j === i ? '' : s)); setRole(i) }}><X size={13} /></button>}
        </div>
      })}
    </div>
    <div className="mt-2 flex items-center gap-1.5">
      <input hidden type="file" accept="image/*" ref={file} onChange={e => { void upload(e.target.files?.[0]); e.target.value = '' }} />
      <Button variant="outline" size="sm" disabled={uploading} title={labels[role]} onClick={() => file.current?.click()}>
        {uploading ? <LoaderCircle className="animate-spin" /> : <Upload />}{t('上传')}
      </Button>
      {/* Use a front view from the talent library for the presenter. */}
      <TalentBoardButton size="sm" disabled={uploading} views={['front']} onAdded={ids => {
        const next = [refs[0] ?? '', ids[0]]
        change(next)
        setRole(next[0] ? 1 : 0)
      }} />
      <div className="flex min-w-0 gap-1.5 overflow-x-auto p-1">
        {images.map(img => <button type="button" key={img.id} disabled={uploading} aria-pressed={refs[role] === img.id} onClick={() => assign(img.id)}
          className="size-10 shrink-0 overflow-hidden rounded-md border border-line aria-pressed:ring-2 aria-pressed:ring-mark">
          <img className="size-full object-cover" loading="lazy" src={imageSrc(img.url, 128, img.remoteUrl)} alt={img.name || img.label || labels[role]} />
        </button>)}
      </div>
    </div>
    <p className="mt-1 text-xs leading-5 text-mute">{t('先选上方位置，再上传或点选画布图片。出镜人可选，请使用已获授权的成人照片。')}</p>
  </div>
}
function Editor({ draft, patch, refs, setRefs, created }: {
  draft: UgcDraft; patch: (values: Partial<UgcDraft>) => void; refs: string[]
  setRefs: (ids: string[]) => void; created: (id: string) => void
}) {
  const t = useT()
  const priced = useCatalogReady()
  const price = (c: Cost) => priced ? costLabel(c) : t('待估价')
  const [writing, setWriting] = useState(false)
  const [suggestion, setSuggestion] = useState<UgcDraft['lines']>()
  const [error, setError] = useState('')
  const models = useEngineStore(s => s.models)
  const board = useBoardStore.getState()
  const missing = !refs[0] || refs.some(id => id && board.get(id)?.kind !== 'image')
  const selected = (code: string, modality: ModelOption['modality']) => findModel(models, code)
    ?? models.find(m => m.modality === modality && m.isDefault)
  const image = selected(draft.imageModel, 'image')
  const video = selected(draft.videoModel, 'video')
  const sizes = imageCaps(image).resolutions
  const imageSize = sizes.includes('2K') ? '2K' : sizes[0]
  const resolutions = videoCaps(video).resolutions.filter(r => !video?.pricing?.second || !Object.keys(video.pricing.second).length || video.pricing.second[r] != null)
  const resolution = resolutions.includes(draft.resolution) ? draft.resolution : resolutions[0] ?? '720p'
  const seconds = draft.seconds ?? 8
  const ratio = draft.ratio ?? '9:16'
  const count = draft.lines.length
  const supportsPair = (m: ModelOption) => m.maxRefs >= 2 && imageCaps(m).aspects.includes(ratio)
  const invalidModel = (image && !supportsPair(image)) || (draft.imageModel && !findModel(models, draft.imageModel))
    || (draft.videoModel && !findModel(models, draft.videoModel))
  const n = count + Number(draft.insert)
  const stills = sum(Array.from({ length: n }, (_, i) => i === count || (!i && !refs[1]) ? 1 : 2).map(count =>
    estimateTool('generate_image', { resolution: imageSize, model: draft.imageModel, reference_images: Array(count) })))
  const videos = sum(Array.from({ length: n }, () => estimateTool('generate_video', { duration: seconds, resolution, model: draft.videoModel })))
  const textArgs = nodeDefaults(OP_BY_TOOL.generate_text, useStudioStore.getState().prefs)
  const hints = [
    '每次出门，杯子放进包里都占地方？',
    '看，手柄往里一折，就能贴住杯身。',
    '先量一下包侧袋的宽度，再选合适的杯子。',
  ]

  async function write() {
    if (writing || board.teamRole === 'viewer') return
    setWriting(true)
    setSuggestion(undefined)
    setError('')
    try {
      const id = studioActions.createOp('generate_text', { select: false })
      const op = board.get(id)
      if (!id || op?.kind !== 'op') throw new Error()
      board.updateElement(id, {
        name: t('起草口播'), args: { ...op.args, style: 'ugc', instruction: ugcInstruction(draft, currentLocale()) },
      }, { history: false })
      const ok = await useStudioStore.getState().runOp(id)
      if (useBoardStore.getState().session !== board.session) return
      const writer = board.get(id)
      const result = writer?.kind === 'op' && board.get(writer.lastRun?.[0] ?? writer.outputIds.at(-1))
      const lines = ok && result && result.kind === 'text' && readUgcLines(result.text, count)
      if (!lines) throw new Error()
      setSuggestion(lines)
    } catch {
      setError(t('口播段数不符，请检查文本节点。'))
    } finally { setWriting(false) }
  }

  function add() {
    if (missing || !completeUgc(draft) || invalidModel || board.teamRole === 'viewer') return
    const recipe = ugcRecipe({ ...draft, imageSize, resolution }, !!refs[1], t)
    const ids = studioActions.applyRecipe(recipe, {
      inputIds: refs.filter(Boolean), slotIds: { product: refs[0], presenter: refs[1] },
    })
    const id = ids.at(-1)
    if (id) created(id)
  }

  return <>
    <div className="grid min-h-0 grid-cols-1 overflow-y-auto md:grid-cols-[38%_minmax(0,1fr)]">
      <div className="min-w-0 space-y-4 border-line bg-panel/60 p-5 md:border-r">
        <Images refs={refs} change={setRefs} />
        <label className="block font-semibold">{t('商品与识别特征')} *
          <input className={field} value={draft.product} maxLength={90} placeholder={t('雾蓝色折叠手柄杯，白色杯盖')}
            onChange={e => patch({ product: e.target.value })} />
        </label>
        <label className="block font-semibold">{t('演示一个真实动作')} *
          <textarea className={field} rows={2} value={draft.demo} maxLength={260} placeholder={t('单手把手柄向内折到杯身旁，停住给镜头看')}
            onChange={e => patch({ demo: e.target.value })} />
        </label>
        <label className="block font-semibold">{t('受众、场景和声线')}
          <textarea className={field} rows={2} value={draft.direction} maxLength={400} placeholder={t('通勤族，窗边木桌，浅色衬衫，平静自然的说话声')}
            onChange={e => patch({ direction: e.target.value })} />
        </label>
      </div>
      <div className="min-w-0 space-y-3.5 p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold">{t('生成口播')}</h3>
          <Button variant="outline" size="sm" disabled={!priced || writing || !draft.product.trim() || !draft.demo.trim()} onClick={write}>
            {writing ? <LoaderCircle className="animate-spin" /> : <Sparkles />}{t('起草口播')} · {price(estimateTool('generate_text', textArgs))}
          </Button>
        </div>
        {error && <p role="alert" className="text-hot">{error}</p>}
        {suggestion && <div className="space-y-1 rounded-lg border border-mark/25 bg-mark/5 p-3 leading-5">
          {suggestion.map((s, i) => <p key={i}>{s}</p>)}
          <div className="flex justify-end gap-2 pt-1">
            <Button size="sm" variant="ghost" onClick={() => setSuggestion(undefined)}>{t('取消')}</Button>
            <Button size="sm" onClick={() => { patch({ lines: suggestion }); setSuggestion(undefined) }}>{t('采用')}</Button>
          </div>
        </div>}
        <div className="grid grid-cols-3 gap-2">
          <label>{t('镜头数')}
            <FilmSelect label={t('镜头数')} disabled={writing} className="mt-1.5" value={String(count)}
              options={Array.from({ length: 11 }, (_, i) => [String(i + 2), String(i + 2)])}
              onChange={v => {
                const size = Number(v)
                const lines = draft.lines.slice(0, size)
                while (lines.length < size) lines.push('')
                setSuggestion(undefined)
                patch({ lines })
              }} />
          </label>
          <label>{t('时长')}
            <FilmSelect label={t('时长')} disabled={writing} className="mt-1.5" value={String(seconds)}
              onChange={v => patch({ seconds: Number(v) })} options={VIDEO_DURATIONS.map(n => [String(n), n + 's'])} />
          </label>
          <label>{t('画幅比例')}
            <FilmSelect label={t('画幅比例')} className="mt-1.5" value={ratio} onChange={ratio => patch({ ratio })}
              options={['9:16', '16:9', '1:1', '3:4'].map(r => [r, r])} />
          </label>
        </div>
        {draft.lines.map((line, i) => {
          const caption = i >= 2 && i < count - 1 ? t('补充说明') + ' ' + (i - 1) : t(ugcShots[Math.min(i, 2)])
          const length = speechSeconds(line)
          return <label key={i} className="block">
            <span className="flex items-center gap-2 font-medium">
              <span className="rounded bg-onyx px-1.5 py-0.5 font-mono text-[11px] text-lime">{i * seconds}–{(i + 1) * seconds}s</span>
              {caption}
              {length > 0 && <span className={'ml-auto text-xs ' + (length >= seconds ? 'text-hot' : 'text-mute')}>
                ≈ {length}s {length >= seconds && t('建议缩短')}
              </span>}
            </span>
            <input className={field} value={line} maxLength={160} aria-label={caption} placeholder={i >= 2 && i < count - 1 ? caption : t(hints[Math.min(i, 2)])}
              onChange={e => {
                const lines = [...draft.lines] as UgcDraft['lines']
                lines[i] = e.target.value
                patch({ lines })
              }} />
          </label>
        })}
        <div className="space-y-2.5 border-y border-line py-3.5">
          <div className="flex flex-wrap gap-x-5 gap-y-3">
            {(['audio', 'subtitles', 'insert'] as const).map((key, i) =>
              <Switch key={key} className="text-xs font-medium" label={t(['生成口播', '逐镜字幕', '商品特写'][i])}
                  checked={draft[key]} onChange={v => patch({ [key]: v, ...(!v && key === 'audio' ? { subtitles: true } : {}) })}
                  disabled={key === 'subtitles' && !draft.audio} />)}
          </div>
          <p className="text-xs leading-5 text-mute">{draft.insert ? t('只覆盖画面，保留主视频声音与字幕。') + ' ' + seconds * 1.25 + '–' + seconds * 1.75 + 's' : t('开启商品特写会额外生成一张图和一段视频。')}</p>
        </div>
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,270px),1fr))] gap-3">
          <div className="min-w-0 space-y-2">
            <p className="flex flex-wrap justify-between gap-1 text-xs font-medium">{t('关键帧')} × {n} · {imageSize}<span>{price(stills)}</span></p>
            <ModelPicker modalities={['image']} value={draft.imageModel ? [draft.imageModel] : []} resolution={imageSize}
              references={2} filter={supportsPair} onChange={v => patch({ imageModel: v[0] || '' })} fieldLabel={t('关键帧')} side="top" />
          </div>
          <div className="min-w-0 space-y-2">
            <p className="flex flex-wrap justify-between gap-1 text-xs font-medium">{t('视频')} × {n} · {seconds}s<span>{price(videos)}</span></p>
            <div className="flex items-center gap-1.5">
              <ModelPicker modalities={['video']} value={draft.videoModel ? [draft.videoModel] : []} seconds={seconds} resolution={resolution}
                onChange={v => patch({ videoModel: v[0] || '' })} filter={m => !/text-to-video/i.test(m.id)} fieldLabel={t('视频模型')} side="top" />
              <FilmSelect label={t('分辨率')} className="w-24 shrink-0" value={resolution} onChange={resolution => patch({ resolution })}
                options={(resolutions.length ? resolutions : [resolution]).map(r => [r, r])} />
            </div>
          </div>
        </div>
        {invalidModel && <p role="alert" className="text-hot">{t('请重新选择可用模型，生图需要支持两张参考图。')}</p>}
        <p className="text-xs leading-5 text-mute">{t('口播需原生音频，建议先试听第一镜。')}</p>
      </div>
    </div>
    <footer className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-line px-5 py-3">
      <div><strong>{t('全片预估')} {price(sum([stills, videos]))}</strong>
        <p className="mt-0.5 text-xs text-mute">{t('添加节点不扣积分，运行时计费。')} {t('起草口播单独计费。')}</p>
      </div>
      <Button disabled={writing || missing || !completeUgc(draft) || !!invalidModel} onClick={add}><Workflow />{t('添加到画布')}<ChevronRight /></Button>
    </footer>
  </>
}
export function FramingGuide({ index }: { index: number }) {
  const t = useT()
  const product = index === 3
  const zoom = index === 1 ? 1.17 : 1
  return <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-gradient-to-b from-sheet to-panel">
    <svg aria-hidden viewBox="0 0 126 196" className="max-h-[72%] w-[60%] text-mark">
      <rect width="126" height="196" rx="8" fill="currentColor" opacity=".04" />
      <path d="M42 0V196 M84 0V196 M0 65H126 M0 131H126" stroke="currentColor" opacity=".15" strokeDasharray="3 3" />
      <path d="M8 20V8H20 M106 8H118V20 M118 176V188H106 M20 188H8V176" fill="none" stroke="currentColor" strokeWidth="1.6" opacity=".6" />
      {!product && <g transform={'translate(' + (index === 2 ? 20 : 0) + ' 0) scale(' + zoom + ')'} stroke="currentColor" strokeWidth="1.4" fill="currentColor" fillOpacity=".07">
        <ellipse cx="50" cy="62" rx="21" ry="27" />
        <path d="M15 147L19 117Q20 104 36 100Q50 112 64 100Q81 103 82 117L86 147Z" />
      </g>}
      <g transform={product ? 'translate(35 52) scale(2.1)' : index === 2 ? 'translate(28 105)' : 'translate(82 80) rotate(8)'} stroke="currentColor" strokeLinejoin="round">
        <path d="M0 7L13 0L26 7V38L13 45L0 38Z" fill="var(--color-lime)" />
        <path d="M0 7L13 14L26 7 M13 14V45" fill="none" />
      </g>
      <path d="M34 166H92 M43 172H83" stroke="currentColor" strokeWidth="3" opacity=".3" />
    </svg>
    <span className="text-xs text-mute">{t('构图示意')}</span>
  </div>
}
