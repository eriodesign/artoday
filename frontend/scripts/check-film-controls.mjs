// Run with Playwright installed and the local Vite server on 5173. No project writes.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'

const { chromium } = createRequire(import.meta.url)('playwright')
const origin = new URL(process.argv[2] || 'http://127.0.0.1:5173').origin
assert(['127.0.0.1', 'localhost'].includes(new URL(origin).hostname))
const out = process.env.FILM_OUTPUT
if (out) mkdirSync(out, { recursive: true })
const id = 'filmTest'
const base = '/api/projects/' + id
const elements = []
const data = {
  '/api/engine/models': { models: [{ code: 'vid-1', id: 'kling-video-v4.0', modality: 'video', is_default: true }] },
  '/api/auth/me': { id: 'demo', name: 'Studio' },
  '/api/me/app-pins': { ids: [] },
  [base]: { id, user_id: 'demo', name: 'Film' },
  [base + '/canvas']: { id: 'board', project_id: id, canvas_json: { schema: 'creator.board', version: 1, elements, chat: [] } },
  '/api/engine/status': { online: true, has_api_key: true },
  '/api/me/credits': { available: 100, balance: 100, reserved: 0, mode: 'track' },
  '/api/assets': { items: [], next_before_id: null },
  '/api/skills': { list: [], items: [] },
}
const browser = await chromium.launch({ channel: process.env.CAPE_BROWSER || 'chrome' })
try {
  for (const [locale, theme] of [['zh','light'], ['zh','dark']]) {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1020 }, serviceWorkers: 'block' })
    page.setDefaultTimeout(8000)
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
    await page.goto(origin + '/apps')
    const shelf = page.locator('.vt-shelf')
    await shelf.locator('[data-template=episode]').waitFor()
    assert.equal(await shelf.locator('[data-template]').count(), 4)
    await page.locator('section:has(.vt-shelf)').getByText('查看全部').click()
    await shelf.locator('[data-template=story_film]').waitFor()
    assert.equal(await shelf.locator('[data-template]').count(), 10)
    assert.equal(await shelf.locator('[data-app-card]').count(), 10)
    await shelf.locator('[data-template=media]').click()
    await page.getByRole('dialog', { name: '从已有素材剪辑' }).waitFor()
    await page.keyboard.press('Escape')
    const covers = el => el.locator('[data-template] img').evaluateAll(images =>
      Object.fromEntries(images.map(img => [img.closest('[data-template]').dataset.template, img.src])))
    const directory = await covers(shelf)
    assert.equal(Object.keys(directory).length, 6)
    for (const width of [320, 390, 768, 1440]) {
      await page.setViewportSize({ width, height: 844 })
      assert.ok(await shelf.evaluate(el => el.scrollWidth <= el.clientWidth))
    }
    await page.setViewportSize({ width: 1440, height: 1020 })
    await page.goto(origin + '/projects/' + id)
    const desk = page.locator('.film-desk')
    const shots = desk.locator('.film-shot-options')
    await page.getByRole('button', { name: '视频创作', exact: true }).first().click()
    const start = page.getByRole('dialog', { name: '视频创作' })
    await start.waitFor()
    assert.equal(await start.locator('.vt-choices [data-task]').count(), 3)
    assert.equal(await start.locator('[data-template]').count(), 7)
    assert.deepEqual(await covers(start), directory)
    await start.locator('[data-template] img').evaluateAll(images => Promise.all(images.map(img => img.decode())))
    assert.equal(await start.getByText('15s', { exact: true }).count(), 3)
    for (const width of [320, 390, 768, 1440]) {
      await page.setViewportSize({ width, height: width === 320 ? 640 : 844 })
      assert.ok(await start.locator('.vt-body').evaluate(el => el.scrollWidth <= el.clientWidth))
      if (out && [390, 1440].includes(width)) await start.screenshot({ path: join(out, theme + '-start-' + width + '.png') })
    }
    await page.setViewportSize({ width: 1440, height: 1020 })
    for (const name of ['从已有素材剪辑', '视频短剧', 'UGC 商品视频', '商品广告', '服装走秀', '开箱视频', '分镜短片']) {
      await start.getByRole('button', { name, exact: true }).click()
      const editor = page.getByRole('dialog', { name: name === '分镜短片' ? '分镜短片 · 一键成片' : name, exact: true })
      await editor.getByRole('button', { name: '返回', exact: true }).first().click()
    }
    await page.getByRole('button', { name: '影视工作台', exact: true }).click()
    await desk.waitFor()
    assert.equal(await page.locator('.canvas-top-tools').count(), 0)
    if (theme === 'dark') await page.setViewportSize({ width: 390, height: 844 })
    const model = desk.locator('button[aria-label^="视频模型"]')
    await model.scrollIntoViewIfNeeded()
    const trigger = await model.boundingBox()
    assert.equal(trigger.height, 39)
    if (out) await desk.screenshot({ path: join(out, theme + '-model.png') })
    await model.click()
    const popup = page.getByRole('dialog').last()
    const item = popup.getByText(/Kling/i).last()
    await item.waitFor()
    assert.equal(await popup.evaluate(el => el.offsetWidth), Math.round(trigger.width))
    await item.click()
    assert.match(await model.innerText(), /Kling/i)
    await page.locator('.production-bar nav').getByText('分镜', { exact: true }).click()
    await shots.nth(1).scrollIntoViewIfNeeded()
    assert.equal(await shots.first().getByRole('combobox').count(), 3)
    if (out) await desk.screenshot({ path: join(out, theme + '-shots.png') })
    const field = name => desk.getByRole('combobox', { name, exact: true }).first()
    const change = async (label, option) => {
      const btn = field(label)
      await btn.click()
      await page.getByRole('option', { name: option, exact: true }).click()
      assert.equal(await btn.innerText(), option)
    }
    await change('镜头衔接', '首尾帧衔接')
    await change('镜头衔接', '直接切镜')
    await change('景别', '大特写')
    await change('运镜', '希区柯克变焦')
    await change('时长', '15s')
    await change('说话角色', '角色 1')
    await field('时长').press('Enter')
    await page.locator('[role="option"]:focus').waitFor()
    await page.keyboard.press('Home')
    await page.locator('[role="option"]:focus').getByText('4s', { exact: true }).waitFor()
    await page.keyboard.press('Enter')
    await page.getByRole('listbox').waitFor({ state: 'hidden' })
    assert.equal(await field('时长').innerText(), '4s')
    for (const width of [320, 375, 390, 860, 1024, 1440, 1680, 1920]) {
      await page.setViewportSize({ width, height: 900 })
      const { size, overflow, boxes } = await shots.nth(1).evaluate(el => ({
        size: el.clientWidth,
        overflow: el.scrollWidth - el.clientWidth,
        boxes: Array.from(el.querySelectorAll('button'), b => [b.offsetLeft, b.offsetTop, b.offsetHeight]),
      }))
      assert.equal(overflow, 0)
      assert.equal(boxes.length, 4)
      assert(boxes.every(([, , h]) => h === 39))
      if (size >= 466) assert(boxes.every(([, y]) => y === boxes[0][1]))
      else {
        assert.equal(boxes[0][0], boxes[2][0])
        assert.equal(boxes[1][0], boxes[3][0])
        assert.equal(boxes[0][1], boxes[1][1])
        assert.equal(boxes[2][1], boxes[3][1])
      }
    }
    await page.locator('.film-return').click()
    await page.locator('.canvas-top-tools').waitFor()
    assert.equal(await desk.count(), 0)
    assert.equal(await page.locator('.production-bar').count(), 0)
    await page.locator('.film-node button').click()
    await shots.nth(1).waitFor()
    assert.equal(await field('时长').innerText(), '4s')
    await page.goto(origin + '/projects/' + id + '?video=ugc')
    if (theme === 'dark') await page.setViewportSize({ width: 375, height: 844 })
    const ugc = page.getByRole('dialog', { name: 'UGC 商品视频' })
    const ratio = ugc.getByRole('combobox', { name: '画幅比例' })
    await ratio.click()
    await page.getByRole('option', { name: '3:4', exact: true }).click()
    assert.equal(await ratio.innerText(), '3:4')
    const video = ugc.locator('button[aria-label^="视频模型"]')
    await video.click()
    await page.getByRole('dialog').last().getByText(/Kling/i).last().click()
    assert.match(await video.innerText(), /Kling/i)
    const size = ugc.getByRole('combobox', { name: '分辨率' })
    assert.equal((await video.boundingBox()).height, (await size.boundingBox()).height)
    assert(await ugc.evaluate(el => el.scrollWidth <= el.clientWidth))
    if (out) await ugc.screenshot({ path: join(out, theme + '-ugc.png') })
    await page.goto(origin + '/projects/' + id + '?video=episode')
    await page.locator('.film-return').click()
    await page.locator('.canvas-top-tools').waitFor()
    assert.equal(new URL(page.url()).searchParams.has('video'), false)
    assert.equal(await desk.count(), 0)
    assert.deepEqual(errors, [])
    await page.close()
    console.log(theme, 'film controls passed')
  }
} finally { await browser.close() }
