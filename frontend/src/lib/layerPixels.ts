import { canvasToBlob } from './media'
import { composeLayers, layerPixels, rotatedRect } from './layers'
import type { ImageElement } from '@/types/board'
import type { LayerSelection } from './layerStack'

// Split the displayed pixels, not the thumbnail. Rasterize the transform once,
// then quantize the selection to the same pixel boundaries for both halves.
export async function cutLayer(el: ImageElement, rect: LayerSelection) {
  const box = rotatedRect(el)
  const { blob, w, h } = await composeLayers([{ ...el, opacity: 1 }], { clip: { ...box, pixelSize: layerPixels(el) } })
  const sx = w / box.w
  const sy = h / box.h
  const left = Math.max(0, Math.round((rect.x - box.x) * sx))
  const top = Math.max(0, Math.round((rect.y - box.y) * sy))
  const width = Math.min(w, Math.round((rect.x + rect.w - box.x) * sx)) - left
  const height = Math.min(h, Math.round((rect.y + rect.h - box.y) * sy)) - top
  if (width < 1 || height < 1 || (!rect.path && width === w && height === h)) throw new Error('请框选图片的一部分')
  const base = document.createElement('canvas')
  const part = document.createElement('canvas')
  base.width = w
  base.height = h
  part.width = width
  part.height = height
  const ctx = base.getContext('2d')!
  const bitmap = await createImageBitmap(blob)
  ctx.drawImage(bitmap, 0, 0)
  bitmap.close()
  const selected = part.getContext('2d', { willReadFrequently: !!rect.path })!
  if (!rect.path) {
    selected.drawImage(base, left, top, width, height, 0, 0, width, height)
    ctx.clearRect(left, top, width, height)
  } else {
    selected.beginPath()
    for (const point of rect.path) selected.lineTo((point.x - box.x) * sx - left, (point.y - box.y) * sy - top)
    selected.closePath()
    selected.fill('evenodd')
    // Partition pixels exactly once. Two antialiased alpha masks leave a translucent seam on recomposition.
    let count = 0
    for (let y = 0; y < height; y += 128) {
      const rows = Math.min(128, height - y)
      const pixels = ctx.getImageData(left, top + y, width, rows)
      const mask = selected.getImageData(0, y, width, rows)
      const src = new Uint32Array(pixels.data.buffer)
      const dest = new Uint32Array(mask.data.buffer)
      for (let i = 0; i < src.length; i++) {
        if (mask.data[i * 4 + 3] >= 128 && pixels.data[i * 4 + 3]) {
          dest[i] = src[i]
          src[i] = 0
          count++
        } else dest[i] = 0
      }
      selected.putImageData(mask, 0, y)
      ctx.putImageData(pixels, left, top + y)
    }
    if (!count || count === w * h) throw new Error('请框选图片的一部分')
  }
  const [rest, cut] = await Promise.all([canvasToBlob(base), canvasToBlob(part)])
  return [
    { file: rest, x: box.x, y: box.y, w: box.w, h: box.h, naturalW: w, naturalH: h },
    { file: cut, x: box.x + left / sx, y: box.y + top / sy, w: width / sx, h: height / sy, naturalW: width, naturalH: height },
  ]
}
