// Uses the same local browser fixture as the proof and scene editor.
// Run check-wig-tryon.mjs http://127.0.0.1:5173 --lookbook.
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'

export async function checkLookbook({ page, origin, locale, width, capture, quotes, runs, upload, submit }) {
  for (const id of ['outfit_series', 'wig_tryon']) {
    const wig = id === 'wig_tryon'
    const form = origin + '/apps/t/' + id
    if (!wig && locale === 'zh' && width > 900) {
      await page.goto(origin + '/apps')
      const entry = page.getByText('服装穿搭', { exact: true }).first()
      await entry.waitFor()
      await entry.scrollIntoViewIfNeeded()
      await capture('market')
      await entry.click()
      await page.waitForURL(/apps\/(t\/)?outfit_series/)
      await page.locator('.mk-control').waitFor()
      await page.locator('.mk-tabs button').nth(1).click()
      await page.locator('.mk-stage img').first().waitFor()
      await capture('outfit-intro')
    }
    await page.goto(form)
    await page.waitForFunction(lang => document.documentElement.lang.startsWith(lang), locale)
    if (wig) await page.locator('.lb-mode button').nth(1).click()
    const editor = page.locator('.lb-editor')
    await editor.waitFor()
    const panel = page.locator('.mk-control')
    const checkLang = async (el, name) => {
      const text = await el.innerText()
      if (locale !== 'zh' && locale !== 'ja' && /[\u4e00-\u9fff]/.test(text)) {
        throw new Error(name + ' untranslated ' + text.split('\n').filter(t => /[\u4e00-\u9fff]/.test(t)).join(' '))
      }
      assert(await el.evaluate(p => p.scrollWidth <= p.clientWidth + 2), name + ' horizontal overflow')
    }
    assert.equal(await submit.isEnabled(), false)
    await checkLang(panel, 'empty')
    if (locale === 'zh' && width > 900) {
      await page.locator('.lb-packs button').nth(1).click()
      assert.equal(await editor.locator('.lb-shot').count(), 5)
      assert.equal(await page.locator('.lb-grid button').count(), 8)
      await editor.locator('.lb-title button').last().click()
      assert.equal(await editor.locator('.lb-shot').count(), 3)
    }
    await capture(id + '-blank')
    await upload('primary', 'product.webp')
    await page.locator('[data-field="primary"] img').first().waitFor()
    if (!wig) await upload('primary', 'back.webp')
    await upload('model', 'model.webp')
    await page.locator('.mk-control footer .mk-primary:enabled').waitFor()
    const select = async (zone, key) => {
      const target = page.locator('[data-field="' + zone + '"]')
      await target.locator('.mk-wig-library').click()
      const dialog = page.getByRole('dialog')
      await dialog.locator('.ref-card .ref-art[aria-label*="' + key + '"]').waitFor()
      await dialog.locator('.ref-card .ref-action').first().click()
      await target.locator('img').waitFor()
    }
    if (locale === 'zh') {
      await select('aux', 'SPR-0001')
      await select('place', 'room')
    }
    await editor.locator('.lb-shot').nth(1).locator('.lb-summary').click()
    await editor.locator('.lb-body select').last().selectOption('4:5')
    await editor.locator('.lb-body textarea').fill('Listen to a friend')
    if (locale === 'zh') await select('lookPose12', 'upper80v2_P019_diag')
    await checkLang(panel, 'shot')
    await editor.locator('.lb-title button').first().click()
    await page.locator('.lb-links').waitFor()
    await page.locator('.lb-links button').last().click()
    await page.locator('.lb-block select').selectOption('street')
    await page.locator('.lb-block textarea').first().fill('Red brick wall')
    await editor.locator('.lb-shot').nth(1).locator('.lb-summary').click()
    await editor.locator('.lb-body textarea').fill('Turn to wave')
    await editor.locator('.lb-tools button').nth(2).click()
    await editor.locator('.lb-tools button').first().click()
    await editor.locator('.lb-tools button').last().click()
    await page.waitForTimeout(550)
    await page.locator('.mk-control footer .mk-primary:enabled').waitFor()
    const q = quotes.at(-1)
    assert.equal(q.app_id, 'market:' + id)
    assert.deepEqual(q.graph.nodes.map(n => n.inputs[0].from), ['slot:primary_1', 'node:screen1', 'node:screen1', 'node:screen1', 'node:screen4', 'node:screen4'])
    assert.equal(q.graph.nodes[4].args.aspect_ratio, '4:5')
    assert.match(q.graph.nodes[4].args.instruction, /Turn to wave/)
    assert.doesNotMatch(q.graph.nodes[1].args.instruction, /Red brick wall|Turn to wave/)
    assert(!q.meta.phase)
    if (locale === 'zh') {
      assert(q.bindings.lookPose22_1)
      assert(!q.bindings.lookPose24_1)
      if (process.env.WIG_SHOTS) writeFileSync(process.env.WIG_SHOTS + '/' + id + '.json', JSON.stringify(q))
    }
    await checkLang(panel, 'plan')
    const plan = page.locator('.lb-list')
    const tabs = page.locator('.mk-tabs button')
    await tabs.nth(2).click()
    await plan.waitFor()
    await checkLang(plan, 'list')
    await capture(id + '-list')
    await plan.locator('.lb-grid button').nth(4).click()
    await editor.locator('.lb-body textarea').waitFor()
    assert.equal(await editor.locator('.lb-body textarea').inputValue(), 'Turn to wave')
    await capture(id + '-shot')
    await tabs.nth(3).click()
    await page.locator('.mk-input-canvas').waitFor()
    await capture(id + '-canvas')
    if (width < 900) await tabs.first().click()
    if (locale === 'zh') {
      await submit.click()
      const run = runs.at(-1)
      await page.waitForURL(url => url.searchParams.get('run') === run.id && url.searchParams.get('view') === 'gallery')
      assert.equal(run.graph.nodes.length, 6)
      await page.goto(form + '?run=' + run.id + '&view=gallery')
      const retry = page.locator('a[href*="frame=screen5"]').first()
      await retry.waitFor()
      await capture(id + '-results')
      await page.locator('a[href*="look=2"]').first().click()
      if (width < 900) await tabs.first().click()
      await page.locator('.mk-control footer .mk-primary:enabled').waitFor()
      const reshoot = quotes.at(-1)
      assert.deepEqual(reshoot.graph.nodes.map(n => n.inputs[0].from), ['slot:lookAnchor_1', 'node:screen1', 'node:screen1'])
      assert.equal(reshoot.bindings.lookAnchor_1[0].url, run.items[0].final[0].url)
      assert.match(reshoot.graph.nodes[1].args.instruction, /Turn to wave/)
      await page.goto(form + '?run=' + run.id + '&view=gallery')
      await retry.click()
      if (width < 900) await tabs.first().click()
      await page.locator('.mk-control footer .mk-primary:enabled').waitFor()
      const single = quotes.at(-1)
      assert.equal(single.graph.nodes.length, 1)
      assert.equal(single.bindings.lookAnchor_1[0].url, run.items[0].final[3].url)
      assert.equal(single.graph.nodes[0].args.aspect_ratio, '4:5')
      await page.goto(form + '?reuse=' + run.id)
      await page.locator('.mk-control footer .mk-primary:enabled').waitFor()
      assert.deepEqual(quotes.at(-1).graph, run.graph)
    }
    console.log(id, locale, width, 'OK')
  }
}
