import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createTestServer } from './testServer.mjs'

const server = await createTestServer()
const load = name => server.ssrLoadModule('/src/lib/' + name + '.ts')
const { defaults, formSpecs } = await load('marketKit')
const { marketDraft } = await load('marketBoard')
const { compileMarket, marketIssue, checkMarketInputs } = await load('marketFlow')
const { restoreMarketFrame, restoreProof, restoreMarketRun } = await load('marketSession')
const { buildOpRuns, patchNodeArgs, nodePreset, opSpecFor, connectInput, unmetNeeds, pickPort } = await load('opNodes')
const { recipeFromOps } = await load('recipes')
const { compileRecipe } = await load('flowGraph')
const spec = formSpecs.get('wig_tryon')
const photo = key => ({ kind: 'image', url: '/storage/' + key + '.webp' })
const assets = { primary: [photo('product')], model: [photo('model')], aux: [photo('garment')] }
const run = (fields, phase) => {
  const r = compileMarket(spec, { ...defaults(spec), ...fields }, assets, 'image', phase).request
  return { ...r, id: 'example', status: 'done', items: [{ status: 'done', inputs: r.bindings, final: r.graph.nodes.map(n => photo(n.ref)) }] }
}

test('wig studio chooses one front and one product. Lifestyle shots share the same approved portrait', () => {
  const f = defaults(spec)
  assert.equal(f.proofFirst, true)
  assert.equal(f.aspectRatio, '3:4')
  assert.equal(f.resolution, '2K')
  assert.equal(marketIssue(spec, f, assets), undefined)
  for (const [key, value] of Object.entries({ model: [], primary: [], aux: [] })) {
    assert.equal(marketIssue(spec, { ...f, wardrobe: 'reference' }, { ...assets, [key]: value }).field, key)
  }
  const model = [{ ...photo('source'), talent_id: 'x', view: 'source_photo' }]
  assert.equal(marketIssue(spec, f, { ...assets, model }).field, 'model')
  assert.equal(marketIssue(spec, f, { ...assets, model: [{ ...model[0], view: 'front' }] }), undefined)
  const full = run({ texture: 'twists', wigNotes: 'matte, collarbone', wardrobe: 'ivory' })
  assert.deepEqual(Object.keys(full.bindings), ['primary_1', 'model_1'])
  assert.equal(checkMarketInputs(full, 2).field, 'modelId')
  assert.equal(checkMarketInputs(full, 3), undefined)
  assert.deepEqual(full.graph.nodes.map(n => n.name), ['棚拍定妆', '咖啡馆倾听', '街边回眸'])
  assert.match(full.graph.nodes[0].args.instruction, /ivory fine-rib/)
  for (const [i, n] of full.graph.nodes.entries()) {
    assert.match(n.args.instruction, /two-ply/)
    assert.match(n.args.instruction, /matte, collarbone/)
    assert.deepEqual(n.inputs.map(v => v.from), i ? ['node:screen1', 'slot:model_1', 'slot:primary_1'] : ['slot:primary_1', 'slot:model_1'])
  }
  const withLook = run({ wardrobe: 'reference' })
  assert.equal(withLook.graph.nodes[0].inputs[2].from, 'slot:aux_1')
  assert(withLook.graph.nodes.slice(1).every(n => n.inputs.every(i => i.from !== 'slot:aux_1')))
  assert.equal(checkMarketInputs({ ...full, bindings: { ...full.bindings, primary_1: assets.model } }).field, 'model')
})

test('wig scene settings reject invalid selections and keep custom instructions local to the shot', () => {
  const f = defaults(spec)
  for (const scenes of [['cafe', 'cafe'], ['custom'], ['unknown'], ['home', 'park', 'cafe', 'street', 'work', 'roots']]) {
    assert.equal(marketIssue(spec, { ...f, scenes }, assets).field, 'scenes')
  }
  const fields = { ...f, scenes: ['custom', 'back', 'roots', 'ends', 'profile'],
    sceneNotes: { custom: 'quiet library', home: 'hidden draft' } }
  assert.equal(marketIssue(spec, fields, assets), undefined)
  const six = run(fields)
  assert.equal(six.graph.nodes.length, 6)
  assert.equal(six.graph.nodes.filter(n => n.args.instruction.includes('quiet library')).length, 1)
  assert(!JSON.stringify(six.meta).includes('hidden draft'))
  assert.equal(run({ scenes: [] }).graph.nodes.length, 1)
  assert.throws(() => run({ scenes: [] }, 'first'))
})

