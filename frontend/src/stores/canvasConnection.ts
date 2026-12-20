import { useEffect } from 'react'
import { useNavigate, type NavigateFunction } from 'react-router-dom'
import { toast } from 'sonner'
import { create } from 'zustand'
import {
  createMcpAgent,
  createMcpGrant,
  getMcpState,
  revokeMcpAgent,
  revokeMcpGrant,
  rotateMcpAgent,
  type ServerMcpAgent,
  type ServerMcpGrant,
} from '@/api/mcp'
import { browserHandshake, issuePairingCode, mcpEnvironment, parsePairingCode, type McpEnv } from '@/lib/canvasPairing'
import { useAuthStore } from './auth'
import { useWorkspaceDirectory, workspaceRequest } from './workspacePrefs'

const persistKey = 'artoday.canvasMcp.grant.v3'
const historyKey = 'artoday.canvasMcp.assistants.v3'
const clockSkewMs = 5 * 60 * 1000
const selectedSpace = () => workspaceRequest()?.headers['X-Workspace-ID'] ?? null
const currentOrigin = () => (typeof location !== 'undefined' && location?.origin ? location.origin : 'http://127.0.0.1:5173')
const currentEnv = () => mcpEnvironment(currentOrigin())

type Grant = { name: string; workspaceId: string | null } & (
  { scope: 'canvas'; session: number } | { scope: 'workspace' }
)
type Pair = {
  userId: string | number
  grant: Grant
  code: string
  grantId?: string
  env?: McpEnv
  origin?: string
}
type Agent = { id: string; client: string; name: string; tokenPrefix?: string; env?: McpEnv }
export type Assistant = Agent & {
  lastSeen: number
  attached: boolean
  recordId?: string
  origin?: string
  createdAt?: string
  expiresAt?: string
}
type Connection = {
  busy: boolean
  state: 'off' | 'waiting' | 'on'
  shared: boolean
  grant: Grant | null
  grantId: string
  env: McpEnv
  origin: string
  code: string
  expires: number
  agents: Assistant[]
  running: Record<string, number>
  error: string
}
const offState = (): Connection => {
  const { env, origin } = currentEnv()
  return { busy: false, shared: false, state: 'off', grant: null, grantId: '', env, origin, code: '', expires: 0, agents: [], running: {}, error: '' }
}
export const useCanvasConnection = create<Connection>(() => offState())
const update = useCanvasConnection.setState
let active: ReturnType<typeof createConnection> | null = null
let latestNavigate: NavigateFunction
let syncKey = ''
let lastSyncKey = ''
let lastSyncAt = 0
let rosterRevision = 0
let syncInFlight: Promise<void> | null = null

function parseSavedCode(code: string) {
  const now = Date.now()
  // Allow slight backward clock skew (e.g. NTP adjustment) without wiping a fresh grant.
  const parsed = parsePairingCode(code, now) ?? parsePairingCode(code, now + clockSkewMs)
  return parsed && parsed.expires > now ? parsed : null
}

function savedPair(): Pair | null {
  try {
    const pair = JSON.parse(localStorage.getItem(persistKey) || 'null')
    if (pair?.grant?.scope === 'workspace' && typeof pair.code === 'string') {
      if (pair.origin && pair.origin !== currentOrigin()) return null
      if (parseSavedCode(pair.code)) return pair
      clearSaved()
    }
  } catch { /* A private tab can still authorize this session. */ }
  return null
}

function writeSavedPair(pair: Pair) {
  if (pair.grant.scope !== 'workspace') return
  try {
    localStorage.setItem(persistKey, JSON.stringify({ ...pair, env: pair.env ?? currentEnv().env, origin: pair.origin ?? currentOrigin() }))
    localStorage.removeItem('artoday.canvasMcp.persist.v2')
  } catch { /* Storage is optional. */ }
}

function saveHistory(pair: Pair, expires: number, agents: Assistant[]) {
  if (pair.grant.scope !== 'workspace' || savedPair()?.code !== pair.code) return
  try {
    localStorage.setItem(historyKey, JSON.stringify({
      userId: pair.userId,
      workspaceId: pair.grant.workspaceId,
      expires,
      agents: agents.map(({ id, client, name, lastSeen, recordId, tokenPrefix, env, origin, createdAt, expiresAt }) => ({
        id, client, name, lastSeen, recordId, tokenPrefix, env, origin, createdAt, expiresAt,
      })),
    }))
  } catch { /* Retain the in-memory list when storage is full. */ }
}

