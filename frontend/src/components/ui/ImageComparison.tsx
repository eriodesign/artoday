import { useState } from 'react'
import { ArrowLeftRight, ChevronDown, ChevronsLeftRight, LocateFixed } from 'lucide-react'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { GenerationLoading } from '@/components/ui/GenerationLoading'
import { imageSrc, retryLocalPreview } from '@/lib/imageUrl'
import { cn } from '@/lib/utils'

type Picture = { url: string; remoteUrl?: string; label: string }
export type ComparisonItem = Picture & { id: string }

function Preview({ photo, className }: { photo: Picture; className: string }) {
  const src = imageSrc(photo.url, 1280, photo.remoteUrl)
  const [loaded, setLoaded] = useState<string>()
  const [failed, setFailed] = useState<string>()
  return <div className={cn('relative overflow-hidden', className)}>
    {src && failed !== src ? <>
      <img key={src} src={src} alt={photo.label} draggable={false}
        className="block size-full object-contain" onLoad={() => setLoaded(src)}
        onError={event => {
          const img = event.currentTarget
          const old = img.src
          retryLocalPreview(img, photo.url, 1280)
          if (old === img.src) setFailed(src)
        }} />
      {loaded !== src && <div className="absolute inset-0 grid place-items-center"><GenerationLoading label="正在加载图片" /></div>}
    </> : <span className="absolute inset-0 grid place-items-center text-sm text-mute" role="status">图片预览失败</span>}
  </div>
}

export function CompareSlider({ before, after, className }: {
  before: string | Picture
  after: string | Picture
  className?: string
}) {
  const [pos, setPos] = useState(50)
  const left = typeof before === 'string' ? { label: '原图', url: before } : before
  const right = typeof after === 'string' ? { label: '结果', url: after } : after
  return <div className={cn('relative select-none overflow-hidden rounded-lg bg-panel group/compare', className)}>
    <div className="absolute inset-0" style={{ clipPath: 'inset(0 0 0 ' + pos + '%)' }}>
      <Preview key={right.url} photo={right} className="h-full" />
    </div>
    <div className="absolute inset-0" style={{ clipPath: 'inset(0 ' + (100 - pos) + '% 0 0)' }}>
      <Preview key={left.url} photo={left} className="h-full" />
    </div>
    <div aria-hidden className="pointer-events-none absolute inset-y-0 w-0.5 bg-lime group-focus-within/compare:bg-white shadow-[0_0_0_1px_rgb(32_39_18/0.35)]" style={{ left: pos + '%' }}>
      <div className="absolute left-1/2 top-1/2 grid size-8 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full bg-lime text-lime-ink shadow">
        <ChevronsLeftRight size={17} />
      </div>
    </div>
    {[left, right].map((photo, i) => <span key={i}
      className={cn('pointer-events-none absolute top-3 max-w-[44%] truncate rounded bg-onyx/80 px-2 py-1 text-xs text-inverse', i ? 'right-3' : 'left-3')}>
      {photo.label}
    </span>)}
    <input type="range" min={0} max={100} value={pos} onChange={event => setPos(Number(event.target.value))}
      aria-label="对比分界线" className="absolute inset-0 m-0 h-full w-full cursor-ew-resize touch-none opacity-0" />
  </div>
}

// Use stable IDs so a late output inserted into the list never changes the pair being judged.
export function ImageComparison({ images, initial, close, locate }: {
  images: ComparisonItem[]
  initial?: string
  close: () => void
  locate?: (id: string) => void
}) {
  const [split, setSplit] = useState(true)
  const [pair, setPair] = useState(() => {
    const first = images.find(item => item.id === initial) ?? images[0]
    return [first?.id, images.find(item => item.id !== first?.id)?.id]
  })
  const a = images.find(item => item.id === pair[0]) ?? images.find(item => item.id !== pair[1])
  const b = images.find(item => item.id === pair[1] && item.id !== a?.id) ?? images.find(item => item.id !== a?.id)
  if (!a || !b) return null
  const picker = (item: ComparisonItem, side: 'A' | 'B') => <div className="flex min-w-0 items-center gap-2">
    <b>{side}</b>
    <div className="relative min-w-0 flex-1">
      <select aria-label={'图片 ' + side} value={item.id}
        className="h-9 w-full truncate rounded-lg border border-line bg-panel px-2 pr-7 text-sm"
        style={{ appearance: 'none', backgroundImage: 'none' }}
        onChange={e => {
          const id = e.target.value
          const next = side === 'A' ? [id, b.id] : [a.id, id]
          setPair(next[0] === next[1] ? [b.id, a.id] : next)
        }}>
        {images.map((image, i) => <option key={image.id} value={image.id}>{i + 1} · {image.label}</option>)}
      </select>
      <ChevronDown size={14} className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2" />
    </div>
    {locate && <button type="button" className="rounded-lg p-2 hover:bg-panel" title={'在画布定位 ' + side}
      onClick={() => { close(); locate(item.id) }}><LocateFixed size={16} /></button>}
  </div>
  return <Dialog open onOpenChange={visible => { if (!visible) close() }}>
    <DialogContent className="max-h-[94dvh] max-w-[min(95vw,1160px)] grid-cols-[minmax(0,1fr)] overflow-y-auto">
      <DialogTitle>图片对比</DialogTitle>
      <DialogDescription className="sr-only">从已有图片中选择 A、B 两张，拖动分界线或并排查看。</DialogDescription>
      <div className="grid items-center gap-2 sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]">
        {picker(a, 'A')}
        <button type="button" onClick={() => setPair([b.id, a.id])} title="交换位置" className="justify-self-center rounded-lg p-2 hover:bg-panel"><ArrowLeftRight size={17} /></button>
        {picker(b, 'B')}
      </div>
      {split
        ? <CompareSlider before={{ ...a, label: 'A · ' + a.label }} after={{ ...b, label: 'B · ' + b.label }} className="h-[56dvh]" />
        : <div className="grid grid-cols-2 gap-2">
          {[a, b].map(item => <Preview key={item.id} photo={item} className="h-[56dvh] rounded-lg bg-panel" />)}
        </div>}
      <div className="flex justify-center gap-2">
        {['滑动对比', '并排查看'].map((text, i) => <button key={text} type="button"
          aria-pressed={split === (i === 0)} onClick={() => setSplit(i === 0)}
          className="rounded-lg bg-panel px-4 py-2 text-sm font-medium aria-pressed:bg-lime aria-pressed:text-lime-ink">{text}</button>)}
      </div>
    </DialogContent>
  </Dialog>
}
