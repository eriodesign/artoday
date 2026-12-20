import type { Settings } from '@/lib/creationDefaults'
import http from '@/lib/http'

export type EnterpriseRole = 'manager' | 'supervisor' | 'employee'
export const roleTitles = { manager: '经理', supervisor: '主管', employee: '员工' }

export interface AuthUser {
  account_type?: 'personal' | 'enterprise' | 'bm'
  enterprise_id?: string | null
  enterprise_name?: string
  enterprise_role?: EnterpriseRole
  home_workspace_id?: string | null
  shared_workspace_id?: string | null
  id: string
  email: string
  name: string | null
  bio?: string | null
  occupation?: string | null
  avatar_url: string | null
  credits_per_usd?: number
  is_admin?: boolean
  is_super_admin?: boolean
  admin_studio?: boolean
  demo_mode?: boolean
  creation_defaults?: Settings | null
  created_at: string
}

export interface AuthResponse {
  token: string
  user: AuthUser
}

export interface Registration {
  account_type: 'personal' | 'enterprise'
  enterprise_name?: string
  employee_invite?: string
  email: string
  password: string
  code: string
  name?: string
  invite_code?: string
}

export const sendRegistrationCode = (email: string, invite_code?: string) =>
  http.post('/auth/mail-code', { purpose: 'register', email, invite_code }, { inlineErrors: true })

export const register = (data: Registration) =>
  http.post<AuthResponse, AuthResponse>('/auth/register', data)

/**
 * Registration form requirements. Public deployments with an invitation code set invite_required to true.
 */
export type AuthConfig = { invite_required: boolean; account_mail: boolean; signup_credits: number }
export const authConfig = () => http.get<AuthConfig, AuthConfig>('/auth/config')

export const login = (data: { email: string; password: string }) =>
  http.post<AuthResponse, AuthResponse>('/auth/login', data)

export const fetchMe = () => http.get<AuthUser, AuthUser>('/auth/me')

export const logout = () => http.post<{ ok: boolean }, { ok: boolean }>('/auth/logout')
