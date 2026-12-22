import type { DetailLayout } from './detailBoard'
import { originalImageSrc } from './imageUrl'
import { canvasToBlob, normalizeMediaUrl } from './media'

async function original(source: string | undefined, signal: AbortSignal) {
  const url = source && originalImageSrc(normalizeMediaUrl(source))
  if (!url || signal.aborted) return null
  const controller = new AbortController()
  const abort = () => controller.abort()
  const timer = setTimeout(abort, 45_000)
  signal.addEventListener('abort', abort)
  try {
    const response = await fetch(url, { signal: controller.signal })
    return response.ok ? await response.blob() : null
  } catch {
    return null
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', abort)
  }
}

// Only hold one decoded source image at a time. A ZIP uses a fresh, unpadded
// canvas for each column so even a large portfolio can fit on a small device.
export async function exportDetailBoard(
  layout: DetailLayout, separate: boolean, signal: AbortSignal, onProgress: (completed: number) => void,
) {
  if (!layout.measured || layout.columns.length !== 3) throw new Error('至少选择三张图片')
  const { gap, columnWidth } = layout
  const order = layout.columns.flatMap(column => column.tiles)
  const requests = new Map<number, Promise<Blob | null>>()
  const controller = new AbortController()
  const abort = () => controller.abort()
  let completed = 0
  // Fetch a small window of compressed originals. A shared boundary tile
  // stays in this window across columns, including when exporting a ZIP.
  const nextImage = async () => {
    signal.throwIfAborted()
    for (const tile of order.slice(completed, completed + 3)) {
      if (!requests.has(tile.number)) requests.set(tile.number, original(tile.image.url, controller.signal))
    }
    const { number } = order[completed]
    const blob = await requests.get(number)
    if (order[completed + 1]?.number !== number) requests.delete(number)
    signal.throwIfAborted()
    if (!blob) throw new Error('原图读取失败，请重试')
    return createImageBitmap(blob).catch(() => { throw new Error('原图读取失败，请重试') })
  }
  const paint = async (columns: DetailLayout['columns'], width: number, height: number) => {
    const maxPixels = navigator.maxTouchPoints > 0 ? 16_000_000 : 48_000_000
    if (height > 32_767 || width * height > maxPixels) throw new Error('画面过大，请减小单列宽度或分列下载')
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    try {
      const ctx = canvas.getContext('2d', { alpha: false })
      if (!ctx) throw new Error('画面导出失败')
      ctx.fillStyle = '#fff'
      ctx.fillRect(0, 0, width, height)
      ctx.imageSmoothingQuality = 'high'
      for (const [index, column] of columns.entries()) {
        let top = 0
        for (const tile of column.tiles) {
          const image = await nextImage()
          try {
            signal.throwIfAborted()
            ctx.drawImage(image, index * (columnWidth + gap), top, columnWidth, tile.height)
          } finally {
            image.close()
          }
          top += tile.height
          onProgress(++completed)
        }
      }
      return await canvasToBlob(canvas, 'image/jpeg', 0.95)
    } finally {
      canvas.width = canvas.height = 0
    }
  }
  signal.throwIfAborted()
  signal.addEventListener('abort', abort)
  try {
    if (!separate) return await paint(layout.columns, layout.width, layout.height)
    const { default: JSZip } = await import('jszip')
    const zip = new JSZip()
    for (const [i, column] of layout.columns.entries()) {
      zip.file('Artoday-0' + (i + 1) + '.jpg', await paint([column], columnWidth, column.height))
    }
    signal.throwIfAborted()
    return await zip.generateAsync({ type: 'blob' })
  } finally {
    abort()
    signal.removeEventListener('abort', abort)
  }
}
