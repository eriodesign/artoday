// Browser regression for the shell, guide, reporting lines and both library entry points.
// Run against Vite or its preview server with Playwright available to Node.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'

const { chromium } = createRequire(import.meta.url)('playwright')
const origin = new URL(process.argv[2] || 'http://127.0.0.1:5173').origin
assert(['127.0.0.1', 'localhost'].includes(new URL(origin).hostname))
const browser = await chromium.launch({
  channel: process.env.CAPE_BROWSER,
  executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
})
const photo = readFileSync(new URL('../public/market/garment_visual-cover.webp', import.meta.url))
const portraits = [
  ['short', '短发', '短发示例', '', 'face', 400, 500],
  ['long', '长发', '长发示例', '', 'styling', 400, 500],
]
const json = data => ({ json: { code: 0, message: 'ok', data } })

// Compare rendered values, including in the dialog portal outside the Cape style scope.
async function tabStyles(group) {
  await group.page().mouse.move(0, 0)
  await group.evaluate(el => Promise.allSettled(el.getAnimations({ subtree: true }).map(a => a.finished)))
  return group.evaluate(el => [el, el.querySelector('[aria-pressed=true]'), el.querySelector('[aria-pressed=false]')].map(item => {
    const { height, padding, gap, borderRadius, backgroundColor, color, fontSize, fontWeight, lineHeight, boxShadow } = getComputedStyle(item)
    return { height, padding, gap, borderRadius, backgroundColor, color, fontSize, fontWeight, lineHeight, boxShadow }
  }))
}

async function checkPendingRoute(page, chunk, message) {
  let release
  const wait = new Promise(resolve => { release = resolve })
  const file = new RegExp('/' + chunk + '(-[\\w-]+)?\\.(tsx|js)(\\?|$)')
  await page.route(file, async route => {
    await wait
    await route.continue()
  }, { times: 1 })
  try {
    await page.locator('.help-start').click()
    const status = page.locator('.trail-content .route-loading [role=status]')
    await status.waitFor({ timeout: 1500 })
    assert.equal(await status.textContent(), message)
    assert.equal(await page.locator('.help-nav').isVisible(), false)
  } finally {
    release()
  }
  await page.locator('.route-loading').waitFor({ state: 'hidden' })
  await page.goBack()
  await page.locator('.help-nav').waitFor()
}

