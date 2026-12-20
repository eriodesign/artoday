import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createTestServer } from './testServer.mjs'

const server = await createTestServer()
const { normalizeModels, billableUsd } = await server.ssrLoadModule('/src/lib/models.ts')
const { compileViralVideo, defaultViralDirection, estimateViralVideoCost, viralDirectionError, viralVideoRecipe } =
  await server.ssrLoadModule('/src/lib/viralVideo.ts')
const { buildBoardDoc } = await server.ssrLoadModule('/src/lib/runToBoard.ts')
const { buildOpRuns } = await server.ssrLoadModule('/src/lib/opNodes.ts')
const { compileRecipe } = await server.ssrLoadModule('/src/lib/flowGraph.ts')
const { parseRecipeJson } = await server.ssrLoadModule('/src/lib/recipeJson.ts')
const { viralFormFromRun, viralRunMeta } = await server.ssrLoadModule('/src/lib/viralHistory.ts')
const { requestedFirstTake, pendingFirstTake, withFirstTakePreview, firstApproval, continuationOptions } = await server.ssrLoadModule('/src/lib/viralFirstTake.ts')
const { itemArgs } = await server.ssrLoadModule('/src/lib/flowItem.ts')

const models = normalizeModels([
  { id: 'minimax-h3-v2', code: 'minimax-h3-v2', modality: 'video', max_refs: 10, max_reference_videos: 1,
    max_reference_video_seconds: 15, pricing: { second: { '768p': .04 } } },
  { id: 'look-test', code: 'look-test', modality: 'image', max_refs: 3, pricing: { image: { '2k': .07 }, ref: .01 } },
])
const video = models.find(m => m.modality === 'video')
const still = models.find(m => m.modality === 'image')
const image = name => ({ name, url: '/storage/' + name + '.jpg' })
const form = (presenter = 'auto') => ({
  product: image('garment'), refVideo: { name: 'action', url: '/storage/ref.mp4', duration: 20, sourceKind: 'upload' },
  model: video.code, resolution: '768p', aspectRatio: '3:4', language: 'en', duration: 20, prompt: '',
  talentId: 'lead', supportingTalentId: 'guest',
  direction: {
    ...defaultViralDirection(10), followSource: true, garmentLook: true, presenter, productDetail: image('detail'),
    scene: image('scene'), outfit: image('outfit'), portrait: image('portrait'),
    shots: [0, 1].map(() => defaultViralDirection(10).shots[0]),
  },
})
const images = node => node.inputs.filter(i => i.arg === 'reference_images').map(i => i.from)

test('C44 first-take approval is opt-in, tied to the saved first clip and never copied to the canvas', () => {
  const compiled = compileViralVideo(form(), video, undefined, still)
  const graph = withFirstTakePreview(compiled.graph)
  const join = graph.nodes.find(n => n.ref === 'join')
  const clip = { kind: 'video', url: '/storage/first.mp4' }
  const item = { index: 0, status: 'needs_review', inputs: compiled.bindings,
    steps: [{ ref: 'video1', tool: 'generate_video', status: 'done', outputs: [clip] }],
    qa: { viral_preview: { ref: 'video1', token: 'once', join: 'join' } } }
  const run = { id: 'r', app_id: 'viral-video', graph, status: 'done', items: [item] }
  assert.equal(requestedFirstTake(run), true)
  assert.equal(requestedFirstTake({ ...run, graph: compiled.graph }), false)
  const pending = pendingFirstTake(run)
  assert.equal(pending.output, clip)
  assert.deepEqual(pending.overrides, { join: { viral_approve_first: 'once' } })
  assert.deepEqual(itemArgs(join, { overrides: pending.overrides }), compiled.graph.nodes.at(-1).args)
  for (const patch of [{ work_id: 'w' }, { own_run: false }, { status: 'running' }, { graph: compiled.graph }]) {
    assert.equal(pendingFirstTake({ ...run, ...patch }), undefined)
  }
  for (const patch of [{ final: [clip] }, { status: 'done' }, { qa: null },
    { steps: [...item.steps, { ...item.steps[0], ref: 'video2' }] },
    { qa: { viral_preview: { ...item.qa.viral_preview, ref: 'video2' } } }]) {
    assert.equal(pendingFirstTake({ ...run, items: [{ ...item, ...patch }] }), undefined)
  }
  const plain = form()
  plain.direction.garmentLook = false
  assert.throws(() => withFirstTakePreview(compileViralVideo(plain, video).graph))
})

