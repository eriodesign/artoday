import { writePsd, type Layer } from 'ag-psd'
import { composeLayers, layerName } from '@/lib/layers'
import type { BoardElement } from '@/types/board'

type Rect = { x: number; y: number; w: number; h: number }

async function blobToCanvas(blob: Blob): Promise<HTMLCanvasElement> {
  const bmp = await createImageBitmap(blob)
  const c = document.createElement('canvas')
  c.width = bmp.width
  c.height = bmp.height
  c.getContext('2d')!.drawImage(bmp, 0, 0)
  bmp.close()
  return c
}

/**
 * 分层导出 PSD（拆图层的结果、画板里的设计）：每个元素一层，按画布上的图层顺序（底 → 顶），
 * 位置、旋转、翻转、不透明度和画布上一致；画板底色作为最底下的「背景」层。文字栅格化成图层，图层名是文字内容。
 */
export async function exportPsd(els: BoardElement[], opts: { clip?: Rect | null; background?: string; name: string }) {
  const layers = els.filter((e) => (e.kind === 'image' || e.kind === 'video' || (e.kind === 'text' && e.tone === 'plain')))
  if (!layers.length) throw new Error('没有可以导出的图层（支持图片、视频画面和设计文字）')
  // 先合成整张拿到统一的范围和尺寸，再逐层按同一范围渲染，保证每层对齐
  const full = await composeLayers(layers, { clip: opts.clip, background: opts.background })
  const box = full.box
  const children: Layer[] = []
  if (opts.background) {
    const bg = document.createElement('canvas')
    bg.width = full.w
    bg.height = full.h
    const ctx = bg.getContext('2d')!
    ctx.fillStyle = opts.background
    ctx.fillRect(0, 0, bg.width, bg.height)
    children.push({ name: '背景', canvas: bg })
  }
  for (const el of layers) {
    // One resolution for every layer, including text-only and hidden layers.
    const one = await composeLayers([{ ...el, hidden: false, opacity: 1 }], { clip: { ...box, pixelSize: { w: full.w, h: full.h } } })
    children.push({ name: layerName(el).slice(0, 60) || '图层', canvas: await blobToCanvas(one.blob), opacity: el.opacity ?? 1, hidden: !!el.hidden })
  }
  const merged = await blobToCanvas(full.blob)
  const buf = writePsd({ width: full.w, height: full.h, children, canvas: merged })
  const url = URL.createObjectURL(new Blob([buf], { type: 'image/vnd.adobe.photoshop' }))
  const a = document.createElement('a')
  a.href = url
  a.download = `${opts.name}.psd`
  a.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 4000)
}
