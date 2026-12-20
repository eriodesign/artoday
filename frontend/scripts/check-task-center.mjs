// Local browser regression. No personal media, real API calls or submitted jobs.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const { chromium } = createRequire(import.meta.url)('playwright')
const origin = new URL(process.argv[2] || 'http://127.0.0.1:5173').origin
assert(['localhost', '127.0.0.1'].includes(new URL(origin).hostname))
const browser = await chromium.launch({ channel: process.env.CAPE_BROWSER || 'chrome' })
const model = 'argolink-video-minimax-h3'
const fixtures = {
  '/api/auth/me': { id: 'test', name: 'Studio' },
  '/api/workspaces': [{ id: 'team', name: 'Test team', collaboration: true, role: 'owner', owner_id: 'test' }],
  '/api/me/app-pins': { ids: [] },
  '/api/skills': { list: [], items: [] },
  '/api/engine/models': { models: [{ id: 'h3', code: model, modality: 'video', pricing: { second: { '768p': 0.06 } },
    max_reference_videos: 3, max_reference_images: 5, max_reference_video_seconds: 15, is_default: true }] },
  '/api/engine/status': { online: true, has_api_key: true },
  '/api/me/credits': { available: 100, balance: 100, reserved: 0, mode: 'track' },
  '/api/video/analyze': { shots: [{ start: 0, end: 10 }], video: { duration: 10, fps: 25 } },
  '/api/community': { items: [], more: false },
  '/api/talents/demo': { id: 'demo', name: 'Model', source: 'ai', status: 'active', spec_version: 1, assets: [], views: {} },
}
const product = '/market/wig_tryon-cover-sm.webp'
const task = i => ({
  id: 'r' + i, title: 'Series ' + i, app_id: 'market:text_to_image', status: 'done', meta: { workflow: 'text_to_image', stage: 'image' },
  total: 1, done_count: 1, failed_count: 0, created_at: new Date(Date.UTC(2026, 10, 1, 1, i)).toISOString(),
  credits: { charged: 6 }, cost_usd: 0.06, max_cost_usd: 0.12, estimate_usd: 0.06,
})
const clip = {
  ...task(41), title: 'Demo clip', app_id: 'viral-video', input_cover: product,
  meta: { viral_video: { model, duration: 10.125, clip_duration: 10.125, resolution: '768p', aspect_ratio: '9:16', language: 'en',
    controls: { presenter: 'auto', followSource: true, customShots: true, shots: [
      { seconds: 4, camera: 'auto', action: 'Open the door', speech: 'Welcome!' },
      { seconds: 6.125, camera: 'auto', action: 'Turn left', speech: 'See you.' },
    ] } } },
}
const videoNodes = [{ ref: 'a', tool: 'analyze_video', args: { brief: 'saved instructions' }, inputs: [] },
  { ref: 'video', tool: 'generate_video', args: { model, resolution: '768p', duration: 11 }, inputs: [] }]
