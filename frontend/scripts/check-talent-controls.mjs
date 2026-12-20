// Run with Playwright installed against Vite or a local preview. All API calls use fixtures.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const { chromium } = createRequire(import.meta.url)('playwright')
const origin = new URL(process.argv[2] || 'http://127.0.0.1:5173').origin
assert(['localhost', '127.0.0.1'].includes(new URL(origin).hostname))
const fixtures = {
  '/api/auth/me': { id: 'demo', name: 'Studio' },
  '/api/workspaces': [{ id: 'team', name: '工作室', role: 'owner', description: '', collaboration: true }],
  '/api/team/groups': {
    members: [{ user_id: 'demo', name: '很长的名字用于验证负责人下拉框的省略效果', role: 'owner' }],
    owner_id: 'demo', groups: [], links: [], role: 'owner',
  },
  '/api/works': { total: 0, items: [] },
  '/api/campaigns': [{ id: 'spring', name: '春季系列' }],
  '/api/me/app-pins': { ids: [] },
  '/api/engine/models': { models: [] },
  '/api/engine/status': { online: true, has_api_key: true },
  '/api/me/credits': { available: 100, balance: 100, reserved: 0, mode: 'track' },
  '/api/skills': { list: [], items: [] },
}

async function checkFilters(page) {
  await page.goto(origin + '/reviews')
  const filters = page.locator('.tw-filters select')
  await filters.nth(0).selectOption('demo')
  await filters.nth(1).selectOption('spring')
  await filters.nth(2).selectOption({ index: 1 })
  await page.waitForURL(url => url.searchParams.has('app_id'))
  const params = new URL(page.url()).searchParams
  assert.equal(params.get('campaign_id'), 'spring')
  assert.equal(params.get('assignee_id'), 'demo')
  const controls = await filters.evaluateAll(items => items.map(el => {
    const css = getComputedStyle(el)
    return [css.appearance, css.backgroundImage !== 'none', css.paddingRight, css.backgroundPosition, css.height]
  }))
  assert.equal(controls.length, 3)
  for (const control of controls) assert.deepEqual(control, ['none', true, '32px', 'calc(100% - 10px) 50%', '32px'])
}

