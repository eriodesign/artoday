import { lazy, Suspense } from 'react'
import { useLocation } from 'react-router-dom'
import { useTasksStore } from '@/stores/tasks'
import { useWorkflowRunStore } from '@/stores/workflowRun'
import { useStudioActivity } from '@/stores/studioActivity'

const GlobalTaskBot = lazy(() => import('./GlobalTaskBot'))

function shouldHideFloat(pathname: string) {
  if (pathname === '/login' || pathname === '/register' || pathname === '/review') return true
  if (pathname.startsWith('/bm')) return true
  // StudioView already shows the active assistant inside AgentPanel and AgentRail.
  return /^\/projects\/[^/]+(?:\/(?!app$|workflow\/legacy$))/.test(pathname) || /^\/projects\/[^/]+$/.test(pathname)
}

export function GlobalBot() {
  const { pathname } = useLocation()
  const activeTasks = useTasksStore((s) => s.active)
  const workflowRunning = useWorkflowRunStore((s) => s.isRunning())
  const studioBusy = useStudioActivity((s) => s.busy)
  const busy = activeTasks > 0 || workflowRunning || studioBusy
  if (!busy || shouldHideFloat(pathname)) return null
  return (
    <Suspense fallback={null}>
      <GlobalTaskBot key={pathname} activeTasks={activeTasks} />
    </Suspense>
  )
}