const textNode = { ref: 'screen1', tool: 'generate_image', args: { prompt: 'older prompt' }, inputs: [] }
const detail = (r, nodes, inputs) => ({
  ...r, nodes, graph: { version: 1, slots: [], nodes }, items: [{ index: 0, inputs, status: 'done', steps: [], final: [] }],
})
const errors = []
const writes = []
const waitForCount = (page, count) => page.waitForFunction(n => document.querySelectorAll('.task-title').length === n, count)
const noOverflow = async page => {
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth &&
    [...document.querySelectorAll('.task-history, .task-toolbar, .cm-tab-groups, .cm-filters')].every(el =>
      el.getBoundingClientRect().right <= innerWidth + 1 && el.getBoundingClientRect().left >= 0)), true, page.url())
}
try {
  for (const [index, locale] of ['zh', 'en', 'ja', 'ko', 'es', 'fr', 'de'].entries()) {
    const page = await browser.newPage({ serviceWorkers: 'block', viewport: { width: index === 0 ? 1440 : 390, height: 880 } })
    page.setDefaultTimeout(8500)
    page.on('pageerror', e => errors.push(e.message))
    const tasks = [clip, ...Array.from({ length: 40 }, (_, i) => task(40 - i))]
    tasks[1] = { ...tasks[1], status: 'failed', failed_count: 1, done_count: 0 }
    const edit = { ...task(39), app_id: 'quick-edit',
      meta: { source_run: 'r38', source_item: 0, instruction: 'Restore the original color' } }
    const portraits = { ...task(37), app_id: 'talent:demo', meta: { kind: 'views', views: ['back', 'profile_right'] } }
    tasks[2] = edit
    tasks[4] = portraits
    const cursors = []
    const details = []
    const feed = []
    await page.addInitScript(lang => {
      localStorage.setItem('creator.token', 'fixture')
      localStorage.setItem('artoday.locale', lang)
    }, locale)
    await page.route('**/*', async route => {
      const req = route.request()
      const url = new URL(req.url())
      const { pathname: path, searchParams: params } = url
      if (url.origin !== origin || path.startsWith('/storage/')) return route.abort()
      if (!path.startsWith('/api/')) return route.continue()
      let data = fixtures[path] ?? []
      if (path === '/api/community') feed.push(Object.fromEntries(params))
      if (req.method() !== 'GET' && path !== '/api/video/analyze') {
        if (path === '/api/flow-runs' && req.postDataJSON().dry_run) {
          data = { estimate: { items: 1, total_usd: 0.06, max_cost_usd: 0.12, credits: 6 } }
        } else writes.push(path)
      } else if (path === '/api/flow-runs') {
        const team = req.headers()['x-workspace-id'] === 'team'
        const list = team ? [{ ...task(70), title: 'Team run', work_id: 'work' }] : tasks
        const before = params.get('before')
        if (before) cursors.push(before)
        const start = list.findIndex(r => r.id === before) + 1
        data = list.filter(r => !params.get('app_id') || r.app_id === params.get('app_id')).slice(start, start + Number(params.get('limit') || 20))
      } else if (path.startsWith('/api/flow-runs/')) {
        const id = path.split('/').at(-1)
        details.push(id)
        await new Promise(resolve => setTimeout(resolve, 120))
        data = id === clip.id ? detail(clip, videoNodes, {
          ref_video: [{ kind: 'video', url: '/storage/clip.mp4' }], product: [{ kind: 'image', url: product }],
        }) : detail({ ...task(0), id, meta: { workflow: 'text_to_image', stage: 'image',
          input: { assetRoles: {}, prompt: 'older prompt', aspectRatio: '3:4', resolution: '2K', imageCount: 1 } },
          ...(id === 'r70' ? { work_id: 'work', instance_id: 'form', work_version_id: 'frozen' } : {}) }, [textNode], {})
        if (id === edit.id) data = detail(edit, [{ ref: 'e1', tool: 'edit_image', args: {}, inputs: [] }],
          { image: [{ kind: 'image', url: product }] })
        if (id === portraits.id) data = detail(portraits, [
          { ref: 'gen', tool: 'generate_image', args: {}, inputs: [] },
          { ref: 'qa', tool: 'qa_check', args: { threshold: 8.5 }, inputs: [] },
        ], {})
      }
      await route.fulfill({ json: { code: 0, message: 'ok', data } })
    })
    await page.goto(origin + '/tasks')
    await waitForCount(page, 40)
    await noOverflow(page)
    assert.deepEqual(details, [])
    if (index === 0) {
      await page.locator('.task-toolbar .tabs button').last().click()
      await waitForCount(page, 1)
      await page.locator('.task-details').click()
      await page.locator('[role=dialog]').getByText('Series 40').waitFor()
      await page.keyboard.press('Escape')
      await page.locator('.task-toolbar .tabs button').first().click()
      await page.locator('.task-footer button').click()
      await waitForCount(page, 41)
      assert.equal(cursors[0], 'r2')
      tasks.unshift(task(42))
      await page.locator('.task-tools button.action').click()
      await waitForCount(page, 42)
      assert(cursors.includes('r3'))
      await page.locator('.task-tools input').fill('Series 1')
      await page.locator('.task-title[href$="restore=r1"]').click()
      await page.locator('.mk-output .mk-result-bar').waitFor()
      await page.getByRole('button', { name: '返回输入' }).click()
      await page.locator('.mk-output .mk-result-bar').waitFor({ state: 'hidden' })
      await page.locator('.mk-control textarea').first().waitFor()
      assert(await page.locator('textarea').evaluateAll(a => a.some(el => el.value === 'older prompt')))
      await page.goBack()
      await waitForCount(page, 11)
      assert.equal(await page.locator('.task-tools input').inputValue(), 'Series 1')
      await page.locator('.task-tools input').fill('Demo clip')
      await waitForCount(page, 1)
      await page.locator('.task-title').click()
      const brief = page.locator('.viral-brief textarea')
      await brief.waitFor()
      assert.equal(await brief.inputValue(), 'saved instructions')
      await page.locator('.viral-timeline [aria-label*="10.125"]').first().waitFor()
      await brief.fill('temporary edit')
      await page.reload()
      assert.equal(await brief.inputValue(), 'saved instructions')
      await page.goto(origin + '/tasks')
      await page.locator('.task-title[href$="quick=r39"]').click()
      assert.equal(await page.locator('[role=dialog] textarea').inputValue(), edit.meta.instruction)
      await page.goto(origin + '/tasks')
      await page.locator('.task-title[href$="restore=r37"]').click()
      await page.locator('.td-tabs').getByRole('radio', { name: '身份资料' }).click()
      assert.equal(await page.locator('#view-threshold').inputValue(), '8.5')
      await page.goto(origin + '/apps/t/wig_tryon?restore=r41')
      await page.locator('.mk-reuse-state [role=alert]').waitFor()
      await page.evaluate(() => localStorage.setItem('artoday.activeWorkspace.test', 'team'))
      await page.goto(origin + '/tasks')
      await waitForCount(page, 1)
      await page.locator('.task-title').click()
      await page.waitForURL('**/apps/t/text_to_image?work=work&instance=form&version=frozen')
      await page.evaluate(() => localStorage.removeItem('artoday.activeWorkspace.test'))
    }
    await page.goto(origin + '/community')
    await page.locator('.cm-tabs').waitFor()
    await page.locator('.cm-tabs button').nth(1).click()
    await page.locator('.cm-kinds button').nth(2).click()
    await page.locator('.cm-tabs button[aria-pressed=true]').waitFor()
    assert.equal(await page.locator('.cm-kinds button').nth(2).getAttribute('aria-pressed'), 'true')
    assert(feed.some(r => r.scope === 'saved' && r.kind === 'video'))
    await noOverflow(page)
    await page.close()
    console.log(locale, 'passed')
  }
  assert.deepEqual(writes, [])
  assert.deepEqual(errors, [])
} finally {
  await browser.close()
}
