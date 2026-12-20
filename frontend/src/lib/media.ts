import { uploadAsset, type UploadedAsset } from '@/api/engine'

/**
 * Rewrite absolute local backend URLs to same-origin /storage/... for the Vite proxy, as in
 * localFiles.ts.
 */
export function normalizeMediaUrl(url: string): string {
  if (!url) return url
  try {
    const u = new URL(url, window.location.origin)
    if ((u.hostname === '127.0.0.1' || u.hostname === 'localhost') && u.pathname.startsWith('/storage/')) {
      return u.pathname + u.search
    }
  } catch {
    /* keep */
  }
  return url
}

export function loadImageSize(url: string): Promise<{ w: number; h: number }> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve({ w: img.naturalWidth, h: img.naturalHeight })
    img.onerror = () => reject(new Error('图片加载失败'))
    img.src = url
  })
}

export function loadVideoMeta(url: string): Promise<{ w: number; h: number; duration: number }> {
  return new Promise((resolve, reject) => {
    const v = document.createElement('video')
    v.preload = 'metadata'
    v.muted = true
    v.onloadedmetadata = () => resolve({ w: v.videoWidth, h: v.videoHeight, duration: v.duration })
    v.onerror = () => reject(new Error('视频加载失败'))
    v.src = url
  })
}

export function fileMediaKind(file: File): 'image' | 'video' | null {
  if (file.type.startsWith('image/')) return 'image'
  if (file.type.startsWith('video/')) return 'video'
  if (/\.(png|jpe?g|webp|gif|bmp|avif)$/i.test(file.name)) return 'image'
  if (/\.(mp4|mov|webm|m4v)$/i.test(file.name)) return 'video'
  return null
}

export async function uploadFile(
  file: Blob,
  projectId: string | null,
  name?: string,
  onProgress?: (pct: number) => void,
): Promise<UploadedAsset> {
  const res = await uploadAsset(file, projectId, name, onProgress)
  return { ...res, url: normalizeMediaUrl(res.url) }
}

export function canvasToBlob(canvas: HTMLCanvasElement, type = 'image/png', quality?: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    try {
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('画面导出失败'))), type, quality)
    } catch {
      reject(new Error('素材跨域无法读取像素，请先下载后重新上传为本地素材'))
    }
  })
}

/** Capture the decoded frame the user has paused on, without seeking or downloading again. */
export async function currentVideoFrame(v: HTMLVideoElement): Promise<Blob> {
  const canvas = document.createElement('canvas')
  canvas.width = v.videoWidth
  canvas.height = v.videoHeight
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('浏览器不支持 canvas')
  ctx.drawImage(v, 0, 0)
  return canvasToBlob(canvas, 'image/jpeg', 0.95)
}

/**
 * Extract a frame by time in seconds or with first or last. Local /storage videos are readable. Report a
 * clear error when cross-origin content taints the canvas.
 */
export function captureVideoFrame(url: string, at: number | 'first' | 'last'): Promise<{ blob: Blob; w: number; h: number }> {
  return new Promise((resolve, reject) => {
    const v = document.createElement('video')
    v.crossOrigin = 'anonymous'
    v.preload = 'auto'
    v.muted = true
    v.playsInline = true
    let settled = false
    const fail = (msg: string) => {
      if (settled) return
      settled = true
      reject(new Error(msg))
    }
    v.onerror = () => fail('视频加载失败，无法截帧')
    v.onloadedmetadata = () => {
      const d = Number.isFinite(v.duration) ? v.duration : 0
      const t = at === 'first' ? 0.05 : at === 'last' ? Math.max(0, d - 0.08) : Math.min(Math.max(0, at), Math.max(0, d - 0.05))
      v.currentTime = t
    }
    v.onseeked = async () => {
      if (settled) return
      try {
        const blob = await currentVideoFrame(v)
        settled = true
        resolve({ blob, w: v.videoWidth, h: v.videoHeight })
      } catch (err: any) {
        fail(err?.message || '截帧失败')
      }
    }
    window.setTimeout(() => fail('视频加载超时，无法截帧'), 30_000)
    v.src = url
  })
}

/**
 * Overlay the red brush or selection box on a copy of the original to supply the second inpainting
 * reference.
 */
export async function composeMarkedImage(imageUrl: string, mask: HTMLCanvasElement, maxSide = 2048): Promise<Blob> {
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const i = new Image()
    i.crossOrigin = 'anonymous'
    i.onload = () => resolve(i)
    i.onerror = () => reject(new Error('原图加载失败'))
    i.src = imageUrl
  })
  const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight))
  const w = Math.round(img.naturalWidth * scale)
  const h = Math.round(img.naturalHeight * scale)
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d')!
  ctx.drawImage(img, 0, 0, w, h)
  ctx.globalAlpha = 0.55
  ctx.drawImage(mask, 0, 0, w, h)
  ctx.globalAlpha = 1
  return canvasToBlob(canvas, 'image/png')
}

export function downloadBlob(blob: Blob, filename: string) {
  const href = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = href
  a.download = filename
  a.click()
  window.setTimeout(() => URL.revokeObjectURL(href), 5_000)
}

export async function downloadMedia(url: string, filename: string) {
  try {
    const resp = await fetch(url)
    const blob = await resp.blob()
    downloadBlob(blob, filename)
  } catch {
    window.open(url, '_blank', 'noopener')
  }
}

export function extFromUrl(url: string, fallback: string): string {
  const m = /\.([a-z0-9]{2,5})(?:\?|#|$)/i.exec(url)
  return m ? m[1].toLowerCase() : fallback
}
