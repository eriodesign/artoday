import type { CreateFlowRun } from '@/api/flows'
import { useAuthStore } from '@/stores/auth'
import { activeTeamId } from '@/stores/workspacePrefs'
import { newKey } from '@/api/work'

type RunBinding = (body: CreateFlowRun, quote: boolean) => Promise<CreateFlowRun>
const bindings = new Map<string, RunBinding>()

// Mounted application editors own their save barrier. Do not infer a grant
// from a link in a different tab or from the user's last team.
export function bindWorkApp(team: string, app: string, fn: RunBinding) {
  const key = team + '/' + app
  const keys = [key]
  if (app.startsWith('market:')) keys.push(team + '/visual-inspection', team + '/stitch', team + '/slice')
  for (const k of keys) bindings.set(k, fn)
  return () => { for (const k of keys) if (bindings.get(k) === fn) bindings.delete(k) }
}

export async function bindWorkRun(body: CreateFlowRun, quote: boolean) {
  const team = activeTeamId()
  if (body.work_id) return body
  if (!team) {
    if (typeof window !== 'undefined' && new URLSearchParams(window.location.search).has('work')) throw new Error('请切换到这项工作所属的团队空间')
    return body
  }
  const prepare = bindings.get(team + '/' + body.app_id)
  if (!prepare) {
    if (quote || body.project_id) return body
    // Apps without work drafts still appear in the manager's generation history.
    const home = useAuthStore.getState().user?.home_workspace_id
    if (home && home === team && !new URLSearchParams(window.location.search).has('work')) return body
    throw new Error(home ? '请切换到自己的默认工作空间运行此应用' : '此应用需要在个人空间中运行')
  }
  const linked = await prepare(body, quote)
  if (team !== activeTeamId()) throw new Error('工作空间已切换，请重新打开应用')
  return linked.work_id && !quote ? { ...linked, client_request_id: linked.client_request_id || newKey() } : linked
}
