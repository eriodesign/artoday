import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createTestServer } from './testServer.mjs'

const server = await createTestServer()
const load = name => server.ssrLoadModule('/src/lib/' + name + '.ts')
const { normalizeModels } = await load('models')
const {
  groupDirectEditModels,
  isDefaultDirectEditModel,
  pickDefaultViralModeModel,
  viralModeAllowedModels,
} = await load('viralModes')
const {
  buildDirectEditPrompt,
  compileDirectEditVideo,
  defaultDirectEditOptions,
  directEditError,
  directEditHandoffs,
  directEditReferences,
  directEditSegments,
  estimateDirectEditCost,
} = await load('viralDirectEdit')
const { directorLinks } = await load('viralDelivery')
const { defaultViralDirection } = await load('viralVideo')
const { viralFormFromRun, viralRunMeta } = await load('viralHistory')

const catalog = normalizeModels([
  { id: 'minimax-h3-v2', code: 'sx-minimax-h3-v2', modality: 'video', max_reference_videos: 3, max_refs: 9, max_reference_video_seconds: 15, pricing: { second: { '480p': 0.075 } } },
  { id: 'gemini-omni-1.2-flash', code: 'argolink-video-gemini-omni-12-flash', modality: 'video', max_reference_videos: 3, max_refs: 10, max_reference_video_seconds: 30, pricing: { second: { '720p': 0.07525 } } },
  { id: 'kling-4.0-flash', code: 'argolink-video-kling-40-flash', modality: 'video', max_reference_videos: 5, max_refs: 10, max_reference_video_seconds: 30, pricing: { second: { '720p': 0.26376 } } },
  { id: 'wan-3', code: 'argolink-video-wan-3', modality: 'video', max_reference_videos: 5, max_refs: 10, max_reference_video_seconds: 30, pricing: { second: { '480p': 0.1015, '720p': 0.203 } } },
  { id: 'wan-3-prime', code: 'argolink-video-wan-3-prime', modality: 'video', max_reference_videos: 5, max_refs: 10, max_reference_video_seconds: 30, pricing: { second: { '720p': 0.3185 } } },
  { id: 'happywan', code: 'argolink-video-happywan', modality: 'video', max_reference_videos: 10, max_refs: 10, max_reference_video_seconds: 30, pricing: { second: { '480p': 0.1015, '720p': 0.203 } } },
  { id: 'magi-2', code: 'argolink-video-magi-2', modality: 'video', max_reference_videos: 5, max_refs: 10, max_reference_video_seconds: 30, pricing: { second: { '1080p': 0.238 } } },
  { id: 'seedance-2.5-flash', code: 'argolink-video-seedance-25-flash', modality: 'video', max_reference_videos: 5, max_refs: 20, max_reference_video_seconds: 30, bill_reference_video: true, pricing: { second: { '480p': 0.2002, '720p': 0.4515 } } },
  { id: 'seedance-2.0-mini', code: 'argolink-video-seedance-20-mini', modality: 'video', max_reference_videos: 3, max_refs: 8, max_reference_video_seconds: 30, bill_reference_video: true, pricing: { second: { '480p': 0.10465 } } },
  { id: 'alibaba/wan-3.0/image-to-video', code: 'ws-wan-3-i2v', modality: 'video', max_reference_videos: 0, max_refs: 2, pricing: { second: { '720p': 0.12 } } },
  { id: 'veo-3.1', code: 'argolink-video-veo-31', modality: 'video', max_reference_videos: 0, max_refs: 3, pricing: { second: { '720p': 0.3 } } },
])

const byCode = code => catalog.find(m => m.code === code)

test('direct_edit default pool only exposes Wan 3 / Magi-2 / HappyWan / Seedance R2V models and defaults to Wan 3.0', () => {
  const allowed = viralModeAllowedModels('direct_edit', catalog)
  const ids = allowed.map(m => m.id)
  assert.deepEqual(ids.sort(), ['happywan', 'magi-2', 'seedance-2.0-mini', 'seedance-2.5-flash', 'wan-3', 'wan-3-prime'])
  assert.equal(isDefaultDirectEditModel(byCode('sx-minimax-h3-v2')), false)
  assert.equal(isDefaultDirectEditModel(byCode('argolink-video-gemini-omni-12-flash')), false)
  assert.equal(isDefaultDirectEditModel(byCode('argolink-video-kling-40-flash')), false)
  assert.equal(isDefaultDirectEditModel(byCode('ws-wan-3-i2v')), false)

  const def = pickDefaultViralModeModel('direct_edit', allowed)
  assert.equal(def?.id, 'wan-3')

  const groups = groupDirectEditModels(allowed)
  assert.equal(groups.length, 2)
  assert.equal(groups[0].models[0].id, 'wan-3')
  assert.equal(groups[0].models[1].id, 'magi-2')
  assert.equal(groups[0].models[2].id, 'happywan')
  assert.equal(groups[1].models[0].id, 'seedance-2.5-flash')
})

