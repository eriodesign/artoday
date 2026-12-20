import { ScrubField } from '@/components/ui/ScrubField'
import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { ArrowDown, ArrowUp, Bold, Check, Copy, Eye, EyeOff, FlipHorizontal2, FlipVertical2, ImagePlus, Layers, Lasso,
  LoaderCircle, Lock, LockOpen, Redo2, Scan, Sparkles, Trash2, Type, Undo2 } from 'lucide-react'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { useT } from '@/stores/locale'
import { useBoardStore } from '@/stores/board'
import { useEngineStore } from '@/stores/engine'
import { useStudioStore } from '@/stores/studio'
import { useStudioUi } from '@/stores/studioUi'
import { costLabel, estimateTool } from '@/lib/cost'
import { bananaEditModel } from '@/lib/marketKit'
import { imageSrc } from '@/lib/imageUrl'
import { composeLayers, FONT_LABELS, layerName, textStyleOf } from '@/lib/layers'
import { openLayerDocument, resizeLayer, textLayer, type ArtLayer, type LayerDocument, type LayerSelection, type SelectionMode } from '@/lib/layerStack'
import { cutLayer } from '@/lib/layerPixels'
import { downloadBlob, loadImageSize, uploadFile } from '@/lib/media'
import type { Rect } from '@/lib/boardLayout'
import type { ImageElement, TextFont, TextStyle } from '@/types/board'
import { LayerStage } from './LayerStage'
import { ModelPicker } from './ModelPicker'
import './LayerEditor.css'

const board = useBoardStore.getState
function displayLayer(el: ArtLayer, t: (key: string) => string) {
  if (el.kind === 'image' && ((!el.name && !el.label) || (el.meta?.op === 'split' && ['背景', '主体'].includes(el.name || '')))) return t(layerName(el))
  return layerName(el)
}
const dismiss = () => useStudioUi.setState({ layerIds: null })

export function LayerEditor() {
  const ids = useStudioUi(s => s.layerIds)
  const session = useBoardStore(s => s.session)
  return ids?.length ? <Workspace key={session + ids.join()} ids={ids} /> : null
}

function Workspace({ ids }: { ids: string[] }) {
  const [doc] = useState(() => openLayerDocument(ids, board().elements, board().newId))
  useEffect(() => { if (!doc) dismiss() }, [doc])
  return doc ? <Editor doc={doc} initial={ids[0]} /> : null
}