test('wig presets lead with the moment and its own light, keeping studio direction out of location and detail shots', () => {
  const scenes = spec.fields.find(field => field.n === 'scenes')
  const studio = run({ wardrobe: 'reference' }, 'first').graph.nodes[0].args.instruction
  assert.match(studio, /daylight studio/)
  assert.match(studio, /eye level/)
  assert.match(studio, /neck accessory/)
  assert.match(studio, /No handbag/)
  assert.match(studio, /natural asymmetry and makeup/)
  assert.match(studio, /Image 1 supplies only the wig/)
  assert.match(studio, /face, makeup, clothing and background/)
  assert.doesNotMatch(studio, /sole wardrobe reference|Exclude the clothes from image 2/)
  const candid = ['cafe', 'street', 'home', 'work', 'park', 'evening']
  const directions = new Set()
  for (const key of Object.keys(scenes.labels)) {
    const note = key === 'custom' ? 'On-camera flash, looking straight into the lens' : ''
    const { graph } = run({ scenes: [key], sceneNotes: { [key]: note } })
    const prompt = graph.nodes[1].args.instruction
    assert(prompt.startsWith(scenes.guidance[key] + '\n'), key)
    assert.equal(prompt.includes('One candid photograph in available light'), candid.includes(key), key)
    assert.match(prompt, /Image 2 alone identifies the wearer/)
    assert.match(prompt, /brow shape, eyelids, eye spacing/)
    assert.doesNotMatch(prompt, /No handbag|makeup exactly as subtle/)
    assert.match(prompt, /Image 3 supplies only the wig/)
    assert.match(prompt, /Image 1 is the sole wardrobe reference/)
    assert.match(prompt, /sleeve length, neckline/)
    assert.match(prompt, /Exclude the clothes from image 2/)
    assert.match(prompt, /face, makeup, clothing and background/)
    assert.doesNotMatch(prompt, /product catalog|skin pores|neutral fill|daylight studio|level gaze into the lens/i)
    if (key === 'custom') {
      assert(prompt.includes(note))
      assert.doesNotMatch(prompt, /No frontal fill/)
    } else {
      assert(scenes.hints[key])
      assert(!prompt.includes(scenes.hints[key]))
    }
    directions.add(scenes.guidance[key])
  }
  assert.equal(directions.size, Object.keys(scenes.labels).length)
})