test('BM platform viral_modes overrides allowed list and default model independently for direct_edit and remake', () => {
  const bmConfig = {
    direct_edit: {
      default_model: 'argolink-video-magi-2',
      allowed_models: ['argolink-video-magi-2', 'argolink-video-wan-3', 'sx-minimax-h3-v2'],
    },
    remake: {
      default_model: 'argolink-video-seedance-25-flash',
      allowed_models: ['argolink-video-seedance-25-flash', 'sx-minimax-h3-v2'],
    },
  }

  const deAllowed = viralModeAllowedModels('direct_edit', catalog, bmConfig)
  assert.deepEqual(deAllowed.map(m => m.id).sort(), ['magi-2', 'minimax-h3-v2', 'wan-3'])
  assert.equal(pickDefaultViralModeModel('direct_edit', deAllowed, bmConfig)?.id, 'magi-2')
  const deGroups = groupDirectEditModels(deAllowed)
  assert.equal(deGroups.some(g => g.models.some(m => m.id === 'minimax-h3-v2')), true)

  const remakeAllowed = viralModeAllowedModels('remake', catalog, bmConfig)
  assert.deepEqual(remakeAllowed.map(m => m.id).sort(), ['minimax-h3-v2', 'seedance-2.5-flash'])
  assert.equal(pickDefaultViralModeModel('remake', remakeAllowed, bmConfig)?.id, 'seedance-2.5-flash')
})

test('direct_edit compiles 11.1s before/after reveal into single raw clip + source soundtrack join without analyze/still nodes', () => {
  const wan3 = byCode('argolink-video-wan-3')
  const form = {
    workMode: 'direct_edit',
    refVideo: { name: 'reveal.mp4', url: '/storage/reveal.mp4', duration: 11.1, fps: 30, sourceKind: 'upload' },
    product: { name: 'lavender-set.webp', url: '/storage/lavender.webp', width: 1366, height: 2048 },
    prompt: '保留草编包蝴蝶结细节',
    model: wan3.code,
    resolution: '720p',
    duration: 11.1,
    language: 'en',
    aspectRatio: '9:16',
    direction: {
      ...defaultViralDirection(11.1),
      followSource: true,
      presenter: 'image',
      portrait: { name: 'model.webp', url: '/storage/model.webp', width: 400, height: 500 },
      revealShot: 2,
      revealTransition: 'fade_white',
      shots: [
        { seconds: 4.867, camera: 'auto', action: '', speech: '', sourceCut: { start: 0, end: 4.867 } },
        { seconds: 6.233, camera: 'auto', action: '', speech: '', sourceCut: { start: 4.867, end: 11.1 } },
      ],
    },
  }
  const opts = { ...defaultDirectEditOptions(form), cleanSourceDetails: true }
  assert.equal(opts.replaceProduct, true)
  assert.equal(opts.replacePerson, true)
  assert.equal(opts.audioMode, 'source')
  assert.equal(directEditError(form, opts, wan3), '')

  const compiled = compileDirectEditVideo(form, opts, wan3)
  assert.equal(compiled.graph.nodes.some(n => n.tool === 'analyze_video'), false)
  assert.equal(compiled.graph.nodes.some(n => n.tool === 'generate_image'), false)
  const videoNodes = compiled.graph.nodes.filter(n => n.tool === 'generate_video')
  assert.equal(videoNodes.length, 1)
  assert.equal(videoNodes[0].args.raw, true)
  assert.equal(videoNodes[0].args.duration, 12)
  assert.equal(videoNodes[0].args.reference_start, 0)
  assert.equal(videoNodes[0].args.reference_end, 11.1)
  assert.equal(videoNodes[0].args.generate_audio, false)
  assert.match(videoNodes[0].args.prompt, /@Image 2/)
  assert.match(videoNodes[0].args.prompt, /ONLY after the bright white flash transformation transition \(from 4\.9s onward\)/)
  assert.match(videoNodes[0].args.prompt, /@Image 1/)
  assert.match(videoNodes[0].args.prompt, /natural bare hands/)
  assert.match(videoNodes[0].args.prompt, /保留草编包蝴蝶结细节/)

  const join = compiled.graph.nodes.find(n => n.tool === 'concat_video')
  assert.ok(join)
  assert.deepEqual(join.args.viral_shot_durations, [11.1])
  assert.equal(join.args.audio_mode, 'source')
  assert.equal(join.inputs.some(i => i.arg === 'audio_source' && i.from === 'slot:ref_video'), true)

  const cost = estimateDirectEditCost(form, opts, wan3, catalog)
  assert.equal(cost.segmentCount, 1)
  assert.equal(cost.billedDuration, 12)
  assert.equal(cost.refVideoBilledSec, 0)
  assert.ok(cost.totalUsd > 0)
})

