import type { StudioMode } from '@/stores/studio'

/**
 * Guests can attach images and write before signing in. Keep the draft in memory across remounts and in
 * sessionStorage across reloads when possible. Fall back to text for oversized images. Resume only if
 * autoSubmit was set by Start.
 */
export interface GuestDraft {
  text: string
  mode: StudioMode | null
  images: Array<{ name: string; dataUrl: string }>
  autoSubmit?: boolean
}

const KEY = 'artoday.home.draft'
/** Leave headroom below the typical 5 MB per-origin sessionStorage limit. */
const MAX_BYTES = 4_500_000
let mem: GuestDraft | null = null

export function saveDraft(d: GuestDraft) {
  const empty = !d.text.trim() && !d.images.length
  mem = empty && !d.autoSubmit ? null : d
  try {
    if (!mem) { sessionStorage.removeItem(KEY); return }
    let raw = JSON.stringify(mem)
    if (raw.length > MAX_BYTES) raw = JSON.stringify({ ...mem, images: [] })
    sessionStorage.setItem(KEY, raw)
  } catch {
    // Keep an in-memory copy in private mode or when storage is full.
  }
}

export function loadDraft(): GuestDraft | null {
  if (mem) return mem
  try {
    const v = JSON.parse(sessionStorage.getItem(KEY) || 'null')
    if (v && typeof v.text === 'string') {
      mem = { text: v.text, mode: v.mode ?? null, images: Array.isArray(v.images) ? v.images : [], autoSubmit: !!v.autoSubmit }
      return mem
    }
  } catch {
    // Storage is unavailable.
  }
  return null
}

export function clearDraft() {
  mem = null
  try { sessionStorage.removeItem(KEY) } catch { /* Storage is unavailable. */ }
}

/** If sign-in is dismissed, retain the draft and cancel automatic submission. */
export function cancelAutoSubmit() {
  const d = loadDraft()
  if (d?.autoSubmit) saveDraft({ ...d, autoSubmit: false })
}

export function hasPendingSubmit() {
  return !!loadDraft()?.autoSubmit
}

export const MODE_NAME: Record<string, string> = { agent: '智能体模式', image: '图像模式', video: '视频模式' }

export function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(String(r.result))
    r.onerror = () => reject(r.error)
    r.readAsDataURL(file)
  })
}

export async function dataUrlToFile(dataUrl: string, name: string): Promise<File> {
  const blob = await (await fetch(dataUrl)).blob()
  return new File([blob], name, { type: blob.type || 'image/png' })
}