test('C44 creates and prices exactly one try-on, with only product photos and one lead view', () => {
  for (const presenter of ['auto', 'image', 'talent']) {
    const input = form(presenter)
    const { graph, bindings, recipe } = compileViralVideo(input, video, undefined, still)
    const look = graph.nodes.filter(n => n.tool === 'generate_image')
    assert.equal(look.length, 1)
    assert.equal(look[0].ref, 'look')
    assert.equal(look[0].name, '试穿定妆图')
    assert.equal(look[0].args.model, still.code)
    assert.equal(look[0].args.count, 1)
    assert.equal(look[0].args.resolution, '2K')
    assert.equal(look[0].args.aspect_ratio, input.aspectRatio)
    assert.match(look[0].args.prompt, /^Wear the supplied garment on the lead/)
    assert.equal(bindings.look, undefined)
    assert.equal(recipe.inputs.some(i => i.key === 'look'), false)
    const lead = presenter === 'auto' ? [] : [presenter === 'image' ? 'slot:presenter' : 'node:talent']
    const products = ['slot:product', 'slot:productDetail']
    assert.deepEqual(images(look[0]), [...products, ...lead])
    assert.equal(look[0].args.reference_roles, 'product,product' + (lead.length ? ',presenter' : ''))
    if (presenter === 'talent') assert.equal(graph.nodes.find(n => n.ref === 'talent').args.max_views, 1)
    for (const i of [1, 2]) {
      const guest = presenter === 'talent' && i === 1
      const plan = graph.nodes.find(n => n.ref === 'analyze' + i)
      if (presenter === 'auto') assert.match(plan.args.direction, /Presenter: Use the adult in the WEARING REFERENCE/)
      for (const node of [plan, graph.nodes.find(n => n.ref === 'video' + i)]) {
        assert.deepEqual(images(node), [...products, 'node:look', 'slot:scene', 'slot:outfit', ...lead, ...(guest ? ['node:supporting'] : [])])
        assert.equal(node.args.reference_roles, 'product,product,look,scene,outfit' + (lead.length ? ',presenter' : '') + (guest ? ',supporting' : ''))
      }
    }
    assert.deepEqual(graph.nodes.at(-1).args.viral_durations, [10, 10])
    const quote = estimateViralVideoCost(input, video, models, still)
    assert.equal(quote.keyframeUsd, billableUsd(lead.length ? .10 : .09))
    input.direction.garmentLook = false
    const plain = estimateViralVideoCost(input, video, models, still)
    assert.equal(plain.keyframeUsd, 0)
    assert.ok(Math.abs(quote.totalUsd - plain.totalUsd - quote.keyframeUsd) < 1e-6)
    const plainGraph = compileViralVideo(input, video, undefined, still).graph
    assert.equal(plainGraph.nodes.some(n => n.ref === 'look' || n.args.reference_roles?.includes('look')), false)
    if (presenter === 'talent') assert.equal(plainGraph.nodes.find(n => n.ref === 'talent').args.max_views, 3)
  }
})

test('C44 blocks a try-on when the route, presenter or either image limit does not fit', () => {
  for (const patch of [{ followSource: false }, { styleOnly: true }, { presenter: 'none' }, { presenter: 'hands' }]) {
    const input = form()
    Object.assign(input.direction, patch)
    assert.throws(() => compileViralVideo(input, video), /试穿定妆图/)
  }
  assert.throws(() => compileViralVideo(form(), { ...video, maxReferenceVideos: 0 }), /试穿定妆图/)
  assert.throws(() => viralVideoRecipe(form(), false), /试穿定妆图/)
  assert.throws(() => compileViralVideo(form('talent'), { ...video, referenceImageLimit: 6 }), /参考图超出/)
  assert.throws(() => compileViralVideo(form('image'), video, undefined, { ...still, maxRefs: 2 }), /参考图超出/)
  assert.equal(viralDirectionError(form(), video, { ...still, maxRefs: 2 }), '')
})

test('C44 canvas renders use the generated fitting and the original product in the same order as the server', () => {
  const input = form()
  input.direction.productDetail = input.direction.scene = input.direction.outfit = null
  const { graph, bindings } = compileViralVideo(input, video, () => undefined, still)
  const board = buildBoardDoc({ graph }, { inputs: bindings, steps: [
    { ref: 'look', status: 'done', outputs: [{ kind: 'image', url: '/storage/fit.jpg' }] },
    ...[1, 2].map(i => ({ ref: 'analyze' + i, status: 'done', text: 'Motion' })),
  ] })
  const get = id => board.elements.find(el => el.id === id)
  const ops = board.elements.filter(e => ['analyze_video', 'generate_video', 'generate_image'].includes(e.tool))
  assert.equal(ops.length, 5)
  for (const op of ops) {
    const [run] = buildOpRuns(op, get)
    assert.equal(run.error, undefined)
    const fitting = op.tool === 'generate_image'
    assert.equal(run.args.reference_roles, fitting ? 'product' : 'product,look')
    assert.deepEqual(run.args.reference_images.map(id => get(id).url),
      fitting ? ['/storage/garment.jpg'] : ['/storage/garment.jpg', '/storage/fit.jpg'])
  }
})

