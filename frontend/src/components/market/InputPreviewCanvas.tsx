import { useGenerationImage } from '@/components/ui/useGenerationImage'
import { GenerationLoading } from '@/components/ui/GenerationLoading'
import { CameraPreview } from './PanoramaEditor'
import { CurveTransfer } from './CurveEditor'
import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Handle, Panel, Position, useReactFlow, useStore, type Node, type NodeProps } from '@xyflow/react'
import { Link } from 'react-router-dom'
import { ArrowUpRight, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Columns2, Expand, FileText, Image as ImageIcon, ImagePlus, Images, PencilLine, Sparkles, TriangleAlert } from 'lucide-react'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { CompareSlider, ImageComparison } from '@/components/ui/ImageComparison'
import { CanvasViewer } from '@/components/studio/canvas/CanvasSurface'
import { OperationCard } from '@/components/studio/OpNode'
import { displayWidth, imageSrc, retryLocalPreview } from '@/lib/imageUrl'
import { editImagePath } from '@/lib/marketEditor'
import { marketCanvas, type CanvasSource } from '@/lib/marketCanvas'
import type { BoardElement } from '@/types/board'

type Card = ReturnType<typeof marketCanvas>['cards'][number]
type Callbacks = {
  swap?: (a: number, b: number) => void
  pick?: (slot: string, label: string) => void
  action?: (ref: string) => React.ReactNode
}
type Picture = { id: string; compare?: boolean }
type PreviewNode = Node<Callbacks & {
  card: Card; byId: Map<string, BoardElement>; open: (picture: Picture) => void; swaps: number
}, 'preview'>

function Preview({ data: { card, byId, open, swap, swaps, pick, action } }: NodeProps<PreviewNode>) {
  const { element: el, file, label, role, status, key } = card
  const filter = 'proof' + useId().replaceAll(':', '')
  const pixels = useStore(s => displayWidth(el.w * s.transform[2]))
  const [failed, setFailed] = useState('')
  const { decode, decoded, reveal, transition } = useGenerationImage(file?.url, !!card.pending)
  const [compared, setCompared] = useState('')
  const proof = card.previewCurve && card.sources?.[0]?.file
  const proofKey = proof?.url + '#' + card.previewCurve?.join(',')
  const original = compared === proofKey
  if (el.kind === 'op') return <OperationCard op={el} getEl={id => byId.get(id)} readOnly status={status} />
  const input = role === 'input'
  const choose = input && pick ? () => pick(key, label) : undefined
  const text = el.kind === 'text'
  const ready = file?.url
  const src = imageSrc(ready, pixels, file?.remote_url)
  const i = Number(key.slice(4)) - 1
  const Icon = text ? FileText : ImageIcon
  return <figure className="mk-picture" data-role={role}>
    {input ? <Handle type="source" position={Position.Right} id="out" className="board-handle" data-port-kind="image" isConnectable={false} />
      : <Handle type="target" position={Position.Left} id="in" className="board-handle" data-port-kind={text ? 'text' : 'image'} isConnectable={false} />}
    <figcaption>
      <Icon size={14} />
      <span title={label}>{label}</span>
      {input && ready && swaps > 1 && key.startsWith('aux_') && <div className="mk-swap nopan">
        <button type="button" disabled={!swap || !i} aria-label={'上移替换图 ' + (i + 1)} onClick={() => swap?.(i, i - 1)}><ChevronUp size={14} /></button>
        <button type="button" disabled={!swap || i === swaps - 1} aria-label={'下移替换图 ' + (i + 1)} onClick={() => swap?.(i, i + 1)}><ChevronDown size={14} /></button>
      </div>}
      {ready && card.compareLayout && <button type="button" className="mk-layout-compare nopan" title="对比版式" aria-label="对比版式"
        onClick={() => open({ id: el.id, compare: true })}>
        <Columns2 size={14} />{el.w >= 290 && <span>对比版式</span>}
      </button>}
      {ready && <a className="nopan" href={ready} target="_blank" rel="noreferrer" title={'查看原图 · ' + label} aria-label={'查看原图 · ' + label}><ArrowUpRight size={15} /></a>}
    </figcaption>
    {card.camera ? <CameraPreview file={card.sources?.[0]?.file} {...card.camera} />
      : card.previewCurve && proof?.url ?
      <button type="button" className="mk-picture-link" aria-label={'对比原图 · ' + label}
        aria-pressed={original} onClick={() => setCompared(original ? '' : proofKey)}>
        <svg width="0" height="0" className="absolute"><defs><CurveTransfer id={filter} y={card.previewCurve} /></defs></svg>
        <img draggable={false} alt={label} src={imageSrc(proof.url, pixels, proof.remote_url)}
          style={{ filter: original ? undefined : 'url(#' + filter + ')' }} />
        <span className="mk-zoom">{original ? '原图 · 查看调色' : '对比原图'}</span>
      </button>
      : ready && src && failed !== src ? <button className="mk-picture-link" type="button" data-pick={!!choose}
      aria-label={(choose ? '从素材库替换 · ' : '预览 · ') + label} onClick={choose ?? (() => open({ id: el.id }))}>
      <img key={ready} alt={label} draggable={false} decoding="async" src={src} onLoad={event => decode(event.currentTarget)} onError={event => {
        const img = event.currentTarget
        const old = img.src
        retryLocalPreview(img, ready, pixels)
        if (old === img.src) setFailed(src)
      }} />
      <span className="mk-zoom">{choose ? <><Images size={15} />素材库换图</> :
        <><Expand size={15} />{card.sources?.some(c => c.file?.url) ? '查看对比' : '放大'}</>}</span>
    </button> : ready ? <button className="mk-missing nopan" type="button" onClick={choose ?? (() => setFailed(''))}>{choose ? '打开素材库换图' : '预览失败，点击重试'}</button>
      : file?.text ? <div className="mk-node-text nowheel nopan">{file.text}</div>
      : input ? <button className="mk-missing nopan" type="button" disabled={!choose} onClick={choose}><ImagePlus size={24} />添加{label}</button>
      : card.pending ? null
      : <div className="mk-missing" role="status">
          {status === '生成失败' ? <TriangleAlert size={22} /> : <Sparkles size={22} />}
          {status}
        </div>}
    {(card.pending || (ready && src && failed !== src && !card.camera && !card.previewCurve && (!decoded || reveal))) &&
      <GenerationLoading className="mk-picture-loading" label={ready ? '正在加载图片' : status}
        progress={card.progress} transition={transition} />}
    {role === 'output' && action && <div className="mk-picture-actions nopan">{action(key)}</div>}
  </figure>
}

