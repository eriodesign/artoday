import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import http from '@/lib/http'
import { activeTeamId, useWorkspace } from '@/stores/workspacePrefs'
import { useAuthStore } from '@/stores/auth'
import type { FlowValue, FlowRunSummary } from './flows'

export type TeamMember = { user_id: string; name: string; role: 'owner' | 'editor' | 'viewer'; avatar_url?: string; manager_id?: string | null }
export type TeamGroups = {
  members: TeamMember[]
  groups: { id: string; name: string }[]
  links: { group_id: string; user_id: string; is_primary: number; is_lead: number }[]
  owner_id: string
  role: TeamMember['role']
}
export type Campaign = { tasks?: number; is_default?: number; team_project?: number; id: string; name: string; total: number; completed: number }
export type WorkStatus = 'todo' | 'active' | 'blocked' | 'review' | 'changes' | 'done' | 'archived'
export type Instance = { id: string; app_id: string; app_path: string; label: string; project_id?: string }
export type WorkOutput = {
  id: string
  output_version_id: string
  instance_id: string
  creator_id: string
  run_id?: string
  slot: string
  item_index: number
  value_index: number
  decision: 'pending' | 'rejected' | 'approved' | 'historical'
  value: FlowValue
  created_at: string
}
export type Work = {
  id: string
  team_id: string
  head_id?: string
  delivery_id?: string
  assignee_id: string
  reviewer_id?: string
  reviewer_auto?: number
  creator_id: string
  title: string
  brief: string
  group_id?: string
  campaign_id?: string
  priority: 'normal' | 'urgent' | 'low'
  requires_review: number
  status: WorkStatus
  revision: number
  blocker: string
  due_at?: string
  created_at: string
  completed_at?: string
  updated_at: string
  saved_at?: string
  instance_id?: string
  app_id?: string
  label?: string
  app_path?: string
  run_id?: string
  run_status?: string
  total?: number
  done_count?: number
  failed_count?: number
  approved_count: number
  unresolved: number
  output_count: number
  preview?: FlowValue
}
export type WorkDetail = Work & {
  permissions: { edit: boolean; manage: boolean; review: boolean; propose: boolean; invite: boolean }
  instances: Instance[]
  participants: { user_id: string }[]
  runs: (FlowRunSummary & { user_id: string; parent_run_id?: string; work_version_id?: string })[]
  outputs: WorkOutput[]
}
export type WorkIdentity = { id: string; instance_id: string; revision: number }
export type WorkList = { total: number; items: Work[] }
export type WorkStats = Record<'total' | 'todo' | 'active' | 'blocked' | 'review' | 'changes' | 'due' | 'completed_today', number>
export type WorkDraft = Record<string, any>
export type CloudDraft = { revision: number; base_head?: string; draft: WorkDraft; author_id: string; updated_at?: string }
export type WorkVersion = {
  id: string; instance_id: string; parent_id?: string; source_id?: string; run_id?: string; creator_id: string
  note: string; kind: string; created_at: string; output_count: number
}
export type VersionDetail = WorkVersion & { draft: WorkDraft; outputs: WorkOutput[] }
export type WorkEvent = {
  actor_name?: string; team_id?: string; run_id?: string; image_key?: string; image_number?: number
  id: string; work_id: string; title: string; actor_id: string; kind: string; detail: string; agent?: string
  target_id?: string; created_at: string; read_at?: string
}
export type Notices = { unread: number; items: WorkEvent[] }
export type Presence = { user_id: string; instance_id: string; work_id: string; state: 'viewing' | 'editing' | 'away'; at: number }
export type Activity = {
  sessions: Presence[]
  active_runs: (Pick<FlowRunSummary, 'status' | 'total' | 'done_count' | 'failed_count'> & {
    work_id: string; user_id: string; title: string; work_status: WorkStatus; blocker?: string; label: string; saved_at?: string
  })[]
  members: (Work & { open_count: number; today_count: number })[]
  subjects: { id: string; title: string; status: WorkStatus; instance_id: string; label: string; saved_at?: string; blocker?: string }[]
}
export type Point = { x: number; y: number }
export type Anchor = {
  kind: 'work' | 'field' | 'node' | 'row' | 'point' | 'rect' | 'stroke' | 'time' | 'quote' | 'output'
  points?: Point[]; key?: string; quote?: string; start?: number; end?: number; instance_id?: string
}
export type WorkNote = {
  id: string; creator_id: string; assignee_id?: string; version_id?: string; output_version_id?: string; parent_id?: string
  resolved_version_id?: string; body: string; created_at: string; mentions: string[]; anchor: Anchor; required: number
  status: 'open' | 'working' | 'resolved'
}
export type Round = {
  id: string; version_id: string; submitter_id: string; reviewer_id: string
  status: 'pending' | 'approved' | 'rejected' | 'withdrawn'; note: string; created_at: string
  items: { output_version_id: string; decision: string; reason: string; decider_id?: string }[]
}
export type TeamAsset = { id: string; url: string; label: string; category: string; media_type: string; created_at: string; creator_id: string }

