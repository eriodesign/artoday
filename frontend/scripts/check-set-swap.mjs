// Run against local Vite with Playwright. Uploads, quotes and submits stay in the browser.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'

const { chromium } = createRequire(import.meta.url)('playwright')
const origin = new URL(process.argv[2] || 'http://127.0.0.1:5173').origin
assert(['localhost', '127.0.0.1'].includes(new URL(origin).hostname))
const photo = readFileSync(new URL('../public/examples/amara-front.jpg', import.meta.url))
const front = 'https://cdn.example.com/storage/generated/fixture-front.jpg'
const original = '/storage/private/talents/demo/front.jpg?sig=fixture'
const model = { id: 'demo', name: 'Demo', source: 'real', status: 'active', consent_state: 'valid', views: { front }, cover_url: original, cover_display_url: front }
const fixtures = {
  '/api/auth/me': { id: 'demo', name: 'Studio' },
  '/api/me/app-pins': { ids: [] },
  '/api/engine/models': { models: [] },
  '/api/engine/status': { online: true, has_api_key: true },
  '/api/me/credits': { available: 100, balance: 100, reserved: 0, mode: 'track' },
  '/api/skills': { list: [], items: [] },
  '/api/talents': [model, { ...model, id: 'draft', views: {}, cover_url: '' }],
}
const browser = await chromium.launch({ channel: process.env.CAPE_BROWSER || 'chrome' })
try {
  for (const width of [1321, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 880 }, hasTouch: width < 600, serviceWorkers: 'block' })
    const quotes = []
    const requestedPhotos = []
    const submits = []
    const errors = []
    let delayQuote = false
    page.setDefaultTimeout(12_000)
    page.on('pageerror', err => errors.push(err.message))
    await page.addInitScript(() => {
      localStorage.setItem('creator.token', 'fixture')
      localStorage.setItem('artoday.locale', 'zh')
    })
    await page.route('**/*', async route => {
      const req = route.request()
      const url = new URL(req.url())
      if (url.pathname.startsWith('/storage/private/talents/') || url.hostname === 'cdn.example.com') {
        requestedPhotos.push(url.href)
        return route.fulfill({ body: photo, contentType: 'image/jpeg' })
      }
      if (url.origin !== origin) return route.abort()
      const path = url.pathname
      if (path.startsWith('/storage/')) return route.fulfill({ body: photo, contentType: 'image/jpeg' })
      if (!path.startsWith('/api/')) return route.continue()
      let data = fixtures[path] || []
      if (path === '/api/assets/upload') {
        const first = req.postDataBuffer().includes('first.jpg')
        if (first) await new Promise(resolve => setTimeout(resolve, 250))
        data = { url: first ? '/storage/first.jpg' : '/storage/second.jpg', width: 480, height: 640 }
      }
      if (path === '/api/flow-runs' && req.method() === 'POST') {
        const body = req.postDataJSON()
        if (!body.dry_run) {
          submits.push(body)
          return route.fulfill({ status: 422, json: { code: 422, message: '测试已拦截提交' } })
        }
        quotes.push(body)
        if (delayQuote) {
          delayQuote = false
          await new Promise(resolve => setTimeout(resolve, 21_000))
        }
        data = quotes.length === 1 ? {} : {
          estimate: { items: body.bindings.photo.length, total_usd: 0.12, max_cost_usd: 0.24, minutes: 2, credits: 12 },
        }
      }
      return route.fulfill({ json: { code: 0, data } })
    })
    const url = origin + '/apps/set-model-swap/run?talent=demo'
    const mode = name => page.getByRole('radio', { name, exact: true })
    const upload = () => page.locator('input[type=file]').first().setInputFiles(
      ['first.jpg', 'second.jpg'].map(name => ({ name, buffer: photo, mimeType: 'image/jpeg' })),
    )
    try {
      await page.goto(url)
      await mode('组图换模特').waitFor()
      await upload()
      await page.getByText('估价失败', { exact: true }).waitFor()
      assert.equal(await page.getByRole('button', { name: /开始换模特/ }).isEnabled(), false)
      await page.getByRole('button', { name: '重新估价' }).click()
      await page.getByRole('button', { name: /开始换模特/, disabled: false }).waitFor()
      assert.equal(quotes.at(-1).meta.set_qa, true)
      assert.deepEqual(quotes.at(-1).bindings.photo.map(p => p.label), ['first.jpg', 'second.jpg'])
      assert(quotes.at(-1).graph.nodes.find(n => n.ref === 'n4').inputs.some(i => i.pick === 'text' && i.from === 'node:t1'))
      await mode('假发试戴').click()
      const start = page.getByRole('button', { name: /开始试戴/, disabled: false })
      await start.waitFor()
      assert.equal(new URL(page.url()).searchParams.get('talent'), 'demo')
      assert.equal(new URL(page.url()).searchParams.get('mode'), 'wig')
      assert.equal(await page.getByText('锁定内容', { exact: true }).count(), 0)
      assert(requestedPhotos.some(src => src.split('?')[0] === front))
      assert(!requestedPhotos.some(src => src.includes('/storage/private/talents/')))
      const quote = quotes.at(-1)
      assert.equal(quote.meta.mode, 'wig')
      assert.equal(quote.meta.set_qa, false)
      assert.equal(quote.graph.nodes[0].args.talent_id, 'demo')
      assert.equal(quote.bindings.photo.length, 2)
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
      if (process.env.SWAP_SCREENSHOTS) await page.screenshot({ path: process.env.SWAP_SCREENSHOTS + '/swap-' + width + '.png', fullPage: true })
      await start.click()
      await page.getByText('测试已拦截提交').first().waitFor()
      assert.equal(submits.length, 1)
      for (const key of ['meta', 'graph', 'bindings']) assert.deepEqual(submits[0][key], quote[key])
      await mode('组图换模特').click()
      await page.getByRole('button', { name: /开始换模特/, disabled: false }).waitFor()
      const count = quotes.length
      await page.goto(url.replace('demo', 'draft') + '&mode=wig')
      await page.getByText('请先设置正面基准', { exact: true }).waitFor()
      assert.equal(await page.getByRole('link', { name: '设置正面基准' }).getAttribute('href'), '/talents/draft')
      assert.equal(quotes.length, count)
      if (width > 600) {
        await page.goto(url + '&mode=wig')
        await mode('假发试戴').waitFor()
        delayQuote = true
        await upload()
        await page.getByText('估价超时，请重试', { exact: true }).waitFor({ timeout: 25_000 })
        await page.getByRole('button', { name: '重新估价' }).click()
        await start.waitFor()
        assert.equal(quotes.length, count + 2)
      }
      assert.deepEqual(errors, [])
      console.log(width, 'swap, retry, try-on, preview, submit and missing front passed')
    } catch (err) {
      console.error(errors, await page.locator('body').innerText().then(t => t.slice(-600)))
      throw err
    } finally {
      await page.close()
    }
  }
} finally {
  await browser.close()
}