type Snapshot = { layers: ArtLayer[]; current: string }
function Editor({ doc, initial }: { doc: LayerDocument; initial: string }) {
  const t = useT()
  const { frame, source } = doc
  const [view, setView] = useState<Snapshot>({ layers: doc.layers, current: doc.layers.find(el => el.id === initial)?.id ?? doc.layers.at(-1)!.id })
  const { current, layers } = view
  const active = layers.find(el => el.id === current)!
  const index = layers.indexOf(active)
  const past = useRef<Snapshot[]>([])
  const future = useRef<Snapshot[]>([])
  const group = useRef({ key: '', time: 0 })
  const local = useRef(new Map<string, Blob>())
  const file = useRef<HTMLInputElement>(null)
  const replace = useRef(false)
  const [cutting, setCutting] = useState<SelectionMode | null>(null)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [confirm, setConfirm] = useState(false)
  const dirty = layers !== doc.layers
  const [session] = useState(board().session)
  const [ids] = useState(useStudioUi.getState().layerIds)
  const stillOpen = () => session === board().session && ids === useStudioUi.getState().layerIds
  useEffect(() => {
    const urls = local.current
    return () => { urls.forEach((_, url) => URL.revokeObjectURL(url)); urls.clear() }
  }, [])
  function urlFor(blob: Blob) {
    const url = URL.createObjectURL(blob)
    local.current.set(url, blob)
    return url
  }
  function select(id: string) {
    setCutting(null)
    setView({ layers, current: id })
  }
  function change(next: ArtLayer[], id = current, key = '') {
    const now = Date.now()
    if (!key || key !== group.current.key || now - group.current.time > 450) {
      past.current = [...past.current.slice(-49), view]
    }
    group.current = { key, time: now }
    future.current = []
    setView({ layers: next, current: id })
    setCutting(null)
    setError('')
    setConfirm(false)
  }
  function travel(redo: boolean) {
    const previous = (redo ? future : past).current.pop()
    if (!previous) return
    const other = redo ? past : future
    other.current.push(view)
    group.current.key = ''
    setView(previous)
    setCutting(null)
    setError('')
    setConfirm(false)
  }
  function update(layer: ArtLayer, key = '') {
    change(layers.map(el => el.id === layer.id ? layer : el), current, key && layer.id + key)
  }
  function insert(el: ArtLayer) {
    const next = layers.slice()
    next.splice(index + 1, 0, el)
    change(next, el.id)
  }
  function reorder(step: number) {
    const next = layers.slice()
    next.splice(index, 1)
    next.splice(index + step, 0, active)
    change(next)
  }
  function remove() {
    if (active.locked || layers.length < 2) return
    const next = layers.filter(el => el !== active)
    change(next, next[Math.max(0, index - 1)].id)
  }
  function keyboard(e: KeyboardEvent) {
    e.stopPropagation()
    if (busy || e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLSelectElement) return
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
      e.preventDefault()
      travel(e.shiftKey)
    }
    if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); remove() }
    if (active.locked || !e.key.startsWith('Arrow')) return
    e.preventDefault()
    const step = e.shiftKey ? 10 : 1
    update({ ...active, x: active.x + (e.key === 'ArrowRight' ? step : e.key === 'ArrowLeft' ? -step : 0),
      y: active.y + (e.key === 'ArrowDown' ? step : e.key === 'ArrowUp' ? -step : 0) }, 'nudge')
  }
  async function run(label: string, action: () => Promise<void>) {
    if (busy) return
    setBusy(label)
    setError('')
    try { await action() }
    catch (err) { setError(t(err instanceof Error ? err.message : '处理失败')) }
    finally { setBusy('') }
  }
  async function addImage(image: File) {
    const url = urlFor(image)
    const size = await loadImageSize(url)
    const scale = Math.min(frame.w / size.w, frame.h / size.h)
    const w = size.w * scale
    const h = size.h * scale
    const src = { url, naturalW: size.w, naturalH: size.h, remoteUrl: undefined, meta: undefined }
    if (replace.current && active.kind === 'image') update({ ...active, ...src })
    else insert({ kind: 'image', id: board().newId(), name: image.name, x: frame.x + (frame.w - w) / 2, y: frame.y + (frame.h - h) / 2,
      w, h, createdAt: Date.now(), ...src })
  }
  async function extract(area: LayerSelection) {
    if (active.kind !== 'image') return
    const parts = await cutLayer(active, area)
    if (!stillOpen()) return
    const result = parts.map(({ file: blob, ...rect }, i): ImageElement => ({
      ...rect, kind: 'image', id: i ? board().newId() : active.id, label: i ? undefined : active.label,
      name: i ? t('选区') : layerName(active), opacity: active.opacity, url: urlFor(blob), createdAt: Date.now(),
      meta: { op: 'split', transparent: true, createdAt: Date.now() },
    }))
    const next = layers.slice()
    next.splice(index, 1, ...result)
    change(next, result[1].id)
  }
  async function save() {
    const uploaded = new Map<string, string>()
    const result: ArtLayer[] = []
    for (const el of layers) {
      if (!stillOpen()) return
      if (el.kind !== 'image' || !local.current.has(el.url)) { result.push(el); continue }
      const blob = local.current.get(el.url)!
      let url = uploaded.get(el.url)
      if (!url) {
        const asset = await uploadFile(blob, board().projectId, blob instanceof File ? blob.name : 'layer.png')
        url = asset.url
        uploaded.set(el.url, url)
      }
      result.push({ ...el, url })
    }
    if (!stillOpen()) return
    if (!board().saveLayerStack(doc, result)) throw new Error('画布内容已改变，请重新打开图层编辑')
    dismiss()
  }
  async function download(psd: boolean) {
    await document.fonts.ready
    const options = { clip: frame, background: frame.fill, name: frame.title }
    if (psd) return (await import('@/lib/psd')).exportPsd(layers, options)
    downloadBlob((await composeLayers(layers, options)).blob, frame.title + '.png')
  }
  const hasVisible = layers.some(el => !el.hidden)
  const chooseFile = (replacing: boolean) => { replace.current = replacing; file.current?.click() }
  return <Dialog open onOpenChange={open => {
    if (open || (busy && busy !== '正在拆分图层')) return
    if (dirty) setConfirm(true)
    else dismiss()
  }}>
    <DialogContent aria-describedby={undefined} className="layer-editor flex h-[92dvh] max-w-[1360px] flex-col gap-0 overflow-hidden p-0"
      onEscapeKeyDown={e => { if (cutting) { e.preventDefault(); setCutting(null) } }}
      onOpenAutoFocus={e => e.preventDefault()} onKeyDown={keyboard}>
      <header className="flex flex-wrap items-center gap-2 border-b border-line py-3 pr-14 pl-4">
        <DialogTitle className="mr-auto flex items-center gap-2 text-sm"><Layers />{t('图层编辑')}</DialogTitle>
        <button title={t('撤销')} disabled={!past.current.length || !!busy} onClick={() => travel(false)}><Undo2 /></button>
        <button title={t('重做')} disabled={!future.current.length || !!busy} onClick={() => travel(true)}><Redo2 /></button>
        <button disabled={!!busy || !hasVisible} onClick={() => run('导出 PNG', () => download(false))}>PNG</button>
        <button disabled={!!busy || !hasVisible} onClick={() => run('导出 PSD', () => download(true))}>PSD</button>
        <button className="le-primary" disabled={!!busy || (!dirty && !!doc.before.length)} onClick={() => run('保存到画布', save)}>
          <Check />{t(doc.before.length ? '更新图层' : '保存到画布')}</button>
      </header>
      <div className="le-body grid min-h-0 flex-1">
        <LayerStage box={frame} background={frame.fill} layers={layers} active={active} setActive={select} commit={update}
          cutting={cutting} onCut={r => run(r.path ? '套索分层' : '框选分层', () => extract(r))} />
        <aside className="min-h-0 overflow-y-auto border-l border-line">
          <div className="flex flex-wrap items-center gap-1 p-3">
            <button onClick={() => chooseFile(false)}><ImagePlus />{t('添加图片')}</button>
            <input hidden accept="image/png,image/jpeg,image/webp,image/avif" type="file" ref={file} onChange={e => {
              const image = e.target.files?.[0]
              if (image) void run('添加图片', () => addImage(image))
              e.target.value = ''
            }} />
            <button onClick={() => insert(textLayer(frame, board().newId(), t('添加文字')))}><Type />{t('添加文字')}</button>
            {(['rect', 'lasso'] as const).map(mode => <button key={mode} aria-pressed={cutting === mode}
              disabled={active.kind !== 'image' || active.locked || active.hidden} onClick={() => setCutting(cutting === mode ? null : mode)}>
              {mode === 'rect' ? <Scan /> : <Lasso />}{t(mode === 'rect' ? '框选分层' : '套索分层')}
            </button>)}
          </div>
          {cutting && <p className="px-4 pb-3 text-xs text-mark">{t(cutting === 'rect' ? '在图片上拖出矩形，将选区移到新图层。' : '沿物体边缘画一圈，松开后自动闭合并移到新图层。')}</p>}
          {source && !dirty && !cutting && <SplitOptions source={source} run={run} stillOpen={stillOpen} />}
          <div className="space-y-1 border-y border-line p-3">
            <div className="flex items-center gap-1">
              <span className="mr-auto pl-1 text-xs text-mute">{t('图层')} · {layers.length}</span>
              <button title={t('上移一层')} disabled={!!active.locked || index === layers.length - 1} onClick={() => reorder(1)}><ArrowUp /></button>
              <button title={t('下移一层')} disabled={!!active.locked || !index} onClick={() => reorder(-1)}><ArrowDown /></button>
              <button title={t('复制图层')} onClick={() => insert({ ...active, id: board().newId(), label: undefined, locked: false,
                name: layerName(active) + ' · ' + t('副本'), createdAt: Date.now() })}><Copy /></button>
              <button title={t('删除图层')} disabled={!!active.locked || layers.length < 2} onClick={remove}><Trash2 /></button>
            </div>
            <div className="max-h-52 space-y-1 overflow-y-auto">
              {layers.slice().reverse().map(el => <div key={el.id} className="le-row flex items-center rounded-lg" data-active={current === el.id}>
                <button className="min-w-0 flex-1" onClick={() => select(el.id)} aria-current={current === el.id}>
                  {el.kind === 'image' ? <img src={imageSrc(el.url, 128, el.remoteUrl)} className="size-8 rounded object-contain" alt="" /> : <Type />}
                  <span className="min-w-0 flex-1 truncate text-left" translate="no">{displayLayer(el, t)}</span>
                </button>
                <button title={t(el.hidden ? '显示' : '隐藏')} onClick={() => update({ ...el, hidden: !el.hidden })}>{el.hidden ? <EyeOff /> : <Eye />}</button>
                <button title={t(el.locked ? '解锁' : '锁定')} onClick={() => update({ ...el, locked: !el.locked })}>{el.locked ? <Lock /> : <LockOpen />}</button>
              </div>)}
            </div>
          </div>
          <Properties active={active} frame={frame} update={update} replace={() => chooseFile(true)} />
        </aside>
      </div>
      {error && <p role="alert" className="border-t border-line px-4 py-3 text-sm text-hot">{error}</p>}
      {confirm && <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line p-3">
        <span className="mr-auto text-sm">{t('放弃未保存的图层修改？')}</span>
        <button onClick={dismiss}>{t('放弃修改')}</button>
        <button className="le-primary" onClick={() => setConfirm(false)}>{t('继续编辑')}</button>
      </div>}
      {!!busy && <div role="status" className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 bg-sheet/90 text-sm">
        <LoaderCircle className="animate-spin" />{t(busy)}
        {busy === '正在拆分图层' && <button className="le-primary" onClick={dismiss}>{t('在后台继续')}</button>}
      </div>}
    </DialogContent>
  </Dialog>
}

