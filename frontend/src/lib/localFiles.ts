import type { ConfigField } from '@/types/workflow'

export interface LocalFileRecord {
  name: string
  size: number
  type: string
  url: string
  lastModified: number
  kind?: 'image' | 'video' | 'file'
  width?: number
  height?: number
  duration?: number
}

const currentObjectUrls = new Set<string>()
const IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif|avif|svg|bmp|tiff?)$/i
const VIDEO_EXT_RE = /\.(mp4|webm|mov|m4v|avi|mkv|wmv|flv|ts|m2ts)$/i

export function normalizeFileUrl(url: string): string {
  const clean = url.trim()
  if (!clean) return clean
  if (clean.startsWith('/storage/')) return clean
  try {
    const parsed = new URL(clean)
    if (
      parsed.pathname.startsWith('/storage/') &&
      (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost' || parsed.hostname === location.hostname)
    ) {
      return `${parsed.pathname}${parsed.search}${parsed.hash}`
    }
  } catch {
    // Non-URL strings are handled by callers as-is.
  }
  return clean
}

export function mediaKindFromMime(type: string | null | undefined): 'image' | 'video' | 'file' {
  if (type?.startsWith('image/')) return 'image'
  if (type?.startsWith('video/')) return 'video'
  return 'file'
}

export function mediaKindFromName(name: string | null | undefined): 'image' | 'video' | 'file' {
  if (!name) return 'file'
  const clean = name.split('#')[0]?.split('?')[0] ?? name
  const lower = clean.toLowerCase()
  if (IMAGE_EXT_RE.test(lower)) return 'image'
  if (VIDEO_EXT_RE.test(lower)) return 'video'
  const urlKind = mediaKindFromUrl(name)
  if (urlKind) return urlKind
  return 'file'
}

function mediaKindFromUrl(value: string): 'image' | 'video' | null {
  try {
    const parsed = new URL(value)
    const host = parsed.hostname.toLowerCase()
    const path = parsed.pathname.toLowerCase()
    const query = parsed.searchParams
    const format = `${query.get('fm') ?? ''} ${query.get('format') ?? ''} ${query.get('type') ?? ''}`.toLowerCase()
    if (
      host.startsWith('images.') ||
      host.includes('image') ||
      host.includes('img') ||
      host.includes('picsum') ||
      path.includes('/image/') ||
      path.includes('/images/') ||
      path.includes('/photo') ||
      /\b(jpe?g|png|webp|gif|avif|svg)\b/.test(format)
    ) {
      return 'image'
    }
    if (
      host.includes('video') ||
      path.includes('/video/') ||
      path.includes('/videos/') ||
      /\b(mp4|webm|mov|m4v)\b/.test(format)
    ) {
      return 'video'
    }
  } catch {
    return null
  }
  return null
}

export function mediaKindFromFile(file: Pick<File, 'type' | 'name'>): 'image' | 'video' | 'file' {
  const mimeKind = mediaKindFromMime(file.type)
  if (mimeKind !== 'file') return mimeKind
  return mediaKindFromName(file.name)
}

function objectUrlRecord(file: File): LocalFileRecord {
  const url = URL.createObjectURL(file)
  currentObjectUrls.add(url)
  return {
    name: file.name,
    size: file.size,
    type: file.type,
    kind: mediaKindFromFile(file),
    url,
    lastModified: file.lastModified,
  }
}

export function localFileRecords(files: FileList | File[]): LocalFileRecord[] {
  return Array.from(files).map(objectUrlRecord)
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      if (typeof reader.result === 'string') resolve(reader.result)
      else reject(new Error('文件读取失败'))
    }
    reader.onerror = () => reject(new Error('文件读取失败'))
    reader.readAsDataURL(file)
  })
}

export async function localFileRecordsAsync(files: FileList | File[]): Promise<LocalFileRecord[]> {
  return Promise.all(Array.from(files).map(async (file) => {
    const base = {
      name: file.name,
      size: file.size,
      type: file.type,
      kind: mediaKindFromFile(file),
      lastModified: file.lastModified,
    }
    if (base.kind !== 'image') return objectUrlRecord(file)
    try {
      return { ...base, url: await readFileAsDataUrl(file) }
    } catch {
      return objectUrlRecord(file)
    }
  }))
}

export function linkedFileRecord(url: string): LocalFileRecord {
  const cleanUrl = normalizeFileUrl(url)
  const name = cleanUrl.split('/').pop()?.split('?')[0] || cleanUrl
  const kind = mediaKindFromName(cleanUrl)
  const type = kind === 'image'
    ? 'image/linked'
    : kind === 'video'
      ? 'video/linked'
      : 'application/octet-stream'
  return {
    name,
    size: 0,
    type,
    kind: kind === 'file' ? undefined : kind,
    url: cleanUrl,
    lastModified: Date.now(),
  }
}

export function fileMediaKind(file: File): 'image' | 'video' | null {
  const kind = mediaKindFromFile(file)
  if (kind === 'image' || kind === 'video') return kind
  return null
}

export function fileMatchesAccept(file: File, accept?: 'image' | 'video' | 'any'): boolean {
  if (!accept || accept === 'any') return true
  return fileMediaKind(file) === accept
}

export function isUsableLocalFileUrl(url: string | null | undefined): boolean {
  if (!url) return false
  const normalized = normalizeFileUrl(url)
  return !normalized.startsWith('blob:') || currentObjectUrls.has(normalized)
}

export function isUsableFileRecord(file: LocalFileRecord | null | undefined): file is LocalFileRecord {
  return !!file && isUsableLocalFileUrl(file.url)
}

export function fileRecordsPreviewPayload(records: LocalFileRecord[] | null | undefined) {
  const usable = records?.filter(isUsableFileRecord) ?? []
  const firstImage = usable.find((file) => mediaKindFromRecordLike(file) === 'image')
  const firstVideo = usable.find((file) => mediaKindFromRecordLike(file) === 'video')
  if (firstImage) return { imageUrl: normalizeFileUrl(firstImage.url), text: firstImage.name }
  if (firstVideo) return { videoUrl: normalizeFileUrl(firstVideo.url), text: firstVideo.name }
  if (usable.length) return { fileUrl: normalizeFileUrl(usable[0].url), text: usable[0].name }
  if (records?.length) return { text: records[0].name }
  return null
}

function mediaKindFromRecordLike(file: Pick<LocalFileRecord, 'kind' | 'type' | 'name' | 'url'>) {
  if (file.kind === 'image' || file.kind === 'video') return file.kind
  const mimeKind = mediaKindFromMime(file.type)
  if (mimeKind !== 'file') return mimeKind
  const nameKind = mediaKindFromName(file.name)
  if (nameKind !== 'file') return nameKind
  return mediaKindFromName(file.url)
}

export function firstCompatibleFileField(fields: ConfigField[], files: File[]): ConfigField | null {
  return fields.find((field) => {
    if (field.kind !== 'file_list') return false
    const selected = field.multiple ? files : files.slice(0, 1)
    return selected.length > 0 && selected.every((file) => fileMatchesAccept(file, field.accept))
  }) ?? null
}