try {
  for (const [id, team, width] of [['', false, 1366], ['solo', false, 1366], ['joined', true, 1366], ['joined', true, 390]]) {
    const page = await browser.newPage({ viewport: { width, height: 768 }, serviceWorkers: 'block' })
    page.setDefaultTimeout(10000)
    const errors = []
    const calls = []
    page.on('pageerror', e => errors.push(e.message))
    await page.addInitScript(space => {
      localStorage.setItem('creator.token', 'fixture')
      localStorage.setItem('artoday.locale', 'zh')
      if (space) localStorage.setItem('artoday.activeWorkspace.demo', space)
    }, id)
    const isOwner = width > 600
    const role = isOwner ? 'owner' : 'editor'
    const members = [
      ...(isOwner ? [] : [{ user_id: 'owner', role: 'owner', name: '林一' }]),
      { user_id: 'demo', role, name: '周宁', self: true, can_invite: true },
      { user_id: 'zhang', manager_id: 'demo', role: 'editor', name: '张三' },
      { user_id: 'li', manager_id: 'demo', invited_by: 'zhang', role: 'editor', name: '李四' },
      { user_id: 'wang', manager_id: 'li', role: 'editor', name: '王五' },
      { user_id: 'zhao', manager_id: 'li', role: 'editor', name: '赵六' },
    ].map(m => ({ ...m, id: 'entry-' + m.user_id, email: '', pending: false }))
    const responses = {
      '/api/auth/me': { id: 'demo', name: 'Studio', account_type: team ? 'enterprise' : 'personal', enterprise_id: team ? 'studio' : null },
      '/api/workspaces': [
        { id: 'solo', name: '独立创作', role: 'owner', collaboration: false, pending_invites: true },
        { id: 'joined', name: '共享空间', role, collaboration: true },
      ],
      '/api/team': { members, owner: isOwner, can_invite: true, inbox: [] },
      '/api/team/groups': {
        members, role, owner_id: members[0].user_id, groups: [{ id: 'design', name: '设计组' }],
        links: ['li', 'wang'].map(user_id => ({ user_id, group_id: 'design', is_lead: 0, is_primary: 1 })),
      },
      '/api/team/activity': { sessions: [], subjects: [], active_runs: [], members: [] },
      '/api/works': { items: [], total: 0 },
      '/api/me/app-pins': { ids: [] },
      '/api/engine/models': { models: [], total: 0 },
      '/api/rust-ai/models': { models: [], total: 0 },
      '/api/me/credits': { balance: 10, available: 10, reserved: 0 },
      '/api/engine/status': { online: true, has_api_key: false },
      '/api/assets': { items: [], next_before_id: null },
      '/api/skills': { items: [] },
      '/api/notifications': { items: [], unread: 0 },
    }
    await page.route('**/*', route => {
      const url = new URL(route.request().url())
      const path = url.pathname
      if (path.includes('/references/')) {
        const headers = { 'Access-Control-Allow-Origin': '*' }
        return path.endsWith('.json')
          ? route.fulfill({ headers, json: path.endsWith('/portrait.json') ? portraits : [] })
          : route.fulfill({ headers, body: photo, contentType: 'image/jpeg' })
      }
      if (url.origin !== origin) return route.abort()
      if (!path.startsWith('/api/')) return route.continue()
      calls.push(path)
      if (path === '/api/team/events') return route.fulfill({ contentType: 'text/event-stream', body: 'data: ' + JSON.stringify({ kind: 'snapshot', role }) + '\n\n' })
      return route.fulfill(json(responses[path] ?? []))
    })
    await page.goto(origin + '/prompts')
    const prompts = page.locator('.resource-toolbar > .trail-tabs')
    const pills = await tabStyles(prompts)
    await prompts.locator('button').last().click()
    await page.waitForURL('**/prompts?tab=mine')
    const sources = page.locator('.lib-sources')
    const checkSources = async () => {
      await sources.waitFor()
      assert.deepEqual(await tabStyles(sources), pills)
      assert.deepEqual(await sources.locator('button').allTextContents(), team
        ? ['我的素材库', '团队素材库', '灵感图库'] : ['我的素材库', '灵感图库'])
      assert.equal(await sources.locator('button[aria-pressed=true]').innerText(), '我的素材库')
    }
    await page.goto(origin + '/help')
    await page.locator('.help-nav').waitFor()
    assert.deepEqual(await tabStyles(page.locator('.help-nav')), pills)
    await page.getByRole('link', { name: '视频复刻指南' }).click()
    await page.locator('.help-start[href="/apps/viral-video"]').waitFor()
    await page.locator('.help-actions .help-link').click()
    await page.getByText('选「分镜跟拍」', { exact: true }).waitFor()
    await page.locator('.help-actions .help-link').click()
    await page.locator('.help-start[href="/tasks"]').waitFor()
    await page.locator('.help-page a[href="/help/models"]').click()
    await page.locator('.model-guide .mg-report').waitFor()
    assert.equal(await page.locator('.mg-ref .mg-total').textContent(), '2.14 s')
    await page.locator('.mg-ref summary').click()
    assert.match(await page.locator('.mg-ref .mg-intervals').innerText(), /5.20–5.54 s/)
    assert.match(await page.locator('.mg-results').innerText(), /MiniMax H3/)
    await page.getByRole('button', { name: '双人对话' }).click()
    await page.waitForURL('**/help/models?scene=duo')
    assert.ok(await page.locator('.mg-ref .mg-intervals').isHidden())
    assert.match(await page.locator('.mg-results').innerText(), /单次实扣 221 积分/)
    assert.doesNotMatch(await page.locator('.mg-results').innerText(), /首轮成片/)
    await page.getByRole('checkbox', { name: '加入首轮对照' }).check()
    await page.waitForURL('**/help/models?scene=duo&compare=1')
    await page.reload()
    await page.getByText('本轮逐镜指令示例', { exact: true }).click()
    await page.getByText('测试方法与计费', { exact: true }).click()
    assert.equal(await page.locator('.mg-ref .mg-total').textContent(), '0.28 s')
    assert.match(await page.locator('.mg-results').innerText(), /Wan 3.0/)
    assert.match(await page.locator('.mg-results').innerText(), /327 积分/)
    await page.getByRole('button', { name: '单人试戴' }).click()
    assert.match(await page.locator('.mg-results').innerText(), /含重试实扣 880 积分/)
    await page.getByText('换模型只重跑失败的镜头', { exact: true }).click()
    await page.getByText(/实扣 567 积分/).waitFor()
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    await page.locator('.mg-back').click()
    await page.locator('.help-nav').waitFor()
    if (width > 700) {
      const menu = page.locator('.menu').first()
      assert.equal((await menu.locator('a[href="/help"]').textContent()).trim(), '文档')
      assert.equal(await menu.locator('a[href="/help"] + a[href="/settings"]').count(), 1)
      assert.equal(await menu.locator('a[href="/workspace"] + a[href="/team/overview"]').count(), team ? 1 : 0)
      assert.equal(await menu.locator('a[href="/works"], a[href="/reviews"]').count(), 0)
      assert.deepEqual(await menu.locator(':scope > small').allTextContents(), team ? ['团队协作', '资源管理'] : ['资源管理'])
      assert.ok(await menu.locator(':scope > small').evaluateAll(items => items.every(item => item.clientHeight >= item.scrollHeight)))
    }
    if (!team) {
      assert.equal(await page.locator('.help-nav button').count(), 2)
      assert.equal(await page.locator('a[href="/settings/team"]').count(), 0)
    }
    for (const [i, path] of ['/new', '/apps/edit/custom', ...(team ? ['/workspace'] : [])].entries()) {
      await page.locator('.help-nav button').nth(i).click()
      await page.locator(`.help-start[href="${path}"]`).waitFor()
      if (!id || width < 700) {
        if (i === 0) await checkPendingRoute(page, 'NewCanvas', '正在打开画布…')
        if (i === 1) await checkPendingRoute(page, 'TemplateAppView', '正在打开应用…')
      }
      await page.locator('.help-guide li button').last().click()
      await page.locator('.help-plate[data-step="3"]').waitFor()
      assert.equal(await page.locator('.help-guide li').count(), 3)
    }
    for (const [topic, sections] of Object.entries({
      apps: ['viral-video', 'viral-director', 'viral-share'],
      ...(team ? { team: ['join', 'manage', 'invite', 'reporting', 'assign', 'review'] } : {}), canvas: ['navigate', 'connect', 'export', ...(team ? ['snapshot'] : [])],
    })) {
      await page.goto(origin + '/help?topic=' + topic + '&lesson=' + sections[0])
      for (const [index, lesson] of sections.entries()) {
        const links = page.locator('.help-lessons a')
        await links.nth(index + 1).click()
        await page.locator(`.help-lessons [aria-current=page][href$="lesson=${lesson}"]`).waitFor()
        for (const step of [1, 2, 3]) {
          await page.locator('.help-guide li button').nth(step - 1).click()
          await page.locator(`.help-plate[data-step="${step}"] [data-index="${step}"]`).first().waitFor()
        }
        if (lesson === 'manage' || lesson === 'review') {
          assert.equal(await page.locator('.help-start').getAttribute('href'), '/workspace?view=history')
          if (lesson === 'review') {
            assert.equal(await page.locator('.help-actions .help-link').getAttribute('href'), '/workspace?view=reviews')
            assert.match(await page.locator('.help-guide').innerText(), /要求修改/)
          }
        }
        if (lesson === 'reporting') {
          assert.deepEqual(await page.locator('.guide-report b').allTextContents(), ['你', '张三', '李四', '王五', '赵六'])
          assert.equal(await page.locator('.help-start').getAttribute('href'), team ? '/settings/team?tab=organization' : '/settings/team')
        }
        assert.ok(await page.locator('.help-plate').evaluate(el =>
          [...el.querySelectorAll('.guide-card')].every(card => card.offsetLeft >= 0 && card.offsetTop >= 0 &&
            card.offsetLeft + card.offsetWidth <= card.offsetParent.clientWidth + 1 &&
            card.offsetTop + card.offsetHeight <= card.offsetParent.clientHeight + 1)))
      }
    }
    if (team) {
      await page.goto(origin + '/settings/team?tab=organization')
      const row = name => page.locator('.org-row').filter({ has: page.locator('.org-name').filter({ hasText: name }) })
      assert.match(await row('李四').innerText(), /直属主管 周宁 · 邀请人 张三/)
      await page.locator('.org-invite').waitFor()
      await page.getByLabel('收起下属 · 李四').click()
      assert.equal(await row('王五').count(), 0)
      await page.getByLabel('搜索团队').fill('王五')
      assert.equal(await row('李四').count(), 1)
      assert.equal(await row('王五').count(), 1)
      assert.equal(await row('张三').count(), 0)
      await page.getByLabel('搜索团队').fill('')
      if (isOwner) {
        await page.getByLabel('设置汇报关系 · 李四').click()
        assert.deepEqual(await page.locator('.org-form select option').evaluateAll(els => els.map(el => el.value)),
          ['', 'demo', 'zhang'])
        await page.keyboard.press('Escape')
      } else {
        assert.equal(await page.locator('.org-edit').count(), 0)
      }
      await row('周宁').locator('.org-count').click()
      await page.locator('.tw-member-row').first().waitFor()
      assert.equal(await page.locator('.tw-member-row').count(), 4)
      const scope = page.getByLabel('汇报范围')
      await scope.selectOption('direct')
      await page.getByLabel('所属小组').selectOption('design')
      await page.waitForFunction(() => document.querySelectorAll('.tw-member-row').length === 1)
      assert.equal(await scope.inputValue(), 'direct')
      assert.match(await page.locator('.tw-member-row').innerText(), /李四/)
      await page.getByRole('button', { name: '新建工作', exact: true }).click()
      await page.locator('.tw-form').getByLabel('负责人').selectOption('wang')
      const option = page.locator('.tw-form').getByLabel('审核人').locator('option:checked')
      assert.match(await option.innerText(), /直属主管 · 李四/)
      await page.keyboard.press('Escape')
    }
    await page.goto(origin + '/assets')
    await checkSources()
    await sources.locator('button').last().click()
    const choose = label => page.getByRole('button', { name: label, exact: true }).click()
    assert.deepEqual(await tabStyles(page.locator('.ref-families')), pills)
    await choose('人物')
    await choose('造型')
    await choose('长发')
    await choose('整体造型')
    await page.locator('.ref-grid .ref-card').first().waitFor()
    assert.deepEqual(await page.locator('.ref-filter-label').allTextContents(), ['类型', '发长', '构图'])
    assert.deepEqual(await page.locator('.ref-options button[aria-pressed=true]').allTextContents(), ['造型', '长发', '整体造型'])
    assert.equal(await page.locator('.ref-grid .ref-card').count(), 1)
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    await page.goto(origin + '/apps/edit/custom')
    await page.getByRole('button', { name: '素材库', exact: true }).first().click()
    await checkSources()
    if (!team) assert.equal(calls.some(path => path.startsWith('/api/team/')), false)
    assert.deepEqual(errors, [])
    await page.close()
    console.log('Passed', id || 'personal', width)
  }
} finally {
  await browser.close()
}
