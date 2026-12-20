// Local Vite only. All MCP traffic, clipboard writes and loopback sockets are simulated.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { join } from 'node:path'

const { chromium } = createRequire(import.meta.url)('playwright')
const origin = new URL(process.argv[2] || 'http://127.0.0.1:5173').origin
assert(['localhost', '127.0.0.1'].includes(new URL(origin).hostname))
const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH })
const context = await browser.newContext({ viewport: { width: 790, height: 1295 }, serviceWorkers: 'block' })
const page = await context.newPage()
page.setDefaultTimeout(5000)
const errors = []
page.on('pageerror', e => errors.push(e.message))
const env = 'dev'
const expires = Date.now() + 300 * 86400000
const expiresAt = new Date(expires).toISOString()
const grant = {
  env, origin, id: 'fixture', scope: 'workspace', workspaceId: null, expires, expiresAt, port: 32123,
  code: 'AT3-32123-' + expires + '-' + 'f'.repeat(32),
}
let agents = []
let count = 0
let rotated = 0
let revoked = 0
let failDelete = false

await page.context().addInitScript(() => {
  localStorage.setItem('creator.token', 'fixture')
  localStorage.setItem('artoday.local.workspaces', JSON.stringify({ state: { accounts: { fixture: { name: '技术部', description: '' } } }, version: 0 }))
  Object.defineProperty(navigator, 'clipboard', { value: { writeText: async text => {
    if (window.denyCopy) throw new Error('denied')
    window.lastCopy = text
  } } })
})
let relaySockets = 0
await page.context().routeWebSocket(/.*/, ws => {
  if (ws.url().includes(':32123')) relaySockets++
})
await page.context().route('**/*', async route => {
  const req = route.request()
  const url = new URL(req.url())
  if (url.origin !== origin) return route.abort()
  if (url.pathname === '/src/main.tsx') {
    const source = await (await route.fetch()).text()
    const imports = source.split('const queryClient =')[0].replace(/^import .*?(WorkingRim|PublicReview|App from).*$/gm, '')
    return route.fulfill({ contentType: 'application/javascript', body: imports + `
      import { CanvasMcp } from '/src/components/studio/CanvasMcp.tsx'
      const board = location.search === '?projects' ? undefined : {session:1,name:'未命名画布',conflict:false}
      ReactDOM.createRoot(document.getElementById('root')).render(React.createElement(BrowserRouter,{},React.createElement(CanvasMcp,{board})))
    ` })
  }
  if (url.pathname === '/src/stores/auth.ts') {
    return route.fulfill({ contentType: 'application/javascript', body: await (await route.fetch()).text() +
      "\nuseAuthStore.setState({user:{id:'fixture'},token:'fixture',initialized:true})" })
  }
  if (url.pathname === '/src/stores/locale.ts') {
    return route.fulfill({ contentType: 'application/javascript', body: await (await route.fetch()).text() +
      '\nwindow.setLocale = useLocaleStore.getState().setLocale' })
  }
  if (url.pathname === '/src/stores/canvasConnection.ts') {
    return route.fulfill({ contentType: 'application/javascript', body: await (await route.fetch()).text() + '\nwindow.demo = useCanvasConnection' })
  }
  if (!url.pathname.startsWith('/api/')) return route.continue()
  const ok = data => route.fulfill({ json: { code: 0, data } })
  if (url.pathname === '/api/mcp/state') return ok({ env, origin, agents, grant: count ? grant : null })
  if (req.method() === 'POST' && url.pathname === '/api/mcp/agents') {
    const { name, client } = req.postDataJSON()
    const id = String(++count)
    const agent = { name, client, env, origin, expiresAt, expires, id, tokenPrefix: 'atm_dev_' + id.repeat(8) }
    agents.unshift(agent)
    return ok({ env, origin, agent, grant, agentToken: 'atm_dev_' + id.repeat(48) })
  }
  const id = url.pathname.split('/')[4]
  if (url.pathname.endsWith('/rotate')) {
    rotated++
    const agent = agents.find(a => a.id === id)
    agent.tokenPrefix = 'atm_dev_aaaaaaaa'
    return ok({ env, origin, agent, agentToken: 'atm_dev_' + 'a'.repeat(48) })
  }
  if (req.method() === 'DELETE') {
    if (failDelete) return route.fulfill({ json: { code: 1, message: 'revoke_failed' } })
    revoked++
    agents = agents.filter(a => a.id !== id)
    if (url.pathname.endsWith('/current')) { agents = []; count = 0 }
    return ok({ revoked: true })
  }
  return route.abort()
})

