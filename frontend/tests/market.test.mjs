import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync, existsSync } from 'node:fs'
import { createTestServer } from './testServer.mjs'

const server = await createTestServer()
const load = (name) => server.ssrLoadModule('/src/' + name + '.ts')
const { allRecipes } = await load('stores/recipes')
const { appCatalog } = await load('lib/appCatalog')
const { marketApps, matchingTools, mediaShortcuts } = await load('lib/market')
const { compileTemplateApp, prefillTemplate, templateShape } = await load('lib/templateApp')
const { buildBoardDoc } = await load('lib/runToBoard')
const { marketDraft, marketTemplate } = await load('lib/marketBoard')
const { connectInput, unmetNeeds } = await load('lib/opNodes')
const { formSpecs, defaults, isDetail, imageCount } = await load('lib/marketKit')
const { restoreMarketRun, marketSessionKey, readMarketDraft, writeMarketDraft } = await load('lib/marketSession')
const { checkMarketInputs, marketIssue } = await load('lib/marketFlow')
const { validateMarket, compileMarket, parseScreens } = await load('lib/marketFlow')
const catalog = JSON.parse(readFileSync('src/lib/capeApps.json', 'utf8'))
const recipes = allRecipes([])
const apps = appCatalog(recipes)
const { BUILTIN_RECIPES, COMMERCE_RECIPES } = await load('lib/recipes')
const get = (id) => [...BUILTIN_RECIPES, ...COMMERCE_RECIPES].find((r) => r.id === id)

test('28 runnable workflows remain addressable, with 24 app cards, 13 editor tools and 3 media shortcuts', () => {
  assert.equal(catalog.length, 28)
  assert.equal(new Set(catalog.map((a) => a.id)).size, catalog.length)
  assert.equal(marketApps(apps, 'discover', '全部', '', []).length, 24)
  assert.deepEqual(
    marketApps(apps, 'discover', '全部', '', []).map((a) => a.id),
    catalog.filter((a) => !['single', 'remove_watermark', 'batch_upscale', 'batch_cutout'].includes(a.id)).map((a) => a.id),
  )
  for (const item of catalog) {
    const app = apps.find((a) => a.id === item.id)
    assert.equal(app.title, item.title)
    assert.equal(app.intro, '/apps/' + item.id)
    assert.equal(app.run, '/apps/t/' + item.id)
    assert.ok(existsSync('public/market/' + item.id + '-example.webp'))
    assert.ok(existsSync('public/market/' + item.id + '-cover.webp'))
    const picture = typeof item.picture === 'number' ? 'trail' : item.picture
    assert.ok(existsSync(picture.startsWith('/') ? 'public' + picture : 'public/trail/' + picture + '.jpg'))
    if (app.recipe && app.run) assert.ok(compileTemplateApp(app.recipe, {}, []).nodes.length)
  }
  assert.deepEqual(
    apps
      .filter((a) => !a.run)
      .map((a) => a.id)
      .sort(),
    [],
  )
})

