import { workspaceRequest } from '@/stores/workspacePrefs'
import http from '@/lib/http'

export interface WorkflowTemplate {
  id: string
  category: string
  name: string
  description: string | null
  cover_url?: string | null
  author_id?: string | null
  is_public: boolean
  is_builtin?: boolean
  usage_count?: number
  tags?: string[] | null
  created_at?: string
  workflow_json: {
    nodes: Array<Record<string, any>>
    edges: Array<Record<string, any>>
  }
}

export const listTemplates = (category?: string) =>
  http.get<WorkflowTemplate[], WorkflowTemplate[]>('/templates', {
    params: category ? { category } : undefined,
  } as any)

export const instantiateTemplate = (id: string, data?: { name?: string; project_id?: string }) =>
  http.post<{ project_id: string; workflow_id: string }, { project_id: string; workflow_id: string }>(
    `/templates/${id}/instantiate`,
    data ?? {},
    workspaceRequest(),
  )

export const createTemplate = (data: { name: string; category: string; description?: string; workflow_json: unknown; is_public?: boolean; note?: string }) =>
  http.post<{ id: string; name: string; category: string; version: number }, { id: string; name: string; category: string; version: number }>('/templates', data)

/** Save a new version of My Apps with an optional change note on every edit. */
export const updateTemplate = (id: string, data: { name?: string; description?: string; cover_url?: string; workflow_json?: unknown; note?: string }) =>
  http.put<any, { id: string; name: string; version: number }>(`/templates/${id}`, data)

export interface TemplateVersion {
  published?: boolean
  version: number
  name: string
  note: string
  created_at: string
}

export const listTemplateVersions = (id: string) => http.get<any, TemplateVersion[]>(`/templates/${id}/versions`)

export const restoreTemplateVersion = (id: string, version: number) =>
  http.post<any, { id: string; name: string; version: number; workflow_json: unknown }>(`/templates/${id}/versions/${version}/restore`)

export const deleteTemplate = (id: string) => http.delete<unknown, unknown>(`/templates/${id}`)