// Display history only. Never use cached identities to authorize a request.
function readHistory(pair: Pair, expires: number): Assistant[] {
  if (pair.grant.scope !== 'workspace') return []
  try {
    const saved = JSON.parse(localStorage.getItem(historyKey) || 'null')
    if (saved?.expires !== expires || saved.userId !== pair.userId || saved.workspaceId !== pair.grant.workspaceId) return []
    return saved.agents.slice(0, 100).filter((a: Assistant) =>
      typeof a?.id === 'string' && typeof a.client === 'string' && typeof a.name === 'string' && Number.isFinite(a.lastSeen)
    ).map((a: Assistant) => ({ ...a, attached: false }))
  } catch { return [] }
}

function serverAgentToAssistant(a: ServerMcpAgent, existing?: Assistant): Assistant {
  const seenIso = a.lastSeenAt || a.createdAt
  const parsedSeen = seenIso ? Date.parse(seenIso) : NaN
  return {
    id: a.id,
    recordId: a.recordId,
    client: a.client,
    name: a.name,
    tokenPrefix: a.tokenPrefix,
    env: a.env,
    origin: a.origin,
    createdAt: a.createdAt,
    expiresAt: a.expiresAt,
    attached: !!existing?.attached && (!existing.tokenPrefix || existing.tokenPrefix === a.tokenPrefix),
    lastSeen: Math.max(existing?.lastSeen ?? 0, Number.isFinite(parsedSeen) ? parsedSeen : Date.now()),
  }
}

function mergeServerAgents(serverAgents: ServerMcpAgent[], currentAgents: Assistant[]): Assistant[] {
  const byId = new Map(currentAgents.map(a => [a.id, a]))
  const list = serverAgents.map(sa => serverAgentToAssistant(sa, byId.get(sa.id)))
  const ids = new Set(list.map(a => a.id))
  for (const prev of currentAgents) {
    if (!ids.has(prev.id) && prev.attached && !prev.tokenPrefix) list.push(prev)
  }
  return list.sort((a, b) => Number(b.attached) - Number(a.attached) || b.lastSeen - a.lastSeen).slice(0, 100)
}

function clearSaved() {
  try { localStorage.removeItem(historyKey) } catch { /* Storage is optional. */ }
  try { localStorage.removeItem(persistKey) } catch { /* Storage is optional. */ }
}

export function disconnectCanvas(error = '', keep = false, explicitRevoke = false) {
  const previous = active
  active = null
  lastSyncKey = ''
  if (!keep && previous?.pair.grant.scope === 'workspace' && savedPair()?.code === previous.pair.code) clearSaved()
  // For server-backed 1-year grants, non-explicit local disconnects (e.g. 7-day JWT expiry or workspace switch)
  // close only the browser socket without wiping local 1-year agent_token files on disk.
  const keepRelay = keep || (!explicitRevoke && Boolean(previous?.pair.grantId))
  previous?.stop(keepRelay)
  update({ ...offState(), error })
}

export async function revokeCanvasGrant(error = '') {
  const previous = active
  if (previous?.pair.grant.scope === 'workspace') {
    await revokeMcpGrant(currentOrigin())
  }
  if (active === previous) disconnectCanvas(error, false, true)
}

export function issueCanvasGrant(grant: Grant, navigate: NavigateFunction, opts?: { rotate?: boolean }) {
  const { user, token } = useAuthStore.getState()
  if (!user || !token || selectedSpace() !== grant.workspaceId || !window.crypto?.subtle) {
    update({ error: '请确认登录状态，并通过 HTTPS 或本机地址打开 Artoday。' })
    return
  }
  const { env, origin } = currentEnv()
  const pair: Pair = { userId: user.id, grant, code: issuePairingCode().code, env, origin }
  const hadActive = Boolean(active)
  disconnectCanvas('', false, true)
  latestNavigate = navigate
  if (grant.scope === 'workspace') {
    try {
      localStorage.removeItem(historyKey)
      localStorage.setItem(persistKey, JSON.stringify(pair))
      localStorage.removeItem('artoday.canvasMcp.persist.v2')
    } catch {
      toast.info('浏览器无法保存配对号，刷新后需重新连接。')
    }
  }
  start(pair)
  if (grant.scope === 'workspace') {
    const rotate = Boolean(opts?.rotate ?? hadActive)
    void createMcpGrant(origin, { code: pair.code, rotate }).then(state => {
      if (!state?.grant) return
      if (useAuthStore.getState().user?.id !== user.id || selectedSpace() !== grant.workspaceId) return
      adoptServerState(state.grant, state.agents, grant.name)
    }).catch(() => { /* Keep local grant active when backend is offline or unavailable in tests. */ })
  }
}

