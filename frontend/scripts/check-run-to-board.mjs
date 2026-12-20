// Local regression for returning the second submitted SKU (spreadsheet row 3) to the workflow.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const { chromium } = createRequire(import.meta.url)('playwright')
const origin = new URL(process.argv[2] || 'http://127.0.0.1:5173').origin
assert(['localhost', '127.0.0.1'].includes(new URL(origin).hostname))
const out = process.env.REVIEW_OUTPUT
if (out) mkdirSync(out, { recursive: true })
const image = (label) => ({ label, kind: 'image', url: '/storage/' + label, width: 720, height: 960 })
const nodes = [
  { ref: 'caption', tool: 'prompt_template', name: '卖点', args: { template: '默认标题' } },
  { ref: 'layout', tool: 'edit_image', name: '套版', args: { mode: 'copy_layout', instruction: '默认指令' },
    inputs: [{ from: 'slot:products', arg: 'image' }, { from: 'slot:master', arg: 'reference_images', multi: true }, { from: 'node:caption', arg: 'prompt_in' }] },
]
const items = ['white', 'blue'].map((key, index) => {
  const text = index ? '舒适贴合' : '轻盈透气'
  const final = [image('layout-' + key + '.jpg')]
  return {
    index, status: 'done', attempts: 1, review_status: 'pending', cost_usd: index ? 0.15 : 0.25, final,
    inputs: { empty: null, master: index ? [image('front.jpg')] : [image('common.jpg'), image('side.jpg')], products: [image(key + '.jpg')] },
    overrides: { caption: { template: text }, layout: { text, instruction: '保留商品，突出「{1}」' } },
    steps: [
      { ref: 'caption', status: 'done', text, cost_usd: 0 },
      { ref: 'layout', status: 'done', args: { instruction: '保留商品，突出「' + text + '」' }, outputs: final, cost_usd: 0.15 },
    ],
  }
})
const run = {
  id: 'fixture', title: 'SKU 套版', app_id: 'tpl:sku_layout', total: 2, done_count: 2, failed_count: 0, status: 'done',
  max_cost_usd: 0.6, estimate_usd: 0.4, cost_usd: 0.4, meta: { batch: { rows: [1, 3] } }, nodes, items,
  graph: { version: 1, slots: [{ key: 'master' }, { key: 'products' }], nodes, outputs: { final: 'node:layout' } },
}
// No poster is returned by the local video joiner. This checks the result UI independently of encoding.
const film = { kind: 'video', url: '/storage/film.mp4', width: 1280, height: 720 }
const joinNode = { ref: 'join', tool: 'concat_video', args: {}, inputs: [{ arg: 'clips', multi: true, from: 'slot:clips' }] }
const joined = {
  ...run, id: 'film', title: '分镜成片 · 6 镜', app_id: 'storyboard-join', total: 1, done_count: 1,
  cost_usd: 0, estimate_usd: 0, max_cost_usd: 0.05, meta: {}, nodes: [joinNode],
  graph: { version: 1, slots: [{ key: 'clips', kind: 'video', list: true }], nodes: [joinNode], outputs: { final: 'node:join' } },
  items: [{ index: 0, status: 'done', review_status: 'pending', inputs: {}, final: [film], cost_usd: 0,
    steps: [{ ref: 'join', status: 'done', cost_usd: 0, outputs: [film] }] }],
}
const browser = await chromium.launch({ channel: process.env.CAPE_BROWSER || 'chrome', headless: true })
try {
  const page = await browser.newPage({ serviceWorkers: 'block', viewport: { width: 1440, height: 960 } })
  const errors = []
  const projects = []
  const edits = []
  let doc
  page.on('pageerror', (e) => { errors.push(e.message); console.error(e.message) })
  page.setDefaultTimeout(6500)
  await page.route('**/*', (route) => {
    const req = route.request()
    const url = new URL(req.url())
    if (url.origin !== origin) return route.abort()
    const path = url.pathname
    if (path === film.url) return route.fulfill({ status: 204 })
    if (path.startsWith('/storage/')) {
      const pathName = {
        '/storage/blue.jpg': 'in-platinum', '/storage/white.jpg': 'in-blonde', '/storage/side.jpg': 'app-sku_layout-2',
        '/storage/layout-blue.jpg': 'app-sku_layout-2',
      }[path] ?? 'app-sku_layout-1'
      return route.fulfill({ path: 'public/examples/' + pathName + '.jpg' })
    }
    if (!path.startsWith('/api/')) return route.continue()
    let data = {
      '/api/auth/me': { id: 'demo', name: '测试', email: 'fixture@example.invalid' },
      '/api/engine/status': { online: true, has_api_key: true },
      '/api/engine/models': { models: [] },
      '/api/me/credits': { balance: 1000, available: 1000, mode: 'track' },
      '/api/skills': { list: [], items: [] },
      '/api/flow-runs/fixture': run,
      '/api/flow-runs/film': joined,
      '/api/projects/review': { id: 'review', name: projects[0]?.name, user_id: 'demo' },
      '/api/projects/review/canvas': { id: 'test', project_id: 'review', canvas_json: doc },
    }[path] ?? []
    if (req.method() === 'POST') {
      if (path === '/api/flow-runs/fixture/items/1/rerun') {
        const edit = req.postDataJSON()
        edits.push(edit)
        Object.assign(items[1].overrides.layout, edit.overrides.layout)
      } else if (path === '/api/projects') {
        projects.push(req.postDataJSON())
        data = { id: 'review' }
      } else if (path === '/api/projects/review/canvas/save') {
        doc = req.postDataJSON().canvas_json
      } else if (path.startsWith('/api/flow-runs') || path.startsWith('/api/agent/')) errors.push(path)
    }
    return route.fulfill({ json: { code: 0, message: 'ok', data } })
  })
  await page.addInitScript(() => localStorage.setItem('creator.token', 'fixture'))
  const button = (name) => page.getByRole('button', { name, exact: true })
  const dialog = page.getByRole('dialog')
  await page.goto(origin + '/apps/runs/fixture')
  await page.locator('img[src="/storage/layout-blue.jpg"]').first().click()
  const open = button('在画布中打开 · 第 3 行')
  await open.waitFor()
  await page.getByRole('button', { name: '查看参考图 1' }).last().click()
  assert.equal(await dialog.locator('img').getAttribute('src'), '/storage/front.jpg')
  await page.keyboard.press('Escape')
  await button('对比原图').click()
  assert.equal(await dialog.locator('img[alt=原图]').getAttribute('src'), '/storage/blue.jpg')
  await page.keyboard.press('Escape')
  await button('下载全部').click()
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByText(/结果表格（CSV/).click()])
  assert.match(readFileSync(await download.path(), 'utf8'), /2,3,blue.jpg,完成/)
  await button('重跑').click()
  await page.getByText('改「卖点」提示词后重跑').click()
  assert.equal(await dialog.locator('textarea').inputValue(), '舒适贴合')
  await button('取消').click()
  await button('重跑').click()
  await page.getByText('改「套版」提示词后重跑').click()
  const entry = dialog.locator('textarea')
  assert.equal(await entry.inputValue(), '保留商品，突出「{1}」')
  await entry.fill('保留蓝色，突出「{1}」')
  await button('重跑这一步').click()
  await button('步骤').last().click()
  await page.getByText('保留蓝色，突出「{1}」', { exact: true }).waitFor()
  assert.deepEqual(edits, [{ from: 'layout', overrides: { layout: { instruction: '保留蓝色，突出「{1}」' } } }])
  if (out) await page.getByText('已按新提示词重跑', { exact: true }).first().waitFor({ state: 'hidden' })
  for (const width of [1440, 390, 320]) {
    await page.setViewportSize({ width, height: 960 })
    await page.evaluate(() => window.scrollTo(0, 0))
    await page.evaluate(() => document.fonts.ready)
    if (out) {
      await page.screenshot({ path: join(out, 'return-' + width + '.png') })
      const selected = page.getByText('blue.jpg', { exact: true }).locator('../..')
      await selected.screenshot({ path: join(out, 'row-' + width + '.png') })
    }
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0)
  }
  await open.click()
  await page.waitForURL('**/projects/review/workflow')
  assert.deepEqual(projects, [{ name: 'SKU 套版 · 表格第 3 行' }])
  const layout = doc.elements.find((el) => el.tool === 'edit_image')
  assert.equal(layout.args.instruction, '保留蓝色，突出「{1}」')
  assert.equal(layout.args.text, '舒适贴合')
  assert.equal(layout.args.mode, 'copy_layout')
  assert.equal(layout.status, 'success')
  assert.ok(layout.runSig)
  const byId = (id) => doc.elements.find((el) => el.id === id)
  assert.deepEqual(layout.inputs.map((link) => byId(link.elementId).url ?? byId(link.elementId).text),
    ['/storage/blue.jpg', '/storage/front.jpg', '舒适贴合'])
  assert.equal(byId(layout.outputIds[0]).url, '/storage/layout-blue.jpg')
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.locator('.react-flow__node').first().waitFor()
  if (out) await page.screenshot({ path: join(out, 'return-board.png') })
  await page.goto(origin + '/apps/runs/film')
  await page.locator('video[controls][src="/storage/film.mp4"]').waitFor()
  await page.getByText('后台拼接免费', { exact: true }).waitFor()
  assert.doesNotMatch(await page.locator('body').innerText(), /等待中|对比原图|-0 积分|concat_video/)
  await button('放大播放').click()
  await dialog.locator('video[controls]').waitFor()
  await page.keyboard.press('Escape')
  await button('步骤').click()
  await button('播放拼接视频').click()
  await dialog.locator('video[controls]').waitFor()
  assert.deepEqual(errors, [])
  console.log('Row 3 comparison, CSV, editable templates, rerun workflow restoration and video without poster passed')
} finally {
  await browser.close()
}