const modal = page.locator('.mcp-dialog')
const button = name => page.getByRole('button', { name, exact: true })
const more = () => button('更多选项').click()
const action = name => page.getByRole('menuitem', { name }).click()
const launch = async () => {
  await page.locator('.studio-mcp').click()
  await modal.waitFor()
  await page.locator('.mcp-footer button:enabled').first().waitFor()
}
const size = async (width, theme = 'light') => {
  await page.setViewportSize({ width, height: width < 540 ? 844 : 1295 })
  await page.evaluate(theme => { document.documentElement.dataset.theme = theme }, theme)
}
async function inspect(name) {
  await page.mouse.move(1, 1)
  await page.evaluate(async () => {
    await document.fonts.ready
    await Promise.all([...document.querySelectorAll('.mcp-dialog img')].map(i => i.decode()))
    await Promise.all(document.getAnimations().filter(a => a.effect.getTiming().iterations === 1).map(a => a.finished.catch(() => {})))
  })
  assert(!/atm_(dev|prod)_|AT3-|配对号|令牌/.test(await modal.innerText()))
  const overflow = await modal.locator('.mcp-body, .mcp-footer, fieldset label, button').evaluateAll(els =>
    els.filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.innerText))
  assert.deepEqual(overflow, [], name || await page.locator("html").getAttribute("lang"))
  if (process.env.MCP_SHOTS && name) await modal.screenshot({ path: join(process.env.MCP_SHOTS, name + '.png') })
}

