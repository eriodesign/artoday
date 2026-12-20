import { ScrubField } from '@/components/ui/ScrubField'
import { useLayoutEffect, useRef, useState, type PointerEvent } from 'react'
import { Check, Eraser, Loader2, PencilLine, Redo2, Trash2, Undo2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { cleanError } from '@/lib/brand'
import { canvasToBlob } from '@/lib/media'

type Point = { x: number; y: number }
type Stroke = { color: string; width: number; points: Point[] }

const colors = { 黑色: '#202124', 蓝色: '#2454b3', 红色: '#cc4638', 绿色: '#428161', 黄色: '#eba733' }
const paper = '#ffffff'

function paint(ctx: CanvasRenderingContext2D, stroke: Stroke, start = 0) {
  const { points, width, color } = stroke
  ctx.strokeStyle = color
  ctx.lineWidth = width
  ctx.lineCap = ctx.lineJoin = 'round'
  ctx.beginPath()
  ctx.moveTo(points[start].x, points[start].y)
  if (points.length === 1) ctx.lineTo(points[0].x + 0.01, points[0].y)
  for (let i = start + 1; i < points.length; i++) ctx.lineTo(points[i].x, points[i].y)
  ctx.stroke()
}

// Keep strokes local. Only the confirmed PNG enters the ordinary image upload path.
export function SketchPad({ close, submit, board }: {
  close: () => void
  submit: (file: File) => Promise<void>
  board?: boolean
}) {
  // The dialog's portal can mount after the parent layout effect.
  const [canvas, setCanvas] = useState<HTMLCanvasElement | null>(null)
  const active = useRef<{ id: number; stroke: Stroke } | null>(null)
  const [history, setHistory] = useState<Stroke[]>([])
  const [cursor, setCursor] = useState(0)
  const [color, setColor] = useState(colors.黑色)
  const [erase, setErase] = useState(false)
  const [size, setSize] = useState(6)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useLayoutEffect(() => {
    if (!canvas) return
    const el = canvas
    const ctx = el.getContext('2d')!
    ctx.fillStyle = paper
    ctx.fillRect(0, 0, el.width, el.height)
    for (let i = 0; i < cursor; i++) paint(ctx, history[i])
  }, [canvas, history, cursor])

  const point = (event: PointerEvent<HTMLCanvasElement>) => {
    const el = event.currentTarget
    const rect = el.getBoundingClientRect()
    return { x: (event.clientX - rect.left) * el.width / rect.width, y: (event.clientY - rect.top) * el.height / rect.height }
  }
  const start = (event: PointerEvent<HTMLCanvasElement>) => {
    if (busy || active.current || event.button !== 0) return
    event.currentTarget.setPointerCapture(event.pointerId)
    const stroke = { points: [point(event)], color: erase ? paper : color, width: erase ? size * 4 : size }
    active.current = { id: event.pointerId, stroke }
    setError('')
    paint(event.currentTarget.getContext('2d')!, stroke)
  }
  const move = (event: PointerEvent<HTMLCanvasElement>) => {
    if (event.pointerId !== active.current?.id) return
    const { stroke } = active.current
    stroke.points.push(point(event))
    paint(event.currentTarget.getContext('2d')!, stroke, stroke.points.length - 2)
  }
  const finish = (event: PointerEvent<HTMLCanvasElement>) => {
    if (event.pointerId !== active.current?.id) return
    const { stroke } = active.current
    active.current = null
    setHistory([...history.slice(0, cursor), stroke])
    setCursor(cursor + 1)
  }
  const save = async () => {
    if (busy || active.current || !canvas) return
    const el = canvas
    const pixels = el.getContext('2d')!.getImageData(0, 0, el.width, el.height).data
    if (!pixels.some(value => value < 250)) return setError('草图还是空的，请先画出主体。')
    setBusy(true)
    setError('')
    try {
      const blob = await canvasToBlob(el)
      await submit(new File([blob], '手绘草图.png', { type: 'image/png' }))
      close()
    } catch (err: any) {
      setBusy(false)
      setError(cleanError(err?.message) || '草图上传失败，请重试')
    }
  }
  return <Dialog open onOpenChange={open => { if (!open && !busy) close() }}>
    <DialogContent className="max-h-[96dvh] max-w-[920px] grid-cols-[minmax(0,1fr)] gap-3 overflow-y-auto"
      onKeyDown={(e) => {
        if (!(e.metaKey || e.ctrlKey) || busy) return
        if (e.key.toLowerCase() === 'z') {
          e.preventDefault()
          if (e.shiftKey) setCursor((c) => Math.min(history.length, c + 1))
          else setCursor((c) => Math.max(0, c - 1))
        }
      }}
      onInteractOutside={event => { if (busy || cursor > 0) event.preventDefault() }}>
      <DialogTitle>手绘草图</DialogTitle>
      <DialogDescription>{board ? '保存后会连到草图渲染节点，手动运行时才消耗积分。' : '画出物件的轮廓和细节，用色块指定配色。确认后会添加到待处理原图。'}</DialogDescription>
      <fieldset disabled={busy} className="flex flex-wrap items-center gap-2">
        <Button type="button" variant={erase ? 'outline' : 'default'} aria-pressed={!erase} onClick={() => setErase(false)}><PencilLine />画笔</Button>
        <Button type="button" variant={erase ? 'default' : 'outline'} aria-pressed={erase} onClick={() => setErase(true)}><Eraser />橡皮擦</Button>
        {Object.entries(colors).map(([name, ink]) => <button key={ink} type="button" title={name} aria-label={'画笔颜色：' + name} aria-pressed={!erase && color === ink}
          className="grid size-6 place-items-center rounded-full text-white" style={{ backgroundColor: ink }}
          onClick={() => { setColor(ink); setErase(false) }}>{!erase && color === ink && <Check size={14} />}</button>)}
        <ScrubField compact className="w-32" label="笔触粗细" min={2} max={36} value={size} suffix="px" onChange={setSize} />
        <Button type="button" className="ml-auto" size="icon" variant="outline" title="撤销（Ctrl/⌘+Z）" aria-label="撤销" disabled={!cursor} onClick={() => setCursor(cursor - 1)}><Undo2 /></Button>
        <Button type="button" size="icon" variant="outline" title="重做（Ctrl/⌘+Shift+Z）" aria-label="重做" disabled={cursor >= history.length} onClick={() => setCursor(cursor + 1)}><Redo2 /></Button>
        <Button type="button" size="icon" variant="outline" title="清空画布" aria-label="清空画布" disabled={!cursor} onClick={() => setCursor(0)}><Trash2 /></Button>
      </fieldset>
      <div className="grid place-items-center rounded-lg bg-panel p-2">
        <canvas ref={setCanvas} width={1600} height={1200} aria-label="草图画纸"
          className="block h-auto w-[min(100%,75dvh)] cursor-crosshair touch-none bg-white shadow-sm"
          onPointerDown={start} onPointerMove={move} onPointerUp={finish} onPointerCancel={finish} onLostPointerCapture={finish} />
      </div>
      <div className="flex flex-wrap items-center justify-end gap-3">
        {error && <span role="alert" className="mr-auto text-sm text-hot">{error}</span>}
        <Button type="button" variant="outline" onClick={close} disabled={busy}>取消</Button>
        <Button type="button" onClick={save} disabled={!cursor || busy}>{busy && <Loader2 className="animate-spin" />}{board ? '添加到画布' : '使用草图'}</Button>
      </div>
    </DialogContent>
  </Dialog>
}
