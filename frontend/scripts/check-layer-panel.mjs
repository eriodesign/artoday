// Run with Playwright installed and the local Vite server on 5173. No project writes.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'

const { chromium } = createRequire(import.meta.url)('playwright')
const origin = new URL(process.argv[2] || 'http://127.0.0.1:5173').origin
assert(['127.0.0.1', 'localhost'].includes(new URL(origin).hostname))
const out = process.env.LAYERS_OUTPUT
if (out) mkdirSync(out, { recursive: true })
const id = 'layerTest'
const base = '/api/projects/' + id
const elements = []
for (let n = 0; n < 3; n++) {
  const members = [
    ...['front', '3q-left', 'profile-left'].map((angle, i) => ({
      kind: 'image', url: '/examples/amara-' + angle + '.jpg', label: ['Amara · 正面', 'Amara · 左斜め前', 'Amara · 左側面'][i],
    })),
    { kind: 'text', text: 'SKU ' + n, tone: 'plain' },
    ...Array.from({ length: 3 }, () => ({ kind: 'op', tool: 'qa_check', inputs: [], outputIds: [], status: 'idle', args: {} })),
  ].map((el, i) => ({ ...el, id: 'm' + n + i, createdAt: n * 10 + i, x: i * 400, y: n * 360, w: 160, h: 200 }))
  elements.push(...members)
  if (n) elements.push({
    id: 'g' + n, createdAt: n * 10 + 8, title: 'SKU07712', kind: 'frame',
    x: -20, y: n * 360 - 20, w: 2800, h: 260, memberIds: members.map(m => m.id),
  })
}
const data = {
  '/api/auth/me': { id: 'demo', name: 'Studio' },
  [base]: { id, user_id: 'demo', name: 'Amara · Lookbook' },
  [base + '/canvas']: { id: 'board', project_id: id, canvas_json: { schema: 'creator.board', version: 1, elements, chat: [] } },
  '/api/engine/status': { online: true, has_api_key: true },
  '/api/me/credits': { available: 100, balance: 100, reserved: 0, mode: 'track' },
  '/api/assets': { items: [], next_before_id: null },
  '/api/skills': { list: [], items: [] },
}
const browser = await chromium.launch({ channel: process.env.CAPE_BROWSER || 'chrome' })
try {
  for (const [locale, theme] of [['ja','light'], ['zh','dark']]) {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1020 }, serviceWorkers: 'block' })
    page.setDefaultTimeout(4200)
    const errors = []
    page.on('pageerror', e => errors.push(e.message))
    await page.route('**/*', route => {
      const url = new URL(route.request().url())
      if (url.origin !== origin) return route.abort()
      if (!url.pathname.startsWith('/api/')) return route.continue()
      return route.fulfill({ json: { code: 0, message: 'ok', data: data[url.pathname] ?? [] } })
    })
    await page.addInitScript(({ locale, theme }) => {
      localStorage.setItem('creator.token', 'fixture')
      localStorage.setItem('creator.theme', theme)
      localStorage.setItem('artoday.locale', locale)
    }, { locale, theme })
    await page.goto(origin + '/projects/' + id)
    const sidebar = page.locator('.studio-sidebar')
    const search = sidebar.locator('input[placeholder]').first()
    const groups = sidebar.locator('[data-layer-container]')
    const rows = sidebar.locator('.layer-row')
    const fold = sidebar.locator('button:has(.lucide-chevrons-down-up),button:has(.lucide-chevrons-up-down)')
    await groups.first().waitFor()
    if (locale === 'ja' && process.platform === 'darwin') {
      // A computed weight of 500 can still render the regular Japanese fallback.
      await page.evaluate(() => document.fonts.ready)
      const cdp = await page.context().newCDPSession(page)
      await cdp.send('DOM.enable')
      await cdp.send('CSS.enable')
      const { root } = await cdp.send('DOM.getDocument')
      const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: '.layer-row span[title]' })
      const { fonts } = await cdp.send('CSS.getPlatformFontsForNode', { nodeId })
      assert.ok(fonts.some(f => f.postScriptName === 'HiraginoSans-W5'), JSON.stringify(fonts))
      await cdp.detach()
    }
    assert.equal(await groups.count(), 2)
    await groups.first().locator('button[aria-expanded]').click()
    assert.equal(await rows.count(), 16)
    await search.fill('Amara')
    assert.equal(await rows.count(), 11)
    await search.fill(locale === 'ja' ? '品質チェック' : '质量检测')
    assert.equal(await rows.count(), 11)
    await search.fill('#9')
    assert.equal(await rows.count(), 2)
    await search.fill('never-matches')
    assert.equal(await rows.count(), 0)
    await search.press('Escape')
    assert.equal(await rows.count(), 16)
    await fold.click()
    assert.equal(await rows.count(), 9)
    await fold.click()
    assert.equal(await rows.count(), 23)
    await groups.first().locator('button[aria-expanded]').click()
    const group = groups.last()
    await group.locator('span[title]').first().click()
    await page.mouse.move(500, 380)
    await page.waitForTimeout(250)
    assert.equal(await group.getAttribute('aria-selected'), 'true')
    assert.deepEqual(await group.evaluate(el => {
      const style = getComputedStyle(el)
      return [style.fontWeight, getComputedStyle(el.querySelector('.tabular-nums')).fontWeight,
        style.boxShadow, style.borderLeftWidth]
    }), ['500', '400', 'none', '0px'])
    if (out) await sidebar.screenshot({ path: join(out, 'group-' + theme + '.png') })
    await rows.filter({ hasText: 'Amara · 正面' }).last().click()
    await page.mouse.move(500, 380)
    await page.waitForTimeout(280)
    assert.equal(await sidebar.locator('[aria-selected=true]').count(), 1)
    assert.equal(await sidebar.locator('li img').count(), 6)
    assert.deepEqual(errors, [])
    if (out) await sidebar.screenshot({ path: join(out, 'layers-' + theme + '.png') })
    await page.route('**' + base + '/canvas*', route => route.fulfill({ json: {
      code: 0, message: 'ok', data: { ...data[base + '/canvas'], canvas_json: { schema: 'creator.board', version: 1, elements: [] } },
    } }))
    await page.reload()
    await sidebar.locator('[data-input=library]').waitFor()
    const pane = page.locator('.studio-board .react-flow__pane')
    const palette = page.locator('.studio-board .node-palette')
    const inputs = ['library', 'image', 'video', 'text']
    const inputOrder = region => region.locator('[data-input]').evaluateAll(items => items.map(item => item.dataset.input))
    assert.deepEqual(await inputOrder(sidebar), inputs)
    await page.locator('.canvas-top-tools button:has(.lucide-plus)').first().click()
    const toolbarMenu = page.locator('[role=dialog] .node-palette')
    await toolbarMenu.waitFor()
    assert.deepEqual(await inputOrder(toolbarMenu), inputs)
    await page.keyboard.press('Escape')
    await toolbarMenu.waitFor({ state: 'hidden' })
    const openMenu = async () => {
      await pane.dblclick({ position: { x: 195, y: 214 } })
      await palette.waitFor()
      assert.deepEqual(await inputOrder(palette), inputs)
    }
    await openMenu()
    if (out) await palette.screenshot({ path: join(out, 'palette-' + theme + '.png') })
    await palette.locator('input').fill(locale === 'ja' ? '品質チェック' : '质量检测')
    await palette.locator('[data-tool=qa_check]').waitFor()
    await page.keyboard.press('Escape')
    await palette.waitFor({ state: 'hidden' })
    await openMenu()
    await palette.locator('[data-input=library]').click()
    await page.locator('[role=dialog] h2').waitFor()
    await page.keyboard.press('Escape')
    await page.locator('[role=dialog]').waitFor({ state: 'hidden' })
    for (const kind of ['image', 'video']) {
      await openMenu()
      const [chooser] = await Promise.all([
        page.waitForEvent('filechooser'),
        palette.locator('[data-input=' + kind + ']').click(),
      ])
      assert.equal(await chooser.element().getAttribute('accept'), kind + '/*')
      assert.ok(chooser.isMultiple())
      await chooser.setFiles([])
    }
    await openMenu()
    await palette.locator('[data-input=text]').click()
    await page.locator('.react-flow__node').first().waitFor()
    assert.deepEqual(errors, [])
    console.log(locale, theme, 'passed')
    await page.close()
  }
} finally {
  await browser.close()
}
