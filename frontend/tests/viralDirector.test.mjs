import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createTestServer } from './testServer.mjs'

const server = await createTestServer()
const load = name => server.ssrLoadModule('/src/lib/' + name + '.ts')
const { normalizeModels } = await load('models')
const { acceptsDirectorQuote, directorBeforeFrameWindow, directorDirection, directorFrameWindow, directorRoutes, directorJoin, withDirectorRetake } = await load('viralDirector')
const { compileViralVideo, defaultViralDirection, estimateViralVideoCost, pickDefaultViralModel } = await load('viralVideo')
const { measuredViralShots } = await load('viralDirection')
const { withReferenceCues } = await load('viralPerformance')
const { viralFormFromRun, viralRunMeta } = await load('viralHistory')
const { withFirstTakePreview } = await load('viralFirstTake')
const { completedTakeChoices } = await load('viralRetry')
const { itemArgs } = await load('flowItem')

const models = normalizeModels([
  { id: 'minimax-h3-v2', code: 'short', modality: 'video', max_reference_videos: 1, max_refs: 3,
    max_reference_video_seconds: 15, pricing: { second: { '768p': .04 } } },
  { id: 'video', code: 'full', modality: 'video', max_reference_videos: 1, max_refs: 10,
    max_reference_video_seconds: 15, pricing: { second: { '768p': .06 } } },
  { id: 'look', code: 'still', modality: 'image', max_refs: 10, pricing: { image: { '2k': .07 } } },
  { id: 'economy', code: 'cheap', modality: 'image', max_refs: 10, pricing: { image: { '1k': .04 } } },
  { id: 'kling-4.0', code: 'no-reference', modality: 'video', max_reference_videos: 0, max_refs: 10 },
])
const model = code => models.find(m => m.code === code)
const image = name => ({ name, url: '/storage/' + name + '.jpg' })
const plan = (cuts, controls = {}, available = models, cast = {}) => {
  const duration = cuts.at(-1).end
  const measured = withReferenceCues(measuredViralShots(cuts, duration, true), cuts, true)
  const direction = directorDirection({ ...defaultViralDirection(10), ...controls }, measured)
  const form = {
    refVideo: { name: 'source', url: '/storage/source.mp4', duration, sourceKind: 'upload' },
    direction, product: image('product'), talentId: 'lead', supportingTalentId: 'guest', ...cast,
    duration, aspectRatio: '9:16', language: 'en', resolution: '768p', prompt: '',
  }
  const routes = directorRoutes(form, available, model('cheap'))
  const selected = pickDefaultViralModel(routes.models)
  form.model = selected.code
  direction.continuity = !!routes.still
  const compiled = compileViralVideo(form, selected, undefined, routes.still)
  return { ...compiled, form, selected, still: routes.still, join: directorJoin(compiled.graph) }
}

test('director plans the two source timelines without reusing a manual shot script', () => {
  const solo = plan([
    { start: 0, end: 9.4 }, { start: 9.4, end: 20.5, transition_in: 'cut', boundary_score: .556 },
    { start: 20.5, end: 26.467, transition_in: 'cut', boundary_score: .473 },
    { start: 26.467, end: 34.8, transition_in: 'cut', boundary_score: .467 },
  ], { presenter: 'image', portrait: image('lead'), customShots: true, styleOnly: true, garmentLook: true,
    shots: [{ seconds: 10, action: 'old draft' }] })
  assert.equal(solo.selected.code, 'full')
  assert.equal(solo.still.code, 'still')
  assert.deepEqual(solo.join.args.viral_durations, [9.4, 11.1, 14.3])
  assert.deepEqual(solo.join.args.viral_continuous_at, [9.4])
  assert.equal(solo.join.args.viral_preview_first, undefined)
  assert.equal(solo.join.args.viral_retake_once, undefined)
  assert.doesNotMatch(JSON.stringify(solo.graph), /old draft/)
  const meta = viralRunMeta(solo.form, true)
  assert.equal(meta.controls.customShots, false)
  assert.equal(meta.controls.followSource, true)
  assert.equal(meta.controls.continuity, true)
  assert.ok(!JSON.stringify(meta).includes('sourceCut'))
  const duo = plan([
    { start: 0, end: 1.833 }, { start: 1.833, end: 4.083, transition_in: 'jump', boundary_score: .393 },
    { start: 4.083, end: 5.125, transition_in: 'jump', boundary_score: .371 },
    { start: 5.125, end: 12, transition_in: 'cut', boundary_score: .722 },
    { start: 12, end: 15.083, transition_in: 'cut', boundary_score: .643 },
  ], { presenter: 'talent', scene: image('set'), outfit: image('outfit'), productDetail: image('detail') })
  assert.deepEqual(duo.join.args.viral_durations, [5.125, 9.958])
  assert.deepEqual(duo.join.args.viral_continuous_at, [])
  const look = duo.graph.nodes.filter(n => n.tool === 'generate_image')
  assert.equal(look.length, 1)
  assert.equal(look[0].args.reference_roles, 'product,product,scene,outfit,presenter')
  for (const node of duo.graph.nodes.filter(n => ['analyze_video', 'generate_video'].includes(n.tool))) {
    assert.equal(node.args.reference_roles, 'product,product,continuity,scene,outfit,presenter,supporting')
    assert.deepEqual(node.inputs.filter(i => i.arg === 'reference_images').map(i => i.from),
      ['slot:product', 'slot:productDetail', 'node:look', 'slot:scene', 'slot:outfit', 'node:talent', 'node:supporting'])
    if (node.tool === 'analyze_video') {
      assert.doesNotMatch(node.args.direction, /opening exchange|Only the lead is visible/)
      assert.match(node.args.direction, /counterpart appears/)
    }
  }
  const estimate = estimateViralVideoCost(duo.form, duo.selected, models, duo.still)
  assert.equal(estimate.keyframeUsd, .07)
  assert.equal(estimate.videoUsd, .96)
})

