import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createTestServer } from './testServer.mjs'

const server = await createTestServer()
const load = name => server.ssrLoadModule('/src/lib/' + name + '.ts')
const { defaults, formSpecs, imageCount } = await load('marketKit')
const { marketDraft } = await load('marketBoard')
const { marketIssue, compileMarket, checkMarketInputs } = await load('marketFlow')
const { restoreMarketFrame, restoreMarketLook, restoreMarketRun, canRemakeFrame, readMarketDraft, writeMarketDraft } = await load('marketSession')
const { nodePreset, buildOpRuns, patchNodeArgs, pickPort, opSpecFor } = await load('opNodes')
const { outfitInputs } = await load('lookbook')
const { canvasInputTarget } = await load('marketCanvas')
const photo = id => ({ kind: 'image', url: '/storage/' + id + '.webp' })
const assets = Object.fromEntries(['primary', 'model', 'aux', 'place', 'model3', 'primary3', 'aux3', 'place2', 'lookPose21', 'lookPose22'].map(k => [k, [photo(k)]]))
const look = (id, own = [], opts = {}) => ({
  id, own, style: 'studio', shots: [{ id: 1, view: 'front' }, { id: 2, view: 'angle' }], ...opts,
})
const plan = spec => ({ ...defaults(spec), seriesMode: true, looks: [
  look(1, [], { product: 'navy', styling: 'scarf', setting: 'studio floor' }),
  look(2, ['place'], { name: 'Spring', style: 'custom', setting: 'yellow wall', styling: 'hidden layers',
    shots: [{ id: 2, view: 'angle' }, { id: 1, view: 'walk', ratio: '4:5', pose: 'turn left' }] }),
  look(3, ['model', 'primary', 'aux'], { product: 'new style', styling: 'coat' }),
] })
const saved = (spec, f, a = assets) => {
  assert.equal(marketIssue(spec, f, a), undefined)
  const req = compileMarket(spec, f, a).request
  return { ...req, status: 'done', items: [{ inputs: req.bindings, final: req.graph.nodes.map(n => photo(n.ref)) }] }
}
const inputs = n => n.inputs.map(x => x.from)

