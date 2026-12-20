import assert from 'node:assert/strict'
import { createHmac, createHash } from 'node:crypto'
import { beforeEach, afterEach, test } from 'node:test'
import { createTestServer, routerSsr } from './testServer.mjs'

const server = await createTestServer(routerSsr)
const {
  useCanvasConnection,
  issueCanvasGrant,
  disconnectCanvas,
  resumeCanvasConnection,
  refreshMcpState,
  createAgentToken,
  revokeAgentToken,
  rotateAgentToken,
} = await server.ssrLoadModule('/src/stores/canvasConnection.ts')
const { useAuthStore } = await server.ssrLoadModule('/src/stores/auth.ts')
const { default: http } = await server.ssrLoadModule('/src/lib/http.ts')
const state = useCanvasConnection.getState
const grant = { scope: 'workspace', name: 'personal', workspaceId: null }
const agent = { name: 'Codex · test', client: 'codex', id: crypto.randomUUID() }
const store = new Map()
let socket

beforeEach(() => {
  store.clear()
  globalThis.localStorage = {
    getItem: key => store.get(key) ?? null,
    setItem: (key, value) => store.set(key, value),
    removeItem: key => store.delete(key),
  }
  globalThis.window = { setTimeout, clearTimeout, crypto }
  globalThis.location = { origin: 'https://artoday.example' }
  globalThis.WebSocket = class {
    static OPEN = 1
    readyState = 1
    sent = []
    constructor(url, nonce) { this.nonce = nonce; socket = this }
    send(data) { this.sent.push(JSON.parse(data)) }
    close(code) { this.readyState = 3; this.onclose?.({ code }) }
    message(data) { return this.onmessage({ data: JSON.stringify(data) }) }
  }
  socket = undefined
  store.set('creator.token', 'test')
  useAuthStore.setState({ initialized: true, user: { id: 'A' }, token: 'test', checkFailed: false })
})
afterEach(() => disconnectCanvas())

async function ready(agents = [], heartbeat) {
  for (let i = 0; i < 500 && socket?.readyState !== 1; i++) await new Promise(resolve => setTimeout(resolve, 5))
  assert.equal(socket?.readyState, 1, state().error)
  const key = createHash('sha256').update(location.origin + '|' + state().code).digest()
  const challenge = 'f'.repeat(32)
  const proof = createHmac('sha256', key).update('relay|browser|' + socket.nonce + '|' + challenge).digest('hex')
  await socket.message({ challenge, proof })
  await socket.message({ type: 'ready', agents, ...(heartbeat ? { heartbeat } : {}) })
  assert.equal(state().state, 'on')
}

test('network loss, refresh and relay restart preserve history without fabricating live sessions', async () => {
  issueCanvasGrant(grant, () => {})
  const code = state().code
  await ready()
  await socket.message({ type: 'agent', agent })
  const seen = state().agents[0].lastSeen
  socket.close(1006)
  assert.equal(state().state, 'waiting')
  assert.equal(state().agents[0].attached, false)
  resumeCanvasConnection()
  await ready([agent])
  assert.equal(state().agents[0].lastSeen, seen)
  assert.equal(state().agents[0].attached, true)
  disconnectCanvas('', true)
  resumeCanvasConnection()
  assert.equal(state().code, code)
  assert.equal(state().agents[0].attached, false)
  await ready([])
  assert.equal(state().agents[0].attached, false)
  await socket.message({ type: 'agent', agent })
  assert.equal(state().agents.length, 1)
  assert.equal(state().agents[0].attached, true)
  issueCanvasGrant(grant, () => {})
  assert.notEqual(state().code, code)
  assert.deepEqual(state().agents, [])
  disconnectCanvas()
  resumeCanvasConnection()
  assert.equal(state().grant, null)
  assert.equal(store.size, 1)
})

test('changing accounts or spaces clears the grant and history, canvas scope never persists', async () => {
  for (const change of ['user', 'space']) {
    issueCanvasGrant(grant, () => {})
    await ready([agent])
    if (change === 'user') useAuthStore.setState({ user: { id: 'B' } })
    else store.set('artoday.activeWorkspace.B', 'team')
    resumeCanvasConnection()
    assert.equal(state().grant, null)
    assert.ok(![...store.keys()].some(k => k.startsWith('artoday.canvasMcp')))
  }
  issueCanvasGrant({ ...grant, workspaceId: 'team', scope: 'canvas', session: 1 }, () => {})
  await ready([agent])
  disconnectCanvas()
  resumeCanvasConnection()
  assert.equal(state().grant, null)
  assert.ok(![...store.keys()].some(k => k.startsWith('artoday.canvasMcp')))
})

