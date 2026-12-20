import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createTestServer } from './testServer.mjs'

const server = await createTestServer()
const { normalizeModels } = await server.ssrLoadModule('/src/lib/models.ts')
const { defaultViralDirection } = await server.ssrLoadModule('/src/lib/viralVideo.ts')
const {
  selectRemakeShots,
  applyBreakdownToShots,
  formatBreakdownPromptText,
  pickShotClipDuration,
  defaultRemakeAudioMode,
  packRemakeR2VSegments,
  compileShotFramePreview,
  shotFrameEntries,
  compileShotRemakeRender,
  estimateShotRemakeCost,
} = await server.ssrLoadModule('/src/lib/viralShotRemake.ts')

const models = normalizeModels([
  { id: 'veo-31', code: 'veo-31', modality: 'video', pricing: { second: { '720p': 0.08 } } },
  {
    id: 'argolink-video-wan-3', code: 'argolink-video-wan-3', modality: 'video',
    max_refs: 10,
    max_reference_videos: 5, max_reference_video_seconds: 15,
    pricing: { second: { '480p': 0.1, '720p': 0.2, '1080p': 0.4 } },
  },
  {
    id: 'argolink-video-kling-40-flash', code: 'argolink-video-kling-40-flash', modality: 'video',
    max_refs: 7,
    max_reference_videos: 1, max_reference_video_seconds: 10,
    pricing: { second: { '720p': 0.14 } },
  },
  {
    id: 'argolink-video-seedance-20-mini', code: 'argolink-video-seedance-20-mini', modality: 'video',
    max_refs: 8,
    max_reference_videos: 3, max_reference_video_seconds: 15, bill_reference_video: true,
    pricing: { second: { '720p': 0.12 } },
  },
  {
    id: 'sx-minimax-h3-v2', code: 'sx-minimax-h3-v2', modality: 'video',
    max_refs: 8,
    max_reference_videos: 1, max_reference_video_seconds: 10,
    pricing: { second: { '768p': 0.15 } },
  },
  { id: 'nano-banana-2k', code: 'nano-banana-2k', modality: 'image', max_refs: 4, pricing: { image: { '2k': 0.06 }, ref: 0.01 } },
])
const videoModel = models.find(m => m.code === 'veo-31')
const wanModel = models.find(m => m.code === 'argolink-video-wan-3')
const klingModel = models.find(m => m.code === 'argolink-video-kling-40-flash')
const seedanceModel = models.find(m => m.code === 'argolink-video-seedance-20-mini')
const minimaxModel = models.find(m => m.code === 'sx-minimax-h3-v2')
const imageModel = models.find(m => m.modality === 'image')

const makeForm = (presenter = 'hands') => ({
  product: { name: 'plush-mule.jpg', url: '/storage/uploads/product.jpg', width: 900, height: 1200 },
  refVideo: { name: 'vans-slipper.mp4', url: '/storage/uploads/ref.mp4', duration: 6.4, fps: 30, sourceKind: 'upload' },
  model: videoModel.code,
  resolution: '720p',
  aspectRatio: '9:16',
  language: 'en',
  duration: 6.4,
  prompt: 'Warm fleece-lined suede mule slippers, cloud-soft insole',
  talentId: presenter === 'talent' ? 'lead-1' : '',
  direction: {
    ...defaultViralDirection(6),
    presenter,
    customShots: true,
    shots: [
      { seconds: 1.5, camera: 'overhead', action: 'POV top-down look at slippers on wooden floor', speech: '', sourceCut: { start: 0, end: 1.5 } },
      { seconds: 1.4, camera: 'close', action: 'Close-up hand squeezing plush fur lining', speech: '', sourceCut: { start: 1.5, end: 2.9 } },
      { seconds: 1.8, camera: 'handheld', action: 'Feet slipping into mules and taking two steps', speech: '', sourceCut: { start: 2.9, end: 4.7 } },
      { seconds: 1.7, camera: 'medium', action: 'Side profile walk-by showcasing sleek silhouette', speech: '', sourceCut: { start: 4.7, end: 6.4 } },
    ],
  },
})

test('selectRemakeShots absorbs sub-0.5s slivers and caps shot count at 8', () => {
  const many = Array.from({ length: 11 }, (_, i) => ({
    seconds: i === 2 ? 0.25 : 1.0,
    camera: i % 2 === 0 ? 'close' : 'medium',
    action: `beat ${i + 1}`,
    speech: '',
    sourceCut: { start: i * 1.0, end: i * 1.0 + (i === 2 ? 0.25 : 1.0) },
  }))
  const selected = selectRemakeShots(many)
  assert.equal(selected.length, 8)
  for (const s of selected) {
    assert.ok(s.seconds >= 0.5, `shot ${s.index} too short: ${s.seconds}`)
    assert.ok(s.seconds <= 15, `shot ${s.index} too long: ${s.seconds}`)
  }
  assert.equal(selected[0].index, 1)
  assert.equal(selected[7].index, 8)
})

