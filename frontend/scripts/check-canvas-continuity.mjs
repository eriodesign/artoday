// Run with Vite on localhost. All API calls are served from isolated fixtures.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'

const { chromium } = createRequire(import.meta.url)('playwright')
const origin = new URL(process.argv[2] || 'http://127.0.0.1:5173').origin
assert(['127.0.0.1', 'localhost'].includes(new URL(origin).hostname))
const out = process.env.REVIEW_OUTPUT
if (out) mkdirSync(out, { recursive: true })
const id = 'review-fixture'
const project = '/api/projects/' + id
const elements = Array.from({ length: 6 }, (_, i) => {
  const url = '/storage/frame' + i + '.png'
  const motion = '运镜 ' + (i + 1)
  const shot = { title: '镜头 ' + (i + 1), motion, duration: 5, runId: 'original', item: i, versionKey: JSON.stringify([url, motion, 5]) }
  if (i === 2) shot.previous = [{ runId: 'earlier', item: 0, versionKey: JSON.stringify([url, '旧版运镜', 6]) }]
  return { id: 'shot' + i, kind: 'image', label: '图' + i, x: i * 160, y: 0, w: 140, h: 90, url, meta: { shot } }
})
const removed = { ...elements[1], id: 'other', url: '/storage/other.png', meta: {} }
const chat = [{ id: 'msg', role: 'assistant', createdAt: Date.now(), parts: [
  { type: 'tool', id: 'retired', toolName: 'storyboard', status: 'error', title: '分镜短片', args: {}, elementIds: [], error: '分镜规划（文本模型 old）：已停用' },
  { type: 'tool', id: 'img', toolName: 'generate_image', title: '商品图', status: 'success', args: { count: 2 }, elementIds: ['shot0', 'other'], savedMedia: [elements[0], removed], result: { kind: 'image' } },
] }]
const canvas = { id: 'demo', project_id: id, canvas_json: { schema: 'creator.board', version: 1, elements: [...elements, { ...removed, url: '/storage/changed.png' }], chat } }
const done = (index) => ({ index, status: 'done', cost_usd: 1, final: [{ kind: 'video', url: '/storage/' + index + '.mp4' }] })
const data = {
  '/api/auth/me': { id: 'demo', name: '测试', email: 'fixture@example.invalid' },
  [project]: { id, user_id: 'demo', name: '画布核查' },
  [project + '/canvas']: canvas,
  '/api/engine/status': { online: true, has_api_key: true },
  '/api/engine/models': { models: ['old', 'new'].map((code) => ({ id: code, code, modality: 'text', estimated_usd: 0.01 })) },
  '/api/me/credits': { balance: 100, available: 100, reserved: 0, mode: 'track' },
  '/api/skills': { list: [], items: [] },
  '/api/video-join': { available: true },
  '/api/assets/availability': { '/storage/other.png': 'available' },
  '/api/flow-runs/original': { status: 'done', items: elements.map((_, i) => i === 2 ? { index: i, status: 'failed', error: '服务繁忙' } : done(i)) },
  '/api/flow-runs/earlier': { status: 'done', items: [done(0)] },
  '/api/flow-runs/retry': { status: 'done', items: [done(0)] },
}
const browser = await chromium.launch({ channel: process.env.CAPE_BROWSER || 'chrome', headless: true })
try {
  const page = await browser.newPage({ serviceWorkers: 'block', viewport: { width: 1440, height: 950 } })
  const runs = []
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.setDefaultTimeout(8000)
  await page.route('**/*', (route) => {
    const req = route.request()
    const url = new URL(req.url())
    if (url.origin !== origin) return route.abort()
    const path = url.pathname
    if (path.endsWith('.mp4')) return route.fulfill({ status: 204 })
    if (path.startsWith('/storage/')) return route.fulfill({ path: 'public/trail/trail.jpg' })
    if (!path.startsWith('/api/')) return route.continue()
    let result = data[path] ?? []
    if (path === project + '/canvas/save') canvas.canvas_json = req.postDataJSON().canvas_json
    if (path === '/api/flow-runs' && req.method() === 'POST') {
      runs.push(req.postDataJSON())
      result = { id: 'retry', estimate: { items: 1, total_usd: 1.25, item_usd: [1.25], max_cost_usd: 1.875 } }
    }
    if (path.startsWith('/api/agent/')) errors.push('Unexpected generation')
    return route.fulfill({ json: { code: 0, message: 'ok', data: result } })
  })
  await page.addInitScript(() => localStorage.setItem('creator.token', 'fixture'))
  const button = (name) => page.getByRole('button', { name, exact: true })
  async function openReview() {
    await button('视频创作').first().click()
    await button('分镜审核').click()
  }
  await page.goto(origin + '/projects/' + id)
  const picker = page.getByLabel('分镜文本模型')
  await picker.locator('option[value="new"]').waitFor({ state: 'attached' })
  assert.deepEqual(await picker.locator('option').evaluateAll((els) => els.map((e) => e.value)), ['', 'new'])
  await picker.selectOption('new')
  await button('取消替换').click()
  assert.equal(await picker.inputValue(), '')
  await page.getByText('画布 1 张 · 已移除 1 张').waitFor()
  await button('检查素材库').click()
  const saved = () => page.waitForResponse((r) => r.url().endsWith('/canvas/save'))
  await Promise.all([saved(), button('恢复到画布 · 免费').click()])
  assert.equal(canvas.canvas_json.elements.find((el) => el.id === 'other').url, '/storage/changed.png')
  assert.equal(canvas.canvas_json.elements.filter((el) => el.url === removed.url).length, 1)
  await openReview()
  await Promise.all([saved(), button('只选失败或取消 · 1').click()])
  await page.reload()
  await openReview()
  await button('核价 · 1 镜').waitFor()
  const third = page.getByLabel('确认静帧 镜头 3')
  assert(await third.isChecked())
  await page.getByLabel('时长 镜头 3').click()
  await page.getByRole('option', { name: '7 秒', exact: true }).click()
  assert(!await third.isChecked())
  await third.check()
  await button('核价 · 1 镜').click()
  await page.getByText('本次预计 125 积分').waitFor()
  assert.equal(runs.length, 1)
  assert.equal(runs[0].dry_run, true)
  assert.deepEqual(runs[0].meta.frames, ['shot2'])
  assert.equal(runs[0].item_overrides[0].clip.duration, 7)
  const dialog = page.getByRole('dialog')
  for (const width of [1440, 390, 320]) {
    await page.setViewportSize({ width, height: 900 })
    await third.scrollIntoViewIfNeeded()
    await page.evaluate(() => document.fonts.ready)
    // The sticky footer spans the list's padding. Its scroll container is .rd-shots.
    const overflow = await dialog.evaluate((el) => [el, ...el.querySelectorAll('div:not(.rd-shot-list),fieldset,.rd-shots')]
      .filter(x => x.scrollWidth > x.clientWidth + 1).map(x => x.className))
    console.log(width, overflow)
    if (out) await dialog.screenshot({ path: join(out, 'review-' + width + '.png') })
    assert.deepEqual(overflow, [])
  }
  await page.setViewportSize({ width: 1440, height: 900 })
  await Promise.all([saved(), button('确认生成 · 1 镜').click()])
  await button('拼接成片 6').click()
  await button('全选可拼接片段').click()
  assert(await button('后台拼接 · 6').isEnabled())
  assert.equal(runs.length, 2)
  assert.deepEqual(runs[1].bindings, runs[0].bindings)
  assert.equal(runs[1].max_cost_usd, 1.875)
  await button('待生成 0').click()
  await page.getByText('历史任务 · 2', { exact: true }).click()
  await Promise.all([saved(), button('恢复此版运镜和片段 · 免费').click()])
  const restored = canvas.canvas_json.elements.find((el) => el.id === 'shot2').meta.shot
  assert.equal(restored.motion, '旧版运镜')
  assert.equal(restored.duration, 6)
  assert.equal(restored.runId, 'earlier')
  assert.equal(restored.previous.at(-1).runId, 'retry')
  assert.equal(runs.length, 2)
  assert.deepEqual(errors, [])
  console.log('Restoration, reload, single-shot submission join selection and version restoration passed.')
} finally {
  await browser.close()
}