test('text-only direct_edit works without product image and round-trips cleanly through history metadata', () => {
  const magi = byCode('argolink-video-magi-2')
  const opts = {
    replaceProduct: false,
    replacePerson: false,
    replaceBackground: true,
    cleanSourceDetails: true,
    audioMode: 'source',
  }
  const form = {
    workMode: 'direct_edit',
    directEdit: opts,
    refVideo: { name: 'clip.mp4', url: '/storage/clip.mp4', duration: 8, fps: 30, sourceKind: 'upload' },
    product: null,
    prompt: '把背景换成阳光海边露台',
    model: magi.code,
    resolution: '1080p',
    duration: 8,
    language: 'en',
    aspectRatio: '9:16',
    direction: { ...defaultViralDirection(8), followSource: true, sceneText: 'sunlit seaside terrace' },
  }
  assert.equal(directEditError(form, opts, magi), '')
  const compiled = compileDirectEditVideo(form, opts, magi)
  const videoNode = compiled.graph.nodes.find(n => n.tool === 'generate_video')
  assert.equal(videoNode.args.raw, true)
  assert.equal(videoNode.inputs.filter(i => i.arg === 'reference_images').length, 0)
  assert.match(videoNode.args.prompt, /sunlit seaside terrace/)

  const meta = viralRunMeta(form, true)
  const restored = viralFormFromRun({
    id: 'run_de_1',
    app_id: 'viral-video',
    graph: compiled.graph,
    meta: { viral_stage: 'direct_edit', viral_video: meta },
    items: [{ inputs: compiled.bindings }],
  })
  assert.ok(restored)
  assert.equal(restored.workMode, 'direct_edit')
  assert.equal(restored.product, null)
  assert.equal(restored.prompt, '把背景换成阳光海边露台')
  assert.equal(restored.directEdit?.replaceBackground, true)
  assert.equal(restored.directEdit?.audioMode, 'source')
  assert.equal(restored.model, magi.code)
})

test('long direct_edit (>15s) splits into contiguous segments and adjusts local reveal timing per segment', () => {
  const wan3 = byCode('argolink-video-wan-3')
  const form = {
    workMode: 'direct_edit',
    refVideo: { name: 'long.mp4', url: '/storage/long.mp4', duration: 24, fps: 30, sourceKind: 'upload' },
    product: { name: 'dress.jpg', url: '/storage/dress.jpg' },
    prompt: '',
    model: wan3.code,
    resolution: '720p',
    duration: 24,
    language: 'en',
    aspectRatio: '9:16',
    direction: {
      ...defaultViralDirection(24),
      followSource: true,
      revealShot: 2,
      revealTransition: 'flash',
      shots: [
        { seconds: 16, camera: 'auto', action: '', speech: '', sourceCut: { start: 0, end: 16 } },
        { seconds: 8, camera: 'auto', action: '', speech: '', sourceCut: { start: 16, end: 24 } },
      ],
    },
  }
  const segs = directEditSegments(form, wan3)
  assert.equal(segs.length, 2)
  assert.equal(segs[0].start, 0)
  assert.equal(segs[1].end, 24)

  const opts = defaultDirectEditOptions(form)
  const p0 = buildDirectEditPrompt(form, opts, segs[0], wan3)
  const p1 = buildDirectEditPrompt(form, opts, segs[1], wan3)
  assert.match(p0, /Do NOT show or introduce @Image 1 yet/)
  assert.match(p1, /from 4s onward/)
})