async function checkProfiles(page, writes) {
  const name = page.locator('input[aria-label="模特名称"]')
  const submit = page.locator('.talent-submit button[type=submit]')
  const retry = page.locator('.talent-error a')
  const tabs = page.locator('.talent-tabs button')
  await page.goto(origin + '/talents?new=1')
  await name.fill('Luna')
  const age = page.locator('#talent-age')
  await age.click()
  const menu = page.getByRole('listbox')
  await menu.waitFor()
  const trigger = await age.boundingBox()
  const popup = await menu.boundingBox()
  assert(Math.abs(trigger.x - popup.x) < 1 && Math.abs(trigger.width - popup.width) < 1)
  await page.getByRole('option').first().click()
  await page.getByRole('button', { name: '健美', exact: true }).click()
  await page.locator('.talent-create textarea').fill('明亮的眼睛')
  await page.locator('.talent-filmstrip button').nth(1).click()
  assert.match(await page.locator('.talent-portrait img').getAttribute('src'), /amara-3q-left/)
  assert(await page.locator('.talent-grid').evaluate(el => el.scrollWidth <= el.clientWidth))

  await tabs.last().click()
  await page.locator('.talent-drop').waitFor()
  assert.equal(new URL(page.url()).searchParams.get('type'), 'real')
  assert.equal(await name.inputValue(), '')
  await name.fill('Riley')
  await age.click()
  await page.getByRole('option', { name: '自定义年龄' }).click()
  const input = page.locator('#talent-age-input')
  assert(await submit.isDisabled())
  await input.fill('10')
  assert.equal(await input.inputValue(), '10')
  assert(await submit.isEnabled())
  assert(await page.locator('.talent-age').evaluate(el => el.scrollWidth <= el.clientWidth))
  const files = ['front', 'smile', 'back'].map(view =>
    fileURLToPath(new URL('../public/examples/amara-' + view + '.jpg', import.meta.url)))
  await page.locator('#talent-upload').setInputFiles(files)
  await page.locator('.talent-preview[data-original=true] .talent-filmstrip button').last().click()
  await page.locator('.talent-caption button').click()
  assert.equal(await page.locator('.talent-filmstrip button').count(), 2)
  await submit.click()
  assert.equal(writes.length, 0)
  await page.locator('.talent-create input[type=checkbox]').check()
  await submit.click()
  await retry.waitFor()
  assert.deepEqual(writes[0].body.attributes, { age: '10 岁' })
  assert.deepEqual(writes[0].body.consent, { third_party_ai_processing: true })
  assert.equal(await page.locator('.talent-filmstrip svg').count(), 1)

  // Switch away from a partial upload. Neither draft should overwrite the other.
  await tabs.first().click()
  await page.locator('.talent-create textarea').waitFor()
  assert.equal(await name.inputValue(), 'Luna')
  await submit.click()
  await retry.waitFor()
  assert.deepEqual(writes[3].body.attributes, { age: '18–25 岁', body_type: '健美' })
  assert.deepEqual(writes[4].body, { kind: 'candidates', brief: '明亮的眼睛' })
  await tabs.last().click()
  await page.locator('.talent-drop').waitFor()
  assert.equal(await input.inputValue(), '10')
  assert.equal(await retry.getAttribute('href'), '/talents/real1')
  await submit.click()
  await page.waitForURL('**/talents/real1')
  assert.deepEqual(writes.map(w => w.path), ['/api/talents', '/api/talents/real1/assets', '/api/talents/real1/assets',
    '/api/talents', '/api/talents/ai1/generate', '/api/talents/real1', '/api/talents/real1/assets'])
}

const browser = await chromium.launch({ channel: process.env.CAPE_BROWSER || 'chrome' })
try {
  for (const [width, height, theme] of [[1440, 900, 'light'], [390, 844, 'dark']]) {
    const page = await browser.newPage({ viewport: { width, height }, hasTouch: width < 600, serviceWorkers: 'block' })
    page.setDefaultTimeout(8000)
    const errors = []
    const writes = []
    const profiles = {}
    page.on('pageerror', error => errors.push(error.message))
    await page.addInitScript(theme => {
      localStorage.setItem('creator.token', 'fixture')
      localStorage.setItem('artoday.locale', 'zh')
      localStorage.setItem('creator.theme', theme)
      localStorage.setItem('artoday.activeWorkspace.demo', 'team')
    }, theme)
    await page.route('**/*', route => {
      const req = route.request()
      const { origin: host, pathname: path } = new URL(req.url())
      if (host !== origin) return route.abort()
      if (!path.startsWith('/api/')) return route.continue()
      let data = fixtures[path] ?? profiles[path] ?? []
      if (path.startsWith('/api/talents') && req.method() !== 'GET') {
        const upload = path.endsWith('/assets')
        const body = upload ? null : req.postDataJSON()
        writes.push({ path, body })
        if (upload || path.endsWith('/generate')) {
          if (writes.filter(w => w.path === path).length === (upload ? 2 : 1)) {
            return route.fulfill({ json: { code: 422, message: '请稍后重试' } })
          }
          data = { id: 'media', url: '/examples/amara-front.jpg' }
        } else {
          data = { id: body.source + '1', ...body, status: 'draft', views: {}, assets: [], consent_state: 'valid' }
          profiles['/api/talents/' + data.id] = data
        }
      }
      return route.fulfill({ json: { code: 0, message: 'ok', data } })
    })
    await checkFilters(page)
    await checkProfiles(page, writes)
    assert.deepEqual(errors, [])
    await page.close()
    console.log(theme, width, 'team filters and talent form passed')
  }
} finally {
  await browser.close()
}