test('temporary login failures gate connection until retry, rejected credentials clear the grant', async () => {
  issueCanvasGrant(grant, () => {})
  const code = state().code
  disconnectCanvas('', true)
  useAuthStore.setState({ user: null, initialized: false })
  http.get = async () => { throw Object.assign(new Error('unavailable'), { status: 503 }) }
  await useAuthStore.getState().loadMe()
  resumeCanvasConnection()
  assert.equal(state().grant, null)
  assert.equal(useAuthStore.getState().checkFailed, true)
  assert.equal(store.get('creator.token'), 'test')
  http.get = async () => ({ id: 'A' })
  await useAuthStore.getState().loadMe()
  resumeCanvasConnection()
  assert.equal(state().code, code)
  http.get = async () => { throw Object.assign(new Error('expired'), { status: 401 }) }
  await useAuthStore.getState().loadMe()
  resumeCanvasConnection()
  assert.equal(state().grant, null)
  assert.equal(store.size, 0)
})

test('heartbeat replies pong, probes stale sockets, and tolerates slight backward clock skew', async () => {
  issueCanvasGrant(grant, () => {})
  const code = state().code
  await ready([], 50)
  await socket.message({ type: 'ping' })
  assert.deepEqual(socket.sent.at(-1), { type: 'pong' })
  // Wait for heartbeat watchdog (50 * 2.5 = 125ms) to emit a liveness ping probe.
  await new Promise(resolve => setTimeout(resolve, 180))
  assert.deepEqual(socket.sent.at(-1), { type: 'ping' })
  await socket.message({ type: 'pong' })
  assert.equal(state().state, 'on')

  // Simulate slight backward NTP clock step (expires 10s beyond now + 365d): must not wipe grant.
  disconnectCanvas('', true)
  const skewedExpires = Date.now() + 365 * 86400000 + 10_000
  const skewedCode = code.replace(/-\d{13}-/, `-${skewedExpires}-`)
  store.set('artoday.canvasMcp.grant.v3', JSON.stringify({ userId: 'A', grant, code: skewedCode }))
  resumeCanvasConnection()
  assert.equal(state().code, skewedCode)
  assert.ok(store.has('artoday.canvasMcp.grant.v3'))
})

test('same-user token refresh pauses without revoking and resumes after verification', async () => {
  issueCanvasGrant(grant, () => {})
  const code = state().code
  await ready([agent])
  // Simulate another tab refreshing creator.token while this tab still holds the previous token.
  store.set('creator.token', 'refreshed-token')
  resumeCanvasConnection()
  assert.equal(state().grant, null)
  assert.ok(store.has('artoday.canvasMcp.grant.v3'))
  // Verification confirms same user: connection resumes with the same grant.
  useAuthStore.setState({ token: 'refreshed-token', user: { id: 'A' }, initialized: true })
  resumeCanvasConnection()
  assert.equal(state().code, code)
  await ready([agent])
})

test('Web Lock takeover hands control immediately when primary tab closes', async () => {
  let held = true
  let waitingResolver
  const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      locks: {
        request(_name, options, cb) {
          if (options.ifAvailable) return Promise.resolve(cb(held ? null : {}))
          return new Promise((resolve, reject) => {
            options.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })))
            waitingResolver = () => resolve(cb({}))
          })
        },
      },
    },
  })
  try {
    issueCanvasGrant(grant, () => {})
    await new Promise(resolve => setTimeout(resolve, 10))
    assert.equal(state().error, '')
    assert.equal(state().shared, true)
    assert.equal(socket, undefined)
    held = false
    waitingResolver()
    assert.equal(state().shared, false)
    await ready([])
    assert.equal(state().error, '')
  } finally {
    disconnectCanvas()
    if (originalNavigator) Object.defineProperty(globalThis, 'navigator', originalNavigator)
    else delete globalThis.navigator
  }
})