test('direct edit only sends enabled targets and leaves the source alone until an edit is requested', () => {
  const model = byCode('argolink-video-wan-3')
  const opts = defaultDirectEditOptions()
  assert.deepEqual(opts, {
    replaceProduct: false, replacePerson: false, replaceBackground: false,
    cleanSourceDetails: false, audioMode: 'source',
  })
  const form = {
    workMode: 'direct_edit', prompt: '', model: model.code, duration: 8, resolution: '720p', language: 'fr',
    refVideo: { name: 'source', url: '/storage/source.mp4', duration: 8 },
    product: { name: 'product', url: '/storage/product.jpg' },
    direction: {
      ...defaultViralDirection(8), outfitText: 'striped jacket', sceneText: 'green garden',
      outfit: { name: 'coat', url: '/storage/coat.jpg' },
      presenter: 'image', portrait: { name: 'model', url: '/storage/model.jpg' },
    },
    directEdit: opts,
  }
  assert.equal(directEditReferences(form, opts).refs.length, 0)
  assert.match(directEditError(form, opts, model), /请至少/)
  const controls = viralRunMeta(form, true).controls
  assert.equal(controls.outfitText, '')
  assert.equal(controls.sceneText, '')
  assert.equal(controls.presenter, 'auto')
  const cleanup = { ...opts, cleanSourceDetails: true }
  assert.equal(directEditError(form, cleanup, model), '')
  const video = compileDirectEditVideo(form, cleanup, model).graph.nodes.find(n => n.tool === 'generate_video')
  assert.doesNotMatch(video.args.prompt, /striped jacket|green garden|Nonverbal/)
  assert.match(video.args.prompt, /natural bare hands/)
  assert.match(video.args.prompt, /original mouth movements/)
  assert.equal(video.inputs.filter(input => input.arg === 'reference_images').length, 0)
  const voice = { ...opts, replaceProduct: true, audioMode: 'generated' }
  const prompt = buildDirectEditPrompt(form, voice, directEditSegments(form, model)[0], model)
  assert.match(prompt, /striped jacket/)
  assert.match(prompt, /fr for any speech/)
  assert.doesNotMatch(prompt, /bare hands/)
})

test('direct edit uses the measured duration and covers the complete clip even with stale cuts', () => {
  const model = byCode('argolink-video-wan-3')
  const form = { refVideo: { url: '/storage/source.mp4' }, duration: 10, direction: defaultViralDirection(10) }
  assert.deepEqual(directEditSegments(form, model), [])
  form.refVideo.duration = 1.95
  assert.deepEqual(directEditSegments(form, model), [])
  form.refVideo.duration = 15.02
  assert.deepEqual(directEditSegments(form, model), [{ start: 0, end: 15.02, length: 15.02, duration: 15 }])
  for (const duration of [10.16, 15.16, 22.25]) {
    form.refVideo.duration = duration
    const parts = directEditSegments(form, model)
    assert.equal(parts[0].start, 0)
    assert.equal(parts.at(-1).end, duration)
    assert.ok(parts.every((p, i) => p.length <= p.duration && p.length <= 15 && (!i || p.start === parts[i - 1].end)))
  }
})

test('long direct edit (>15s) keeps minimum segment count aligned to native hard cuts without over-splitting', () => {
  const wan3 = byCode('argolink-video-wan-3')
  const form = {
    workMode: 'direct_edit',
    refVideo: { name: 'multi.mp4', url: '/storage/multi.mp4', duration: 22.0, fps: 30, sourceKind: 'upload' },
    product: { name: 'bag.jpg', url: '/storage/bag.jpg' },
    prompt: '',
    model: wan3.code,
    resolution: '720p',
    duration: 22.0,
    language: 'en',
    aspectRatio: '9:16',
    direction: {
      ...defaultViralDirection(22),
      followSource: true,
      shots: [
        { seconds: 4.0, camera: 'auto', action: '', speech: 'First line here.', sourceCut: { start: 0, end: 4.0 } },
        { seconds: 4.0, camera: 'auto', action: '', speech: 'Second line here.', sourceCut: { start: 4.0, end: 8.0, transition_in: 'cut', boundary_score: 0.92 } },
        { seconds: 3.4, camera: 'auto', action: '', speech: 'Third line here.', sourceCut: { start: 8.0, end: 11.4, transition_in: 'cut', boundary_score: 0.95 } },
        { seconds: 5.6, camera: 'auto', action: '', speech: 'Fourth line here.', sourceCut: { start: 11.4, end: 17.0, transition_in: 'cut', boundary_score: 0.91 } },
        { seconds: 5.0, camera: 'auto', action: '', speech: 'Fifth line here.', sourceCut: { start: 17.0, end: 22.0, transition_in: 'cut', boundary_score: 0.89 } },
      ],
    },
  }
  const segs = directEditSegments(form, wan3)
  assert.equal(segs.length, 2, '22s multi-shot clip must stay strictly 2 segments, never over-split into 3-5')
  assert.equal(segs[0].start, 0)
  assert.equal(segs[0].end, 11.4)
  assert.equal(segs[1].start, 11.4)
  assert.equal(segs[1].end, 22.0)
  assert.equal(Boolean(segs[1].handoff), false)

  const opts = defaultDirectEditOptions(form)
  assert.deepEqual(directEditHandoffs(form, opts, wan3), [])
  const compiled = compileDirectEditVideo(form, opts, wan3)
  const join = compiled.graph.nodes.find(n => n.tool === 'concat_video')
  assert.equal(join.args.viral_continuous_at, undefined)
})

