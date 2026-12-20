import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { fixture } from './pairingFixture.mjs'

test('Artoday issues credentials, requires a name, and restricts a single canvas', async t => {
  const { native, code, open, browser } = await fixture(t, 'https://canvas.example.org')
  const { call, read, pair } = await native()
  assert.equal((await call('canvas_inspect')).isError, true)
  assert.equal((await call('canvas_connect')).isError, true)
  assert.equal((await call('canvas_connect', { code })).isError, true)
  assert.equal((await call('canvas_connect', { code: code.replace(/-\d{13}-/, '-1000000000000-'), agentName: 'Test' })).isError, true)
  const pending = pair('Codex · 画布')
  await browser('canvas')
  const status = await pending
  assert.equal(status.scope, 'canvas')
  assert.deepEqual(await read('canvas_connect'), status)
  await assert.rejects(once(open('http://localhost:5173'), 'open'))
  await assert.rejects(once(open(undefined, '/control'), 'open'))
  const invalid = open()
  await once(invalid, 'open')
  invalid.send(JSON.stringify({ proof: '0'.repeat(64), scope: 'workspace' }))
  await once(invalid, 'close')
  for (const [name, args] of [['canvas_list'], ['canvas_open', { projectId: 'A' }], ['canvas_create', { name: 'A' }], ['canvas_arrange', { columns: 0 }]]) {
    assert.equal((await call(name, args)).isError, true)
  }
  assert.equal((await read('canvas_inspect')).name, 'canvas_inspect')
})

test('two simultaneous native agents share one grant and receive only their own replies', async t => {
  const { native, code, expires, browser } = await fixture(t)
  const [a, b] = await Promise.all([native(), native('claude-code')])
  const pa = a.pair('Codex · 分镜')
  const pb = b.pair('Claude · 角色')
  let release
  const gate = new Promise(resolve => { release = resolve })
  const { socket } = await browser('workspace', async request => {
    if (request.args.offset === 1) await gate
    else release()
    return { agent: request.agent, offset: request.args.offset }
  })
  const [first, second] = await Promise.all([pa, pb])
  assert.notEqual(first.agent.id, second.agent.id)
  assert.equal(first.agent.client, 'codex')
  assert.equal(second.agent.name, 'Claude · 角色')
  for (const result of [first, second]) {
    assert.equal(result.connected, true)
    assert.equal(result.expiresAt, new Date(expires).toISOString())
    assert.ok(!JSON.stringify(result).includes(code))
  }
  const wrong = code.slice(0, -1) + (code.endsWith('f') ? '0' : 'f')
  assert.equal((await a.call('canvas_connect', { code: wrong, agentName: 'Other' })).isError, true)
  const results = await Promise.all([a.read('canvas_list', { offset: 1 }), b.read('canvas_list', { offset: 2 })])
  assert.deepEqual(results, [{ agent: first.agent, offset: 1 }, { agent: second.agent, offset: 2 }])
  socket.close(4001)
  await once(socket, 'close')
  const resumed = await browser()
  assert.equal(resumed.agents.length, 2)
  assert.deepEqual(await a.read('canvas_connect'), first)
  assert.deepEqual(await b.read('canvas_connect'), second)
})

test('absolute expiry closes a running relay', async t => {
  const { native, browser, expires } = await fixture(t, undefined, 2500)
  const { pair, call } = await native()
  const pending = pair('Codex')
  const { socket } = await browser()
  await pending
  await once(socket, 'close', { signal: AbortSignal.timeout(5000) })
  assert.ok(Date.now() >= expires)
  assert.equal((await call('canvas_list')).isError, true)
})

