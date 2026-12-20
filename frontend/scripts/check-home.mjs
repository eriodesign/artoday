// Standalone browser regression with local assets and intercepted API calls. No model charges.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const { chromium } = createRequire(import.meta.url)('playwright')
const origin = new URL(process.argv[2] || 'http://127.0.0.1:5173').origin
assert(['127.0.0.1', 'localhost'].includes(new URL(origin).hostname))
const out = process.env.HOME_OUTPUT
if (out) mkdirSync(out, { recursive: true })
const image = '/market/single-cover-sm.webp'
const file = fileURLToPath(new URL('../public' + image, import.meta.url))
const project = { id: 'homeTest', name: '商品精修', user_id: 'demo' }
const base = '/api/projects/' + project.id
const skill = { id: 'skill1', scope: 'user', slug: 'sample', name: '商品精修测试', category: 'ecommerce', description: '精修商品',
  enabled: true, global_enabled: true, triggers: [], examples: [], config: {}, trigger_mode: 'manual' }
const prompt = { id: 'sample', title: '自然光', zh_text: '柔和的晨光', en_text: 'Soft morning light', tags: [], category: '摄影' }
const fixtures = {
  '/api/prompts/system': [prompt],
  '/api/prompts/system/sample': prompt,
  '/api/auth/me': { id: 'demo', name: 'Studio' },
  [base]: project,
  [base + '/canvas']: { id: 'board', project_id: project.id, canvas_json: { schema: 'creator.board', version: 1, elements: [], chat: [] } },
  '/api/engine/status': { online: true, has_api_key: true },
  '/api/me/credits': { available: 100, balance: 100, reserved: 0, mode: 'track' },
  '/api/talents': [{ id: 'talent1', source: 'ai', status: 'active', name: 'Amara', views: { front: '/examples/amara-front.jpg' }, cover_url: '/examples/amara-front.jpg' }],
  '/api/assets': { items: [], next_before_id: null },
  '/api/assets/upload': { id: 'art', url: image, width: 450, height: 300 },
  '/api/skills': { items: [skill] },
  '/api/media-tools': { items: [] },
}
const browser = await chromium.launch({ channel: process.env.CAPE_BROWSER || 'chrome' })
try {
  for (const mobile of [false, true]) {
    const page = await browser.newPage({ viewport: mobile ? { width: 390, height: 844 } : { width: 1380, height: 940 },
      hasTouch: mobile, isMobile: mobile, serviceWorkers: 'block' })
    page.setDefaultTimeout(6500)
    const errors = []
    const streams = []
    let pins = []
    let rejectImport = false
    let release
    const planning = new Promise(resolve => { release = resolve })
    const args = { prompt: '人物全身', reference_images: ['图1'], aspect_ratio: '3:4', resolution: '2K' }
    let savedBoard
    let creates = 0
    let uploadFails = false
    page.on('pageerror', e => errors.push(e.message))
    await page.route('**/*', async route => {
      const req = route.request()
      const url = new URL(req.url())
      const path = url.pathname
      if (url.origin !== origin) return route.abort()
      if (!path.startsWith('/api/')) return route.continue()
      let data = fixtures[path] ?? []
      if (path === '/api/me/app-pins') {
        if (req.method() === 'PUT') {
          const { id, pinned } = req.postDataJSON()
          if (rejectImport && id === 'single') return route.fulfill({ json: { code: 0, data: { pinned: false } } })
          pins = pins.filter(key => key !== id)
          if (pinned) pins.unshift(id)
          data = { pinned }
        } else data = { ids: pins }
      }
      if (path === base + '/canvas/save') savedBoard = req.postDataJSON().canvas_json
      if (path === base + '/canvas' && savedBoard) data = { ...fixtures[path], canvas_json: savedBoard }
      if (path === '/api/projects' && req.method() === 'POST') {
        savedBoard = null
        creates++
        data = project
      }
      if (path === '/api/assets/upload' && uploadFails) return route.fulfill({ status: 400, json: { code: 400, message: 'upload_error' } })
      if (path === '/api/agent/stream') {
        streams.push(req.postDataJSON())
        if (!mobile && streams.length === 1) {
          await planning
          const events = [
            { type: 'CUSTOM', name: 'skills', value: { items: [{ ...skill, reason: 'selected' }] } },
            { type: 'CONFIRMATION_REQUIRED', toolCallId: 'confirm-test', toolName: 'generate_image',
              title: '生成图像', description: '人物全身', continuation: 'fixture', args },
            { type: 'RUN_FINISHED' },
          ]
          return route.fulfill({ contentType: 'text/event-stream', body: events.map(ev => 'data: ' + JSON.stringify(ev) + '\n\n').join('') })
        }
        return route.fulfill({ contentType: 'text/event-stream', body: 'data: {"type":"RUN_FINISHED"}\n\n' })
      }
      return route.fulfill({ json: { code: 0, message: 'ok', data } })
    })
    await page.addInitScript(mobile => {
      localStorage.setItem('creator.token', 'fixture')
      localStorage.setItem('creator.theme', mobile ? 'dark' : 'light')
      localStorage.setItem('artoday.locale', 'zh')
    }, mobile)
    const one = sel => page.locator(sel).first()
    const snap = async label => {
      if (out) await page.screenshot({ path: join(out, (mobile ? 'phone-' : 'wide-') + label + '.png') })
    }
    const layout = async () => {
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
    }
    const home = async () => {
      await page.goto(origin)
      await one('.home-composer').waitFor()
    }
    const addSkill = async () => {
      await page.getByTestId('skill-picker-trigger').first().click()
      await one('[role=dialog]').getByText(skill.name, { exact: true }).first().click()
      await one('[role=dialog] button[aria-pressed=true]').waitFor()
      await snap('skill')
      await page.getByTestId('skill-picker-done').click()
      await one('[data-skill]').waitFor()
    }
    const attach = async () => {
      await one('.home-composer input[type=file]').setInputFiles(file)
      await one('[data-refs] img').waitFor()
      await one('[data-refs] .animate-spin').waitFor({ state: 'hidden' })
    }
    const controls = (scope, id) => one(scope + ' .app-actions:has([data-' + (mobile ? 'app-more' : 'pin') + '="' + id + '"])')
    const checkHidden = async bar => {
      await bar.waitFor()
      if (mobile) {
        assert.equal(await bar.locator('[data-pin], [data-save]').count(), 0)
        assert.equal(await bar.locator('[data-app-more]').count(), 1)
      } else {
        await page.mouse.move(2, 2)
        await page.waitForFunction(el => getComputedStyle(el).opacity === '0', await bar.elementHandle())
        assert.equal(await bar.evaluate(el => getComputedStyle(el).pointerEvents), 'none')
      }
    }
    const act = async (scope, id, action = 'pin', shot) => {
      const bar = controls(scope, id)
      await checkHidden(bar)
      if (mobile) {
        await bar.locator('button').tap()
        const item = one('[role=menu] [data-' + action + '="' + id + '"]')
        await item.waitFor()
        if (shot) await snap(shot)
        await item.tap()
        await one('[role=menu]').waitFor({ state: 'hidden' })
      } else {
        await bar.locator('xpath=ancestor::*[@data-app-card][1]').hover()
        await page.waitForFunction(el => getComputedStyle(el).opacity === '1', await bar.elementHandle())
        if (shot) await snap(shot)
        await bar.locator('[data-' + action + ']').click()
      }
    }
    const submit = one('.home-composer [data-submit]')
    const trigger = one('.menu > a[href="/apps"]')
    const flyout = one('.app-pin-flyout')
    try {
      await home()
      const starter = controls('.home-starters', 'clone_detail')
      await checkHidden(starter)
      const hot = await page.locator('[data-starter]').evaluateAll(els => els.map(el => el.dataset.starter))
      assert.equal(hot.length, 8)
      assert.deepEqual(hot.slice(0, 4), ['text_to_image','single','extreme_detail','clone_detail'])
      await layout()
      await page.evaluate(() => document.fonts.ready)
      await snap('home')
      if (!mobile) {
        await trigger.hover()
        assert.equal(await flyout.count(), 0)
      }
      await act('.home-starters', 'clone_detail')
      await one('.pin-grid a[href="/apps/clone_detail"]').waitFor()
      await checkHidden(starter)
      await page.reload()
      await one('.pin-grid a[href="/apps/clone_detail"]').waitFor()
      if (mobile) {
        await one('.nav-trigger').tap()
        await one('.pin-expand').tap()
        await one('.menu .pin-list a').waitFor()
        await snap('drawer')
        await one('.menu .pin-list a').tap()
      } else {
        await trigger.hover()
        await flyout.waitFor()
        await one('.app-pin-flyout a').hover()
        await page.waitForTimeout(300)
        await snap('flyout')
        await page.mouse.move(800, 100)
        await flyout.waitFor({ state: 'hidden' })
        for (let i = 0; i < 3; i++) {
          await trigger.focus()
          await trigger.press('ArrowRight')
          await one('.app-pin-flyout a:focus').waitFor()
          if (i === 2) break
          await page.keyboard.press('Escape')
          await flyout.waitFor({ state: 'hidden' })
        }
        await page.keyboard.press('Enter')
      }
      await page.waitForURL('**/apps/clone_detail')
      await page.goto(origin + '/apps')
      await act('.pin-grid', 'clone_detail')
      await one('.pinned-apps').waitFor({ state: 'hidden' })
      assert.deepEqual(pins, [])
      if (!mobile) {
        await trigger.hover()
        assert.equal(await flyout.count(), 0)
      }
      const shelf = '.catalog'
      const bar = controls(shelf, 'text_to_image')
      await checkHidden(bar)
      if (!mobile) {
        await bar.locator('..').locator('.market-canvas').focus()
        await page.keyboard.press('Tab')
        assert(await bar.locator('[data-pin]').evaluate(el => el.matches(':focus-visible')))
        await page.waitForFunction(el => getComputedStyle(el).opacity === '1', await bar.elementHandle())
        await page.mouse.click(2, 2)
      }
      assert.equal(await page.locator('[data-save]').count(), 0)
      await act(shelf, 'text_to_image', 'pin', 'actions')
      await one('.pin-grid a[href="/apps/text_to_image"]').waitFor()
      await checkHidden(bar)
      await page.evaluate(() => {
        localStorage.setItem('creator.market.favorites.demo', JSON.stringify(['single', 'single', 'text_to_image']))
        localStorage.setItem('creator.market.favorites.other', '["sku"]')
      })
      const legacy = (account = 'demo') => page.evaluate(k => localStorage.getItem('creator.market.favorites.' + k), account)
      rejectImport = true
      await page.goto(origin + '/apps?tab=saved')
      await controls(shelf, 'text_to_image').waitFor()
      assert.deepEqual(pins, ['text_to_image'])
      assert(JSON.parse(await legacy()).includes('single'))
      rejectImport = false
      await page.reload()
      await controls(shelf, 'single').waitFor()
      await page.goto(origin + '/apps?tab=pinned')
      await controls(shelf, 'single').waitFor()
      assert.deepEqual(pins, ['single', 'text_to_image'])
      assert.equal(await legacy(), null)
      assert.equal(await legacy('other'), '["sku"]')
      await act(shelf, 'single')
      await controls(shelf, 'single').waitFor({ state: 'hidden' })
      await act(shelf, 'text_to_image')
      await one('.empty p').filter({ hasText: '图钉' }).waitFor()
      await page.goto(origin + '/apps')
      await controls('.edit-options', '/apps/edit/ghost').scrollIntoViewIfNeeded()
      await snap('editors')
      await act('.edit-options', '/apps/edit/ghost', 'pin', 'edit-actions')
      await one('.pin-grid a[href="/apps/edit/ghost"]').waitFor()
      await act('[data-app-card]', 'video:ugc')
      await one('.pin-grid [data-pin-video]').click()
      await one('[role=dialog] input').waitFor()
      await page.keyboard.press('Escape')
      await layout()
      await snap('apps')
      await home()
      assert.equal(await submit.innerText(), '新建画布')
      await one('.home-composer [title="提示词库"]').click()
      await one('[data-prompt-tab=mine]').waitFor()
      await snap('prompts')
      await layout()
      await page.getByText('浏览系统提示词', { exact: true }).click()
      await one('[data-prompt-tab=system][aria-pressed=true]').waitFor()
      await one('.ps-card button[aria-label="收藏 自然光"]').click()
      await one('[data-prompt-tab=saved]').click()
      await one('[data-prompt-tab=saved][aria-pressed=true]').waitFor()
      await one('.ps-card button[aria-pressed=true]').waitFor()
      await one('[aria-label="提示词语言"]').click()
      await page.getByRole('option', { name: 'English' }).click()
      await one('.ps-card .ps-open').click()
      await one('[data-prompt-tab=saved]').waitFor({ state: 'hidden' })
      assert.equal(await one('.home-composer textarea').inputValue(), prompt.en_text)
      await one('.home-composer textarea').fill('')
      await one('[data-prompt-tab=mine]').waitFor({ state: 'hidden' })
      await addSkill()
      assert.equal(await submit.innerText(), '带入画布')
      await attach()
      assert.equal(await submit.innerText(), '按技能创作')
      await one('.ref-thumb').click()
      await one('[role=dialog] img').waitFor()
      await page.keyboard.press('Escape')
      await one('[role=dialog]').waitFor({ state: 'hidden' })
      await snap('ready')
      await layout()
      const post = page.waitForRequest('**/api/agent/stream', { timeout: 8500 })
      await submit.click()
      await post
      if (!mobile) {
        await one('[data-board-activity]').waitFor()
        await snap('planning')
        release()
      }
      await page.waitForTimeout(600)
      await snap('chat')
      assert.equal(creates, 1)
      assert.equal(streams.length, 1)
      assert.deepEqual(streams[0].skill_ids, [skill.id])
      assert.equal(streams[0].references.length, 1)
      assert.equal(streams[0].references[0].url, image)
      assert(JSON.stringify(streams[0].messages).includes('请按所选技能'))
      await page.getByText(skill.name, { exact: false }).first().waitFor()
      await layout()
      if (!mobile) {
        await page.evaluate(() => {
          const original = window.fetch.bind(window)
          window.fetch = (url, opts) => {
            if (!String(url).endsWith('/agent/tool/execute')) return original(url, opts)
            return Promise.resolve(new Response(new ReadableStream({ start(ctrl) {
              window.eventSink = ev => ev
                ? ctrl.enqueue(new TextEncoder().encode('data: ' + JSON.stringify(ev) + '\n\n')) : ctrl.close()
            } }), { headers: { 'Content-Type': 'text/event-stream' } }))
          }
        })
        await page.getByRole('button', { name: /确认运行/ }).first().click()
        await page.waitForFunction(() => !!window.eventSink)
        const send = events => page.evaluate(batch => batch.forEach(window.eventSink), events)
        const call = { toolCallId: 'generated1', toolName: 'generate_image' }
        await send([{ ...call, type: 'TOOL_CALL_START' }, { ...call, type: 'TOOL_CALL_ARGS', delta: JSON.stringify(args) },
          { ...call, type: 'TOOL_CALL_PROGRESS', statusText: '生成中 35%', percent: 60 }])
        const pending = one('.generation-loading[aria-label*="35%"]')
        await pending.waitFor()
        assert.equal(((await pending.innerText()).match(/%/g) ?? []).length, 1)
        assert(!(await page.locator('body').innerText()).includes('60%'))
        await one('[data-board-activity]').filter({ hasText: '35%' }).waitFor()
        await snap('progress')
        const persisted = page.waitForResponse(r => r.url().endsWith('/canvas/save') &&
          r.request().postDataJSON()?.canvas_json?.chat?.some(m => m.parts.some(p => p.type === 'tool' && p.status === 'error')))
        await send([{ ...call, type: 'TOOL_CALL_RESULT', error: '模型执行失败' }, { ...call, type: 'TOOL_CALL_END' },
          { type: 'RUN_FINISHED' }, null])
        await one('[data-replan-skill]').waitFor()
        await one('[data-board-activity]').waitFor({ state: 'hidden' })
        await snap('recovery')
        await persisted
        // Match a saved failure from before the fix, then reopen the project.
        const failed = savedBoard.chat.flatMap(m => m.parts).find(p => p.type === 'tool' && p.status === 'error')
        assert.equal(failed.progress, 0)
        assert.equal(failed.statusText, undefined)
        Object.assign(failed, { progress: 100, statusText: '生成中 35%' })
        await page.reload()
        await one('[data-replan-skill]').waitFor()
        assert.equal(await page.locator('[data-board-activity]').count(), 0)
        assert(!(await page.locator('body').innerText()).includes('35%'))
        const retry = page.waitForRequest('**/api/agent/stream')
        await one('[data-replan-skill]').click()
        const replay = (await retry).postDataJSON()
        assert.deepEqual(replay.skill_ids, [skill.id])
        assert.equal(replay.control_mode, 'confirm')
        assert.equal(replay.references[0].url, image)
      }
      await home()
      await one('.compose-recent button').waitFor()
      await snap('recent')
      await one('.compose-recent button').click()
      await one('[data-skill]').waitFor()
      assert.equal(await one('.ref-thumb').count(), 0)
      await home()
      await addSkill()
      await submit.click()
      await page.waitForURL('**/projects/homeTest')
      await page.getByText(skill.name, { exact: false }).first().waitFor()
      assert.equal(streams.length, mobile ? 1 : 2)
      await home()
      await attach()
      assert.equal(await submit.innerText(), '导入画布')
      await submit.click()
      await page.waitForURL('**/projects/homeTest')
      await page.waitForTimeout(900)
      assert.equal(streams.length, mobile ? 1 : 2)
      await home()
      await addSkill()
      await attach()
      await page.locator('.compose-modes button').nth(1).click()
      const area = one('.home-composer textarea')
      await area.fill('让 Amara 拿着这款耳机')
      await one('[data-refs] img[src*="amara"]').waitFor()
      await snap('image')
      await layout()
      const direct = page.waitForRequest('**/api/agent/stream')
      await area.press('Enter')
      const body = (await direct).postDataJSON()
      assert.deepEqual(body.skill_ids, [skill.id])
      assert.equal(body.mode_hint, 'image')
      assert.equal(body.references.length, 2)
      assert.equal(body.references[0].url, image)
      assert.equal(body.references[1].role, 'character')
      assert(JSON.stringify(body.messages).includes('让 Amara 拿着这款耳机'))
      assert(!JSON.stringify(body.messages).includes('请按所选技能'))
      await home()
      await page.locator('.compose-modes button').nth(2).click()
      await area.fill('镜头向右移动')
      await area.press('Shift+Enter')
      await snap('video')
      await layout()
      assert.equal(creates, 4)
      await addSkill()
      await attach()
      const video = page.waitForRequest('**/api/agent/stream')
      await submit.click()
      const clip = (await video).postDataJSON()
      assert.equal(clip.mode_hint, 'video')
      assert.deepEqual(clip.skill_ids, [skill.id])
      assert.equal(clip.references[0].url, image)
      await home()
      uploadFails = true
      await attach()
      assert(await submit.isDisabled())
      await one('.home-composer textarea').press('Enter')
      assert.equal(creates, 5)
      if (mobile) {
        for (const [width, locale] of [[320, 'zh'], [375, 'en'], [430, 'ja'], [768, 'de']]) {
          await page.setViewportSize({ width, height: 844 })
          await page.addInitScript(lang => localStorage.setItem('artoday.locale', lang), locale)
          await home()
          await one('.pin-grid').waitFor()
          await page.locator('.compose-modes button').nth(1).click()
          await page.evaluate(() => document.fonts.ready)
          await layout()
          await snap('width-' + width)
          if (width === 768) {
            await one('.pin-expand').tap()
            await flyout.waitFor()
            await one('.app-pin-flyout a').tap()
            await page.waitForURL('**/apps/edit/ghost')
            await home()
          }
          await page.locator('.compose-modes button').nth(2).click()
          await layout()
        }
      }
      assert.deepEqual(errors, [])
      console.log(mobile ? 'phone' : 'desktop', 'OK', { hot, pins, creates, streams: streams.length })
    } catch (err) {
      console.error(err.message)
      console.log(page.url(), errors, streams.length, (await page.locator('body').innerText()).slice(0, 250))
      await snap('failed')
      throw err
    } finally { release(); await page.close() }
  }
} finally { await browser.close() }