test('handoff follows a measured pause, never overrides a real cut or an image limit', () => {
  const source = [{ start: 0, end: 22, performance: { audio: 'mixed', quiet: [{ start: 10.1, end: 10.5 }] } }]
  const auto = plan(source, { presenter: 'image', portrait: image('face') })
  assert.deepEqual(auto.join.args.viral_continuous_at, [10.3])
  assert.deepEqual(auto.join.args.viral_durations, [10.3, 11.7])
  for (const [transition_in, boundary_score] of [['cut', .92], ['jump', .44], ['wipe', .43]]) {
    const actual = plan([{ start: 0, end: 11 }, { start: 11, end: 22, transition_in, boundary_score }])
    assert.deepEqual(actual.join.args.viral_continuous_at, [])
  }
  const tight = plan(source, { presenter: 'image', portrait: image('face') }, [model('short'), model('still')])
  assert.ok(tight.still)
  assert.deepEqual(tight.join.args.viral_continuous_at, [])
  const unknown = plan(source, {}, [{ ...model('full'), referenceImageLimit: undefined }, model('still')])
  assert.equal(unknown.still, undefined)
  assert.deepEqual(unknown.join.args.viral_continuous_at, [])
  for (const presenter of ['hands', 'none']) {
    const plain = plan(source, { presenter })
    assert.ok(!plain.still)
    assert.deepEqual(plain.join.args.viral_continuous_at, [])
  }
})

test('professional remakes reserve a known extra image slot on continuing takes only', () => {
  const { graph } = plan([{ start: 0, end: 20 }], { presenter: 'image', portrait: image('lead') })
  const run = { graph, status: 'done', items: [{}] }
  const options = [model('short'), { ...model('short'), code: 'unknown', referenceImageLimit: undefined, maxRefs: 10 },
    { ...model('short'), code: 'enough', referenceImageLimit: 4, maxRefs: 4 }]
  assert.deepEqual([...new Set(completedTakeChoices(run, 'video2', options).map(c => c.model.code))], ['enough'])
  assert.ok(completedTakeChoices(run, 'video1', [model('short')]).length)
})