test('applyBreakdownToShots merges camera, prompts and visual details while keeping timing', () => {
  const f = makeForm()
  const merged = applyBreakdownToShots(f.direction.shots, [
    { index: 1, start: 0, end: 1.5, shot_type: '俯拍特写', camera: 'overhead', framing: '45度俯拍', visual: '木地板开箱俯拍', frame_prompt: 'Top-down [PRODUCT] on warm oak', motion_prompt: 'Slow tilt down', speech: '', on_screen_text: '' },
    { index: 2, start: 1.5, end: 2.9, shot_type: '细节特写', camera: 'close', framing: '微距特写', visual: '手指轻按绒毛鞋口', frame_prompt: 'Macro hand pressing [PRODUCT] fur', motion_prompt: 'Fingers press gently', speech: '', on_screen_text: '' },
    { index: 3, start: 2.9, end: 4.7, shot_type: '实穿中景', camera: 'handheld', framing: '低角度实穿', visual: '双脚轻松套入', frame_prompt: 'Feet sliding into [PRODUCT]', motion_prompt: 'Natural step forward', speech: '', on_screen_text: '' },
    { index: 4, start: 4.7, end: 6.4, shot_type: '侧面展示', camera: 'follow', framing: '侧面跟拍', visual: '迈步展示侧颜', frame_prompt: 'Side profile of [PRODUCT] walking', motion_prompt: 'Smooth side track', speech: '', on_screen_text: '' },
  ])
  assert.equal(merged.length, 4)
  assert.equal(merged[0].seconds, 1.5)
  assert.equal(merged[0].framePrompt, 'Top-down [PRODUCT] on warm oak')
  assert.equal(merged[1].motionPrompt, 'Fingers press gently')
  assert.equal(merged[3].camera, 'follow')

  const text = formatBreakdownPromptText({
    hook_type: '效果对比',
    presenter_type: 'hands',
    presenter_label: '仅脚部/手部出镜',
    speech_type: '无口播',
    promo_mechanic: '无显性促销',
    opening: '直切上脚特写',
    pain_point: '秋冬保暖又百搭',
    visual_elements: ['脚部特写', '居家光'],
    summary: '4 镜快切纯视觉种草',
  }, [
    { index: 1, start: 0, end: 1.5, shot_type: '俯拍特写', camera: 'overhead', framing: '俯拍', visual: '木地板俯拍', frame_prompt: 'Top-down [PRODUCT]', motion_prompt: 'Gentle push', speech: '', on_screen_text: '' },
  ])
  assert.match(text, /PLAYBOOK/)
  assert.match(text, /Shot 1 \(0\.0-1\.5s\)/)
  assert.match(text, /Frame Prompt: Top-down \[PRODUCT\]/)
})

