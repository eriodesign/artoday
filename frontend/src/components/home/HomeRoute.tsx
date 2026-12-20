import { useEffect, useState } from 'react'
import { Navigate, useLocation } from 'react-router-dom'
import { useWorkspaceDirectory, useWorkspacePrefs, lastProjectKey } from '@/stores/workspacePrefs'
import { hasPendingSubmit } from './guestDraft'
import { getProject } from '@/api/projects'
import { RouteLoading } from '@/components/ui/RouteLoading'
import { AppShell } from '@/components/AppShell'
import HomeView from '@/views/HomeView'
import { useAuthStore } from '@/stores/auth'

// Keep drafts across login routes and cancel automatic submission when returning to the guest home page.
export function HomeRoute() {
  const token = useAuthStore((s) => s.token)
  const initialized = useAuthStore((s) => s.initialized)
  const userId = useAuthStore((s) => s.user?.id)
  const location = useLocation()
  const { selected } = useWorkspaceDirectory()
  const [opening, setOpening] = useState(
    () => location.key === 'default' && !location.search && !location.hash && !!token && !hasPendingSubmit(),
  )
  const [destination, setDestination] = useState('')
  useEffect(() => {
    if (!opening || !initialized) return
    const { startPage } = useWorkspacePrefs.getState().general
    if (!userId || startPage === 'home') {
      setOpening(false)
      return
    }
    if (startPage === 'projects') {
      setDestination('/projects')
      return
    }
    let last: string | null = null
    try {
      last = localStorage.getItem(lastProjectKey(userId))
    } catch {
      /* Browser storage is unavailable. */
    }
    if (!last || !/^[a-zA-Z0-9_-]+$/.test(last)) {
      setOpening(false)
      return
    }
    let active = true
    getProject(last)
      .then((p) => {
        if (active) setDestination('/projects/' + p.id)
      })
      .catch(() => {
        if (active) setOpening(false)
      })
    return () => {
      active = false
    }
  }, [opening, initialized, userId])
  if (token && destination) return <Navigate replace to={destination} />
  if (token) {
    if (!initialized || opening) return <RouteLoading />
    return (
      <AppShell>
        <HomeView key={selected ?? 'personal'} />
      </AppShell>
    )
  }
  return <HomeView guest />
}
