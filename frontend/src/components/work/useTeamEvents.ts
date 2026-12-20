import { useEffect } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useTeam } from '@/api/work'
import { loadWorkspaces, syncWorkspaceRole } from '@/stores/workspacePrefs'
import { useAuthStore } from '@/stores/auth'

// Fetch allows the JWT to stay in an Authorization header. Events are only
// invalidations, so a missed cursor or a long disconnect just needs a refetch.
export function useTeamEvents() {
  const { team, uid } = useTeam()
  const token = useAuthStore(s => s.token)
  const client = useQueryClient()
  useEffect(() => {
    if (!team || !token || !uid) return
    const queryKey = ['team-work', uid, team]
    const controller = new AbortController()
    const { signal } = controller
    let cursor = ''
    let reconnect = 0
    let timer = 0
    let lastEvent = Date.now()
    const pending = new Set<string>()
    const refresh = (kind = 'refresh') => {
      if (signal.aborted || document.hidden) return
      pending.add(kind)
      if (timer) return
      timer = window.setTimeout(() => {
        timer = 0
        const kinds = new Set(pending)
        pending.clear()
        const scoped = [...kinds].every(event => /^(?:presence|draft)\.[a-zA-Z0-9_-]+$/.test(event) || event === 'run.progress')
        void client.invalidateQueries({ queryKey, predicate: q => {
          if (!scoped) return true
          const path = String(q.queryKey[3] || '')
          if (path.startsWith('/team/activity')) return true
          if (path.startsWith('/team/dashboard') || path.startsWith('/works?')) return [...kinds].some(k => !k.startsWith('presence.'))
          const id = path.split('/')[2]
          if (path.endsWith('/presence')) return kinds.has('presence.' + id)
          if (path.includes('/draft?')) return kinds.has('draft.' + id)
          return path === '/works/' + id && (kinds.has('draft.' + id) || kinds.has('run.progress'))
        } })
      }, 300)
    }
    const resume = () => refresh()
    const revoked = () => {
      client.removeQueries({ queryKey })
      controller.abort()
      void loadWorkspaces(uid).catch(() => {})
    }
    const connect = async () => {
      try {
        const base = import.meta.env.VITE_API_BASE || '/api'
        const response = await fetch(base + '/team/events?after=' + cursor, {
          headers: { Authorization: 'Bearer ' + token, 'X-Workspace-ID': team }, signal, cache: 'no-store',
        })
        if ([401, 403, 404].includes(response.status)) { revoked(); return }
        if (!response.ok || !response.body || !response.headers.get('content-type')?.includes('text/event-stream')) throw Error()
        const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
        let buffer = ''
        while (!signal.aborted) {
          const part = await reader.read()
          if (part.done) break
          buffer += part.value
          const chunks = buffer.split('\n\n')
          buffer = chunks.pop() ?? ''
          for (const chunk of chunks) {
            const data = chunk.split('\n').find(line => line.startsWith('data:'))
            if (!data) continue
            const msg = JSON.parse(data.slice(5))
            lastEvent = Date.now()
            if (msg.kind === 'revoked') { revoked(); return }
            if (msg.kind === 'membership') {
              void loadWorkspaces(uid).catch(() => {})
              void client.invalidateQueries({ queryKey: ['team', uid, team] })
            }
            syncWorkspaceRole(uid, team, msg.role)
            if (msg.kind !== 'heartbeat') refresh(msg.kind)
            cursor = msg.cursor
          }
        }
      } catch { /* offline or buffering proxy, fall back to polling */ }
      if (!signal.aborted) {
        lastEvent = 0
        reconnect = window.setTimeout(connect, 6000)
      }
    }
    void connect()
    const fallback = window.setInterval(() => {
      if (Date.now() - lastEvent > 20000) refresh()
    }, 10000)
    document.addEventListener('visibilitychange', resume)
    window.addEventListener('online', resume)
    return () => {
      controller.abort()
      clearInterval(fallback)
      clearTimeout(reconnect)
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', resume)
      window.removeEventListener('online', resume)
      client.removeQueries({ queryKey })
    }
  }, [team, uid, token, client])
}
