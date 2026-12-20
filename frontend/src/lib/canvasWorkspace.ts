import type { NavigateFunction } from 'react-router-dom'
import { createProject, deleteProject, listProjects } from '@/api/projects'
import { useBoardStore } from '@/stores/board'
import { hasPageBoundWork } from '@/stores/studio'
import { listWorkspaces } from '@/stores/workspacePrefs'
import type { ChoreographyAgent } from './agentChoreography'
import { canvasCommand, onCanvasRoute } from './canvasMcp'

const denied = '目标不在已授权的可编辑画布中，请用 canvas_list 确认。'

// Project detail URLs can be opened across workspaces. Only the scoped collection
// establishes membership. Team roles can change while the browser is connected.
export async function editableProjects(workspaceId: string | null) {
  const [projects, spaces] = await Promise.all([listProjects(), workspaceId ? listWorkspaces() : []])
  if (workspaceId) {
    const role = spaces.find(space => space.id === workspaceId)?.role
    if (role !== 'owner' && role !== 'editor') throw new Error('当前账号没有此工作空间的编辑权限。')
  }
  return projects.filter(p => p.team_role !== 'viewer').map(({ id, name }) => ({ id, name }))
}

function waitForBoard(projectId: string, deadline: number) {
  return new Promise<void>((resolve, reject) => {
    const done = (error?: string) => {
      clearTimeout(timer)
      unsubscribe()
      if (error) reject(new Error(error))
      else resolve()
    }
    const check = (b: ReturnType<typeof useBoardStore.getState>, prev?: ReturnType<typeof useBoardStore.getState>) => {
      if (b.projectId === projectId && !b.loading && b.canvasId) done()
      else if (prev?.projectId === projectId && b.session === prev.session && !b.projectId) done('画布加载失败。')
    }
    const timer = window.setTimeout(() => done('画布尚未就绪，请稍后用 canvas_inspect 确认。'), deadline - Date.now())
    const unsubscribe = useBoardStore.subscribe(check)
    check(useBoardStore.getState())
  })
}

export async function workspaceCommand(workspaceId: string | null, name: string, args: Record<string, unknown>,
  navigate: NavigateFunction, ensureActive: () => void, deadline: number, onRun?: (finished: Promise<boolean>) => void,
  agent?: ChoreographyAgent) {
  const current = useBoardStore.getState()
  const path = window.location.href
  const projects = await editableProjects(workspaceId)
  const checkCurrent = () => {
    ensureActive()
    if (window.location.href !== path || useBoardStore.getState().session !== current.session) {
      throw new Error('用户已切换页面，请重新确认当前画布。')
    }
  }
  if (name === 'canvas_list') {
    ensureActive()
    const b = useBoardStore.getState()
    const active = projects.find(p => p.id === b.projectId && onCanvasRoute(p.id) && b.canvasId && !b.loading && b.teamRole !== 'viewer')
    const start = Math.max(0, Number(args.offset) || 0)
    return { total: projects.length, currentProjectId: active?.id ?? null, projects: projects.slice(start, start + 100) }
  }
  checkCurrent()
  const active = projects.find(p => p.id === current.projectId && onCanvasRoute(p.id))
  if (name === 'canvas_create') {
    if (typeof args.name !== 'string' || !args.name.trim()) throw new Error('请填写项目名')
    const project = await createProject({ name: args.name.trim() })
    return { projectId: project.id, name: project.name }
  }
  if (name === 'canvas_trash') {
    const target = projects.find(p => p.id === args.projectId)
    if (!target || !/^[a-zA-Z0-9_-]{1,128}$/.test(target.id)) throw new Error(denied)
    if (current.projectId === target.id || onCanvasRoute(target.id)) throw new Error('请先切换到其他画布')
    await deleteProject(target.id)
    return { trashed: target.id }
  }
  if (name === 'canvas_open') {
    const target = projects.find(p => p.id === args.projectId)
    if (!target || !/^[a-zA-Z0-9_-]{1,128}$/.test(target.id)) throw new Error(denied)
    if (current.projectId !== target.id) {
      if (current.loading || current.conflict || hasPageBoundWork()) throw new Error('当前画布正在加载、执行任务或存在保存冲突，暂时无法切换。')
      if (current.dirty || current.saving) {
        try { await current.save() } catch { throw new Error('当前画布保存失败，未切换项目。') }
      }
      checkCurrent()
      const b = useBoardStore.getState()
      if (b.dirty || b.saving || b.conflict || b.saveFailed || hasPageBoundWork()) throw new Error('当前画布有未保存的修改或任务，暂时无法切换。')
      navigate('/projects/' + target.id)
      // In Vite dev, HMR can replace the router instance behind a previously captured navigate closure.
      if (!onCanvasRoute(target.id) && typeof window.history?.pushState === 'function' && typeof PopStateEvent === 'function') {
        window.history.pushState(null, '', '/projects/' + target.id)
        window.dispatchEvent(new PopStateEvent('popstate'))
      }
      const afterNav = useBoardStore.getState()
      if (onCanvasRoute(target.id) && !afterNav.loading && afterNav.projectId !== target.id) {
        void afterNav.load(target.id).catch(() => {})
      }
      await waitForBoard(target.id, deadline)
      ensureActive()
    }
    const b = useBoardStore.getState()
    if (b.projectId !== target.id || !onCanvasRoute(target.id) || !b.canvasId || b.loading || b.conflict || b.teamRole === 'viewer') throw new Error('目标画布尚不可编辑。')
    return { projectId: target.id, name: target.name }
  }
  if (!active) throw new Error('当前未打开已授权的画布，请先用 canvas_list 和 canvas_open 选择项目。')
  if (name !== 'canvas_inspect' && args.projectId !== active.id) throw new Error('请指定当前画布的 projectId，或先用 canvas_open 切换。')
  return canvasCommand(current.session, name, args, checkCurrent, onRun, agent)
}