test('server-backed MCP state restores 1-year grant and agents after empty localStorage, and supports per-agent rotate/revoke', async () => {
  const { issuePairingCode } = await server.ssrLoadModule('/src/lib/canvasPairing.ts')
  const { code, port, expires } = issuePairingCode()
  const origGet = http.get
  const origPost = http.post
  const origDelete = http.delete
  try {
    // localStorage has NO saved grant (simulates browser cache cleared / 1 month later re-login).
    http.get = async url => {
      if (url === '/mcp/state') {
        return {
          env: 'prod',
          origin: 'https://artoday.example',
          grant: {
            id: 'mgr_srv1', scope: 'workspace', workspaceId: null, env: 'prod',
            origin: 'https://artoday.example', code, port, expires,
            expiresAt: new Date(expires).toISOString(),
          },
          agents: [{
            id: agent.id, recordId: 'agt_1', client: 'codex', name: 'Codex · 上个月',
            tokenPrefix: 'atm_prod_12345678', env: 'prod', origin: 'https://artoday.example',
            expires, expiresAt: new Date(expires).toISOString(),
            lastSeenAt: new Date().toISOString(), createdAt: new Date().toISOString(),
          }],
        }
      }
      return origGet(url)
    }
    await refreshMcpState(true)
    assert.equal(state().code, code)
    assert.equal(state().grantId, 'mgr_srv1')
    assert.equal(state().agents.length, 1)
    assert.equal(state().agents[0].name, 'Codex · 上个月')
    assert.equal(state().agents[0].tokenPrefix, 'atm_prod_12345678')
    await ready([agent])

    // Rotate this single agent's token: sends targeted revoke_agent with old tokenPrefix.
    http.post = async url => {
      assert.ok(url.endsWith('/rotate'))
      return {
        env: 'prod', origin: 'https://artoday.example',
        agentToken: 'atm_prod_' + 'c'.repeat(48),
        agent: {
          id: agent.id, recordId: 'agt_1', client: 'codex', name: 'Codex · 上个月',
          tokenPrefix: 'atm_prod_cccccccc', env: 'prod', origin: 'https://artoday.example',
          expires, expiresAt: new Date(expires).toISOString(),
        },
      }
    }
    const rotated = await rotateAgentToken(agent.id)
    assert.equal(rotated.agent.tokenPrefix, 'atm_prod_cccccccc')
    assert.deepEqual(socket.sent.at(-1), { type: 'revoke_agent', agentId: agent.id, tokenPrefix: 'atm_prod_12345678' })
    assert.equal(state().agents[0].tokenPrefix, 'atm_prod_cccccccc')

    // Revoke only this single agent: removes from list and sends revoke_agent to relay.
    http.delete = async url => {
      assert.ok(url.includes(agent.id))
      return { id: agent.id, revoked: true }
    }
    await revokeAgentToken(agent.id)
    assert.equal(state().agents.length, 0)
    assert.deepEqual(socket.sent.at(-1), { type: 'revoke_agent', agentId: agent.id })
  } finally {
    http.get = origGet
    http.post = origPost
    http.delete = origDelete
  }
})

test('adding a workspace assistant keeps previous offline assistants without persisting instructions', async () => {
  const { issuePairingCode } = await server.ssrLoadModule('/src/lib/canvasPairing.ts')
  const origin = location.origin
  const { code, port, expires } = issuePairingCode()
  const expiresAt = new Date(expires).toISOString()
  const original = http.post
  const agentToken = 'atm_prod_' + 'b'.repeat(48)
  try {
    http.post = async (url, { client, name }) => {
      assert.equal(url, '/mcp/agents')
      return {
        agentToken, origin, env: 'prod',
        grant: { ...grant, id: 'example', origin, env: 'prod', code, port, expires, expiresAt },
        agent: { id: client, name, client, origin, env: 'prod', tokenPrefix: agentToken.slice(0, 16), expires, expiresAt },
      }
    }
    for (const client of ['codex', 'cursor']) await createAgentToken(client, client, grant.name, () => {})
    assert.deepEqual(state().agents.map(a => [a.id, a.attached]), [['cursor', false], ['codex', false]])
    assert(!JSON.stringify(state()).includes(agentToken))
    assert(![...store.values()].some(value => value.includes(agentToken)))
  } finally {
    http.post = original
  }
})

test('a roster requested before a new grant cannot revoke the newly added assistant', async () => {
  const { issuePairingCode } = await server.ssrLoadModule('/src/lib/canvasPairing.ts')
  const { code, port, expires } = issuePairingCode()
  const origin = location.origin
  const data = { ...grant, id: 'grant', origin, env: 'prod', code, port, expires, expiresAt: new Date(expires).toISOString() }
  const original = { get: http.get, post: http.post }
  let release
  try {
    http.get = () => new Promise(resolve => { release = resolve })
    http.post = async () => ({ grant: data, agent: { ...agent, tokenPrefix: 'example' }, origin, env: 'prod' })
    const pending = refreshMcpState(true)
    await createAgentToken(agent.client, agent.name, grant.name, () => {})
    await ready([{ ...agent, tokenPrefix: 'example' }])
    release({ grant: data, agents: [] })
    await pending
    assert.equal(state().agents[0]?.id, agent.id)
    assert.equal(state().agents[0].attached, true)
    assert.ok(!socket.sent.some(msg => msg.type === 'revoke_agent'))
  } finally {
    Object.assign(http, original)
  }
})
