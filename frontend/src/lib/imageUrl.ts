// Keep the original URL in application state. Only display surfaces request a variant.
import { isCdnHost, isCdnUrl } from '@/lib/cdn'
const widths = [128, 256, 480, 800, 1280] as const
type ImageWidth = typeof widths[number]
const rasterImage = /\.(png|jpe?g|webp|gif)$/i

export function displayWidth(cssPixels: number): ImageWidth {
  const pixels = cssPixels * Math.min(window.devicePixelRatio || 1, 2)
  return widths.find((width) => width >= pixels) ?? 1280
}

function isStorage(url: URL) {
  return url.pathname.startsWith('/storage/') && (
    url.origin === window.location.origin || url.hostname === 'artoday.app' ||
    url.hostname === '127.0.0.1' || url.hostname === 'localhost'
  )
}

// The storage server redirects bare <img> requests to 480px for old clients.
// Opt out explicitly in the full-resolution viewer, retaining the signature.
export function originalImageSrc(original: string) {
  try {
    const url = new URL(original, window.location.origin)
    if (!isStorage(url)) return original
    if (url.pathname.startsWith('/storage/private/') && !url.searchParams.get('sig')) return undefined
    url.searchParams.delete('width')
    url.searchParams.delete('preview')
    url.searchParams.set('original', '1')
    return url.origin === window.location.origin ? url.pathname + url.search : url.href
  } catch {
    return original
  }
}

export function imageSrc(original: string | undefined, width: ImageWidth, remote?: string) {
  if (!original || /^(data:|blob:)/i.test(original)) return original
  try {
    const url = new URL(original, window.location.origin)
    const storage = isStorage(url)
    if (storage && url.pathname.startsWith('/storage/private/') && !url.searchParams.get('sig')) return undefined
    const cdn = isCdnHost(url.hostname)
    if (!storage && !cdn) return original
    if (!rasterImage.test(url.pathname)) return original
    if (storage && url.pathname.startsWith('/storage/generated/') && remote && isCdnUrl(remote)) {
      const copy = new URL(remote)
      if (rasterImage.test(copy.pathname)) {
        copy.searchParams.set('width', String(width))
        return copy.href
      }
    }
    url.searchParams.set('width', String(width))
    if (cdn) return url.href
    // Separate old CDN entries cached before /storage supported resizing.
    url.searchParams.set('preview', '1')
    if (url.hostname === 'artoday.app' && url.origin !== window.location.origin) return url.href
    return url.pathname + url.search + url.hash
  } catch {
    return original
  }
}

export function retryLocalPreview(img: HTMLImageElement, original: string, width: ImageWidth) {
  if (!isCdnUrl(img.src)) return
  const fallback = imageSrc(original, width)
  if (fallback?.startsWith('/storage/generated/') && fallback !== original) img.src = fallback
}

// A preview's naturalWidth is not the original pixel width. Read metadata only
// for older canvas items and linked files that have no dimensions yet.
export async function originalSize(original: string, img: HTMLImageElement) {
  const src = new URL(img.currentSrc || img.src)
  if (!isStorage(src) && !isCdnHost(src.hostname)) {
    return { width: img.naturalWidth, height: img.naturalHeight }
  }
  // Reuse the cached preview headers. A remote CDN image can also have a local copy.
  const local = isStorage(src) ? src.href : imageSrc(original, 128)
  if (!local || (!isStorage(src) && !local.startsWith('/storage/'))) return null
  try {
    const response = await fetch(local, { method: 'HEAD' })
    const width = Number(response.headers.get('X-Image-Width'))
    const height = Number(response.headers.get('X-Image-Height'))
    if (response.ok && width && height) return { width, height }
  } catch {
    // A missing metadata response need not block the displayed preview.
  }
  return null
}