test('studio gaze changes only the first shot and survives reuse and hand-edited canvas notes', () => {
  const casual = run({ wardrobe: 'reference' })
  const candid = run({ wardrobe: 'reference', studioGaze: 'candid' })
  const direct = run({ studioGaze: 'direct', wardrobe: 'reference' })
  const first = candid.graph.nodes[0]
  const second = direct.graph.nodes[0]
  assert.equal(casual.graph.nodes[0].args.market_fields.studioGaze, 'casual')
  assert.match(casual.graph.nodes[0].args.instruction, /Ordinary phone JPEG/)
  assert.doesNotMatch(casual.graph.nodes[0].args.instruction, /Handheld|soft matte finish/)
  assert.deepEqual(casual.graph.nodes.slice(1), direct.graph.nodes.slice(1))
  assert.equal(first.args.market_fields.studioGaze, 'candid')
  assert.match(first.args.instruction, /beginning of a reply/)
  assert.match(second.args.instruction, /meeting the lens directly/)
  for (const { args } of [first, second]) {
    assert.match(args.instruction, /One high window/)
    assert.doesNotMatch(args.instruction, /soft matte finish|Weight on one hip/)
    assert.match(args.instruction, /below all the hair ends/)
  }
  assert.deepEqual(candid.graph.nodes.slice(1), direct.graph.nodes.slice(1))
  assert.equal(restoreMarketRun(spec, direct).f.studioGaze, 'direct')
  assert.equal(marketIssue(spec, { ...defaults(spec), studioGaze: 'other' }, assets).field, 'studioGaze')
  const note = '\nKeep the blue studio wall.'
  const args = patchNodeArgs(first, { instruction: first.args.instruction + note })
  const changed = patchNodeArgs({ ...first, args }, { 'market_fields.studioGaze': 'direct' })
  assert.equal(changed.instruction, second.args.instruction + note)
  const relaxed = patchNodeArgs({ ...first, args: changed }, { 'market_fields.studioGaze': 'casual' })
  assert.equal(relaxed.instruction, casual.graph.nodes[0].args.instruction + note)
  const legacy = structuredClone(first)
  delete legacy.args.market_fields.studioGaze
  const old = patchNodeArgs(legacy, { instruction: '' })
  assert.match(old.instruction, /Weight on one hip/)
  const upgraded = patchNodeArgs({ ...legacy, args: old }, { 'market_fields.studioGaze': 'candid' })
  assert.equal(upgraded.instruction, first.args.instruction)
})

test('reusing a legacy studio and remaking dinner recompile the current directions without changing old outputs', () => {
  const fields = { wardrobe: 'reference', scenes: ['home', 'evening'], sceneNotes: { home: 'linen chair' } }
  const first = run(fields, 'first')
  const rest = run(fields, photo('approved'))
  for (const node of [...first.graph.nodes, ...rest.graph.nodes]) node.args.instruction = 'Old catalog instruction'
  const snapshot = structuredClone([first, rest])
  const start = restoreMarketRun(spec, first)
  const reshoot = compileMarket(spec, start.f, start.assets, 'image', 'first').request
  assert.equal(reshoot.graph.nodes.length, 1)
  assert.match(reshoot.graph.nodes[0].args.instruction, /daylight studio/)
  assert.deepEqual(reshoot.bindings, first.bindings)
  assert.deepEqual(start.f.scenes, fields.scenes)
  const review = restoreProof(spec, first)
  const [home, evening] = compileMarket(spec, review.f, review.assets, 'image', review.proof).request.graph.nodes
  assert.match(home.args.instruction, /eyes following a line/)
  assert.match(home.args.instruction, /pale plaster wall/)
  assert.match(home.args.instruction, /linen chair/)
  assert.match(evening.args.instruction, /halfway through a laugh/)
  assert.match(evening.args.instruction, /amber table lamp/)
  assert.doesNotMatch(evening.args.instruction, /linen chair|paperback/)
  const target = restoreMarketFrame(spec, rest, 'screen3')
  const redo = compileMarket(spec, target.f, target.assets, 'image', target.proof).request
  assert.deepEqual(redo.bindings.anchor_1, [photo('approved')])
  assert.deepEqual(redo.graph.nodes.map(node => node.args.instruction), [evening.args.instruction])
  assert.deepEqual([first, rest], snapshot)
})

test('proof, confirmation and single-shot remake each submit only their own billable nodes', () => {
  const first = run({ wardrobe: 'reference', sceneNotes: { street: 'red wall' } }, 'first')
  assert.equal(first.graph.nodes.length, 1)
  const state = restoreProof(spec, first)
  assert.deepEqual(state.proof, photo('screen1'))
  assert.equal(restoreMarketRun(spec, first).proof, undefined)
  const rest = run(state.f, state.proof)
  assert.deepEqual(rest.graph.nodes.map(n => n.ref), ['screen2', 'screen3'])
  assert(rest.graph.nodes.every(n => n.inputs[0].from === 'slot:anchor_1'))
  assert.deepEqual(rest.bindings.anchor_1, [state.proof])
  for (const source of [rest, run(state.f)]) {
    const target = restoreMarketFrame(spec, source, 'screen3')
    assert.deepEqual(target.f.scenes, ['street'])
    const redo = compileMarket(spec, target.f, target.assets, 'image', target.proof).request
    assert.equal(redo.graph.nodes.length, 1)
    assert.equal(redo.graph.nodes[0].name, '街边回眸')
    assert.match(redo.graph.nodes[0].args.instruction, /red wall/)
    assert.deepEqual(redo.bindings.anchor_1, [state.proof])
  }
  const studio = restoreMarketFrame(spec, run({}), 'screen1')
  assert.equal(compileMarket(spec, studio.f, studio.assets).request.graph.nodes.length, 1)
  delete rest.items[0].inputs.anchor_1
  assert.throws(() => restoreMarketFrame(spec, rest, 'screen2'))
  first.items[0].final = []
  assert.throws(() => restoreProof(spec, first))
})

