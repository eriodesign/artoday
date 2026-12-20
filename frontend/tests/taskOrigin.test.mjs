import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createTestServer } from './testServer.mjs'

const server = await createTestServer()
const load = name => server.ssrLoadModule('/src/lib/' + name + '.ts')
const { taskAppPath, taskArgs, taskInputs, taskTemplate } = await load('taskOrigin')
const { compileSetSwap, DEFAULT_SET_SWAP, setSwapFromRun } = await load('apps')
const { formSpecs, defaults } = await load('marketKit')
const { restoreMarketRun, restoreMarketTask } = await load('marketSession')
const { compileMarket } = await load('marketFlow')
const { compileTemplateApp } = await load('templateApp')
const { COMMERCE_RECIPES, BUILTIN_RECIPES } = await load('recipes')

const photo = key => ({ kind: 'image', url: '/storage/' + key + '.webp' })
const assets = { primary: [photo('product')], model: [photo('model')], aux: [photo('outfit')] }
const saved = (spec, fields, phase) => {
  const req = compileMarket(spec, { ...defaults(spec), ...fields }, assets, 'image', phase).request
  return { ...req, id: 'record', status: 'done', items: [{ index: 0, inputs: req.bindings }] }
}

test('names deep-link to the exact run using only scoped IDs and known routes', () => {
  const path = (app_id, extra = {}) => taskAppPath({ id: 'aB_23', app_id, ...extra })
  assert.equal(path('viral-video', { status: 'done' }), '/apps/viral-video?run=aB_23')
  assert.equal(path('viral-video'), '/apps/viral-video?restore=aB_23')
  assert.equal(path('set-model-swap'), '/apps/set-model-swap/run?restore=aB_23')
  assert.equal(path('market:wig_tryon'), '/apps/t/wig_tryon?restore=aB_23')
  assert.equal(path('market:outfit_series'), '/apps/t/outfit_series?restore=aB_23')
  assert.equal(path('market:single', { meta: { editor: 'pose', input: { prompt: 'private' } } }), '/apps/edit/pose?restore=aB_23')
  assert.equal(path('market:single'), '/apps/t/single?restore=aB_23')
  assert.equal(path('market:product_detail', { status: 'awaiting_confirmation' }), '/apps/runs/aB_23')
  assert.equal(path('tpl:white_main'), '/apps/t/white_main?restore=aB_23')
  assert.equal(path('tpl:batch_cutout'), '/apps/t/batch_cutout?restore=aB_23&template=1')
  assert.equal(path('media:translate'), '/apps/tools?tool=translate&restore=aB_23')
  assert.equal(path('quick-edit', { meta: { source_run: 'parent' } }), '/apps/runs/parent?quick=aB_23')
  assert.equal(path('storyboard-clips', { project_id: 'doc' }), '/projects/doc')
  assert.equal(path('talent:person1'), '/talents/person1?restore=aB_23')
  for (const app of ['unknown', 'tpl:../admin', 'market:unknown', 'media:translate&team=1']) assert.equal(path(app), undefined)
  assert.equal(path('quick-edit', { meta: { source_run: '//other' } }), undefined)
  assert.equal(path('viral-video', { id: 'X&other=1' }), undefined)
})

test('batch restore preserves group order, repeats a shared slot only once and uses each row’s own edits', () => {
  const common = [photo('catalog'), photo('style')]
  const run = {
    graph: { fanout: ['item'], nodes: [{ ref: 'image', args: { model: 'm', prompt: '{1}' } }] },
    items: [
      { index: 1, inputs: { item: [photo('b'), photo('c')], common }, overrides: { image: { prompt: 'blue {1}' } } },
      { index: 0, inputs: { item: [photo('a')], common }, steps: [{ args: { prompt: 'expanded text' } }] },
    ],
  }
  assert.deepEqual({ ...taskInputs(run) }, { item: [photo('a'), photo('b'), photo('c')], common })
  assert.deepEqual(taskArgs(run, 1), { image: { model: 'm', prompt: 'blue {1}' } })
  assert.deepEqual(taskArgs(run, 0), { image: { model: 'm', prompt: '{1}' } })
  assert.equal(run.items[0].index, 1)
})