// Only /state and /grants return a full roster. Adding one assistant must keep offline entries.
function adoptServerState(serverGrant: ServerMcpGrant, serverAgents?: ServerMcpAgent[], fallbackName?: string) {
  const { user } = useAuthStore.getState()
  if (!user || selectedSpace() !== serverGrant.workspaceId) return
  const grantName = fallbackName || useCanvasConnection.getState().grant?.name || (serverGrant.workspaceId ? '团队工作空间' : '个人工作空间')
  const pair: Pair = {
    userId: user.id,
    grant: { scope: 'workspace', name: grantName, workspaceId: serverGrant.workspaceId },
    code: serverGrant.code,
    grantId: serverGrant.id,
    env: serverGrant.env,
    origin: serverGrant.origin,
  }
  writeSavedPair(pair)
  if (active && active.pair.code === serverGrant.code) {
    active.setGrantId(serverGrant.id)
    const current = useCanvasConnection.getState().agents
    const agents = serverAgents ? mergeServerAgents(serverAgents, current) : current
    // Only the relay owner can invalidate a token rotated/revoked in another tab.
    // Confirm the change against the authenticated server roster first.
    if (serverAgents) {
      const roster = new Map(serverAgents.map(a => [a.id, a.tokenPrefix]))
      for (const old of current) {
        if (!old.tokenPrefix || roster.get(old.id) === old.tokenPrefix) continue
        active.sendControl({ type: 'revoke_agent', agentId: old.id,
          tokenPrefix: roster.has(old.id) ? old.tokenPrefix : undefined })
      }
    }
    update({ grantId: serverGrant.id, env: serverGrant.env, origin: serverGrant.origin, agents })
    saveHistory(pair, serverGrant.expires, agents)
    return
  }
  if (active && active.pair.grant.scope === 'canvas') return
  if (active) disconnectCanvas('', true)
  const history = readHistory(pair, serverGrant.expires)
  const agents = serverAgents ? mergeServerAgents(serverAgents, history) : history
  saveHistory(pair, serverGrant.expires, agents)
  start(pair, agents)
}

export async function refreshMcpState(force = false) {
  const { initialized, user, token } = useAuthStore.getState()
  if (!initialized || !user || !token || token !== localStorage.getItem('creator.token')) return
  const wsId = selectedSpace()
  const origin = currentOrigin()
  const key = `${user.id}|${wsId ?? ''}|${origin}`
  if (syncInFlight && syncKey === key) return syncInFlight
  if (!force && lastSyncKey === key && Date.now() - lastSyncAt < 15000) return
  syncKey = key
  const revision = rosterRevision
  const run = (async () => {
    try {
      const state = await getMcpState(origin)
      // A slow list request cannot invalidate a more recent enrollment or rotation.
      if (!state || rosterRevision !== revision) return
      lastSyncKey = key
      lastSyncAt = Date.now()
      if (useAuthStore.getState().user?.id !== user.id || selectedSpace() !== wsId) return
      if (state.grant) {
        adoptServerState(state.grant, state.agents)
      } else {
        // Only clear if the current local grant was previously backed by the server (revoked remotely).
        if (active?.pair.grantId) {
          disconnectCanvas('', false, true)
        } else if (savedPair()?.grantId) {
          clearSaved()
        }
      }
    } catch { /* Offline or test environments without backend continue seamlessly. */ }
  })()
  const pending = run.finally(() => {
    if (syncInFlight === pending) syncInFlight = null
  })
  syncInFlight = pending
  return pending
}

export async function createAgentToken(client: string, name: string, workspaceName: string, navigate: NavigateFunction) {
  const { user, token } = useAuthStore.getState()
  if (!user || !token) throw new Error('请先登录账号。')
  latestNavigate = navigate
  const created = await createMcpAgent({ origin: currentOrigin(), client, name })
  if (useAuthStore.getState().user?.id !== user.id || selectedSpace() !== created.grant.workspaceId ||
    created.grant.origin !== currentOrigin() || active?.pair.grant.scope === 'canvas') throw new Error('连接范围已变更，请重试。')
  adoptServerState(created.grant, undefined, workspaceName)
  const current = useCanvasConnection.getState().agents
  const finalAgents = [serverAgentToAssistant(created.agent), ...current.filter(a => a.id !== created.agent.id)].slice(0, 100)
  update({ agents: finalAgents })
  if (active) saveHistory(active.pair, created.grant.expires, finalAgents)
  active?.rosterChanged()
  return created
}