test('empty wig templates share input slots and keep their roles even if the model is connected first', () => {
  const doc = marketDraft(spec.id)
  const ops = doc.elements.filter(el => el.kind === 'op')
  assert.equal(ops.length, 3)
  const slots = new Set(ops.flatMap(op => unmetNeeds(op).map(n => n.slot)))
  assert.equal(slots.size, 2)
  for (const op of ops) {
    for (const need of [...unmetNeeds(op)].sort(a => a.label === '模特正面照' ? -1 : 1)) {
      Object.assign(op, connectInput(op, { port: need.port, elementId: need.label }, need.port === 'refs', need.slot))
    }
    assert.deepEqual(unmetNeeds(op), [])
  }
  assert.deepEqual(ops[1].inputs.filter(i => i.port === 'refs').map(i => i.elementId), ['模特正面照', '假发实拍图'])
  assert.equal(ops[2].inputs.find(i => i.port === 'image').fromOp, ops[0].id)
})

test('manual wig presets compile and reopen as native edits with the same instructions and source order', () => {
  const specToOp = name => {
    const preset = nodePreset(name)
    const op = { id: name, x: 0, y: 0, kind: 'op', tool: preset.tool, args: structuredClone(preset.defaults), inputs: [] }
    assert.equal(opSpecFor(op), preset)
    return op
  }
  const studio = specToOp('market:wig_tryon')
  const scene = specToOp('market:wig_scene')
  const get = id => [studio, scene].find(op => op.id === id) || { ...photo(id), id }
  const connect = (op, id) => {
    const port = pickPort(op, 'image')
    op.inputs.push({ port: port.key, elementId: id })
  }
  const full = run({ texture: 'twists', wardrobe: 'reference', scenes: ['street'], sceneNotes: { street: 'bus stop' } })
  for (const [i, op] of [studio, scene].entries()) {
    const extra = i ? { 'market_fields.scenes': 'street', 'market_fields.sceneNotes': 'bus stop' } : { 'market_fields.wardrobe': 'reference' }
    op.args = patchNodeArgs(op, { ...extra, 'market_fields.texture': 'twists' })
    assert.equal(op.args.instruction, full.graph.nodes[i].args.instruction)
    assert(buildOpRuns(op, get)[0].error)
    const ids = i ? ['studio', 'model', 'product'] : ['product', 'model', 'garment']
    ids.forEach(id => connect(op, id))
    const [compiled] = buildOpRuns(JSON.parse(JSON.stringify(op)), get)
    assert.equal(compiled.error, undefined)
    assert.deepEqual(compiled.refIds, ids)
    assert.equal(compiled.args.instruction, full.graph.nodes[i].args.instruction)
  }
  scene.inputs[0] = { fromOp: studio.id, port: 'image' }
  const saved = recipeFromOps([studio, scene], get, 'Wig')
  const graph = compileRecipe(JSON.parse(JSON.stringify(saved)))
  assert.equal(graph.nodes[1].inputs[0].from, 'node:n1')
  assert.equal(graph.nodes[1].args.instruction, full.graph.nodes[1].args.instruction)
  scene.args = patchNodeArgs(scene, { instruction: scene.args.instruction + '\nKeep the scarf.' })
  scene.args = patchNodeArgs(scene, { 'market_fields.scenes': 'roots', model: 'new-model', resolution: '4K' })
  assert.match(scene.args.instruction, /Keep the scarf/)
  assert.match(scene.args.instruction, /temples, root spacing/)
  assert(!scene.args.instruction.includes('Street portrait'))
  assert.doesNotMatch(scene.args.instruction, /candid photograph/)
  scene.args = patchNodeArgs(scene, { 'market_fields.scenes': 'evening', 'market_fields.sceneNotes': '' })
  assert.match(scene.args.instruction, /Keep the scarf/)
  assert.match(scene.args.instruction, /amber table lamp/)
  assert.doesNotMatch(scene.args.instruction, /temples, root spacing|bus stop/)
  scene.args = patchNodeArgs(scene, { instruction: '' })
  assert.equal(scene.args.instruction, run({ scenes: ['evening'], texture: 'twists' }).graph.nodes[1].args.instruction)
})