const nodeTypes = { preview: Preview }

function Navigator({ cards }: { cards: Card[] }) {
  const rf = useReactFlow()
  const [pos, setPos] = useState(0)
  const [compare, setCompare] = useState(false)
  const results = cards.filter(c => c.role === 'output' && c.element.kind === 'image')
  const ready = results.flatMap(({ element, label, file }) => file?.url
    ? [{ id: element.id, label, url: file.url, remoteUrl: file.remote_url }] : [])
  const index = Math.min(pos, Math.max(results.length - 1, 0))
  const focus = (card?: Card) => {
    if (!card) return
    const el = card.element
    void rf.setCenter(el.x + el.w / 2, el.y + el.h / 2 + 16, { zoom: rf.getZoom(), duration: 240 })
  }
  const jump = (i: number) => {
    setPos(i)
    focus(results[i])
  }
  const copy = cards.find(c => c.role === 'output' && c.element.kind === 'text')
  const input = cards.find(c => c.role === 'input' && !c.file?.url)
    ?? results[index]?.sources?.find(c => c.role === 'input') ?? cards.find(c => c.role === 'input')
  const op = cards.find(c => c.role === 'operation' && c.status === '生成中')
    ?? cards.find(c => c.role === 'operation' && c.key === results[index]?.key)
    ?? cards.find(c => c.role === 'operation')
  return <Panel position="bottom-right" className="mk-graph-nav">
    {input && <button type="button" onClick={() => focus(input)}>输入</button>}
    {op && <button type="button" onClick={() => focus(op)}>节点</button>}
    {copy && <button type="button" onClick={() => focus(copy)}>文案</button>}
    {results.length > 1 && <button type="button" aria-label="上一张成图" disabled={!index} onClick={() => jump(index - 1)}><ChevronLeft size={14} /></button>}
    {!!results.length && <button type="button" onClick={() => jump(index)}>成图{results.length > 1 && ' ' + (index + 1) + '/' + results.length}</button>}
    {results.length > 1 && <button type="button" aria-label="下一张成图" disabled={index === results.length - 1} onClick={() => jump(index + 1)}><ChevronRight size={14} /></button>}
    {ready.length > 1 && <button type="button" onClick={() => setCompare(true)}>对比成图</button>}
    {compare && ready.length > 1 && <ImageComparison images={ready} initial={results[index]?.element.id}
      close={() => setCompare(false)} locate={id => jump(results.findIndex(c => c.element.id === id))} />}
  </Panel>
}

