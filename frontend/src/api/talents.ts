import http from '@/lib/http'
import type { FlowEstimate, FlowRunSummary } from '@/api/flows'

/**
 * Private talent files use signed URLs. Links to real people's files stop working when consent expires.
 */

export type TalentView =
  | 'front' | '3q_left' | '3q_right' | 'profile_left' | 'profile_right' | 'back'
  | 'full_body' | 'face_closeup' | 'smile' | 'source_photo' | 'turntable' | 'motion' | 'consent_evidence'

export interface TalentConsent {
  scope?: string[]
  third_party_ai_processing: boolean
  expires_at?: string
  evidence_url?: string
  notes?: string
}

export interface TalentAsset {
  id: string
  kind: 'image' | 'video' | 'file'
  view: TalentView
  url: string
  display_url?: string
  poster_url: string
  width: number
  height: number
  duration: number | null
  version: number
  spec_version: number
  is_canonical: boolean
  status: 'candidate' | 'approved' | 'rejected'
  qa: { identity?: number | null; product?: number | null; realism?: number | null; overall?: number; pass?: boolean; summary?: string; issues?: string[] } | null
  prompt: string
  model: string
  cost_usd: number
  run_id: string | null
  created_at: string
}

export interface Talent {
  id: string
  name: string
  source: 'ai' | 'real'
  status: 'draft' | 'active' | 'disabled' | 'archived'
  attributes: Record<string, string> | null
  identity_spec: string
  spec_version: number
  base_hair: string
  cover_url: string
  cover_display_url?: string
  consent: TalentConsent | null
  consent_expires_at: string | null
  consent_state: 'none' | 'missing' | 'valid' | 'expiring' | 'expired'
  notes: string
  views: Partial<Record<TalentView, string>>
  avg_identity: number | null
  stale_views: number
  assets?: TalentAsset[]
  usage_count?: number
  created_at: string
  updated_at: string
}

export interface TalentInput {
  name?: string
  source?: 'ai' | 'real'
  status?: Talent['status']
  attributes?: Record<string, string>
  identity_spec?: string
  base_hair?: string
  consent?: TalentConsent
  notes?: string
}

export const listTalents = (params: { usable?: boolean; source?: string; status?: string } = {}) =>
  http.get<any, Talent[]>('/talents', { params: { ...params, usable: params.usable ? 1 : undefined } })

export const getTalent = (id: string) => http.get<any, Talent>(`/talents/${id}`)
export const createTalent = (body: TalentInput) => http.post<any, Talent>('/talents', body)
export const updateTalent = (id: string, body: TalentInput) => http.put<any, Talent>(`/talents/${id}`, body)
export const deleteTalent = (id: string) => http.delete(`/talents/${id}`)

export function uploadTalentAsset(id: string, file: File, view: TalentView) {
  const fd = new FormData()
  fd.append('file', file)
  fd.append('view', view)
  return http.post<any, { id: string; url: string }>(`/talents/${id}/assets`, fd, { timeout: 120_000 })
}

/** Copy owned assets into a talent profile on the server to avoid a browser round trip. */
export const attachTalentAsset = (id: string, body: { url: string; view: TalentView; status?: 'approved' | 'candidate' }) =>
  http.post<any, { id: string; url: string }>(`/talents/${id}/assets/attach`, body)

export const updateTalentAsset = (id: string, aid: string, body: { status?: TalentAsset['status']; is_canonical?: boolean; view?: TalentView }) =>
  http.put(`/talents/${id}/assets/${aid}`, body)

export const deleteTalentAsset = (id: string, aid: string) => http.delete(`/talents/${id}/assets/${aid}`)

export interface TalentGenerate {
  /**
   * front_from_photos generates a standard front view from a real person's originals. Older servers
   * reject this mode without falling back to text generation.
   */
  kind: 'candidates' | 'front_from_photos' | 'views' | 'video'
  brief?: string
  reference_asset_id?: string
  views?: TalentView[]
  model?: string
  video_kind?: 'turntable' | 'motion'
  duration?: number
  threshold?: number
  dry_run?: boolean
}

// Talent runs belong to the same personal library as /talents, even inside a team workspace.
export const listTalentRuns = (id: string) =>
  http.get<any, FlowRunSummary[]>('/flow-runs', { params: { app_id: 'talent:' + id, limit: 12 }, working: false })

export const generateTalent = (id: string, body: TalentGenerate) =>
  http.post<any, { run_id?: string; estimate: FlowEstimate }>(`/talents/${id}/generate`, body)

/** Chinese view names and descriptions. Left and right refer to where the face points in the image. */
export const VIEW_META: Record<TalentView, { label: string; hint?: string }> = {
  front: { label: '正面', hint: '基准：所有生成都以它为准' },
  '3q_left': { label: '左 3/4 侧', hint: '脸朝画面左侧约 45°' },
  '3q_right': { label: '右 3/4 侧', hint: '脸朝画面右侧约 45°' },
  profile_left: { label: '左侧面', hint: '脸朝画面左侧的完整侧脸' },
  profile_right: { label: '右侧面', hint: '脸朝画面右侧的完整侧脸' },
  back: { label: '背面', hint: '后脑与肩背' },
  full_body: { label: '全身', hint: '站姿正面全身' },
  face_closeup: { label: '面部特写', hint: '额头到下巴的近景' },
  smile: { label: '微笑', hint: '自然笑容' },
  source_photo: { label: '原始照片' },
  turntable: { label: '360° 转身' },
  motion: { label: '动作片段' },
  consent_evidence: { label: '授权凭证' },
}

export const PACK_VIEWS: TalentView[] = ['front', '3q_left', '3q_right', 'profile_left', 'profile_right', 'back', 'full_body', 'face_closeup', 'smile']
