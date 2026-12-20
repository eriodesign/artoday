import type { LibraryAsset } from '@/api/library'

export type LibraryKind = 'image' | 'video' | 'audio' | 'pdf' | 'file'
export type LibraryFilter = Exclude<LibraryKind, 'file'> | 'other' | 'all'
export const libraryAccept = 'image/*,video/*,audio/*,application/pdf,.pdf,.mp3,.wav,.m4a,.flac,.ogg,.mov,.webm,.txt,.zip'

type MediaInfo = Pick<LibraryAsset, 'type' | 'mime_type' | 'name' | 'url'>
const ext = (name: string) => /\.([a-z0-9]{2,8})$/i.exec(name.split(/[?#]/)[0])?.[1]?.toLowerCase()

// Prefer the actual stored file over an editable name. Older rows can lack MIME
// metadata or have the default image type even for sound effects.
export function fileExtension(file: MediaInfo) {
  const suffix = ext(file.url) || ext(file.name)
  return suffix === 'jpeg' ? 'JPG' : suffix?.toUpperCase()
}

export function libraryKind(file: MediaInfo): LibraryKind {
  const mime = file.mime_type?.split(';')[0].trim().toLowerCase()
  if (mime === 'application/pdf') return 'pdf'
  if (mime?.startsWith('audio/')) return 'audio'
  if (mime?.startsWith('image/')) return 'image'
  const suffix = fileExtension(file)
  if (suffix && /^(MP3|WAV|M4A|AAC|FLAC|OGA|OGG|OPUS|WEBA|AIFF)$/.test(suffix)) return 'audio'
  if (mime?.startsWith('video/')) return 'video'
  if (suffix === 'PDF') return 'pdf'
  if (suffix && /^(MP4|WEBM|MOV|M4V|AVI|MKV|OGV)$/.test(suffix)) return 'video'
  if (suffix === 'TXT' || suffix === 'ZIP') return 'file'
  if (file.type === 'audio' || file.type === 'video' || file.type === 'pdf') return file.type
  if (suffix && /^(JPG|PNG|WEBP|GIF|AVIF|SVG|BMP|HEIC|TIFF?)$/.test(suffix)) return 'image'
  return file.type === 'image' ? 'image' : 'file'
}

export function uploadKind(file: File) {
  return libraryKind({ mime_type: file.type, type: '', name: file.name, url: '' })
}

export function acceptsLibraryFile(file: File) {
  return uploadKind(file) !== 'file' || /\.(txt|zip)$/i.test(file.name)
}

export function matchesLibraryFilter(file: MediaInfo, filter?: LibraryFilter) {
  return !filter || filter === 'all' || libraryKind(file) === (filter === 'other' ? 'file' : filter)
}

export function canPickAsset(file: MediaInfo, allowVideo = false, onlyVideo = false) {
  const kind = libraryKind(file)
  if (onlyVideo) return kind === 'video'
  return kind === 'image' || (allowVideo && kind === 'video')
}