function SplitOptions({ source, run, stillOpen }: {
  source: ImageElement; run: (name: string, fn: () => Promise<void>) => Promise<void>; stillOpen: () => boolean
}) {
  const t = useT()
  const models = useEngineStore(s => s.models)
  const [subject, setSubject] = useState(true)
  const [texts, setTexts] = useState(true)
  const [target, setTarget] = useState('')
  const [model, setModel] = useState<string>()
  const preferred = models.find(m => m.code === bananaEditModel) ?? models.find(m => m.modality === 'image' && m.id === 'nano-banana-3')
  const code = model ?? preferred?.code ?? ''
  const args = { image: source.id, subject, texts, ...(subject && target.trim() ? { target: target.trim() } : {}), model: code }
  const price = estimateTool('split_layers', args)
  async function split() {
    let frameId: string | undefined
    await useStudioStore.getState().runTool('split_layers', args, {
      summary: t('拆分图层') + ' · ' + layerName(source), anchorId: source.id,
      onCreated: ids => { frameId = ids.find(id => board().get(id)?.kind === 'frame') },
    })
    if (!stillOpen()) return
    if (!frameId) throw new Error('未生成图层，请查看运行记录')
    board().setSelection([frameId])
    useStudioUi.setState({ layerIds: [frameId] })
  }
  return <details open className="mx-3 mb-3 rounded-xl border border-line bg-panel p-3">
    <summary className="cursor-pointer font-medium">{t('AI 拆分图层')}</summary>
    <div className="mt-2 space-y-2.5">
      <p className="text-xs leading-5 text-mute">{t('AI 会重建遮挡区域，结果另存为图层组。手动编辑免费。')}</p>
      <div className="flex flex-wrap gap-3">
        <label><input type="checkbox" checked={subject} onChange={e => setSubject(e.target.checked)} /> {t('透明主体')}</label>
        <label><input type="checkbox" checked={texts} onChange={e => setTexts(e.target.checked)} /> {t('可编辑文字')}</label>
      </div>
      {subject && <input type="text" maxLength={200} aria-label={t('指定主体（选填）')} value={target} onChange={e => setTarget(e.target.value)}
        placeholder={t('例如，左侧的橙色茶罐')} />}
      <ModelPicker modalities={['image']} resolution="2K" references={1} showPrice value={code ? [code] : []}
        onChange={codes => setModel(codes[0] || '')} className="w-full max-w-none" />
      <button className="le-primary w-full" disabled={(!texts && !subject) || !Number.isFinite(price.usd)}
        onClick={() => run('正在拆分图层', split)}><Sparkles />{t('拆分图层')} · {costLabel(price)}</button>
    </div>
  </details>
}