test('C44 shared try-on survives template and history restore, while older runs never pick up the extra charge', () => {
  const input = form('talent')
  input.duration = input.refVideo.duration = 120
  input.direction.shots = Array.from({ length: 8 }, () => defaultViralDirection(15).shots[0])
  const { graph, recipe, bindings } = compileViralVideo(input, video, kind => kind === 'image' ? still.code : undefined)
  assert.equal(graph.nodes.length, 20)
  const saved = parseRecipeJson(JSON.stringify({ format: 'creator.app', version: 1, app: recipe }))
  assert.deepEqual(compileRecipe(saved).nodes, graph.nodes)
  const run = { graph, meta: { viral_video: viralRunMeta(input, true) }, items: [{ inputs: bindings }] }
  const restored = viralFormFromRun(run)
  assert.equal(restored.direction.garmentLook, true)
  assert.deepEqual(compileViralVideo(restored, video, undefined, still).graph, graph)
  delete input.direction.garmentLook
  const legacy = compileViralVideo(input, video)
  for (const old of [{ ...run, graph: legacy.graph }, { ...run, meta: { viral_video: viralRunMeta(input, true) } }]) {
    const form = viralFormFromRun(old)
    assert.notEqual(form.direction.garmentLook, true)
    assert.equal(estimateViralVideoCost(form, video, models, still).keyframeUsd, 0)
  }
})

test('general product continuity keeps the opening guest out of the shared still and later takes', () => {
  const input = form('talent')
  Object.assign(input.direction, { garmentLook: false, continuity: true })
  const imageModel = { ...still, maxRefs: 6, referenceImageLimit: 6 }
  const { graph, bindings } = compileViralVideo(input, video, undefined, imageModel)
  const node = ref => graph.nodes.find(n => n.ref === ref)
  assert.equal(node('look').args.reference_roles, 'product,product,scene,outfit,presenter')
  assert.deepEqual(images(node('look')), ['slot:product', 'slot:productDetail', 'slot:scene', 'slot:outfit', 'node:talent'])
  assert.match(node('look').args.prompt, /hairline/)
  assert.equal(node('video1').args.reference_roles, 'product,product,continuity,scene,outfit,presenter,supporting')
  for (const suffix of [1, 2]) {
    assert.deepEqual(images(node('video' + suffix)), images(node('analyze' + suffix)))
    assert.equal(images(node('video' + suffix))[2], 'node:look')
  }
  assert.ok(!images(node('video2')).includes('node:supporting'))
  assert.ok(requestedFirstTake({ graph: withFirstTakePreview(graph) }))
  const run = { graph, meta: { viral_video: viralRunMeta(input, true) }, items: [{ inputs: bindings }] }
  const restored = viralFormFromRun(run)
  assert.equal(restored.direction.continuity, true)
  assert.deepEqual(compileViralVideo(restored, video, undefined, imageModel).graph, graph)
  assert.ok(estimateViralVideoCost(input, video, models, imageModel).keyframeUsd > 0)
  assert.throws(() => compileViralVideo(input, video, undefined, still), /参考图超出/)
  input.direction.garmentLook = true
  assert.throws(() => compileViralVideo(input, video, undefined, imageModel), /统一参考图/)
})

test('continuity guide stays in the same image slot after importing the finished run into the canvas', () => {
  const input = form()
  Object.assign(input.direction, { garmentLook: false, continuity: true, productDetail: null, scene: null, outfit: null })
  const { graph, bindings } = compileViralVideo(input, video, undefined, still)
  const board = buildBoardDoc({ graph }, { inputs: bindings, steps: [
    { ref: 'look', status: 'done', outputs: [{ kind: 'image', url: '/storage/shared.jpg' }] },
    ...[1, 2].map(i => ({ ref: 'analyze' + i, status: 'done', text: 'Motion' })),
  ] })
  const get = id => board.elements.find(el => el.id === id)
  const ops = board.elements.filter(e => ['analyze_video', 'generate_video'].includes(e.tool))
  assert.equal(ops.length, 4)
  for (const op of ops) {
    const [run] = buildOpRuns(op, get)
    assert.equal(run.error, undefined)
    assert.equal(run.args.reference_roles, 'product,continuity')
    assert.deepEqual(run.args.reference_images.map(id => get(id).url), ['/storage/garment.jpg', '/storage/shared.jpg'])
  }
})

test('continuations use edit order, only suggest splits within a shot, and never leak into canvas copies', () => {
  const compiled = compileViralVideo(form(), video, undefined, still)
  const graph = withFirstTakePreview(compiled.graph)
  graph.nodes.reverse()
  const run = { graph, meta: { viral_video: { controls: { shots: [{ seconds: 20 }] } } } }
  assert.deepEqual(continuationOptions(run, models),
    [{ ref: 'video2', index: 1, at: 10, available: true, suggested: true }])
  assert.equal(continuationOptions(run, [{ ...video, referenceImageLimit: 2 }])[0].available, false)
  assert.equal(continuationOptions(run, [])[0].suggested, false)
  run.meta.viral_video.controls.shots = [{ seconds: 10 }, { seconds: 10 }]
  assert.equal(continuationOptions(run, models)[0].suggested, false)
  const join = graph.nodes.find(n => n.ref === 'join')
  const choices = { video2: 0 }
  const overrides = firstApproval('join', 'once', choices)
  choices.video2 = 'tail'
  assert.deepEqual(overrides.join, { viral_approve_first: 'once', viral_continuations: { video2: 0 } })
  assert.deepEqual(itemArgs(join, { overrides }), compiled.graph.nodes.at(-1).args)
})
