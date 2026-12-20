import type { StudioMode } from '@/stores/studio'

/**
 * 访客草稿（设计稿 02 / 03「发送后登录 / 注册」）：没登录也能写需求、附图，按「开始」才弹登录。
 * 草稿先放内存（页面内切换登录态时组件会重新挂载），再尽量写进 sessionStorage（刷新、/login 跳转也还在）；
 * 图片太大写不进去时只留文字。登录后首页读出来：autoSubmit = 按过「开始」，恢复后直接发送。
 */
export interface GuestDraft {
  text: string
  mode: StudioMode | null
  images: Array<{ name: string; dataUrl: string }>
  autoSubmit?: boolean
}

const KEY = 'artoday.home.draft'
/** sessionStorage 每个源大约 5MB，留一点余量 */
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
    // 无痕模式 / 配额满：只留内存里的一份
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
    // 拿不到存储
  }
  return null
}

export function clearDraft() {
  mem = null
  try { sessionStorage.removeItem(KEY) } catch { /* 拿不到存储 */ }
}

/** 关掉登录弹窗没登录：草稿留着，但不再自动发送 */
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