for (const id of ['wig_tryon', 'outfit_series']) {
  const spec = formSpecs.get(id)
  test(id + ' inherits only selected roles and each follower uses the correct first shot', () => {
    const f = plan(spec)
    const run = saved(spec, f)
    const { nodes } = run.graph
    assert.equal(imageCount(id, f, assets), 6)
    assert(!run.meta.phase)
    assert.deepEqual(nodes.map(n => n.inputs[0].from), ['slot:primary_1', 'node:screen1', 'node:screen1', 'node:screen3', 'slot:primary3_1', 'node:screen5'])
    assert.deepEqual(inputs(nodes[3]), ['node:screen3', 'slot:model_1', 'slot:primary_1', 'slot:place2_1', 'slot:lookPose21_1', 'slot:aux_1'])
    assert.deepEqual(inputs(nodes[4]), ['slot:primary3_1', 'slot:model3_1', 'slot:aux3_1', 'slot:place_1'])
    assert.equal(nodes[2].args.market_fields.continuity, 'look')
    assert.match(nodes[3].args.instruction, /turn left/)
    assert.doesNotMatch(nodes[2].args.instruction, /turn left|studio floor/)
    assert.match(nodes[4].args.instruction, /studio floor/)
    assert.doesNotMatch(nodes[4].args.instruction, /yellow wall|navy/)
    assert(!JSON.stringify(run.meta.input).includes('hidden layers'))
    assert.equal(nodes[3].args.aspect_ratio, '4:5')
    assert.equal(checkMarketInputs(run, 5).field, 'modelId')
    assert.equal(checkMarketInputs(run, 6), undefined)
    assert.equal(checkMarketInputs(saved(spec, f, { ...assets, place2: assets.model })).field, 'place2')
    const state = restoreMarketRun(spec, run)
    assert.deepEqual(saved(spec, state.f, state.assets).graph, run.graph)
    assert.deepEqual(canvasInputTarget('lookPose22_1', f), { field: 'lookPose22', index: 0 })
    const swapped = structuredClone(run)
    swapped.graph.nodes[3].inputs[0].from = 'node:screen1'
    assert.equal(canRemakeFrame(swapped), false)
    const doc = marketDraft(id, f, {})
    assert.equal(doc.elements.filter(el => el.kind === 'op').length, 6)
    assert(doc.elements.some(el => el.needs?.some(n => n.label === '模特正面照')))
  })
  test(id + ' remakes a set or a shot without unrelated assets, even after a second edit', () => {
    const run = saved(spec, plan(spec))
    const single = restoreMarketFrame(spec, run, 'screen4')
    const result = saved(spec, single.f, single.assets)
    assert.equal(result.graph.nodes.length, 1)
    assert.deepEqual(result.bindings.lookAnchor_1, [photo('screen3')])
    assert.deepEqual(result.bindings.lookPose11_1, assets.lookPose21)
    assert.equal(result.graph.nodes[0].args.instruction, run.graph.nodes[3].args.instruction)
    const set = restoreMarketLook(spec, run, '2')
    const reshoot = saved(spec, set.f, set.assets)
    assert.deepEqual(reshoot.graph.nodes.map(n => n.inputs[0].from), ['slot:lookAnchor_1', 'node:screen1'])
    assert.deepEqual(reshoot.bindings.lookAnchor_1, [photo('screen1')])
    assert.equal(reshoot.graph.nodes[1].args.instruction, run.graph.nodes[3].args.instruction)
    reshoot.items[0].final[0] = photo('new')
    assert.deepEqual(restoreMarketFrame(spec, reshoot, 'screen2').assets.lookAnchor, [photo('new')])
    assert.deepEqual(restoreMarketFrame(spec, reshoot, 'screen1').assets.lookAnchor, [photo('screen1')])
    const alt = restoreMarketLook(spec, run, '3')
    assert.deepEqual(alt.assets.primary, assets.primary3)
    assert.deepEqual(alt.assets.place, assets.place)
    assert.deepEqual(alt.assets.model, assets.model3)
    assert.equal(alt.assets.lookAnchor, undefined)
    run.items[0].final.pop()
    assert.throws(() => restoreMarketFrame(spec, run, 'screen4'))
  })
  test(id + ' native presets support manual wiring and preserve handwritten instructions', () => {
    const app = id === 'wig_tryon' ? 'wig_series' : 'outfit_series'
    const request = saved(spec, plan(spec)).graph
    for (const j of [0, 1]) {
      const preset = nodePreset('market:' + app + (j ? '_shot' : ''))
      const op = { id: 'edit', kind: 'op', tool: preset.tool, args: structuredClone(preset.defaults), inputs: [] }
      assert.equal(opSpecFor(op).title, preset.title)
      op.args = patchNodeArgs(op, {
        'market_fields.product': 'navy', 'market_fields.view': j ? 'angle' : 'front', 'market_fields.styling': 'scarf',
        'market_fields.setting': 'studio floor', 'market_fields.outfitRef': true, 'market_fields.settingRef': true,
      })
      const get = key => ({ id: key, ...photo(key) })
      for (const input of request.nodes[j].inputs) {
        assert(buildOpRuns(op, get)[0].error)
        op.inputs.push({ port: pickPort(op, 'image').key, elementId: input.from })
      }
      const [run] = buildOpRuns(JSON.parse(JSON.stringify(op)), get)
      assert.equal(run.error, undefined)
      assert.equal(run.args.instruction, request.nodes[j].args.instruction)
      assert.deepEqual(run.args.market_refs, request.nodes[j].args.market_refs)
      op.args.instruction += '\nKeep the light low.'
      op.args = patchNodeArgs(op, { 'market_fields.pose': 'look up', 'market_fields.settingRef': false })
      assert.match(op.args.instruction, /Keep the light low/)
      assert.match(op.args.instruction, /look up/)
      assert(buildOpRuns(op, get)[0].error)
    }
  })
}

