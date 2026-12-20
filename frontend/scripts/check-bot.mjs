// Local UI regression for the home avatar, task assistant and personal preferences.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const { chromium } = createRequire(import.meta.url)('playwright')
const origin = new URL(process.argv[2] || 'http://127.0.0.1:5173').origin
assert(['127.0.0.1', 'localhost'].includes(new URL(origin).hostname))
const browser = await chromium.launch({ channel: process.env.CAPE_BROWSER || 'chrome', headless: true })

try {
  const page = await browser.newPage({ serviceWorkers: 'block', viewport: { width: 1440, height: 960 } })
  page.setDefaultTimeout(8000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  let status
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url())
    if (url.origin !== origin) return route.abort()
    if (!url.pathname.startsWith('/api/')) return route.continue()
    const responses = {
      '/api/auth/me': { id: 'bot-fixture', name: 'Bot Test', email: 'bot@example.invalid' },
      '/api/engine/status': { online: true, has_api_key: true },
      '/api/engine/models': { models: [] },
      '/api/me/credits': { balance: 0, available: 0 },
      '/api/me/app-pins': { ids: [] },
      '/api/workspaces': [],
      '/api/flow-runs': status ? [{
        id: 'test-run', app_id: 'test', title: '任务测试', status,
        total: 1, done_count: status === 'done' ? 1 : 0, failed_count: 0, cost_usd: 0, estimate_usd: 0,
      }] : [],
    }
    return route.fulfill({ json: { code: 0, message: 'ok', data: responses[url.pathname] ?? [] } })
  })

  const home = page.locator('[data-bot-placement="home"]')
  const floating = page.locator('[data-bot-placement="floating"]')
  const panel = page.getByRole('dialog').filter({ hasText: 'Artoday Bot' })
  await page.goto(origin)
  const avatar = home.locator('canvas')
  await avatar.waitFor()
  await page.waitForFunction(() => {
    const canvas = document.querySelector('[data-bot-placement="home"] canvas')
    return canvas && getComputedStyle(canvas).opacity === '1'
  })
  const box = await avatar.boundingBox()
  if (process.env.REVIEW_OUTPUT) {
    await page.getByRole('heading', { level: 1 }).first().waitFor()
    await page.evaluate(() => document.fonts.ready)
    await page.screenshot({ path: process.env.REVIEW_OUTPUT + '/bot-home.png' })
  }
  const title = await page.getByRole('heading', { level: 1 }).first().boundingBox()
  assert(box && title && box.y < title.y)
  assert.equal(await home.getAttribute('aria-hidden'), 'true')
  assert.equal(await home.locator('button, a, [tabindex]').count(), 0)
  assert.equal(await avatar.evaluate((canvas) => getComputedStyle(canvas).pointerEvents), 'none')
  const idleFrame = await avatar.evaluate((canvas) => canvas.toDataURL())
  await page.mouse.move(box.x + box.width / 2 + 48, box.y + box.height / 2)
  await page.waitForFunction((frame) => document.querySelector('[data-bot-placement="home"] canvas')?.toDataURL() !== frame, idleFrame)
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  assert.equal(page.url(), origin + '/')
  assert.equal(await floating.count(), 0)

  await page.evaluate(() => localStorage.setItem('creator.token', 'bot-fixture'))
  await page.goto(origin + '/settings/appearance')
  const robot = page.getByRole('button', { name: '机器人', exact: true })
  const star = page.getByRole('button', { name: '星星', exact: true })
  const glossy = page.getByRole('button', { name: '光泽', exact: true })
  await page.getByRole('link', { name: '助手形象', exact: true }).waitFor()
  await robot.waitFor()
  assert.equal(await robot.getAttribute('aria-pressed'), 'true')
  if (process.env.REVIEW_OUTPUT) await page.screenshot({ path: process.env.REVIEW_OUTPUT + '/bot-settings.png' })
  await star.click()
  await glossy.click()
  await page.reload()
  await star.waitFor()
  assert.equal(await star.getAttribute('aria-pressed'), 'true')
  assert.equal(await glossy.getAttribute('aria-pressed'), 'true')
  await robot.click()
  await page.getByRole('button', { name: '毛绒', exact: true }).click()
  await page.goto(origin)
  await home.waitFor()
  assert.equal(await floating.count(), 0)

  async function setStatus(next) {
    status = next
    await page.evaluate(() => window.dispatchEvent(new Event('creator:run-created')))
  }

  await setStatus('queued')
  await floating.waitFor()
  const trigger = floating.getByRole('button')
  await trigger.click()
  await panel.waitFor()
  assert.equal(await panel.getByText('切换形象', { exact: true }).count(), 0)
  const language = panel.getByRole('combobox', { name: /^Language:/ })
  assert.equal(await language.locator('option').count(), 7)
  await language.click()
  assert.equal(await language.evaluate((el) => document.activeElement === el), true)
  await language.selectOption('en')
  await page.waitForFunction(() => document.documentElement.lang.startsWith('en'))
  assert(await panel.isVisible())
  assert.equal(await page.evaluate(() => localStorage.getItem('artoday.locale')), 'en')
  await panel.getByRole('button', { name: 'Close', exact: true }).click()
  await panel.waitFor({ state: 'hidden' })
  await page.waitForFunction(() => document.activeElement === document.querySelector('[data-bot-placement="floating"] button'))
  await trigger.press('Enter')

  await setStatus('running')
  await page.setViewportSize({ width: 320, height: 720 })
  await language.selectOption('zh')
  await page.waitForFunction(() => document.documentElement.lang.startsWith('zh'))
  assert(await panel.isVisible())
  await page.waitForFunction(() => document.documentElement.scrollWidth === innerWidth)
  if (process.env.REVIEW_OUTPUT) {
    await page.screenshot({ path: process.env.REVIEW_OUTPUT + '/bot-mobile.png' })
  }
  await setStatus('done')
  await floating.waitFor({ state: 'detached' })
  await panel.waitFor({ state: 'detached' })
  assert(await home.isVisible())
  assert.notEqual(await page.evaluate(() => document.body.style.pointerEvents), 'none')
  assert.deepEqual(errors, [])
  console.log('Bot defaults, home placement, task visibility, settings persistence and language selection passed')
} finally {
  await browser.close()
}
