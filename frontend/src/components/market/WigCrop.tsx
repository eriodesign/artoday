import { useRef, useState, type PointerEvent } from 'react'
import { Crop } from 'lucide-react'
import type { FlowValue } from '@/api/flows'
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '@/components/ui/dialog'
import { originalImageSrc } from '@/lib/imageUrl'
import { canvasToBlob, uploadFile } from '@/lib/media'
import { cropBoxToPixels, moveCropBox, resizeCropBox, type CropBox } from '@/lib/workflowCrop'
import { cleanError } from '@/lib/brand'
import { Button } from '@/components/ui/button'

const corners = ['nw', 'ne', 'sw', 'se'] as const
type Handle = typeof corners[number] | 'move'

// Work on a copy at original pixel dimensions. Only the selected product
// enters the graph, so a collage never becomes a second image reference.
export function WigCrop({ source, change }: { source: FlowValue; change: (next: FlowValue) => void }) {
  const [open, show] = useState(false)
  const [busy, working] = useState(false)
  const [error, fail] = useState('')
  const [loaded, ready] = useState(false)
  const [box, setBox] = useState<CropBox>({ x: 0, y: 0, width: 50, height: 50 })
  const img = useRef<HTMLImageElement>(null)
  const drag = useRef<{ handle: Handle; box: CropBox; x: number; y: number } | undefined>(undefined)
  const start = (e: PointerEvent<HTMLDivElement>) => {
    if (busy) return
    e.currentTarget.setPointerCapture(e.pointerId)
    const handle = (e.target as HTMLElement).dataset.corner as Handle || 'move'
    drag.current = { handle, box, x: e.clientX, y: e.clientY }
  }
  const move = (e: PointerEvent<HTMLDivElement>) => {
    if (!drag.current || !img.current) return
    const { handle, box: initial, x, y } = drag.current
    const { width, height } = img.current.getBoundingClientRect()
    const dx = (e.clientX - x) * 100 / width
    const dy = (e.clientY - y) * 100 / height
    setBox(handle === 'move' ? moveCropBox(initial, dx, dy) : resizeCropBox(initial, handle, dx, dy, 'free'))
  }
  const crop = async () => {
    if (!img.current || busy || !loaded) return
    working(true)
    fail('')
    const canvas = document.createElement('canvas')
    try {
      const { x, y, width, height } = cropBoxToPixels(box, img.current.naturalWidth, img.current.naturalHeight)
      canvas.width = width
      canvas.height = height
      const context = canvas.getContext('2d')
      if (!context) throw new Error('浏览器无法处理该尺寸的图片')
      context.drawImage(img.current, x, y, width, height, 0, 0, width, height)
      const file = await uploadFile(await canvasToBlob(canvas), null, 'wig-crop.png')
      change({ kind: 'image', url: file.url, width, height, label: 'wig-crop.png' })
      show(false)
    } catch (err) {
      fail(cleanError(err instanceof Error ? err.message : '') || '切图失败')
    } finally {
      canvas.width = canvas.height = 0
      working(false)
    }
  }
  return <>
    <button type="button" className="mk-secondary w-full" onClick={() => { fail(''); ready(false); show(true) }}><Crop size={14} />裁出单款假发</button>
    <Dialog open={open} onOpenChange={next => { if (!busy) show(next) }}>
      <DialogContent className="max-h-[92dvh] overflow-auto sm:max-w-lg">
        <DialogTitle>裁出单款假发</DialogTitle>
        <DialogDescription>拖动选框和四角，只保留一款。原图仍在素材库。</DialogDescription>
        <div className="relative mx-auto w-fit max-w-full select-none overflow-hidden rounded-lg">
          <img ref={img} src={originalImageSrc(source.url!)} alt="假发实拍图" crossOrigin="anonymous"
            draggable={false} onLoad={() => ready(true)} onError={() => fail('无法读取原图，请重新上传图片')}
            className="block max-h-[50dvh] max-w-full" />
          {loaded && <div className="absolute cursor-move touch-none border-2 border-white shadow-[0_0_0_1000px_#0008]"
            style={{ left: box.x + '%', top: box.y + '%', width: box.width + '%', height: box.height + '%' }}
            onPointerDown={start} onPointerMove={move} onLostPointerCapture={() => { drag.current = undefined }}>
            {corners.map(corner => <span key={corner} data-corner={corner} className="absolute grid size-8 place-items-center"
              style={{ cursor: corner + '-resize', [corner[0] === 'n' ? 'top' : 'bottom']: -13, [corner[1] === 'w' ? 'left' : 'right']: -13 }}>
              <span className="pointer-events-none size-3 rounded-full border border-black/25 bg-white" />
            </span>)}
          </div>}
        </div>
        <div className="grid grid-cols-4 gap-1">
          {['左上', '右上', '左下', '右下'].map((label, i) => <Button key={label} type="button" variant="outline" disabled={busy}
            onClick={() => setBox({ x: i % 2 * 50, y: Math.floor(i / 2) * 50, width: 50, height: 50 })}>{label}</Button>)}
        </div>
        {error && <p role="alert" className="text-sm text-red-500">{error}</p>}
        <Button type="button" disabled={!loaded || busy} onClick={crop}>{busy ? '切图中…' : '使用裁图'}</Button>
      </DialogContent>
    </Dialog>
  </>
}
