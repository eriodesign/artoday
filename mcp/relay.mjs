import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { WebSocketServer, WebSocket } from 'ws'
import { z } from 'zod'
import { challenge, forgetGrant, origin } from './local.mjs'

const identity = z.object({
  id: z.string().uuid(), client: z.string().regex(/^[\w.-]{1,48}$/),
  name: z.string().min(1).max(64).regex(/^[^\x00-\x1f\x7f]+$/),
  tokenPrefix: z.string().max(24).optional(),
  env: z.enum(['dev', 'prod']).optional(),
})
const slow = new Set(['canvas_import', 'canvas_upload', 'film_voices', 'film_produce', 'film_bible', 'video_analyze', 'video_measure_curve'])
const needsWorkspace = new Set(['canvas_list', 'canvas_open', 'canvas_create', 'canvas_trash'])
const noTarget = new Set(['canvas_list', 'canvas_inspect', 'canvas_create'])
const send = (socket, data) => {
  if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(data))
}

const HEARTBEAT_MS = 15_000
const WATCH_HEARTBEAT_MS = 30_000
const WORKSPACE_IDLE_MS = 30 * 60 * 1000
const SHORT_IDLE_MS = 60_000
const WAIT_BROWSER_MS = 35_000
const PROBE_TIMEOUT_MS = 1_200