test('Stage 1 & Stage 2 shot-by-shot remake graphs compile cleanly and respect single-shot rerolls', () => {
  const f = makeForm('hands')
  const shots = selectRemakeShots(f.direction.shots)
  assert.equal(shots.length, 4)
  assert.equal(pickShotClipDuration(1.5, videoModel), 4)
  assert.equal(pickShotClipDuration(5.2, videoModel), 6)

  const refFrames = shots.map((s, i) => ({
    index: i + 1,
    start: s.start,
    end: s.end,
    at: s.start + 0.4,
    url: `/storage/imports/shot_${i + 1}.jpg`,
    width: 720,
    height: 1280,
  }))

  const stage1 = compileShotFramePreview(f, shots, refFrames, imageModel, videoModel)
  assert.equal(stage1.meta.viral_stage, 'shot_frames')
  assert.equal(stage1.graph.nodes.length, 4)
  assert.equal(stage1.graph.outputs.final, 'node:frame1')
  assert.equal(stage1.graph.outputs.frame4, 'node:frame4')

  for (let i = 0; i < 4; i++) {
    const node = stage1.graph.nodes[i]
    assert.equal(node.tool, 'generate_image')
    assert.equal(node.args.raw, true)
    assert.equal(node.args.resolution, '2K')
    assert.deepEqual(node.inputs.map(x => x.from), [`slot:ref_frame_${i + 1}`, 'slot:product'])
    assert.match(node.args.prompt, /Image 1/)
    assert.match(node.args.prompt, /Image 2/)
    assert.match(node.args.prompt, /do NOT show a face/)
  }

  // Simulate completed Stage 1 run where frame2 was re-rolled once; Stage 2 MUST pick the newer frame2 URL.
  const previewRun = {
    id: 'run_preview_1',
    app_id: 'viral-video',
    title: stage1.title,
    status: 'done',
    own_run: true,
    graph: stage1.graph,
    meta: stage1.meta,
    items: [{
      index: 0,
      status: 'done',
      steps: [
        { ref: 'frame1', tool: 'generate_image', status: 'done', outputs: [{ kind: 'image', url: '/storage/gen/f1.png', width: 720, height: 1280 }] },
        { ref: 'frame2', tool: 'generate_image', status: 'done', outputs: [{ kind: 'image', url: '/storage/gen/f2_old.png', width: 720, height: 1280 }] },
        { ref: 'frame2', tool: 'generate_image', status: 'done', outputs: [{ kind: 'image', url: '/storage/gen/f2_new.png', width: 720, height: 1280 }] },
        { ref: 'frame3', tool: 'generate_image', status: 'done', outputs: [{ kind: 'image', url: '/storage/gen/f3.png', width: 720, height: 1280 }] },
        { ref: 'frame4', tool: 'generate_image', status: 'done', outputs: [{ kind: 'image', url: '/storage/gen/f4.png', width: 720, height: 1280 }] },
      ],
    }],
  }

  const entries = shotFrameEntries(previewRun)
  assert.equal(entries.length, 4)
  assert.equal(entries[1].imageUrl, '/storage/gen/f2_new.png')

  const stage2 = compileShotRemakeRender(previewRun, videoModel)
  assert.ok(stage2)
  assert.equal(stage2.meta.viral_stage, 'shot_render')
  assert.equal(stage2.meta.preview_id, 'run_preview_1')
  assert.equal(stage2.bindings.frame_2[0].url, '/storage/gen/f2_new.png')
  assert.equal(stage2.graph.nodes.length, 5) // 4 generate_video + 1 concat_video
  const join = stage2.graph.nodes.find(n => n.tool === 'concat_video')
  assert.ok(join)
  assert.deepEqual(join.args.viral_shot_durations, [1.5, 1.4, 1.8, 1.7])
  assert.equal(join.args.fps, 30)
  assert.equal(stage2.graph.outputs.final, 'node:join')

  const cost = estimateShotRemakeCost(shots, f, imageModel, videoModel, models)
  assert.equal(cost.shotCount, 4)
  assert.equal(cost.segmentCount, 4)
  assert.equal(cost.mode, 'i2v')
  assert.equal(cost.totalClipSeconds, 16)
  assert.ok(cost.framesUsd > 0 && cost.videoUsd > 0)
  // Stage 1 prompt enforces zero ghost sleeves & hand-prop contact.
  assert.match(stage1.graph.nodes[0].args.prompt, /ZERO GHOST SLEEVES OR LEFTOVER LAYERS/)
  assert.match(stage1.graph.nodes[0].args.prompt, /HANDS & PROPS CONTACT/)
  // Nonverbal pure-I2V stage 2 defaults to 'source' when ref_video is available.
  assert.equal(stage2.meta.viral_shot_remake.render_mode, 'i2v')
})

