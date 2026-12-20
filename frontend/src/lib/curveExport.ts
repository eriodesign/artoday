import type { FlowValue } from '@/api/flows'
import { canvasToBlob, downloadBlob, normalizeMediaUrl } from './media'
import { curveTable, validCurve } from './toneCurve'

// Use the original image and the same sRGB transfer table as CurveTransfer.
async function renderCurve(file: FlowValue, table: number[]) {
  const image = new Image()
  image.crossOrigin = 'anonymous'
  const urls = [file.url, file.remote_url].filter((url): url is string => !!url)
  for (const url of new Set(urls.map(normalizeMediaUrl))) {
    image.src = url
    try {
      await image.decode()
      break
    } catch { /* Try the alternate source. */ }
  }
  const { naturalWidth: w, naturalHeight: h } = image
  if (!w || !h) throw new Error('无法读取原图，请重新上传图片')
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  try {
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    if (!ctx) throw new Error('浏览器无法处理该尺寸的图片')
    ctx.drawImage(image, 0, 0)
    const rows = Math.max(1, Math.floor(1_048_576 / w))
    for (let y = 0; y < h; y += rows) {
      const strip = ctx.getImageData(0, y, w, Math.min(rows, h - y))
      const pixels = strip.data
      for (let i = 0; i < pixels.length; i += 4) {
        pixels[i] = table[pixels[i]]
        pixels[i + 1] = table[pixels[i + 1]]
        pixels[i + 2] = table[pixels[i + 2]]
      }
      ctx.putImageData(strip, 0, y)
    }
    return await canvasToBlob(canvas)
  } finally {
    canvas.width = canvas.height = 0
  }
}

export async function downloadCurves(files: FlowValue[], curve: number[]) {
  if (!files.length || !validCurve(curve)) throw new Error('请检查原图和曲线参数')
  const table = curveTable(curve)
  if (files.length === 1) return downloadBlob(await renderCurve(files[0], table), '曲线调色.png')
  const { default: JSZip } = await import('jszip')
  const zip = new JSZip()
  for (const [i, file] of files.entries()) {
    zip.file('曲线调色-' + String(i + 1).padStart(2, '0') + '.png', await renderCurve(file, table))
  }
  downloadBlob(await zip.generateAsync({ type: 'blob' }), '曲线调色.zip')
}