try {
  await page.goto(origin)
  await launch()
  await inspect('canvas')
  await page.getByText('整个工作空间', { exact: true }).click()
  await inspect('desktop')
  for (const width of [320, 360, 390, 520, 540, 790]) {
    await size(width, width === 390 ? 'dark' : 'light')
    const heights = await modal.locator('fieldset label,#mcp-assistant-name,.mcp-footer button,.mcp-help').evaluateAll(els => els.map(el => el.offsetHeight))
    assert(heights.every(h => h === (width <= 520 ? 44 : 40)), JSON.stringify({ width, heights }))
    await inspect(width === 390 ? 'phone' : '')
  }
  for (const language of ['en', 'ja', 'ko', 'es', 'fr', 'de', 'zh']) {
    await size(320)
    await page.evaluate(language => window.setLocale(language), language)
    await inspect()
    if (language !== 'zh') {
      assert(!/[\u4e00-\u9fff]/.test(await modal.locator('.mcp-footer').innerText()) || language === 'ja')
    }
    await size(790)
    await inspect()
  }
  await page.getByText('仅当前画布', { exact: true }).click()
  await page.getByText('Claude Code', { exact: true }).click()
  await page.locator('#mcp-assistant-name').fill('Claude Code · 分镜')
  await button('复制连接指令').click()
  await modal.getByText('已复制').waitFor()
  assert(await page.evaluate(() => /ARTODAY_CLIENT=claude-code.*AT3-.*Claude Code · 分镜/.test(window.lastCopy)))
  assert.equal(count, 0)
  await button('添加助手').click()
  await more()
  page.once('dialog', d => d.accept())
  await action('结束画布连接')
  await page.getByText('整个工作空间', { exact: true }).click()
  await page.evaluate(() => { window.denyCopy = true })
  await button('复制连接指令').click()
  await button('重试复制').waitFor()
  assert.equal(count, 1)
  assert.equal(await modal.locator('textarea').count(), 0)
  await button('显示指令以手动复制').click()
  assert(await modal.locator('textarea').evaluate(el => el.value.includes('atm_dev_')))
  await page.evaluate(() => { window.denyCopy = false })
  await button('重试复制').click()
  await button('再次复制').click()
  for (const language of ['en', 'ja', 'ko', 'es', 'fr', 'de', 'zh']) {
    await size(320)
    await page.evaluate(language => window.setLocale(language), language)
    await inspect()
  }
  await size(790)
  await inspect('copied')
  assert.equal(count, 1)
  assert(await page.evaluate(() => window.lastCopy.includes('atm_dev_') && !window.lastCopy.includes('AT3-')))
  for (const client of ['Claude Code', 'Cursor']) {
    await button('添加助手').click()
    await page.getByText(client, { exact: true }).click()
    await page.locator('#mcp-assistant-name').fill(client + (client === 'Cursor' ? ' · 剪辑' : ' · 分镜'))
    await button('复制连接指令').click()
    await modal.getByText('已复制').waitFor()
  }
  await button('完成').click()
  await launch()
  await page.evaluate(() => window.demo.setState(state => ({
    state: 'on', agents: state.agents.map((a, i) => ({ ...a, attached: i < 2 })), running: { 2: 1 },
  })))
  assert.equal(await modal.locator('li').count(), 3)
  await inspect('roster')
  for (const language of ['en', 'ja', 'ko', 'es', 'fr', 'de', 'zh']) {
    await size(320)
    await page.evaluate(language => window.setLocale(language), language)
    await inspect()
  }
  await size(790)
  const manage = () => modal.locator('li button').nth(1).click()
  await manage()
  page.once('dialog', d => d.dismiss())
  await action('重新授权并复制指令')
  assert.equal(rotated, 0)
  await manage()
  page.once('dialog', d => d.accept())
  await action('重新授权并复制指令')
  await modal.getByText('已复制').waitFor()
  assert.equal(rotated, 1)
  assert.equal(count, 3)
  await button('完成').click()
  await launch()
  await manage()
  page.once('dialog', d => d.accept())
  await action('撤销授权')
  await page.waitForFunction(() => document.querySelectorAll('.mcp-assistants li').length === 2)
  assert.equal(revoked, 1)
  failDelete = true
  await more()
  page.once('dialog', d => d.accept())
  await action('撤销全部授权')
  await modal.getByRole('alert').waitFor()
  assert.equal(await modal.locator('li').count(), 2)
  failDelete = false
  await more()
  page.once('dialog', d => d.accept())
  await action('撤销全部授权')
  await page.locator('.mcp-scope').waitFor()
  assert.equal(revoked, 2)
  await page.goto(origin + '/?projects')
  await launch()
  assert.equal(await modal.locator('.mcp-scope').count(), 0)
  await modal.getByText('整个工作空间', { exact: true }).waitFor()
  // Several historical grants for one client remain individually manageable.
  await button('复制连接指令').click()
  await modal.getByText('已复制').waitFor()
  await button('添加助手').click()
  await button('复制连接指令').click()
  await modal.getByRole('alert').waitFor()
  assert.equal(count, 1)
  await page.locator('#mcp-assistant-name').fill('codex')
  await button('复制连接指令').click()
  assert.equal(count, 1)
  await page.locator('#mcp-assistant-name').fill('Codex · 分镜')
  await button('复制连接指令').click()
  await modal.getByText('已复制').waitFor()
  await button('完成').click()
  await launch()
  assert.equal(count, 2)
  assert.equal(await modal.locator('li').count(), 1)
  await page.evaluate(() => window.demo.setState(s => ({
    state: 'on', agents: s.agents.map(a => ({ ...a, attached: a.id === '2' })),
  })))
  await modal.locator('.mcp-group').getByText('已接入').waitFor()
  await inspect('grouped')
  await modal.locator('.mcp-group').click()
  assert.equal(await modal.locator('.mcp-member').count(), 2)
  await inspect('authorizations')
  for (const language of ['en', 'ja', 'ko', 'es', 'fr', 'de', 'zh']) {
    await size(320)
    await page.evaluate(language => window.setLocale(language), language)
    await inspect()
  }
  // Same-origin windows share the single issuing socket and real Web Locks.
  const follower = await page.context().newPage()
  follower.setDefaultTimeout(5000)
  follower.on('pageerror', e => errors.push(e.message))
  const sockets = relaySockets
  await follower.goto(origin + '/?projects')
  await follower.locator('.studio-mcp').click()
  await follower.locator('.mcp-group').getByText('已接入').waitFor()
  assert.equal(await follower.getByRole('alert').count(), 0)
  assert.equal(await follower.evaluate(() => window.demo.getState().shared), true)
  await page.evaluate(() => window.demo.setState({ running: { 2: 1 }, busy: true }))
  await follower.locator('.mcp-group').getByText('使用中').waitFor()
  await follower.locator('.mcp-group').click()
  await follower.getByRole('button', { name: '管理助手 · Codex', exact: true }).click()
  follower.once('dialog', d => d.accept())
  await follower.getByRole('menuitem', { name: '撤销授权' }).click()
  await page.waitForFunction(() => window.demo.getState().agents.length === 1)
  assert.deepEqual(await page.evaluate(() => window.demo.getState().agents.map(a => [a.id, a.attached])), [['2', true]])
  await follower.locator('.mcp-member').getByText('使用中').waitFor()
  assert.equal(relaySockets, sockets)
  await page.close()
  await follower.waitForFunction(() => !window.demo.getState().shared)
  await follower.locator('.mcp-member').getByText('离线').waitFor()
  assert.equal(relaySockets, sockets + 1)
  await follower.close()
  assert.deepEqual(errors, [])
  console.log('Passed MCP setup, canvas/workspace, clipboard fallback, connected list, grouping, shared presence, takeover, rotation and revocation.')
} finally {
  if (errors.length) console.error(errors)
  await browser.close()
}