test('workspace validates tools and project IDs, explicit disconnect closes relay', async t => {
  const { native, browser, open } = await fixture(t)
  const { client, call, read, pair } = await native()
  const pending = pair('Codex')
  const { socket } = await browser()
  assert.equal((await pending).scope, 'workspace')
  const names = (await client.listTools()).tools.map(t => t.name)
  for (const name of [
    'canvas_search', 'canvas_import', 'canvas_add', 'canvas_update', 'canvas_delete', 'canvas_run', 'canvas_fulfill', 'canvas_upload', 'canvas_trash',
    'film_open', 'film_inspect', 'film_setup', 'film_bible', 'film_scene', 'film_voices', 'film_mix', 'film_produce',
    'video_analyze', 'video_measure_curve', 'motion_templates',
  ]) assert.ok(names.includes(name), 'missing tool ' + name)
  assert.equal((await call('video_measure_curve', { projectId: 'demo', seconds: 99 })).isError, true)
  assert.equal((await read('video_analyze', { projectId: 'demo', videoId: 'vid-1', applyToFilm: true })).args.videoId, 'vid-1')
  assert.equal((await read('motion_templates', { projectId: 'demo', action: 'rules', topic: 'sound' })).args.topic, 'sound')
  assert.equal((await call('film_open', { create: true })).isError, true)
  assert.equal((await call('film_setup', { projectId: 'demo', ratio: '21:9' })).isError, true)
  assert.equal((await call('film_scene', { projectId: 'demo', action: 'set_shots', sceneIndex: 0, shots: [{ seconds: 7 }, { seconds: 5 }] })).isError, true)
  assert.equal((await read('film_open', { projectId: 'demo', create: true, title: '末班车', scenesCount: 3 })).args.title, '末班车')
  assert.equal((await read('canvas_search', { projectId: 'demo', source: 'sfx', query: '雨' })).args.source, 'sfx')
  assert.equal((await read('canvas_search', { projectId: 'demo', source: 'characters', query: '女' })).args.source, 'characters')
  assert.equal((await call('canvas_run', { id: 'node' })).isError, true)
  assert.equal((await call('canvas_trash', { projectId: '../invalid' })).isError, true)
  assert.equal((await read('canvas_run', { projectId: 'demo', id: 'node' })).args.id, 'node')
  assert.deepEqual(
    (await read('canvas_run', { projectId: 'demo', id: 'node', mock: true, mockDurationMs: 1200, mockText: '测试', mockFail: false })).args,
    { projectId: 'demo', id: 'node', mock: true, mockDurationMs: 1200, mockText: '测试', mockFail: false },
  )
  assert.equal((await call('canvas_run', { projectId: 'demo', id: 'node', mock: true, mockDurationMs: 100 })).isError, true)
  assert.deepEqual(
    (await read('canvas_fulfill', { projectId: 'demo', id: 'node', action: 'start', provider: 'Antigravity · Imagen 4', progress: 10 })).args,
    { projectId: 'demo', id: 'node', action: 'start', provider: 'Antigravity · Imagen 4', progress: 10 },
  )
  assert.equal((await call('canvas_fulfill', { projectId: 'demo', id: 'node', action: 'progress', progress: 100 })).isError, true)
  assert.equal((await read('canvas_upload', { projectId: 'demo', name: 'out.png', data: 'iVBORw0KGgo=', opId: 'node', provider: '本地 ComfyUI' })).args.opId, 'node')
  assert.deepEqual(await read('canvas_list'), { name: 'canvas_list', args: { offset: 0 } })
  assert.equal((await call('canvas_open', { projectId: '../other' })).isError, true)
  assert.equal((await read('canvas_open', { projectId: 'demo' })).args.projectId, 'demo')
  assert.equal((await call('canvas_arrange', { columns: 2 })).isError, true)
  assert.equal((await read('canvas_arrange', { projectId: 'demo', columns: 2 })).args.projectId, 'demo')
  socket.send(JSON.stringify({ type: 'disconnect' }))
  await once(socket, 'close')
  await delay(50)
  await assert.rejects(once(open(), 'open'))
  assert.equal((await call('canvas_list')).isError, true)
})

test('relay probes zombie browser sockets on reconnect and rejects genuinely live second tabs with 4003', async t => {
  const { native, browser, open, code } = await fixture(t)
  const { pair, read } = await native()
  const pending = pair('Antigravity · 测试')
  const first = await browser('workspace')
  await pending

  // Relay responds to application-level ping with pong.
  const pongWait = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('missing pong')), 2000)
    const onMsg = raw => {
      const msg = JSON.parse(raw)
      if (msg.type === 'pong') {
        clearTimeout(timer)
        first.socket.off('message', onMsg)
        resolve(msg)
      }
    }
    first.socket.on('message', onMsg)
  })
  first.socket.send(JSON.stringify({ type: 'ping' }))
  await pongWait

  // A second authenticated browser while the first is healthy must be rejected with 4003.
  const { createHash, createHmac } = await import('node:crypto')
  const key = createHash('sha256').update('http://127.0.0.1:5173|' + code).digest()
  const sign = data => createHmac('sha256', key).update(data).digest('hex')
  const authBrowser = async () => {
    const ws = open()
    const [hello] = await once(ws, 'message', { signal: AbortSignal.timeout(3000) })
    const { challenge, proof } = JSON.parse(hello)
    const payload = 'browser|' + ws.protocol + '|' + challenge
    assert.equal(proof, sign('relay|' + payload))
    ws.send(JSON.stringify({ proof: sign('join|' + payload), scope: 'workspace' }))
    return ws
  }
  const competing = await authBrowser()
  const [closeCode] = await once(competing, 'close', { signal: AbortSignal.timeout(3000) })
  assert.equal(closeCode, 4003)

  // Simulate a half-open TCP browser socket (cannot reply to ping) and verify takeover succeeds.
  first.socket._socket.pause()
  const replacement = await authBrowser()
  const [readyRaw] = await once(replacement, 'message', { signal: AbortSignal.timeout(4000) })
  const ready = JSON.parse(readyRaw)
  assert.equal(ready.type, 'ready')
  assert.ok(ready.heartbeat > 0)
  replacement.on('message', raw => {
    const msg = JSON.parse(raw)
    if (msg.id) replacement.send(JSON.stringify({ id: msg.id, result: { ok: true, name: msg.name } }))
  })
  t.after(() => replacement.close(4000))
  first.socket._socket.resume()
  assert.deepEqual(await read('canvas_list'), { ok: true, name: 'canvas_list' })
})

