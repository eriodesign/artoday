import { ScrubField } from '@/components/ui/ScrubField'
import { imageSrc } from '@/lib/imageUrl'
import { useEffect, useRef, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import '@/styles/markEditor.css'
import { Sparkles, Brush, Eraser, Loader2, MessageSquarePlus, RectangleHorizontal, Trash2, X } from 'lucide-react'
import { toast } from '@/lib/toast'
import { useBoardStore } from '@/stores/board'
import { useStudioUi } from '@/stores/studioUi'
import { useStudioStore } from '@/stores/studio'
import { composeMarkedImage, uploadFile } from '@/lib/media'
import { studioActions } from '@/lib/studioActions'
import type { ImageElement } from '@/types/board'
import { ModelPicker } from './ModelPicker'

type Tool = 'brush' | 'rect' | 'eraser'
const MARK_COLOR = '#ff2d2d'

/**
 * Brush or select a rectangular edit area. Since the model has no mask input, send an annotated copy as a
 * second reference and let the server construct the prompt.
 */
export function MarkEditor() {
  const markId = useStudioUi((s) => s.markId)
  const close = () => useStudioUi.getState().openMark(null)
  const el = useBoardStore((s) => s.elements.find((e) => e.id === markId)) as ImageElement | undefined

  const deskRef = useRef<HTMLDivElement>(null)
  const imgRef = useRef<HTMLImageElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const drawing = useRef<{ x: number; y: number } | null>(null)
  const snapshot = useRef<ImageData | null>(null)
  const [tool, setTool] = useState<Tool>('brush')
  const [size, setSize] = useState(36)
  const [instruction, setInstruction] = useState('')
  const [model, setModel] = useState<string[]>(() => useStudioStore.getState().prefs.imageModels.slice(0, 1))
  const [hasMark, setHasMark] = useState(false)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    drawing.current = null
    snapshot.current = null
    setInstruction('')
    setHasMark(false)
  }, [markId])

  if (!markId || !el) return null

  const syncCanvas = () => {
    const img = imgRef.current
    const c = canvasRef.current
    if (!img || !c) return
    c.width = img.naturalWidth
    c.height = img.naturalHeight
  }

  const toLocal = (e: React.PointerEvent) => {
    const c = canvasRef.current!
    const r = c.getBoundingClientRect()
    return { x: ((e.clientX - r.left) / r.width) * c.width, y: ((e.clientY - r.top) / r.height) * c.height }
  }
  const scale = () => {
    const c = canvasRef.current!
    return c.width / c.getBoundingClientRect().width
  }

  const onDown = (e: React.PointerEvent) => {
    const c = canvasRef.current
    if (!c || busy || !e.isPrimary || e.button !== 0) return
    c.setPointerCapture(e.pointerId)
    const p = toLocal(e)
    drawing.current = p
    const ctx = c.getContext('2d')!
    if (tool === 'rect') {
      snapshot.current = ctx.getImageData(0, 0, c.width, c.height)
    } else {
      ctx.globalCompositeOperation = tool === 'eraser' ? 'destination-out' : 'source-over'
      ctx.strokeStyle = MARK_COLOR
      ctx.fillStyle = MARK_COLOR
      ctx.lineWidth = size * scale()
      ctx.lineCap = 'round'
      ctx.lineJoin = 'round'
      ctx.beginPath()
      ctx.arc(p.x, p.y, (size * scale()) / 2, 0, Math.PI * 2)
      ctx.fill()
      ctx.beginPath()
      ctx.moveTo(p.x, p.y)
    }
  }

  const onMove = (e: React.PointerEvent) => {
    const start = drawing.current
    const c = canvasRef.current
    if (!start || !c) return
    const ctx = c.getContext('2d')!
    const p = toLocal(e)
    if (tool === 'rect') {
      if (snapshot.current) ctx.putImageData(snapshot.current, 0, 0)
      ctx.globalCompositeOperation = 'source-over'
      ctx.fillStyle = MARK_COLOR
      ctx.fillRect(Math.min(start.x, p.x), Math.min(start.y, p.y), Math.abs(p.x - start.x), Math.abs(p.y - start.y))
    } else {
      ctx.lineTo(p.x, p.y)
      ctx.stroke()
    }
  }

  const onUp = () => {
    if (!drawing.current) return
    drawing.current = null
    snapshot.current = null
    const c = canvasRef.current
    if (!c) return
    // Inspect each pixel to catch tiny strokes made with a smaller brush.
    const data = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data
    let any = false
    for (let i = 3; i < data.length; i += 4) {
      if (data[i] > 0) { any = true; break }
    }
    setHasMark(any)
  }

  const clear = () => {
    const c = canvasRef.current
    if (!c) return
    c.getContext('2d')!.clearRect(0, 0, c.width, c.height)
    setHasMark(false)
  }

  const submit = async () => {
    const c = canvasRef.current
    if (!c || !hasMark || !instruction.trim() || busy) return
    setBusy(true)
    try {
      const blob = await composeMarkedImage(el.url, c)
      const asset = await uploadFile(blob, useBoardStore.getState().projectId, `${el.label ?? 'image'}-mark.png`)
      studioActions.inpaint(el.id, asset.url, instruction.trim(), model[0])
      close()
    } catch (err: any) {
      toast.error(err?.message || '提交失败')
    } finally {
      setBusy(false)
    }
  }

  /**
   * Place the annotated image on the canvas and send both references to chat so the user can write the
   * edit instruction before running.
   */
  const sendToChat = async () => {
    const c = canvasRef.current
    if (!c || !hasMark || busy) return
    setBusy(true)
    try {
      const blob = await composeMarkedImage(el.url, c)
      const asset = await uploadFile(blob, useBoardStore.getState().projectId, `${el.label ?? 'image'}-mark.png`)
      const st = useBoardStore.getState()
      const mark: ImageElement = {
        id: st.newId(),
        kind: 'image',
        url: asset.url,
        naturalW: asset.width ?? el.naturalW,
        naturalH: asset.height ?? el.naturalH,
        x: el.x + el.w + 32,
        y: el.y,
        w: el.w,
        h: el.h,
        label: st.nextLabel('image'),
        meta: { op: 'mark', sourceIds: [el.id], createdAt: Date.now() },
        createdAt: Date.now(),
      }
      st.addElements([mark])
      const studio = useStudioStore.getState()
      studio.setRole(mark.id, 'mark')
      studio.pin([el.id, mark.id])
      if (instruction.trim()) studio.setDraft(`${useStudioStore.getState().draft}${instruction.trim()}`)
      useStudioUi.getState().focusComposer()
      close()
    } catch (err: any) {
      toast.error(err?.message || '发送失败')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog.Root open onOpenChange={(open) => { if (!open && !busy) close() }}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[64] bg-[#14150e]/45 backdrop-blur-sm" />
        <Dialog.Content ref={deskRef} className="mark-desk"
          onPointerDownOutside={(event) => event.preventDefault()}
          onEscapeKeyDown={(event) => {
            const picker = deskRef.current?.querySelector<HTMLButtonElement>('.md-model[aria-expanded="true"]')
            if (event.isComposing || picker) event.preventDefault()
            if (!event.isComposing) picker?.click()
          }}>
          <div className="md-head">
            <Dialog.Title asChild><b><Brush size={18} />局部重绘</b></Dialog.Title>
            <span>{el.name || el.label}</span>
            <Dialog.Close aria-label="关闭" disabled={busy}><X size={17} /></Dialog.Close>
          </div>
          <div className="md-body">
            <div className="md-stage">
              <div className="md-art">
                <img ref={imgRef} src={imageSrc(el.url, 1280)} alt={el.name || el.label}
                  crossOrigin="anonymous" onLoad={syncCanvas} draggable={false} />
                <canvas ref={canvasRef} aria-label="标注画布"
                  onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp} />
              </div>
            </div>
            <fieldset className="md-side" disabled={busy}>
              <div className="md-line">
                <strong>标注区域</strong>
                <button type="button" onClick={clear} disabled={!hasMark}><Trash2 size={14} />清除标注</button>
              </div>
              <div className="md-toolset" role="group" aria-label="标注工具">
                {([['brush', Brush, '画笔'], ['rect', RectangleHorizontal, '框选'], ['eraser', Eraser, '橡皮']] as const).map(([k, Icon, label]) => (
                  <button key={k} type="button" aria-pressed={tool === k} onClick={() => setTool(k)}>
                    <Icon size={16} />{label}
                  </button>
                ))}
              </div>
              {tool !== 'rect' && (
                <ScrubField label="笔刷大小" min={8} max={120} value={size} suffix="px" onChange={setSize} />
              )}
              <Dialog.Description>
                {tool === 'rect' ? '拖动鼠标框选需要重绘的区域。' : tool === 'eraser' ? '涂抹红色区域，擦除多余的标注。' : '在图片上涂抹，红色区域将作为重绘参考。'}
              </Dialog.Description>
              <label className="md-prompt">
                重绘说明
                <textarea value={instruction} onChange={(e) => setInstruction(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                      e.preventDefault()
                      void submit()
                    }
                  }}
                  placeholder="描述标注区域的变化，例如将外套换成米白色" />
              </label>
              <div>
                <strong>重绘模型</strong>
                <ModelPicker modalities={['image']} value={model} onChange={setModel} align="end" className="md-model" />
              </div>
              <div className="md-actions">
                <button type="button" disabled={!hasMark} onClick={() => void sendToChat()}
                  title="将原图和标注图带入对话">
                  <MessageSquarePlus size={16} />发到对话
                </button>
                <button type="button" disabled={!hasMark || !instruction.trim()} onClick={() => void submit()}>
                  {busy ? <Loader2 className="size-4 animate-spin" /> : <Sparkles size={16} />}开始重绘
                </button>
              </div>
            </fieldset>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