export async function revokeAgentToken(agentId: string) {
  const connection = active
  const target = useCanvasConnection.getState().agents.find(a => a.id === agentId)
  await revokeMcpAgent(agentId)
  if (active !== connection) return
  active?.sendControl({ type: 'revoke_agent', agentId })
  const nextAgents = useCanvasConnection.getState().agents.filter(a => a.id !== agentId)
  update({ agents: nextAgents })
  if (active) saveHistory(active.pair, useCanvasConnection.getState().expires, nextAgents)
  active?.rosterChanged()
  return target
}

export async function rotateAgentToken(agentId: string) {
  const connection = active
  const prev = useCanvasConnection.getState().agents.find(a => a.id === agentId)
  const rotated = await rotateMcpAgent(agentId)
  if (active !== connection || rotated.origin !== currentOrigin()) throw new Error('连接范围已变更，请重试。')
  active?.sendControl({ type: 'revoke_agent', agentId, tokenPrefix: prev?.tokenPrefix })
  const nextAgents = useCanvasConnection.getState().agents.map(a =>
    a.id === agentId ? { ...serverAgentToAssistant(rotated.agent, a), attached: false } : a
  )
  update({ agents: nextAgents })
  if (active) saveHistory(active.pair, useCanvasConnection.getState().expires, nextAgents)
  active?.rosterChanged()
  return rotated
}

function start(pair: Pair, initialAgents?: Assistant[]) {
  const parsed = parseSavedCode(pair.code)
  if (!parsed || active) return
  active = createConnection(pair, parsed)
  const { env, origin } = currentEnv()
  update({
    ...offState(),
    state: 'waiting',
    grantId: pair.grantId ?? '',
    env: pair.env ?? env,
    origin: pair.origin ?? origin,
    agents: initialAgents ?? readHistory(pair, parsed.expires),
    grant: pair.grant,
    code: pair.code,
    expires: parsed.expires,
  })
  active.connect()
}

const slow = new Set(['canvas_import', 'canvas_upload', 'film_voices', 'film_produce', 'film_bible', 'video_analyze', 'video_measure_curve'])
const reads = new Set(['canvas_inspect', 'canvas_list', 'canvas_search', 'canvas_catalog', 'film_inspect', 'video_measure_curve', 'motion_templates'])
type Request = { id: string; name: string; agent: Agent; args: Record<string, unknown> }