test('native STDIO cold-starts a relay from saved session on boot so a reopened browser connects immediately', async t => {
  const { home, code, expires, native, browser } = await fixture(t)
  const { createHash, randomUUID } = await import('node:crypto')
  const { mkdir, writeFile } = await import('node:fs/promises')
  const { join } = await import('node:path')
  const hash = v => createHash('sha256').update(v).digest('hex')
  const origin = 'http://127.0.0.1:5173'
  const port = Number(code.split('-')[1])
  const runDir = join(home, '.artoday', 'mcp', 'run')
  await mkdir(runDir, { recursive: true, mode: 0o700 })
  const sessionFile = join(runDir, 'v3-' + hash(JSON.stringify([origin, 'codex', undefined])) + '.json')
  await writeFile(sessionFile, JSON.stringify({
    port, expires, key: hash(origin + '|' + code),
    agent: { id: randomUUID(), client: 'codex', name: 'Antigravity · 持久化' },
  }), { mode: 0o600 })

  // No relay is running yet. Simply starting the STDIO MCP server must warm the relay
  // so reopening the browser connects immediately before any tool is called.
  const client = await native()
  const reopened = await browser('workspace')
  assert.ok(Array.isArray(reopened.agents))
  assert.deepEqual(await client.read('canvas_list'), { name: 'canvas_list', args: { offset: 0 } })

  // Closing the browser cleanly (4001) while STDIO stays open keeps the relay and agent list alive.
  reopened.socket.close(4001)
  await once(reopened.socket, 'close')
  const secondOpen = await browser('workspace')
  assert.equal(secondOpen.agents.length, 1)
  assert.deepEqual(await client.read('canvas_list'), { name: 'canvas_list', args: { offset: 0 } })
})

