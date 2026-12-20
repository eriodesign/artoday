import http from '@/lib/http'
import type { LibraryFilter } from '@/lib/libraryMedia'
import type { TranscriptCue } from '@/api/viralVideo'

/** Account-wide assets shared across projects and apps. */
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

/**
 * photos includes uploads and imports. favorites includes saved outputs. generated includes intermediate
 * results. all combines photos and favorites.
 */
export type LibraryScope = 'photos' | 'favorites' | 'generated' | 'all' | 'trash'

export const listLibrary = (params: { scope?: LibraryScope; group?: string; q?: string; type?: Exclude<LibraryFilter, 'all'>; limit?: number; before_id?: string }) =>
  http.get<any, { items: LibraryAsset[]; next_before_id: string | null }>('/assets', { params })

export const listAssetGroups = () => http.get<any, Array<{ name: string; count: number }>>('/assets/groups')

export const updateLibraryAsset = (id: string, patch: { tags?: string; group?: string | null; favorite?: boolean; name?: string; hidden?: boolean }) =>
  http.put<any, LibraryAsset>(`/assets/${id}`, { ...patch, group: patch.group === null ? '' : patch.group })

/** Save a result or canvas output to favorites by URL, optionally in a product group. */
export const favoriteByUrl = (url: string, favorite = true, group?: string) =>
  http.post<any, LibraryAsset>('/assets/favorite', { url, favorite, ...(group ? { group } : {}) })

/** Upload an asset and optionally assign it to a group. */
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
