// Browser regression against local Vite. All API requests and uploads are intercepted.
import { checkLookbook } from './check-lookbook.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'

const JSZip = createRequire(import.meta.url)('jszip')
const { chromium } = createRequire(import.meta.url)('playwright')
const origin = new URL(process.argv[2] || 'http://127.0.0.1:5173').origin
assert(['localhost', '127.0.0.1'].includes(new URL(origin).hostname))
const photo = readFileSync(new URL('../public/market/wig_tryon-cover-sm.webp', import.meta.url))
const series = process.argv.includes('--lookbook')
const form = origin + '/apps/t/wig_tryon'
const fixtures = {
  '/api/auth/me': { id: 'demo', name: 'Studio' },
  '/api/me/app-pins': { ids: [] },
  '/api/engine/models': { models: [] },
  '/api/engine/status': { online: true, has_api_key: true },
  '/api/me/credits': { available: 100, balance: 100, reserved: 0, mode: 'track' },
  '/api/skills': { list: [], items: [] },
}
const browser = await chromium.launch({ channel: process.env.CAPE_BROWSER || 'chrome' })
try {
  for (const [index, locale] of ['zh', 'en', 'ja', 'ko', 'de', 'es', 'fr', 'zh'].entries()) {
    const width = index === 0 || index === 1 ? 1410 : 390
    const page = await browser.newPage({ viewport: { width, height: 920 }, hasTouch: width < 600, serviceWorkers: 'block' })
    const errors = []
    const runs = []
    const quotes = []
    const gallery = {
      pose: [['upper80v2_P019_diag', '半身', 'Pose', 'hair', '斜侧', 0, 0]],
      real: [['SPR-0001', '春季', 'Outfit', 'linen', '', 640, 960]],
      scenes: [['room', '室内', 'Room', 'window', '', 960, 640, { t: 's:room.webp', u: 's:room.jpg' }]],
    }
    page.setDefaultTimeout(9_000)
    page.on('pageerror', err => errors.push(err.message))
    await page.addInitScript(lang => {
      localStorage.setItem('creator.token', 'fixture')
      localStorage.setItem('artoday.locale', lang)
    }, locale)
    await page.route('**/*', async route => {
      const req = route.request()
      const url = new URL(req.url())
      if (url.pathname.includes('/references/')) {
        if (url.pathname.endsWith('.json')) return route.fulfill({ json: gallery[url.pathname.split('/').pop().split('.')[0]] || [] })
        return route.fulfill({ body: photo, contentType: 'image/webp' })
      }
      if (url.origin !== origin) return route.abort()
      const path = url.pathname
      if (path.startsWith('/storage/')) return route.fulfill({ body: photo, contentType: 'image/webp' })
      if (!path.startsWith('/api/')) return route.continue()
      let data = fixtures[path] || []
      if (path === '/api/assets') data = { items: [], next_before_id: null }
      if (path === '/api/assets/upload') {
        const name = ['product.webp', 'back.webp', 'wig-crop.png', 'model.webp', 'outfit.webp', 'coat.webp', 'upper80v2_P019_diag', 'SPR-0001', 'room'].find(key => req.postDataBuffer().includes(key))
        assert(name)
        data = { id: name, name, type: 'image', url: '/storage/' + name, width: 480, height: 320 }
      }
      if (path === '/api/flow-runs' && req.method() === 'POST') {
        const body = req.postDataJSON()
        assert(body.app_id === 'market:wig_tryon' || (series && body.app_id === 'market:outfit_series'))
        const estimate = { items: 1, max_cost_usd: 0.12 * body.graph.nodes.length, total_usd: 0.1 * body.graph.nodes.length, minutes: 1, credits: 10 * body.graph.nodes.length }
        if (body.dry_run) {
          quotes.push(body)
          data = { estimate }
        } else {
          const id = 'run' + (runs.length + 1)
          const final = body.graph.nodes.map(n => ({ kind: 'image', url: '/storage/' + id + '-' + n.ref + '.webp', width: 768, height: 1024 }))
          const steps = body.graph.nodes.map((n, i) => ({ ...n, status: 'done', outputs: [final[i]] }))
          runs.push({ ...body, id, status: 'done', done_count: 1, failed_count: 0, item_count: 1, estimate,
            nodes: body.graph.nodes, items: [{ status: 'done', inputs: body.bindings, final, steps }] })
          data = { id, estimate }
        }
      }
      if (path.endsWith('/download')) {
        const zip = new JSZip()
        zip.file('01.webp', photo)
        zip.file('01-2.webp', photo)
        return route.fulfill({ body: await zip.generateAsync({ type: 'nodebuffer' }), contentType: 'application/zip' })
      }
      if (path.startsWith('/api/flow-runs/')) data = runs.find(r => path.endsWith('/' + r.id)) || []
      return route.fulfill({ json: { code: 0, data } })
    })
    const scene = key => page.locator('[data-scene="' + key + '"]')
    const submit = page.locator('.mk-control footer .mk-primary')
    const upload = (zone, name) => page.locator('[data-field="' + zone + '"] input[type=file]').first()
      .setInputFiles({ name, buffer: photo, mimeType: 'image/webp' })
    const capture = async key => {
      if (process.env.WIG_SHOTS) await page.screenshot({ path: process.env.WIG_SHOTS + '/' + locale + '-' + width + '-' + key + '.png' })
    }
    try {
      if (series) {
        await checkLookbook({ page, origin, locale, width, capture, quotes, runs, upload, submit })
        assert.deepEqual(errors, [])
        continue
      }
      if (index === 0) {
        await page.goto(origin + '/apps')
        const entry = page.getByText('假发穿戴', { exact: true }).first()
        await entry.waitFor()
        await entry.click()
        await page.waitForURL(/apps\/(t\/)?wig_tryon/)
      } else await page.goto(form)
      await scene('cafe').waitFor()
      await page.waitForFunction(lang => document.documentElement.lang.startsWith(lang), locale)
      assert.equal(await scene('street').getAttribute('aria-pressed'), 'true')
      const gaze = page.locator('[data-field="studioGaze"]')
      const choices = gaze.locator('label')
      assert.equal(await choices.count(), 3)
      assert(await gaze.locator('input').first().isChecked())
      await choices.last().click()
      assert(await gaze.locator('input').last().isChecked())
      assert.equal(await submit.isEnabled(), false)
      if (locale !== 'zh') assert(!(await page.locator('.mk-control footer').innerText()).includes('请添加'))
      await capture('intro')
      await upload('primary', 'product.webp')
      if (locale === 'zh') {
        await page.getByRole('button', { name: '裁出单款假发' }).click()
        await page.getByRole('button', { name: '右上', exact: true }).click()
        await page.getByRole('button', { name: '使用裁图', exact: true }).click()
        await page.getByRole('dialog').waitFor({ state: 'hidden' })
        await page.locator('[data-field="wardrobe"]').getByText('指定服装图').click()
        await upload('aux', 'outfit.webp')
      }
      await upload('model', 'model.webp')
      await page.locator('.mk-control footer .mk-primary:enabled').waitFor()
      const first = quotes.find(q => q.meta.phase === 'first')
      assert.equal(first.graph.nodes.length, 1)
      assert.match(first.graph.nodes[0].args.instruction, /daylight studio/)
      assert.equal(first.meta.input.studioGaze, 'direct')
      assert.match(first.graph.nodes[0].args.instruction, /meeting the lens directly/)
      await choices.first().click()
      await page.locator('.mk-control footer .mk-primary:enabled').waitFor()
      assert.equal(quotes.at(-1).meta.input.studioGaze, 'casual')
      await page.locator('.mk-control footer .text-mute').last().waitFor()
      assert(quotes.some(q => q.graph.nodes.length === 3))
      if (locale === 'zh') assert.equal(first.bindings.primary_1[0].url, '/storage/wig-crop.png')
      const shot = key => page.locator('[data-shot="' + key + '"]')
      const edit = (key, name) => shot(key).locator('[data-field="' + name + '"] textarea')
      const wardrobe = page.locator('[data-field="wardrobe"] label')
      await wardrobe.last().click()
      assert.equal(await submit.isEnabled(), false)
      const outfit = page.locator('[data-field="wigOutfit"]').first()
      await outfit.locator('select').selectOption({ index: 1 })
      const base = await outfit.locator('textarea').inputValue()
      assert(base && (locale === 'zh' || base !== '炭灰西装配白衬衫'))
      await edit('studio', 'wigPose').fill('Lean on the wall')
      await page.locator('.mk-control footer .mk-primary:enabled').waitFor()
      const direction = quotes.at(-1).graph.nodes[0].args.instruction
      assert(direction.includes(base) && direction.includes('Lean on the wall'))
      await edit('studio', 'wigPose').fill('')
      await shot('studio').locator('summary').click()
      await wardrobe.nth(locale === 'zh' ? 2 : 0).click()
      await page.locator('[data-add-idea]').click()
      for (const name of ['wigPose', 'wigOutfit', 'wigSetting']) assert(await edit('custom', name).inputValue())
      const reference = (key, role) => shot(key).locator('[data-field="' + role + '"] .mk-wig-source')
      if (locale === 'zh') {
        for (const [role, id] of [['wigPose', 'upper80v2_P019_diag'], ['wigOutfit', 'SPR-0001'], ['wigSetting', 'room']]) {
          const target = reference('custom', role)
          await target.locator('.mk-wig-library').click()
          const dialog = page.getByRole('dialog')
          await dialog.locator('.ref-card .ref-art[aria-label*="' + id + '"]').waitFor()
          await dialog.locator('.ref-card .ref-action').first().click()
          await target.locator('img').waitFor()
        }
        await capture('references')
      }
      await shot('custom').locator('[data-copy-shot]').click()
      if (locale === 'zh') {
        await reference('custom~2', 'wigPose').locator('.mk-wig-clear').click()
        assert.equal(await reference('custom', 'wigPose').locator('img').count(), 1)
        assert.equal(await reference('custom~2', 'wigPose').locator('img').count(), 0)
        await upload('wigOutfitcustom2', 'coat.webp')
        await page.locator('.mk-control footer .mk-primary:enabled').waitFor()
        const quote = quotes.findLast(q => q.graph.nodes.length === 5 && q.bindings.wigOutfitcustom2_1?.[0].url === '/storage/coat.webp')
        assert(quote)
        assert.deepEqual(quote.graph.nodes[3].args.market_refs.slice(3), ['wigSetting', 'wigPose', 'wigOutfit'])
        assert.deepEqual(quote.graph.nodes[4].args.market_refs.slice(3), ['wigSetting', 'wigOutfit'])
      }
      const original = await edit('custom', 'wigPose').inputValue()
      assert.equal(await edit('custom~2', 'wigPose').inputValue(), original)
      await edit('custom~2', 'wigPose').fill('Walk')
      assert.equal(await edit('custom', 'wigPose').inputValue(), original)
      await capture('looks')
      await shot('custom~2').locator('[data-remove-shot]').click()
      for (const name of ['wigSetting', 'wigPose', 'wigOutfit']) {
        if (locale === 'zh') await reference('custom', name).locator('.mk-wig-clear').click()
        await edit('custom', name).fill('')
      }
      assert.equal(await submit.isEnabled(), false)
      await page.locator('[data-field="scenes"] details[open] textarea').last().fill('Under a skylight')
      await page.locator('[data-field="proofFirst"] button').first().click()
      await page.locator('.mk-control footer .mk-primary:enabled').waitFor()
      assert.equal(quotes.at(-1).graph.nodes.length, 4)
      await scene('custom').scrollIntoViewIfNeeded()
      await capture('scenes')
      const panel = page.locator('.mk-scroll').first()
      assert(await panel.evaluate(p => p.scrollWidth <= p.clientWidth + 2), locale + ' horizontal overflow')
      const text = await panel.innerText()
      if (locale !== 'zh' && locale !== 'ja') assert(!/[\u4e00-\u9fff]/.test(text), text)
      if (locale === 'zh') {
        await scene('custom').click()
        for (const key of ['cafe', 'street', 'home', 'evening']) await scene(key).click()
        const notes = page.locator('[data-field="scenes"] .mk-wig-note summary')
        assert.match(await notes.nth(0).innerText(), /低头翻书/)
        assert.match(await notes.nth(1).innerText(), /桌灯/)
        await notes.nth(1).click()
        await edit('evening', 'sceneNotes').fill('木桌')
        await capture('home-evening')
        await page.locator('[data-field="proofFirst"] button').first().click()
        await submit.click()
        await page.waitForURL(/proof=run1/)
        await page.locator('.mk-proof').waitFor()
        await page.reload()
        await page.locator('.mk-proof').waitFor()
        assert.equal(runs.length, 1)
        await capture('proof')
        await page.locator('.mk-proof').getByRole('button', { name: '图片对比' }).click()
        await page.getByRole('dialog').locator('select').first().selectOption('2')
        await page.getByRole('button', { name: '并排查看' }).click()
        await page.keyboard.press('Escape')
        await submit.click()
        await page.waitForURL(/run=run2/)
        const nodes = runs[1].graph.nodes
        assert.equal(nodes.length, 2)
        assert.match(nodes[0].args.instruction, /paperback/)
        assert.doesNotMatch(nodes[0].args.instruction, /木桌/)
        assert.match(nodes[1].args.instruction, /amber table lamp/)
        assert.match(nodes[1].args.instruction, /木桌/)
        assert(nodes.every(n => n.inputs[0].from === 'slot:anchor_1'))
        assert.equal(runs[1].bindings.anchor_1[0].url, runs[0].items[0].final[0].url)
        await page.goto(form + '?run=run2&view=gallery')
        const retry = page.locator('a[href*="frame=screen3"]').first()
        await retry.waitFor()
        await capture('gallery')
        const pending = page.waitForEvent('download')
        await page.getByRole('button', { name: '下载整组原图' }).click()
        const zip = await JSZip.loadAsync(readFileSync(await (await pending).path()))
        assert.deepEqual(Object.keys(zip.files).sort(), ['00-studio.webp', '01-2.webp', '01.webp'])
        await retry.click()
        await page.locator('.mk-proof').waitFor()
        await submit.click()
        await page.waitForURL(/run=run3/)
        assert.equal(runs[2].graph.nodes.length, 1)
        assert.equal(runs[2].graph.nodes[0].name, nodes[1].name)
        assert.equal(runs[2].graph.nodes[0].args.instruction, nodes[1].args.instruction)
        assert.deepEqual(runs[2].bindings.anchor_1, runs[1].bindings.anchor_1)
        // Reuse the old first-stage settings with today's template, with no auto-submit.
        runs[0].graph.nodes[0].args.instruction = 'Old catalog instruction'
        const count = quotes.length
        await page.goto(form + '?reuse=run1')
        await page.locator('.mk-control footer .mk-primary:enabled').waitFor()
        const reused = quotes.slice(count).find(q => q.meta.phase === 'first')
        assert.deepEqual(reused.meta.input.scenes, ['home', 'evening'])
        assert.equal(reused.bindings.aux_1[0].url, '/storage/outfit.webp')
        assert.equal(reused.bindings.anchor_1, undefined)
        assert.match(reused.graph.nodes[0].args.instruction, /daylight studio/)
        assert.match(reused.graph.nodes[0].args.instruction, /neck accessory/)
        assert.equal(runs.length, 3)
      }
      assert.deepEqual(errors, [])
      console.log(locale, width, quotes.length, 'quotes,', runs.length, 'mock runs')
    } catch (e) {
      await capture('failure')
      console.error(locale, page.url(), errors, (await page.locator('body').innerText()).slice(-550))
      throw e
    } finally {
      await page.close()
    }
  }
} finally {
  await browser.close()
}