test('restore reconstructs the submitted template even if the catalog now has different nodes', () => {
  const original = [...COMMERCE_RECIPES, ...BUILTIN_RECIPES].find(r => r.id === 'white_main')
  const graph = compileTemplateApp(original, {}, ['product'])
  const run = { graph, app_id: 'tpl:white_main', meta: { recipe_name: 'original' }, items: [{ index: 0 }] }
  const loaded = taskTemplate(run, { ...original, name: 'new', nodes: [] })
  assert.equal(loaded.name, 'original')
  assert.deepEqual(compileTemplateApp(loaded, taskArgs(run), graph.fanout), graph)
  assert.equal(taskTemplate({ ...run, graph: { nodes: [{ tool: 'retired' }] } }), undefined)
})

test('wig jobs retain their actual phase, media roles and approved anchor without reusing a review', () => {
  const spec = formSpecs.get('wig_tryon')
  const first = saved(spec, { wardrobe: 'reference', wigNotes: 'matte' }, 'first')
  assert.equal(restoreMarketTask(spec, first).f.proofFirst, true)
  const anchor = photo('approved')
  const rest = saved(spec, { wardrobe: 'reference', wigNotes: 'matte' }, anchor)
  rest.meta.reviewId = 'old'
  const state = restoreMarketTask(spec, rest)
  assert.deepEqual(state.assets.aux, assets.aux)
  assert.deepEqual(state.assets.model, assets.model)
  assert.deepEqual(state.assets.primary, assets.primary)
  assert.equal(state.f.wigNotes, 'matte')
  assert.equal(state.reviewId, undefined)
  assert.deepEqual(state.proof, anchor)
  assert.deepEqual(compileMarket(spec, state.f, state.assets, 'image', state.proof).request.graph, rest.graph)
  delete rest.items[0].inputs.anchor_1
  assert.throws(() => restoreMarketTask(spec, rest))
  const old = saved(spec, {})
  delete old.meta.input.proofFirst
  assert.equal(restoreMarketTask(spec, old).f.proofFirst, false)
})

test('approved product copy is editable and remains separate from ordinary form reuse', () => {
  const spec = formSpecs.get('product_detail')
  const confirmed = Array.from({ length: 3 }, (_, i) => ({ visual: 'scene ' + i, copy: 'line ' + i }))
  const run = saved(spec, { imageCount: 3, confirmed, layerCopy: true }, photo('proof'))
  run.meta.reviewId = 'review'
  const state = restoreMarketTask(spec, run)
  assert.deepEqual(state.f.confirmed, confirmed)
  assert.equal(state.f.layerCopy, true)
  assert.equal(state.reviewId, undefined)
  assert.equal(restoreMarketRun(spec, run).f.confirmed, undefined)
  state.f.confirmed[0].visual = 'edited'
  assert.equal(run.meta.input.confirmed[0].visual, 'scene 0')
  run.meta.input.confirmed.pop()
  assert.throws(() => restoreMarketTask(spec, run))
})

test('studio and wig identity, model and adjustments recover from historic swap graphs', () => {
  const base = { ...DEFAULT_SET_SWAP, talentId: 'T3', model: 'original-route', threshold: 7 }
  const studio = { ...base, mode: 'studio', lock: 'hair', accessories: false,
    background: 'custom', backgroundText: 'pale blue', screen: 'blue', wardrobe: 'ribbed sweater' }
  const graph = compileSetSwap(studio)
  assert.deepEqual(setSwapFromRun({ graph, meta: { lock: 'hair', accessories: false }, items: [] }), studio)
  const wig = { ...base, mode: 'wig' }
  assert.deepEqual(setSwapFromRun({ graph: compileSetSwap(wig), items: [] }), wig)
})