test('Smart Start and canvas selections preserve wig, portrait and optional wardrobe without merging roles', async () => {
  const { marketRecipes } = await load('marketKit')
  const { prefillTemplate } = await load('templateApp')
  const { wigInputs } = await load('wigTryon')
  const { talentFront } = await load('talentPack')
  const recipe = marketRecipes.find(item => item.id === spec.id)
  const { values, overrides } = prefillTemplate(recipe, [photo('product'), photo('model'), photo('garment')], 'off-center part',
    { aspect: '4:5', resolution: '4K', count: 1 })
  assert.deepEqual(values, assets)
  const detail = overrides.image.detail
  assert.deepEqual(detail, { wigNotes: 'off-center part', aspectRatio: '4:5', resolution: '4K', imageCount: 1, scenes: [], wardrobe: 'reference' })
  const source = { ...photo('source'), status: 'approved', view: 'source_photo' }
  const model = { source: 'real', id: 'demo', assets: [source] }
  assert.deepEqual(talentFront(model), [])
  const [front] = talentFront({ ...model, assets: [source, { ...source, ...photo('front'), view: 'front' }] })
  const withModel = prefillTemplate(recipe, [photo('product'), photo('garment')], '', {}, model.id, front)
  assert.deepEqual(withModel.values.model, [front])
  assert.deepEqual(withModel.values.aux, assets.aux)
  const items = [{ ...front, view: 'profile_left' }, ...assets.primary, front, ...assets.aux]
  assert.deepEqual(wigInputs(items), withModel.values)
})

test('free shots replace conflicting actions, lighting and wardrobe, with independent copies and remakes', () => {
  const fields = {
    wardrobe: 'custom', scenes: ['home', 'home~2', 'custom', 'custom~2'],
    wigSetting: { studio: 'night train', 'home~2': 'candlelit patio', custom: 'beach', 'custom~2': 'arcade' },
    wigPose: { studio: 'standing', home: 'straighten cuffs', 'home~2': 'wave', park: 'hidden' },
    wigOutfit: { studio: 'white blouse', 'home~2': 'red silk', park: 'hidden' },
    sceneNotes: { 'custom~2': 'full body' },
  }
  const f = { ...defaults(spec), ...fields }
  assert.equal(marketIssue(spec, f, assets), undefined)
  for (const invalid of [{ wigOutfit: {} }, { wigSetting: { custom: 'beach' }, sceneNotes: {} }, { wigPose: { home: 'a'.repeat(501) } },
    { scenes: ['home~1'] }, { scenes: ['home~6'] }, { scenes: ['home~2~2'] }]) {
    assert(marketIssue(spec, { ...f, ...invalid }, assets))
  }
  const r = run(fields)
  assert(!JSON.stringify(r).includes('hidden'))
  assert(!r.bindings.aux_1)
  const [studio, home, copy, beach, arcade] = r.graph.nodes.map(n => n.args.instruction)
  assert.match(studio, /night train.*standing/)
  assert.match(studio, /white blouse/)
  assert.doesNotMatch(studio, /studio|overcast|Seated|one high window/i)
  assert.match(home, /morning side light.*straighten cuffs/)
  assert.match(home, /sole wardrobe/)
  assert.doesNotMatch(home, /paperback|red silk/)
  assert.match(copy, /candlelit patio.*wave/)
  assert.match(copy, /red silk/)
  assert.doesNotMatch(copy, /sole wardrobe|paperback|morning side light/)
  assert.doesNotMatch(beach, /arcade|full body/)
  assert.match(arcade, /full body/)
  const proof = restoreProof(spec, run(fields, 'first'))
  const rest = run(proof.f, proof.proof)
  const target = restoreMarketFrame(spec, rest, 'screen3')
  const redo = compileMarket(spec, target.f, target.assets, 'image', target.proof).request
  assert.deepEqual(redo.meta.input.scenes, ['home~2'])
  assert.deepEqual(redo.meta.input.wigPose, { studio: 'standing', 'home~2': 'wave' })
  assert.equal(redo.graph.nodes[0].args.instruction, copy)
  const hidden = run({ ...fields, wardrobe: 'original' })
  assert(!JSON.stringify(hidden).includes('white blouse'))
})