test('packRemakeR2VSegments packs 8 shots cleanly for Wan/Kling and falls back for pure-I2V or <2s', () => {
  const durs = [1.9, 1.5, 1.7, 2.9, 1.8, 1.5, 1.7, 1.567]
  let cur = 0
  const shots = durs.map((s, i) => {
    const start = cur
    cur = Math.round((cur + s) * 1000) / 1000
    return {
      index: i + 1, start, end: cur, seconds: s,
      camera: 'medium', action: `shot ${i + 1}`, speech: '', motion_prompt: `motion ${i + 1}`, ref_frame_url: `/f${i + 1}.jpg`,
    }
  })

  const wanSegs = packRemakeR2VSegments(shots, wanModel, true)
  assert.ok(wanSegs)
  assert.equal(wanSegs.length, 2)
  assert.equal(wanSegs[0].start, 0)
  assert.equal(wanSegs[0].end, 8)
  assert.equal(wanSegs[0].clipDuration, 8)
  assert.equal(wanSegs[0].shots.length, 4)
  assert.equal(wanSegs[1].start, 8)
  assert.equal(wanSegs[1].end, 14.567)
  assert.equal(wanSegs[1].seconds, 6.567)
  assert.equal(wanSegs[1].clipDuration, 8)
  assert.equal(wanSegs[1].shots.length, 4)

  // Kling only accepts [5, 10] — must pick 10, never invalid 8 or 7.
  const klingSegs = packRemakeR2VSegments(shots, klingModel, true)
  assert.ok(klingSegs)
  assert.deepEqual(klingSegs.map(s => s.clipDuration), [10, 10])

  // Pure-I2V model (Veo) returns null -> signals I2V fallback.
  assert.equal(packRemakeR2VSegments(shots, videoModel, true), null)

  // Leading <2s shot before an 8s shot merges forward cleanly within 10s limit.
  const leadShort = [
    { index: 1, start: 0, end: 1.5, seconds: 1.5, camera: 'close', action: 'a', speech: '', motion_prompt: 'a', ref_frame_url: '/a.jpg' },
    { index: 2, start: 1.5, end: 9.5, seconds: 8.0, camera: 'medium', action: 'b', speech: '', motion_prompt: 'b', ref_frame_url: '/b.jpg' },
  ]
  const mergedLead = packRemakeR2VSegments(leadShort, wanModel, true)
  assert.ok(mergedLead)
  assert.equal(mergedLead.length, 1)
  assert.equal(mergedLead[0].seconds, 9.5)
  assert.equal(mergedLead[0].clipDuration, 10)

  // Total duration < 2s cannot run R2V.
  assert.equal(packRemakeR2VSegments([leadShort[0]], wanModel, true), null)
})

test('Stage 2 Keyframe-Guided R2V compiles contiguous segments, model tags, and continuous audio modes', () => {
  const f = makeForm('auto')
  f.model = wanModel.code
  const shots = selectRemakeShots(f.direction.shots)
  const refFrames = shots.map((s, i) => ({
    index: i + 1, start: s.start, end: s.end, at: s.start + 0.4,
    url: `/storage/imports/shot_${i + 1}.jpg`, width: 720, height: 1280,
  }))
  const stage1 = compileShotFramePreview(f, shots, refFrames, imageModel, wanModel)
  const previewRun = {
    id: 'run_r2v_preview',
    app_id: 'viral-video',
    title: stage1.title,
    status: 'done',
    own_run: true,
    graph: stage1.graph,
    meta: stage1.meta,
    items: [{
      index: 0,
      status: 'done',
      inputs: stage1.bindings,
      steps: shots.map((_, i) => ({
        ref: `frame${i + 1}`, tool: 'generate_image', status: 'done',
        outputs: [{ kind: 'image', url: `/storage/gen/f${i + 1}.png`, width: 720, height: 1280 }],
      })),
    }],
  }

  // Nonverbal run defaults to continuous source BGM.
  assert.equal(defaultRemakeAudioMode(previewRun), 'source')

  const stage2Wan = compileShotRemakeRender(previewRun, wanModel)
  assert.ok(stage2Wan)
  assert.equal(stage2Wan.meta.viral_shot_remake.render_mode, 'r2v')
  assert.equal(stage2Wan.meta.viral_shot_remake.audio_mode, 'source')
  const videos = stage2Wan.graph.nodes.filter(n => n.tool === 'generate_video')
  assert.equal(videos.length, 1) // 6.4s fits in 1 packed segment (4 shots + product = 5 refs)
  assert.equal(videos[0].args.raw, true)
  assert.equal(videos[0].args.generate_audio, false)
  assert.equal(videos[0].args.reference_start, 0)
  assert.equal(videos[0].args.reference_end, 6.4)
  assert.equal(videos[0].args.duration, 8)
  assert.match(videos[0].args.prompt, /@Video 1/)
  assert.match(videos[0].args.prompt, /@Image 1/)
  assert.match(videos[0].args.prompt, /@Image 5/)
  assert.deepEqual(
    videos[0].inputs.map(i => `${i.arg}:${i.from}`),
    [
      'reference_videos:slot:ref_video',
      'reference_images:slot:frame_1',
      'reference_images:slot:frame_2',
      'reference_images:slot:frame_3',
      'reference_images:slot:frame_4',
      'reference_images:slot:product',
    ],
  )
  const join = stage2Wan.graph.nodes.find(n => n.tool === 'concat_video')
  assert.ok(join)
  assert.equal(join.args.audio_mode, 'source')
  assert.deepEqual(join.args.viral_shot_durations, [6.4])
  assert.ok(join.inputs.some(i => i.arg === 'audio_source' && i.from === 'slot:ref_video'))

  // MiniMax uses "reference video 1" / "reference image N" tags; mute mode omits audio_source.
  const stage2MiniMax = compileShotRemakeRender(previewRun, minimaxModel, { audioMode: 'mute' })
  assert.ok(stage2MiniMax)
  const mmVid = stage2MiniMax.graph.nodes.find(n => n.tool === 'generate_video')
  assert.match(mmVid.args.prompt, /reference video 1/)
  assert.match(mmVid.args.prompt, /reference image 1/)
  assert.doesNotMatch(mmVid.args.prompt, /@Video 1/)
  const mmJoin = stage2MiniMax.graph.nodes.find(n => n.tool === 'concat_video')
  assert.equal(mmJoin.args.audio_mode, 'mute')
  assert.equal(mmJoin.inputs.some(i => i.arg === 'audio_source'), false)

  // Spoken script defaults to 'generated' native audio.
  const spokenRun = structuredClone(previewRun)
  spokenRun.meta.viral_shot_remake.shots[0].speech = 'Look how soft these slippers feel!'
  assert.equal(defaultRemakeAudioMode(spokenRun), 'generated')
  const stage2Spoken = compileShotRemakeRender(spokenRun, wanModel)
  assert.equal(stage2Spoken.graph.nodes[0].args.generate_audio, true)
  assert.equal(stage2Spoken.graph.nodes.find(n => n.tool === 'concat_video').args.audio_mode, 'generated')

  // Switching from 768p MiniMax Stage 1 to Wan 3 (480p/720p/1080p) must pick nearest 720p, never downgrade to 480p.
  const crossModelRun = structuredClone(previewRun)
  crossModelRun.meta.viral_shot_remake.resolution = '768p'
  const stage2Cross = compileShotRemakeRender(crossModelRun, wanModel)
  assert.equal(stage2Cross.graph.nodes[0].args.resolution, '720p')
  const stage2OverrideRes = compileShotRemakeRender(crossModelRun, wanModel, { resolution: '1080p' })
  assert.equal(stage2OverrideRes.graph.nodes[0].args.resolution, '1080p')

  // Cost estimator reflects R2V packing and Seedance bill_reference_video.
  const wanCost = estimateShotRemakeCost(shots, f, imageModel, wanModel, models)
  assert.equal(wanCost.mode, 'r2v')
  assert.equal(wanCost.segmentCount, 1)
  assert.equal(wanCost.totalClipSeconds, 8)

  const seedanceCost = estimateShotRemakeCost(shots, f, imageModel, seedanceModel, models)
  assert.equal(seedanceCost.mode, 'r2v')
  // 8s output + 7s billed reference video = 15s * $0.12 = $1.80
  assert.ok(seedanceCost.videoUsd > 8 * 0.12)
})