function Properties({ active, frame, update, replace }: {
  active: ArtLayer; frame: Rect; update: (next: ArtLayer, key?: string) => void; replace: () => void
}) {
  const t = useT()
  const style = active.kind === 'text' ? textStyleOf(active) : undefined
  function changeText(patch: Partial<TextStyle>) {
    if (active.kind !== 'text' || !style) return
    const next = { ...style, ...patch }
    update({ ...active, style: next, h: Math.max(active.h, next.fontSize * next.lineHeight * active.text.split('\n').length) }, Object.keys(patch)[0])
  }
  const slider = (label: string, value: number, min: number, max: number, unit: string, apply: (v: number) => ArtLayer) =>
    <ScrubField label={t(label)} min={min} max={max} value={Math.round(value)} suffix={unit}
      onChange={next => update(apply(next), label)} />
  return <fieldset key={active.id} className="min-w-0 space-y-3 p-4" disabled={active.locked}>
    <div className="flex items-center gap-1">
      <input type="text" aria-label={t('图层名称')} value={active.name ?? ''} placeholder={displayLayer(active, t)}
        onChange={e => update({ ...active, name: e.target.value }, 'name')} />
      <button title={t('水平翻转')} aria-pressed={!!active.flipX} onClick={() => update({ ...active, flipX: !active.flipX })}><FlipHorizontal2 /></button>
      <button title={t('垂直翻转')} aria-pressed={!!active.flipY} onClick={() => update({ ...active, flipY: !active.flipY })}><FlipVertical2 /></button>
    </div>
    {active.kind === 'text' && style && <>
      <textarea aria-label={t('文字内容')} rows={3} value={active.text} onChange={e => update({ ...active, text: e.target.value,
        h: Math.max(active.h, style.fontSize * style.lineHeight * e.target.value.split('\n').length) }, 'text')} />
      <div className="flex items-center gap-1">
        <select className="min-w-0 flex-1" aria-label={t('字体')} value={style.font} onChange={e => changeText({ font: e.target.value as TextFont })}>
          {Object.entries(FONT_LABELS).map(([k, label]) => <option key={k} value={k}>{t(label)}</option>)}
        </select>
        <input className="w-16" aria-label={t('字号')} type="number" min={1} max={2048} value={Math.round(style.fontSize)}
          onChange={e => changeText({ fontSize: Math.max(1, Math.min(2048, Number(e.target.value))) })} />
        <button title={t('加粗')} aria-pressed={style.fontWeight >= 600} onClick={() => changeText({ fontWeight: style.fontWeight >= 600 ? 400 : 700 })}><Bold /></button>
        <input type="color" aria-label={t('文字颜色')} value={style.color} onChange={e => changeText({ color: e.target.value })} />
      </div>
      <div className="flex flex-wrap gap-1">
        {(['left', 'center', 'right'] as const).map(align => <button key={align} aria-pressed={style.align === align}
          onClick={() => changeText({ align })}>{t({ left: '左对齐', center: '居中', right: '右对齐' }[align])}</button>)}
      </div>
    </>}
    {active.kind === 'image' && <button className="w-full border border-line" onClick={replace}><ImagePlus />{t('替换图片')}</button>}
    {slider('不透明度', (active.opacity ?? 1) * 100, 0, 100, '%', value => ({ ...active, opacity: value / 100 }))}
    {slider('旋转', active.rotation || 0, -180, 180, '°', rotation => ({ ...active, rotation }))}
    {slider('宽度', active.w, 4, Math.ceil(frame.w * 3), ' px', width => resizeLayer(active, width))}
    {active.kind === 'image' && <>
      {(['brightness', 'contrast', 'saturation'] as const).map(key =>
        <div key={key}>{slider({ brightness: '亮度', contrast: '对比度', saturation: '饱和度' }[key],
          active.adjustments?.[key] ?? 100, 0, 200, '%', value => ({
            ...active, adjustments: { ...active.adjustments, [key]: value },
          }))}</div>)}
      {active.adjustments && <button onClick={() => update({ ...active, adjustments: undefined })}>{t('重置调色')}</button>}
    </>}
  </fieldset>
}