test('canvas free directions preserve handwritten lines and can return to preset rules', () => {
  const preset = run({ scenes: ['home'] }).graph.nodes[1]
  const note = '\nKeep the ring.'
  preset.args.instruction += note
  const patch = { 'market_fields.wigSetting': 'rain', 'market_fields.wigPose': 'dance', 'market_fields.wigOutfit': 'denim' }
  const edited = patchNodeArgs(preset, patch)
  assert.match(edited.instruction, /rain.*dance/)
  assert.match(edited.instruction, /denim/)
  assert.doesNotMatch(edited.instruction, /paperback|sole wardrobe/)
  assert(edited.instruction.includes(note))
  const clean = patchNodeArgs({ ...preset, args: edited }, Object.fromEntries(Object.keys(patch).map(k => [k, ''])))
  assert.equal(clean.instruction, preset.args.instruction)
})

test('image directions follow the shot through proof, shared copies and isolated remake', async () => {
  const { canvasInputTarget } = await load('marketCanvas')
  const refs = { ...assets, wigSettingstudio: [photo('wall')], wigPosestudio: [photo('stand')],
    wigOutfitcustom: [photo('outfit')], wigPosecustom: [photo('tilt')], wigSettingcustom: [photo('room')],
    wigPosecustom2: [photo('tilt')], wigSettinghome: [photo('unused')] }
  const fields = { ...defaults(spec), wardrobe: 'reference', scenes: ['custom', 'custom~2'],
    wigPose: { studio: 'look left' }, wigOutfit: { studio: 'hidden jacket', custom: 'no scarf' }, wigWardrobeNotes: 'long sleeves' }
  assert.equal(marketIssue(spec, fields, refs), undefined)
  const make = (f, assets, phase) => {
    const r = compileMarket(spec, f, assets, 'image', phase).request
    return { ...r, id: 'ref', status: 'done', items: [{ status: 'done', inputs: r.bindings, final: r.graph.nodes.map(n => photo(n.ref)) }] }
  }
  const first = make(fields, refs, 'first')
  const studio = first.graph.nodes[0]
  assert(!JSON.stringify(first).includes('hidden jacket'))
  assert(!JSON.stringify(first).includes('unused'))
  assert.match(studio.args.instruction, /image 3 exclusively.*long sleeves/)
  assert.match(studio.args.instruction, /Image 4 supplies only the setting/)
  assert.match(studio.args.instruction, /Image 5 supplies only the body pose.*look left/)
  assert.doesNotMatch(studio.args.instruction, /One high window|Seated at/)
  const state = restoreProof(spec, first)
  const rest = make(state.f, state.assets, state.proof)
  const [all, copy] = rest.graph.nodes
  assert.deepEqual(all.inputs.slice(3).map(l => l.from), ['slot:wigSettingcustom_1', 'slot:wigPosecustom_1', 'slot:wigOutfitcustom_1'])
  assert.match(all.args.instruction, /image 6 exclusively.*no scarf/)
  assert.doesNotMatch(all.args.instruction, /sole wardrobe|long sleeves/)
  assert.match(copy.args.instruction, /Image 4 supplies only the body pose/)
  assert.match(copy.args.instruction, /sole wardrobe/)
  assert.equal(checkMarketInputs(rest, 5).field, 'modelId')
  assert.equal(checkMarketInputs(rest, 6), undefined)
  assert.equal(checkMarketInputs(make(fields, { ...refs, wigPosecustom: refs.wigSettingcustom })).field, 'wigPosecustom')
  const redo = restoreMarketFrame(spec, rest, 'screen3')
  const request = make(redo.f, redo.assets, redo.proof)
  assert.equal(request.graph.nodes[0].args.instruction, copy.args.instruction)
  assert.equal(request.bindings.wigPosecustom_1, undefined)
  assert.deepEqual(request.bindings.wigPosecustom2_1, refs.wigPosecustom2)
  assert.deepEqual(canvasInputTarget('wigPosecustom2_1', fields), { field: 'wigPosecustom2', index: 0 })
})