test('1-year agent_token preserves permanent identity across restarts, enforces dev/prod isolation, and supports single-agent revocation', async t => {
  const http = await import('node:http')
  const { createHash, createHmac, randomBytes, randomInt, randomUUID } = await import('node:crypto')
  const { mkdtemp, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { WebSocket } = await import('ws')
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
  const { StdioClientTransport } = await import('@modelcontextprotocol/sdk/client/stdio.js')
  const { script } = await import('./pairingFixture.mjs')

  const relayPort = randomInt(20000, 44000)
  const expires = Date.now() + 365 * 86400000
  const codexId = randomUUID()
  const claudeId = randomUUID()
  const codexToken = 'atm_dev_' + randomBytes(24).toString('hex')
  const claudeToken = 'atm_dev_' + randomBytes(24).toString('hex')
  const prodToken = 'atm_prod_' + randomBytes(24).toString('hex')
  let revokedCodex = false
  let origin = ''
  let relayKey = ''

  const apiServer = http.createServer((req, res) => {
    if (req.method === 'POST' && req.url === '/api/mcp/resolve') {
      const auth = req.headers.authorization || ''
      const tok = auth.startsWith('Bearer ') ? auth.slice(7) : ''
      if (tok === codexToken && !revokedCodex) {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        return res.end(JSON.stringify({
          code: 0,
          data: {
            env: 'dev', origin,
            agent: { id: codexId, client: 'codex', name: 'Codex · 分镜', tokenPrefix: codexToken.slice(0, 16) },
            grant: { id: 'mgr_1', scope: 'workspace', port: relayPort, relayKey, expires },
          },
        }))
      }
      if (tok === claudeToken) {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        return res.end(JSON.stringify({
          code: 0,
          data: {
            env: 'dev', origin,
            agent: { id: claudeId, client: 'claude-code', name: 'Claude · 配音', tokenPrefix: claudeToken.slice(0, 16) },
            grant: { id: 'mgr_1', scope: 'workspace', port: relayPort, relayKey, expires },
          },
        }))
      }
      res.writeHead(401, { 'Content-Type': 'application/json' })
      return res.end(JSON.stringify({ code: 401, message: '此助手令牌已被撤销' }))
    }
    res.writeHead(404)
    res.end()
  })
  await new Promise(resolve => apiServer.listen(0, '127.0.0.1', resolve))
  t.after(() => apiServer.close())
  origin = `http://127.0.0.1:${apiServer.address().port}`
  relayKey = createHash('sha256').update(origin + '|AT3-fixed').digest('hex')
  const sign = d => createHmac('sha256', Buffer.from(relayKey, 'hex')).update(d).digest('hex')

  const connectBrowser = async () => {
    for (let i = 0; i < 150; i++) {
      const ws = new WebSocket('ws://127.0.0.1:' + relayPort, randomBytes(16).toString('hex'), { origin })
      let hello
      try { [hello] = await once(ws, 'message', { signal: AbortSignal.timeout(2000) }) } catch {
        await delay(40)
        continue
      }
      const { challenge, proof } = JSON.parse(hello)
      const payload = 'browser|' + ws.protocol + '|' + challenge
      assert.equal(proof, sign('relay|' + payload))
      ws.send(JSON.stringify({ proof: sign('join|' + payload), scope: 'workspace' }))
      const [readyRaw] = await once(ws, 'message')
      const ready = JSON.parse(readyRaw)
      assert.equal(ready.type, 'ready')
      ws.on('message', raw => {
        const msg = JSON.parse(raw)
        if (msg.id) ws.send(JSON.stringify({ id: msg.id, result: { agent: msg.agent, name: msg.name } }))
      })
      t.after(() => ws.close(4000))
      return ws
    }
    throw new Error('relay did not start')
  }

  const startAgent = async (home, clientId, token) => {
    const client = new Client({ name: clientId, version: '1' })
    await client.connect(new StdioClientTransport({
      command: process.execPath, args: [script],
      env: { HOME: home, USERPROFILE: home, ARTODAY_ORIGIN: origin, ARTODAY_CLIENT: clientId, ...(token ? { ARTODAY_AGENT_TOKEN: token } : {}) },
    }))
    t.after(() => client.close())
    const call = (name, args = {}) => client.callTool({ name, arguments: args })
    const read = async (name, args = {}) => {
      const resp = await call(name, args)
      assert.ok(!resp.isError, resp.content[0].text)
      return JSON.parse(resp.content[0].text)
    }
    return { client, call, read }
  }

  // 1. Fresh home with ONLY ARTODAY_AGENT_TOKEN boots relay automatically without calling canvas_connect first.
  const home1 = await mkdtemp(join(tmpdir(), 'artoday-tok1-'))
  t.after(() => rm(home1, { recursive: true, force: true }))
  const codex1 = await startAgent(home1, 'codex', codexToken)
  const browserWs = await connectBrowser()
  const res1 = await codex1.read('canvas_list')
  assert.equal(res1.agent.id, codexId)
  assert.equal(res1.agent.name, 'Codex · 分镜')
  assert.equal(res1.agent.env, 'dev')

  // 2. Prod token MUST be rejected immediately on dev origin.
  const bad = await codex1.call('canvas_connect', { token: prodToken })
  assert.equal(bad.isError, true)
  assert.match(bad.content[0].text, /线上环境/)

  // 3. Simulate reboot / brand-new cache dir 1 month later with ONLY the same agent_token:
  // Artoday recognizes the EXACT same codexId and name!
  await codex1.client.close()
  const home2 = await mkdtemp(join(tmpdir(), 'artoday-tok2-'))
  t.after(() => rm(home2, { recursive: true, force: true }))
  const codex2 = await startAgent(home2, 'codex', codexToken)
  const res2 = await codex2.read('canvas_list')
  assert.equal(res2.agent.id, codexId)
  assert.equal(res2.agent.name, 'Codex · 分镜')

  // 4. Pair sibling agent (Claude), then revoke ONLY Codex: Codex is blocked, Claude keeps working!
  const claudeHome = await mkdtemp(join(tmpdir(), 'artoday-tok3-'))
  t.after(() => rm(claudeHome, { recursive: true, force: true }))
  const claude = await startAgent(claudeHome, 'claude-code', claudeToken)
  assert.equal((await claude.read('canvas_list')).agent.id, claudeId)

  revokedCodex = true
  browserWs.send(JSON.stringify({ type: 'revoke_agent', agentId: codexId }))
  await delay(80)
  assert.equal((await codex2.call('canvas_list')).isError, true)
  assert.equal((await claude.read('canvas_list')).agent.id, claudeId)
})