// One authenticated browser owns the grant. Each RPC has a fresh ID and
// its own reply socket, even when two instances of the same client overlap.
export async function runRelay(commands) {
  if (!process.send) throw new Error('请通过 canvas_connect 或 --pair 启动连接器。')
  const [{ port, key, expires }] = await once(process, 'message')
  const ws = new WebSocketServer({
    host: '127.0.0.1', port, maxPayload: 34 * 2 ** 20,
    verifyClient: ({ origin: site, req }) => {
      if (Date.now() >= expires || req.headers.host !== '127.0.0.1:' + port ||
          !/^[a-f0-9]{32}$/.test(req.headers['sec-websocket-protocol'])) return false
      return req.url === '/control' || req.url === '/watch' ? !site : req.url === '/' && site === origin
    },
  })
  try { await once(ws, 'listening') } catch (err) {
    return process.send(err.code, () => process.exit(0))
  }
  let browser
  let scope
  let browserEnroll = false
  let idle
  let expiryTimer
  let heartbeat
  let browserMissed = 0
  let probing = false
  let cancelProbe
  const agents = new Map()
  const revokedAgents = new Map()
  const pending = new Map()
  const waiting = new Set()
  const watchers = new Set()
  let closing = false

  function isAgentRevoked(agent) {
    if (!agent?.id) return false
    const entry = revokedAgents.get(agent.id)
    if (!entry) return false
    return entry.has('*') || (agent.tokenPrefix && entry.has(agent.tokenPrefix))
  }

  function revokeAgent(agentId, tokenPrefix) {
    if (typeof agentId !== 'string' || !agentId) return
    let blocked = revokedAgents.get(agentId)
    if (!blocked) {
      blocked = new Set()
      revokedAgents.set(agentId, blocked)
    }
    blocked.add(tokenPrefix || '*')
    const existing = agents.get(agentId)
    if (existing && (!tokenPrefix || existing.tokenPrefix === tokenPrefix)) {
      agents.delete(agentId)
    }
    for (const entry of watchers) {
      if (entry.agent?.id === agentId && (!tokenPrefix || entry.agent.tokenPrefix === tokenPrefix)) {
        send(entry.socket, { type: 'revoked', agentId, tokenPrefix: tokenPrefix || null })
        entry.socket.terminate()
      }
    }
  }

  function updateIdle() {
    clearTimeout(idle)
    idle = undefined
    if (closing || browser || waiting.size > 0 || watchers.size > 0) return
    const delayMs = scope === 'workspace' ? WORKSPACE_IDLE_MS : SHORT_IDLE_MS
    idle = setTimeout(() => stop(false), delayMs)
  }

  function stop(revoke = true) {
    if (closing) return
    closing = true
    clearTimeout(idle)
    clearTimeout(expiryTimer)
    clearInterval(heartbeat)
    clearInterval(watchHeartbeat)
    cancelProbe?.()
    if (revoke) {
      forgetGrant(key)
      for (const entry of watchers) send(entry.socket, { type: 'revoked' })
    }
    for (const socket of ws.clients) socket.terminate()
    ws.close(() => process.exit(0))
  }

  const watchHeartbeat = setInterval(() => {
    for (const entry of watchers) entry.tick()
  }, WATCH_HEARTBEAT_MS)
  watchHeartbeat.unref()
  updateIdle()

  // A year exceeds the maximum delay accepted by Node timers.
  function untilExpiry() {
    const remaining = expires - Date.now()
    if (remaining <= 0) return stop()
    expiryTimer = setTimeout(untilExpiry, Math.min(remaining, 2147000000))
  }
  untilExpiry()

  function detachBrowser(socket, code) {
    if (browser !== socket) return
    browser = undefined
    clearInterval(heartbeat)
    heartbeat = undefined
    for (const reply of pending.values()) reply({ error: '画布已断开，请先检查任务状态。' })
    if (code === 4000) return stop()
    updateIdle()
  }

  function bindBrowser(socket, grant) {
    if (closing || socket.readyState !== WebSocket.OPEN) return
    browser = socket
    scope = grant.scope
    browserEnroll = Boolean(grant.enroll)
    browserMissed = 0
    updateIdle()
    clearInterval(heartbeat)
    heartbeat = setInterval(() => {
      if (browser !== socket || socket.readyState !== WebSocket.OPEN) return
      if (++browserMissed >= 2) {
        socket.terminate()
        return
      }
      try {
        socket.ping()
        send(socket, { type: 'ping' })
      } catch {
        socket.terminate()
      }
    }, HEARTBEAT_MS)
    heartbeat.unref()
    socket.on('pong', () => { browserMissed = 0 })
    send(socket, { type: 'ready', agents: [...agents.values()], heartbeat: HEARTBEAT_MS })
    socket.on('message', raw => {
      browserMissed = 0
      try {
        const { id, result, error, type, agentId, tokenPrefix } = JSON.parse(raw.toString())
        if (type === 'disconnect' || Date.now() >= expires) return stop()
        if (type === 'revoke_agent') return revokeAgent(agentId, tokenPrefix)
        if (type === 'ping') return send(socket, { type: 'pong' })
        if (type === 'pong') return
        const reply = pending.get(id)
        if (reply) reply({ result, error })
      } catch { socket.terminate() }
    })
    socket.on('close', code => detachBrowser(socket, code))
    for (const resume of waiting) resume()
    waiting.clear()
  }

  function attach(socket, grant) {
    if (!['workspace', 'canvas'].includes(grant.scope)) return socket.close(4003)
    if (!browser) return bindBrowser(socket, grant)
    if (browser.readyState !== WebSocket.OPEN) {
      const stale = browser
      detachBrowser(stale, 1006)
      stale.terminate()
      return bindBrowser(socket, grant)
    }
    // An existing socket may be half-open after a fast refresh, crash, or sleep.
    // Actively ping it before rejecting the newcomer as a competing tab.
    if (probing) return socket.close(4003)
    probing = true
    const currentBrowser = browser
    let settled = false
    const cleanup = () => {
      probing = false
      if (cancelProbe === onNewcomerClose) cancelProbe = undefined
      clearTimeout(probeTimer)
      currentBrowser.off('pong', onPong)
      currentBrowser.off('message', onMsg)
      currentBrowser.off('close', onCurrentClose)
      socket.off('close', onNewcomerClose)
    }
    const finish = alive => {
      if (settled) return
      settled = true
      cleanup()
      if (closing || socket.readyState !== WebSocket.OPEN) return
      if (alive && browser === currentBrowser && currentBrowser.readyState === WebSocket.OPEN) {
        socket.close(4003)
        return
      }
      if (browser === currentBrowser) {
        detachBrowser(currentBrowser, 1006)
        currentBrowser.terminate()
      }
      if (!browser) bindBrowser(socket, grant)
      else socket.close(4003)
    }
    const onPong = () => finish(true)
    const onMsg = () => finish(true)
    const onCurrentClose = () => finish(false)
    const onNewcomerClose = () => {
      if (settled) return
      settled = true
      cleanup()
    }
    cancelProbe = onNewcomerClose
    const probeTimer = setTimeout(() => finish(false), PROBE_TIMEOUT_MS)
    currentBrowser.once('pong', onPong)
    currentBrowser.once('message', onMsg)
    currentBrowser.once('close', onCurrentClose)
    socket.once('close', onNewcomerClose)
    try { currentBrowser.ping() } catch { finish(false) }
  }

  function watch(socket, request) {
    if (closing || Date.now() >= expires) return socket.terminate()
    let parsedAgent
    if (request?.agent) {
      try {
        parsedAgent = identity.parse(request.agent)
      } catch { /* Ignore invalid optional agent metadata on passive watcher. */ }
    }
    if (parsedAgent && isAgentRevoked(parsedAgent)) {
      send(socket, { type: 'revoked', agentId: parsedAgent.id })
      return socket.terminate()
    }
    let missed = 0
    const entry = {
      socket,
      agent: parsedAgent,
      tick() {
        if (socket.readyState !== WebSocket.OPEN) return socket.terminate()
        if (++missed >= 2) return socket.terminate()
        try { socket.ping() } catch { socket.terminate() }
      },
    }
    socket.on('pong', () => { missed = 0 })
    watchers.add(entry)
    updateIdle()
    // Restore a live paired STDIO agent's presence if the relay restarted.
    if (parsedAgent) {
      const fresh = !agents.has(parsedAgent.id)
      if (fresh && agents.size >= 100) agents.delete(agents.keys().next().value)
      agents.set(parsedAgent.id, parsedAgent)
      if (fresh && browser) send(browser, { type: 'agent', agent: parsedAgent })
    }
    send(socket, { type: 'watching', connected: !!browser, scope: scope ?? null })
    socket.once('close', () => {
      watchers.delete(entry)
      updateIdle()
    })
  }

  function dispatch(socket, request) {
    if (!browser) {
      const later = () => {
        clearTimeout(timer)
        dispatch(socket, request)
      }
      const timer = setTimeout(() => {
        waiting.delete(later)
        updateIdle()
        send(socket, { error: '未连接到 Artoday。请打开授权的页面并确认本机网络权限及有效期。' })
      }, WAIT_BROWSER_MS)
      waiting.add(later)
      updateIdle()
      socket.once('close', () => { clearTimeout(timer); waiting.delete(later); updateIdle() })
      return
    }
    try {
      if (Date.now() >= expires) return stop()
      const agent = identity.parse(request.agent)
      if (isAgentRevoked(agent)) throw new Error('此助手的授权已失效，请在 Artoday MCP 面板重新连接。')
      const { name } = request
      if (name !== 'canvas_connect' && !commands.has(name)) throw new Error('未知画布工具。')
      if (!agents.has(agent.id) && agents.size >= 100) agents.delete(agents.keys().next().value)
      agents.set(agent.id, agent)
      send(browser, { type: 'agent', agent })
      if (name === 'canvas_connect') {
        if (browserEnroll && scope === 'workspace' && !agent.tokenPrefix) {
          const id = randomUUID()
          const timer = setTimeout(() => reply({ error: '画布响应超时，请先核对画布再操作。' }), 12000)
          const clear = () => { clearTimeout(timer); pending.delete(id) }
          const reply = data => {
            clear()
            if (data?.result?.agent?.id) {
              try {
                const enrolled = identity.parse(data.result.agent)
                agents.delete(agent.id)
                agents.set(enrolled.id, enrolled)
              } catch { /* keep previous entry if custom */ }
            }
            send(socket, data)
          }
          pending.set(id, reply)
          socket.once('close', clear)
          send(browser, { id, name, args: {}, agent })
          return
        }
        send(socket, {
          result: {
            connected: true,
            agent,
            scope,
            expiresAt: new Date(expires).toISOString(),
            ...(agent.env ? { env: agent.env, origin } : {}),
          },
        })
        return
      }
      const args = commands.get(name).parse(request.args)
      if (scope !== 'workspace' && needsWorkspace.has(name)) throw new Error('仅授权了当前画布，无法访问项目列表或切换画布。')
      if (scope === 'workspace' && !noTarget.has(name) && !args.projectId) throw new Error('工作空间模式下请指定 projectId。')
      const id = randomUUID()
      const timer = setTimeout(() => reply({ error: '画布响应超时，请先核对画布再操作。' }), slow.has(name) ? 55000 : 12000)
      const clear = () => { clearTimeout(timer); pending.delete(id) }
      const reply = data => { clear(); send(socket, data) }
      pending.set(id, reply)
      socket.once('close', clear)
      send(browser, { id, name, args, agent })
    } catch (error) {
      send(socket, { error: error.message })
    }
  }
  ws.on('connection', (socket, req) => {
    socket.on('error', () => socket.terminate())
    if (req.url === '/control') {
      challenge(socket, key, 'agent', socket.protocol, request => dispatch(socket, request))
    } else if (req.url === '/watch') {
      challenge(socket, key, 'watch', socket.protocol, request => watch(socket, request))
    } else {
      challenge(socket, key, 'browser', socket.protocol, request => attach(socket, request))
    }
  })
  process.send('ready', () => process.disconnect())
}
