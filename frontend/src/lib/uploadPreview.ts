/**
 * Runtime-only registry bridging local optimistic `blob:` previews from an uploading
 * `PendingElement` to the persisted `ImageElement`/`VideoElement`, plus upload retry hooks.
 * Never persisted in `canvas_json` (which must stay pure JSON without `blob:` URLs).
 */

interface PreviewEntry {
  blobUrl: string
  timer: ReturnType<typeof setTimeout>
}

const previews = new Map<string, PreviewEntry>()
const retries = new Map<string, () => void>()

export function revokePreview(blobUrl?: string) {
  if (!blobUrl || !blobUrl.startsWith('blob:')) return
  try {
    URL.revokeObjectURL(blobUrl)
  } catch {
    /* ignore */
  }
}

/**
 * Hand off a local `blob:` URL keyed by the final remote asset URL so `ImageNode`
 * can keep showing the instant local pixels until the remote CDN image finishes decoding.
 */
export function registerUploadPreview(remoteUrl: string, blobUrl: string, ttlMs = 60_000) {
  if (!remoteUrl || !blobUrl.startsWith('blob:')) return
  const prev = previews.get(remoteUrl)
  if (prev) {
    clearTimeout(prev.timer)
    if (prev.blobUrl !== blobUrl) revokePreview(prev.blobUrl)
  }
  const timer = setTimeout(() => {
    const cur = previews.get(remoteUrl)
    if (cur?.blobUrl === blobUrl) {
      previews.delete(remoteUrl)
      revokePreview(blobUrl)
    }
  }, ttlMs)
  previews.set(remoteUrl, { blobUrl, timer })
}

export function peekUploadPreview(remoteUrl: string | undefined): string | undefined {
  if (!remoteUrl) return undefined
  return previews.get(remoteUrl)?.blobUrl
}

export function releaseUploadPreview(remoteUrl: string | undefined) {
  if (!remoteUrl) return
  const entry = previews.get(remoteUrl)
  if (!entry) return
  clearTimeout(entry.timer)
  previews.delete(remoteUrl)
  revokePreview(entry.blobUrl)
}

export function registerUploadTask(pendingId: string, retry: () => void) {
  retries.set(pendingId, retry)
}

export function retryUploadTask(pendingId: string): boolean {
  const fn = retries.get(pendingId)
  if (!fn) return false
  fn()
  return true
}

export function clearUploadTask(pendingId: string) {
  retries.delete(pendingId)
}
