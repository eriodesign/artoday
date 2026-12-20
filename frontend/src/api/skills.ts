import http from '@/lib/http'

export type SkillScope = 'system' | 'user'
export type SkillTriggerMode = 'auto' | 'always' | 'manual'

export interface SkillConfig {
  preferred_mode?: '' | 'agent' | 'image' | 'video' | 'text'
  aspect_ratio?: string
  resolution?: string
  count?: number
  duration?: number
  image_model?: string
  video_model?: string
  text_style?: string
}

export interface Skill {
  id: string
  scope: SkillScope
  slug: string
  name: string
  description: string
  category: string
  instructions: string
  trigger_mode: SkillTriggerMode
  triggers: string[]
  examples: string[]
  config: SkillConfig
  enabled: boolean
  global_enabled: boolean
  pinned: boolean
  sort_order: number
  use_count: number
  version: number
  editable: boolean
  created_at: string
  updated_at: string
}

export interface SkillCategoryOption {
  key: string
  label: string
}

export interface SkillListResponse {
  items: Skill[]
  is_admin: boolean
  categories: SkillCategoryOption[]
}

export interface SkillUpsertPayload {
  slug?: string
  name: string
  description?: string
  category?: string
  instructions: string
  trigger_mode?: SkillTriggerMode
  triggers?: string[]
  examples?: string[]
  config?: SkillConfig
  enabled?: boolean
  sort_order?: number
}

export interface ActivatedSkill {
  id: string
  slug: string
  name: string
  scope: SkillScope
  reason?: 'selected' | 'slash' | 'always' | 'auto_matched' | 'dynamic'
}

export const listSkills = (params?: {
  scope?: 'all' | SkillScope
  category?: string
  q?: string
  enabled?: boolean
  include_disabled?: boolean
}) =>
  http.get<SkillListResponse, SkillListResponse>('/skills', {
    params: {
      scope: params?.scope,
      category: params?.category || undefined,
      q: params?.q || undefined,
      enabled: params?.enabled ? '1' : undefined,
      include_disabled: params?.include_disabled ? '1' : undefined,
    },
  } as any)

export const getSkill = (id: string) => http.get<Skill, Skill>(`/skills/${id}`)

export const createSkill = (body: SkillUpsertPayload) => http.post<Skill, Skill>('/skills', body)

export const updateSkill = (id: string, body: SkillUpsertPayload) => http.put<Skill, Skill>(`/skills/${id}`, body)

export const deleteSkill = (id: string) => http.delete(`/skills/${id}`)

export const forkSkill = (id: string) => http.post<Skill, Skill>(`/skills/${id}/fork`)

export const updateSkillPreference = (id: string, body: { enabled?: boolean; pinned?: boolean }) =>
  http.put<Skill, Skill>(`/skills/${id}/preference`, body)

export const importSkill = (body: {
  markdown: string
  scope?: SkillScope
  slug?: string
  name?: string
  category?: string
  trigger_mode?: SkillTriggerMode
}) => http.post<Skill, Skill>('/skills/import', body)

export const exportSkill = (id: string) =>
  http.get<{ filename: string; markdown: string }, { filename: string; markdown: string }>(`/skills/${id}/export`)

// Platform admin system skill endpoints
export const listAdminSkills = (params?: { category?: string; q?: string }) =>
  http.get<{ items: Skill[]; categories: SkillCategoryOption[] }, { items: Skill[]; categories: SkillCategoryOption[] }>(
    '/admin/skills',
    { params } as any,
  )

export const createAdminSkill = (body: SkillUpsertPayload) => http.post<Skill, Skill>('/admin/skills', body)

export const updateAdminSkill = (id: string, body: SkillUpsertPayload) => http.put<Skill, Skill>(`/admin/skills/${id}`, body)

export const deleteAdminSkill = (id: string) => http.delete(`/admin/skills/${id}`)
