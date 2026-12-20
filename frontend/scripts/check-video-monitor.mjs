// With Vite running, run node scripts/check-video-monitor.mjs http://127.0.0.1:5173
// Requires Chrome, Playwright, FFmpeg and ffprobe. No network uploads or model calls.
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'

const { chromium } = createRequire(import.meta.url)('playwright')
const origin = new URL(process.argv[2] || 'http://127.0.0.1:5173').origin
assert(['127.0.0.1', 'localhost'].includes(new URL(origin).hostname))
const media = new Map()
const elements = ['red', 'blue', 'lime'].map((color, i) => {
  const url = '/' + color + '.mp4'
  const body = execFileSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'color=' + color + ':s=160x96:r=30',
    '-f', 'lavfi', '-i', 'sine=frequency=' + (440 + i * 110), '-t', '2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-movflags', 'frag_keyframe+empty_moov', '-f', 'mp4', '-'])
  media.set(url, body)
  return { id: color, name: color, kind: 'video', url, x: 0, y: i * 125, w: 160, h: 96, duration: 2 }
})
elements.push({
  kind: 'op', id: 'cut', tool: 'concat_video', status: 'idle', args: { fps: 30 }, x: 300, y: 0, w: 300, h: 90,
  outputIds: [], inputs: [
    { elementId: 'red', port: 'clips', edit: { sourceEnd: 2 }, subtitle: 'A' },
    { elementId: 'blue', port: 'clips', edit: { sourceEnd: 2, rate: 2, transitionIn: { kind: 'dissolve', frames: 12 } } },
    { elementId: 'lime', port: 'cutaway', edit: { at: .5, length: .5 } },
    { elementId: 'blue', port: 'soundtrack', edit: { at: .25, gain: .25, fade: .2, length: 1.5 } },
  ],
})
const api = {
  '/api/auth/me': { id: 'demo', name: 'Studio' },
  '/api/engine/models': { models: [] },
  '/api/engine/status': { online: true, has_api_key: true },
  '/api/me/app-pins': { ids: [] },
  '/api/me/credits': { available: 100, balance: 100, reserved: 0, mode: 'track' },
  '/api/projects/monitor': { id: 'monitor', user_id: 'demo', name: 'Film' },
  '/api/projects/monitor/canvas': { id: 'board', project_id: 'monitor', canvas_json: { schema: 'creator.board', version: 1, elements, chat: [] } },
  '/api/assets': { items: [] },
  '/api/skills': { items: [], list: [] },
  '/api/assets/upload': { id: 'render', url: '/render.mp4', width: 160, height: 96 },
}

const browser = await chromium.launch({ channel: process.env.CAPE_BROWSER || 'chrome' })
try {
  const page = await browser.newPage({ serviceWorkers: 'block' })
  page.setDefaultTimeout(15000)
  const errors = []
  let rejectInsert = true
  page.on('pageerror', e => errors.push(e.message))
  await page.route('**/*', async route => {
    const req = route.request()
    const url = new URL(req.url())
    if (url.origin !== origin) return route.abort()
    if (url.pathname === '/lime.mp4' && rejectInsert) return route.fulfill({ status: 404 })
    if (media.has(url.pathname)) {
      const bytes = media.get(url.pathname)
      const range = req.headers().range?.match(/bytes=(\d+)-(\d*)/)
      if (!range) return route.fulfill({ body: bytes, contentType: 'video/mp4' })
      const start = Number(range[1]), end = Number(range[2] || bytes.length - 1)
      return route.fulfill({ status: 206, contentType: 'video/mp4', body: bytes.subarray(start, end + 1),
        headers: { 'accept-ranges': 'bytes', 'content-range': 'bytes ' + start + '-' + end + '/' + bytes.length } })
    }
    if (!url.pathname.startsWith('/api/')) return route.continue()
    if (url.pathname === '/api/assets/upload') {
      const form = await new Response(req.postDataBuffer(), { headers: { 'content-type': req.headers()['content-type'] } }).formData()
      media.set('/render.mp4', Buffer.from(await form.get('file').arrayBuffer()))
    }
    return route.fulfill({ json: { code: 0, message: 'ok', data: api[url.pathname] ?? [] } })
  })
  await page.addInitScript(() => {
    localStorage.setItem('creator.token', 'fixture')
    localStorage.setItem('artoday.locale', 'zh')
  })
  await page.goto(origin + '/projects/monitor?video=timeline&timeline=cut')
  const canvas = page.locator('canvas.cut-media')
  const axis = page.locator('.cut-tl-ruler')
  const button = name => page.getByRole('button', { name, exact: true })
  const time = async () => Number(await axis.getAttribute('aria-valuenow'))
  const seek = async seconds => {
    const rect = await axis.boundingBox()
    await page.mouse.click(rect.x + rect.width * seconds / 3, rect.y + 5)
  }
  const check = async channel => {
    await page.waitForFunction(channel => {
      const el = document.querySelector('canvas.cut-media[data-state=ready]')
      if (!el) return false
      const rgb = el.getContext('2d').getImageData(10, 10, 1, 1).data
      return channel === 'mix' ? rgb[0] > 55 && rgb[2] > 55 : rgb[channel] > 210
    }, channel)
  }
  await canvas.waitFor()
  await check(0)
  await seek(.7)
  await canvas.locator('..').getByRole('alert').waitFor()
  rejectInsert = false
  await button('重试').click()
  await check(1)
  await seek(2)
  await check('mix')
  await axis.focus()
  await page.keyboard.press('ArrowRight')
  assert(Math.abs(await time() - 2 - 1 / 30) < .002)
  await seek(2.5)
  await check(2)
  await page.getByRole('tab', { name: '原片', exact: true }).click()
  await page.waitForFunction(() => {
    const v = document.querySelector('video.cut-media')
    return v && v.readyState >= 2 && !v.seeking && Math.abs(v.currentTime - 1) < .04
  })
  await page.getByRole('tab', { name: '时间线预览' }).click()
  await check(2)
  await seek(1.6)
  await button('播放').click()
  await page.waitForFunction(() => Number(document.querySelector('.cut-tl-ruler').getAttribute('aria-valuenow')) > 2.3)
  await button('暂停').click()
  await check(2)
  await page.locator('.cut-top-actions .primary').click()
  await page.locator('.cut-ex-foot .primary').click()
  await page.waitForFunction(() => {
    const v = document.querySelector('video.cut-media')
    return v?.src.endsWith('/render.mp4') && v.readyState >= 2
  })
  const output = media.get('/render.mp4')
  const tracks = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,duration,nb_frames', '-of', 'json', '-'], { input: output }))
  assert.equal(Number(tracks.streams.find(t => t.codec_type === 'video')?.nb_frames), 90)
  assert(Math.abs(Number(tracks.streams.find(t => t.codec_type === 'audio')?.duration) - 3) < .01)
  const frames = execFileSync('ffmpeg', ['-loglevel', 'error', '-i', '-', '-vf', 'crop=2:2:10:10', '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-'], { input: output })
  assert(frames[0] > 210 && frames[21 * 12 + 1] > 210 && frames[75 * 12 + 2] > 210)
  assert(frames[60 * 12] > 55 && frames[60 * 12 + 2] > 55)
  assert.deepEqual(errors, [])
  console.log('Preview and export agree on primary video, insert, transition and retimed cut.', tracks)
} finally {
  await browser.close()
}
