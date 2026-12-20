// Usage: node scripts/check-workflow-wrap.mjs http://127.0.0.1:5173
// Browser-only fixture. Never send a request to the project API.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'

const { chromium } = createRequire(import.meta.url)('playwright')
const origin = new URL(process.argv[2] || 'http://127.0.0.1:5173').origin
assert(['127.0.0.1', 'localhost'].includes(new URL(origin).hostname))
const out = process.env.WRAP_OUTPUT
if (out) mkdirSync(out, { recursive: true })

const id = 'wrap-demo'
const base = '/api/projects/' + id
const error = '模型服务暂时不可用（The model `gpt-5-mini` has been deprecated, learn more here:）'
const token = 'model_' + 'a'.repeat(140)
const action = '运行流程（2 步）：分镜短片 → 生成视频（批量 2 张） · ' + token
const card = {
  id: 'error',
  type: 'tool',
  toolName: 'storyboard',
  title: '分镜短片',
  status: 'error',
  error,
  args: {},
  elementIds: [],
}
const elements = Array.from({ length: 7 }, (_, i) => ({
  id: 'img' + i,
  kind: 'image',
  x: i * 105,
  y: 0,
  w: 100,
  h: 100,
  label: '图' + i,
  url: '/trail/trail.jpg',
}))
const chat = [
  { role: 'user', kind: 'action', text: '重新生成：分镜短片', parts: [] },
  { role: 'assistant', parts: [card] },
  { role: 'user', kind: 'action', text: action, parts: [] },
  {
    role: 'assistant',
    parts: [
      {
        ...card,
        id: 'done',
        status: 'success',
        elementIds: elements.map((e) => e.id),
        result: { summary: '本次已生成 7 个镜头。' + token, model: 'video', cost_usd: 1.96 },
      },
    ],
  },
  { role: 'assistant', parts: [{ ...card, id: 'long', error: '渲染失败 ' + token }] },
  { role: 'assistant', parts: [{ type: 'text', id: 'text', text: '结果编号 `' + token + '`' }] },
].map((m, i) => ({ ...m, id: String(i + 1), createdAt: Date.now() }))
const data = {
  '/api/auth/me': { id: 'demo', name: '测试', email: 'fixture@example.invalid' },
  [base]: { id, user_id: 'demo', name: '排版校验' },
  [base + '/canvas']: {
    id: 'board',
    project_id: id,
    canvas_json: { schema: 'creator.board', version: 1, elements, chat },
  },
  '/api/engine/status': { online: true, has_api_key: true },
  '/api/engine/models': { models: [{ id: token, code: 'video', modality: 'video' }] },
  '/api/me/credits': { available: 100, balance: 100, reserved: 0, mode: 'track' },
  '/api/skills': { list: [], items: [] },
}
const browser = await chromium.launch({ channel: process.env.CAPE_BROWSER || 'chrome', headless: true })
try {
  const page = await browser.newPage({ serviceWorkers: 'block', viewport: { width: 1440, height: 950 } })
  page.setDefaultTimeout(7000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.route('**/*', (r) => {
    const url = new URL(r.request().url())
    if (url.origin !== origin) return r.abort()
    if (!url.pathname.startsWith('/api/')) return r.continue()
    return r.fulfill({ json: { code: 0, message: 'ok', data: data[url.pathname] ?? [] } })
  })
  await page.addInitScript(() => localStorage.setItem('creator.token', 'fixture'))
  await page.goto(origin + '/projects/' + id + '/workflow')
  const panel = page.locator('[data-name="Agent 聊天"]')
  const failure = panel.getByText(error, { exact: true })
  await failure.waitFor()
  const column = panel.locator('div.overflow-y-auto').first()
  for (const width of [1440, 390, 320]) {
    await page.setViewportSize({ width, height: 950 })
    await column.evaluate((el) => (el.scrollTop = 0))
    await failure.scrollIntoViewIfNeeded()
    await page.evaluate(() => document.fonts.ready)
    const result = await column.evaluate(
      (el, [err, action, key]) => {
        const boxes = [...el.querySelectorAll('div,span,p,strong,code')].filter(
          (x) =>
            x.childElementCount === 0 &&
            (x.textContent === err || x.textContent === action || x.textContent.includes(key)),
        )
        return {
          panel: el.clientWidth,
          content: el.scrollWidth,
          overflow: boxes
            .filter((x) => x.scrollWidth > x.clientWidth + 1 || x.scrollHeight > x.clientHeight + 1)
            .map((x) => x.className),
          lines: boxes
            .filter((x) => x.textContent === err)
            .map((x) => Math.round(x.offsetHeight / parseFloat(getComputedStyle(x).lineHeight))),
        }
      },
      [error, action, token],
    )
    console.log(width, result)
    if (out) await column.screenshot({ path: join(out, 'assistant-' + width + '.png') })
    assert.equal(result.panel, result.content, `Horizontal overflow at ${width}px`)
    assert.deepEqual(result.overflow, [], `Clipped message at ${width}px`)
    assert(result.lines[0] > 1, `Expected the error to wrap at ${width}px`)
    await panel.getByRole('button', { name: '重试', exact: true }).first().click({ trial: true })
    await panel.getByRole('button', { name: '在画布上看', exact: true }).first().click({ trial: true })
  }
  assert.deepEqual(errors, [])
} finally {
  await browser.close()
}
