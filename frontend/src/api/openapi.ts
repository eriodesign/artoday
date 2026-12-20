import http from '@/lib/http'

/** 开放 API（CLAUDE.md §35 T3）：个人密钥、回调签名密钥、应用的 API 规格 */
export interface ApiKey {
  id: string
  name: string
  prefix: string
  last_used_at: string | null
  revoked: boolean
  created_at: string
  /** 只在创建时返回一次 */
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

/** 已启用 API 的应用（网页里用登录凭据调同一个接口） */
export const listApiApps = () => http.get<any, Array<{ app_id: string; title: string; inputs: SpecSlot[]; settings: SpecField[] }>>('/v1/apps')
