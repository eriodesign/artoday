import { useEffect, useMemo } from 'react'
import { defaultTimeZone, formatRecordTime } from '@/lib/recordTime'
import { showPageSuccess } from '@/lib/toast'
import type { NavigateFunction } from 'react-router-dom'
import http from '@/lib/http'
import { create } from 'zustand'
import { useAuthStore } from './auth'
import { persist } from 'zustand/middleware'

export const generalDefaults = {
  timeZone: defaultTimeZone,
  startPage: 'home',
  reducedMotion: false,
  keepDraft: true,
}
export const noticeDefaults = { success: true, failure: true, confirmation: false, lowBalance: true }
export const useWorkspacePrefs = create(
  persist(() => ({ general: generalDefaults, notices: noticeDefaults }), { name: 'artoday.workspace.prefs' }),
)

export const lastProjectKey = (id: string) => 'artoday.lastProject.' + id
export const homeDraftKey = (id: string) => 'artoday.home.text.' + id

export function recordTime(raw: string, zone = useWorkspacePrefs.getState().general.timeZone, seconds = false) {
  return formatRecordTime(raw, zone, seconds)
}

export type Workspace = { group_space?: boolean; member_library?: boolean; member_home?: boolean; parent_space_id?: string; enterprise_id?: string; enterprise_name?: string; common?: boolean; owner_id?: string; pending_invites?: boolean; collaboration?: boolean; role?: 'owner' | 'editor' | 'viewer'; id?: string; name: string; description: string }
const personal: Workspace = { name: '个人工作空间', description: '' }
const spaces = create(
  persist(() => ({ accounts: {} as Record<string, Workspace> }), { name: 'artoday.local.workspaces' }),
)
const directory = create(() => ({ owner: '', list: [] as Workspace[], loaded: false, selectedOwner: '', selectedRaw: null as string | null }))
const selectionKey = (id: string) => 'artoday.activeWorkspace.' + id
const WORKSPACES_TTL_MS = 15_000
let workspacesFetchedAt = 0
let workspacesFetchedOwner = ''
let workspacesPending: Promise<void> | undefined

function readStoredSelection(userId: string): string | null {
  try {
    return localStorage.getItem(selectionKey(userId))
  } catch {
    return null
  }
}

function syncStoredSelection(userId: string): string | null {
  const raw = readStoredSelection(userId)
  const st = directory.getState()
  if (st.selectedOwner !== userId || st.selectedRaw !== raw) {
    directory.setState({ selectedOwner: userId, selectedRaw: raw })
  }
  return raw
}

function selectedWorkspace(userId: string) {
  const st = directory.getState()
  const raw = st.selectedOwner === userId ? st.selectedRaw : readStoredSelection(userId)
  const user = useAuthStore.getState().user
  return raw || (user?.id === userId ? user.home_workspace_id ?? null : null)
}

// A workspace switch in another tab must unmount the old editor before
// this tab can create a job or save a draft under the new selection.
export function useWorkspaceChanges(navigate: NavigateFunction) {
  const userId = useAuthStore(s => s.user?.id)
  const { id, pending_invites } = useWorkspace()
  useEffect(() => {
    if (!userId) return
    syncStoredSelection(userId)
  }, [userId])
  useEffect(() => {
    if (!userId || !id) return
    const refresh = () => {
      if (!document.hidden) void loadWorkspaces(userId).catch(() => {})
    }
    // Before the first invite is accepted there is no team event stream.
    const timer = pending_invites ? window.setInterval(refresh, 15000) : undefined
    window.addEventListener('focus', refresh)
    window.addEventListener('online', refresh)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('focus', refresh)
      window.removeEventListener('online', refresh)
    }
  }, [userId, id, pending_invites])
  useEffect(() => {
    if (!userId) return
    const change = (event: StorageEvent) => {
      if (event.key !== selectionKey(userId)) return
      const raw = readStoredSelection(userId)
      directory.setState({ loaded: false, list: [], selectedOwner: userId, selectedRaw: raw })
      navigate('/', { replace: true })
      void loadWorkspaces(userId, true).catch(() => {})
    }
    window.addEventListener('storage', change)
    return () => window.removeEventListener('storage', change)
  }, [userId, navigate])
}

export function activeTeamId() {
  const userId = useAuthStore.getState().user?.id
  const selected = userId ? selectedWorkspace(userId) : null
  const state = directory.getState()
  return selected && state.loaded && state.owner === userId && state.list.some(space => space.id === selected && space.collaboration) ? selected : ''
}

export function workspaceRequest() {
  const userId = useAuthStore.getState().user?.id
  const id = userId ? selectedWorkspace(userId) : null
  return id ? { headers: { 'X-Workspace-ID': id } } : undefined
}

export function switchWorkspace(navigate: NavigateFunction, userId: string, space: Workspace, message = '已切换工作空间', destination?: string) {
  const { id } = space
  if (id) localStorage.setItem(selectionKey(userId), id)
  else localStorage.removeItem(selectionKey(userId))
  showPageSuccess(message)
  navigate(destination || (space.id && space.collaboration ? '/workspace' : '/'))
  directory.setState(({ list }) => ({
    selectedOwner: userId,
    selectedRaw: id ?? null,
    list: id && !list.some((item) => item.id === id) ? [...list, space] : list,
  }))
}