export const newKey = () => crypto.randomUUID?.() ?? Date.now() + '-' + Math.random().toString(36).slice(2)
export const teamRequest = (team = activeTeamId()) => team ? { headers: { 'X-Workspace-ID': team } } : {}
export function teamGet<T>(path: string, team = activeTeamId(), signal?: AbortSignal) {
  return http.get<any, T>(path, { ...teamRequest(team), signal, working: false, inlineErrors: true })
}
export function teamWrite<T = unknown>(path: string, data: unknown, method = 'POST', team = activeTeamId()) {
  return http.request<any, T>({ ...teamRequest(team), url: path, method, data, working: false, inlineErrors: true })
}
export const workPath = (id: string, suffix = '') => '/works/' + id + suffix
export function appWorkURL(work: string, instance: Instance, extra: Record<string, string> = {}) {
  const url = new URL(instance.app_path, location.origin)
  url.searchParams.set('work', work)
  url.searchParams.set('instance', instance.id)
  for (const [key, value] of Object.entries(extra)) if (value) url.searchParams.set(key, value)
  return url.pathname + url.search
}
export function useTeam() {
  const workspace = useWorkspace()
  const uid = useAuthStore(s => s.user?.id) ?? ''
  const team = workspace.collaboration ? workspace.id ?? '' : ''
  return { uid, team, workspace, key: ['team-work', uid, team] as const }
}
export function useTeamQuery<T>(path: string, enabled = true, interval = 0, selectedTeam?: string) {
  const active = useTeam()
  const team = selectedTeam ?? active.team
  const key = ['team-work', active.uid, team] as const
  return useQuery<T>({
    queryKey: [...key, path],
    queryFn: ({ signal }) => teamGet<T>(path, team, signal),
    enabled: !!team && enabled,
    retry: false,
    staleTime: 3000,
    // Team media signatures rotate. Keep open comparisons and pickers usable.
    refetchInterval: interval || (path.startsWith('/works') || path.startsWith('/team/assets') ? 240000 : false),
    gcTime: 60000,
  })
}
export function useTeamAction() {
  const { team, uid } = useTeam()
  const client = useQueryClient()
  const [busy, setBusy] = useState(false)
  const active = useRef(false)
  const refresh = useCallback(() => client.invalidateQueries({ queryKey: ['team-work', uid, team] }), [client, team, uid])
  const perform = useCallback(async (job: () => Promise<unknown>, onSuccess?: () => void) => {
    if (active.current || !team || team !== activeTeamId()) return
    active.current = true
    setBusy(true)
    try {
      await job()
      if (team === activeTeamId()) {
        await refresh()
        onSuccess?.()
      }
    } catch (err) {
      if ((err as { status?: number }).status === 409) void refresh()
      toast.error((err as Error).message)
    } finally {
      active.current = false
      setBusy(false)
    }
  }, [team, refresh])
  return { perform, busy, refresh }
}

export function usePresence(work?: string, instance?: string, editing = false) {
  const { team } = useTeam()
  const session = useRef(newKey())
  useEffect(() => {
    if (!work || !team) return
    let last = ''
    const send = (state: string) => {
      last = state
      void teamWrite(workPath(work, '/presence'), { state, session: session.current, instance_id: instance }, 'POST', team).catch(() => {})
    }
    const sync = () => send(document.hidden ? 'away' : editing ? 'editing' : 'viewing')
    const away = () => { if (last !== 'offline') send('offline') }
    sync()
    const timer = window.setInterval(() => { if (!document.hidden) sync() }, 30000)
    document.addEventListener('visibilitychange', sync)
    window.addEventListener('pagehide', away)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', sync)
      window.removeEventListener('pagehide', away)
      away()
    }
  }, [team, work, instance, editing])
}