test('community references link to real app examples with localized captions and remix prices', async () => {
  const sql = readFileSync('../backend/database/migrations/2026_12_15_000056_community.sql', 'utf8')
  const examples = [...sql.matchAll(/'([a-z_]+)',\s*'(\{"en":.*\})',\s*'image',JSON_ARRAY\(JSON_OBJECT\('type','image','url','([^']+)'/g)]
  assert.equal(new Set(examples.map(([, id]) => id)).size, 8)
  const { loadLocaleDict, translateText } = await load('i18n/index')
  for (const [, id, translations, url] of examples) {
    assert.ok(apps.some((app) => app.intro === '/apps/' + id))
    assert.equal(url, '/market/' + id + '-example.webp')
    assert.ok(existsSync('public' + url))
    assert.ok(existsSync('public' + url.replace('-example.webp', '-example-sm.webp')))
    const captions = JSON.parse(translations)
    for (const locale of ['en', 'ja', 'ko', 'es', 'fr', 'de']) {
      assert.ok(captions[locale].title && captions[locale].body)
    }
  }
  for (const locale of ['en', 'ja', 'ko', 'es', 'fr', 'de']) {
    const dict = await loadLocaleDict(locale)
    const price = translateText('12 积分复刻', locale, dict)
    assert.notEqual(price, '12 积分复刻')
    assert.match(price, /12/)
    for (const message of ['用户发布', '系统采集', '免费复刻', '仅供参考', '这个链接不能访问：只支持公网上的 http / https 页面']) {
      assert.ok(dict[message], locale + ' missing ' + message)
    }
  }
})

test('reference images retain subject and style order even if uploaded in reverse order', () => {
  const recipe = get('style_study')
  assert.deepEqual(
    templateShape(recipe).slots.map((s) => [s.key, s.max]),
    [
      ['subject', 1],
      ['style', 1],
    ],
  )
  const { values } = prefillTemplate(recipe, [{ url: 'subject.jpg' }, { url: 'light.jpg' }], '', {})
  const graph = compileTemplateApp(recipe, { g: { prompt: 'late afternoon', aspect_ratio: '4:5' } }, [])
  const doc = buildBoardDoc({ graph }, { inputs: { style: values.style, subject: values.subject }, steps: null })
  const node = doc.elements.find((e) => e.kind === 'op')
  assert.equal(node.status, 'idle')
  assert.equal(node.args.prompt, 'late afternoon')
  assert.equal(node.args.aspect_ratio, '4:5')
  assert.deepEqual(
    node.inputs.map((input) => doc.elements.find((e) => e.id === input.elementId).url),
    ['subject.jpg', 'light.jpg'],
  )
})

test('creative text apps need no media and carry their prompts into the board', () => {
  for (const id of ['text_image', 'text_video', 'concept_series']) {
    const recipe = get(id)
    const { overrides, values } = prefillTemplate(recipe, [], '山野系列', {})
    const graph = compileTemplateApp(recipe, overrides, [])
    assert.deepEqual(graph.slots, [])
    const doc = buildBoardDoc({ graph }, { inputs: values, steps: null })
    assert.ok(doc.elements.every((e) => e.kind === 'op' && e.status === 'idle'))
    assert.ok(doc.elements.some((e) => Object.values(e.args).includes('山野系列')))
    if (id === 'concept_series') {
      assert.equal(doc.elements.length, 4)
      assert.ok(doc.elements.slice(1).every((e) => e.inputs[0]?.fromOp === doc.elements[0].id))
    }
  }
})

test('search, groups and personal collections are independent', () => {
  const privateApp = { ...get('text_image'), builtin: false, id: 'tpl_1', name: '私人应用' }
  const entries = appCatalog([privateApp, ...recipes])
  const find = (tab, group, q, saved = []) => marketApps(entries, tab, group, q, saved).map((a) => a.id)
  assert.deepEqual(find('mine', '全部', ''), ['tpl_1'])
  assert.deepEqual(find('discover', '商品视觉', '主图'), ['product_main'])
  assert.deepEqual(find('discover', '全部', '增强高清'), [])
  assert.deepEqual(find('discover', '全部', '去背景'), [])
  assert.deepEqual(matchingTools(''), [])
  assert.equal(matchingTools('增强高清')[0].to, '/apps/tools?tool=upscale')
  assert.equal(matchingTools('去背景')[0].to, '/apps/tools?tool=cutout')
  assert.equal(matchingTools('去水印')[0].to, '/apps/tools?tool=watermark')
  assert.equal(mediaShortcuts.length, 3)
  for (const { recipe, title } of mediaShortcuts) {
    assert.deepEqual(find('saved', '全部', title, [recipe]), [recipe])
  }
  assert.deepEqual(find('saved', '全部', '', ['sku', 'single']), ['sku', 'single'])
  assert.deepEqual(find('discover', '基础创作', ''), ['text_to_image', 'story_frames', 'tone_curve', 'panorama', 'sketch_render', 'sticker_studio'])
})

test('editor catalogue surfaces each deep link once and separates batch favourites', async () => {
  const { editorGroups, editorShortcuts } = await load('lib/marketEditor')
  const groups = editorGroups('')
  assert.equal(groups.length, 13)
  assert.equal(groups.filter(group => group.links.length === 2).length, 8)
  const links = groups.flatMap(group => group.links)
  assert.equal(links.length, 21)
  assert.equal(links.filter(l => l.key.startsWith('batch-')).length, 12)
  assert.deepEqual(new Set(links.map(l => l.to)), new Set(editorShortcuts.map(l => l.to)))
  // The internal entry ledger is not distributed; check it only where it exists.
  if (existsSync('../docs/canvas-ports.md')) {
    const ledger = readFileSync('../docs/canvas-ports.md', 'utf8')
    for (const link of links) assert.ok(ledger.includes('`' + link.key + '`'), '未记录的编辑入口 ' + link.key)
  }
  assert.equal(new Set(groups.map(g => g.picture)).size, groups.length)
  for (const { picture } of groups) assert.ok(picture && existsSync('public' + picture), picture)
  assert.deepEqual(editorGroups('批量 印花提取').flatMap(g => g.links.map(l => l.key)), ['batch-extract'])
  assert.equal(editorGroups('批量 印花提取')[0].title, '批量提取印花')
  assert.deepEqual(editorGroups('', ['/apps/edit/batch-ghost', 'single']).flatMap(g => g.links.map(l => l.key)), ['batch-ghost'])
  assert.deepEqual(editorGroups('', ['single']), [])
  assert.deepEqual(editorGroups('无此功能'), [])
})

test('personal copies have editable compiled nodes and never open a nonexistent built-in schema', () => {
  for (const { id } of catalog) {
    const { recipe, request } = marketTemplate(id)
    const copy = { ...recipe, builtin: false, id: 'tpl_copy', sourceAppId: id, publication: 'draft' }
    assert.equal(copy.marketForm, false)
    const [entry] = appCatalog([copy])
    assert.equal(entry.intro, '/apps/tpl_copy')
    assert.equal(entry.category, '我的应用')
    const graph = compileTemplateApp(copy, {}, [])
    assert.deepEqual(graph.nodes.map((node) => node.ref), request.graph.nodes.map((node) => node.ref), id)
    assert.ok(graph.nodes.length > 0, id)
    assert.ok(!JSON.stringify(copy).includes('https://'), id)
  }
})

const photos = (n) => Array.from({ length: n }, (_, i) => ({ kind: 'image', url: '/storage/test' + i + '.jpg' }))
const sample = (id) => {
  const spec = formSpecs.get(id)
  const f = { ...defaults(spec), mainTitle: '夏日', prompt: '自然光', subTitle: '清爽' }
  const assets = id === 'text_to_image' ? {} : { primary: photos(1) }
  if (['wig_tryon', 'outfit_series'].includes(id)) assets.model = photos(2).slice(1)
  if (id === 'label_retype') Object.assign(f, { sourceCopy: 'SOL', replacementCopy: 'SUN' })
  if (id === 'material_study') f.region = '椅面'
  if (id === 'panorama') Object.assign(assets.primary[0], { width: 4096, height: 2048 })
  if (id === 'story_frames') f.story = '明亮的山野旅途'
  if (id === 'sku') { f.skuProductName = '雨伞'; f.skuVariants[0].name = '红色' }
  if (id === 'clone_detail') assets.aux = photos(3)
  if (isDetail(id)) f.autoStitchLongImage = true
  return { spec, f, assets }
}
for (const id of formSpecs.keys()) test(id + ' produces a connected, editable canvas and matching server graph', () => {
  const { spec, f, assets } = sample(id)
  assert.equal(validateMarket(spec, f, assets), '')
  const { request, recipe } = compileMarket(spec, f, assets)
  const { graph, bindings } = request
  const n = imageCount(id, f, assets)
  assert.equal(graph.outputs.final.split(',').length, n + Number(isDetail(id)))
  assert.equal(graph.nodes.filter((v) => ['tone_curve', 'panorama'].includes(id) ? v.tool === 'transform_image' : ['generate_image', 'edit_image'].includes(v.tool)).length, n)
  const doc = buildBoardDoc({ graph }, { inputs: bindings, steps: null })
  const ops = doc.elements.filter((v) => v.kind === 'op')
  assert.equal(ops.length, recipe.nodes.length)
  for (const [i, node] of ops.entries()) {
    assert.equal(node.inputs.length, recipe.nodes[i].links.length)
    assert.ok(node.inputs.every((input) => doc.elements.some((el) => el.id === (input.fromOp || input.elementId))))
    if (node.tool === 'stitch_images') assert.equal(node.inputs.length, n)
  }
  if (id === 'sku') assert.ok(graph.nodes.at(-1).inputs.some((v) => v.from === 'node:screen1'))
})

test('all image apps expose source aspect and preserve explicit ratios in runs and canvas', () => {
  for (const id of formSpecs.keys()) {
    const { spec, f, assets } = sample(id)
    if (['text_to_image', 'wig_tryon', 'outfit_series'].includes(id)) assert.equal(f.aspectRatio, '3:4')
    else if (['story_frames', 'panorama'].includes(id)) assert.equal(f.aspectRatio, '16:9')
    else assert.equal(f.aspectRatio, 'auto', id)
    if (id === 'tone_curve') {
      assert.deepEqual(spec.ratios, ['auto'])
      assert.equal(compileMarket(spec, f, assets).request.graph.nodes[0].args.operation, 'curves')
      continue
    }
    for (const ratio of ['4:5', '5:4', '1:1', '2:3', '3:2']) {
      assert.ok(spec.ratios.includes(ratio), id)
      f.aspectRatio = ratio
      assert.equal(validateMarket(spec, f, assets), '', id)
      const { request, recipe } = compileMarket(spec, f, assets)
      for (const nodes of [request.graph.nodes, recipe.nodes]) {
        const renders = nodes.filter((node) => id === 'panorama' ? node.tool === 'transform_image' : ['generate_image', 'edit_image'].includes(node.tool))
        assert.ok(renders.length, id)
        assert.ok(renders.every((node) => node.args.aspect_ratio === ratio), id)
      }
    }
  }
})

test('paired batch edits reject mismatches and preserve numbered references', () => {
  const { spec, f, assets } = sample('single')
  Object.assign(f, { singleEditSubMode: 'batch', action: 'replace_product', singleBatchPairedMode: true })
  assets.primary = photos(14)
  assets.aux = photos(2)
  assert.match(validateMarket(spec, f, assets), /配对/)
  assets.aux = photos(14)
  assert.equal(validateMarket(spec, f, assets), '')
  const { request } = compileMarket(spec, f, assets)
  assert.deepEqual(request.graph.nodes[13].inputs.map((v) => v.from), ['slot:primary_14', 'slot:aux_14'])
})

test('manual screen references, copy confirmation and font constraints survive compilation', () => {
  const { spec, f, assets } = sample('extreme_detail')
  assets.primary = photos(2)
  assets.model = photos(1)
  Object.assign(f, { extremeDetailBindingEnabled: true, extremeDetailSlotBindings: [{ primary: 2, model: -1 }],
    extremeDetailScreenPlanMode: 'manual', extremeDetailScreenTypePlan: [1, 1], fontPresetEnabled: true })
  assert.match(validateMarket(spec, f, assets), /配额/)
  f.extremeDetailScreenTypePlan.push(1)
  assert.equal(validateMarket(spec, f, assets), '')
  assert.equal(compileMarket(spec, f, assets, 'review').request.graph.nodes.length, 1)
  f.confirmed = parseScreens('【第 1 屏 · 图】文案层：旧稿\n场景层：山地\nVISIBLE_TEXT_OVERLAY旧稿\n主文案2：本屏无文字\n屏幕定位“3-名”\n文案层：新品', 3)
  assert.deepEqual(f.confirmed.map((s) => s.copy), ['旧稿', '本屏无文字', '新品'])
  f.confirmed[0].copy = '夏日限定'
  const { request } = compileMarket(spec, f, assets)
  const first = request.graph.nodes[0]
  assert.deepEqual(first.inputs.map((v) => v.from), ['slot:primary_2'])
  assert.match(first.args.prompt, /夏日限定/)
  assert.match(first.args.prompt, /山地/)
  assert.match(first.args.prompt, /字体风格优先级 P0/)
  assert.doesNotMatch(first.args.prompt, /OVERLAY旧稿/)
})

test('all six product styles default to nine screens and honor the chosen count', () => {
  const { spec, f, assets } = sample('product_detail')
  for (const styleId of ['auto', 'minimalist', 'tech', 'nature', 'luxury', 'industrial', 'custom']) {
    assert.equal(f.imageCount, 9)
    for (const imageCount of [3, 5, 9, 14]) {
      const fields = { ...f, styleId, styleInput: '新中式', imageCount }
      const first = compileMarket(spec, fields, assets).request
      assert.equal(first.meta.input.imageCount, imageCount)
      assert.equal(first.graph.nodes.filter((node) => node.tool === 'generate_image').length, imageCount)
      const restored = restoreMarketRun(spec, { ...first, items: [{ inputs: first.bindings }] })
      assert.equal(restored.f.imageCount, imageCount)
      assert.deepEqual(first, compileMarket(spec, fields, assets).request)
      const question = first.graph.nodes.find(n => n.ref === 'plan').args.question
      assert.doesNotMatch(question, /\{\{|\{完整提示词\}|九段|必须严格输出 9 段/)
      assert.ok(question.includes('严格按顺序输出 ' + imageCount + ' 段'))
    }
  }
})

test('disabled references and old per-screen bindings cannot leak into a new plan', () => {
  const { spec, f, assets } = sample('single')
  Object.assign(f, { singleEditSubMode: 'batch', singleBatchPairedMode: true, singleBatchUseRefs: false })
  assets.aux = photos(2)
  assert.equal(validateMarket(spec, f, assets), '')
  assert.deepEqual(Object.keys(compileMarket(spec, f, assets).request.bindings), ['primary_1'])
  const d = sample('product_main')
  d.f.productMainBindingInstruction = '过期绑定'
  const plan = compileMarket(d.spec, d.f, d.assets).request.graph.nodes[0]
  assert.doesNotMatch(plan.args.question, /过期绑定/)
})

test('clone and grouped text use one ordered output per input', () => {
  const { spec, f, assets } = sample('clone_detail')
  f.cloneMode = 'specified'
  f.autoStitchLongImage = false
  assert.match(validateMarket(spec, f, assets), /文案/)
  f.specifiedCopies = ['春', '夏', '秋']
  const images = compileMarket(spec, f, assets).request.graph.nodes
  assert.deepEqual(images.map((v) => v.inputs[0].from), ['slot:aux_1', 'slot:aux_2', 'slot:aux_3'])
  assert.match(images[2].args.prompt, /秋/)
  const txt = sample('text_to_image')
  Object.assign(txt.f, { imageCount: 3, singlePromptMode: 'grouped', singleGroupedPrompts: f.specifiedCopies })
  assert.deepEqual(compileMarket(txt.spec, txt.f, {}).request.graph.nodes.map((v) => v.args.prompt), f.specifiedCopies)
})

test('direct canvas launch creates all market workflows without requiring a form or starting a job', () => {
  for (const id of formSpecs.keys()) {
    const doc = marketDraft(id)
    const ops = doc.elements.filter((el) => el.kind === 'op')
    assert.ok(ops.length)
    assert.ok(ops.every((op) => op.status === 'idle'))
    assert.equal(doc.elements.length, ops.length)
    assert.equal(ops.some((op) => op.needs?.length), !['text_to_image', 'story_frames'].includes(id))
    if (id === 'product_detail') assert.equal(ops.filter((op) => op.tool === 'generate_image').length, 9)
  }
})

test('one draft image connects to every planned screen and disconnecting restores the hint', () => {
  const ops = marketDraft('product_detail').elements
  assert.equal(ops.length, 12)
  assert.equal(ops.filter(op => op.tool === 'analyze_image').length, 3)
  const slot = unmetNeeds(ops[0])[0].slot
  assert.ok(slot)
  for (const op of ops) {
    const [need] = unmetNeeds(op)
    assert.equal(need.slot, slot)
    const patch = connectInput(op, { port: need.port, elementId: 'product' }, true, slot)
    assert.deepEqual(unmetNeeds({ ...op, ...patch }), [])
    assert.equal(unmetNeeds({ ...op, inputs: patch.inputs.filter((i) => !i.slot) }).length, 1)
  }
})

test('clone needs separate layout and product connections in that order even with prefilled assets', () => {
  for (const assets of [{}, { primary: photos(1) }, { aux: photos(1) }]) {
    const doc = marketDraft('clone_detail', undefined, assets)
    const op = doc.elements.find((el) => el.kind === 'op')
    const previous = op.inputs[0]?.elementId
    assert.equal(unmetNeeds(op).length, previous ? 1 : 2)
    for (const need of unmetNeeds(op)) {
      Object.assign(op, connectInput(op, { port: need.port, elementId: need.label }, true))
    }
    assert.deepEqual(unmetNeeds(op), [])
    assert.deepEqual(op.inputs.map((i) => i.elementId), [assets.aux ? previous : '克隆参考图', assets.primary ? previous : '产品图'])
  }
})

test('each market form has a named schema and valid choices for both renderers', () => {
  assert.equal(formSpecs.size, catalog.length)
  for (const [id, spec] of formSpecs) {
    const file = JSON.parse(readFileSync('src/schemas/apps/' + id + '.json', 'utf8'))
    assert.deepEqual(spec, file)
    if (id === 'tone_curve') {
      assert.deepEqual(spec.controls, [])
      assert.equal(spec.fields[0].widget, 'curve')
      assert.deepEqual(defaults(spec).curve, [0, 48, 128, 208, 255])
      continue
    }
    if (id === 'panorama') {
      assert.deepEqual(spec.controls.map(c => c.key), ['aspectRatio', 'imageCount'])
      assert.equal(spec.fields[0].widget, 'panorama')
      assert.equal(defaults(spec).views.length, 6)
      continue
    }
    const derived = ['wig', 'lookbook'].includes(spec.renderer)
    assert.deepEqual(spec.controls.slice(0, 3).map((f) => f.key), derived ? ['aspectRatio', 'resolution'] : ['aspectRatio', 'resolution', 'imageCount'])
    const [ratio, resolution, count] = spec.controls
    assert.equal(ratio.display.widget, 'ratio-grid')
    assert.equal(ratio.display.columns, 4)
    assert.equal(ratio.display.density, 'compact')
    assert.equal(ratio.primary.length, 8)
    if (spec.ratios.includes('auto')) assert.equal(ratio.display.automatic, 'auto')
    for (const field of derived ? [resolution] : [resolution, count]) {
      assert.equal(field.display.widget, 'segmented')
      assert.equal(field.span, ['story_frames', 'extreme_detail', 'wig_tryon', 'outfit_series'].includes(id) ? 'full' : 'half')
    }
    for (const field of spec.fields.filter((f) => f.widget === 'choice')) assert.ok(field.columns > 0)
    assert.ok(spec.controls[0].primary.every((v) => spec.ratios.includes(v)))
    const state = defaults(spec)
    for (const f of spec.fields.filter((x) => ['select', 'choice', 'tiles'].includes(x.widget))) {
      assert.ok(f.o?.length && f.o.includes(state[f.n]), id + '/' + f.n)
      if (f.labels) assert.ok(f.o.every((v) => f.labels[v]))
    }
    if (['product_main', 'extreme_detail'].includes(id)) assert.ok(spec.fields.find((f) => f.n === 'targetPlatform')?.o.length)
  }
})


for (const id of formSpecs.keys()) test(id + ' reuses editable parameters and the same input connections', () => {
  const { spec, f, assets } = sample(id)
  if (id === 'sku') {
    assets[f.skuVariants[0].id] = [{ kind: 'image', url: '/storage/blue.jpg' }]
    f.skuSpecs = '直径 110cm\n八骨'
  }
  if (id === 'single') {
    f.singleEditSubMode = 'batch'
    f.singleBatchPairedMode = true
    assets.primary = photos(6)
    assets.aux = photos(6)
  }
  if (id === 'text_to_image') {
    f.singlePromptMode = 'grouped'
    f.singleGroupedPrompts[0] = '小猫'
    f.visualStyle = '商业摄影'
  }
  const { request } = compileMarket(spec, f, assets)
  const run = { ...request, items: [{ inputs: request.bindings }] }
  const replay = restoreMarketRun(spec, run)
  assert.equal(validateMarket(spec, replay.f, replay.assets), '')
  const copy = compileMarket(spec, replay.f, replay.assets).request
  assert.deepEqual(copy.graph, request.graph)
  assert.deepEqual(copy.bindings, request.bindings)
  assert.equal(replay.f.confirmed, undefined)
})

test('history reuse refuses missing product images and mismatched workflows', () => {
  const { spec, f, assets } = sample('product_main')
  const { request } = compileMarket(spec, f, assets)
  const run = { ...request, items: [{ inputs: {} }] }
  assert.throws(() => restoreMarketRun(spec, run), /素材不完整/)
  assert.throws(() => restoreMarketRun(formSpecs.get('single'), run), /表单记录/)
})

test('drafts are isolated by user, workspace, project and history item, and can be cleared', () => {
  const values = new Map()
  const previous = globalThis.sessionStorage
  globalThis.sessionStorage = { setItem: (k, v) => values.set(k, v), getItem: (k) => values.get(k), removeItem: (k) => values.delete(k) }
  try {
    const { spec, f, assets } = sample('single')
    const args = ['u', 'w', spec.id, 'p', ['node'], '']
    const key = marketSessionKey(...args)
    assert.equal(writeMarketDraft(key, { f, assets }), true)
    for (const i of [0, 1, 3, 4, 5]) {
      const other = args.slice()
      other[i] = i === 4 ? ['another'] : 'another'
      assert.equal(readMarketDraft(marketSessionKey(...other), spec), null)
    }
    assert.equal(readMarketDraft(key, spec).f.prompt, f.prompt)
    assert.deepEqual(readMarketDraft(key, spec).assets, assets)
    writeMarketDraft(key, null)
    assert.equal(readMarketDraft(key, spec), null)
    assert.equal(writeMarketDraft(key, { f, assets: { primary: [{ kind: 'image', url: 'blob:temp' }] } }), false)
  } finally { globalThis.sessionStorage = previous }
})

test('first missing field tracks the individual prompt or asset slot', () => {
  const { spec, f, assets } = sample('single')
  f.singlePromptMode = 'grouped'
  f.imageCount = 3
  f.singleGroupedPrompts[0] = '已填'
  assert.equal(marketIssue(spec, f, {}).field, 'primary')
  assert.equal(marketIssue(spec, f, assets).field, 'singleGroupedPrompts-1')
  f.singleGroupedPrompts[1] = '已填'
  assert.equal(marketIssue(spec, f, assets).field, 'singleGroupedPrompts-2')
})

test('garment detail keeps the product title in planning and anchors later screens after original references', () => {
  const { spec, f, assets } = sample('garment_detail')
  f.mainTitle = '防水夹克'
  f.fontPresetEnabled = true
  assets.model = [{ kind: 'image', url: '/storage/portrait.jpg' }]
  for (const confirmed of [false, true]) {
    if (confirmed) f.confirmed = ['主视觉', '双半身', '服装细节'].map((copy) => ({ copy, visual: '内容层：白底' }))
    const { request, recipe } = compileMarket(spec, f, assets)
    const nodes = request.graph.nodes
    if (!confirmed) {
      assert.match(nodes[0].args.question, /主标题：防水夹克/)
      assert.doesNotMatch(nodes[0].args.question, /所有文案必须为英文/)
    }
    const screens = nodes.filter((n) => n.tool === 'generate_image')
    for (const [i, n] of screens.entries()) {
      assert.equal(n.args.market_screen, i + 1)
      assert.doesNotMatch(n.args.prompt, /防水夹克/)
      assert.match(n.args.prompt, /字体预设/)
      assert.deepEqual(n.args.market_refs, i ? ['primary', 'model', 'anchor'] : ['primary', 'model'])
      assert.deepEqual(n.inputs.filter((v) => v.arg === 'reference_images').map((v) => v.from),
        ['slot:primary_1', 'slot:model_1', ...(i ? ['node:screen1'] : [])])
    }
    assert.deepEqual(nodes.at(-1).inputs.map((v) => v.from), ['node:screen1', 'node:screen2', 'node:screen3'])
    assert.ok(recipe.nodes.at(-1).dx > recipe.nodes.at(-2).dx)
  }
})

test('saved garment screens share the selected first output without rerunning or crossing plans', async () => {
  const { upgradeGarmentScreens } = await load('lib/garmentScreens')
  const { buildOpRuns, needsRun, opSignature } = await load('lib/opNodes')
  const elements = []
  const getEl = (id) => elements.find((el) => el.id === id)
  for (const plan of ['a', 'b']) {
    elements.push({ kind: 'op', id: plan, tool: 'analyze_image', args: { question: plan === 'b' ? '你是一个服装电商视觉生成 AI。' : '服装电商详情页' },
      inputs: [{ port: 'image', elementId: 'coat' }, { port: 'refs', elementId: 'model' }], status: 'success', outputIds: [plan + 'text'] },
      { kind: 'text', id: plan + 'text', text: '逐屏策划' })
    for (let i = 1; i <= 3; i++) {
      const id = plan + i
      const op = { id, kind: 'op', tool: 'generate_image', status: 'success', outputIds: [id + 'result'],
        args: { market_screen: i, prompt: '{1}\n【本次生成要求】\n本张实际输入图片依次为：服装图1、模特参考1。' },
        inputs: [{ port: 'prompt_in', fromOp: plan }, { port: 'refs', elementId: 'coat' }, { port: 'refs', elementId: 'model' }] }
      elements.push(op, { kind: 'image', id: id + 'result' })
    }
  }
  elements.push({ kind: 'image', id: 'coat' }, { kind: 'image', id: 'model' })
  const screens = elements.filter((el) => el.tool === 'generate_image')
  for (const op of elements.filter((el) => el.kind === 'op')) op.runSig = opSignature(op, getEl)
  getEl('b3').args.resolution = '4K'
  upgradeGarmentScreens(elements)
  upgradeGarmentScreens(elements)
  assert.equal(needsRun(getEl('b'), getEl), false)
  assert.equal(getEl('b').args.market_variant, 'model_reference')
  assert.deepEqual(getEl('b').args.market_refs, ['primary', 'model'])
  for (const op of screens) {
    assert.equal(op.args.market_variant, op.id.startsWith('b') ? 'model_reference' : undefined)
    assert.equal(needsRun(op, getEl), op.id === 'b3')
    assert.deepEqual(buildOpRuns(op, getEl)[0].refIds,
      ['coat', 'model', ...(op.args.market_screen > 1 ? [op.id[0] + '1result'] : [])])
  }
  elements.push({ kind: 'image', id: 'new' })
  getEl('a1').outputIds.push('new')
  assert.deepEqual(buildOpRuns(getEl('a2'), getEl)[0].refIds, ['coat', 'model', 'new'])
  getEl('a1').pick = 'a1result'
  assert.deepEqual(buildOpRuns(getEl('a3'), getEl)[0].refIds, ['coat', 'model', 'a1result'])
})

test('garment detail checks distinct references and reserves a slot for the first result', () => {
  const { spec, f, assets } = sample('garment_detail')
  assets.model = photos(1)
  assert.equal(marketIssue(spec, f, assets).field, 'model')
  assets.model = [{ kind: 'image', url: '/storage/portrait.jpg' }]
  assert.equal(marketIssue(spec, f, assets, 2).field, 'modelId')
  assert.equal(marketIssue(spec, f, assets, 3), undefined)
  assert.deepEqual(parseScreens('【第1屏】甲【第1屏】乙【第3屏】丙', 3).map((v) => v.copy), ['', '', '丙'])
})

test('garment visual separates uploaded portraits from AI models on every planned shot', () => {
  const { spec, f, assets } = sample('garment_visual')
  assets.primary = photos(2)
  assets.model = ['front', 'side'].map((view) => ({ kind: 'image', url: '/storage/' + view + '.jpg' }))
  assets.reference = [{ kind: 'image', url: '/storage/style.jpg' }]
  for (const imageCount of [1, 3, 5, 9]) {
    for (const modelSource of ['upload', 'generate']) {
      const upload = modelSource === 'upload'
      const roles = ['primary', 'primary', ...(upload ? ['model', 'model'] : []), 'reference']
      const fields = { ...f, imageCount, modelSource, garmentVisualModelRefCount: 99 }
      assert.equal(marketIssue(spec, fields, assets, roles.length + (imageCount > 1 ? 1 : 0)), undefined)
      assert.equal(marketIssue(spec, fields, assets, roles.length - (imageCount === 1 ? 1 : 0)).field, 'modelId')
      const { request } = compileMarket(spec, fields, assets)
      assert.equal(request.meta.input.garmentVisualModelRefCount, upload ? 2 : 0)
      assert.equal(request.meta.input.garmentVisualClothingRefCount, 2)
      const nodes = request.graph.nodes
      assert.equal(nodes.length, imageCount + 1)
      assert.ok(nodes[0].args.question.includes(upload ? '人物来源：使用上传模特' : '人物来源：AI 生成人物'))
      assert.equal(nodes[0].args.question.includes('模特参考1'), upload)
      for (const [i, n] of nodes.entries()) {
        assert.equal(n.args.market_variant, upload ? 'model_reference' : 'default')
        assert.deepEqual(n.args.market_refs, [...roles, ...(i > 1 ? ['anchor'] : [])])
        assert.deepEqual(n.inputs.filter((v) => v.arg !== 'prompt_in').map((v) => v.from), [
          'slot:primary_1', 'slot:primary_2', ...(upload ? ['slot:model_1', 'slot:model_2'] : []),
          'slot:reference_1', ...(i > 1 ? ['node:screen1'] : []),
        ])
      }
    }
  }
})

test('connecting a portrait first in an empty garment canvas keeps the anchor last', () => {
  const doc = marketDraft('garment_visual', { modelSource: 'upload', imageCount: 3 })
  const ops = doc.elements.filter((el) => el.kind === 'op')
  for (const op of ops) {
    for (const need of unmetNeeds(op).reverse()) {
      Object.assign(op, connectInput(op, { port: need.port, elementId: need.label }, true, need.slot))
    }
    assert.deepEqual(unmetNeeds(op), [])
    assert.deepEqual(op.inputs.filter((v) => v.port !== 'prompt_in').map((v) => v.fromOp || v.elementId),
      ['服装图', '模特参考', ...(op.args.market_screen > 1 ? [ops[1].id] : [])])
  }
})

test('desktop screen numbers and markdown keep edited copy on the correct screen', () => {
  const text = '### 主文案一｜首图\n文案层：甲\n场景层：室内\n**主文案二：**\n文案层：本屏无文字\n场景层：外景\n主文案3｜细节\n文案层：丙\n内容层：特写'
  assert.deepEqual(parseScreens(text, 3).map((s) => s.copy), ['甲', '本屏无文字', '丙'])
})

test('desktop garment and poster styles reach their respective planner and renderer', () => {
  const g = sample('garment_detail')
  const plans = new Set()
  for (const garmentStyle of g.spec.fields.find((x) => x.n === 'garmentStyle').o) {
    const fields = { ...g.f, garmentStyle, styleInput: '海岛日落', subTitle: '轻盈透气' }
    const q = compileMarket(g.spec, fields, g.assets).request.graph.nodes[0].args.question
    assert.match(q, /海岛日落/)
    assert.match(q, /轻盈透气/)
    plans.add(q)
  }
  assert.equal(plans.size, 6)
  const { spec, f, assets } = sample('product_poster')
  f.posterStyle = 'lookbook'
  assert.match(compileMarket(spec, f, assets).request.graph.nodes[0].args.prompt, /杂志画册/)
  f.posterStyle = 'fashion'
  assert.equal(marketIssue(spec, f, assets).field, 'reference')
  assets.reference = [{ kind: 'image', url: '/storage/reference.jpg' }]
  const { request } = compileMarket(spec, f, assets)
  assert.deepEqual(request.graph.nodes[0].args.market_refs, ['primary', 'reference'])
  assert.equal(checkMarketInputs(request, 1).field, 'modelId')
  assert.equal(checkMarketInputs(request, 2), undefined)
})

test('specified and approved product screens never receive global copy or another SKU', () => {
  const { spec, f, assets } = sample('product_main')
  Object.assign(f, { imageCount: 3, productMainMode: 'specified', specifiedCopies: ['甲', '乙', '丙'],
    productMainBindingEnabled: true, productMainSlotBindings: [{ primary: 2, model: -1 }] })
  assets.primary = photos(2)
  assets.model = [{ kind: 'image', url: '/storage/person.jpg' }]
  const nodes = compileMarket(spec, f, assets).request.graph.nodes
  assert.match(nodes[0].args.question, /第2屏原文：乙/)
  assert.deepEqual(nodes[1].args.market_refs, ['primary'])
  assert.match(nodes[1].args.prompt, /本屏不出现人物/)
  assert.doesNotMatch(nodes[1].args.prompt, /产品图2|夏日|乙|丙/)
  const item = sample('sku')
  item.f.skuVariants[0].copy = '规格一'
  item.f.skuVariants.push({ name: '蓝伞', copy: '规格二', id: 'second' })
  item.assets.second = [{ kind: 'image', url: '/storage/sku2.jpg' }]
  const shots = compileMarket(item.spec, item.f, item.assets).request.graph.nodes
  assert.doesNotMatch(shots[1].args.prompt, /规格一|规格二/)
  assert.doesNotMatch(shots[2].args.prompt, /蓝伞|规格二/)
  assert.deepEqual(shots[3].args.market_refs, ['anchor', 'variant'])
})

test('single image editing preserves raw instructions and checks extra references', () => {
  const { spec, f, assets } = sample('single')
  f.singleBatchUseRefs = true
  assets.aux = [{ kind: 'image', url: '/storage/extra.jpg' }]
  const { request } = compileMarket(spec, f, assets)
  assert.equal(request.graph.nodes[0].args.instruction, f.prompt)
  assert.deepEqual(request.graph.nodes[0].args.market_refs, ['primary', 'aux'])
  assert.equal(checkMarketInputs(request, 2), undefined)
  assets.aux = assets.primary
  assert.equal(checkMarketInputs(compileMarket(spec, f, assets).request).field, 'aux')
})

for (const [id, mode, resolution] of [
  ['remove_watermark', 'remove_object', '2K'],
  ['batch_upscale', 'upscale', '4K'],
  ['batch_cutout', 'remove_bg', '2K'],
  ['product_retouch', 'edit', '2K'],
  ['product_recolor', 'edit', '2K'],
  ['garment_flatlay', 'edit', '2K'],
  ['sketch_render', 'edit', '2K'],
  ['sticker_studio', 'edit', '2K'],
  ['product_views', 'edit', '2K'],
]) test(id + ' keeps the selected instructions and one original per edit on both paths', async () => {
  const { buildOpRuns } = await load('lib/opNodes')
  const spec = formSpecs.get(id)
  assert.equal(!!spec.imageEdit.recompose, ['garment_flatlay', 'sketch_render', 'sticker_studio', 'product_views'].includes(id))
  const f = defaults(spec)
  assert.equal(f.resolution, resolution)
  assert.equal(marketIssue(spec, f, {}).field, 'primary')
  assert.equal(marketIssue(spec, f, { primary: photos(15) }).field, 'primary')
  assert.equal(marketIssue(spec, f, { primary: [{ kind: 'image' }] }).field, 'primary')
  for (const field of spec.fields.filter((x) => x.o)) {
    const assets = { primary: photos(1) }
    assert.equal(marketIssue(spec, { ...f, [field.n]: '?' }, assets).field, field.n)
    for (const option of field.o) {
      f[field.n] = option
      const { instruction } = compileMarket(spec, f, assets).request.graph.nodes[0].args
      assert.ok(instruction.includes(field.guidance[option]))
      for (const other of field.o.filter((v) => v !== option)) assert.ok(!instruction.includes(field.guidance[other]))
    }
  }
  if (mode === 'remove_bg') f.subject = '蓝色手袋'
  else f.notes = '保护原始印字'
  for (const count of [1, 2, 14]) {
    const assets = { primary: photos(count) }
    assert.equal(marketIssue(spec, f, assets, 1), undefined)
    const { request } = compileMarket(spec, f, assets)
    assert.equal(checkMarketInputs(request, 1), undefined)
    assert.equal(request.graph.nodes.length, count)
    const doc = marketDraft(id, f, assets)
    const get = (key) => doc.elements.find((el) => el.id === key)
    const ops = doc.elements.filter((el) => el.kind === 'op')
    assert.equal(ops.length, count)
    for (const [i, node] of request.graph.nodes.entries()) {
      assert.equal(node.tool, 'edit_image')
      assert.equal(node.args.mode, mode)
      assert.equal(node.args.raw, false)
      assert.equal(node.args.resolution, resolution)
      assert.equal(node.args.aspect_ratio, undefined)
      assert.deepEqual(node.inputs, [{ arg: 'image', from: 'slot:primary_' + (i + 1) }])
      assert.deepEqual(node.args.market_refs, ['primary'])
      if (mode === 'remove_bg') assert.equal(node.args.subject, f.subject)
      else assert.ok(node.args.instruction.includes(f.notes))
      const runs = buildOpRuns(ops[i], get)
      assert.equal(runs.length, 1)
      assert.equal(runs[0].args.mode, mode)
      assert.equal(runs[0].args.instruction, node.args.instruction)
      assert.equal(runs[0].args.subject, node.args.subject)
      assert.deepEqual(runs[0].refIds.map((key) => get(key).url), [assets.primary[i].url])
    }
  }
})

for (const [id, spec] of formSpecs) {
  if (!spec.imageEdit) continue
  test(id + ' can be assembled from a blank canvas, changed, saved and reconnected', async () => {
    const { nodePreset, NODE_LIBRARY, opSpecFor, patchNodeArgs, nodeParamValue, buildOpRuns, pickPort } = await load('lib/opNodes')
    const { recipeFromOps } = await load('lib/recipes')
    const key = 'market:' + id
    assert.equal(NODE_LIBRARY.filter((node) => node.tool === key && node.title === spec.title).length, 1)
    const preset = nodePreset(key)
    const { parseRecipeJson } = await load('lib/recipeJson')
    const op = { id: 'edit', kind: 'op', tool: preset.tool, args: structuredClone(preset.defaults), inputs: [], x: 420, y: 0, status: 'idle', outputIds: [] }
    assert.equal(op.tool, 'edit_image')
    const images = photos(2).map((v, i) => ({ ...v, id: 'img' + i, x: 0, y: i * 350 }))
    const get = (key) => images.find((img) => img.id === key)
    const blank = recipeFromOps([op], get, spec.title)
    const imported = parseRecipeJson(JSON.stringify({ format: 'creator.app', version: 1, app: blank }))
    assert.equal(opSpecFor(imported.nodes[0]).title, spec.title)
    assert.deepEqual(imported.nodes[0].links, [{ port: 'image', from: 'in:s1' }])
    assert.equal(imported.inputs[0].kind, 'image')
    const fields = defaults(spec)
    for (const field of spec.fields) {
      const param = opSpecFor(op).params.find((p) => p.key === 'market_fields.' + field.n)
      assert.equal(nodeParamValue(op.args, param.key), field.d)
      const value = field.o?.at(-1) ?? (field.widget === 'color' || field.format === 'hex' ? '#345678' : field.n === 'sourceCopy' ? '原文' : '红色夹克')
      fields[field.n] = value
      op.args = patchNodeArgs(op, { [param.key]: value })
      assert.equal(nodeParamValue(op.args, param.key), value)
    }
    fields.modelId = 'test-model'
    fields.resolution = fields.resolution === '4K' ? '2K' : '4K'
    op.args = patchNodeArgs(op, { model: fields.modelId, resolution: fields.resolution })
    const { request } = compileMarket(spec, fields, { primary: images })
    for (const img of images) {
      const port = pickPort(op, 'image')
      assert.equal(port.key, 'image')
      op.inputs.push({ port: port.key, elementId: img.id })
    }
    const loaded = JSON.parse(JSON.stringify(op))
    const runs = buildOpRuns(loaded, get)
    assert.equal(runs.length, 2)
    for (const [i, run] of runs.entries()) {
      assert.deepEqual(run.refIds, [images[i].id])
      assert.deepEqual(run.args, { ...request.graph.nodes[i].args, image: images[i].id })
    }
    const saved = recipeFromOps([loaded], get, '我的工具')
    assert.deepEqual(saved.nodes[0].args.market_fields, op.args.market_fields)
    assert.equal(opSpecFor(saved.nodes[0]).title, spec.title)
    assert.equal(loaded.args.instruction, request.graph.nodes[0].args.instruction)
    const manual = patchNodeArgs(loaded, { instruction: '手动修改' })
    assert.equal(patchNodeArgs({ ...op, args: manual }, { resolution: '4K' }).instruction, '手动修改')
    if (id === 'batch_cutout') assert.equal(patchNodeArgs(op, { 'market_fields.subject': '' }).subject, undefined)
    assert.equal(opSpecFor({ tool: 'edit_image', args: { mode: op.args.mode, market_app: id } }).title, '编辑图像')
  })
}

test('product workflows are discoverable by task and retain 14 originals when opened from home', async () => {
  const { analyzeIntent } = await load('lib/intent')
  for (const [id, query, text, group = '商品视觉'] of [
    ['product_retouch', '去反光', '商品精修，减弱反光'],
    ['product_recolor', '局部换色', '商品改色，仅包身'],
    ['garment_flatlay', '去衣架', '挂拍转平铺'],
    ['sketch_render', '线稿上色', '手绘草图转实物', '基础创作'],
    ['sticker_studio', '表情包', '帮我做个黏土贴纸', '基础创作'],
    ['product_views', '多角度', '生成商品四视图'],
  ]) {
    assert.ok(marketApps(apps, 'discover', group, query, []).some((app) => app.id === id))
    const suggestion = analyzeIntent(text, 1, [], recipes).suggestions.find((s) => s.id === id)
    assert.ok(suggestion?.ready, id)
    const { values, overrides } = prefillTemplate(suggestion.recipe, photos(14), text, { resolution: '4K' })
    assert.deepEqual(values.primary, photos(14))
    assert.equal(overrides.image.instruction, text)
    assert.equal(overrides.image.resolution, '4K')
    const spec = formSpecs.get(id)
    const fields = { ...defaults(spec), notes: text, resolution: '4K' }
    const { request } = compileMarket(spec, fields, values)
    const replay = restoreMarketRun(spec, { ...request, items: [{ inputs: request.bindings }] })
    assert.deepEqual(replay.assets.primary.map((v) => v.url), photos(14).map((v) => v.url))
    assert.equal(replay.f.notes, text)
    assert.equal(replay.f.resolution, '4K')
  }
  assert.ok(!analyzeIntent('背景改成白色', 1, [], recipes).suggestions.some((s) => s.id === 'product_recolor'))
})

test('product recoloring keeps the selected color editable without conflicting instructions', async () => {
  const { patchNodeArgs, nodePreset } = await load('lib/opNodes')
  const id = 'product_recolor'
  const spec = formSpecs.get(id)
  const recipe = recipes.find((r) => r.id === id)
  const assets = { primary: photos(1) }
  const op = { tool: 'edit_image', args: nodePreset('market:' + id).defaults }
  for (const value of ['#ABC', 'FFAA99', '#ABCDEG', null, {}, '']) {
    assert.equal(marketIssue(spec, { ...defaults(spec), targetColor: value }, assets).field, 'targetColor')
    assert.deepEqual(patchNodeArgs(op, { 'market_fields.targetColor': value }), op.args)
  }
  for (const [target, hex] of [['#aec84e', '#AEC84E'], ['酒红色', '#932C40'], ['蓝色', '#264DCB']]) {
    const { overrides } = prefillTemplate(recipe, photos(1), '把蓝色包身改为' + target + '，保留提手', {})
    assert.equal(overrides.image.targetColor, hex)
    assert.equal(overrides.image.instruction, '把蓝色包身改为所选颜色，保留提手')
    const fields = { ...defaults(spec), targetColor: hex, region: '包身', trim: 'match', notes: overrides.image.instruction }
    const { request } = compileMarket(spec, fields, assets)
    const args = request.graph.nodes[0].args
    assert.ok(args.instruction.includes('目标颜色：' + hex))
    assert.ok(args.instruction.includes('改色部位：包身'))
    const updated = patchNodeArgs({ ...op, args }, { 'market_fields.targetColor': '#637749' })
    assert.ok(!updated.instruction.includes(hex))
    assert.ok(updated.instruction.includes('#637749'))
    const replay = restoreMarketRun(spec, { ...request, items: [{ inputs: request.bindings }] })
    assert.equal(replay.f.targetColor, hex)
    assert.equal(replay.f.trim, 'match')
    assert.equal(replay.f.region, '包身')
  }
})

test('retouch improves lighting and texture, and legacy demo results are identified by the actual engine', async () => {
  const { hasPreviewSteps } = await load('lib/marketSession')
  const spec = formSpecs.get('product_retouch')
  const fields = defaults(spec)
  const { request } = compileMarket(spec, fields, { primary: photos(1) })
  const { instruction } = request.graph.nodes[0].args
  assert.match(instruction, /灰雾/)
  assert.match(instruction, /低清/)
  assert.match(instruction, /不能只套滤镜/)
  assert.doesNotMatch(instruction, /仅清理可确认/)
  const result = (model) => ({ items: [{ steps: [{ status: 'done', result: { model, cost_usd: 0 } }] }] })
  assert.ok(hasPreviewSteps(result('mock-preview')))
  assert.ok(!hasPreviewSteps(result('image/default')))
  assert.ok(!hasPreviewSteps({ items: [{ steps: null }] }))
})

test('reviewed sets keep role order, per-shot ratio and user-approved first image without billing it twice', () => {
  const val = url => ({ kind: 'image', url: '/storage/' + url + '.jpg' })
  for (const id of ['garment_visual', 'garment_detail', 'product_detail', 'extreme_detail', 'product_main']) {
    const spec = formSpecs.get(id)
    assert.ok(spec.shotEditor, id)
    const f = { ...defaults(spec), imageCount: 3, modelSource: 'upload', referenceRoles: ['pose', 'lighting'],
      direction: '极简棚拍', shots: [{ kind: '白底主图', ratio: '1:1' }, { ratio: '3:4' }],
      confirmed: [1, 2, 3].map(i => ({ visual: '场景层：室内', copy: '卖点' + i })) }
    const assets = { primary: [val('coat')], model: [val('person')], reference: [val('pose'), val('light')] }
    const first = compileMarket(spec, f, assets, 'image', 'first').request
    assert.equal(first.graph.nodes.length, 1)
    const hero = first.graph.nodes[0]
    assert.equal(hero.args.aspect_ratio, '1:1')
    assert.match(hero.args.prompt, /本屏无文字/)
    assert.doesNotMatch(hero.args.prompt, /卖点1/)
    const rest = compileMarket(spec, f, assets, 'image', val('proof')).request
    assert.equal(rest.graph.nodes[0].ref, 'screen2')
    assert.equal(rest.graph.nodes[0].args.aspect_ratio, '3:4')
    assert.deepEqual(rest.graph.nodes[0].args.market_refs.slice(-3), ['pose','lighting','anchor'])
    assert.equal(rest.graph.nodes[0].inputs.at(-1).from, 'slot:anchor_1')
    assert.match(rest.graph.nodes[0].args.prompt, /卖点2/)
    assert.match(rest.graph.nodes[0].args.prompt, /浅灰无缝背景/)
    assert.ok(checkMarketInputs(rest, 2))
    assert.ok(!checkMarketInputs(rest, 12))
    const doc = buildBoardDoc({graph: rest.graph}, {inputs: rest.bindings, steps: null}, {draft: true})
    const op = doc.elements.find(el => el.kind === 'op' && el.tool === 'generate_image')
    assert.deepEqual(op.args.market_refs, rest.graph.nodes[0].args.market_refs)
  }
})

test('layer copy keeps the background clean and restores the exact approved words as editable frame members', () => {
  const spec = formSpecs.get('garment_visual')
  const f = { ...defaults(spec), layerCopy: true, confirmed: [{ visual: '场景层：白色', copy: '主标题：“防水夹克”\n标签：宽松版型' }] }
  const image = { kind: 'image', url: '/storage/coat.jpg', width: 720, height: 1080 }
  const { request } = compileMarket(spec, f, { primary: [image] })
  const node = request.graph.nodes[0]
  assert.match(node.args.prompt, /本屏无文字/)
  assert.doesNotMatch(node.args.prompt, /防水夹克/)
  const { elements } = buildBoardDoc(request, { inputs: request.bindings, steps: [{ ref: node.ref, status: 'done', outputs: [image] }] })
  const frame = elements.find(el => el.kind === 'frame')
  assert.equal(frame.memberIds.length, 3)
  assert.deepEqual(elements.filter(el => el.kind === 'text').map(el => el.text), ['防水夹克', '宽松版型'])
})

test('print export stores one physical resolution chunk and converts millimeters to pixels', async () => {
  const { printPixels, pngDensity } = await load('lib/printExport')
  assert.equal(printPixels(25.4, 300), 300)
  const source = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/Z9sAAAAASUVORK5CYII=', 'base64')
  const first = new Uint8Array(await pngDensity(source, 150).arrayBuffer())
  const next = Buffer.from(await pngDensity(first, 300).arrayBuffer())
  assert.equal(next.length, source.length + 21)
  assert.equal(next.readUInt32BE(41), 11811)
})

test('recovering a first shot keeps the plan and never generates the first screen twice', async () => {
  const { proofPath, restoreProof } = await load('lib/marketSession')
  const val = name => ({ kind: 'image', url: '/storage/' + name + '.jpg' })
  const spec = formSpecs.get('garment_detail')
  const f = { ...defaults(spec), imageCount: 3, autoStitchLongImage: true, shots: [{}, { ratio: '4:5' }],
    confirmed: [1, 2, 3].map(i => ({ visual: '场景层：室内', copy: '文案' + i })) }
  const image = val('first')
  const first = compileMarket(spec, f, { primary: [val('coat')], model: [val('person')] }, 'image', 'first').request
  const run = { ...first, id: 'example', status: 'done', items: [{ inputs: first.bindings, final: [image], status: 'done' }] }
  run.meta.reviewId = 'plan'
  assert.equal(proofPath(run), '/apps/t/garment_detail?proof=example')
  const replay = restoreProof(spec, run)
  assert.equal(replay.reviewId, 'plan')
  assert.equal(replay.f.autoStitchLongImage, true)
  assert.equal(replay.f.shots[1].ratio, '4:5')
  assert.deepEqual(replay.f.confirmed, f.confirmed)
  assert.equal(restoreMarketRun(spec, run).f.confirmed, undefined)
  const rest = compileMarket(spec, replay.f, replay.assets, 'image', replay.proof).request
  assert.deepEqual(rest.graph.nodes.map(n => n.ref), ['screen2', 'screen3', 'long'])
  assert.deepEqual(rest.bindings.anchor_1, [image])
  assert.equal(rest.graph.nodes.at(-1).inputs[0].from, 'slot:anchor_1')
  for (const invalid of [{ status: 'running' }, { items: [] }, { app_id: 'market:garment_visual' },
    { meta: { ...run.meta, phase: 'rest' } }, { items: [{ ...run.items[0], final: [] }] }]) {
    assert.throws(() => restoreProof(spec, { ...run, ...invalid }))
  }
})

test('continuation includes editable labels on the approved first frame and keeps literal text', async () => {
  const { designCopyLines } = await load('lib/runToBoard')
  assert.deepEqual(designCopyLines('主标题“防水夹克”；标签“正面”“侧面”；补充文案：无。'), ['防水夹克', '正面', '侧面'])
  assert.deepEqual(designCopyLines('标签印花可选\n主标题：「保留，原文」'), ['标签印花可选', '保留，原文'])
  const spec = formSpecs.get('garment_visual')
  const confirmed = [1, 2, 3].map(i => ({ visual: '场景层：室内', copy: '主标题：第' + i + '张' }))
  const f = { ...defaults(spec), imageCount: 3, layerCopy: true, confirmed }
  const image = { kind: 'image', url: '/storage/hero.webp' }
  const { request } = compileMarket(spec, f, { primary: [{ ...image, url: '/storage/source.jpg' }] }, 'image', image)
  const steps = request.graph.nodes.map(node => ({ ref: node.ref, status: 'done', outputs: [image] }))
  const doc = buildBoardDoc(request, { inputs: request.bindings, steps })
  assert.deepEqual(doc.elements.filter(el => el.kind === 'text').map(el => el.text), ['第1张','第2张','第3张'])
  assert.equal(doc.elements.filter(el => el.kind === 'frame').length, 3)
})

test('white shots discard conflicting user copy and generated identities need a portrait first', () => {
  const assets = { primary: [{ kind: 'image', url: '/storage/coat.jpg' }] }
  const spec = formSpecs.get('garment_visual')
  const f = { ...defaults(spec), imageCount: 3, shots: [{ kind: '白底主图' }] }
  assert.equal(marketIssue(spec, f, assets).field, 'shots')
  const main = formSpecs.get('product_main')
  const fields = { ...defaults(main), shots: f.shots, productMainMode: 'specified', imageCount: 3,
    specifiedCopies: ['', '第二张', '第三张'], confirmed: [1, 2, 3].map(i => ({ visual: '海滩人像场景', copy: '系列' + i })) }
  const { request } = compileMarket(main, fields, assets)
  assert.equal(request.meta.input.specifiedCopies[0], '本屏无文字')
  assert.doesNotMatch(request.graph.nodes[0].args.prompt, /海滩|系列1/)
  assert.equal(fields.specifiedCopies[0], '')
})

test('preset covers and examples are unique WebPs and apply through their existing schemas', () => {
  const assets = new Set()
  for (const id of ['single', 'product_retouch']) {
    const spec = formSpecs.get(id)
    for (const [key, { title, values }] of Object.entries(spec.presetArt)) {
      if (id === 'single') assert.ok(spec.editPresets[title])
      for (const name in values) assert.ok(spec.fields.some(field => field.n === name))
      for (const kind of ['cover', 'example']) for (const size of ['', '-sm']) {
        const bytes = readFileSync('public/market/presets/' + key + '-' + kind + size + '.webp')
        assert.equal(bytes.subarray(8, 12).toString(), 'WEBP')
        assert.deepEqual([bytes.readUInt16LE(26), bytes.readUInt16LE(28)], size ? [480, 320] : [1200, 800])
        assets.add(bytes.toString('base64'))
      }
    }
  }
  assert.equal(assets.size, 28)
})

test('reference collection scope distinguishes matching codes and mixed-language search works', async () => {
  const { referenceName, referenceUrl, filterReferences } = await load('lib/referenceLibrary')
  const row = ['SPR-0001', '春季', '白 牛仔 迷你 半身裙', 'white denim mini skirt', '', 1366, 2048]
  assert.notEqual(referenceName('real', row), referenceName('anime', row))
  assert.notEqual(referenceUrl('real', row[0]), referenceUrl('anime', row[0]))
  for (const group of ['real', 'anime', 'portrait']) {
    for (const large of [true, false]) assert.match(referenceUrl(group, row[0], large), /^https:\/\/cdn\.example\.com\/assets\/creator\/references\/[0-9a-f]{8}\//)
    assert.throws(() => referenceUrl(group, '../invalid'))
  }
  assert.match(referenceUrl('real', row[0]), /thumbs/)
  assert.match(referenceUrl('anime', row[0], true), /anime\/img\//)
  assert.match(referenceUrl('portrait', 'abc', true), /portrait\/thumbs\//)
  assert.equal(filterReferences([row], '牛仔 SKIRT', '春季', '').length, 1)
  assert.equal(filterReferences([row], '迷你半身裙', '', '').length, 1)
  assert.equal(filterReferences([row], '牛仔', '冬季', '').length, 0)
  assert.equal(filterReferences([row], '', '', 'face').length, 0)
})

test('try-on binds an identity and one or two garment images in the same order for every edit', async () => {
  const { inputLabel, slots } = await load('lib/marketFlow')
  const spec = formSpecs.get('single')
  const f = { ...defaults(spec), prompt: spec.editPresets['搭配试穿'], singleEditSubMode: 'batch',
    singleBatchPairedMode: true, singleBatchUseRefs: false }
  const val = id => ({ kind: 'image', url: '/storage/' + id + '.jpg' })
  const primary = [val('alice'), val('jane')]
  assert.equal(inputLabel(spec, f, 'primary'), '试穿人物照片')
  assert.equal(slots(spec, f)[1].max, 2)
  assert.equal(marketIssue(spec, f, { primary }).field, 'aux')
  const assets = { primary, aux: [val('top'), val('pants')] }
  assert.equal(validateMarket(spec, f, assets), '')
  const { request } = compileMarket(spec, f, assets)
  for (const [i, node] of request.graph.nodes.entries()) {
    assert.deepEqual(node.inputs.map(input => input.from), ['slot:primary_' + (i + 1), 'slot:aux_1', 'slot:aux_2'])
  }
  assert.equal(request.meta.input.singleBatchPairedMode, false)
  assert.equal(request.meta.input.singleBatchUseRefs, true)
})

test('image editing opens with an empty custom instruction, including a fresh canvas', async () => {
  const { selectedEditPreset, slots } = await load('lib/marketFlow')
  const spec = formSpecs.get('single')
  const f = defaults(spec)
  assert.equal(f.prompt, '')
  assert.equal(selectedEditPreset(spec, f), 'custom')
  assert.deepEqual(slots(spec, f).map(s => s.zone), ['primary'])
  assert.equal(marketIssue(spec, f, { primary: photos(1) }).field, 'prompt')
  const op = marketDraft('single').elements.find(el => el.kind === 'op')
  assert.equal(op.args.instruction, '')
  assert.deepEqual(op.needs.map(input => input.port), ['image'])
  const { matchingEditors } = await load('lib/marketEditor')
  for (const term of ['隐形人台', '提取印花', '印花变体']) {
    assert.ok(matchingEditors(term).length > 0)
    assert.deepEqual(matchingTools(term), [])
  }
})

test('try-on keeps its two different input roles when the instruction is edited or replayed', async () => {
  const { selectedEditPreset } = await load('lib/marketFlow')
  const { tryOnForm } = await load('lib/referenceLibrary')
  const person = tryOnForm('portrait', { url: '/storage/portrait.webp' })
  const outfit = tryOnForm('anime', { url: '/storage/anime.webp' })
  assert.equal(person.recipeId, 'single')
  assert.equal(outfit.overrides.image.editPreset, 'outfit')
  const spec = formSpecs.get('single')
  const f = { ...defaults(spec), ...outfit.overrides.image, prompt: '按原姿势试穿整套服装。' }
  const assets = { ...person.values, ...outfit.values }
  assert.equal(marketIssue(spec, f, {}).field, 'primary')
  assert.equal(marketIssue(spec, f, person.values).field, 'aux')
  assert.equal(marketIssue(spec, f, { ...assets, aux: assets.primary }).field, 'aux')
  assert.equal(marketIssue(spec, f, { ...assets, aux: assets.aux.concat(assets.aux) }).field, 'aux')
  assert.equal(validateMarket(spec, f, assets), '')
  const draft = marketDraft('single', f, outfit.values)
  assert.equal(draft.elements.find(el => el.kind === 'op').needs[0].label, '试穿人物照片')
  const { request } = compileMarket(spec, f, assets)
  assert.equal(request.graph.nodes[0].args.instruction, f.prompt)
  assert.deepEqual(request.graph.nodes[0].inputs.map(link => link.from), ['slot:primary_1', 'slot:aux_1'])
  assert.equal(request.bindings.primary_1[0].url, '/storage/portrait.webp')
  assert.equal(request.bindings.aux_1[0].url, '/storage/anime.webp')
  const restored = restoreMarketRun(spec, { ...request, items: [{ inputs: request.bindings }] })
  assert.equal(selectedEditPreset(spec, restored.f), 'outfit')
  assert.deepEqual(compileMarket(spec, restored.f, restored.assets).request.graph, request.graph)
  const custom = { ...f, editPreset: 'custom', prompt: spec.editPresets['搭配试穿'] }
  assert.equal(selectedEditPreset(spec, custom), 'custom')
  assert.deepEqual(Object.keys(compileMarket(spec, custom, assets).request.bindings), ['primary_1'])
})

test('try-on keeps crop boundaries and framing across the form, canvas and replay', async () => {
  const { nodePreset, opSpecFor, buildOpRuns, invalidatedArgs } = await load('lib/opNodes')
  const spec = formSpecs.get('single')
  const f = { ...defaults(spec), editPreset: 'outfit', prompt: '粉色上装搭配薄荷绿裙' }
  const [person, shirt, skirt] = photos(3)
  const assets = { primary: [person], aux: [shirt, skirt] }
  const args = () => compileMarket(spec, f, assets).request.graph.nodes[0].args
  assert.equal(args().market_framing, 'full')
  assert.equal(args().market_top_keep, 100)
  assert.equal(args().market_bottom_keep, 100)
  shirt.label = '写实服装-春季-SPR-0102.webp'
  skirt.label = '写实服装-春季-SPR-0015.webp'
  assert.equal(args().market_top_keep, 30)
  assert.equal(args().market_bottom_keep, 73)
  f.outfitTopKeep = 33
  f.outfitFraming = 'upper'
  const { request } = compileMarket(spec, f, assets)
  const run = { ...request, items: [{ inputs: request.bindings }] }
  const restored = restoreMarketRun(spec, run)
  assert.deepEqual(compileMarket(spec, restored.f, restored.assets).request.graph, request.graph)
  delete run.meta.input.outfitFraming
  assert.equal(restoreMarketRun(spec, run).f.outfitFraming, 'original')
  const doc = marketDraft(spec.id, f, assets)
  const op = doc.elements.find(e => e.kind === 'op')
  const build = () => buildOpRuns(op, key => doc.elements.find(e => e.id === key))[0]
  assert.equal(opSpecFor(op), nodePreset('market:outfit'))
  assert.equal(build().args.market_framing, 'upper')
  assert.equal(build().args.market_top_keep, 33)
  assert.equal(build().args.market_bottom_keep, 73)
  assert.equal(invalidatedArgs(op, 'refs').market_top_keep, 100)
  assert.equal(invalidatedArgs(op, 'image').market_top_keep, 33)
  assert.deepEqual(build().args.market_refs, ['primary', 'aux', 'aux'])
  op.inputs.pop()
  assert.deepEqual(build().args.market_refs, ['primary', 'aux'])
  assert.equal(build().args.market_top_keep, undefined)
  op.inputs.pop()
  assert.match(build().error, /服装/)
  f.outfitBottomKeep = 1
  assert.equal(marketIssue(spec, f, assets)?.field, 'aux')
  assert.equal(compileMarket(spec, f, { primary: [person], aux: [shirt] }).request.graph.nodes[0].args.market_top_keep, undefined)
  f.editPreset = 'custom'
  assert.equal(args().market_framing, undefined)
  assert.equal(args().market_top_keep, undefined)
})

test('remaking one placement restores only its source, copy and output node', async () => {
  const { restoreMarketPlacement } = await load('lib/marketSession')
  const { spec, f, assets } = sample('promo_banner')
  Object.assign(f, { multiPlacement: true, placements: ['live', 'store'], mainTitle: '春日轻搭', subTitle: '短款外套' })
  const { request } = compileMarket(spec, f, assets)
  const run = { ...request, status: 'done', items: [{ inputs: request.bindings, final: photos(2) }] }
  const one = restoreMarketPlacement(spec, run, 'store')
  const remake = compileMarket(spec, one.f, one.assets).request
  assert.deepEqual(remake.bindings, request.bindings)
  assert.deepEqual(remake.meta.input.placements, ['store'])
  assert.equal(remake.meta.input.imageCount, 1)
  assert.equal(remake.graph.nodes.length, 1)
  assert.equal(remake.graph.nodes[0].args.market_placement, 'store')
  assert.equal(remake.graph.nodes[0].args.aspect_ratio, '2:1')
  assert.equal(remake.graph.nodes[0].args.prompt, request.graph.nodes[1].args.prompt)
  assert.deepEqual(run.meta.input.placements, ['live', 'store'])
  assert.throws(() => restoreMarketPlacement(spec, run, 'social'))
  assert.throws(() => restoreMarketPlacement(spec, { ...run, status: 'running' }, 'store'))
  run.graph.nodes[1].args.market_placement = 'live'
  assert.throws(() => restoreMarketPlacement(spec, run, 'store'))
  delete run.graph.nodes[1].args.market_placement
  assert.equal(restoreMarketPlacement(spec, run, 'store').f.imageCount, 1)
  run.items[0].final.pop()
  assert.throws(() => restoreMarketPlacement(spec, run, 'store'))
})

test('matching outfits need a shared ID, category and both keyword sets', async () => {
  const { matchingOutfit } = await load('lib/referenceLibrary')
  const row = ['SPR-0001', '春季', '白 外套', 'white coat', '', 1366, 2048]
  const pair = [...row.slice(0, 5), 512, 768]
  for (let i = 0; i < 4; i++) {
    const wrong = [...pair]
    wrong[i] += '-other'
    assert.equal(matchingOutfit(row, [wrong]), undefined)
  }
  assert.deepEqual(matchingOutfit(row, [pair]), pair)
})

test('campaign formats produce separate named canvas nodes and preserve order on reuse', () => {
  const { spec, f, assets } = sample('promo_banner')
  f.multiPlacement = true
  assert.equal(spec.placements.length, 8)
  assert.equal(new Set(spec.placements.map(p => p.id)).size, spec.placements.length)
  for (const p of spec.placements) assert.ok(spec.ratios.includes(p.ratio))
  for (let count = 1; count <= 5; count++) {
    const choices = spec.placements.slice(-count).reverse()
    f.placements = choices.map(p => p.id)
    assert.equal(marketIssue(spec, f, assets), undefined)
    assert.equal(imageCount(spec.id, f, assets), count)
    const { request } = compileMarket(spec, f, assets)
    assert.equal(request.meta.input.imageCount, count)
    assert.equal(request.graph.nodes.length, count)
    const ops = marketDraft(spec.id, f, assets).elements.filter(el => el.kind === 'op')
    for (const [i, placement] of choices.entries()) {
      const node = request.graph.nodes[i]
      assert.equal(node.args.aspect_ratio, placement.ratio)
      assert.equal(node.name, placement.label)
      assert.equal(ops[i].args.prompt, node.args.prompt)
      assert.equal(ops[i].args.aspect_ratio, placement.ratio)
      assert.equal(ops[i].name, placement.label)
      assert.ok(node.args.prompt.includes(placement.layout))
      assert.ok(!choices.some(p => p !== placement && node.args.prompt.includes(p.layout)))
      assert.deepEqual(node.inputs.map(link => link.from), ['slot:primary_1'])
    }
    const restored = restoreMarketRun(spec, { ...request, items: [{ inputs: request.bindings }] })
    assert.deepEqual(compileMarket(spec, restored.f, restored.assets).request.graph, request.graph)
  }
  for (const placements of [[], ['store', 'store'], ['live', 'invalid'], spec.placements.map(p => p.id)]) {
    assert.equal(marketIssue(spec, { ...f, placements }, assets).field, 'placements')
  }
  const normal = compileMarket(spec, { ...f, multiPlacement: false, aspectRatio: '4:3', imageCount: 2 }, assets).request
  assert.equal(normal.meta.input.placements, undefined)
  assert.deepEqual(normal.graph.nodes.map(n => n.args.aspect_ratio), ['4:3', '4:3'])
  assert.ok(normal.graph.nodes.every(n => !n.args.prompt.includes('单张投放要求')))
})

test('the gallery keeps one portrait and five ordered outfits across different collections', async () => {
  const { toggleLook, tryOnSelection } = await load('lib/referenceLibrary')
  const row = id => [id, '春季', '亚麻', 'linen', '', 600, 900]
  let tray = toggleLook([], 'real', row('SPR-01'))
  tray = toggleLook(tray, 'portrait', row('alice'))
  tray = toggleLook(tray, 'anime', row('SPR-01'))
  tray = toggleLook(tray, 'portrait', row('jane'))
  assert.deepEqual(tray.map(item => [item.group, item.row[0]]), [['portrait', 'jane'], ['real', 'SPR-01'], ['anime', 'SPR-01']])
  for (const id of ['b', 'c', 'd']) tray = toggleLook(tray, 'real', row(id))
  assert.equal(toggleLook(tray, 'real', row('e')), tray)
  tray = toggleLook(tray, 'real', row('SPR-01'))
  assert.equal(tray[1].group, 'anime')
  const assets = tray.map(({ group, row }) => ({ name: row[0], url: '/storage/' + group + '/' + row[0] + '.webp' }))
  const setup = tryOnSelection(assets[0], assets.slice(1))
  assert.equal(setup.overrides.image.outfitMode, 'compare')
  assert.equal(setup.overrides.image.outfitScene, 'studio')
  assert.equal(setup.values.primary[0].label, 'jane')
  assert.deepEqual(setup.values.aux.map(v => v.label), ['SPR-01', 'b', 'c', 'd'])
  assert.equal(tryOnSelection(undefined, assets.slice(1, 2)).overrides.image.outfitMode, undefined)
})

test('each comparison edits the same person with one whole outfit on the form and native canvas', async () => {
  const spec = formSpecs.get('single')
  const { buildOpRuns, opSpecFor, nodeParamValue } = await load('lib/opNodes')
  const { slots } = await load('lib/marketFlow')
  const f = { ...defaults(spec), editPreset: 'outfit', outfitMode: 'compare', outfitScene: 'window', prompt: '自然试穿',
    outfitTopKeep: 20, outfitBottomKeep: 42, singleBatchPairedMode: true, imageCount: 4 }
  const [person, ...clothes] = photos(7)
  assert.equal(slots(spec, f)[1].max, 5)
  assert.equal(imageCount('single', f, {}), 0)
  for (const n of [1, 2, 5]) {
    const assets = { primary: [person], aux: clothes.slice(0, n) }
    assert.equal(validateMarket(spec, f, assets), '')
    const { request } = compileMarket(spec, f, assets)
    assert.equal(request.graph.nodes.length, n)
    assert.equal(request.meta.input.outfitTopKeep, undefined)
    assert.equal(checkMarketInputs(request, 2), undefined)
    assert.equal(checkMarketInputs(request, 1).field, 'modelId')
    const doc = marketDraft('single', f, assets)
    const ops = doc.elements.filter(el => el.kind === 'op')
    assert.equal(ops.length, n)
    for (const [i, node] of request.graph.nodes.entries()) {
      assert.deepEqual(node.inputs.map(v => v.from), ['slot:primary_1', 'slot:aux_' + (i + 1)])
      assert.deepEqual(node.args.market_refs, ['primary', 'aux'])
      assert.equal(node.args.market_top_keep, undefined)
      assert.equal(node.args.market_bottom_keep, undefined)
      assert.equal(node.args.market_scene, 'window')
      const op = ops[i]
      const lookup = id => doc.elements.find(el => el.id === id)
      const [exec] = buildOpRuns(op, lookup)
      assert.equal(exec.error, undefined)
      assert.deepEqual(exec.refIds.map(key => lookup(key).url), [person.url, clothes[i].url])
      assert.equal(exec.args.market_scene, 'window')
      assert.equal(nodeParamValue({ market_framing: 'full' }, 'market_scene'), 'auto')
      assert.ok(opSpecFor(op).params.some(p => p.key === 'market_scene'))
      op.args.market_framing = 'original'
      assert.equal(buildOpRuns(op, lookup)[0].args.market_scene, undefined)
    }
    const empty = marketDraft('single', f, { aux: assets.aux }).elements.filter(el => el.kind === 'op')
    assert.equal(empty.length, n)
    assert.equal(new Set(empty.map(el => el.needs[0].slot)).size, 1)
  }
  const assets = { primary: [person], aux: clothes.slice(0, 2) }
  assert.equal(compileMarket(spec, { ...f, outfitFraming: 'original' }, assets).request.graph.nodes[0].args.market_scene, undefined)
  assert.equal(marketIssue(spec, f, { ...assets, aux: clothes }).field, 'aux')
  assert.equal(marketIssue(spec, f, { ...assets, aux: [clothes[0], clothes[0]] }).field, 'aux')
  assert.equal(marketIssue(spec, f, { ...assets, aux: [person] }).field, 'aux')
  assert.equal(marketIssue(spec, { ...f, outfitScene: 'other' }, assets).field, 'outfitScene')
  const ordinary = compileMarket(spec, { ...f, editPreset: 'custom' }, assets).request
  assert.equal(ordinary.graph.nodes.length, 4)
  assert.equal(ordinary.graph.nodes[0].args.market_scene, undefined)
  assert.equal(ordinary.meta.input.outfitMode, undefined)
  const mix = compileMarket(spec, { ...f, outfitMode: 'mix' }, assets).request
  assert.equal(mix.graph.nodes[0].args.market_top_keep, 20)
})

test('isolated outfit remakes recover exactly the selected garment even with partial failures', async () => {
  const { restoreOutfit, outfitResults } = await load('lib/marketSession')
  const spec = formSpecs.get('single')
  const [person, coat, skirt] = photos(3)
  const f = { ...defaults(spec), editPreset: 'outfit', outfitMode: 'compare', prompt: '试穿', outfitScene: 'studio' }
  const { request } = compileMarket(spec, f, { primary: [person], aux: [coat, skirt] })
  const result = { kind: 'image', url: '/storage/second-result.jpg' }
  const item = { inputs: request.bindings, final: [result], steps: [
    { ref: 'screen2', status: 'done', outputs: [result] }, { ref: 'screen1', status: 'failed' },
  ] }
  const run = { ...request, status: 'failed', items: [item] }
  assert.deepEqual(outfitResults(run).map(r => r.image), [undefined, result])
  const restored = restoreOutfit(spec, run, '2')
  assert.deepEqual(restored.assets, { primary: [person], aux: [skirt] })
  assert.equal(restored.f.outfitScene, 'studio')
  assert.equal(compileMarket(spec, restored.f, restored.assets).request.graph.nodes.length, 1)
  assert.equal(restoreMarketRun(spec, run).assets.aux.length, 2)
  for (const invalid of ['0', '-1', '3', '02', '', '1.0']) assert.throws(() => restoreOutfit(spec, run, invalid))
  assert.throws(() => restoreOutfit(spec, { ...run, status: 'running' }, '1'))
  run.graph.nodes[1].inputs[1].from = 'slot:aux_1'
  assert.throws(() => restoreOutfit(spec, run, '2'))
  assert.deepEqual(outfitResults(run), [])
})

test('output frames follow submitted ratios, not later form edits or analysis nodes', async () => {
  const { marketFrames } = await load('lib/marketFrames')
  const spec = formSpecs.get('text_to_image')
  const input = { ...defaults(spec), prompt: '城市', imageCount: 3, aspectRatio: '16:9' }
  const { request } = compileMarket(spec, input, {})
  input.aspectRatio = '3:4'
  assert.deepEqual(marketFrames(request.graph, {}, input).map(frame => frame.ratio), [16 / 9, 16 / 9, 16 / 9])
  assert.deepEqual(marketFrames(undefined, {}, input).map(frame => frame.ratio), [.75, .75, .75])
  const graph = {
    nodes: [
      { ref: 'plan', tool: 'analyze_image' },
      { ref: 'a', args: { aspect_ratio: '4:5' } },
      { ref: 'b', args: { aspect_ratio: '1:1' } },
    ],
    outputs: { final: 'node:b,node:a' },
  }
  assert.deepEqual(marketFrames(graph, {}).map(frame => frame.ratio), [1, .8])
})

test('automatic previews use the corresponding source dimensions for each image', async () => {
  const { marketFrames } = await load('lib/marketFrames')
  const graph = {
    nodes: ['primary_2','primary_1'].map((key, i) => ({
      ref: 'edit' + i, tool: 'edit_image', args: {}, inputs: [{ from: 'slot:' + key }],
    })),
  }
  const inputs = { primary_1: [{ width: 720, height: 1080 }], primary_2: [{ width: 1024, height: 512 }] }
  assert.deepEqual(marketFrames(graph, inputs, { aspectRatio: 'auto' }).map(frame => frame.ratio), [2, 2 / 3])
  assert.equal(marketFrames(undefined, {}, { aspectRatio: '0:0' })[0].ratio, 1)
})

test('every single editor shortcut round trips through its own address and draft', async () => {
  const { editorDraftScope, editorRoute, editorShortcuts, editorKey, marketPath, matchingEditors } = await load('lib/marketEditor')
  const spec = formSpecs.get('single')
  const unique = new Set()
  assert.equal(editorRoute('bad-key'), undefined)
  assert.equal(marketPath('single'), '/apps/t/single')
  assert.equal(editorKey(defaults(spec)), 'custom')
  assert.equal(matchingEditors('一人多套')[0].to, '/apps/edit/outfit-compare')
  for (const key of Object.keys(spec.presetArt)) {
    assert.equal(editorRoute(key).title, spec.presetArt[key].title)
    assert.equal(editorRoute('batch-' + key).fields.singleEditSubMode, 'batch')
  }
  for (const { key, to } of editorShortcuts) {
    const fields = { ...defaults(spec), ...editorRoute(key).fields }
    assert.equal(editorKey(fields), key)
    assert.equal(marketPath('single', fields), to)
    assert.equal(editorKey({ ...fields, prompt: '独立填写的处理要求' }), key)
    unique.add(to)
  }
  assert.equal(unique.size, editorShortcuts.length)
  const scopes = editorShortcuts.flatMap(({ key }) => ['', 'run-1'].map(src => editorDraftScope(key, src)))
  assert.equal(new Set(scopes).size, scopes.length)
  assert.equal(editorDraftScope('custom', ''), editorDraftScope(undefined, ''))
  for (const feature of [undefined, 'custom', 'outfit']) {
    const scopes = [null, 'task-A', 'task-B'].map(id => editorDraftScope(feature, '', id))
    assert.equal(new Set(scopes).size, 3)
    assert.ok(!scopes.includes(editorDraftScope(feature, 'task-A')))
    assert.equal(editorDraftScope(feature, 'task-A', 'task-B'), editorDraftScope(feature, 'task-A'))
  }
  assert.equal(editorRoute('batch-replace-clothing').fields.action, 'replace_clothing')
  assert.equal(editorRoute('batch-translate').fields.action, 'translate')
})

test('preview and infinite canvas use the same tool ports for all schema applications', async () => {
  const { marketCanvas } = await load('lib/marketCanvas')
  for (const [id] of formSpecs) {
    const request = marketTemplate(id).request
    const { cards, byId, edges, center } = marketCanvas(request, 1050, 700)
    assert.ok(Number.isFinite(center.x) && Number.isFinite(center.y), id)
    const nodes = cards.filter(c => c.role === 'operation')
    assert.equal(nodes.length, request.graph.nodes.length, id)
    assert.equal(cards.filter(c => c.role === 'output').length, nodes.length, id)
    assert.ok(edges.every(e => byId.has(e.source) && byId.has(e.target)), id)
    const bindings = Object.fromEntries(Object.keys(request.bindings).map((key, i) => [key, [photos(i + 1)[i]]]))
    const saved = buildBoardDoc(request, { inputs: bindings, steps: null }, { draft: true })
    const ops = saved.elements.filter(el => el.kind === 'op')
    const ports = op => op.inputs.map(i => [i.port, !!i.fromOp])
    assert.deepEqual(nodes.map(n => ports(n.element)), ops.map(ports), id)
    assert.equal(edges.length, request.graph.nodes.reduce((sum, node) => sum + node.inputs.length + 1, 0), id)
    assert.equal(new Set(edges.map(e => e.id)).size, edges.length, id)
  }
})

test('preview holds required slots for incomplete pairs without changing the submitted inputs', async () => {
  const { previewRequest, marketCanvas } = await load('lib/marketCanvas')
  const spec = formSpecs.get('single')
  const f = { ...defaults(spec), singleEditSubMode: 'batch', action: 'replace_clothing', singleBatchPairedMode: true }
  const [a, b, c] = photos(3)
  const assets = { primary: [a, b], aux: [c] }
  const request = previewRequest(spec, f, assets)
  const result = marketCanvas(request, 900, 720)
  assert.equal(request.graph.nodes.length, 2)
  assert.equal(result.edges.length, 6)
  assert.equal(result.byId.get('slot-aux_2').url, '')
  assert.deepEqual(result.byId.get('op-screen2').inputs.map(i => i.elementId), ['slot-primary_2', 'slot-aux_2'])
  assert.deepEqual(assets.aux, [c])
  assert.equal(marketIssue(spec, f, assets).field, 'aux')
})

test('live try-on lineage survives polling, failed frames and re-editing only the selected result', async () => {
  const { marketCanvas } = await load('lib/marketCanvas')
  const { editMarketImage, canRemakeFrame } = await load('lib/marketSession')
  const spec = formSpecs.get('single')
  const f = { ...defaults(spec), editPreset: 'outfit', outfitMode: 'compare', prompt: '自然试穿' }
  const [person, set1, set2, result] = photos(4)
  const request = compileMarket(spec, f, { primary: [person], aux: [set1, set2] }).request
  const item = { inputs: request.bindings, progress: { ref: 'screen1', pct: 36 }, steps: [
    { ref: 'screen2', status: 'done', outputs: [result] },
  ] }
  const run = { ...request, items: [item], status: 'running' }
  const canvas = () => marketCanvas({ ...request, run }, 980, 700)
  const before = marketCanvas(request, 980, 700)
  const live = canvas()
  assert.equal(live.byId.get('op-screen1').progress, 36)
  const pending = canvas => canvas.cards.filter(card => card.pending).map(card => card.key)
  assert.deepEqual(pending(before), [])
  assert.deepEqual(pending(live), ['screen1'])
  assert.equal(live.byId.get('result-screen1').url, '')
  assert.equal(live.byId.get('result-screen2').url, result.url)
  assert.equal(live.edges.filter(e => e.className.includes('edge-running')).length, 3)
  assert.deepEqual(live.cards.find(c => c.element.id === 'result-screen2').sources.map(c => c.file), [person, set2])
  assert.ok(live.cards.every(c => c.element.y + c.element.h - live.center.y < 290))
  assert.equal(canRemakeFrame(run), false)
  run.status = 'failed'
  item.steps.push({ ref: 'screen1', status: 'failed' })
  item.final = [result]
  const end = canvas()
  assert.deepEqual([...before.byId.keys()], [...end.byId.keys()])
  assert.equal(end.byId.get('op-screen1').status, 'error')
  assert.deepEqual(pending(end), [])
  assert.equal(end.byId.get('result-screen1').url, '')
  assert.throws(() => editMarketImage(spec, run, 'screen1'))
  assert.throws(() => editMarketImage(spec, { ...run, app_id: 'other' }, 'screen2'))
  const edit = editMarketImage(spec, run, 'screen2')
  assert.deepEqual(edit.assets, { primary: [result] })
  assert.equal(edit.f.prompt, '')
  assert.equal(edit.f.imageCount, 1)
})

test('targeted remake follows original paired slots and isolates each numbered prompt', async () => {
  const { restoreMarketFrame } = await load('lib/marketSession')
  const spec = formSpecs.get('single')
  const f = { ...defaults(spec), singleEditSubMode: 'batch', action: 'custom', singleBatchPairedMode: true,
    singleBatchUseRefs: true, singlePromptMode: 'grouped', singleGroupedPrompts: ['第一张', '第二张'] }
  const [a, b, c, d] = photos(4)
  const { request } = compileMarket(spec, f, { primary: [a,b], aux: [d,c] })
  const run = { ...request, items: [{ inputs: request.bindings }], status: 'failed' }
  const one = restoreMarketFrame(spec, run, 'screen2')
  const retry = compileMarket(spec, one.f, one.assets).request
  assert.equal(one.frameNumber, 2)
  assert.deepEqual(one.assets, { primary: [b], aux: [c] })
  assert.equal(retry.graph.nodes.length, 1)
  assert.equal(retry.graph.nodes[0].args.instruction, '第二张')
  assert.deepEqual(retry.bindings, { primary_1: [b], aux_1: [c] })
  assert.throws(() => restoreMarketFrame(spec, run, 'screen3'))
  assert.throws(() => restoreMarketFrame(spec, { ...run, status: 'running' }, 'screen1'))
  run.graph.nodes[1].inputs[1].from = 'node:screen1'
  assert.throws(() => restoreMarketFrame(spec, run, 'screen2'))
})

test('independent text generation can recreate a single frame, dependent detail graphs cannot', async () => {
  const { canRemakeFrame, restoreMarketFrame } = await load('lib/marketSession')
  const spec = formSpecs.get('text_to_image')
  const f = { ...defaults(spec), singlePromptMode: 'grouped', singleGroupedPrompts: ['主视觉', '细节'], imageCount: 2 }
  const request = compileMarket(spec, f, {}).request
  const one = restoreMarketFrame(spec, { ...request, items: [{ inputs: {} }], status: 'done' }, 'screen2')
  const retry = compileMarket(spec, one.f, one.assets).request
  assert.equal(retry.graph.nodes.length, 1)
  assert.match(retry.graph.nodes[0].args.prompt, /^细节/)
  const detail = marketTemplate('garment_detail').request
  assert.equal(canRemakeFrame({ ...detail, items: [{ inputs: detail.bindings }], status: 'done' }), false)
})


test('list links keep the editor address without exposing the form snapshot', async () => {
  const { editorRoute, marketRunPath } = await load('lib/marketEditor')
  const spec = formSpecs.get('single')
  const fields = { ...defaults(spec), ...editorRoute('outfit-compare').fields }
  const { request } = compileMarket(spec, fields, { primary: photos(1), aux: photos(3).slice(1) })
  const { input, ...meta } = request.meta
  assert.equal(meta.editor, 'outfit-compare')
  assert.equal(marketRunPath({ app_id: request.app_id, meta }), '/apps/edit/outfit-compare')
  assert.equal(marketRunPath({ app_id: request.app_id, meta: { input } }), '/apps/edit/outfit-compare')
  assert.equal(marketRunPath({ app_id: request.app_id, meta: { editor: '../../example' } }), '/apps/t/single')
})

test('pose previews and imports keep the same viewpoint and distinguish white models from depth maps', async () => {
  const { referenceName, referenceUrl, matchesReference, filterReferences, poseForm } = await load('lib/referenceLibrary')
  const id = 'full_single_P001_front'
  const row = [id, '全身', '后仰坐 · 正面', '坐姿', '正面', 0, 0]
  assert.deepEqual(filterReferences([row], 'P001 坐姿', '全身', '正面'), [row])
  assert.deepEqual(filterReferences([row], '', '全身', '侧面'), [])
  for (const large of [true, false]) {
    const folder = large ? '/img/' : '/thumbs/'
    assert.match(referenceUrl('pose', id, large), /^https:\/\/cdn\.example\.com\/assets\/creator\/references\/[0-9a-f]{8}\//)
    assert.match(referenceUrl('pose', id, large, true), /^https:\/\/cdn\.example\.com\/assets\/creator\/references\/[0-9a-f]{8}\//)
    assert.ok(referenceUrl('pose', id, large).endsWith(folder + id + (large ? '.png' : '.jpg')))
    assert.ok(referenceUrl('pose', id, large, true).endsWith(folder + 'depth/' + id + '.webp'))
  }
  const name = referenceName('pose', row)
  const asset = { name: 'renamed.png', tags: name.slice(0, -4), url: '/uploads/pose.png' }
  assert.ok(matchesReference(asset, name))
  assert.ok(!matchesReference(asset, referenceName('pose', row, true)))
  assert.equal(poseForm(asset).overrides.image.editPreset, 'pose')
  assert.equal(poseForm(asset).values.aux[0].url, asset.url)
})

test('pose framing follows the reference in forms, restored jobs and native canvas edits', async () => {
  const { editorRoute } = await load('lib/marketEditor')
  const { buildOpRuns } = await load('lib/opNodes')
  const spec = formSpecs.get('single')
  const f = { ...defaults(spec), ...editorRoute('pose').fields }
  const [person, depth] = photos(2)
  const assets = { primary: [person], aux: [depth] }
  assert.equal(f.singleBatchUseRefs, true)
  assert.equal(f.poseFraming, 'reference')
  assert.equal(validateMarket(spec, f, assets), '')
  assert.equal(marketIssue(spec, { ...f, poseFraming: 'invalid' }, assets).field, 'poseFraming')
  for (const [poseFraming, pattern] of [['reference', /图2的景别.*从头顶到双脚/], ['full', /全身入镜/], ['original', /保持图1的取景范围/]]) {
    const fields = { ...f, poseFraming }
    const { request } = compileMarket(spec, fields, assets)
    const { args } = request.graph.nodes[0]
    assert.deepEqual(args.market_refs, ['primary', 'pose'])
    assert.match(args.instruction, pattern)
    assert.doesNotMatch(args.instruction, /自然侧身行走/)
    assert.equal(args.instruction.includes('允许改变图1构图'), poseFraming !== 'original')
    const state = restoreMarketRun(spec, { ...request, items: [{ inputs: request.bindings }] })
    assert.equal(state.f.poseFraming, poseFraming)
    const doc = marketDraft('single', state.f, state.assets)
    const lookup = key => doc.elements.find(el => el.id === key)
    const [exec] = buildOpRuns(doc.elements.find(el => el.kind === 'op'), lookup)
    assert.equal(exec.error, undefined)
    assert.deepEqual(exec.refIds.map(key => lookup(key).url), [person.url, depth.url])
    assert.deepEqual(exec.args.market_refs, args.market_refs)
    assert.equal(exec.args.instruction, args.instruction)
  }
  const legacy = { ...f, editPreset: '', prompt: '仅参考辅助图中的身体姿势和朝向。保留原图人物的身份、五官、发型、服装、背景和光线，忽略参考图中的材质与颜色。' }
  assert.match(compileMarket(spec, legacy, assets).request.graph.nodes[0].args.instruction, /图2的景别/)
  const plain = compileMarket(spec, { ...f, editPreset: 'custom' }, assets).request.graph.nodes[0].args
  assert.deepEqual(plain.market_refs, ['primary', 'aux'])
  assert.equal(plain.instruction, f.prompt)
  const solo = compileMarket(spec, f, { primary: [person] }).request.graph.nodes[0].args
  assert.deepEqual(solo.market_refs, ['primary'])
  assert.doesNotMatch(solo.instruction, /图2|姿势参考图/)
})

test('paired pose batches keep one pose per person and preserve custom directions', async () => {
  const { editorRoute } = await load('lib/marketEditor')
  const spec = formSpecs.get('single')
  const f = { ...defaults(spec), ...editorRoute('batch-pose').fields, singleBatchPairedMode: true, prompt: '目视前方' }
  const assets = { primary: photos(2), aux: photos(4).slice(2) }
  assets.aux[0].label = '姿势深度图-full_single_P001_front.webp'
  assets.aux[1].label = '姿势白模-upper80v2_P002_side.png'
  assert.equal(validateMarket(spec, f, assets), '')
  const { request } = compileMarket(spec, f, assets)
  assert.equal(request.graph.nodes.length, 2)
  for (const [i, node] of request.graph.nodes.entries()) {
    assert.deepEqual(node.inputs.map(v => v.from), ['slot:primary_' + (i + 1), 'slot:aux_' + (i + 1)])
    assert.deepEqual(node.args.market_refs, ['primary', 'pose'])
    assert.match(node.args.instruction, /^目视前方/)
    assert.match(node.args.instruction, i ? /图2为半身姿势图/ : /图2为全身姿势图.*全身入镜/)
    if (i) assert.doesNotMatch(node.args.instruction, /全身入镜/)
  }
  const keep = compileMarket(spec, { ...f, poseFraming: 'original' }, assets).request
  assert.match(keep.graph.nodes[0].args.instruction, /保持图1的取景范围/)
  assert.doesNotMatch(keep.graph.nodes[0].args.instruction, /全身入镜/)
})

test('preview replacements address one form image and exclude linked upstream images', async () => {
  const { canvasInputTarget } = await load('lib/marketCanvas')
  const fields = { skuVariants: [{ id: 'blue' }, { id: 'yellow' }] }
  for (const key of ['primary', 'aux', 'model', 'reference']) {
    assert.deepEqual(canvasInputTarget(key + '_2', fields), { field: key, index: 1 })
  }
  assert.deepEqual(canvasInputTarget('variant1_3', fields), { field: 'yellow', index: 2 })
  for (const key of ['variant2_1', 'primary_0', 'anchor_1', 'screen1']) assert.equal(canvasInputTarget(key, fields), undefined)
})

test('story shots bind shared and overridden roles, persist and remake only the requested frame', async () => {
  const { restoreMarketFrame } = await load('lib/marketSession')
  const { spec, f } = sample('story_frames')
  assert.equal(f.imageCount, 3)
  const [model, aux, primary, prop] = photos(4)
  const assets = { model: [model], aux: [aux], primary: [primary], primary2: [prop] }
  const { storyOpticsNote } = await load('lib/storyFrames')
  Object.assign(f.frames[1], { model: 'off', primary: 'own', angle: '俯拍', action: '花瓣落在包上', focal_mm: '85', aperture: '1.8' })
  assert.equal(storyOpticsNote(f.frames[0]), '')
  assert.match(storyOpticsNote(f.frames[1]), /全画幅等效焦距 85 mm、光圈 f\/1.8/)
  assert.match(validateMarket(spec, { ...f, frames: [{ ...f.frames[0], aperture: 'x' }] }, assets), /光圈/)
  assert.match(validateMarket(spec, f, { ...assets, primary2: [] }), /镜头 2/)
  assert.match(validateMarket(spec, f, { ...assets, primary2: [aux] }), /不同/)
  assert.match(marketIssue(spec, f, assets, 2).message, /上限/)
  const { request } = compileMarket(spec, f, assets)
  const [a, b, c] = request.graph.nodes
  assert.deepEqual(a.args.market_refs, ['model', 'scene', 'primary'])
  assert.deepEqual(c.inputs, a.inputs)
  assert.deepEqual(b.inputs.map(r => r.from), ['slot:aux_1', 'slot:primary2_1'])
  assert.deepEqual(b.args.market_refs, ['scene', 'primary'])
  assert.deepEqual([a, b, c].map(n => [n.args.focal_mm, n.args.aperture]), [['auto', 'auto'], ['85', '1.8'], ['auto', 'auto']])
  assert.doesNotMatch(b.args.prompt, /85 mm|f\/1.8/)
  assert.match(b.args.prompt, /俯拍\n本镜头动作：花瓣落在包上/)
  assert.doesNotMatch(c.args.prompt, /花瓣/)
  const run = { ...request, items: [{ inputs: request.bindings }], status: 'done' }
  const full = restoreMarketRun(spec, run)
  assert.deepEqual(compileMarket(spec, full.f, full.assets).request.graph, request.graph)
  const one = restoreMarketFrame(spec, run, 'screen2')
  const remade = compileMarket(spec, one.f, one.assets).request
  assert.equal(one.frameNumber, 2)
  assert.equal(remade.graph.nodes.length, 1)
  assert.deepEqual(remade.graph.nodes[0].args, b.args)
  assert.deepEqual(remade.bindings, { aux_1: [aux], primary1_1: [prop] })
  assert.deepEqual(run.graph.nodes.map(n => n.ref), ['screen1', 'screen2', 'screen3'])
  const oldStorage = globalThis.sessionStorage
  let stored
  globalThis.sessionStorage = { setItem: (_, v) => { stored = v }, getItem: () => stored }
  try {
    assert.ok(writeMarketDraft('test', { f, assets }))
    assert.deepEqual(readMarketDraft('test', spec).assets.primary2, [prop])
  } finally { globalThis.sessionStorage = oldStorage }
  f.imageCount = 1
  f.frames[0].primary = 'off'
  const smaller = compileMarket(spec, f, assets).request
  assert.deepEqual(Object.keys(smaller.bindings), ['model_1', 'aux_1'])
  assert.equal(smaller.meta.input.frames.length, 1)
  assert.equal(validateMarket(spec, f, {}), '')
  assert.equal(validateMarket(spec, { ...f, story: '' }, {}).includes('故事'), true)
})

test('curve processing keeps source order and previews are not mistaken for generated files', async () => {
  const { marketCanvas } = await load('lib/marketCanvas')
  const { restoreMarketFrame } = await load('lib/marketSession')
  const { spec, f } = sample('tone_curve')
  const assets = { primary: photos(14) }
  assert.match(validateMarket(spec, f, { primary: photos(15) }), /14/)
  assert.match(validateMarket(spec, { ...f, curve: [0, 40, 256, 230, 255] }, assets), /曲线/)
  const { request } = compileMarket(spec, f, assets)
  assert.equal(request.graph.nodes.length, 14)
  for (const [i, node] of request.graph.nodes.entries()) {
    assert.equal(node.tool, 'transform_image')
    assert.equal(node.args.operation, 'curves')
    assert.equal(node.args.curve_high, 208)
    assert.equal(node.inputs[0].from, 'slot:primary_' + (i + 1))
  }
  const { cards } = marketCanvas(request, 1200, 920)
  const previews = cards.filter(c => c.role === 'output')
  assert.equal(previews.length, 14)
  assert.ok(previews.every(c => c.previewCurve && !c.file && c.status === '实时预览'))
  assert.ok(cards.filter(c => c.role === 'operation').every(c => c.status === '实时预览' && c.element.status === 'success'))
  const run = { ...request, items: [{ inputs: request.bindings }], status: 'done' }
  const one = restoreMarketFrame(spec, run, 'screen14')
  assert.deepEqual(one.assets.primary, [assets.primary[13]])
  assert.equal(compileMarket(spec, one.f, one.assets).request.graph.nodes.length, 1)
})

test('parallel shots have independent live progress and can appear out of order', async () => {
  const { marketCanvas } = await load('lib/marketCanvas')
  const { spec, f } = sample('story_frames')
  f.imageCount = 3
  const req = compileMarket(spec, f, {}).request
  const steps = [{ ref: 'screen1', pct: 22 }, { ref: 'screen2', pct: 48 }]
  const item = { status: 'running', inputs: {}, active_steps: steps, progress: steps[0], steps: [] }
  const run = { ...req, items: [item], status: 'running' }
  const board = () => marketCanvas({ ...req, run }, 1080, 780)
  const first = board()
  assert.deepEqual([1, 2, 3].map(i => first.byId.get('op-screen' + i).progress), [22, 48, undefined])
  assert.equal(first.edges.filter(e => e.className.includes('edge-running')).length, 2)
  assert.deepEqual(first.cards.filter(c => c.role === 'output').map(c => c.status), ['生成中', '生成中', '等待执行'])
  item.steps.push({ ref: 'screen2', attempt: 1, status: 'failed', error: 'provider timeout' })
  item.active_steps[1].attempt = 2
  const retry = board()
  assert.equal(retry.byId.get('op-screen2').progress, 48)
  assert.equal(retry.byId.get('op-screen2').status, 'running')
  item.active_steps = steps.slice(0, 1)
  const [file] = photos(1)
  item.steps.push({ ref: 'screen2', status: 'done', outputs: [file] })
  const next = board()
  assert.equal(next.byId.get('op-screen1').progress, 22)
  assert.equal(next.byId.get('result-screen2').url, file.url)
  assert.equal(next.byId.get('result-screen1').url, '')
  item.active_steps = []
  assert.equal(board().byId.get('op-screen1').status, 'idle')
})

test('search indexes all media tools and matches editor aliases case-insensitively', async () => {
  const { matchingEditors } = await load('lib/marketEditor')
  for (const term of ['一键白底', '图片翻译', '视频去水印']) {
    assert.ok(matchingTools(term).length > 0, `expected media tool match for ${term}`)
  }
  assert.ok(matchingEditors('图片编辑').some(item => item.key === 'custom'))
  assert.deepEqual(matchingEditors('BATCH'), matchingEditors('batch'))
})

test('screen planning preserves main title on empty subtitle and avoids shotCopies length mismatch', async () => {
  const { parseScreens } = await load('lib/marketFlow')
  const parsed = parseScreens('【第1屏 · 主图】\n文案层：\n主标题：夏季防晒衣\n副标题：本屏无文字\n场景层：户外阳光模特\n【第2屏 · 场景】\n文案层：本屏无文字\n场景层：极简棚拍', 2)
  assert.equal(parsed.length, 2)
  assert.match(parsed[0].copy, /夏季防晒衣/)
  assert.equal(parsed[1].copy, '本屏无文字')
  const { spec, f, assets } = sample('product_main')
  f.productMainMode = 'specified'
  f.shots = [{ kind: '细节特写' }, { kind: '白底主图' }, { kind: '白底主图' }]
  f.imageCount = 3
  f.specifiedCopies = ['防晒冰感']
  assert.equal(validateMarket(spec, f, assets), '')
  const { request } = compileMarket(spec, f, assets)
  assert.deepEqual(request.meta.input.specifiedCopies, ['防晒冰感', '本屏无文字', '本屏无文字'])
})

test('batch_upscale preserves 4K default, video duration compiles as number, and sku labels variant 1', async () => {
  const { marketInitial } = await load('lib/marketInitial')
  const { compileRecipe } = await load('lib/flowGraph')
  assert.equal(marketInitial('batch_upscale').resolution, '4K')
  const compiled = compileRecipe({
    id: 'video_test', name: 'video', desc: 'video', inputs: [],
    nodes: [{ ref: 'v1', tool: 'generate_video', args: { prompt: 'demo', duration: '10' }, links: [] }],
  })
  assert.equal(compiled.nodes[0].args.duration, 10)
  const skuDraft = marketDraft('sku', { skuVariants: [{ id: 'v0', name: '樱花粉', copy: '限量版', assetIds: [] }] }, { primary: [{ kind: 'image' }], v0: [{ kind: 'image' }] })
  assert.ok(skuDraft.elements.some(el => el.kind === 'op' && el.needs?.some(n => n.label === '变体图 1')))
})

test('partial-failure promo_banner allows single-placement remake and model_swap defaults/cost stay accurate', async () => {
  const { restoreMarketPlacement } = await load('lib/marketSession')
  const { nodeParamValue, patchNodeArgs } = await load('lib/opNodes')
  const { estimateTool } = await load('lib/cost')
  const { spec, f, assets } = sample('promo_banner')
  Object.assign(f, { multiPlacement: true, placements: ['live', 'store'] })
  const { request } = compileMarket(spec, f, assets)
  const partialRun = { ...request, status: 'failed', items: [{ inputs: request.bindings, final: photos(1) }] }
  const one = restoreMarketPlacement(spec, partialRun, 'store')
  assert.deepEqual(one.f.placements, ['store'])
  assert.equal(nodeParamValue({ mode: 'model_swap' }, 'keep'), 'hair_outfit')
  assert.equal(nodeParamValue({ mode: 'model_swap' }, 'lock'), true)
  const switched = patchNodeArgs({ tool: 'edit_image', args: { mode: 'edit' } }, { mode: 'model_swap' })
  assert.equal(switched.keep, 'hair_outfit')
  assert.equal(switched.lock, true)
  assert.equal(estimateTool('edit_image', { mode: 'model_swap', lock: true }).calls, 2)
  assert.equal(estimateTool('edit_image', { mode: 'model_swap', lock: false }).calls, 1)
})

test('panorama reuses one source and restores each independent camera and scene in order', async () => {
  const { restoreMarketFrame } = await load('lib/marketSession')
  const { panoramaScenes } = await load('lib/storyFrames')
  const { spec, f } = sample('panorama')
  const file = { ...photos(1)[0], width: 8192, height: 4096 }
  const assets = { primary: [file] }
  f.aspectRatio = '9:16'
  f.views[1] = { yaw: 117, pitch: -8, fov: 63 }
  assert.match(validateMarket(spec, f, { primary: [{ ...file, width: 4096 }] }), /2:1/)
  assert.match(validateMarket(spec, { ...f, views: [{ yaw: 0, pitch: 0, fov: 29 }], imageCount: 1 }, assets), /视场/)
  for (const n of [1, 3, 6]) {
    const { request } = compileMarket(spec, { ...f, imageCount: n }, assets)
    assert.equal(checkMarketInputs(request), undefined)
    assert.equal(request.graph.nodes.length, n)
    assert.deepEqual(Object.keys(request.bindings), ['primary_1'])
    for (const [i, node] of request.graph.nodes.entries()) {
      assert.equal(node.ref, 'screen' + (i + 1))
      assert.equal(node.tool, 'transform_image')
      assert.equal(node.inputs[0].from, 'slot:primary_1')
      const expected = { operation: 'panorama', ...f.views[i], aspect_ratio: '9:16' }
      for (const [key, value] of Object.entries(expected)) assert.equal(node.args[key], value)
    }
    const run = { ...request, items: [{ inputs: request.bindings }], status: 'done' }
    const state = restoreMarketRun(spec, run)
    assert.deepEqual(compileMarket(spec, state.f, state.assets).request.graph, request.graph)
    if (n > 1) {
      const one = restoreMarketFrame(spec, run, 'screen2')
      const nodes = compileMarket(spec, one.f, one.assets).request.graph.nodes
      assert.equal(nodes.length, 1)
      assert.deepEqual(nodes[0].args, request.graph.nodes[1].args)
    }
    const results = photos(n)
    const { values, overrides } = panoramaScenes(results, f.aspectRatio)
    assert.deepEqual(values, Object.fromEntries(results.map((v, i) => ['aux' + (i + 1), [v]])))
    assert.deepEqual(overrides.image, { count: n, scenePerShot: true, aspect_ratio: '9:16' })
  }
})

test('Banana 3 apps keep the same model, literals and single-source edits in both entry paths', async () => {
  const { marketInitial } = await load('lib/marketInitial')
  const { nodePreset } = await load('lib/opNodes')
  for (const id of ['label_retype', 'material_study']) {
    const { f, spec } = sample(id)
    const assets = { primary: photos(14) }
    assert.deepEqual(marketApps(apps, 'discover', '商品视觉', 'Banana 3', []).map(a => a.id), ['label_retype', 'material_study'])
    const model = marketInitial(id).modelId
    assert.match(model, /nano-banana-3/)
    assert.equal(nodePreset('market:' + id).defaults.model, model)
    assert.equal(marketIssue(spec, defaults(spec), assets).field, id === 'label_retype' ? 'sourceCopy' : 'region')
    if (id === 'label_retype') {
      assert.equal(marketIssue(spec, { ...f, replacementCopy: '  SOL  ' }, assets).field, 'replacementCopy')
      f.replacementCopy = 'A "B" — 12% & 海'
    } else {
      assert.equal(marketIssue(spec, { ...f, tint: '#bad' }, assets).field, 'tint')
      f.tint = '#0aBc9d'
      f.finish = 'brass'
    }
    assert.equal(marketIssue(spec, f, assets), undefined)
    const { request } = compileMarket(spec, f, assets)
    assert.equal(request.graph.nodes.length, 14)
    for (const [i, node] of request.graph.nodes.entries()) {
      assert.equal(node.args.model, model)
      assert.deepEqual(node.inputs.map(i => i.from), ['slot:primary_' + (i + 1)])
      assert.ok(node.args.instruction.includes(id === 'label_retype' ? JSON.stringify(f.replacementCopy) : f.tint))
      assert.ok(!node.args.media_tool)
    }
    const next = compileMarket(spec, { ...f, modelId: 'user-selected' }, assets)
    assert.equal(next.request.graph.nodes[0].args.model, 'user-selected')
  }
})

test('detail planner matches the chosen screen count, language and source of product claims', () => {
  const { spec, f, assets } = sample('extreme_detail')
  assert.equal(defaults(spec).imageCount, 3)
  assert.deepEqual(spec.controls.find(c => c.key === 'imageCount').primary, ['3', '5', '9', '14'])
  Object.assign(f, { mainTitle: 'Wig', category: '假发与发饰', targetPlatform: 'amazon', productFacts: 'Brown waves\n20 inches',
    styleInput: '暖光摄影 5200K', featureGroupText: '旧清单', specifiedCopies: ['旧文案'] })
  for (const count of [1, 2, 3, 4, 14]) {
    f.imageCount = count
    assert.equal(validateMarket(spec, f, assets), '')
    const { request } = compileMarket(spec, f, assets)
    const [plan] = request.graph.nodes
    assert.equal(plan.args.screen_count, count)
    assert.match(plan.args.question, new RegExp('仅输出 ' + count + ' 段'))
    assert.match(plan.args.question, /可见文案使用英文/)
    assert.match(plan.args.question, /Amazon A\+/)
    assert.match(plan.args.question, /暖光摄影/)
    assert.match(plan.args.verified_facts, /20 inches/)
    assert.doesNotMatch(plan.args.verified_facts, /5200K/)
    assert.doesNotMatch(JSON.stringify(request), /旧清单|旧文案/)
    if (count === 3) assert.match(plan.args.question, /第1屏.*第2屏.*第3屏/)
    assert.equal(request.graph.nodes.filter(n => n.tool === 'generate_image').length, count)
    assert.equal(request.graph.nodes.some(n => n.tool === 'stitch_images'), count > 1)
  }
  Object.assign(f, { imageCount: 3, extremeDetailMode: 'manual', featureGroupText: '中分\n深棕色', outputLanguage: '日语',
    extremeDetailScreenPlanMode: 'manual', extremeDetailScreenTypePlan: [1, 1, 1] })
  const { request } = compileMarket(spec, f, assets)
  const plan = request.graph.nodes[0].args
  assert.match(plan.question, /逐屏类型：封面KV → 产品全貌 → 多角度/)
  assert.match(plan.question, /可见文案使用日语/)
  assert.doesNotMatch(plan.question, /第2屏以不同机位/)
  assert.match(plan.verified_facts, /深棕色/)
  assert.doesNotMatch(JSON.stringify(request), /20 inches/)
  assert.equal(f.productFacts, 'Brown waves\n20 inches')
})

test('four-layer standalone headings preserve literal copy and never become poster text', () => {
  const parts = parseScreens([
    '### 【第1屏】', '**文案层**  ', 'Center Part', 'Soft Waves', '**字体层**  ', 'TEXT_STYLE: serif',
    '**场景层**', 'VISUAL_ANCHOR: window', '**内容层**', 'SCREEN_ROLE: HERO',
    '【第二屏 · 细节】', '文案层', '无文字。', '场景层', 'Macro',
    '【第3屏】', '**文案层：** Check length and fit', '**字体层**：小字', '内容层：Angle'
  ].join('\r\n'), 3)
  assert.deepEqual(parts.map(s => s.copy), ['Center Part\r\nSoft Waves', '本屏无文字', 'Check length and fit'])
  assert.match(parts[0].visual, /SCREEN_ROLE: HERO/)
  assert.doesNotMatch(parts[0].visual, /Soft Waves/)
  assert.match(parts[1].visual, /Macro/)
  assert.match(parts[2].visual, /Angle/)
})

test('clone preserves the layout even with no supplied facts, in the form and on the canvas', async () => {
  const { buildOpRuns } = await load('lib/opNodes')
  const { canRemakeFrame, restoreMarketFrame } = await load('lib/marketSession')
  const spec = formSpecs.get('clone_detail')
  const f = { ...defaults(spec), cloneMode: 'amazon' }
  const [poster, product] = photos(2)
  const assets = { aux: [{ ...poster, width: 1080, height: 1440 }], primary: [{ ...product, width: 800, height: 800 }] }
  const { request } = compileMarket(spec, f, assets)
  assert.equal(request.graph.nodes.length, 1)
  const { args } = request.graph.nodes[0]
  assert.equal(args.aspect_ratio, 'auto')
  assert.deepEqual(args.market_refs, ['aux', 'primary'])
  for (const rule of ['严格原位换品', '手持', '相对尺度', '仍能捏起', '前景堆叠', '色块标签', '曲排', '完整商品', '没有填写名称或卖点', '可见文案使用英文', '纯照片']) {
    assert.ok(args.prompt.includes(rule), rule)
  }
  assert.doesNotMatch(args.prompt, /重新构图|文字区留白|策划时|分屏标记|番茄|发箍/)
  const board = marketDraft(spec.id, f, assets)
  const op = board.elements.find(el => el.kind === 'op')
  const [call] = buildOpRuns(op, key => board.elements.find(el => el.id === key))
  assert.equal(call.args.prompt, args.prompt)
  assert.deepEqual(call.args.market_refs, args.market_refs)

  // Restore a historic one-shot run from its editable fields, not its frozen request.
  const old = { ...structuredClone(request), status: 'done', items: [{ inputs: request.bindings }] }
  old.graph.nodes[0].args.prompt = '旧规则：重新构图'
  assert.ok(canRemakeFrame(old))
  const restored = restoreMarketFrame(spec, old, 'screen1')
  assert.deepEqual(restored.assets, assets)
  assert.equal(compileMarket(spec, restored.f, restored.assets).request.graph.nodes[0].args.prompt, args.prompt)
  const prompt = fields => compileMarket(spec, { ...f, ...fields }, assets).request.graph.nodes[0].args.prompt
  assert.match(prompt({ cloneMode: 'domestic' }), /可见文案使用中文/)
  assert.match(prompt({ outputLanguage: '中英' }), /中英双语/)
  assert.match(prompt({ referenceStyle: '轻微延展' }), /允许.*微调/)
  assert.match(prompt({ referenceStyle: '重新组织布局' }), /重新设计网格/)
  assert.doesNotMatch(prompt({ referenceStyle: '重新组织布局' }), /严格原位换品|保留各自的文字位置/)
})

test('remaking a clone selects only its layout and specified text, with all product views but no stitch', async () => {
  const { canRemakeFrame, restoreMarketFrame } = await load('lib/marketSession')
  const spec = formSpecs.get('clone_detail')
  const f = { ...defaults(spec), autoStitchLongImage: true, cloneMode: 'specified', specifiedCopies: ['Summer', '本屏无文字'] }
  const [a, b, ...products] = photos(5)
  const { request } = compileMarket(spec, f, { aux: [a, b], primary: products })
  const run = { ...request, items: [{ inputs: request.bindings }], status: 'done' }
  assert.equal(run.graph.nodes.at(-1).ref, 'long')
  const { marketCanvas } = await load('lib/marketCanvas')
  const cards = marketCanvas(request, 1200, 800).cards.filter(card => card.role === 'output')
  assert.deepEqual(cards.filter(card => card.compareLayout).map(card => card.sources[0].file.url), [a.url, b.url])
  assert.equal(cards.at(-1).key, 'long')
  assert.ok(!cards.at(-1).compareLayout)
  assert.ok(canRemakeFrame(run))
  assert.throws(() => restoreMarketFrame(spec, run, 'long'))
  assert.throws(() => restoreMarketFrame(spec, run, 'screen3'))
  assert.throws(() => restoreMarketFrame(spec, { ...run, status: 'running' }, 'screen1'))
  const one = restoreMarketFrame(spec, run, 'screen2')
  assert.deepEqual(one.assets, { aux: [b], primary: products })
  assert.deepEqual(one.f.specifiedCopies, ['本屏无文字'])
  assert.equal(one.frameNumber, 2)
  const rebuilt = compileMarket(spec, one.f, one.assets).request.graph.nodes
  assert.equal(rebuilt.length, 1)
  assert.match(rebuilt[0].args.prompt, /本屏无文字/)
  assert.doesNotMatch(rebuilt[0].args.prompt, /Summer|可见文案使用|没有填写名称|必须把新文案/)
  assert.deepEqual(run.meta.input.specifiedCopies, ['Summer', '本屏无文字'])
  delete run.items[0].inputs.aux_1
  assert.doesNotThrow(() => restoreMarketFrame(spec, run, 'screen2'))
  assert.throws(() => restoreMarketFrame(spec, run, 'screen1'))
  run.graph.nodes[1].inputs[0].from = 'slot:primary_1'
  assert.ok(!canRemakeFrame(run))
})

test('Amazon clone compiles one layout per image, shares all product views and can restore for another language', () => {
  const { spec, f, assets } = sample('clone_detail')
  assert.ok(marketApps(apps, 'discover', '全部', 'Amazon A+', []).some(app => app.id === 'clone_detail'))
  assets.primary = photos(3)
  assets.aux = [1, 2].map(i => ({ kind: 'image', url: '/storage/layout' + i + '.jpg', width: i * 768, height: 1024 }))
  Object.assign(f, { cloneMode: 'amazon', mainTitle: 'Wig', productFacts: 'Built-in strap', styleInput: '日光',
    specifiedCopies: ['不要输出'], aspectRatio: 'auto' })
  assert.equal(validateMarket(spec, f, assets), '')
  const { request } = compileMarket(spec, f, assets)
  assert.deepEqual(request.graph.nodes.map(n => n.tool), ['generate_image', 'generate_image', 'stitch_images'])
  for (const [i, node] of request.graph.nodes.slice(0, 2).entries()) {
    assert.deepEqual(node.inputs.map(link => link.from), ['slot:aux_' + (i + 1), 'slot:primary_1', 'slot:primary_2', 'slot:primary_3'])
    assert.deepEqual(node.args.market_refs, ['aux', 'primary', 'primary', 'primary'])
    assert.match(node.args.prompt, /Amazon A\+/)
    assert.match(node.args.prompt, /Built-in strap/)
    assert.match(node.args.prompt, /纯照片/)
    assert.match(node.args.prompt, /可见文案使用英文/)
    assert.doesNotMatch(node.args.prompt, /不拼图|不要输出/)
  }
  assert.equal(checkMarketInputs(request, 4), undefined)
  assert.equal(checkMarketInputs(request, 3)?.field, 'modelId')
  const restored = restoreMarketRun(spec, { ...request, items: [{ inputs: request.bindings }] })
  assert.deepEqual(restored.assets.aux, assets.aux)
  assert.equal(restored.f.productFacts, f.productFacts)
  restored.f.outputLanguage = '德语'
  assert.match(compileMarket(spec, restored.f, restored.assets).request.graph.nodes[0].args.prompt, /可见文案使用德语/)
  Object.assign(f, { cloneMode: 'specified', specifiedCopies: ['Long waves\nSoft ends', '本屏无文字', '旧文案'], outputLanguage: '韩语' })
  const literal = compileMarket(spec, f, assets).request
  assert.doesNotMatch(JSON.stringify(literal), /Built-in strap|韩语|旧文案/)
  assert.match(literal.graph.nodes[0].args.prompt, /Long waves\nSoft ends/)
  assert.doesNotMatch(literal.graph.nodes[1].args.prompt, /Long waves/)
  assert.equal(f.specifiedCopies.length, 3)
})

test('manual stitching keeps screen order including an approved first image, ignores previous composites and uses no model', async () => {
  const { detailPanels, stitchRequest } = await load('lib/marketStitch')
  const [first, second, third, long] = photos(4)
  const run = {
    meta: { workflow: 'extreme_detail', stage: 'image', phase: 'rest' },
    graph: { nodes: [{ ref: 'screen3', tool: 'generate_image' }, { ref: 'long', tool: 'stitch_images' }, { ref: 'screen2', tool: 'generate_image' }] },
    items: [{ inputs: { anchor_1: [first] }, steps: [
      { ref: 'screen3', outputs: [third] }, { ref: 'long', outputs: [long] }, { ref: 'screen2', outputs: [second] },
    ] }],
  }
  const panels = detailPanels(run)
  assert.deepEqual(panels.map(p => p.image), [first, second, third])
  const request = stitchRequest([panels[2], panels[0]], 750)
  assert.deepEqual(request.graph.nodes.map(n => n.tool), ['stitch_images'])
  assert.equal(request.graph.nodes[0].args.width, 750)
  assert.deepEqual(request.graph.nodes[0].inputs.map(link => link.from), ['slot:screen3', 'slot:screen1'])
  assert.deepEqual(request.bindings, { screen3: [third], screen1: [first] })
  assert.throws(() => stitchRequest(panels.slice(0, 1), 1080))
  run.items[0].steps.push({ ref: 'screen2', status: 'failed' })
  assert.deepEqual(detailPanels(run).map(p => p.image), [first, third])
})


test('Smart Start keeps Amazon A+ references in node order and detail page counts out of the candidate picker', async () => {
  const { analyzeIntent } = await load('lib/intent')
  const words = 'Amazon A+ 版式克隆 3:4 4K 日语'
  const intent = analyzeIntent(words, 4, [], recipes)
  const match = intent.suggestions.find(r => r.id === 'clone_detail')
  assert.equal(match.ready, true)
  const images = photos(4)
  const { values, overrides } = prefillTemplate(match.recipe, images, words, intent.params)
  assert.deepEqual(values.aux, [images[0]])
  assert.deepEqual(values.primary, images.slice(1))
  assert.deepEqual(overrides.image.detail, { cloneMode: 'amazon', aspectRatio: '3:4', resolution: '4K', outputLanguage: '日语', styleInput: words })
  assert.deepEqual(analyzeIntent(words, 1, [], recipes).suggestions.find(r => r.id === 'clone_detail').need, ['产品图'])
  const spec = formSpecs.get('clone_detail')
  const compiled = compileMarket(spec, { ...defaults(spec), ...overrides.image.detail }, values).request
  assert.equal(compiled.graph.nodes.length, 1)
  assert.match(compiled.graph.nodes[0].args.prompt, /可见文案使用日语/)
  const query = '做 14 屏极致详情，亚马逊，3:4，英文'
  const detail = analyzeIntent(query, 1, [], recipes)
  const setup = prefillTemplate(detail.suggestions.find(r => r.id === 'extreme_detail').recipe, photos(1), query, detail.params)
  assert.equal(setup.overrides.image.detail.imageCount, 14)
  assert.equal(setup.overrides.image.detail.targetPlatform, 'amazon')
  assert.equal(setup.overrides.image.detail.outputLanguage, '英文')
  assert.equal(setup.overrides.image.count, undefined)
  assert.equal(parseScreens('【第1屏】\n文案层：No texture added\n场景层：微距', 1)[0].copy, 'No texture added')
})


test('detail shortcuts preserve the product, opt in to English and leave the default aspect ratio unchanged', () => {
  for (const id of ['extreme_detail', 'clone_detail']) {
    const { spec, f, assets } = sample(id)
    assert.equal(f.aspectRatio, 'auto')
    Object.assign(f, { mainTitle: 'Ceramic cup', productFacts: 'Blue glaze', styleInput: '自然光侧拍' }, spec.quickSetup.values)
    assert.equal(validateMarket(spec, f, assets), '')
    const { request } = compileMarket(spec, f, assets)
    const images = request.graph.nodes.filter(node => node.tool === 'generate_image')
    assert.equal(images.length, 3)
    for (const { args } of images) {
      assert.equal(args.resolution, '2K')
      assert.equal(args.aspect_ratio, id === 'extreme_detail' ? '3:4' : 'auto')
    }
    const instructions = request.graph.nodes[0].args
    const brief = instructions.question || instructions.prompt
    assert.match(brief, /Ceramic cup/)
    assert.match(brief, /Blue glaze/)
    assert.match(brief, /自然光侧拍/)
    assert.match(brief, /可见文案使用英文/)
    assert.doesNotMatch(brief, /假发/)
    assert.equal(defaults(spec).aspectRatio, 'auto')
  }
})

test('poster layout and campaign copy use only their own inputs', async () => {
  const { marketFrames } = await load('lib/marketFrames')
  const { spec, f, assets } = sample('product_poster')
  Object.assign(f, { posterStyle: 'fashion', imageCount: 2, aspectRatio: 'auto', productName: '毛绒发箍',
    mainTitle: '企鹅派对', subTitle: '小鱼与企鹅', styleInput: '暖光摄影' })
  Object.assign(assets.primary[0], { width: 800, height: 800 })
  assets.reference = [{ kind: 'image', url: '/storage/layout.jpg', width: 900, height: 1200 },
    { kind: 'image', url: '/storage/color.jpg', width: 1600, height: 900 }]
  const compile = () => compileMarket(spec, f, assets).request
  const job = compile()
  assert.deepEqual(job.graph.slots.map(s => s.label), ['产品图1', '版式参考图', '色彩与光线'])
  for (const { args, inputs } of job.graph.nodes) {
    assert.equal(args.market_layout, 'reference')
    assert.deepEqual(args.market_refs, ['primary', 'reference', 'reference'])
    assert.deepEqual(inputs.map(i => i.from), ['slot:primary_1', 'slot:reference_1', 'slot:reference_2'])
    assert.match(args.prompt, /保留手势/)
    assert.match(args.prompt, /企鹅派对\n毛绒发箍\n小鱼与企鹅/)
    assert.doesNotMatch(args.prompt, /输出用于图像生成|居中主视觉|采用左侧主体|逐屏策划/)
  }
  assert.deepEqual(marketFrames(job.graph, job.bindings).map(s => s.ratio), [.75, .75])
  f.aspectRatio = '4:5'
  assert.equal(marketFrames(compile().graph, job.bindings)[0].ratio, .8)
  f.posterStyle = 'commercial'
  f.aspectRatio = 'auto'
  assert.equal(compile().graph.nodes[0].args.market_layout, undefined)
  assert.equal(marketFrames(compile().graph, job.bindings)[0].ratio, 1)
  const banner = sample('promo_banner')
  Object.assign(banner.f, { priceTag: '¥29.90', promotion: '两件包邮', festival: '儿童节', featureGroupText: '蓝色彩旗' })
  const prompt = compileMarket(banner.spec, banner.f, banner.assets).request.graph.nodes[0].args.prompt
  assert.match(prompt, /本张唯一可见文案】\n夏日\n¥29\.90\n清爽\n两件包邮/)
  assert.equal(prompt.split('¥29.90').length, 2)
  assert.doesNotMatch(prompt.split('本张唯一可见文案】')[1], /蓝色彩旗|儿童节/)
})

test('SKU planning labels follow the visible images, each variant has exactly one source of layout', async () => {
  const { spec, f, assets } = sample('sku')
  const { marketFrames } = await load('lib/marketFrames')
  f.skuVariants = Array.from({ length: 13 }, (_, i) => ({ id: 'v' + i, name: '颜色' + i, copy: '款式' + i, assetIds: [] }))
  assets.primary = photos(3).map(a => ({ ...a, width: 900, height: 900 }))
  assets.aux = [{ kind: 'image', url: '/storage/base.png', width: 800, height: 1000 }]
  for (const v of f.skuVariants) assets[v.id] = [{ kind: 'image', url: '/storage/' + v.id + '.png', width: 1200, height: 800 }]
  const compile = () => compileMarket(spec, f, assets).request
  Object.assign(f, { skuKeepLayout: true, skuBaseMode: 'master' })
  const job = compile()
  const [plan, base, ...variants] = job.graph.nodes
  assert.equal(plan.inputs.length, 12)
  assert.deepEqual(plan.inputs.slice(0, 3).map(i => i.from), ['slot:primary_1', 'slot:aux_1', 'slot:variant0_1'])
  const order = plan.args.question.split('输入图片顺序：')[1].split('\n')[0]
  assert.equal(order.split('、').length, 12)
  assert.match(order, /颜色9$/)
  assert.doesNotMatch(order, /颜色10|产品图2/)
  const textOnly = request => request.graph.nodes[0].args.question.split('本次只按文字策划的款式：')[1]?.split('。')[0]
  assert.equal(textOnly(job), '第11款「颜色10」、第12款「颜色11」、第13款「颜色12」')
  assert.equal(textOnly(compileMarket(spec, f, assets, 'variant_comparison').request), textOnly(job))
  assert.equal(textOnly(compileMarket(spec, f, assets, 'master_analysis').request), undefined)
  assert.equal(base.args.market_layout, 'aux')
  assert.equal(marketFrames(job.graph, job.bindings).at(-1).ratio, .8)
  for (const [i, node] of variants.entries()) {
    assert.deepEqual(node.args.market_refs, ['aux', 'variant'])
    assert.deepEqual(node.inputs.map(r => r.from), ['slot:aux_1', 'slot:variant' + i + '_1', 'node:plan'])
    assert.ok(node.args.prompt.includes('颜色' + i + '\n款式' + i + '\n'))
    assert.doesNotMatch(node.args.prompt, /node:screen1/)
  }
  f.skuKeepLayout = false
  const free = compile()
  assert.deepEqual(free.graph.nodes[2].args.market_refs, ['variant'])
  assert.equal(marketFrames(free.graph, free.bindings)[1].ratio, 1.5)
  f.skuBaseMode = 'new'
  f.skuKeepLayout = true
  const fresh = compile()
  assert.equal(textOnly(fresh), '第12款「颜色11」、第13款「颜色12」')
  assert.deepEqual(fresh.graph.nodes[2].args.market_refs, ['anchor', 'variant'])
  assert.equal(fresh.graph.nodes[2].inputs[0].from, 'node:screen1')
  assert.equal(marketFrames(fresh.graph, fresh.bindings)[1].ratio, 1)
  delete assets.v0
  assert.equal(textOnly(compile()), '第13款「颜色12」')
  assert.deepEqual(compile().graph.nodes[2].args.market_refs, ['anchor', 'primary', 'primary', 'primary'])
})

test('buyer photos keep catalog names out of captions in both modes and retain explicit styling requests', () => {
  const { spec, f, assets } = sample('buyer_show')
  Object.assign(f, { imageCount: 3, productName: '毛绒发箍', styleInput: '' })
  const compile = () => compileMarket(spec, f, assets).request.graph.nodes
  f.buyerShowMode = 'random'
  for (const node of compile()) {
    assert.match(node.args.prompt, /拍摄商品（仅供识别）：毛绒发箍/)
    assert.match(node.args.prompt, /不叠加任何文案/)
  }
  f.buyerShowMode = 'consistent'
  const [plan, ...photos] = compile()
  assert.match(plan.args.question, /商品名只用于识别实物/)
  assert.equal(photos.length, 3)
  for (const node of photos) assert.match(node.args.prompt, /【用户最终确认文案｜最高优先级】\n本屏无文字$/)
  f.styleInput = '手写便签上写“生日快乐”'
  const [customPlan, ...customPhotos] = compile()
  assert.match(customPlan.args.question, /生日快乐/)
  for (const node of customPhotos) assert.doesNotMatch(node.args.prompt, /【用户最终确认文案｜最高优先级】/)
})

test('main image manual white quota and specified copy suppress inactive fields without mutating the draft', () => {
  const { spec, f, assets } = sample('product_main')
  Object.assign(f, { imageCount: 3, productMainMode: 'specified', outputLanguage: '英文', mainTitle: '旧通用标题',
    specifiedCopies: ['新品\n¥29.90', '不该出现在白底图', '本屏无文字', '过期第4屏'], productMainScreenPlanMode: 'manual',
    productMainScreenTypePlan: [1, 0, 0, 0, 0, 1, 1], referenceRoles: ['pose', 'lighting'] })
  assets.model = [{ kind: 'image', url: '/storage/person.png' }]
  assets.reference = [{ kind: 'image', url: '/storage/pose.png' }, { kind: 'image', url: '/storage/light.png' }]
  assert.equal(marketIssue(spec, f, assets), undefined)
  const { graph, meta } = compileMarket(spec, f, assets).request
  assert.doesNotMatch(JSON.stringify(graph), /不该出现|旧通用标题|过期第4屏|翻译用户/)
  assert.deepEqual(meta.input.specifiedCopies, ['新品\n¥29.90', '本屏无文字', '本屏无文字'])
  const white = graph.nodes.find(n => n.ref === 'screen2')
  assert.deepEqual(white.args.market_refs, ['primary'])
  assert.equal(white.args.market_shot, 'product_only')
  assert.equal(f.mainTitle, '旧通用标题')
  assert.equal(f.outputLanguage, '英文')
  f.productMainMode = 'auto'
  const auto = compileMarket(spec, f, assets).request
  assert.match(auto.graph.nodes[0].args.question, /旧通用标题/)
  assert.equal(auto.meta.input.specifiedCopies, undefined)
})

test('a multi-line overlay is a fallback, not a second source of screen copy', () => {
  const parts = parseScreens([
    '【第1屏】', '场景层：自然光', '**VISIBLE_TEXT_OVERLAY**：', '第一行', '第二行', '内容层：完整产品',
    '【第2屏】', '文案层：主标题：无糖；副标题：无；标签：无。', '场景层：展示局部', 'VISIBLE_TEXT_OVERLAY：旧标题', '旧价格',
    '【第3屏】', '文案层：主标题：无；副标题：无文字。', '场景层：白底', 'VISIBLE_TEXT_OVERLAY：旧标签',
  ].join('\n'), 3)
  assert.deepEqual(parts.map(p => p.copy), ['第一行\n第二行', '主标题：无糖', '本屏无文字'])
  assert.match(parts[0].visual, /自然光[\s\S]*完整产品/)
  assert.doesNotMatch(JSON.stringify(parts), /旧|VISIBLE_TEXT_OVERLAY/)
})

test('changing a canvas field keeps manual edit instructions, removes stale options and respects auto sizing', async () => {
  const { patchNodeArgs } = await load('lib/opNodes')
  const { spec, f, assets } = sample('product_recolor')
  f.aspectRatio = '4:5'
  const op = compileMarket(spec, f, assets).request.graph.nodes[0]
  const edit = patch => { op.args = patchNodeArgs(op, patch) }
  const original = op.args.instruction
  edit({ instruction: original + '\n手写补充：保留 #E9692C 拉链' })
  edit({ 'market_fields.targetColor': '#2145BB', aspect_ratio: 'auto', 'market_fields.region': '前幅' })
  assert.equal(op.args.aspect_ratio, undefined)
  assert.equal(op.args.custom_instruction, true)
  assert.ok(op.args.instruction.includes('手写补充：保留 #E9692C 拉链'))
  assert.match(op.args.instruction, /目标颜色：#2145BB/)
  assert.equal(op.args.instruction.split('#E9692C').length, 2)
  assert.match(op.args.instruction, /前幅/)
  edit({ 'market_fields.region': '', 'market_fields.targetColor': '#BEEFAA' })
  assert.doesNotMatch(op.args.instruction, /前幅|#2145BB/)
  assert.match(op.args.instruction, /手写补充/)
  edit({ instruction: '' })
  assert.match(op.args.instruction, /目标颜色：#BEEFAA/)
  assert.doesNotMatch(op.args.instruction, /手写补充/)
  assert.equal(op.args.custom_instruction, undefined)
})

test('batch replacement distinguishes scene, product and clothing and preserves custom instructions', async () => {
  const { editorRoute } = await load('lib/marketEditor')
  const spec = formSpecs.get('single')
  const assets = { primary: photos(2), aux: photos(4).slice(2) }
  for (const [route, role] of [['batch-background', 'scene'], ['batch-replace-product', 'product'], ['batch-replace-clothing', 'clothing']]) {
    const fields = { ...defaults(spec), ...editorRoute(route).fields, singleBatchUseRefs: true, singleBatchPairedMode: true }
    const graph = () => compileMarket(spec, fields, assets).request.graph
    for (const [i, node] of graph().nodes.entries()) {
      assert.deepEqual(node.args.market_refs, ['primary', role])
      assert.deepEqual(node.inputs.map(input => input.from), ['slot:primary_' + (i + 1), 'slot:aux_' + (i + 1)])
      if (role === 'scene') assert.doesNotMatch(node.args.instruction, /浅灰/)
    }
    if (role === 'scene') {
      fields.prompt = '使用右侧窗户的夕阳光线'
      assert.equal(graph().nodes[0].args.instruction, fields.prompt)
    }
  }
})

test('an independent editor added by schema uses the same tool for templates, runs and remakes', async () => {
  const { marketRecipe, marketRecipes } = await load('lib/marketKit')
  const { canRemakeFrame } = await load('lib/marketSession')
  const id = 'test_editor'
  const spec = { ...formSpecs.get('product_retouch'), id }
  formSpecs.set(id, spec)
  const initialLength = marketRecipes.length
  try {
    const recipe = marketRecipe({ ...catalog.find(a => a.id === 'product_retouch'), id })
    marketRecipes.push(recipe)
    const assets = { primary: [1, 2].map(i => ({ kind: 'image', url: '/storage/test-' + i + '.png' })) }
    const f = defaults(spec)
    assert.equal(validateMarket(spec, f, assets), '')
    const { request } = compileMarket(spec, f, assets)
    assert.equal(recipe.nodes.at(-1).tool, 'edit_image')
    assert.deepEqual(request.graph.nodes.map(n => [n.tool, n.args.market_app, n.inputs[0].from]), [
      ['edit_image', id, 'slot:primary_1'], ['edit_image', id, 'slot:primary_2'],
    ])
    const run = { ...request, status: 'done', items: [{ inputs: request.bindings }] }
    assert.equal(canRemakeFrame(run), true)
    run.graph.nodes[0].tool = 'generate_image'
    assert.equal(canRemakeFrame(run), false)
  } finally {
    marketRecipes.length = initialLength
    formSpecs.delete(id)
  }
})

test('copy and review use only the current application’s mode field', async () => {
  const { specified, review } = await load('lib/marketFlow')
  const spec = formSpecs.get('product_main')
  const f = { ...defaults(spec), reviewShots: true, cloneMode: 'specified', mainTitle: 'Original' }
  assert.equal(specified(spec, f), false)
  assert.equal(review(spec, f), true)
  const { request } = compileMarket(spec, f, { primary: [{ kind: 'image', url: '/storage/sample.jpg' }] }, 'review')
  assert.equal(request.meta.input.mainTitle, 'Original')
  f.productMainMode = 'specified'
  assert.equal(specified(spec, f), true)
  assert.equal(review(spec, f), false)
})

test('lettering reaches eligible planners and original artwork without adding nodes or changing the source graph', async () => {
  const { letteringStyles, supportsLettering } = await load('lib/displayLettering')
  for (const id of ['product_main', 'extreme_detail', 'garment_detail', 'product_poster', 'promo_banner']) {
    const { spec, f, assets } = sample(id)
    assets.reference = photos(4).slice(3)
    assert.ok(supportsLettering(id, f))
    const baseline = compileMarket(spec, f, assets).request
    const shape = request => request.graph.nodes.map(({ ref, inputs, tool, args }) => [ref, inputs, tool, args.model, args.count])
    for (const style of letteringStyles) {
      const request = compileMarket(spec, { ...f, detailLettering: style.id }, assets).request
      assert.deepEqual(shape(request), shape(baseline))
      assert.deepEqual(request.bindings, baseline.bindings)
      for (const { tool, args } of request.graph.nodes) {
        if (!['generate_image', 'analyze_image'].includes(tool)) continue
        const text = args.prompt ?? args.question
        assert.equal(text.split(style.rule).length, 2, id + ' ' + tool + ' ' + style.label)
        assert.match(text, /光源相对主体/)
        assert.doesNotMatch(text, /光合|可自由组合或舍弃的造字灵感/)
        if (!spec.shotEditor) assert.ok(text.indexOf(style.rule) < text.indexOf('【本张唯一可见文案】'))
      }
      const restored = restoreMarketRun(spec, { ...request, items: [{ inputs: request.bindings }] })
      assert.equal(restored.f.detailLettering, style.id)
    }
  }
})

test('direct art and campaign copy keep exact text, with no lettering in layout swaps, lookbooks or untitled photography', () => {
  for (const id of ['product_poster', 'promo_banner']) {
    const { spec, f, assets } = sample(id)
    Object.assign(f, { imageCount: 2, detailLettering: 'brush', mainTitle: 'Into the light', priceTag: '£42' })
    const render = () => compileMarket(spec, f, assets).request.graph.nodes[0].args.prompt
    const text = render()
    assert.match(text, /飞白行书/)
    assert.match(text, /【本张唯一可见文案】\nInto the light/)
    if (id === 'promo_banner') assert.match(text, /数字、单位、限制条件[\s\S]*£42/)
    else assert.match(text, /透视、光线或空间关系/)
    f.mainTitle = ''
    assert.doesNotMatch(render(), /飞白行书|造字灵感/)
    if (id === 'product_poster') {
      f.mainTitle = 'Original'
      assets.reference = photos(2).slice(1)
      for (const mode of ['fashion', 'lookbook']) {
        f.posterStyle = mode
        assert.doesNotMatch(render(), /飞白行书|造字灵感|不同视觉焦点/)
      }
    }
  }
})

test('planned shots honor reference roles, white backgrounds, existing typography and literal copy', () => {
  for (const id of ['product_main', 'extreme_detail', 'garment_detail', 'product_detail']) {
    const { spec, f, assets } = sample(id)
    assets.reference = photos(3).slice(2)
    Object.assign(f, { imageCount: 3, detailLettering: 'open', referenceRoles: ['lighting'],
      shots: [{ kind: '白底主图' }, { kind: '模特展示' }, { kind: '使用场景' }] })
    const frames = () => compileMarket(spec, f, assets).request.graph.nodes.filter(n => n.tool === 'generate_image').map(n => n.args.prompt)
    const [white, model] = frames()
    assert.doesNotMatch(white, /几何断笔|光源相对主体/)
    assert.match(model, /从光影参考/)
    assert.doesNotMatch(model, /从排版参考|从风格参考/)
    if (id === 'garment_detail') assert.match(model, /穿搭/)
    else assert.doesNotMatch(model, /展示穿搭/)
    f.confirmed = ['本屏无文字', 'No text', '原文甲'].map(copy => ({ copy, visual: '内容层：保留原设计' }))
    const confirmed = frames()
    assert.doesNotMatch(confirmed[1], /几何断笔/)
    assert.match(confirmed[2], /几何断笔[\s\S]*【用户最终确认文案｜最高优先级】\n原文甲/)
    f.layerCopy = true
    assert.doesNotMatch(frames().join(''), /几何断笔/)
    f.layerCopy = false
    f.fontPresetEnabled = true
    assert.doesNotMatch(frames().join(''), /几何断笔/)
  }
})

test('buyer photos, garment photography and clone keep separate constraints and do not pick up decorative titles', () => {
  for (const id of ['buyer_show', 'garment_visual', 'clone_detail']) {
    const { spec, f, assets } = sample(id)
    Object.assign(f, { imageCount: 3, detailLettering: 'open' })
    for (const mode of id === 'buyer_show' ? ['consistent', 'random'] : [undefined]) {
      if (mode) f.buyerShowMode = mode
      const { request } = compileMarket(spec, f, assets)
      assert.equal(request.meta.input.detailLettering, undefined)
      const frames = request.graph.nodes.filter(n => n.tool === 'generate_image')
      assert.equal(frames.length, 3)
      for (const { args } of frames) {
        assert.doesNotMatch(args.prompt, /几何断笔|可自由组合或舍弃的造字灵感/)
        if (id === 'buyer_show') {
          assert.match(args.prompt, /配套物和生活痕迹/)
          if (mode === 'consistent') assert.match(args.prompt, /本屏无文字/)
          else assert.match(args.prompt, /个可拍瞬间/)
        } else if (id === 'garment_visual') assert.match(args.prompt, /关节和服装受力/)
        else assert.match(args.prompt, /重建反射、接触阴影与投影/)
      }
    }
  }
})

test('product names do not activate hidden category-specific design instructions', () => {
  for (const id of ['extreme_detail', 'clone_detail']) {
    const { spec, f, assets } = sample(id)
    const brief = name => {
      const { args } = compileMarket(spec, { ...f, mainTitle: name }, assets).request.graph.nodes[0]
      return (args.question ?? args.prompt).replaceAll(name, 'PRODUCT')
    }
    assert.equal(brief('Wig'), brief('Chair'))
  }
})