export const listWorkspaces = () => http.get<Workspace[], Workspace[]>('/workspaces')

let requestId = 0
export async function loadWorkspaces(userId: string, force = false) {
  if (useAuthStore.getState().user?.id !== userId) return
  if (!force && workspacesFetchedOwner === userId && directory.getState().loaded && Date.now() - workspacesFetchedAt < WORKSPACES_TTL_MS) {
    return
  }
  if (!force && workspacesPending && workspacesFetchedOwner === userId) return workspacesPending
  const current = ++requestId
  workspacesFetchedOwner = userId
  let task: Promise<void> | undefined
  task = (async () => {
    try {
      const list = await listWorkspaces()
      if (current !== requestId || useAuthStore.getState().user?.id !== userId) return
      workspacesFetchedAt = Date.now()
      let raw = syncStoredSelection(userId)
      const selected = raw || (useAuthStore.getState().user?.id === userId ? useAuthStore.getState().user?.home_workspace_id ?? null : null)
      if (selected && !list.some((s) => s.id === selected)) {
        localStorage.removeItem(selectionKey(userId))
        raw = null
      }
      // Background membership checks must not reset unsaved workspace settings.
      const currentDirectory = directory.getState()
      const previous = new Map(currentDirectory.owner === userId ? currentDirectory.list.map(space => [space.id, space]) : [])
      const next = list.map(space => {
        const old = previous.get(space.id)
        return old && old.member_library === space.member_library && old.group_space === space.group_space && old.member_home === space.member_home && old.parent_space_id === space.parent_space_id
          && old.enterprise_name === space.enterprise_name && old.enterprise_id === space.enterprise_id && old.common === space.common && old.owner_id === space.owner_id && old.name === space.name && old.description === space.description && old.role === space.role
          && old.collaboration === space.collaboration && old.pending_invites === space.pending_invites ? old : space
      })
      if (currentDirectory.loaded && currentDirectory.owner === userId && currentDirectory.selectedOwner === userId && currentDirectory.selectedRaw === raw
        && currentDirectory.list.length === next.length
        && next.every((space, i) => space === currentDirectory.list[i])) return
      directory.setState({ owner: userId, list: next, loaded: true, selectedOwner: userId, selectedRaw: raw })
    } finally {
      if (workspacesPending === task) workspacesPending = undefined
    }
  })()
  workspacesPending = task
  return task
}

// The team stream rechecks the current membership on every delivery, including
// heartbeats after a reconnect. Keep the app shell and editor role in sync.
export function syncWorkspaceRole(userId: string, team: string, role: unknown) {
  if (role !== 'viewer' && role !== 'editor' && role !== 'owner') return
  const { owner, list } = directory.getState()
  // The event stream sends work permissions. Preserve the actual workspace owner for project attribution.
  const next = role === 'owner' && list.some(w => w.id === team && w.owner_id && w.owner_id !== userId) ? 'editor' : role
  if (owner !== userId || !list.some(w => w.id === team && w.role !== next)) return
  directory.setState({ list: list.map(w => w.id === team ? { ...w, role: next } : w) })
}

export function usePersonalWorkspace() {
  const userId = useAuthStore((s) => s.user?.id)
  return spaces((s) => (userId && s.accounts[userId]) || personal)
}

export function useWorkspaceDirectory() {
  const userId = useAuthStore((s) => s.user?.id)
  const home = useAuthStore(s => s.user?.home_workspace_id)
  const state = directory()
  const personalSpace = usePersonalWorkspace()
  const rawSelected = userId ? (state.selectedOwner === userId ? state.selectedRaw : readStoredSelection(userId)) : null
  const selected = userId ? (rawSelected || home || null) : null
  const loaded = state.owner === userId && state.loaded
  const list = useMemo(
    () => (loaded && home && state.list.length ? state.list : loaded ? [personalSpace, ...state.list] : [personalSpace]),
    [loaded, home, state.list, personalSpace],
  )
  return { list, loaded, selected }
}

export async function createWorkspace(info: Workspace) {
  return http.post<Workspace, Workspace & { id: string }>('/workspaces', info, workspaceRequest())
}

export function useWorkspace() {
  const { list, selected } = useWorkspaceDirectory()
  return list.find((space) => space.id === selected) || list[0]
}

export async function saveWorkspace(userId: string, info: Workspace) {
  if (info.id) {
    const updated = await http.put<Workspace, Workspace>('/workspaces/' + info.id, info)
    directory.setState((s) => ({ list: s.list.map((space) => space.id === updated.id ? { ...space, ...updated } : space) }))
    return
  }
  spaces.setState((s) => ({ accounts: { ...s.accounts, [userId]: info } }))
}

useAuthStore.subscribe(({ token }, previous) => {
  if (token !== previous.token) {
    requestId++
    workspacesFetchedAt = 0
    workspacesFetchedOwner = ''
    workspacesPending = undefined
    directory.setState({ owner: '', list: [], loaded: false, selectedOwner: '', selectedRaw: null })
  }
})
