// Run against local Vite or preview. No real API, CDN or credit requests.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const { chromium } = createRequire(import.meta.url)('playwright')
const origin = new URL(process.argv[2] || 'http://127.0.0.1:5173').origin
assert(['localhost', '127.0.0.1'].includes(new URL(origin).hostname))
const photo = fileURLToPath(new URL('../public/examples/amara-front.jpg', import.meta.url))
const assets = ['front', 'front', 'front', '3q_left', 'back'].map((view, i) => ({
  view, id: 'pic' + i, kind: 'image', version: 5 - i, spec_version: 1,
  url: '/storage/private/talents/demo/' + i + '.jpg?sig=fixture',
  display_url: 'https://cdn.example.com/test/' + i + '.jpg',
  status: i === 0 || i === 4 ? 'approved' : 'candidate', is_canonical: i === 0,
}))
const fixtures = {
  '/api/auth/me': { id: 'demo', name: 'Studio' },
  '/api/workspaces': [{ id: 'team', name: 'Studio', role: 'owner', collaboration: true }],
  '/api/me/app-pins': { ids: [] },
  '/api/engine/models': { models: [] },
  '/api/engine/status': { online: true, has_api_key: true },
  '/api/me/credits': { available: 100, balance: 100, reserved: 0, mode: 'track' },
  '/api/skills': { list: [], items: [] },
  '/api/talents/demo': { id: 'demo', name: 'Model', source: 'ai', status: 'active', spec_version: 1, assets, views: {} },
  '/api/flow-runs': [{ id: 'task', title: '模特「Demo」· 生成 1 个视图', created_at: '2026-12-15 12:30:00', total: 1, done_count: 0, status: 'queued', meta: { kind: 'views', views: ['3q_right'] } }],
}
const browser = await chromium.launch({ channel: process.env.CAPE_BROWSER || 'chrome' })
try {
  for (const width of [1440, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 844 }, deviceScaleFactor: 2, hasTouch: width < 600, serviceWorkers: 'block' })
    const writes = []
    const real = {
      id: 'model1', name: 'Demo', source: 'real', status: 'draft', consent_state: 'valid', consent: { third_party_ai_processing: true }, spec_version: 1,
      views: {}, attributes: { age: '25–35 岁', height: '170', gender: '女', heritage: '旧资料' },
      assets: ['front', 'source_photo'].map((view, i) => ({
        ...assets[i], view, status: 'approved', display_url: '', run_id: null, is_canonical: !i,
      })),
    }
    const errors = []
    page.setDefaultTimeout(10000)
    page.on('pageerror', err => errors.push(err.message))
    await page.addInitScript(team => {
      localStorage.setItem('creator.token', 'fixture')
      localStorage.setItem('artoday.locale', 'zh')
      if (team) localStorage.setItem('artoday.activeWorkspace.demo', 'team')
    }, width > 600)
    let frontRun
    let rejectGeneration = false
    let acceptGeneration
    const submitted = new Promise(resolve => { acceptGeneration = resolve })
    await page.route('**/*', async route => {
      const req = route.request()
      const url = new URL(req.url())
      if (url.hostname === 'cdn.example.com') {
        return url.pathname.endsWith('/1.jpg') ? route.abort() : route.fulfill({ path: photo })
      }
      if (url.origin !== origin) return route.abort()
      if (url.pathname.startsWith('/storage/private/')) return route.fulfill({ path: photo })
      if (!url.pathname.startsWith('/api/')) return route.continue()
      if (req.method() !== 'GET') writes.push([url.pathname, req.postDataJSON()])
      if (url.pathname === '/api/talents') return route.fulfill({ json: { code: 0, data: [
        { ...real, cover_url: '' }, { ...real, id: 'missing', cover_url: '/missing-cover.jpg' },
      ] } })
      if (url.pathname === '/missing-cover.jpg') return route.abort()
      if (url.pathname === '/api/talents/model1/generate') {
        if (rejectGeneration) return route.fulfill({ status: 422, json: { code: 422, message: '请稍后重试' } })
        await submitted
        frontRun = { ...fixtures['/api/flow-runs'][0], id: 'frontTask', title: '照片生成正面候选', meta: { kind: 'candidates' } }
        return route.fulfill({ json: { code: 0, data: { run_id: frontRun.id } } })
      }
      if (url.pathname === '/api/flow-runs' && frontRun && url.searchParams.get('app_id') === 'talent:model1') {
        // GET /flow-runs with a team header excludes private talent jobs.
        return route.fulfill({ json: { code: 0, data: req.headers()['x-workspace-id'] ? [] : [frontRun] } })
      }
      if (url.pathname === '/api/talents/model1') {
        if (req.method() === 'PUT') Object.assign(real, req.postDataJSON())
        return route.fulfill({ json: { code: 0, data: real } })
      }
      return route.fulfill({ json: { code: 0, data: fixtures[url.pathname] ?? [] } })
    })
    await page.goto(origin + '/talents/demo')
    await page.locator('.td-hero .td-strip button').nth(1).click()
    await page.locator('.td-caption button').first().click()
    await page.waitForFunction(() => {
      const images = [...document.querySelectorAll('.td-original img')]
      return images.length === 2 && images.every(img => img.naturalWidth > 0)
    })
    const sources = await page.locator('.td-original img').evaluateAll(images => images.map(img => img.getAttribute('src')))
    assert.deepEqual(sources, [assets[0].display_url, assets[1].url + '&original=1'])
    await page.keyboard.press('ArrowRight')
    assert.equal(await page.locator('.td-original img').last().getAttribute('src'), assets[2].display_url)
    const footer = await page.locator('.td-dialog footer').boundingBox()
    assert(footer.x >= 0 && footer.x + footer.width <= width && footer.y + footer.height <= 845)
    await page.keyboard.press('Escape')
    await page.locator('.td-restore').click()
    assert.deepEqual(writes, [])
    await page.locator('.td-toolbar button').last().click()
    await page.waitForFunction(() => !document.querySelector('.td-toolbar button:disabled'))
    const generate = writes.find(([path]) => path.endsWith('/generate'))
    assert.deepEqual(generate[1].views, ['profile_left', 'profile_right', 'full_body', 'face_closeup', 'smile'])
    // An older AI profile may not have any attributes yet.
    await page.getByRole('button', { name: '编辑资料' }).click()
    const aiEditor = page.locator('.talent-edit')
    await aiEditor.getByRole('button', { name: '男', exact: true }).click()
    await aiEditor.getByLabel('族裔 / 地区').fill('自填地区')
    await aiEditor.getByRole('button', { name: '小麦' }).click()
    await aiEditor.getByLabel('人物描述').fill('自然卷')
    await aiEditor.getByRole('button', { name: '健美' }).click()
    await aiEditor.getByRole('button', { name: '保存' }).click()
    await aiEditor.waitFor({ state: 'hidden' })
    assert.deepEqual(writes.at(-1)[1].attributes, { gender: '男', heritage: '自填地区', skin_tone: '小麦', body_type: '健美' })
    assert.equal(writes.at(-1)[1].notes, '自然卷')

    await page.goto(origin + '/talents')
    const covers = page.locator('.tile .talent-placeholder')
    await covers.nth(1).waitFor()
    assert.equal(await covers.count(), 2)
    for (const cover of await covers.all()) {
      const tile = await cover.boundingBox()
      const icon = await cover.locator('svg').boundingBox()
      const flag = await cover.locator('..').locator('.flag').boundingBox()
      assert(Math.abs(icon.x + icon.width / 2 - tile.x - tile.width / 2) < 2)
      assert(icon.y > flag.y + flag.height)
    }
    await page.locator('.trail-tabs').getByRole('button', { name: '真人模特' }).click()
    await page.getByRole('button', { name: '新建模特' }).click()
    await page.locator('.talent-drop').waitFor()
    assert.equal(new URL(page.url()).searchParams.get('type'), 'real')
    assert.equal(await page.locator('.talent-options').count(), 0)
    const basic = await page.locator('.talent-fields .talent-pair .talent-label').allTextContents()
    await page.locator('.talent-back').click()
    await covers.first().click()
    await page.locator('.td-hero .td-strip button').last().click()
    const cta = page.locator('.td-candidates')
    assert(await cta.isEnabled())
    await page.getByRole('button', { name: /用这张原照/ }).click()
    await cta.getByText(/正在提交/).waitFor()
    assert(await cta.isDisabled())
    assert.equal(await cta.getAttribute('aria-busy'), 'true')
    acceptGeneration()
    await cta.getByText('排队中').waitFor()
    frontRun.status = 'running'
    await cta.getByText('正在生成正面候选').waitFor()
    assert(await cta.isDisabled())
    assert(await cta.evaluate(el => getComputedStyle(el).opacity === '1' && el.scrollWidth <= el.clientWidth))
    if (width < 600) assert.equal(await page.locator('[data-bot-placement="floating"]:visible').count(), 0)
    frontRun = undefined
    await cta.getByText(/用这张原照/).waitFor()
    assert(await cta.isEnabled())
    assert.equal(await cta.getAttribute('aria-busy'), 'false')
    assert.deepEqual(writes.at(-1), ['/api/talents/model1/generate', { kind: 'front_from_photos', reference_asset_id: 'pic1' }])

    rejectGeneration = true
    await cta.click()
    await page.waitForFunction(() => document.querySelector('.td-candidates[aria-busy=false]:enabled'))
    assert.equal(writes.filter(([path]) => path === '/api/talents/model1/generate').length, 2)

    // A generated preview should keep the original-photo action visible outside the menu.
    real.assets[0].run_id = 'completedTask'
    await page.reload()
    await page.getByRole('button', { name: /用原照生成 4 张正面候选/ }).waitFor()
    const edit = page.getByRole('button', { name: '编辑资料' })
    const dialog = page.locator('.talent-edit')
    await edit.click()
    assert.deepEqual(await dialog.locator('.talent-pair .talent-label').allTextContents(), basic)
    assert.doesNotMatch(await dialog.textContent(), /性别|族裔|肤色|身材/)
    await dialog.locator('summary').click()
    const sizes = await dialog.locator('input, textarea, [role=combobox]').evaluateAll(
      fields => fields.map(el => getComputedStyle(el).fontSize))
    assert.equal(new Set(sizes).size, 1)
    await dialog.locator('#talent-age').click()
    await page.getByRole('option', { name: '35–45 岁' }).click()
    await dialog.getByLabel('建档时的自身发型').fill('短发')
    await dialog.getByLabel('备注').fill('测试')
    assert(await dialog.locator('fieldset').evaluate(el => el.scrollWidth <= el.clientWidth))
    const save = dialog.getByRole('button', { name: '保存' })
    const rect = await save.boundingBox()
    assert(rect.y + rect.height <= 844)
    await save.click()
    await dialog.waitFor({ state: 'hidden' })
    assert.deepEqual(writes.at(-1), ['/api/talents/model1', {
      name: 'Demo', base_hair: '短发', notes: '测试',
      attributes: { age: '35–45 岁', gender: '女', heritage: '旧资料', height: '170' },
    }])
    await edit.click()
    assert.equal(await dialog.getByLabel('备注').inputValue(), '测试')
    assert.equal(await dialog.getByLabel('建档时的自身发型').inputValue(), '短发')
    await dialog.locator('#talent-age').click()
    await page.getByRole('option', { name: '自定义年龄' }).click()
    assert(await save.isDisabled())
    const ageInput = dialog.locator('#talent-age-input')
    await ageInput.fill('１０岁')
    assert.equal(await ageInput.inputValue(), '10')
    await save.click()
    await dialog.waitFor({ state: 'hidden' })
    assert.equal(writes.at(-1)[1].attributes.age, '10 岁')
    await edit.click()
    assert.equal(await ageInput.inputValue(), '10')
    await dialog.locator('#talent-age').click()
    await page.getByRole('option', { name: '18–25 岁' }).click()
    assert.equal(await ageInput.count(), 0)
    await dialog.getByRole('button', { name: '取消' }).click()

    const tab = name => page.locator('.td-tabs').getByRole('radio', { name })
    await tab('身份资料').click()
    await page.getByText('已确认肖像授权').waitFor()
    const spec = page.getByLabel('身份描述')
    await spec.fill('初稿')
    await page.locator('.td-save').getByText('取消').click()
    assert.equal(await spec.inputValue(), '')
    await spec.fill('测试描述')
    await page.getByRole('button', { name: '保存描述' }).click()
    await page.locator('.td-save').waitFor({ state: 'hidden' })
    assert.deepEqual(writes.at(-1), ['/api/talents/model1', { identity_spec: '测试描述' }])
    await page.getByLabel('质检及格线').fill('8')
    await page.getByRole('radio', { name: '8 秒' }).click()
    await tab('生成记录').click()
    const task = page.locator('.td-run')
    assert.equal(await task.getAttribute('href'), '/apps/runs/task')
    assert.match(await task.innerText(), /排队中/)
    assert.match(await task.innerText(), /生成 1 个视图/)
    for (const selector of ['.td-history', '.td-overview', '.td-run']) {
      assert(await page.locator(selector).evaluate(el => el.scrollWidth <= el.clientWidth))
    }
    await tab('身份资料').click()
    assert.equal(await spec.inputValue(), '测试描述')
    assert.equal(await page.getByLabel('质检及格线').inputValue(), '8')
    assert.equal(await page.getByRole('radio', { name: '8 秒' }).getAttribute('aria-checked'), 'true')
    assert.deepEqual(errors, [])
    await page.close()
    console.log('Talent previews, missing views, original selection and profile editing passed at', width)
  }
} finally {
  await browser.close()
}
