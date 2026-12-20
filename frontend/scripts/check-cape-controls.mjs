// Run against a local preview and an isolated test account, with playwright installed.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const { chromium } = createRequire(import.meta.url)('playwright')
const [design, origin] = process.argv.slice(2)
assert(design && origin && process.env.CAPE_TEST_TOKEN, 'Provide Cape path, local URL and CAPE_TEST_TOKEN')
assert(['localhost', '127.0.0.1'].includes(new URL(origin).hostname))
const browser = await chromium.launch({ channel: process.env.CAPE_BROWSER || 'chrome', headless: true })
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
await page.addInitScript(
  ([host, token]) => {
    if (location.origin === host) localStorage.setItem('creator.token', token)
  },
  [new URL(origin).origin, process.env.CAPE_TEST_TOKEN],
)

async function capture() {
  await page.waitForSelector('.prefs .setting')
  await page.evaluate(() => document.fonts.ready)
  return page.evaluate(() =>
    Array.from(document.querySelectorAll('.prefs :is(.setting, .switch, select, .sheet, .action)'), (node) => {
      const r = node.getBoundingClientRect()
      const css = getComputedStyle(node)
      const thumb = getComputedStyle(node, '::before')
      return {
        tag: node.tagName,
        box: [r.x, r.y, r.width, r.height],
        text: node.querySelector('strong')?.textContent,
        toggle: node.matches('.switch') ? [thumb.width, thumb.height, thumb.clipPath, thumb.transform] : null,
        select: node.matches('select')
          ? [css.appearance, css.paddingRight, css.backgroundPosition, css.backgroundImage !== 'none']
          : null,
      }
    }),
  )
}

try {
  for (const [index, section] of ['general', 'canvas', 'defaults', 'notifications'].entries()) {
    await page.goto(pathToFileURL(resolve(design, 'frames', String(45 + index), 'index.html')).href)
    const wanted = await capture()
    await page.goto(origin + '/settings/' + section)
    const got = await capture()
    assert.equal(got.length, wanted.length, section)
    let maxDelta = 0
    for (const [i, el] of got.entries()) {
      const ref = wanted[i]
      assert.equal(el.tag, ref.tag)
      assert.equal(el.text, ref.text)
      if (el.toggle) assert.deepEqual(el.toggle.slice(0, 3), ['18px', '18px', 'none'])
      if (el.select) assert.deepEqual(el.select, ['none', '36px', 'calc(100% - 11px) 50%', true])
      maxDelta = Math.max(maxDelta, ...el.box.map((n, k) => Math.abs(n - ref.box[k])))
    }
    console.log(section, got.length, 'elements, max offset', maxDelta, 'px')
    assert(maxDelta <= 2, section + ' layout diverged')
  }
  await page.goto(origin + '/settings/canvas')
  const switches = page.locator('.prefs input.switch')
  await switches.first().waitFor()
  assert.equal(await switches.count(), 4)
  for (const input of await switches.all()) {
    const start = await input.isChecked()
    for (const expected of [!start, start]) {
      await input.click()
      await page.waitForTimeout(200)
      assert.equal(await input.isChecked(), expected)
      const x = await input.evaluate((e) => new DOMMatrix(getComputedStyle(e, '::before').transform).m41)
      assert.equal(x, expected ? 16 : 0)
    }
  }
  const background = page.getByRole('combobox', { name: '画布背景' })
  const before = await background.inputValue()
  await background.selectOption(before === 'grid' ? 'dots' : 'grid')
  await page.getByRole('button', { name: '还原' }).click()
  assert.equal(await background.inputValue(), before)
  await page.goto(origin + '/skills')
  await page.waitForSelector('input.switch')
  const thumbs = await page
    .locator('input.switch')
    .evaluateAll((nodes) => nodes.map((node) => getComputedStyle(node, '::before').clipPath))
  assert(thumbs.every((v) => v === 'none'))
  assert.deepEqual(errors, [])
  console.log('Skill switches checked', thumbs.length)
} finally {
  await browser.close()
}
