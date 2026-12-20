import { canvasToBlob } from './media'

export function printPixels(mm: number, dpi: number) {
  return Math.round(mm / 25.4 * dpi)
}

// Replace browser-supplied density rather than appending a second pHYs.
export function pngDensity(bytes: Uint8Array, dpi: number) {
  const chunk = new Uint8Array(21)
  const view = new DataView(chunk.buffer)
  view.setUint32(0, 9)
  chunk.set([112, 72, 89, 115], 4)
  view.setUint32(8, Math.round(dpi / .0254))
  view.setUint32(12, Math.round(dpi / .0254))
  chunk[16] = 1
  let crc = -1
  for (const byte of chunk.slice(4, 17)) {
    crc ^= byte
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0)
  }
  view.setUint32(17, ~crc)
  const parts = [bytes.slice(0, 33), chunk]
  const input = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  for (let i = 33; i < bytes.length;) {
    const end = i + input.getUint32(i) + 12
    if (input.getUint32(i + 4) !== 0x70485973) parts.push(bytes.slice(i, end))
    i = end
  }
  return new Blob(parts, { type: 'image/png' })
}

export async function exportArtwork(url: string, w: number, h: number, dpi: number) {
  if (!(w >= 1 && h >= 1 && w <= 10000 && h <= 10000 && w * h <= 24000000)) throw new Error('尺寸超出范围，请缩小到 2400 万像素以内')
  const image = new Image()
  image.crossOrigin = 'anonymous'
  image.src = url
  await image.decode()
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('无法创建画布')
  if (!dpi) {
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, w, h)
  }
  const scale = Math.min(w / image.naturalWidth, h / image.naturalHeight)
  const width = image.naturalWidth * scale, height = image.naturalHeight * scale
  ctx.drawImage(image, (w - width) / 2, (h - height) / 2, width, height)
  let blob = await canvasToBlob(canvas)
  if (dpi) blob = pngDensity(new Uint8Array(await blob.arrayBuffer()), dpi)
  const a = document.createElement('a')
  a.download = 'Artoday-' + w + 'x' + h + (dpi ? '-' + dpi + 'dpi' : '') + '.png'
  a.href = URL.createObjectURL(blob)
  a.click()
  window.setTimeout(() => URL.revokeObjectURL(a.href), 5000)
}
