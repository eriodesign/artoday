import http from '@/lib/http'

/** Personal API keys, webhook signing secrets and application API specifications. */
export interface ApiKey {
  id: string
  name: string
  prefix: string
  last_used_at: string | null
  revoked: boolean
  created_at: string
  /** Returned once at creation. */
  key?: string
}

export const listApiKeys = () => http.get<any, ApiKey[]>('/me/api-keys')
export const createApiKey = (name: string) => http.post<any, ApiKey>('/me/api-keys', { name })
export const revokeApiKey = (id: string) => http.delete(`/me/api-keys/${id}`)
export const getWebhookSecret = () => http.get<any, { secret: string }>('/me/webhook-secret')
export const rotateWebhookSecret = () => http.post<any, { secret: string }>('/me/webhook-secret/rotate')

export interface SpecField { name: string; label: string; ref: string; key: string; type: string; options?: Array<string | number | boolean> }
export interface SpecSlot { key: string; label: string; kind: string; mode: string; required: boolean; max: number }
export interface AppSpec { app_id: string; title: string; fields: SpecField[]; slots: SpecSlot[] }

export const getAppSpec = (appId: string) => http.get<any, AppSpec>(`/apps/${encodeURIComponent(appId)}/spec`)
export const putAppSpec = (appId: string, body: { title: string; graph: unknown; fields: SpecField[]; slots: SpecSlot[] }) =>
  http.put<any, AppSpec>(`/apps/${encodeURIComponent(appId)}/spec`, body)
export const deleteAppSpec = (appId: string) => http.delete(`/apps/${encodeURIComponent(appId)}/spec`)

/** Apps with API access enabled. Browser requests use login credentials on the same endpoint. */
export const listApiApps = () => http.get<any, Array<{ app_id: string; title: string; inputs: SpecSlot[]; settings: SpecField[] }>>('/v1/apps')
