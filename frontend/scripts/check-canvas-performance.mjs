// Run against local Vite with Playwright installed. All project requests stay in the fixture.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const { chromium } = createRequire(import.meta.url)('playwright')
const origin = new URL(process.argv[2] || 'http://127.0.0.1:5173').origin
assert(['127.0.0.1', 'localhost'].includes(new URL(origin).hostname))
const id = 'perfBoard'
const base = '/api/projects/' + id
const elements = []
const rows = Number(process.env.ROWS || 200)
assert(Number.isInteger(rows) && rows >= 30)
for (let row = 0; row < rows; row++) {
  const y = row * 250
  const add = (key, x, w, h, props) => elements.push({ id: key + row, x, y, w, h, createdAt: elements.length, ...props })
  const photo = { kind: 'image', url: '/examples/amara-front.jpg', label: 'Product ' + row }
  add('a', 0, 160, 200, photo)
  add('b', 210, 300, 89, { kind: 'op', tool: 'analyze_image', inputs: [{ port: 'image', elementId: 'a' + row }], outputIds: ['c' + row], status: 'idle', args: {} })
  add('c', 560, 160, 180, { kind: 'text', text: 'SKU ' + row, tone: 'plain' })
  add('d', 770, 160, 200, photo)
  add('e', 980, 300, 75, { kind: 'op', tool: 'qa_check', inputs: [{ port: 'image', elementId: 'd' + row }], outputIds: [], status: 'idle', args: {} })
}
const data = {
  '/api/auth/me': { id: 'demo', name: 'Studio' },
  [base]: { id, user_id: 'demo', name: 'Benchmark' },
  [base + '/canvas']: { id: 'board', project_id: id, canvas_json: {
    schema: 'creator.board', version: 1, elements, chat: [], viewport: { x: 60, y: 90, zoom: 0.6 },
  } },
  '/api/engine/status': { online: true, has_api_key: true },
  '/api/me/credits': { available: 100, balance: 100, reserved: 0, mode: 'track' },
  '/api/assets': { items: [], next_before_id: null },
  '/api/skills': { list: [], items: [] },
}
const browser = await chromium.launch({ channel: process.env.CAPE_BROWSER || 'chrome' })
try {
  const page = await browser.newPage({ viewport: { width: 1600, height: 940 }, serviceWorkers: 'block' })
  const errors = []
  page.setDefaultTimeout(6000)
  page.on('pageerror', e => errors.push(e.message))
  await page.route('**/*', route => {
    const url = new URL(route.request().url())
    if (url.origin !== origin) return route.abort()
    if (!url.pathname.startsWith('/api/')) return route.continue()
    return route.fulfill({ json: { code: 0, message: 'ok', data: data[url.pathname] ?? [] } })
  })
  await page.addInitScript(id => {
    window.mountedIds = new Set()
    new MutationObserver(records => {
      for (const record of records) for (const el of record.addedNodes) {
        if (el.nodeType === 1 && el.classList.contains('react-flow__node')) window.mountedIds.add(el.dataset.id)
      }
    }).observe(document, { childList: true, subtree: true })
    localStorage.setItem('creator.token', 'fixture')
    localStorage.setItem('artoday.locale', 'zh')
    sessionStorage.setItem('artoday.flowView.' + id, 'board')
    localStorage.setItem('artoday.canvas.prefs', JSON.stringify({ state: { opening: 'resume', assistant: false }, version: 0 }))
  }, id)
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Performance.enable')
  const metrics = async () => Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map(m => [m.name, m.value]))
  const measure = async (name, task) => {
    const start = await metrics()
    await task()
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
    const end = await metrics()
    console.log(name, Object.fromEntries(['Timestamp', 'TaskDuration', 'ScriptDuration', 'LayoutDuration', 'RecalcStyleDuration'].map(k => [k + 'Ms', Math.round((end[k] - start[k]) * 1000)])))
  }
  const node = key => page.locator('.react-flow__node[data-id="' + key + '"]')
  await measure('open', async () => {
    await page.goto(origin + '/projects/' + id)
    await node('a1').waitFor({ timeout: 15000 })
    await page.locator('.react-flow__edge').first().waitFor()
  })
  await page.waitForTimeout(600)
  const board = page.locator('.react-flow').first()
  const initial = await page.evaluate(() => window.mountedIds.size)
  const minimap = board.locator('.react-flow__minimap-svg')
  const mounted = await board.locator('.react-flow__node').count()
  console.log({ total: elements.length, initial, mounted, dom: await board.locator('*').count() })
  assert(initial < 100, 'Offscreen nodes mounted for measurement')
  assert(mounted > 0 && mounted < 100)
  assert(await minimap.locator('*').count() < rows, 'Minimap should batch shapes')
  const wire = key => board.locator('.react-flow__edge[data-id="' + key + '"] .react-flow__edge-path')
  const path = await wire('a1>b1:image').getAttribute('d')
  const point = async key => {
    const { x, y, width, height } = await node(key).boundingBox()
    return [x + width / 2, y + height / 2]
  }
  const [x, y] = await point('a1')
  const [x2, y2] = await point('a2')
  await measure('select', async () => {
    for (let i = 0; i < 5; i++) {
      await page.mouse.click(x2, y2)
      await page.mouse.click(x, y)
    }
  })
  await board.locator('.canvas-selection-tools').waitFor()
  await measure('drag', async () => {
    await page.mouse.down()
    await page.mouse.move(x + 90, y + 62, { steps: 36 })
    await page.mouse.up()
  })
  assert.ok((await point('a1'))[0] - x > 70)
  assert.notEqual(await wire('a1>b1:image').getAttribute('d'), path)
  const view = () => board.locator('.react-flow__viewport').first().evaluate(el => el.style.transform)
  const before = await view()
  await measure('pan', async () => {
    await page.mouse.move(x + 130, y + 245)
    await page.mouse.down({ button: 'middle' })
    await page.mouse.move(x + 130, y - 135, { steps: 36 })
    await page.mouse.up({ button: 'middle' })
  })
  const moved = await view()
  assert.notEqual(moved, before)
  await measure('zoom', async () => {
    await page.mouse.move(x + 200, y)
    await page.keyboard.down('Control')
    for (let i = 0; i < 12; i++) await page.mouse.wheel(0, -3)
    await page.keyboard.up('Control')
  })
  assert.notEqual(await view(), moved)
  const zoomed = await view()
  const map = await minimap.boundingBox()
  await page.mouse.move(map.x + map.width / 2, map.y + 10)
  await page.mouse.down()
  await page.mouse.move(map.x + map.width / 2, map.y + 25, { steps: 5 })
  await page.mouse.up()
  assert.notEqual(await view(), zoomed)
  await node('a1').waitFor({ state: 'detached' })
  await board.locator('.react-flow__edge-path').first().waitFor()
  const afterPan = await view()
  await page.mouse.wheel(0, -60)
  await page.waitForFunction(previous => document.querySelector('.react-flow__viewport').style.transform !== previous, afterPan)
  // Fit must include distant cards that have never entered the viewport.
  await page.keyboard.press('Shift+Digit1')
  await page.waitForFunction(() => {
    const matrix = new DOMMatrixReadOnly(getComputedStyle(document.querySelector('.react-flow__viewport')).transform)
    return matrix.a < 0.14
  })
  await page.waitForTimeout(350)
  assert.deepEqual(errors, [])
} finally {
  await browser.close()
}
