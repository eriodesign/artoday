import type { ImportEvent } from '@/lib/videoImportProgress'
import { postVideoStream } from './videoStream'
import http from '@/lib/http'
import { communityFeed, type CommunityPost } from '@/api/community'
import type { LibraryAsset } from '@/api/library'
import { normalizeMediaUrl } from '@/lib/media'
import { extractSocialVideoUrl, type ViralVideoRef } from '@/lib/viralVideo'

export interface TranscriptCue {
  start: number
  end: number
  text: string
}

/** Half-open intervals relative to the cropped asset's origin. */
export function clipTranscriptCues(cues: TranscriptCue[] | undefined, start: number, end: number) {
  return cues?.filter(cue => cue.end > start && cue.start < end).map(cue => ({
    start: Number((Math.max(start, cue.start) - start).toFixed(3)),
    end: Number((Math.min(end, cue.end) - start).toFixed(3)),
    text: cue.text,
  }))
}

/** Same fallback as /import/video-link, before an unavailable data source is queried. */
export function videoUploadHint(raw: string): string {
  const target = raw.match(/https?:\/\/[^\s<>'"\)\]\},，。！？；：]+/i)?.[0]
  if (!target) return ''
  try {
    const host = new URL(target).hostname.replace(/\.$/, '')
    if (/(^|\.)(youtube\.com|youtu\.be)$/.test(host)) return 'YouTube 链接暂不支持直接导入，请上传本地视频。本次未扣费。'
  } catch { /* Server reports malformed URLs. */ }
  return ''
}

export interface ImportedVideoLink {
  id?: string
  asset_id: string
  url: string
  poster_url?: string
  platform: 'tiktok' | 'instagram' | 'youtube' | 'douyin' | 'direct' | string
  title: string
  author?: string
  duration: number
  width: number
  height: number
  transcript?: string
  transcript_cues?: TranscriptCue[]
  source_url: string
  cached?: boolean
}

export interface TrimmedVideoResult {
  id?: string
  asset_id: string
  url: string
  poster_url?: string
  duration: number
  width: number
  height: number
  start_sec: number
  end_sec: number
  transcript?: string
  transcript_cues?: TranscriptCue[]
}

/** Reference metadata shared by the home composer and the import dialog. */
export function videoReference(item: ImportedVideoLink | LibraryAsset, fallbackName: string): ViralVideoRef {
  const linked = 'asset_id' in item
  return {
    assetId: linked ? item.asset_id : item.id,
    sourceKind: linked ? 'link' : 'library',
    url: normalizeMediaUrl(item.url),
    posterUrl: item.poster_url ? normalizeMediaUrl(item.poster_url) : undefined,
    name: (linked ? item.title : item.name) || fallbackName,
    width: item.width || undefined,
    height: item.height || undefined,
    duration: item.duration && item.duration > 0 ? item.duration : undefined,
    transcript: item.transcript,
    transcriptCues: item.transcript_cues ?? undefined,
    sourceUrl: item.source_url,
    platform: item.platform,
    author: item.author,
  }
}

/** Resolve Douyin, TikTok, Instagram or direct video links and save the video to the asset library. */
export async function importVideoLink(url: string, projectId?: string | null, report?: (event: ImportEvent) => void): Promise<ImportedVideoLink> {
  const payload = { url: extractSocialVideoUrl(url) ?? url.trim(), project_id: projectId || undefined }
  const options = { timeout: 180000, inlineErrors: true }
  // An older server may return a single JSON envelope. Read that same response,
  // never repeat a paid provider lookup to negotiate the protocol.
  const res = report && typeof ReadableStream !== 'undefined'
    ? await postVideoStream<ImportedVideoLink>('/import/video-link', payload, report, options.timeout)
    : await http.post<ImportedVideoLink, ImportedVideoLink>('/import/video-link', payload, options)
  return {
    ...res,
    asset_id: res.asset_id || res.id || '',
  }
}

/** Trim a reference video locally with FFmpeg at no credit cost. */
export async function trimVideoAsset(payload: {
  asset_id?: string
  url?: string
  start_sec: number
  end_sec: number
  project_id?: string
}): Promise<TrimmedVideoResult> {
  const startS = Math.max(0, Number(payload.start_sec) || 0)
  const durationS = Math.max(1, Number((payload.end_sec - startS).toFixed(3)) || 10)
  const res = await http.post<TrimmedVideoResult & { start_s?: number; end_s?: number }, TrimmedVideoResult & { start_s?: number; end_s?: number }>(
    '/video/trim',
    {
      asset_id: payload.asset_id || undefined,
      video_url: payload.url || undefined,
      url: payload.url || undefined,
      project_id: payload.project_id || undefined,
      start_s: startS,
      duration_s: durationS,
      start_sec: startS,
      end_sec: payload.end_sec,
    },
    { timeout: 180000, inlineErrors: true },
  )
  return {
    ...res,
    asset_id: res.asset_id || res.id || '',
    start_sec: res.start_sec ?? res.start_s ?? startS,
    end_sec: res.end_sec ?? res.end_s ?? payload.end_sec,
  }
}

/** Load community templates and posts with video previews. */
export async function listCommunityVideoTemplates(query = ''): Promise<CommunityPost[]> {
  const params: Record<string, string> = { kind: 'video', limit: '24' }
  if (query.trim()) params.q = query.trim()
  const res = await communityFeed(params)
  return (res.items ?? []).filter((post) =>
    post.kind === 'video' || (post.preview ?? []).some((m) => m.type === 'video'),
  )
}
