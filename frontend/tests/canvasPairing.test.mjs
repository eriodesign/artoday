import assert from 'node:assert/strict'
import { createHash, createHmac } from 'node:crypto'
import { test } from 'node:test'
import { readFile } from 'node:fs/promises'
import { createTestServer } from './testServer.mjs'

const server = await createTestServer()
const { parsePairingCode, issuePairingCode, browserHandshake, canvasInstallPrompt, mcpEnvironment, canvasTokenInstallPrompt } = await server.ssrLoadModule('/src/lib/canvasPairing.ts')

test('Artoday grants have 128 bits of randomness and one fixed 365-day deadline', () => {
  const now = Date.now()
  const { code, port, expires } = issuePairingCode(now)
  assert.equal(expires, now + 365 * 86400000)
  assert.match(code, /^AT3-\d{5}-\d{13}-[a-f0-9]{32}$/)
  assert.notEqual(issuePairingCode(now).code, code)
  assert.deepEqual(parsePairingCode(code, expires - 1), { port, expires })
  assert.equal(parsePairingCode(code, expires), null)
  assert.equal(parsePairingCode(code, now - 1), null)
  for (const invalid of ['https://example.org/' + code, code.replace(String(port), '10230'),
    code.replace(String(port), '44000'), code.slice(1, -1), '33445-' + 'a'.repeat(32)]) {
    assert.equal(parsePairingCode(invalid), null)
  }
})

test('browser validates a site-bound relay proof and signs a distinct challenge response', async () => {
  const origin = 'https://artoday.example'
  const { code } = issuePairingCode()
  const key = createHash('sha256').update(origin + '|' + code).digest()
  const sign = data => createHmac('sha256', key).update(data).digest('hex')
  const { nonce, respond } = await browserHandshake(origin, code)
  const salt = 'c'.repeat(32)
  const msg = 'browser|' + nonce + '|' + salt
  const proof = sign('relay|' + msg)
  assert.equal(await respond(salt, proof), sign('join|' + msg))
  assert.equal(await respond(salt, sign('join|' + msg)), null)
  assert.equal(await respond(salt, sign('relay|agent|' + nonce + '|' + salt)), null)
  assert.equal(await (await browserHandshake(origin, code)).respond(salt, proof), null)
})

test('one prompt carries the reusable code and site origin without project or login data', () => {
  const { code } = issuePairingCode()
  for (const origin of ['http://127.0.0.1:5173', 'http://[::1]:5173', 'https://example.org:8080']) {
    const prompt = canvasInstallPrompt(origin.replace('://', '://user:password@') + '/projects/private?token=secret#hash', code)
    assert.ok(prompt.includes(origin + '/mcp.txt'))
    assert.ok(prompt.includes(code))
    assert.match(prompt, /artoday_canvas.*canvas_connect.*agentName.*--pair.*不要回显/)
    assert.doesNotMatch(prompt, /user:password|private|secret|#hash/)
  }
  assert.throws(() => canvasInstallPrompt('https://example.org', 'not-a-code'))
})

test('the public MCP guide provides same-site downloads, client registration and live pairing', async () => {
  const guide = await readFile(new URL('../public/mcp.txt', import.meta.url), 'utf8')
  assert.ok(guide.includes('$ORIGIN/mcp/artoday-canvas.mjs.sha256'))
  const env = '--env "ARTODAY_ORIGIN=$ORIGIN"'
  for (const command of [
    'codex mcp add artoday_canvas ' + env + ' --env ARTODAY_CLIENT=codex',
    'claude mcp add --scope user --transport stdio artoday_canvas ' + env + ' --env ARTODAY_CLIENT=claude-code',
    'agy mcp add ' + env + ' --env ARTODAY_CLIENT=antigravity artoday_canvas',
  ]) assert.ok(guide.includes(command + ' -- "$NODE" "$FILE"'))
  assert.ok(guide.includes('claude_desktop_config.json'))
  assert.ok(guide.includes('ARTODAY_ORIGIN="$ORIGIN" ARTODAY_CLIENT="$CLIENT" ARTODAY_AGENT="$AGENT"'))
  assert.ok(guide.includes('& $NODE $FILE --pair'))
  assert.ok(guide.includes('canvas_connect({"code":"<CODE>","agentName":"<AGENT>"})'))
  assert.ok(guide.includes('"$CODE" | "$NODE" "$FILE" --pair'))
  assert.ok(guide.includes('不要复述配对号'))
  assert.ok(guide.includes('365 天'))
})

test('reject non-web or shell-special hosts before constructing installation commands', () => {
  for (const url of ['http://example.org', 'file:///tmp/a', 'data:text/html,test', 'https://$(id).example.org']) {
    assert.throws(() => canvasInstallPrompt(url, issuePairingCode().code))
  }
})

test('environment classification strictly separates local dev from online prod', () => {
  const dev = mcpEnvironment('http://127.0.0.1:5173')
  assert.equal(dev.env, 'dev')
  assert.equal(dev.serverName, 'artoday_canvas_dev')
  assert.equal(dev.tokenPrefix, 'atm_dev_')

  const prod = mcpEnvironment('https://artoday.app')
  assert.equal(prod.env, 'prod')
  assert.equal(prod.serverName, 'artoday_canvas')
  assert.equal(prod.tokenPrefix, 'atm_prod_')

  const devTok = 'atm_dev_' + 'a'.repeat(48)
  const prodTok = 'atm_prod_' + 'b'.repeat(48)
  assert.match(canvasTokenInstallPrompt('http://127.0.0.1:5173', devTok, 'codex', 'Codex · 调试'), /artoday_canvas_dev.*ARTODAY_AGENT_TOKEN/)
  assert.match(canvasTokenInstallPrompt('https://artoday.app', prodTok, 'codex', 'Codex · 分镜'), /artoday_canvas.*ARTODAY_AGENT_TOKEN/)
  assert.throws(() => canvasTokenInstallPrompt('https://artoday.app', devTok, 'codex', 'Codex'))
  assert.throws(() => canvasTokenInstallPrompt('http://127.0.0.1:5173', prodTok, 'codex', 'Codex'))
})

test('canvas instructions include the selected client and quoted assistant name, without workspace credentials', () => {
  const { code } = issuePairingCode()
  const name = 'Claude Code · "分镜"'
  const prompt = canvasInstallPrompt('https://artoday.example', code, { client: 'claude-code', name })
  assert.ok(prompt.includes('ARTODAY_CLIENT=claude-code'))
  assert.ok(prompt.includes('agentName=' + JSON.stringify(name)))
  assert.ok(prompt.includes(code))
  assert.doesNotMatch(prompt, /atm_(dev|prod)_|ARTODAY_AGENT_TOKEN/)
})