test('assigned lead gets one 2K composition guide even for a single take, without changing the scene or talent', () => {
  for (const presenter of ['talent', 'image']) {
    const controls = { presenter, portrait: image('person'), scene: image('set') }
    const { form, selected, still } = plan([{ start: 0, end: 9.8 }], controls)
    const window = directorFrameWindow(form, still)
    assert.deepEqual(window, { start: .4, end: 1.4 })
    const frame = { ...image('opening'), width: 540, height: 960, start: .4, end: 1.4, at: .52 }
    const withFrame = { ...form, directorFrame: frame }
    const { graph, bindings } = compileViralVideo(withFrame, selected, undefined, still)
    const look = graph.nodes.filter(n => n.ref === 'look')
    assert.equal(look.length, 1)
    assert.equal(look[0].args.resolution, '2K')
    assert.equal(look[0].args.reference_roles, 'product,scene,presenter,composition' + (presenter === 'talent' ? ',supporting' : ''))
    assert.deepEqual(look[0].inputs.map(i => i.from), [
      'slot:product', 'slot:scene', presenter === 'talent' ? 'node:talent' : 'slot:presenter', 'slot:director_frame',
      ...(presenter === 'talent' ? ['node:supporting'] : []),
    ])
    assert.match(look[0].args.prompt, /COMPOSITION/)
    assert.equal(bindings.director_frame[0].url, frame.url)
    assert.equal(bindings.scene[0].url, controls.scene.url)
    for (const n of graph.nodes.filter(n => n.ref !== 'look')) {
      assert.ok(!n.inputs.some(i => i.from === 'slot:director_frame'))
      assert.doesNotMatch(n.args.reference_roles || '', /composition/)
    }
    assert.deepEqual(estimateViralVideoCost(form, selected, models, still), estimateViralVideoCost(withFrame, selected, models, still))
    const meta = { viral_video: viralRunMeta(withFrame, true) }
    assert.ok(!JSON.stringify(meta).includes(frame.url))
    const saved = viralFormFromRun({ graph, meta, items: [{ inputs: bindings }] })
    assert.equal(saved.directorFrame, undefined)
    assert.equal(saved.direction.scene.url, controls.scene.url)
    const manual = { ...withFrame, direction: { ...form.direction, director: false } }
    const professional = compileViralVideo(manual, selected, undefined, still)
    assert.equal(professional.bindings.director_frame, undefined)
    assert.ok(!JSON.stringify(professional.graph).includes('director_frame'))
  }
})

test('opening frame stays in shot and never takes the product or presenter slot on tight routes', () => {
  const controls = { presenter: 'image', portrait: image('person') }
  const compact = { ...model('still'), code: 'two', maxRefs: 2, referenceImageLimit: 2 }
  const available = [model('full'), compact]
  const one = plan([{ start: 0, end: 4 }], controls, available)
  assert.equal(one.still, undefined)
  assert.equal(directorFrameWindow(one.form), undefined)
  const multi = plan([{ start: 0, end: 20 }], controls, available)
  assert.equal(multi.still, compact)
  assert.equal(directorFrameWindow(multi.form, compact), undefined)
  const fast = plan([{ start: 0, end: .32 }, { start: .32, end: 6 }], controls, [...available, model('still')])
  assert.equal(fast.still.code, 'still')
  assert.deepEqual(directorFrameWindow(fast.form, fast.still), { start: 0, end: .32 })
})

test('single takes without a selected lead require a director quote and do not pay for an unnecessary still', () => {
  const { join, graph, bindings, form } = plan([{ start: 0, end: 5 }])
  assert.deepEqual(join.args.viral_continuous_at, [])
  assert.ok(!graph.nodes.some(n => n.tool === 'generate_image'))
  assert.ok(!acceptsDirectorQuote(graph, {}))
  assert.ok(acceptsDirectorQuote(graph, { viral_director: true }))
  assert.ok(!acceptsDirectorQuote(graph, { viral_director: true, viral_retake_once: true }))
  const withExtra = withDirectorRetake(graph)
  assert.equal(directorJoin(withExtra).args.viral_retake_once, true)
  assert.equal(join.args.viral_retake_once, undefined)
  assert.ok(!acceptsDirectorQuote(withExtra, { viral_director: true }))
  assert.ok(!acceptsDirectorQuote(withExtra, { viral_retake_once: true }))
  assert.ok(acceptsDirectorQuote(withExtra, { viral_director: true, viral_retake_once: true }))
  const item = { inputs: bindings }
  const saved = viralFormFromRun({ graph: withExtra, meta: { viral_video: viralRunMeta(form, true) }, items: [item] })
  assert.ok(!JSON.stringify(saved).includes('viral_retake_once'))
  assert.deepEqual(itemArgs(directorJoin(withExtra), item), { fps: 30, viral_durations: [5] })
  assert.throws(() => withFirstTakePreview(plan([{ start: 0, end: 20 }]).graph))
})