test('shot continuity reuses the actual first output, never drops an assigned portrait and counts both cast members', () => {
  const f = makeForm('talent')
  f.supportingTalentId = 'guest'
  f.direction.shotContinuity = true
  const shots = selectRemakeShots(f.direction.shots)
  const frames = shots.map((_, i) => ({ url: '/storage/' + i + '.jpg' }))
  const run = compileShotFramePreview(f, shots, frames, imageModel, wanModel)
  const refs = n => run.graph.nodes.find(x => x.ref === 'frame' + n).inputs.map(x => x.from)
  assert.deepEqual(refs(1), ['slot:ref_frame_1', 'slot:product', 'node:talent', 'node:supporting'])
  assert.deepEqual(refs(3), ['slot:ref_frame_3', 'slot:product', 'node:talent', 'node:frame1'])
  assert.equal(run.meta.viral_shot_remake.shared_first, true)
  assert.throws(() => compileShotFramePreview(f, shots, frames, { ...imageModel, referenceImageLimit: 3 }, wanModel), /参考图超出/)
  delete f.supportingTalentId
  const cost = () => estimateShotRemakeCost(shots, f, imageModel, wanModel, models).framesUsd
  const combined = cost()
  f.direction.shotContinuity = false
  assert.ok(combined > cost())
})

test('review targets preserve absolute shot clocks, report source ranges and ignore invalid timing', async () => {
  const { actionTargets, takeTiming } = await server.ssrLoadModule('/src/lib/viralDelivery.ts')
  const hits = actionTargets([{ start: 1, end: 3, events: [{ at: 0.7, note: 'turn' }] },
    { start: 3, end: 4, action: 'smile', events: [] }])
  assert.deepEqual(hits, [{ shot: 1, at: 1.7, note: 'turn' }, { shot: 2, at: 3.5, note: 'smile', untimed: true }])
  assert.deepEqual(takeTiming({ take_timing: [null, { rate: 5 }, { take: 3, source_in: .33, source_out: 4, rate: 1.19, check_tail: true }] }),
    [{ take: 3, start: .33, end: 4, rate: 1.19, check: true }])
})