function createConnection(pair: Pair, { port, expires }: { port: number; expires: number }) {
  const { grant, userId, code } = pair
  const token = useAuthStore.getState().token
  const valid = () => useAuthStore.getState().initialized && !!token && token === useAuthStore.getState().token && token === localStorage.getItem('creator.token') &&
    userId === useAuthStore.getState().user?.id && selectedSpace() === grant.workspaceId && Date.now() < expires
  // Suspend without revoking if another tab refreshed the token or auth is temporarily re-checking.
  const keepOnInvalid = () => {
    if (grant.scope !== 'workspace' || Date.now() >= expires) return false
    const auth = useAuthStore.getState()
    const stored = localStorage.getItem('creator.token')
    if (!stored) return false
    if (auth.user && auth.user.id !== userId) return false
    if (auth.user && selectedSpace() !== grant.workspaceId) return false
    return !auth.initialized || auth.token !== stored
  }
  const invalidate = () => disconnectCanvas('', keepOnInvalid())
  let ws: WebSocket | undefined
  let ready = false
  let timer = 0
  let expiry = 0
  let heartbeatTimer = 0
  let probeTimer = 0
  let heartbeatMs = 0
  let lastMessageAt = 0
  let attempts = 0
  let stopped = false
  let writes = Promise.resolve()
  let requesting = false
  let release: (() => void) | undefined
  let lockAbort: AbortController | undefined

  // Keep exactly one command socket. Other windows only mirror display state.
  // Channel messages never contain credentials, commands or task arguments.
  let channel: BroadcastChannel | undefined
  let unsubscribe: (() => void) | undefined
  function broadcast() {
    if (!channel || !release || stopped) return
    const { agents, running, state } = useCanvasConnection.getState()
    channel.postMessage({
      type: 'presence', online: state === 'on', running,
      attached: agents.filter(a => a.attached).map(a => a.id),
    })
  }
  function rosterChanged() {
    rosterRevision++
    channel?.postMessage({ type: 'roster' })
  }
  if (grant.scope === 'workspace' && window.BroadcastChannel && typeof navigator !== 'undefined' && navigator.locks) {
    const key = JSON.stringify([userId, grant.workspaceId, port, expires])
    channel = new window.BroadcastChannel('artoday.canvasMcp.' + key)
    channel.onmessage = async ({ data }) => {
      if (stopped || !valid()) return
      if (data?.type === 'roster') {
        // A request started before the other window's change may still be returning.
        rosterRevision++
        if (syncInFlight) await syncInFlight
        if (stopped || !valid()) return
        await refreshMcpState(true)
        if (!stopped && !release) channel?.postMessage({ type: 'request' })
        return
      }
      if (data?.type === 'request') return broadcast()
      if (release || !useCanvasConnection.getState().shared || data?.type !== 'presence' || !Array.isArray(data.attached)) return
      const connected = new Set(data.online ? data.attached : [])
      const { agents } = useCanvasConnection.getState()
      const running: Record<string, number> = {}
      const mirrored = agents.map(a => {
        const attached = connected.has(a.id)
        if (attached && data.running?.[a.id] > 0) running[a.id] = 1
        return { ...a, attached }
      })
      update({ state: data.online ? 'on' : 'waiting', agents: mirrored, running, busy: Object.keys(running).length > 0 })
    }
    unsubscribe = useCanvasConnection.subscribe((next, prev) => {
      if (next.agents !== prev.agents || next.running !== prev.running || next.state !== prev.state) broadcast()
    })
  }
  function takeOver() {
    attempts = 0
    update({ error: '', shared: false, state: 'waiting', running: {}, busy: false,
      agents: useCanvasConnection.getState().agents.map(a => ({ ...a, attached: false })) })
    return new Promise<void>(resolve => {
      release = resolve
      broadcast()
      void dial()
    })
  }

  function setGrantId(id: string) {
    pair.grantId = id
  }

  function sendControl(payload: Record<string, unknown>) {
    if (!stopped && ws?.readyState === WebSocket.OPEN) {
      try { ws.send(JSON.stringify(payload)) } catch { /* ignore */ }
    }
  }

  function remember(incoming: Agent[], snapshot = false) {
    const previous = useCanvasConnection.getState().agents
    const known = new Map(previous.map(a => [a.id, a]))
    const now = Date.now()
    const recent = incoming.map(item => {
      const prev = known.get(item.id)
      return {
        ...prev,
        id: item.id,
        client: item.client,
        name: item.name,
        tokenPrefix: item.tokenPrefix ?? prev?.tokenPrefix,
        env: item.env ?? prev?.env ?? pair.env ?? currentEnv().env,
        attached: true,
        lastSeen: snapshot ? prev?.lastSeen ?? now : now,
      }
    })
    const ids = new Set(recent.map(a => a.id))
    const rest = previous.filter(a => !ids.has(a.id)).map(a => snapshot ? { ...a, attached: false } : a)
    const agents = [...recent, ...rest].sort((a, b) => Number(b.attached) - Number(a.attached) || b.lastSeen - a.lastSeen).slice(0, 100)
    update({ agents })
    saveHistory(pair, expires, agents)
  }

  function clearHeartbeat() {
    window.clearTimeout(heartbeatTimer)
    window.clearTimeout(probeTimer)
    heartbeatTimer = 0
    probeTimer = 0
  }

  function probeSocket() {
    if (stopped || !ws || !ready || ws.readyState !== WebSocket.OPEN || probeTimer) return
    const target = ws
    try {
      target.send(JSON.stringify({ type: 'ping' }))
    } catch {
      target.close()
      return
    }
    probeTimer = window.setTimeout(() => {
      probeTimer = 0
      if (!stopped && ws === target && target.readyState === WebSocket.OPEN) target.close()
    }, 5000)
  }

  function armHeartbeat() {
    window.clearTimeout(heartbeatTimer)
    heartbeatTimer = 0
    if (stopped || !ready || !heartbeatMs) return
    heartbeatTimer = window.setTimeout(() => {
      heartbeatTimer = 0
      probeSocket()
    }, Math.round(heartbeatMs * 2.5))
  }

  function retry() {
    window.clearTimeout(timer)
    timer = window.setTimeout(connect, Math.min(8000, 300 * 2 ** Math.min(attempts++, 5)))
  }

  function watchExpiry() {
    const left = expires - Date.now()
    if (left <= 0) return disconnectCanvas('授权已过期，请重新连接。', false, true)
    expiry = window.setTimeout(watchExpiry, Math.min(left, 2147000000))
  }

  function stop(keep: boolean) {
    stopped = true
    rosterRevision++
    ready = false
    window.clearTimeout(timer)
    window.clearTimeout(expiry)
    clearHeartbeat()
    unsubscribe?.()
    channel?.close()
    lockAbort?.abort()
    lockAbort = undefined
    release?.()
    release = undefined
    if (!keep && ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'disconnect' }))
    ws?.close(keep ? 4001 : 4000)
  }

  // A run may finish long after the RPC that launched it has returned.
  function activity(id: string) {
    const count = (delta: number) => {
      if (stopped) return
      const running = { ...useCanvasConnection.getState().running }
      running[id] = (running[id] || 0) + delta
      if (!running[id]) delete running[id]
      update({ running, busy: Object.keys(running).length > 0 })
    }
    count(1)
    return () => count(-1)
  }

  function dispatch(socket: WebSocket, request: Request) {
    const { id, name, args, agent } = request
    const deadline = Date.now() + (slow.has(name) ? 54000 : 11000)
    const ensureActive = () => {
      if (stopped || socket !== ws || socket.readyState !== WebSocket.OPEN || !valid() || Date.now() >= deadline) {
        throw new Error('请求已过期或连接已断开。')
      }
    }
    const trackRun = (finished: Promise<boolean>) => {
      if (stopped) return
      const complete = activity(agent.id)
      void finished.then(complete, complete)
    }
    const done = activity(agent.id)
    const execute = async () => {
      try {
        ensureActive()
        if (name === 'canvas_connect') {
          let result: Record<string, unknown> = {
            connected: true,
            agent,
            scope: grant.scope,
            env: pair.env ?? currentEnv().env,
            origin: pair.origin ?? currentOrigin(),
            expiresAt: new Date(expires).toISOString(),
          }
          if (grant.scope === 'workspace' && pair.grantId) {
            try {
              const created = await createMcpAgent({
                origin: currentOrigin(),
                client: agent.client,
                name: agent.name,
                agentUid: agent.id,
              })
              ensureActive()
              const assistant = { ...serverAgentToAssistant(created.agent), attached: true }
              const rest = useCanvasConnection.getState().agents.filter(a => a.id !== agent.id && a.id !== created.agent.id)
              const nextAgents = [assistant, ...rest]
              update({ agents: nextAgents })
              saveHistory(pair, expires, nextAgents)
              rosterChanged()
              result = {
                connected: true,
                agent: {
                  id: created.agent.id,
                  client: created.agent.client,
                  name: created.agent.name,
                  tokenPrefix: created.agent.tokenPrefix,
                  env: created.env,
                },
                agentToken: created.agentToken,
                env: created.env,
                origin: created.origin,
                scope: grant.scope,
                expiresAt: created.agent.expiresAt,
              }
            } catch { /* Fall back to plain connection response when server enrollment is unavailable. */ }
          }
          ensureActive()
          socket.send(JSON.stringify({ id, result }))
          return
        }
        let result
        if (grant.scope === 'workspace') {
          const { workspaceCommand } = await import('@/lib/canvasWorkspace')
          ensureActive()
          result = await workspaceCommand(grant.workspaceId, name, args, latestNavigate, ensureActive, deadline, trackRun, agent)
        } else {
          const { canvasCommand } = await import('@/lib/canvasMcp')
          ensureActive()
          result = await canvasCommand(grant.session, name, args, ensureActive, trackRun, agent)
        }
        ensureActive()
        socket.send(JSON.stringify({ id, result }))
        if (!reads.has(name) && name !== 'canvas_select') {
          const label = name === 'canvas_run' ? '已启动任务' : name === 'canvas_open' ? '已打开画布'
            : name === 'canvas_create' ? '已创建画布' : name === 'canvas_trash' ? '已移入回收站' : '已编辑画布'
          toast.info(agent.name + ' · ' + label)
        }
      } catch (err) {
        if (!stopped && socket.readyState === WebSocket.OPEN) {
          socket.send(JSON.stringify({ id, error: err instanceof Error ? err.message : '画布请求失败' }))
        }
      } finally { done() }
    }
    // Overlapping reads and generation jobs are safe. Serialize edits and
    // navigation so two agents cannot overwrite the same board snapshot.
    if (reads.has(name) || name === 'canvas_connect') void execute()
    else writes = writes.then(execute, execute)
  }

  // Only the issuing tab should navigate, even if several Artoday tabs see
  // the workspace grant in storage before the first agent starts its relay.
  function connect(wake = false) {
    if (stopped) return
    if (ws) {
      if (wake && ready && heartbeatMs > 0 && Date.now() - lastMessageAt >= heartbeatMs) probeSocket()
      return
    }
    if (requesting) {
      if (wake) channel?.postMessage({ type: 'request' })
      return
    }
    if (wake) attempts = 0
    if (release || grant.scope === 'canvas' || typeof navigator === 'undefined' || !navigator.locks) return void dial()
    const lockName = 'artoday.canvasMcp.' + port
    requesting = true
    const waitLock = () => {
      update({ shared: true, error: '' })
      channel?.postMessage({ type: 'request' })
      if (typeof AbortController === 'undefined') {
        requesting = false
        retry()
        return
      }
      lockAbort?.abort()
      const controller = new AbortController()
      lockAbort = controller
      requesting = true
      void navigator.locks.request(lockName, { signal: controller.signal }, lock => {
        if (lockAbort === controller) lockAbort = undefined
        requesting = false
        if (stopped || !lock) return
        return takeOver()
      }).catch(err => {
        if (lockAbort === controller) lockAbort = undefined
        requesting = false
        if (stopped || err?.name === 'AbortError') return
        retry()
      })
    }
    void navigator.locks.request(lockName, { ifAvailable: true }, lock => {
      if (stopped) {
        requesting = false
        return
      }
      if (!lock) {
        waitLock()
        return
      }
      requesting = false
      return takeOver()
    }).catch(() => {
      requesting = false
      if (!stopped) void dial()
    })
  }

  async function dial() {
    if (stopped || ws) return
    window.clearTimeout(timer)
    if (!valid()) return invalidate()
    let socket: WebSocket
    let handshake: Awaited<ReturnType<typeof browserHandshake>>
    try {
      handshake = await browserHandshake(location.origin, code)
      if (stopped || ws) return
      socket = new WebSocket('ws://127.0.0.1:' + port, handshake.nonce)
    } catch {
      if (stopped) return
      retry()
      update({ error: '浏览器无法连接本机，请检查此网站的本地网络权限。' })
      return
    }
    ws = socket
    ready = false
    heartbeatMs = 0
    lastMessageAt = 0
    let verifying = false
    let verified = false
    timer = window.setTimeout(() => socket.close(), 6500)
    socket.onmessage = async event => {
      if (stopped || socket !== ws) return
      if (!valid()) return invalidate()
      lastMessageAt = Date.now()
      if (probeTimer) {
        window.clearTimeout(probeTimer)
        probeTimer = 0
      }
      try {
        const msg = JSON.parse(event.data)
        if (!verified) {
          if (verifying) return
          verifying = true
          const proof = await handshake.respond(msg.challenge, msg.proof)
          if (stopped || socket !== ws || socket.readyState !== WebSocket.OPEN) return
          if (!proof) throw new Error()
          verified = true
          socket.send(JSON.stringify({ proof, scope: grant.scope, ...(pair.grantId ? { enroll: true } : {}) }))
        } else if (!ready && msg.type === 'ready') {
          window.clearTimeout(timer)
          ready = true
          attempts = 0
          heartbeatMs = typeof msg.heartbeat === 'number' && msg.heartbeat > 0 ? msg.heartbeat : 0
          armHeartbeat()
          remember(msg.agents, true)
          update({ state: 'on', shared: false, error: '' })
        } else if (ready && msg.type === 'ping') {
          armHeartbeat()
          if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'pong' }))
        } else if (ready && msg.type === 'pong') {
          armHeartbeat()
        } else if (ready && msg.type === 'agent') {
          armHeartbeat()
          remember([msg.agent])
        } else if (ready && msg.id && msg.agent?.id) {
          armHeartbeat()
          dispatch(socket, msg)
        }
      } catch {
        update({ error: '连接器校验失败，请检查站点和连接指令。' })
        socket.close()
      }
    }
    socket.onclose = event => {
      if (stopped || socket !== ws) return
      window.clearTimeout(timer)
      clearHeartbeat()
      ws = undefined
      ready = false
      if (!valid()) return invalidate()
      const agents = useCanvasConnection.getState().agents.map(a => ({ ...a, attached: false }))
      update({
        state: 'waiting',
        agents,
        shared: event.code === 4003,
      })
      // An agent can start minutes or months after this code was issued.
      retry()
    }
  }

  watchExpiry()
  return { connect, pair, valid, keepOnInvalid, stop, setGrantId, sendControl, rosterChanged }
}

