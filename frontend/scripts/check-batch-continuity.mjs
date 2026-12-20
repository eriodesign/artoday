// With Vite running, use only simulated assets, quotes and queue responses.
import assert from 'node:assert/strict'
import { createServer } from 'vite'
import { createRequire } from 'node:module'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'

const { chromium } = createRequire(import.meta.url)('playwright')
const origin = new URL(process.argv[2] || 'http://127.0.0.1:5173').origin
assert(['127.0.0.1', 'localhost'].includes(new URL(origin).hostname))
const out = process.env.REVIEW_OUTPUT
if (out) mkdirSync(out, { recursive: true })
// These legacy recipes are now available as saved templates, outside the market catalogue.
const server = await createServer({ server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom' })
const templates = []
try {
  const { BUILTIN_RECIPES, COMMERCE_RECIPES } = await server.ssrLoadModule('/src/lib/recipes.ts')
  for (const id of ['sku_layout', 'detail_product']) {
    const recipe = [...BUILTIN_RECIPES, ...COMMERCE_RECIPES].find(r => r.id === id)
    templates.push({ id, name: recipe.name, category: 'board_recipe', workflow_json: recipe })
  }
} finally {
  await server.close()
}
const browser = await chromium.launch({ channel: process.env.CAPE_BROWSER || 'chrome', headless: true })
try {
  const page = await browser.newPage({ serviceWorkers: 'block', viewport: { width: 1440, height: 950 } })
  const runs = []
  const errors = []
  let uploaded = 0
  page.on('pageerror', (e) => errors.push(e.message))
  page.setDefaultTimeout(7000)
  await page.route('**/*', (route) => {
    const req = route.request()
    const url = new URL(req.url())
    if (url.origin !== origin) return route.abort()
    if (url.pathname.startsWith('/storage/')) return route.fulfill({ path: 'public/trail/trail.jpg' })
    if (!url.pathname.startsWith('/api/')) return route.continue()
    let data =
      {
        '/api/auth/me': { id: 'sample', name: '测试', email: 'batch@example.invalid' },
        '/api/engine/status': { online: true, has_api_key: true },
        '/api/engine/models': { models: [] },
        '/api/me/credits': { balance: 1000, available: 1000, reserved: 0, mode: 'track' },
        '/api/skills': { list: [], items: [] },
        '/api/templates': templates,
      }[url.pathname] ?? []
    if (url.pathname === '/api/assets/upload') data = { url: '/storage/master-' + ++uploaded + '.jpg' }
    if (url.pathname === '/api/flow-runs' && req.method() === 'POST') {
      const body = req.postDataJSON()
      runs.push(body)
      data = { id: 'fixture', estimate: { items: 2, total_usd: 0.4, max_cost_usd: 0.6, item_usd: [0.25, 0.15] } }
    }
    return route.fulfill({ json: { code: 0, message: 'ok', data } })
  })
  await page.addInitScript(() => localStorage.setItem('creator.token', 'fixture'))
  await page.goto(origin + '/apps/t/tpl_sku_layout')
  const open = page.locator('[data-open-batch]')
  const upload = page.locator('input[type=file][accept="image/*"]').first()
  const button = (name) => page.getByRole('button', { name, exact: true })
  const dialog = page.getByRole('dialog')
  const paste = page.locator('[data-batch-paste]')
  const csv =
    '商品图,母版\n/storage/white.jpg,\n/storage/orange.jpg,/storage/orange-master.jpg\n/storage/blue.jpg,/storage/front.jpg | /storage/side.jpg'
  await upload.setInputFiles('public/trail/trail.jpg')
  await page.locator('img[src^="/storage/master-1.jpg"]').first().waitFor({ state: 'attached' })
  await open.click()
  await paste.fill(csv)
  await button('记为比较基准').click()
  await page.getByText(/新增或修改 0 行 · 未变 3 行/).waitFor()
  await button('只选有变化的行').click()
  await button('取消').click()
  await upload.setInputFiles('public/trail/in-coat.jpg')
  await page.locator('img[src^="/storage/master-2.jpg"]').first().waitFor({ state: 'attached' })
  await open.click()
  await page.getByText(/新增或修改 1 行 · 未变 2 行/).waitFor()
  assert(await page.getByLabel('选择第 1 行').isChecked())
  assert(!(await page.getByLabel('选择第 2 行').isChecked()))
  await paste.fill(csv.replace('front.jpg | /storage/side.jpg', 'front-new.jpg'))
  await page.getByText(/新增或修改 2 行 · 未变 1 行/).waitFor()
  assert(await page.getByLabel('选择第 3 行').isChecked())
  assert.equal(runs.length, 0)
  async function widths(stage) {
    for (const width of [1440, 390, 320]) {
      await page.setViewportSize({ width, height: 860 })
      await page.evaluate(() => document.fonts.ready)
      const result = await dialog.evaluate((el) => {
        const rect = el.getBoundingClientRect()
        const fields = el.querySelector('fieldset')
        const preview = el.querySelector('[data-batch-preview]').parentElement
        return [
          el.scrollWidth - el.clientWidth,
          fields.scrollWidth - fields.clientWidth,
          rect.top >= 0 && rect.bottom <= innerHeight,
          preview.scrollWidth - preview.clientWidth,
        ]
      })
      console.log(stage, width, result)
      if (out) await dialog.screenshot({ path: join(out, stage + '-' + width + '.png') })
      assert.deepEqual(result, [0, 0, true, 0])
    }
  }
  await widths('batch')
  await button('只选首行看样').click()
  assert(await page.getByLabel('选择第 1 行').isChecked())
  assert(!(await page.getByLabel('选择第 3 行').isChecked()))
  assert.equal(runs.length, 0)
  await button('只选有变化的行').click()
  await button('导入并核价 2 行').click()
  await button('确认提交 2 行').waitFor()
  assert.equal(runs.length, 1)
  const q = runs[0]
  assert(q.dry_run)
  assert.deepEqual(q.meta.batch.rows, [1, 3])
  assert.deepEqual(q.graph.slots.find((s) => s.key === 'master').group_sizes, [2, 1])
  assert.deepEqual(
    q.bindings.master.map((v) => v.url),
    ['/storage/master-1.jpg', '/storage/master-2.jpg', '/storage/front-new.jpg'],
  )
  assert.deepEqual(
    q.bindings.products.map((v) => v.url),
    ['/storage/white.jpg', '/storage/blue.jpg'],
  )
  await widths('quote')
  await button('返回修改').click()
  await button('导入并核价 2 行').click()
  await button('确认提交 2 行').click()
  await page.waitForURL('**/tasks')
  assert.equal(runs.length, 3)
  assert.equal(runs[1].dry_run, true)
  assert(!runs[2].dry_run)
  assert.deepEqual(runs[2].bindings, runs[1].bindings)
  assert.deepEqual(runs[2].graph, runs[1].graph)
  await page.goto(origin + '/apps/t/tpl_detail_product')
  await open.click()
  await paste.fill('商品图,卖点\n/storage/a.jpg | /storage/b.jpg,多图测试')
  assert(await button('导入并核价 1 行').isEnabled())
  assert.deepEqual(errors, [])
  console.log('Master inheritance, live selection, grouped quote and confirmation passed.')
} finally {
  await browser.close()
}
