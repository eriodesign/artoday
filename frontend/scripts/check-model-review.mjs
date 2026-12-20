// Public, read-only smoke test. Needs Playwright and an H.264 capable browser.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const { chromium } = createRequire(import.meta.url)('playwright')
const origin = new URL(process.argv[2] || 'http://127.0.0.1:5173').origin
const browser = await chromium.launch({ channel: process.env.CAPE_BROWSER || 'chrome' })
try {
  for (const mobile of [false, true]) {
    const page = await browser.newPage({
      viewport: mobile ? { width: 390, height: 844 } : { width: 1366, height: 800 },
      isMobile: mobile, hasTouch: mobile, serviceWorkers: 'block',
    })
    page.setDefaultTimeout(60000)
    const errors = []
    page.on('pageerror', e => errors.push(e.message))
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()) })
    const root = page.locator('.model-review')
    const waitReady = async () => {
      await page.waitForFunction(() => {
        const clips = Array.from(document.querySelectorAll('.model-review video'))
        return clips.length === 2 && clips.every(v => v.readyState >= 3 && !v.seeking)
      })
      assert.equal(await root.locator('.problem button').count(), 0)
    }
    const sync = async (time, audible, paused) => {
      const clips = await root.locator('video').evaluateAll(items => items.map(v => ({
        time: v.currentTime, muted: v.muted, paused: v.paused, width: v.videoWidth,
      })))
      assert.equal(clips.length, 2)
      assert.ok(Math.abs(clips[0].time - clips[1].time) < 0.1, JSON.stringify(clips))
      assert.deepEqual(clips.map(c => c.muted), [audible !== 0, audible !== 1])
      assert.ok(clips.every(c => c.width >= 720 && c.paused === paused && (paused
        ? Math.abs(c.time - time) < 0.01 : c.time >= time)), JSON.stringify(clips))
    }
    const scene = mobile ? 'duo' : 'solo'
    const url = origin + '/help/models?scene=' + scene
    await page.goto(url, { waitUntil: 'domcontentloaded' })
    await root.waitFor()
    await waitReady()
    assert.equal(page.url(), url)
    assert.equal(await page.locator('.model-review').count(), 1)
    assert.equal(await root.locator('#take-B').inputValue(), mobile ? 'chatEdit' : 'wearEdit')
    assert.ok(await page.evaluate(() => document.body.scrollWidth <= innerWidth))
    await sync(0, 1, true)
    await root.locator('.play').click()
    await page.waitForFunction(() => document.querySelector('.model-review video').currentTime > 0.4)
    await root.locator('.listen').first().click()
    await root.locator('[data-speed="0.5"]').click()
    await page.waitForFunction(() => document.querySelector('.model-review video').currentTime > 0.8)
    await sync(0.6, 0, false)
    await root.locator('.play').click()
    await root.locator('.marks button').nth(1).click()
    await waitReady()
    const beat = mobile ? 1.833 : 1.4
    await sync(beat, 0, true)
    await root.locator('.steps button').last().click()
    await waitReady()
    const frame = mobile ? 45 / 24 : 43 / 30
    await sync(frame, 0, true)
    await root.locator('.direct button').nth(1).click()
    await waitReady()
    await sync(frame, 0, true)
    assert.equal(await root.locator('#take-A').inputValue(), mobile ? 'chatH' : 'wearH')
    await root.locator('summary').click()
    await root.locator('.diag button').first().waitFor()
    await root.locator('.direct button').first().click()
    await waitReady()
    await sync(frame, 0, true)
    await page.locator('.mg-chooser button').nth(mobile ? 0 : 1).click()
    await page.waitForURL(origin + '/help/models?scene=' + (mobile ? 'solo' : 'duo'))
    await waitReady()
    await sync(0, 1, true)
    assert.equal(await page.locator('.model-review').count(), 1)
    assert.deepEqual(errors, [])
    console.log('OK', url, mobile ? 'mobile' : 'desktop')
    await page.close()
  }
} finally {
  await browser.close()
}