export function resumeCanvasConnection(wake = false) {
  const { initialized, user, token } = useAuthStore.getState()
  if (!initialized) {
    if (active && !active.valid()) disconnectCanvas('', active.keepOnInvalid())
    return
  }
  if (active && !active.valid()) disconnectCanvas('', active.keepOnInvalid())
  if (!user || !token) {
    if (!localStorage.getItem('creator.token')) clearSaved()
    return
  }
  if (active) {
    active.connect(wake)
    void refreshMcpState()
    return
  }
  const saved = savedPair()
  if (!saved || token !== localStorage.getItem('creator.token')) {
    if (token === localStorage.getItem('creator.token')) void refreshMcpState()
    return
  }
  if (saved.userId === user.id && selectedSpace() === saved.grant.workspaceId) start(saved)
  else clearSaved()
  void refreshMcpState()
}

function onPageHide() {
  disconnectCanvas('', useCanvasConnection.getState().grant?.scope === 'workspace')
}

if (import.meta.hot) import.meta.hot.dispose(onPageHide)

export function useCanvasConnectionLifetime() {
  const navigate = useNavigate()
  const { selected } = useWorkspaceDirectory()
  const userId = useAuthStore((s) => s.user?.id)
  const token = useAuthStore((s) => s.token)
  const initialized = useAuthStore((s) => s.initialized)
  useEffect(() => {
    latestNavigate = navigate
    resumeCanvasConnection()
  }, [initialized, userId, token, selected, navigate])

  useEffect(() => {
    const onWake = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
      resumeCanvasConnection(true)
    }
    const onStorage = (event: StorageEvent) => {
      // A background tab has no relay socket. Mirror history without claiming control of the session.
      if (event.key === historyKey && active?.pair.grant.scope === 'workspace') {
        const { state, shared, expires } = useCanvasConnection.getState()
        if (shared && window.BroadcastChannel && active.pair.grantId) return
        if ((state === 'waiting' || shared) && savedPair()?.code === active.pair.code) {
          update({ agents: readHistory(active.pair, expires) })
        }
        return
      }
      if (event.key !== null && event.key !== persistKey && event.key !== 'creator.token' && !event.key.startsWith('artoday.activeWorkspace.')) return
      if (event.key === 'creator.token' && event.newValue) {
        // Another tab logged in or refreshed the token. Pause safely and re-verify identity
        // before deciding whether the saved workspace grant still belongs to the same account.
        if (useAuthStore.getState().token !== event.newValue) {
          if (active) disconnectCanvas('', active.pair.grant.scope === 'workspace')
          useAuthStore.setState({ token: event.newValue, initialized: false, checkFailed: false })
          void useAuthStore.getState().loadMe()
        }
        return
      }
      if ((event.key === null || event.key === persistKey) && active?.pair.grant.scope === 'workspace' && savedPair()?.code !== active.pair.code) {
        disconnectCanvas()
      }
      if (event.key === persistKey && savedPair()) {
        // Give the tab that issued a new code priority over background tabs.
        window.setTimeout(() => resumeCanvasConnection(), 500)
        return
      }
      resumeCanvasConnection()
    }
    window.addEventListener('storage', onStorage)
    window.addEventListener('pagehide', onPageHide)
    window.addEventListener('pageshow', onWake)
    window.addEventListener('online', onWake)
    document.addEventListener('visibilitychange', onWake)
    return () => {
      window.removeEventListener('storage', onStorage)
      window.removeEventListener('pagehide', onPageHide)
      window.removeEventListener('pageshow', onWake)
      window.removeEventListener('online', onWake)
      document.removeEventListener('visibilitychange', onWake)
    }
  }, [])
}