test('continuous-take direct edit (>15s) chains tail frame via viral_continuous_at when model has a spare image slot', () => {
  const wan3 = byCode('argolink-video-wan-3')
  const form = {
    workMode: 'direct_edit',
    refVideo: { name: 'onetake.mp4', url: '/storage/onetake.mp4', duration: 22.0, fps: 30, sourceKind: 'upload' },
    product: { name: 'coat.jpg', url: '/storage/coat.jpg' },
    prompt: '',
    model: wan3.code,
    resolution: '720p',
    duration: 22.0,
    language: 'en',
    aspectRatio: '9:16',
    direction: {
      ...defaultViralDirection(22),
      followSource: true,
      shots: [{ seconds: 22.0, camera: 'auto', action: '', speech: '', sourceCut: { start: 0, end: 22.0 } }],
    },
  }
  const segs = directEditSegments(form, wan3)
  assert.equal(segs.length, 2)
  assert.equal(segs[0].end, 11)
  assert.equal(segs[1].start, 11)
  assert.equal(segs[1].handoff, true)

  const opts = defaultDirectEditOptions(form)
  assert.deepEqual(directEditHandoffs(form, opts, wan3), [11])
  const compiled = compileDirectEditVideo(form, opts, wan3)
  const join = compiled.graph.nodes.find(n => n.tool === 'concat_video')
  assert.deepEqual(join.args.viral_continuous_at, [11])
  assert.equal(directorLinks(join).get('edit2'), 'edit1')

  // Model with no spare reference image slot or unknown limit must degrade to parallel cleanly.
  const tight = { ...wan3, maxRefs: 1, referenceImageLimit: 1 }
  assert.deepEqual(directEditHandoffs(form, opts, tight), [])
  const unknown = { ...wan3, referenceImageLimit: undefined }
  assert.deepEqual(directEditHandoffs(form, opts, unknown), [])
})

test('weak cut marks handoff for server verification while in-window reveal boundary splits cleanly with no handoff', () => {
  const wan3 = byCode('argolink-video-wan-3')
  const weakForm = {
    workMode: 'direct_edit',
    refVideo: { name: 'weak.mp4', url: '/storage/weak.mp4', duration: 22.0, fps: 30, sourceKind: 'upload' },
    product: { name: 'hat.jpg', url: '/storage/hat.jpg' },
    prompt: '',
    model: wan3.code,
    resolution: '720p',
    duration: 22.0,
    language: 'en',
    aspectRatio: '9:16',
    direction: {
      ...defaultViralDirection(22),
      followSource: true,
      shots: [
        { seconds: 10.5, camera: 'auto', action: '', speech: '', sourceCut: { start: 0, end: 10.5 } },
        { seconds: 11.5, camera: 'auto', action: '', speech: '', sourceCut: { start: 10.5, end: 22.0, transition_in: 'cut', boundary_score: 0.45 } },
      ],
    },
  }
  const weakSegs = directEditSegments(weakForm, wan3)
  assert.equal(weakSegs.length, 2)
  assert.equal(weakSegs[1].start, 10.5)
  assert.equal(weakSegs[1].handoff, true)

  const revealForm = {
    ...weakForm,
    refVideo: { name: 'rev20.mp4', url: '/storage/rev20.mp4', duration: 20.0, fps: 30, sourceKind: 'upload' },
    direction: {
      ...defaultViralDirection(20),
      followSource: true,
      revealShot: 2,
      revealTransition: 'fade_white',
      shots: [
        { seconds: 10.2, camera: 'auto', action: '', speech: '', sourceCut: { start: 0, end: 10.2 } },
        { seconds: 9.8, camera: 'auto', action: '', speech: '', sourceCut: { start: 10.2, end: 20.0, transition_in: 'fade_white', boundary_score: 0.9 } },
      ],
    },
  }
  const revSegs = directEditSegments(revealForm, wan3)
  assert.equal(revSegs.length, 2)
  assert.equal(revSegs[1].start, 10.2)
  assert.equal(Boolean(revSegs[1].handoff), false)
})

test.after(() => server.close())
