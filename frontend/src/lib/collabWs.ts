/**
 * Resolve the collaboration / live-workflow WebSocket URL. Order of precedence:
 *   1. `VITE_COLLAB_WS` env (full ws(s):// URL — overrides everything)
 *   2. Same-origin `/ws` path (works seamlessly both locally via Vite proxy and
 *      remotely over HTTPS tunnels such as Cloudflare Tunnel / nginx).
 */
export function collabWsUrl(): string {
  const explicit = import.meta.env.VITE_COLLAB_WS as string | undefined
  if (explicit) return explicit
  const proto = location.protocol === 'https:' ? 'wss' : 'ws'
  return `${proto}://${location.host}/ws`
}

export function socketProtocols() {
  const token = localStorage.getItem('creator.token')
  return token ? ['artoday', 'auth.' + token] : ['artoday']
}
