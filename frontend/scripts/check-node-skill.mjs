// Run against local Vite. All API calls, including saves, stay inside this test.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const { chromium } = createRequire(import.meta.url)('playwright')
const origin = new URL(process.argv[2] || 'http://127.0.0.1:5173').origin
assert(['127.0.0.1', 'localhost'].includes(new URL(origin).hostname))
const id = 'nodeSkill'
const project = '/api/projects/' + id
const skill = { id: 's1', slug: 'sunset', version: 2, name: '夕阳摄影', instructions: '保留自然光线。',
  scope: 'user', enabled: true, global_enabled: true, category: 'image', trigger_mode: 'manual', triggers: [] }
const other = { ...skill, id: 's2', name: '镜头导演', slug: 'director', instructions: '镜头缓慢推近。' }
const browser = await chromium.launch({ channel: process.env.CAPE_BROWSER || 'chrome' })
try {
  for (const [width, theme, tool] of [[1440, 'light', 'generate_image'], [390, 'dark', 'generate_video']]) {
    const page = await browser.newPage({ viewport: { width, height: 850 }, serviceWorkers: 'block' })
    page.setDefaultTimeout(7500)
    const errors = []
    page.on('pageerror', e => errors.push(e.message))
    const canvas = { id: 'board', project_id: id, canvas_json: { schema: 'creator.board', version: 1, chat: [], elements: [
      { kind: 'text', id: 'note', label: '文本1', title: '输入文本', text: '海边', tone: 'note', x: 0, y: 0, w: 320, h: 200 },
    ] } }
    const data = {
      '/api/auth/me': { id: 'demo', name: 'Studio' },
      [project]: { id, user_id: 'demo', name: 'Studio' },
      [project + '/canvas']: canvas,
      '/api/engine/status': { online: true, has_api_key: true },
      '/api/me/credits': { available: 100, balance: 100, reserved: 0, mode: 'track' },
      '/api/assets': { items: [] }, '/api/skills': { items: [skill, other] },
    }
    await page.route('**/*', route => {
      const request = route.request()
      const url = new URL(request.url())
      if (url.origin !== origin) return route.abort()
      if (!url.pathname.startsWith('/api/')) return route.continue()
      if (url.pathname.startsWith('/api/agent/')) errors.push('Unexpected agent request')
      if (url.pathname === project + '/canvas/save') canvas.canvas_json = request.postDataJSON().canvas_json
      return route.fulfill({ json: { code: 0, message: 'ok', data: data[url.pathname] ?? [] } })
    })
    await page.addInitScript(theme => {
      localStorage.setItem('creator.token', 'fixture')
      localStorage.setItem('creator.theme', theme)
      localStorage.setItem('artoday.locale', 'zh')
    }, theme)
    await page.goto(origin + '/projects/' + id)
    const text = page.locator('.react-flow__node-text')
    await text.dblclick()
    const area = text.locator('textarea')
    await area.fill('在海边散步')
    assert.equal(await area.evaluate(e => getComputedStyle(e).outlineStyle), 'none')
    await area.press('Tab')
    await text.getByText('在海边散步').waitFor()
    assert.equal(await page.evaluate(() => getComputedStyle(document.activeElement).outlineStyle), 'none')
    await text.click()
    const button = name => page.getByRole('button', { name, exact: true })
    const toolbar = page.locator('.canvas-top-tools')
    if (tool === 'generate_image') await toolbar.getByRole('button', { name: '生成图像' }).click()
    else {
      await toolbar.getByRole('button', { name: '视频创作' }).click()
      await page.getByRole('dialog').getByRole('button', { name: '生成视频', exact: true }).click()
    }
    const pick = async name => {
      await page.getByTestId('node-skill-trigger').click()
      await page.getByRole('dialog').getByText(name, { exact: true }).click()
    }
    const pinned = page.locator('.studio-assistant summary')
    await pick(other.name)
    await pinned.getByText(other.name).waitFor()
    await button('移除技能').click()
    await pinned.getByText(other.name).waitFor({ state: 'detached' })
    await pick(other.name)
    const saved = page.waitForResponse(r => r.url().endsWith('/canvas/save')
      && r.request().postDataJSON().canvas_json.elements.some(e => e.tool === tool && e.skill?.slug === skill.slug))
    await pick(skill.name)
    await saved
    const op = canvas.canvas_json.elements.find(e => e.tool === tool)
    assert.equal(op.status, 'idle')
    assert.equal(op.inputs[0].elementId, 'note')
    assert.deepEqual(op.skill, { slug: skill.slug, version: skill.version, instructions: skill.instructions })
    data['/api/skills'].items = [{ ...skill, version: 3, instructions: '新版指令' }]
    await page.reload()
    await page.locator('.react-flow__node-op').click()
    if (width < 640 && !(await pinned.count())) await page.locator('button[aria-label^="展开 "]').last().click()
    await pinned.filter({ hasText: 'v2' }).click()
    await page.locator('.studio-assistant').getByText(skill.instructions, { exact: true }).waitFor()
    assert.deepEqual(errors, [])
    console.log(width, tool, 'text, Tab, skill changes, snapshot and reload passed')
    await page.close()
  }
} finally {
  await browser.close()
}
