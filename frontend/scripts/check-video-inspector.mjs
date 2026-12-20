// Start Vite, then run node scripts/check-video-inspector.mjs http://127.0.0.1:5173
// Requires Playwright + Chrome and FFmpeg. All API calls (including uploads) stay in this browser.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'

const { chromium } = createRequire(import.meta.url)('playwright')
const origin = new URL(process.argv[2] || 'http://127.0.0.1:5173')
assert(['127.0.0.1', 'localhost'].includes(origin.hostname))

const video = execFileSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=96x160:rate=15',
  '-f', 'lavfi', '-i', 'sine=frequency=440', '-t', '12', '-c:v', 'libx264', '-c:a', 'aac', '-movflags', 'frag_keyframe+empty_moov', '-f', 'mp4', '-'])
const elements = ['介绍', '侧面', '特写'].map((name, i) => ({
  kind: 'video', id: 'v' + i, x: -450, y: i * 180, w: 96, h: 160, duration: 12, url: '/test.mp4', name,
}))
elements.push({
  kind: 'op', id: 'cut', tool: 'concat_video', status: 'idle', args: { fps: 60 }, x: 0, y: 0, w: 300, h: 90,
  outputIds: [], inputs: elements.slice(0, 2).map(e => ({ port: 'clips', elementId: e.id, edit: { sourceEnd: 5 } })),
})
const data = {
  '/api/auth/me': { id: 'tester', name: 'Studio' },
  '/api/engine/models': { models: [{ code: 'kling-video', id: 'kling-video', modality: 'video', is_default: true }] },
  '/api/engine/status': { online: true, has_api_key: true },
  '/api/me/app-pins': { ids: [] },
  '/api/me/credits': { available: 100, balance: 100, reserved: 0, mode: 'track' },
  '/api/projects/inspector': { id: 'inspector', user_id: 'tester', name: 'Film' },
  '/api/projects/inspector/canvas': { id: 'board', project_id: 'inspector', canvas_json: { schema: 'creator.board', version: 1, elements, chat: [] } },
  '/api/assets': { items: [] },
  '/api/assets/upload': { id: 'uploaded', url: '/test.mp4', width: 96, height: 160 },
  '/api/skills': { items: [], list: [] },
}
const browser = await chromium.launch({ channel: process.env.CAPE_BROWSER || 'chrome' })
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' })
  page.setDefaultTimeout(10000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.route('**/*', route => {
    const url = new URL(route.request().url())
    if (url.origin !== origin.origin) return route.abort()
    if (url.pathname === '/test.mp4') return route.fulfill({ body: video, contentType: 'video/mp4' })
    if (!url.pathname.startsWith('/api/')) return route.continue()
    return route.fulfill({ json: { code: 0, message: 'ok', data: data[url.pathname] ?? [] } })
  })
  await page.addInitScript(() => {
    performance.setResourceTimingBufferSize(4096)
    localStorage.setItem('creator.token', 'fixture')
    localStorage.setItem('artoday.locale', 'zh')
  })
  await page.goto(new URL('/projects/inspector?video=timeline&timeline=cut', origin).href)
  const inspector = page.locator('.cut-inspector')
  const byName = (name, role = 'button') => inspector.getByRole(role, { name, exact: true })
  const node = (id = 'cut') => page.evaluate(async key => {
    // Import the same module instance as the editor, including Vite's HMR timestamp.
    const src = performance.getEntriesByType('resource').find(e => new URL(e.name).pathname === '/src/stores/board.ts')
    const { useBoardStore } = await import(src?.name ?? '/src/stores/board.ts')
    return useBoardStore.getState().get(key)
  }, id)
  const input = async (i = 0) => (await node()).inputs[i]
  async function set(name, value) {
    const field = inspector.getByLabel(name, { exact: true })
    await field.fill(value)
    await page.keyboard.press('Tab')
  }
  async function select(name, option) {
    await byName(name, 'combobox').click()
    await page.getByRole('option', { name: option, exact: true }).click()
  }

  // Opening a portalled list after a text input had focus used to recurse between two Radix focus scopes.
  await set('裁掉开头', '1')
  await select('播放速度', '1.5×')
  await byName('播放速度', 'combobox').click()
  await page.getByRole('option').first().waitFor()
  await page.keyboard.press('Escape')
  await page.getByRole('option').first().waitFor({ state: 'hidden' })
  assert(await inspector.isVisible())
  await byName('暖色').click()
  await select('镜头运动', '缓慢推近')
  await select('镜头运动', '自定义运镜')
  await set('水平移动', '2.5')
  assert.equal((await input()).edit.camera.pan[0], .025)
  await select('镜头运动', '关键帧运镜')
  await set('结束', '.5')
  await byName('添加运镜').click()
  const { camera, trimIn, rate, look } = (await input()).edit
  assert.deepEqual([trimIn, rate, look, camera.moves[1].from], [1, 1.5, 'warm', 30])
  await byName('删除运镜').last().click()
  assert.equal((await input()).edit.camera.moves.length, 1)

  await byName('音频', 'tab').click()
  await set('音量', '42')
  await set('淡入淡出', '.7')
  assert.equal((await input()).edit.gain, .42)
  assert.equal((await input()).edit.fade, .7)
  await byName('字幕', 'tab').click()
  await set('字幕', '字幕测试')
  await select('字幕样式', '关键词高亮')
  assert.equal((await node()).args.caption_style, 'highlight')
  const download = page.waitForEvent('download')
  await byName('导出字幕 · SRT').click()
  assert.match(readFileSync(await (await download).path(), 'utf8'), /字幕测试/)

  await byName('图层', 'tab').click()
  await byName('+ 标题').click()
  await set('图层文字', '标题测试')
  const bar = byName('X', 'slider')
  await bar.scrollIntoViewIfNeeded()
  const bounds = await bar.boundingBox()
  await page.mouse.move(bounds.x + 35, bounds.y + 10)
  await page.mouse.down()
  await page.mouse.move(bounds.x + 75, bounds.y + 10, { steps: 12 })
  await page.mouse.up()
  assert((await input()).edit.layers[0].x > 50)
  await page.locator('.cut-editor').getByRole('button', { name: '撤销', exact: true }).click()
  assert.equal((await input()).edit.layers[0].x, 50)
  await select('入场动画', '擦除显现')
  await select('出场动画', '淡出')
  await select('方向', '向右')
  await select('循环动效', '摇摆')
  await byName('循环幅度', 'slider').press('ArrowRight')
  await select('循环动效', '脉冲缩放')
  const layer = (await input()).edit.layers[0]
  assert.deepEqual([layer.text, layer.motion, layer.exit, layer.direction, layer.loop, layer.loopAmount],
    ['标题测试', 'wipe', 'fade', 'right', 'pulse', undefined])
  for (const title of ['价格牌', '贴纸', '标签', '字幕卡', '数字动画']) await byName('+ ' + title).click()
  assert.equal((await input()).edit.layers.length, 6)
  await byName('删除图层').click()
  assert.equal((await input()).edit.layers.length, 5)

  await page.locator('.cut-clip').nth(1).click()
  await byName('画面', 'tab').click()
  await select('转场方式', '甩镜')
  await select('方向', '向下')
  await select('作用于', '切点之后')
  const duration = byName('转场时长', 'slider')
  // An explicit duration of 8 frames must not be dropped as the 30 fps default.
  await duration.press('Home')
  for (let i = 1; i < 8; i++) await duration.press('ArrowRight')
  await select('缓动', '匀速')
  assert.deepEqual((await input(1)).edit.transitionIn, { kind: 'whip', frames: 8, direction: 'down', side: 'after', ease: 'linear' })
  await byName('移除转场').click()
  assert.equal((await input(1)).edit.transitionIn, undefined)

  await byName('替换素材').click()
  await inspector.getByRole('button', { name: /特写/ }).click()
  assert.equal((await input(1)).elementId, 'v2')
  await page.locator('.cut-lane-add').click()
  await inspector.locator('input[type=file]').setInputFiles({ name: 'cover.mp4', mimeType: 'video/mp4', buffer: video })
  await set('时长', '2')
  await set('开始时间', '1')
  await select('播放速度', '2×')
  const overlay = await input(2)
  assert.equal(overlay.port, 'cutaway')
  assert.equal((await node(overlay.elementId)).name, 'cover.mp4')
  assert.deepEqual([overlay.edit.length, overlay.edit.at, overlay.edit.rate], [2, 1, 2])
  await page.locator('.cut-audio-empty').click()
  await inspector.getByRole('button', { name: /侧面/ }).click()
  assert.equal((await input(3)).port, 'soundtrack')
  await page.getByRole('button', { name: 'AI 生成镜头', exact: true }).click()
  await set('画面与动作', '运镜测试')
  await byName('添加镜头').click()
  const clip = (await input(4)).fromOp
  assert.equal((await node(clip)).args.prompt, '运镜测试')
  await inspector.locator('summary').click()
  await set('视频提示词', '新提示词')
  assert.equal((await node(clip)).args.prompt, '新提示词')
  assert.deepEqual(errors, [])
  console.log('Video inspector controls passed')
} finally {
  await browser.close()
}