function ComparePicture({ card, runId, initialCompare, close }: { card: Card; runId?: string; initialCompare?: boolean; close: () => void }) {
  const [selected, select] = useState(0)
  const [compare, setCompare] = useState(!!initialCompare)
  const images = [card, ...(card.sources || [])].filter(c => c.file?.url)
  const current = images[selected] ?? card
  const first = images[1]
  const before = selected ? current : first
  const url = current.file?.url
  return <Dialog open onOpenChange={visible => { if (!visible) close() }}>
    <DialogContent className="max-h-[96dvh] max-w-[min(94vw,1060px)] overflow-y-auto">
      <DialogTitle>{card.label}</DialogTitle>
      <DialogDescription className="sr-only">查看本张图片及对应的输入素材，可拖动分界线比较。</DialogDescription>
      {compare && before ? <CompareSlider before={{ url: before.file!.url!, remoteUrl: before.file?.remote_url, label: before.label }}
        after={{ url: card.file!.url!, remoteUrl: card.file?.remote_url, label: '成图' }} className="h-[62dvh] rounded-xl" />
        : <img src={imageSrc(url, 1280, current.file?.remote_url)} alt={current.label} className="h-[62dvh] w-full rounded-xl bg-panel object-contain" />}
      <div className="mk-inspect-nav">
        {images.map((c, i) => <button key={c.element.id} type="button" aria-pressed={selected === i && !compare}
          onClick={() => { select(i); setCompare(false) }}>{i === 0 && first ? '成图' : c.label}</button>)}
        {before && <button type="button" aria-pressed={compare} onClick={() => setCompare(!compare)}>滑动对比 · {before.label}</button>}
        {runId && card.role === 'output' && <Link to={editImagePath(runId, card.key)}><PencilLine size={14} />修改这张</Link>}
        <a href={url} target="_blank" rel="noreferrer">查看原图<ArrowUpRight size={14} /></a>
      </div>
    </DialogContent>
  </Dialog>
}

export function InputPreviewCanvas({ source, swap, swaps = 0, pick, action }: Callbacks & { source: CanvasSource; swaps?: number }) {
  const container = useRef<HTMLElement>(null)
  const [size, setSize] = useState({ width: 0, height: 0 })
  const [selected, open] = useState<Picture>()
  useLayoutEffect(() => {
    const target = container.current!
    const observer = new ResizeObserver(([entry]) => {
      const width = Math.round(entry.contentRect.width)
      const height = Math.round(entry.contentRect.height)
      if (width && height) {
        setSize((prev) => (prev.width === width && prev.height === height ? prev : { width, height }))
      }
    })
    observer.observe(target)
    return () => observer.disconnect()
  }, [])
  const { cards, byId, edges, center } = useMemo(() => marketCanvas(source, size.width, size.height), [source, size])
  const nodes: PreviewNode[] = useMemo(() => cards.map(card => {
    const { id, x, y, w, h } = card.element
    return { id, type: 'preview', position: { x, y }, width: w, height: h, data: { card, byId, open, swap, swaps, pick: card.key === 'anchor_1' ? undefined : pick, action } }
  }), [cards, byId, swap, swaps, pick, action])
  const picture = cards.find(c => c.element.id === selected?.id && c.file?.url)
  return <section className="studio-board mk-input-canvas" ref={container} aria-label="生成流程画布">
    {size.width > 0 && <CanvasViewer nodes={nodes} edges={edges} nodeTypes={nodeTypes} controls center={center}>
      <Navigator cards={cards} />
    </CanvasViewer>}
    {picture && <ComparePicture key={picture.element.id} card={picture} initialCompare={selected?.compare}
      runId={source.run?.meta?.stage === 'image' ? source.run.id : undefined} close={() => open(undefined)} />}
  </section>
}