test('lookbook limits, deleted overrides and mode switches do not leak into a job', () => {
  const spec = formSpecs.get('wig_tryon')
  const f = plan(spec)
  for (const looks of [[], [look(2)], [look(1), look(1)], [look(1), look(2, ['aux', 'aux'])], [look(1, [], { shots: [] })],
    [look(1, [], { shots: [{ id: 1, view: 'back' }, { id: 2, view: 'front' }] })],
    [look(1, [], { texture: 'wrong' })], [look(1, [], { shots: [{ id: 1, view: 'fit' }] })]]) {
    assert(marketIssue(spec, { ...f, looks }, assets))
  }
  const shots = Array.from({ length: 6 }, (_, i) => ({ id: i + 1, view: 'angle' }))
  const looks = [1, 2, 3].map(id => look(id, [], { shots: structuredClone(shots) }))
  assert(marketIssue(spec, { ...f, looks }, assets))
  looks[2].shots.splice(2)
  assert.equal(saved(spec, { ...f, looks }).graph.nodes.length, 14)
  const legacy = saved(spec, { ...f, seriesMode: false })
  assert.equal(legacy.meta.input.looks, undefined)
  assert.deepEqual(Object.keys(legacy.bindings), ['primary_1', 'model_1'])
  assert.equal(marketIssue(spec, f, { ...assets, model3: [] }).field, 'model3')
  assert.equal(marketIssue(spec, f, { ...assets, model3: [{ ...photo('p'), talent_id: 'a', view: 'back' }] }).field, 'model3')
})

test('multiple photos specify one product and the draft retains its own reference order', () => {
  const spec = formSpecs.get('outfit_series')
  const f = plan(spec)
  const a = { ...assets, primary: [photo('jacket'), photo('back'), photo('buttons')] }
  const run = saved(spec, f, a)
  assert.deepEqual(inputs(run.graph.nodes[1]).slice(0, 5), ['node:screen1', 'slot:model_1', 'slot:primary_1', 'slot:primary_2', 'slot:primary_3'])
  const person = { ...photo('face'), talent_id: 'abc', view: 'front' }
  assert.deepEqual(outfitInputs([person, ...a.primary]), { primary: a.primary, model: [person] })
  assert.deepEqual(outfitInputs([a.primary[0], photo('face'), ...a.primary.slice(1)]), { primary: a.primary, model: [photo('face')] })
  const original = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage')
  const data = new Map()
  try {
    Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: { getItem: k => data.get(k), setItem: (k, v) => data.set(k, v) } })
    assert(writeMarketDraft('batch', { f, assets: a }))
    assert.deepEqual(readMarketDraft('batch', spec).assets, a)
  } finally {
    if (original) Object.defineProperty(globalThis, 'sessionStorage', original)
    else delete globalThis.sessionStorage
  }
})

test('switching wig modes imports active references once and keeps the two wardrobes separate', async () => {
  const { switchWigPlan } = await load('lookbook')
  const spec = formSpecs.get('wig_tryon')
  const f = { ...defaults(spec), wigPose: { studio: 'lean right' }, wigSetting: { studio: 'porch' } }
  const photos = { ...assets, wigPosestudio: [photo('pose')], wigSettingstudio: [photo('porch')] }
  const first = switchWigPlan(f, photos, true)
  const run = saved(spec, first.f, first.assets)
  assert(!run.bindings.aux_1)
  assert.deepEqual(run.bindings.lookPose11_1, photos.wigPosestudio)
  assert.deepEqual(run.bindings.place_1, photos.wigSettingstudio)
  assert.match(run.graph.nodes[0].args.instruction, /lean right/)
  first.assets.aux = [photo('blazer')]
  const legacy = switchWigPlan(first.f, first.assets, false)
  assert.deepEqual(legacy.assets.aux, assets.aux)
  assert(!saved(spec, legacy.f, legacy.assets).bindings.lookPose11_1)
  const again = switchWigPlan(legacy.f, legacy.assets, true)
  assert.deepEqual(again.assets.aux, [photo('blazer')])
  const active = switchWigPlan({ ...f, wardrobe: 'reference' }, photos, true)
  assert.deepEqual(saved(spec, active.f, active.assets).bindings.aux_1, assets.aux)
})
