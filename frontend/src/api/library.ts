import http from '@/lib/http'
import type { LibraryFilter } from '@/lib/libraryMedia'
import type { TranscriptCue } from '@/api/viralVideo'

/** 素材库（账号级，跨项目 / 应用复用，CLAUDE.md §35 N1） */
export interface LibraryAsset {
  id: string
  type: string
  mime_type?: string | null
  file_size?: number | null
  source: 'upload' | 'external' | 'ai_generated' | string
  tags?: string
  name: string
  group: string | null
  favorite: boolean
  width: number | null
  height: number | null
  duration?: number | null
  poster_url?: string
  platform?: string
  author?: string
  transcript?: string
  transcript_cues?: TranscriptCue[]
  source_url?: string
  url: string
  created_at: string
}

/** photos = 上传和导入的实拍；favorites = 收藏的（含成品）；generated = 全部生成的图（含中间结果）；all = 实拍 + 收藏 */
export type LibraryScope = 'photos' | 'favorites' | 'generated' | 'all' | 'trash'

export const listLibrary = (params: { scope?: LibraryScope; group?: string; q?: string; type?: Exclude<LibraryFilter, 'all'>; limit?: number; before_id?: string }) =>
  http.get<any, { items: LibraryAsset[]; next_before_id: string | null }>('/assets', { params })

export const listAssetGroups = () => http.get<any, Array<{ name: string; count: number }>>('/assets/groups')

export const updateLibraryAsset = (id: string, patch: { tags?: string; group?: string | null; favorite?: boolean; name?: string; hidden?: boolean }) =>
  http.put<any, LibraryAsset>(`/assets/${id}`, { ...patch, group: patch.group === null ? '' : patch.group })

/** 结果页 / 画布上的成品只知道链接：按链接收藏进素材库（可以顺便放进某个商品分组） */
export const favoriteByUrl = (url: string, favorite = true, group?: string) =>
  http.post<any, LibraryAsset>('/assets/favorite', { url, favorite, ...(group ? { group } : {}) })

/** 上传到素材库（可直接放进分组） */
export const uploadToLibrary = (file: Blob, name: string, group?: string, tags?: string) => {
  const form = new FormData()
  form.append('file', file, name)
  if (group) form.append('group', group)
  if (tags) form.append('tags', tags)
  return http.post<any, LibraryAsset & { original_filename?: string }>('/assets/upload', form, { timeout: 120_000 })
}

export async function checkSavedMedia(paths: string[]) {
  const urls = [...new Set(paths)]
  const result: Record<string, 'available' | 'missing' | 'unknown'> = {}
  for (let i = 0; i < urls.length; i += 100) {
    Object.assign(result, await http.post('/assets/availability', { urls: urls.slice(i, i + 100) }))
  }
  return result
}
