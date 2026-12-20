import { create } from 'zustand'
import * as api from '@/api/auth'
import type { AuthUser } from '@/api/auth'

const TOKEN_KEY = 'creator.token'

interface AuthState {
  token: string | null
  user: AuthUser | null
  loading: boolean
  initialized: boolean
  checkFailed: boolean
  login: (email: string, password: string) => Promise<void>
  register: (data: api.Registration) => Promise<void>
  clearSession: () => void
  logout: () => Promise<void>
  loadMe: () => Promise<void>
}

export const useAuthStore = create<AuthState>((set, get) => ({
  token: typeof localStorage !== 'undefined' ? localStorage.getItem(TOKEN_KEY) : null,
  user: null,
  loading: false,
  initialized: false,
  checkFailed: false,

  async login(email, password) {
    set({ loading: true })
    try {
      const resp = await api.login({ email, password })
      localStorage.setItem(TOKEN_KEY, resp.token)
      set({ token: resp.token, user: resp.user, initialized: true, checkFailed: false })
    } finally {
      set({ loading: false })
    }
  },

  async register(data) {
    set({ loading: true })
    try {
      const resp = await api.register(data)
      localStorage.setItem(TOKEN_KEY, resp.token)
      set({ token: resp.token, user: resp.user, initialized: true, checkFailed: false })
    } finally {
      set({ loading: false })
    }
  },

  async logout() {
    try { await api.logout() } catch { /* token may already be invalid */ }
    get().clearSession()
  },

  clearSession() {
    localStorage.removeItem(TOKEN_KEY)
    set({ token: null, user: null, initialized: true, checkFailed: false })
  },

  async loadMe() {
    if (get().loading) return
    const token = get().token
    if (!token) {
      set({ initialized: true, checkFailed: false })
      return
    }
    set({ loading: true })
    try {
      const user = await api.fetchMe()
      if (get().token === token) set({ user, initialized: true, checkFailed: false })
    } catch (error) {
      if (get().token !== token) return
      // A failed transport is not a logout. Keep protected routes gated until identity is verified.
      const status = (error as { status?: number })?.status
      if (status !== 401 && localStorage.getItem(TOKEN_KEY) === token) {
        set({ checkFailed: true, initialized: false })
        return
      }
      if (localStorage.getItem(TOKEN_KEY) === token) localStorage.removeItem(TOKEN_KEY)
      set({ token: null, user: null, initialized: true, checkFailed: false })
    } finally {
      set({ loading: false })
    }
  },
}))