test('uploaded presenter keeps a separate library counterpart on the full reference clock', () => {
  const { form, graph, bindings, join } = plan([{ start: 0, end: 9.167 }], { presenter: 'image', portrait: image('uploaded') }, models, { talentId: undefined })
  assert.deepEqual(join.args.viral_durations, [9.167])
  assert.deepEqual(graph.nodes.filter(n => n.tool === 'talent_pack').map(n => n.args), [{ talent_id: 'guest', max_views: 1 }])
  for (const node of graph.nodes.filter(n => ['analyze_video', 'generate_video'].includes(n.tool))) {
    assert.equal(node.args.reference_roles, 'product,continuity,presenter,supporting')
    assert.deepEqual(node.inputs.filter(i => i.arg === 'reference_images').map(i => i.from),
      ['slot:product', 'node:look', 'slot:presenter', 'node:supporting'])
    if (node.tool === 'analyze_video') assert.match(node.args.direction, /track each separately/)
  }
  const composed = { ...form, directorFrame: image('opening') }
  const look = still => compileViralVideo(composed, model('full'), undefined, still).graph.nodes.find(n => n.ref === 'look')
  assert.equal(look(model('still')).args.reference_roles, 'product,presenter,composition,supporting')
  assert.equal(look({ ...model('still'), maxRefs: 3, referenceImageLimit: 3 }).args.reference_roles, 'product,presenter,composition')
  const meta = { viral_video: viralRunMeta({ ...form, supportingTalentName: 'Guest' }, true) }
  assert.equal(meta.viral_video.controls.talentName, undefined)
  assert.equal(meta.viral_video.controls.supportingTalentName, 'Guest')
  const saved = viralFormFromRun({ graph, meta, items: [{ inputs: bindings }] })
  assert.equal(saved.talentId, undefined)
  assert.equal(saved.supportingTalentId, 'guest')
  assert.equal(saved.direction.portrait.url, image('uploaded').url)
})

test('before-after reveal splits at reveal cut, samples Shot 2 for glam look and Shot 1 for before still, and wires white fade + source audio', () => {
  const cuts = [
    { start: 0, end: 4.867, transition_in: 'start', boundary_score: 0 },
    { start: 4.867, end: 11.1, transition_in: 'fade', boundary_score: .5,
      transition: { type: 'fade', via: 'white', start: 4.033, end: 5.733, duration: 1.7, start_frame: 120, end_frame: 172 } },
  ]
  const { form, selected, still } = plan(cuts, {
    presenter: 'image', portrait: image('blonde'), revealShot: 2, revealTransition: 'fade_white',
  }, models, { talentId: undefined, supportingTalentId: undefined })
  // Shot 2 (after white fade end 5.733s) is sampled for glam look; Shot 1 (0.4..1.4s) for before look.
  assert.deepEqual(directorFrameWindow(form, still), { start: 5.733, end: 6.933 })
  assert.deepEqual(directorBeforeFrameWindow(form, still), { start: .4, end: 1.4 })

  const withFrames = {
    ...form,
    directorFrame: { ...image('shot2-glam'), width: 576, height: 1024 },
    directorFrameBefore: { ...image('shot1-bare'), width: 576, height: 1024 },
  }
  const { graph, bindings } = compileViralVideo(withFrames, selected, undefined, still)
  const look = graph.nodes.find(n => n.ref === 'look')
  const beforeLook = graph.nodes.find(n => n.ref === 'look_before')
  assert.ok(look && beforeLook)
  assert.equal(look.args.reference_roles, 'product,presenter,composition')
  assert.equal(beforeLook.args.product_state, 'before')
  assert.equal(beforeLook.args.reference_roles, 'presenter,scene,composition')
  assert.deepEqual(beforeLook.inputs.map(i => i.from), ['slot:presenter', 'node:look', 'slot:director_frame_before'])
  assert.equal(bindings.director_frame[0].url, '/storage/shot2-glam.jpg')
  assert.equal(bindings.director_frame_before[0].url, '/storage/shot1-bare.jpg')

  // Take 1 (0..4.867s) omits slot:product and node:look completely.
  for (const ref of ['analyze1', 'video1']) {
    const n = graph.nodes.find(x => x.ref === ref)
    assert.equal(n.args.product_state, 'before')
    assert.equal(n.args.reference_roles, 'continuity,presenter')
    assert.deepEqual(n.inputs.filter(i => i.arg === 'reference_images').map(i => i.from), ['node:look_before', 'slot:presenter'])
  }
  // Take 2 (4.867..11.1s) keeps full product lock.
  for (const ref of ['analyze2', 'video2']) {
    const n = graph.nodes.find(x => x.ref === ref)
    assert.equal(n.args.product_state, undefined)
    assert.equal(n.args.reference_roles, 'product,continuity,presenter')
    assert.deepEqual(n.inputs.filter(i => i.arg === 'reference_images').map(i => i.from), ['slot:product', 'node:look', 'slot:presenter'])
  }
  const join = directorJoin(graph)
  assert.deepEqual(join.args.viral_durations, [4.867, 6.233])
  assert.deepEqual(join.args.viral_transitions, ['fade_white'])
  assert.equal(join.args.audio_mode, 'source')
  assert.ok(join.inputs.some(i => i.arg === 'audio_source' && i.from === 'slot:ref_video'))
  // Cost accounts for both 2K stills (look + look_before).
  const cost = estimateViralVideoCost(withFrames, selected, models, still)
  assert.equal(cost.keyframeUsd, .14)
})