test('manually connected wig references match the form and reject missing links', () => {
  const preset = nodePreset('market:wig_scene')
  const op = { id: 'scene', x: 0, y: 0, kind: 'op', tool: preset.tool, args: structuredClone(preset.defaults), inputs: [] }
  const get = id => ({ ...photo(id), id })
  const refs = { ...assets, wigSettingcafe: [photo('park')], wigPosecafe: [photo('jump')], wigOutfitcafe: [photo('suit')] }
  const form = compileMarket(spec, defaults(spec), refs).request.graph.nodes[1]
  op.args = patchNodeArgs(op, { 'market_fields.wigSettingRef': true, 'market_fields.wigPoseRef': true, 'market_fields.wigOutfitRef': true })
  for (const id of ['proof', 'model', 'wig', 'park', 'jump', 'suit']) {
    assert(buildOpRuns(op, get)[0].error)
    op.inputs.push({ port: pickPort(op, 'image').key, elementId: id })
  }
  const [compiled] = buildOpRuns(JSON.parse(JSON.stringify(op)), get)
  assert.equal(compiled.error, undefined)
  assert.deepEqual(compiled.args.market_refs, form.args.market_refs)
  assert.equal(compiled.args.instruction, form.args.instruction)
  op.args = patchNodeArgs(op, { 'market_fields.wigSettingRef': false })
  assert.match(op.args.instruction, /Image 4 supplies only the body pose/)
  assert.doesNotMatch(op.args.instruction, /supplies only the setting/)
  assert(buildOpRuns(op, get)[0].error)
})

test('a draft keeps the images and changing wardrobe source keeps its text separate', async () => {
  const { readMarketDraft, writeMarketDraft } = await load('marketSession')
  const original = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage')
  const store = new Map()
  Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: {
    getItem: k => store.get(k), setItem: (k, v) => store.set(k, v),
  } })
  try {
    const state = { f: { ...defaults(spec), wardrobe: 'reference', wigOutfit: { studio: 'coat' }, wigWardrobeNotes: 'remove bag' },
      assets: { ...assets, wigSettingstudio: [photo('studio')], wigPosecafe: [photo('pose')], wigOutfitstreet: [photo('denim')] } }
    assert(writeMarketDraft('wig', state))
    const draft = readMarketDraft('wig', spec)
    assert.deepEqual(draft.assets, state.assets)
    const graph = compileMarket(spec, draft.f, draft.assets).request.graph
    assert.match(graph.nodes[0].args.instruction, /remove bag/)
    assert.doesNotMatch(graph.nodes[0].args.instruction, /coat/)
    const custom = compileMarket(spec, { ...draft.f, wardrobe: 'custom' }, draft.assets).request
    assert.match(custom.graph.nodes[0].args.instruction, /coat/)
    assert(!JSON.stringify(custom).includes('remove bag'))
    assert(!custom.bindings.aux_1)
  } finally {
    if (original) Object.defineProperty(globalThis, 'sessionStorage', original)
    else delete globalThis.sessionStorage
  }
})
