import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createTestServer } from './testServer.mjs'

const server = await createTestServer()
const { normalizeModels, quoteModel, billableUsd } = await server.ssrLoadModule('/src/lib/models.ts')
const { videoCaps } = await server.ssrLoadModule('/src/lib/modelCaps.ts')
const {
  buildViralAgentPrompt,
  compileViralVideo,
  defaultViralDirection,
  estimateViralVideoCost,
  extractSocialVideoUrl,
  groupViralModels,
  isSocialVideoUrl,
  pickDefaultViralModel,
  resizeViralShots,
  viralDirectionError,
  viralImages,
  viralTalents,
  viralVideoRecipe,
} = await server.ssrLoadModule('/src/lib/viralVideo.ts')
const { measuredViralShots } = await server.ssrLoadModule('/src/lib/viralDirection.ts')
const { withReferenceCues } = await server.ssrLoadModule('/src/lib/viralPerformance.ts')
const { fitSourceShots } = await server.ssrLoadModule('/src/lib/viralTiming.ts')

const { buildOpRuns, isStale, opSignature } = await server.ssrLoadModule('/src/lib/opNodes.ts')
const { viralFormFromRun, viralRunMeta, viralReviewPlan, viralRunSources, viralPreviewId, viralOutputCheck } = await server.ssrLoadModule('/src/lib/viralHistory.ts')
const { previewViralFrame, renderViralFrame, reviewViralFrame } = await server.ssrLoadModule('/src/lib/viralFrame.ts')
const { buildBoardDoc } = await server.ssrLoadModule('/src/lib/runToBoard.ts')
const { parseRecipeJson } = await server.ssrLoadModule('/src/lib/recipeJson.ts')
const { compileRecipe } = await server.ssrLoadModule('/src/lib/flowGraph.ts')
const { analyzeIntent } = await server.ssrLoadModule('/src/lib/intent.ts')
const { loadLocaleDict, translateText } = await server.ssrLoadModule('/src/i18n/index.ts')

const SAMPLE_MODELS = normalizeModels([
  {
    id: 'minimax-h3-v2',
    code: 'zhenzhen-video-minimax-h3-v2',
    modality: 'video',
    pricing: { second: { '480p': 0.02, '768p': 0.04, '1080p': 0.06 } },
    max_reference_videos: 3,
    max_reference_audios: 3,
    max_reference_video_seconds: 15,
    bill_reference_video: false,
  },
  {
    id: 'bytedance/seedance-2.5-flash',
    code: 'argolink-video-seedance-25-flash',
    modality: 'video',
    pricing: { second: { '480p': 0.05, '720p': 0.1 } },
    max_reference_videos: 5,
    max_reference_audios: 3,
    max_reference_video_seconds: 15,
    bill_reference_video: true,
  },
  {
    id: 'google/veo-3.1',
    code: 'argolink-video-veo31',
    modality: 'video',
    pricing: { second: { '720p': 0.15, '1080p': 0.2 } },
  },
  {
    id: 'google/gemini-3-flash',
    code: 'argolink-vision-gemini',
    modality: 'vision',
    estimated_usd: 0.01,
    supports_vision: true,
    is_default: true,
  },
  {
    id: 'google/nano-banana-3',
    code: 'argolink-image-banana3',
    modality: 'image',
    pricing: { image: { '2k': 0.045 } },
    is_default: true,
  },
])

const BASE_FORM = {
  product: { url: '/storage/product.jpg', name: '补水喷雾.jpg', width: 1080, height: 1080 },
  refVideo: {
    url: '/storage/ref.mp4',
    name: 'TikTok 爆款参考.mp4',
    width: 1080,
    height: 1920,
    duration: 10,
    transcript: 'Stop using dry mist! Watch how fast this works.',
    sourceKind: 'link',
    sourceUrl: 'https://www.tiktok.com/@creator/video/7400000000000000001',
  },
  prompt: '突出 3 秒出雾和随身便携',
  model: 'zhenzhen-video-minimax-h3-v2',
  resolution: '768p',
  duration: 10,
  language: 'en',
  aspectRatio: '9:16',
}

test('model capabilities and pricing distinguish free-reference vs reference-billed vs non-R2V routes', () => {
  const minimax = SAMPLE_MODELS.find((m) => m.id === 'minimax-h3-v2')
  const seedance = SAMPLE_MODELS.find((m) => m.id === 'bytedance/seedance-2.5-flash')
  const veo = SAMPLE_MODELS.find((m) => m.id === 'google/veo-3.1')

  assert.equal(pickDefaultViralModel(SAMPLE_MODELS)?.code, minimax.code)
  assert.equal(minimax.maxReferenceVideos, 3)
  assert.equal(minimax.billReferenceVideo, false)
  assert.equal(seedance.maxReferenceVideos, 5)
  assert.equal(seedance.billReferenceVideo, true)
  assert.equal(veo.maxReferenceVideos, 0)

  // Free reference video model charges only output duration (10s * 0.04 = 0.40)
  assert.equal(quoteModel(minimax, '768p', 10, 0, 10), 0.4)
  // Reference-billed Seedance charges output + reference duration ((10 + 10) * 0.10 = 2.00)
  assert.equal(quoteModel(seedance, '720p', 10, 0, 10), 2.0)
  // Trimming reference clip to 5s saves credits ((10 + 5) * 0.10 = 1.50)
  assert.equal(quoteModel(seedance, '720p', 10, 0, 5), 1.5)

  assert.deepEqual(videoCaps(veo).durations, [4, 6, 8])
  assert.deepEqual(videoCaps(minimax).resolutions, ['480p', '768p', '1080p'])
  const groups = groupViralModels(SAMPLE_MODELS)
  assert.deepEqual(groups.map((g) => g.key), ['value', 'r2v_pro', 'style'])

  const cMinimax = estimateViralVideoCost(BASE_FORM, minimax, SAMPLE_MODELS)
  const cSeedance = estimateViralVideoCost({ ...BASE_FORM, model: seedance.code, resolution: '720p' }, seedance, SAMPLE_MODELS)
  const cVeo = estimateViralVideoCost({ ...BASE_FORM, model: veo.code, resolution: '720p', duration: 8 }, veo, SAMPLE_MODELS)
  assert.equal(cMinimax.keyframeUsd, 0)
  assert.equal(cMinimax.refVideoBilledSec, 0)
  assert.equal(cSeedance.refVideoBilledSec, 10)
  assert.ok(cVeo.keyframeUsd > 0)
  assert.equal(cVeo.supportsR2V, false)
})

test('R2V viral video recipe compiles cleanly to native canvas nodes without first/last frame conflicts', () => {
  const minimax = SAMPLE_MODELS.find((m) => m.id === 'minimax-h3-v2')
  const { recipe, graph, bindings, supportsR2V } = compileViralVideo(
    { ...BASE_FORM, talentId: 'tal_1', talentName: 'Amara' },
    minimax,
  )
  assert.equal(supportsR2V, true)
  assert.deepEqual(recipe.nodes.map((n) => n.tool), ['talent_pack', 'analyze_video', 'generate_video'])
  const vidNode = graph.nodes.find((n) => n.tool === 'generate_video')
  assert.ok(vidNode.inputs.some((i) => i.arg === 'reference_videos' && i.from === 'slot:ref_video'))
  assert.ok(vidNode.inputs.some((i) => i.arg === 'reference_images' && i.from === 'slot:product'))
  assert.ok(vidNode.inputs.some((i) => i.arg === 'reference_images' && i.from === 'node:talent'))
  assert.ok(vidNode.inputs.some((i) => i.arg === 'prompt_in' && i.from === 'node:analyze' && i.pick === 'video_prompt'))
  // Strictly forbidden to mix first_frame / last_frame with reference_videos
  assert.equal(vidNode.inputs.some((i) => i.arg === 'first_frame' || i.arg === 'last_frame'), false)
  assert.equal(vidNode.args.language, 'en')
  assert.equal(vidNode.args.reference_video_seconds, 10)
  // Every flowrun graph output MUST use the "node:<ref>" prefix and expose "final"
  assert.deepEqual(graph.outputs, { final: 'node:video', blueprint: 'node:analyze' })
  const analyzeNode = graph.nodes.find((n) => n.tool === 'analyze_video')
  assert.equal(analyzeNode.args.mode, 'r2v')
  assert.equal(analyzeNode.args.target_model, minimax.code)

  // Verify roundtrip onto native infinite canvas document
  const doc = buildBoardDoc({ graph }, { inputs: bindings, steps: null })
  const ops = doc.elements.filter((e) => e.kind === 'op')
  assert.equal(ops.length, 3)
  assert.ok(doc.elements.some((e) => e.kind === 'video' && e.url === '/storage/ref.mp4'))
  assert.ok(doc.elements.some((e) => e.kind === 'image' && e.url === '/storage/product.jpg'))
  assert.ok(doc.elements.some((e) => e.kind === 'text' && e.text.includes('Stop using dry mist')))
  for (const op of ops) {
    assert.ok(op.inputs.every((i) => doc.elements.some((e) => e.id === (i.fromOp || i.elementId))))
  }
})

test('non-R2V models automatically insert an original opening keyframe node between analyze_video and generate_video', () => {
  const veo = SAMPLE_MODELS.find((m) => m.id === 'google/veo-3.1')
  const { graph, supportsR2V } = compileViralVideo(
    { ...BASE_FORM, model: veo.code, resolution: '720p', duration: 8 },
    veo,
  )
  assert.equal(supportsR2V, false)
  assert.deepEqual(graph.nodes.map((n) => n.tool), ['analyze_video', 'generate_image', 'generate_video'])
  const keyframe = graph.nodes.find((n) => n.tool === 'generate_image')
  const video = graph.nodes.find((n) => n.tool === 'generate_video')
  assert.ok(keyframe.inputs.some((i) => i.arg === 'prompt_in' && i.from === 'node:analyze' && i.pick === 'first_frame_prompt'))
  assert.ok(video.inputs.some((i) => i.arg === 'first_frame' && i.from === 'node:keyframe'))
  assert.ok(video.inputs.some((i) => i.arg === 'prompt_in' && i.from === 'node:analyze' && i.pick === 'video_prompt'))
  assert.equal(video.inputs.some((i) => i.arg === 'reference_videos'), false)
  assert.deepEqual(graph.outputs, { final: 'node:video', blueprint: 'node:analyze', keyframe: 'node:keyframe' })
  assert.equal(graph.nodes.find((n) => n.tool === 'analyze_video')?.args.mode, 'first_frame')
  assert.ok(viralVideoRecipe(BASE_FORM, false).nodes.length === 3)
})

test('social video URL extraction and Home intent separate video links from ecommerce product URLs', () => {
  const target = 'https://v.douyin.com/jwcqWyrn_3I/'
  for (const copy of [
    `5.35 复制打开抖音，看看【创作者的作品】# AI武侠持剑打斗 # 抖音ai创作 # 小女侠... ${target} 01/27 Q@x.FU WmQ:/ :1pm`,
    `复制打开抖音\n${target}\n01/27`,
    `抖音分享【${target}】复制到抖音`,
  ]) {
    assert.equal(extractSocialVideoUrl(copy), target)
    const intent = analyzeIntent(copy, 0, [], [])
    assert.equal(intent.videoUrl, target)
    assert.equal(intent.url, undefined)
  }
  const share = '复制此链接 https://v.douyin.com/L4FJNR3/ 打开抖音'
  assert.equal(extractSocialVideoUrl(share), 'https://v.douyin.com/L4FJNR3/')
  assert.equal(isSocialVideoUrl('https://www.iesdouyin.com/share/video/6918273131559881997/'), true)
  assert.equal(isSocialVideoUrl('https://www.tiktok.com/@shop/video/7400000001'), true)
  assert.equal(isSocialVideoUrl('https://vm.tiktok.com/ZM6abc123/'), true)
  assert.equal(isSocialVideoUrl('https://www.instagram.com/reel/Cx12345/'), true)
  assert.equal(isSocialVideoUrl('https://youtube.com/shorts/abcDEF12345'), true)
  assert.equal(isSocialVideoUrl('https://www.amazon.com/dp/B012345678'), false)

  const extracted = extractSocialVideoUrl('看看这条爆款 https://vm.tiktok.com/ZM6abc123/ 帮我复刻同款')
  assert.equal(extracted, 'https://vm.tiktok.com/ZM6abc123/')

  const intentVideo = analyzeIntent('复刻这条 https://www.tiktok.com/@shop/video/7400000001 带货视频', 1, [], [])
  assert.equal(intentVideo.videoUrl, 'https://www.tiktok.com/@shop/video/7400000001')
  assert.equal(intentVideo.url, undefined)
  assert.equal(intentVideo.mode, 'agent')
  assert.equal(intentVideo.suggestions[0]?.id, 'viral-video')
  assert.equal(intentVideo.suggestions[0]?.ready, true)

  const intentProduct = analyzeIntent('帮我做商品主图 https://www.amazon.com/dp/B012345678', 0, [], [])
  assert.equal(intentProduct.url, 'https://www.amazon.com/dp/B012345678')
  assert.equal(intentProduct.videoUrl, undefined)
})

test('all 6 non-Chinese locales translate viral video UI strings with zero Chinese fallback leakage', async () => {
  const keys = [
    'TikTok 带货视频爆款复刻',
    '复刻爆款社区模板',
    '解析TikTok、抖音视频',
    '粘贴分享文案或视频链接…',
    '可直接粘贴抖音完整分享文案，也支持 TikTok、Instagram Reels 和视频直链。',
    '解析抖音、TikTok 等社媒视频',
    '这是抖音图文作品，请使用视频分享链接或上传本地视频。本次未扣费。',
    '无法读取抖音公开作品，请检查分享链接或上传本地视频。本次未扣费。',
    '从我的视频中选择',
    '上传本地视频',
    '对话生成',
    '一键直出',
    '看复刻案例',
    '了解复刻流程',
    '三步复刻你的第一条爆款同款',
    '为什么用爆款复刻，而不是从零开始？',
    '原创同款，不判重',
    '在画布中继续编辑',
    '参考视频',
    '原片用于分析，视频生成只接收首帧和文字。',
    '自动对齐清晰的切点和动作节奏，保留背景运动方向。风吹发丝等细节由模型生成。',
    '已自动校剪',
    '已对齐部分节奏',
    '节奏已吻合，无需调整',
    '匹配不确定，保留原节奏',
    '已应用手动剪辑',
    '动作或运镜方向可能与原片相反，请复核。已保留背景方向。',
    '成片未检测到原片中明显的发丝扫脸，请复核。',
    '{cuts} 个切点 · {beats} 个动作节拍',
  ]
  for (const locale of ['en', 'ja', 'ko', 'es', 'fr', 'de']) {
    const dict = await loadLocaleDict(locale)
    for (const k of keys) {
      const translated = translateText(k, locale, dict)
      assert.ok(dict[k], `${locale} missing key: ${k}`)
      assert.ok(translated.trim().length > 0, `${locale} empty translation: ${k}`)
      assert.deepEqual(translated.match(/\{\w+\}/g)?.sort(), k.match(/\{\w+\}/g)?.sort())
      if (locale !== 'ja') {
        assert.equal(/[\u4e00-\u9fff]/.test(translated), false, `${locale} leaked CJK in ${k}: ${translated}`)
      }
    }
  }
})

const direction = {
  ...defaultViralDirection(10),
  style: ['pace', 'lighting'],
  presenter: 'image',
  portrait: { url: '/portrait.png', name: 'portrait' },
  scene: { url: '/room.png', name: 'room' },
  sceneText: 'Window at left',
  outfit: { url: '/coat.png', name: 'coat' },
  outfitText: 'Sleeves rolled up',
  customShots: true,
  shots: [
    { seconds: 3, camera: 'push', action: 'Pick up the bottle', speech: 'How small is it?' },
    { seconds: 7, camera: 'close', action: 'Open lid\nShow mist', speech: 'Fits in my bag.' },
  ],
}
const directedForm = { ...BASE_FORM, talentId: 'old-id', talentName: 'hidden talent', direction }
const minimax = SAMPLE_MODELS.find(m => m.id === 'minimax-h3-v2')
const veo = SAMPLE_MODELS.find(m => m.id === 'google/veo-3.1')
const imageInputs = node => node.inputs.filter(i => i.arg === 'reference_images').map(i => i.from)

test('C44 keeps all four sources in analysis and rendering order, separate from the clip and transcript', () => {
  const { graph, bindings } = compileViralVideo(directedForm, minimax)
  assert.deepEqual(graph.nodes.map(n => n.tool), ['analyze_video', 'generate_video'])
  const [analyze, video] = graph.nodes
  for (const node of [analyze, video]) {
    assert.equal(node.args.reference_roles, 'product,scene,outfit,presenter')
    assert.deepEqual(imageInputs(node), ['slot:product', 'slot:scene', 'slot:outfit', 'slot:presenter'])
  }
  assert.equal(bindings.presenter[0].url, '/portrait.png')
  assert.equal(bindings.scene[0].url, '/room.png')
  assert.equal(bindings.outfit[0].url, '/coat.png')
  assert.equal(bindings.transcript[0].text, BASE_FORM.refVideo.transcript)
  assert.ok(analyze.inputs.some(i => i.from === 'slot:transcript' && i.arg === 'source_text'))
  assert.equal(analyze.args.brief, BASE_FORM.prompt)
  assert.match(analyze.args.direction, /cut timing and rhythm, lighting and color palette/)
  assert.doesNotMatch(analyze.args.direction, /opening hook|framing and camera movement|demonstration choreography/)
  assert.match(analyze.args.direction, /Shot 1 \[0-3s\]: Slow push-in.*Pick up the bottle.*How small is it/)
  assert.match(analyze.args.direction, /Shot 2 \[3-10s\]: Close-up.*Open lid\\nShow mist.*Fits in my bag/)
  assert.match(analyze.args.direction, /Window at left/)
  assert.match(analyze.args.direction, /Sleeves rolled up/)
  const chat = buildViralAgentPrompt(directedForm, minimax)
  assert.ok(chat.includes(analyze.args.direction))
  assert.ok(chat.includes(analyze.args.reference_roles))
  assert.ok(!chat.includes('hidden talent'))
})

test('C44 excludes hidden talent, clothes, shot edits and portrait inputs without clearing the source draft', () => {
  for (const presenter of ['hands', 'none', 'auto', 'talent']) {
    const form = { ...directedForm, direction: { ...direction, presenter, customShots: false } }
    const { graph, bindings } = compileViralVideo(form, minimax)
    const [analyze, video] = graph.nodes.slice(-2)
    const wardrobe = presenter === 'auto' || presenter === 'talent'
    const slots = ['product', 'scene', ...(wardrobe ? ['outfit'] : [])]
    assert.deepEqual(viralImages(form).map(item => item.key), slots)
    assert.deepEqual(imageInputs(analyze), [...slots.map(s => 'slot:' + s), ...(presenter === 'talent' ? ['node:talent'] : [])])
    assert.deepEqual(imageInputs(video), imageInputs(analyze))
    assert.equal(analyze.args.reference_roles, video.args.reference_roles)
    assert.equal(graph.nodes.find(n => n.tool === 'talent_pack')?.args.max_views, presenter === 'talent' ? 1 : undefined)
    assert.equal(!!bindings.outfit, wardrobe)
    assert.equal(bindings.presenter, undefined)
    assert.equal(analyze.args.direction.includes('Sleeves rolled up'), wardrobe)
    if (!wardrobe) assert.doesNotMatch(analyze.args.direction, /garment|wardrobe|wears|Outfit:/)
    assert.equal(analyze.args.direction.includes('Shot 1'), false)
    assert.equal(buildViralAgentPrompt(form).includes('hidden talent'), presenter === 'talent')
    const estimate = estimateViralVideoCost(form, minimax, SAMPLE_MODELS)
    assert.equal(estimate.talentUsd, presenter === 'talent' ? estimate.analyzeUsd : 0)
  }
  assert.equal(direction.shots[0].seconds, 3)
  assert.equal(direction.outfit.url, '/coat.png')
})

test('C44 an outfit image or description overrides the clip while leaving the product unobstructed', () => {
  for (const outfit of [null, direction.outfit]) {
    for (const outfitText of ['', 'Add a belt']) {
      if (!outfit && !outfitText) continue
      const form = { ...directedForm, direction: { ...direction, outfit, outfitText } }
      for (const model of [minimax, veo]) {
        const { graph, bindings, supportsR2V } = compileViralVideo(form, model)
        const restored = viralFormFromRun({ graph, items: [{ inputs: bindings }], meta: { viral_video: viralRunMeta(form, supportsR2V) } })
        const [analyze, render] = compileViralVideo(restored, model).graph.nodes
        const plan = analyze.args.direction
        assert.match(plan, /specified outfit overrides the reference wardrobe.*does not cover or change the product/)
        assert.doesNotMatch(plan, /keep the reference wardrobe/)
        assert.equal(plan.includes('Outfit: "Add a belt"'), !!outfitText)
        assert.equal(imageInputs(analyze).includes('slot:outfit'), !!outfit)
        assert.deepEqual(imageInputs(render), imageInputs(analyze))
      }
    }
  }
})

const castForm = {
  ...BASE_FORM, talentId: 'lead-id', talentName: 'Aria', supportingTalentId: 'guest-id', supportingTalentName: 'Ben',
  direction: { ...direction, presenter: 'talent', outfit: null },
}

test('C44 two-person scenes use one ordered portrait per role in rendering, chat and saved settings', () => {
  for (const styleOnly of [false, true]) {
    const form = { ...castForm, direction: { ...castForm.direction, styleOnly } }
    const { graph, bindings, supportsR2V } = compileViralVideo(form, minimax)
    const [lead, guest, analyze, render] = graph.nodes
    assert.deepEqual([lead.ref, guest.ref], ['talent', 'supporting'])
    assert.deepEqual([lead.args, guest.args], [{ talent_id: 'lead-id', max_views: 1 }, { talent_id: 'guest-id', max_views: 1 }])
    assert.deepEqual(viralTalents(form).map(t => t.id), ['lead-id', 'guest-id'])
    assert.equal(render.tool, styleOnly ? 'generate_image' : 'generate_video')
    assert.match(analyze.args.direction, /Only the lead presenter.*already wearing it.*supporting actor.*opening exchange/)
    assert.doesNotMatch(analyze.args.direction, /tries on|Replace the product|It replaces any clothing/)
    for (const n of [analyze, render]) {
      assert.equal(n.args.reference_roles, 'product,scene,presenter,supporting')
      assert.deepEqual(imageInputs(n), ['slot:product', 'slot:scene', 'node:talent', 'node:supporting'])
    }
    if (styleOnly) assert.deepEqual(imageInputs(graph.nodes.at(-1)), [])
    const chat = buildViralAgentPrompt(form, minimax)
    assert.match(chat, /主角「Aria」、配角「Ben」/)
    assert.ok(chat.includes(analyze.args.direction) && chat.includes(analyze.args.reference_roles))
    const rates = SAMPLE_MODELS.map(m => m.modality === 'image' ? { ...m, pricing: { ...m.pricing, ref: 0.03 } } : m)
    const cost = estimateViralVideoCost(form, minimax, rates)
    assert.equal(cost.talentUsd, cost.analyzeUsd * 2)
    assert.equal(cost.keyframeUsd, styleOnly ? billableUsd(0.045 + 4 * 0.03) : 0)
    const meta = { viral_video: viralRunMeta(form, supportsR2V) }
    const saved = { graph: { ...graph, nodes: [guest, lead, ...graph.nodes.slice(2)] }, items: [{ inputs: bindings }], meta }
    const restored = viralFormFromRun(JSON.parse(JSON.stringify(saved)))
    assert.deepEqual(viralTalents(restored), viralTalents(form))
    assert.deepEqual(compileViralVideo(restored, minimax).graph, graph)

    const board = buildBoardDoc(saved, { inputs: bindings, steps: [
      { ref: 'supporting', status: 'done', outputs: [{ kind: 'image', url: '/guest.png' }] },
      { ref: 'talent', status: 'done', outputs: [{ kind: 'image', url: '/lead.png' }] },
      { ref: 'analyze', status: 'done', text: 'Script' },
    ] })
    const get = id => board.elements.find(el => el.id === id)
    for (const tool of [analyze.tool, render.tool]) {
      const [rerun] = buildOpRuns(board.elements.find(el => el.tool === tool), get)
      assert.equal(rerun.error, undefined)
      assert.deepEqual(rerun.args.reference_images.map(id => get(id).url),
        [BASE_FORM.product.url, direction.scene.url, '/lead.png', '/guest.png'])
    }
  }
})

test('C44 rejects duplicate actors, missing lead and provider limits before either launch mode', () => {
  const generous = { ...minimax, maxRefs: 9, referenceImageLimit: 9 }
  for (const [patch, message] of [
    [{ talentId: undefined }, /请选择|请从模特库/],
    [{ supportingTalentId: castForm.talentId }, /不同的模特/],
  ]) {
    const form = { ...castForm, ...patch }
    assert.throws(() => compileViralVideo(form, generous), message)
    assert.throws(() => buildViralAgentPrompt(form, generous), message)
  }
  assert.match(viralDirectionError(castForm, { ...minimax, maxRefs: 3 }), /超出模型上限/)
  assert.match(viralDirectionError(castForm, veo, { maxRefs: 3 }), /超出模型上限/)
  const dressed = { ...castForm, direction: { ...castForm.direction, scene: null, outfit: direction.outfit } }
  assert.equal(compileViralVideo(dressed, minimax).graph.nodes.at(-1).args.reference_roles, 'product,outfit,presenter,supporting')
})

test('C44 hidden supporting roles are excluded from chat, cost, workflow and history, including older forms', () => {
  for (const mode of ['auto', 'image', 'none', 'hands', undefined]) {
    const form = { ...castForm, direction: mode ? { ...direction, presenter: mode } : undefined }
    const { graph, bindings, supportsR2V } = compileViralVideo(form, minimax)
    const meta = { viral_video: viralRunMeta(form, supportsR2V) }
    const serialized = JSON.stringify({ graph, meta, items: [{ inputs: bindings }] })
    assert.doesNotMatch(serialized + buildViralAgentPrompt(form, minimax), /guest-id|Ben|supporting/)
    assert.equal(viralFormFromRun(JSON.parse(serialized)).supportingTalentId, undefined)
    const cost = estimateViralVideoCost(form, minimax, SAMPLE_MODELS)
    assert.equal(cost.talentUsd, mode ? 0 : cost.analyzeUsd)
    assert.deepEqual(viralTalents(form).map(t => t.id), mode ? [] : ['lead-id'])
  }
})

test('C44 imports measured cuts by scaling source timestamps before rounding to whole seconds', () => {
  const shots = [{ start: 0, end: 2 }, { start: 2, end: 4 }, { start: 4, end: 10 }, { start: 10, end: 12 }]
  assert.deepEqual(measuredViralShots(shots, 9), [2, 1, 5, 1].map((seconds, i) => ({
    seconds, camera: 'auto', action: '', speech: '', sourceCut: shots[i],
  })))
  assert.deepEqual(measuredViralShots([{ start: 0, end: 3.4 }], 8).map(s => s.seconds), [8])
})

test('C44 merges duplicate and subsecond cuts, excludes invalid intervals and covers the full target', () => {
  const bad = [{ start: -1, end: 4 }, { start: 3, end: 3 }, { start: 4, end: 2 },
    { start: NaN, end: 5 }, { start: 0, end: Infinity }]
  assert.deepEqual(measuredViralShots([], 8), [])
  assert.deepEqual(measuredViralShots(bad, 8), [])
  const cuts = [{ start: 0, end: 0.1 }, { start: 0.1, end: 2 }, { start: 0.1, end: 2 },
    { start: 2, end: 2.1 }, { start: 2.1, end: 9.9 }, { start: 9.9, end: 10 }, ...bad]
  assert.deepEqual(measuredViralShots(cuts, 5).map(s => s.seconds), [1, 4])
  for (let duration = 0; duration <= 16; duration++) {
    const imported = measuredViralShots(cuts, duration)
    assert.ok(imported.every(s => Number.isInteger(s.seconds) && s.seconds >= 1))
    assert.equal(imported.reduce((sum, s) => sum + s.seconds, 0), Math.min(15, Math.max(1, duration)))
  }
})

test('C44 a single take stays intact, even with animated layers, and missing coverage never invents a cut', () => {
  const report = { start: 0, end: 24, motion: { events: [{ slide: 'left', kind: 'appear' }] } }
  const single = [{ seconds: 12, camera: 'auto', action: '', speech: '' }]
  assert.deepEqual(defaultViralDirection(12).shots, single)
  assert.deepEqual(measuredViralShots([report], 12), [{ ...single[0], sourceCut: report }])
  const partial = [{ start: 16, end: 24, camera_hint: 'orbit' }, { start: 0, end: 9 }]
  const restored = measuredViralShots(partial, 12)
  assert.deepEqual(restored.map(s => s.seconds), [8, 4])
  assert.equal(restored[1].camera, 'orbit')
  assert.equal(partial[0].start, 16)
})

test('C44 stronger cuts and identified transitions survive short inserts across the rounding boundary', () => {
  const shots = [
    { start: 0, end: 2.48 },
    { start: 2.48, end: 2.52, boundary_score: 0.15 },
    { start: 2.52, end: 5.46, boundary_score: 0.87, camera_hint: 'push_in' },
    { start: 5.46, end: 5.56, boundary_score: 0.75, transition_in: 'cut' },
    { start: 5.56, end: 6.65, boundary_score: 0.45, transition_in: 'zoom' },
    { start: 6.65, end: 10, boundary_score: 0.1, transition_in: 'jump' },
  ]
  const plan = measuredViralShots(shots, 10)
  assert.deepEqual(plan.map(s => s.seconds), [3, 3, 4])
  assert.deepEqual(plan.map(s => s.camera), ['auto', 'push', 'push'])
  assert.ok(plan.every(s => !s.action && !s.speech))
  assert.deepEqual(plan.map(s => s.sourceCut.start), [0, 2.52, 5.56])
  const meta = viralRunMeta({ ...directedForm, direction: { ...direction, shots: plan } }, true)
  assert.equal(JSON.stringify(meta).includes('sourceCut'), false)
})

test('C44 remeasures rapid cuts from source timestamps when target duration changes', () => {
  const shots = Array.from({ length: 12 }, (_, i) => ({
    start: i * 0.25, end: (i + 1) * 0.25, transition_in: i === 6 ? 'zoom' : 'cut',
    boundary_score: i % 3 === 0 ? 0.95 : 0.2,
  }))
  const short = measuredViralShots(shots, 4)
  assert.deepEqual(short.map(s => s.seconds), [1, 1, 1, 1])
  assert.deepEqual(short.map(s => s.camera), ['auto', 'auto', 'push', 'auto'])
  const long = measuredViralShots(shots, 12)
  assert.ok(long.length > short.length)
  assert.equal(long.reduce((sum, s) => sum + s.seconds, 0), 12)
  assert.deepEqual(measuredViralShots(shots, 4), short)
})

test('C44 model changes keep all custom shot text, rebalance seconds and flag impossible durations', () => {
  for (const duration of [4, 5, 6, 8, 10, 12, 15]) {
    const plan = defaultViralDirection(duration)
    assert.equal(plan.shots.length, 1)
    assert.equal(plan.shots.reduce((n, s) => n + s.seconds, 0), duration)
    const resized = resizeViralShots(direction.shots, duration)
    assert.equal(resized.reduce((n, s) => n + s.seconds, 0), duration)
    assert.deepEqual(resized.map(s => s.action), direction.shots.map(s => s.action))
    assert.deepEqual(resized.map(s => s.speech), direction.shots.map(s => s.speech))
    assert.equal(viralDirectionError({ ...directedForm, duration, direction: { ...direction, shots: resized } }, minimax), '')
  }
  const overflow = resizeViralShots(Array(5).fill(direction.shots[0]), 4)
  assert.deepEqual(overflow.map(s => s.seconds), [1, 1, 1, 1, 1])
  assert.match(viralDirectionError({ ...directedForm, duration: 4, direction: { ...direction, shots: overflow } }), /成片时长/)
  assert.deepEqual(resizeViralShots(direction.shots, 10), direction.shots)
})

test('C44 warns before billing short clips on the direct route only', () => {
  const short = { ...directedForm, refVideo: { ...directedForm.refVideo, duration: 1.5 } }
  assert.match(viralDirectionError(short, minimax), /至少需要 2 秒/)
  assert.equal(viralDirectionError({ ...short, direction: { ...direction, styleOnly: true } }, minimax), '')
})

test('C44 invalid active sources and invalid timing are rejected before a run; R2V limits never truncate', () => {
  for (const [patch, expected] of [
    [{ style: [] }, /参考风格/],
    [{ presenter: 'talent' }, /模特库/],
    [{ portrait: null }, /模特参考图/],
    [{ outfit: { ...BASE_FORM.product, url: BASE_FORM.product.url + '?width=480' } }, /不同的参考图/],
    [{ shots: [] }, /添加一个镜头/],
    [{ shots: [{ ...direction.shots[0], seconds: 1.5 }] }, /整数/],
    [{ shots: [{ ...direction.shots[0], seconds: 10, camera: 'bad' }] }, /运镜/],
    [{ shots: Array(10).fill({ seconds: 1, action: '示'.repeat(300), speech: '词'.repeat(300), camera: 'auto' }) }, /分镜内容过长/],
  ]) {
    const form = { ...BASE_FORM, direction: { ...direction, ...patch } }
    assert.throws(() => compileViralVideo(form, minimax), expected)
  }
  assert.throws(() => compileViralVideo(directedForm, { ...minimax, maxRefs: 3 }), /超出模型上限/)
  const [explicitZero] = normalizeModels([{ id: 'minimax-h3-v2', code: 'minimax-h3-v2', modality: 'video', max_refs: 0 }])
  assert.throws(() => compileViralVideo(directedForm, explicitZero), /超出模型上限/)
  assert.equal(viralDirectionError(directedForm, { ...veo, maxRefs: 0 }, { maxRefs: 4 }), '')
  assert.match(viralDirectionError(directedForm, veo, { maxRefs: 3 }), /超出模型上限/)
  const capped = { ...minimax, maxReferenceVideoSeconds: 6, billReferenceVideo: true }
  assert.equal(estimateViralVideoCost(directedForm, capped, SAMPLE_MODELS).refVideoBilledSec, 6)
  assert.equal(compileViralVideo(directedForm, capped).graph.nodes.at(-1).args.reference_video_seconds, 6)
})

test('C44 review defaults only to explicit presenters and quotes the selected keyframe renderer', () => {
  for (const mode of ['talent', 'image', 'auto', 'hands', 'none']) {
    assert.equal(reviewViralFrame(mode), ['talent', 'image'].includes(mode))
    assert.equal(reviewViralFrame(mode, true), true)
    assert.equal(reviewViralFrame(mode, false), false)
  }
  const selected = { ...SAMPLE_MODELS.find(m => m.modality === 'image'), code: 'restored-still',
    isDefault: false, pricing: { image: { '2k': .07 }, ref: .01 } }
  const form = { ...BASE_FORM, model: veo.code, resolution: '720p', duration: 8, talentId: 'lead' }
  const cost = estimateViralVideoCost(form, veo, [...SAMPLE_MODELS, selected], selected)
  assert.equal(cost.keyframeUsd, billableUsd(.09))
  assert.ok(cost.totalUsd > cost.keyframeUsd + cost.talentUsd + cost.analyzeUsd)
})

test('C44 result thumbnails use the recorded role outputs and ignore unrelated, masked or failed inputs', () => {
  const { graph, bindings } = compileViralVideo(castForm, minimax)
  const pack = (ref, urls) => ({ ref, tool: 'talent_pack', status: 'done',
    outputs: urls.map(url => ({ kind: 'image', url, remote_url: 'https://ignore.invalid' })) })
  const item = {
    inputs: { ...bindings, presenter: [{ kind: 'image', url: '/unused.jpg' }] },
    steps: [pack('supporting', ['/guest.jpg']), pack('talent', ['/old.jpg']), pack('talent', ['/front.jpg', '/side.jpg'])],
  }
  const run = { app_id: 'viral-video', graph, items: [item], meta: { viral_video: { supports_r2v: false } } }
  const result = viralRunSources(run)
  assert.equal(result.firstFrame, false)
  assert.deepEqual(result.cards.map(c => c.urls), [
    ['/storage/ref.mp4'], ['/storage/product.jpg'], ['/front.jpg', '/side.jpg'], ['/guest.jpg'], ['/room.png'],
  ])
  assert.equal(viralRunSources({ ...run, own_run: false }), undefined)
  item.steps.push({ ...pack('talent', ['/failed.jpg']), status: 'failed' })
  assert.equal(viralRunSources(run).cards.some(c => c.label === '模特'), false)
  const uploaded = compileViralVideo(directedForm, minimax)
  assert.deepEqual(viralRunSources({ ...run, graph: uploaded.graph, items: [{ ...item, inputs: uploaded.bindings }] })
    .cards.find(c => c.label === '模特').urls, ['/portrait.png'])
})

test('C44 frame review stops before billing for video and renders only the reviewed frame and plan', () => {
  const form = { ...BASE_FORM, model: veo.code, resolution: '720p', duration: 8 }
  const { graph, bindings } = compileViralVideo(form, veo)
  const preview = previewViralFrame({
    app_id: 'viral-video', graph, bindings, meta: { viral_video: viralRunMeta(form, false) },
  })
  assert.equal(graph.outputs.final, 'node:video')
  assert.equal(preview.graph.outputs.final, 'node:keyframe')
  assert.deepEqual(preview.graph.nodes.map(n => n.tool), ['analyze_video', 'generate_image'])
  assert.throws(() => previewViralFrame(compileViralVideo(BASE_FORM, minimax)))
  const item = {
    final: [{ kind: 'image', url: '/still.png' }],
    steps: [{ ref: 'analyze', status: 'done', result: { video_prompt: 'Speak softly' } }],
  }
  const run = { ...preview, id: 'preview1', status: 'done', items: [item] }
  const next = renderViralFrame(run)
  assert.deepEqual(next.meta, { viral_stage: 'render', preview_id: 'preview1' })
  assert.equal(next.graph.nodes.length, 1)
  const [video] = next.graph.nodes
  assert.equal(video.tool, 'generate_video')
  assert.equal(video.args.model, veo.code)
  assert.equal(video.args.duration, 8)
  assert.equal(video.args.prompt, 'Speak softly')
  assert.deepEqual(video.inputs, [{ arg: 'first_frame', from: 'slot:keyframe' }])
  assert.equal(next.bindings.keyframe[0].url, '/still.png')
  const child = { ...next, id: 'render1', items: [{ inputs: next.bindings }] }
  const parent = { ...run, items: [{ ...item, inputs: bindings }] }
  assert.equal(viralPreviewId(child), run.id)
  assert.equal(viralPreviewId({ ...child, own_run: false }), undefined)
  assert.equal(viralPreviewId({ ...child, work_id: 'team-work' }), undefined)
  assert.equal(viralRunSources(child, parent).firstFrame, true)
  assert.deepEqual(viralRunSources(child, parent).cards.map(c => c.urls),
    [['/storage/ref.mp4'], ['/storage/product.jpg'], ['/still.png']])
  for (const wrong of [undefined, { ...parent, own_run: false }, { ...parent, id: 'other' },
    { ...parent, items: [{ inputs: bindings, final: [{ kind: 'image', url: '/changed.jpg' }] }] }]) {
    assert.deepEqual(viralRunSources(child, wrong).cards.map(c => c.urls), [['/still.png']])
  }
  assert.equal(renderViralFrame({ ...run, own_run: false }), undefined)
  assert.equal(renderViralFrame({ ...run, status: 'failed' }), undefined)
  assert.equal(renderViralFrame({ ...run, items: [{ ...item, final: [] }] }), undefined)
  assert.equal(renderViralFrame({ ...run, items: [{ ...item, steps: [] }] }), undefined)
  assert.equal(renderViralFrame({ ...run, meta: next.meta }), undefined)
})

test('C44 first-frame canvas reruns use distinct still and motion prompts, and detect reordered source wires', () => {
  const form = { ...directedForm, model: veo.code, duration: 8, direction: { ...direction, shots: resizeViralShots(direction.shots, 8) } }
  const { graph, bindings } = compileViralVideo(form, veo)
  const [analyze, still, video] = graph.nodes
  assert.deepEqual(imageInputs(still), imageInputs(analyze))
  assert.equal(still.args.reference_roles, analyze.args.reference_roles)
  assert.equal(video.args.reference_roles, undefined)
  assert.deepEqual(imageInputs(video), [])
  const doc = buildBoardDoc({ graph }, { inputs: bindings, steps: [
    { ref: 'analyze', status: 'done', text: 'Still shot', result: { first_frame_prompt: 'Still shot', video_prompt: 'Motion and voiceover' } },
    { ref: 'keyframe', status: 'done', outputs: [{ kind: 'image', url: '/still.png' }] },
    { ref: 'video', status: 'done', outputs: [{ kind: 'video', url: '/movie.mp4' }] },
  ] })
  const get = id => doc.elements.find(e => e.id === id)
  const [analysisOp, stillOp, videoOp] = doc.elements.filter(e => e.kind === 'op')
  const [analysisRun] = buildOpRuns(analysisOp, get)
  assert.equal(analysisRun.args.source_text, form.refVideo.transcript)
  assert.equal(analysisRun.args.brief, form.prompt)
  assert.equal(analysisRun.args.direction, analyze.args.direction)
  const [stillRun] = buildOpRuns(stillOp, get)
  assert.equal(stillRun.error, undefined)
  assert.equal(stillRun.args.prompt, 'Still shot')
  assert.deepEqual(stillRun.args.reference_images.map(id => get(id).url), ['/storage/product.jpg', '/room.png', '/coat.png', '/portrait.png'])
  const manual = { ...stillOp, args: { ...stillOp.args, reference_roles: '' } }
  assert.equal(buildOpRuns(manual, get)[0].args.reference_roles, analyze.args.reference_roles)
  manual.args.reference_roles = 'product,outfit,scene,presenter'
  assert.match(buildOpRuns(manual, get)[0].error, /连线与用途/)
  assert.equal(buildOpRuns(videoOp, get)[0].args.prompt, 'Motion and voiceover')
  const shorter = op => ({ ...op, args: { ...op.args, duration: 6 } })
  assert.match(buildOpRuns(shorter(videoOp), get)[0].error, /目标时长与视频时长/)
  assert.match(buildOpRuns(shorter(analysisOp), get)[0].error, /镜头时长/)
  assert.equal(isStale(videoOp, get), false)
  analysisOp.outputText = 'Revised motion'
  assert.notEqual(videoOp.runSig, opSignature(videoOp, get))
  assert.equal(buildOpRuns(videoOp, get)[0].args.prompt, 'Revised motion')
  assert.equal(isStale(stillOp, get), false)
  const rewired = { ...stillOp, inputs: [...stillOp.inputs].reverse() }
  assert.match(buildOpRuns(rewired, get)[0].error, /连线与用途/)
})

test('C44 saved templates recompile the same still and motion prompts, respecting explicit overrides', () => {
  for (const styleOnly of [true, false]) {
    const form = { ...directedForm, direction: { ...direction, styleOnly } }
    const { graph, recipe } = compileViralVideo(form, minimax)
    const saved = parseRecipeJson(JSON.stringify({ format: 'creator.app', version: 1, app: recipe }))
    const restored = compileRecipe(saved)
    assert.deepEqual(restored.nodes, graph.nodes)
    const pick = n => n.inputs.find(i => i.arg === 'prompt_in')?.pick
    assert.equal(pick(restored.nodes.at(-1)), 'video_prompt')
    if (styleOnly) assert.equal(pick(restored.nodes[1]), 'first_frame_prompt')
    const custom = compileRecipe(saved, { extra: { video: { picks: { prompt_in: 'text' } } } })
    assert.equal(pick(custom.nodes.at(-1)), 'text')
  }
  const blank = { ...BASE_FORM, product: null, refVideo: null }
  const template = viralVideoRecipe(blank, true)
  assert.deepEqual(template.inputs.map(slot => slot.key), ['ref_video', 'product'])
  assert.equal(template.nodes[0].args.reference_roles, 'product')
  assert.deepEqual(viralImages(blank), [])
  assert.throws(() => compileViralVideo(blank, minimax), /产品图/)
})

test('C44 existing canvas runs retain legacy transcript and multi-view presenter wiring', () => {
  const { graph, bindings } = compileViralVideo({ ...BASE_FORM, talentId: 'tal_1' }, minimax)
  const [talent, analysis, video] = graph.nodes
  talent.args.max_views = 3
  delete analysis.args.reference_roles
  delete video.args.reference_roles
  analysis.inputs.find(i => i.from === 'slot:transcript').arg = 'prompt_in'
  bindings.transcript[0].text = '参考视频原字幕：\n' + BASE_FORM.refVideo.transcript
  const doc = buildBoardDoc({ graph }, { inputs: bindings, steps: [
    { ref: 'talent', status: 'done', outputs: [1, 2, 3].map(i => ({ kind: 'image', url: '/view' + i + '.png' })) },
    { ref: 'analyze', status: 'done', text: 'Legacy motion' },
  ] })
  const get = id => doc.elements.find(e => e.id === id)
  const [, analyzer, render] = doc.elements.filter(e => e.kind === 'op')
  const [analysisRun] = buildOpRuns(analyzer, get)
  assert.equal(analysisRun.error, undefined)
  assert.equal(analysisRun.args.source_text, undefined)
  assert.ok(analysisRun.args.brief.includes(BASE_FORM.refVideo.transcript))
  assert.ok(analysisRun.args.brief.includes(BASE_FORM.prompt))
  const [videoRun] = buildOpRuns(render, get)
  assert.equal(videoRun.error, undefined)
  assert.equal(videoRun.args.prompt, 'Legacy motion')
  assert.deepEqual(videoRun.args.reference_images, analysisRun.args.reference_images)
  assert.equal(videoRun.args.reference_images.length, 4)
  const restored = viralFormFromRun({ nodes: graph.nodes, items: [{ inputs: bindings }] })
  assert.equal(restored.refVideo.transcript, BASE_FORM.refVideo.transcript)
  assert.equal(restored.direction.presenter, 'talent')
  assert.equal(restored.talentId, 'tal_1')
  assert.equal(restored.direction.customShots, false)
})

test('C44 reuse restores active media and timing from serialized history without resurrecting hidden controls', () => {
  for (const presenter of ['auto', 'talent', 'image', 'hands', 'none']) {
    const customShots = presenter !== 'none'
    const styleOnly = presenter === 'image' || presenter === 'talent'
    const form = { ...directedForm, direction: { ...direction, presenter, customShots, styleOnly } }
    const { graph, bindings, supportsR2V } = compileViralVideo(form, minimax)
    const meta = { viral_video: viralRunMeta(form, supportsR2V) }
    const saved = JSON.stringify({ graph, items: [{ inputs: bindings }], meta })
    assert.equal(saved.includes('old-id'), presenter === 'talent')
    assert.equal(saved.includes('/portrait.png'), presenter === 'image')
    assert.equal(saved.includes('Sleeves rolled up'), !['hands', 'none'].includes(presenter))
    assert.equal(saved.includes('Fits in my bag.'), customShots)
    const restored = viralFormFromRun(JSON.parse(saved))
    assert.equal(restored.direction.presenter, presenter)
    assert.equal(restored.direction.styleOnly, styleOnly)
    assert.equal(restored.direction.customShots, customShots)
    if (customShots) assert.deepEqual(restored.direction.shots, direction.shots)
    assert.deepEqual(restored.direction.style, direction.style)
    assert.equal(restored.refVideo.sourceUrl, form.refVideo.sourceUrl)
    assert.equal(restored.refVideo.duration, form.refVideo.duration)
    const next = compileViralVideo(restored, minimax)
    assert.deepEqual(next.graph, graph)
    assert.deepEqual(next.bindings, bindings)
  }
  assert.equal(viralFormFromRun({ items: [] }), undefined)
  assert.equal(viralFormFromRun({ items: [{ inputs: { ref_video: [BASE_FORM.refVideo] } }] }), undefined)
})

test('C44 fixed duration keeps the reference shot plan on direct and first-frame routes, including restored runs', () => {
  const kling = { ...veo, id: 'kling-4.0', code: 'kling-4.0' }
  for (const model of [minimax, kling]) {
    const direct = model.maxReferenceVideos > 0
    const form = {
      ...BASE_FORM, model: model.code, talentId: 'lead', prompt: '',
      refVideo: { ...BASE_FORM.refVideo, duration: 8, transcript: undefined },
      direction: {
        ...defaultViralDirection(10), followSource: false, customShots: true, presenter: 'talent',
        shots: [7, 1, 2].map(seconds => ({ seconds, camera: 'auto', action: '', speech: '' })),
      },
    }
    const { graph, bindings } = compileViralVideo(form, model)
    const analysis = graph.nodes.find(n => n.tool === 'analyze_video')
    const expected = analysis.args.direction
    assert.equal(analysis.args.reference_intent, 'shots')
    assert.match(expected, /^Match the reference shot sequence within the target duration: .*cut timing and rhythm/)
    assert.match(expected, /Shot 1 \[0-7s\]: Match the corresponding reference shot/)
    assert.match(expected, /Shot 2 \[7-8s\]/)
    assert.match(expected, /Shot 3 \[8-10s\]/)
    assert.doesNotMatch(expected, /Reference style only|Create all other elements independently|Plan this shot within the selected style/)
    assert.equal(analysis.args.reference_roles, 'product,presenter')
    assert.equal(analysis.args.mode, direct ? 'r2v' : 'first_frame')
    assert.ok(analysis.inputs.some(i => i.from === 'slot:ref_video'))
    assert.ok(graph.nodes.at(-1).inputs.some(i => i.arg === (direct ? 'reference_videos' : 'first_frame')))
    const chat = buildViralAgentPrompt(form, model)
    assert.ok(chat.includes(expected))
    assert.doesNotMatch(chat, /仅供 analyze_video 拆解风格/)
    if (!direct) assert.match(chat, /mode=first_frame.*禁止传入原视频/)

    // Reuse controls from an older task whose compiled direction was incorrect.
    analysis.args.direction = 'Reference style only: cut timing and rhythm. Create all other elements independently.'
    const meta = { viral_video: viralRunMeta(form, direct) }
    const restored = viralFormFromRun(JSON.parse(JSON.stringify({ graph, items: [{ inputs: bindings }], meta })))
    const rerun = compileViralVideo(restored, model)
    assert.equal(rerun.graph.nodes.find(n => n.tool === 'analyze_video').args.direction, expected)
    assert.equal(rerun.supportsR2V, direct)
  }
})

test('C44 product and presenter replacements preserve staging and measured beats in an eight-second reference', () => {
  const cuts = [
    { start: 0, end: 5.533, performance: { audio: 'mixed', motion_peaks: [2.4], energy_peaks: [3.7] } },
    { start: 5.533, end: 6.533 }, { start: 6.533, end: 8 },
  ]
  const form = {
    ...BASE_FORM, talentId: 'lead', duration: 8, prompt: '',
    refVideo: { ...BASE_FORM.refVideo, duration: 8, transcript: undefined },
    direction: {
      ...defaultViralDirection(8), followSource: true, presenter: 'talent',
      shots: withReferenceCues(measuredViralShots(cuts, 8, true), cuts, true),
    },
  }
  const { graph } = compileViralVideo(form, { ...minimax, referenceImageLimit: 4 })
  const [talent, analysis, video] = graph.nodes
  assert.equal(talent.args.max_views, 3)
  assert.equal(analysis.args.reference_roles, 'product,presenter')
  assert.equal(video.args.reference_video_seconds, 8)
  const plan = analysis.args.direction
  assert.match(plan, /^Match this real-time reference interval beat for beat:/)
  assert.match(plan, /Preserve the reference staging and setting/)
  assert.match(plan, /For other products, keep the reference wardrobe unless/)
  assert.match(plan, /Preserve the supplied presenter identity/)
  assert.ok(plan.includes('Shot 1 [0-5.533s]: Motion peaks 2.4s. Mix peaks 3.7s.'))
  assert.ok(plan.includes('Shot 2 [5.533-6.533s]'))
  assert.ok(plan.includes('Shot 3 [6.533-8s]'))
  assert.doesNotMatch(plan, /Reference style only|Spoken words \(verbatim\)|Setting:|Outfit:/)
})

test('C44 style-only uses the clip solely for analysis even with a reference-capable model', () => {
  const seedance = SAMPLE_MODELS.find(m => m.billReferenceVideo)
  const form = {
    ...directedForm, model: seedance.code, resolution: '720p', direction: { ...direction, styleOnly: true },
  }
  const cost = estimateViralVideoCost(form, seedance, SAMPLE_MODELS)
  assert.equal(cost.supportsR2V, false)
  assert.equal(cost.refVideoBilledSec, 0)
  assert.ok(cost.keyframeUsd > 0)
  assert.equal(viralDirectionError(form, { ...seedance, referenceImageLimit: 0 }), '')
  assert.equal(viralDirectionError(form, seedance, { maxRefs: 3 }), '参考图超出模型上限，请更换模型或减少参考图')
  const { graph, supportsR2V } = compileViralVideo(form, seedance)
  assert.equal(supportsR2V, false)
  assert.equal(viralVideoRecipe(form, true).nodes[1].tool, 'generate_image')
  const [analysis, still, video] = graph.nodes
  assert.equal(analysis.args.reference_intent, 'style')
  assert.equal(analysis.args.mode, 'first_frame')
  assert.match(analysis.args.direction, /^Reference style only: /)
  assert.doesNotMatch(analysis.args.direction, /Match the reference shot sequence|garment|reference wardrobe|wears/)
  assert.ok(analysis.inputs.some(i => i.from === 'slot:ref_video'))
  assert.deepEqual(imageInputs(still), imageInputs(analysis))
  assert.deepEqual(video.inputs.map(i => i.arg), ['first_frame', 'prompt_in'])
  assert.equal(video.args.reference_video_seconds, undefined)
  assert.match(buildViralAgentPrompt(form, seedance), /mode=first_frame.*禁止传入原视频/)
})

test('C44 render review preserves exact manual lines and never invents timings from malformed AI output', () => {
  const { graph, bindings } = compileViralVideo(directedForm, minimax)
  const report = [{ time: '0-3s', action: 'Lift' }, { time: '3-10s', action: 'Release' }]
  const items = [{ inputs: bindings, steps: [{ tool: 'analyze_video', result: { blueprint: { shots: report } } }] }]
  const manual = { graph, items, meta: { viral_video: viralRunMeta(directedForm, true) } }
  const auto = { graph, items }
  assert.deepEqual(viralReviewPlan(manual), direction.shots)
  assert.deepEqual(viralReviewPlan(auto).map(s => [s.seconds, s.action]), [[3, 'Lift'], [7, 'Release']])
  report[1].time = '4-10s'
  assert.deepEqual(viralReviewPlan(manual), direction.shots)
  assert.deepEqual(viralReviewPlan(auto), [])
  report[1].time = '3-7s'
  assert.deepEqual(viralReviewPlan(auto), [])
})

function originalTiming(times) {
  const duration = times.at(-1)
  const shots = measuredViralShots(times.slice(1).map((end, i) => ({ start: times[i], end })), duration, true)
  return {
    ...BASE_FORM, duration, refVideo: { ...BASE_FORM.refVideo, duration },
    direction: { ...defaultViralDirection(duration), shots, followSource: true, delivery: 'Quick pauses' },
  }
}

test('C44 checks only the final output and never presents a branch, stale edit or saved script as measured', () => {
  const form = originalTiming([0, 4, 8, 13])
  const { graph, bindings } = compileViralVideo(form, minimax)
  const final = [{ kind: 'video', url: '/storage/final.mp4' }]
  const shots = [
    { start_sec: 0, end_sec: 6, sample_sec: 3, color: 'weak' },
    { start_sec: 6, end_sec: 13, sample_sec: 9.5, color: 'visible', cut_drift: true, ordered_cut_sec: 4.9 },
  ]
  const report = { status: 'attention', issues: ['product_color_partial', 'cut_drift'], shots }
  const join = { ref: 'join', tool: 'concat_video', status: 'done', outputs: final, result: { viral_review: report } }
  const item = { status: 'needs_review', inputs: bindings, final, steps: [
    { ...join, ref: 'video1', tool: 'generate_video', result: { viral_review: { status: 'unverified' } } }, join,
  ] }
  const run = { app_id: 'viral-video', status: 'done', graph, items: [item], meta: { viral_video: viralRunMeta(form, true) } }
  assert.deepEqual(viralOutputCheck(run), { ...report, source: '/storage/ref.mp4', product: '/storage/product.jpg' })
  const withJump = color_change => viralOutputCheck({ ...run, items: [{ ...item,
    steps: [{ ...join, result: { viral_review: { ...report, color_change, issues: ['product_color_change'] } } }],
  }] }).colorChange
  assert.deepEqual(withJump({ before_sec: 298 / 30, after_sec: 299 / 30 }), { before: 298 / 30, after: 299 / 30 })
  for (const invalid of [[0, .9], [3, 2], [13, 13.01], [-.01, .02], [NaN, 3.14]]) {
    assert.equal(withJump({ before_sec: invalid[0], after_sec: invalid[1] }), undefined)
  }
  assert.equal(viralOutputCheck({ ...run, own_run: false }), undefined)
  assert.equal(viralOutputCheck({ ...run, status: 'running' }), undefined)
  item.status = 'done'
  item.steps.push({ ...join, outputs: [{ kind: 'video', url: '/storage/stale.mp4' }] })
  const historical = viralOutputCheck(run)
  assert.equal(historical.status, 'unavailable')
  assert.equal(historical.canCheck, false)
  assert.deepEqual(historical.shots.map(s => s.sample_sec), [2, 6, 10.5])
  assert.deepEqual(historical.issues, [])
  item.steps.push({ ...join, result: null })
  run.meta.viral_video.controls.shots = undefined
  assert.deepEqual(viralOutputCheck(run).shots, [])
  assert.equal(viralOutputCheck(run).canCheck, true)
  assert.equal(viralOutputCheck({ ...run, work_id: 'team' }).canCheck, false)
  item.overrides = { join: { viral_omit: [{ start: 1, end: 1.5 }] } }
  assert.equal(viralOutputCheck(run).canCheck, false)
  item.overrides = null
  run.meta.viral_video.controls.customShots = true
  assert.equal(viralOutputCheck(run).canCheck, false)
  run.meta.viral_video.controls.customShots = false
  item.steps.push({ ...join, result: { viral_review: { ...report, shots: [null] } } })
  assert.equal(viralOutputCheck(run).status, 'attention')
  assert.deepEqual(viralOutputCheck(run).shots, [])
  item.final = bindings.ref_video
  assert.equal(viralOutputCheck(run), undefined)
})

test('C44 standalone reference video checks never infer approval from unverified or absent observations', () => {
  const { graph, bindings } = compileViralVideo(BASE_FORM, minimax)
  const final = [{ kind: 'video', url: '/storage/final.mp4' }]
  const report = { status: 'unverified', issues: ['insufficient_evidence'] }
  const step = { ref: 'video', tool: 'generate_video', status: 'done', outputs: final, result: { viral_review: report } }
  const item = { status: 'done', inputs: bindings, final, steps: [step] }
  const run = { app_id: 'viral-video', status: 'done', graph, items: [item] }
  assert.equal(viralOutputCheck(run).status, 'unverified')
  step.result = null
  assert.equal(viralOutputCheck(run), undefined)
})

test('C44 restoring a product-only try-on rebuilds the garment rule on every take without adding an outfit slot', () => {
  const form = {
    ...originalTiming([0, 9, 18]), product: { url: '/storage/sku.jpg', name: '123.jpg' }, prompt: '',
  }
  const { graph, bindings } = compileViralVideo(form, minimax)
  for (const n of graph.nodes) {
    if (n.tool === 'analyze_video') n.args.direction = 'Preserve the reference staging, setting and wardrobe unless explicitly overridden.'
  }
  const restored = viralFormFromRun({ graph, items: [{ inputs: bindings }], meta: { viral_video: viralRunMeta(form, true) } })
  const current = compileViralVideo(restored, minimax)
  const plans = current.graph.nodes.filter(n => n.tool === 'analyze_video')
  assert.equal(plans.length, 2)
  assert.deepEqual(current.bindings, bindings)
  assert.equal(current.bindings.outfit, undefined)
  for (const plan of plans) {
    assert.equal(plan.args.reference_roles, 'product')
    assert.deepEqual(imageInputs(plan), ['slot:product'])
    assert.match(plan.args.direction, /^Match this real-time reference interval.*If the product itself is a garment, the lead wears that exact garment.*first frame and unchanged across cuts.*Only the product defines the clothing on that area/)
    assert.doesNotMatch(plan.args.direction, /setting and wardrobe|specified outfit|Outfit:|wig|hairpiece/i)
  }
  assert.match(buildViralAgentPrompt(restored, minimax), /If the product itself is a garment/)
})

test('C44 anchors a strong scene cut at 5.533s and keeps two fast closing shots in one reference', () => {
  const cuts = [
    { start: 0, end: 5.533 },
    { start: 5.533, end: 6.533, transition_in: 'cut', boundary_score: .784 },
    { start: 6.533, end: 8, transition_in: 'cut', boundary_score: .55 },
  ]
  const form = originalTiming([0, 5.533, 6.533, 8])
  form.direction.shots = measuredViralShots(cuts, 8, true)
  const { graph, bindings } = compileViralVideo(form, minimax)
  const plans = graph.nodes.filter(n => n.tool === 'analyze_video')
  const renders = graph.nodes.filter(n => n.tool === 'generate_video')
  assert.deepEqual(renders.map(n => [n.args.reference_start, n.args.reference_end, n.args.duration, n.args.reference_video_seconds]),
    [[0, 5.533, 6, 5.533], [5.533, 8, 4, 2.467]])
  for (const [i, { args }] of plans.entries()) {
    assert.equal(args.reference_intent, 'shots')
    assert.equal(args.reference_start, renders[i].args.reference_start)
    assert.equal(args.reference_end, renders[i].args.reference_end)
  }
  assert.doesNotMatch(plans[0].args.direction, /Shot 2/)
  assert.match(plans[1].args.direction, /Shot 1 \[0-1s\].*\nShot 2 \[1-2.467s\]/)
  assert.deepEqual(graph.nodes.at(-1).args.viral_durations, [5.533, 2.467])
  const cost = estimateViralVideoCost(form, minimax, SAMPLE_MODELS)
  assert.equal(cost.videoUsd, .40)
  assert.equal(cost.analyzeUsd, .02)
  const restored = viralFormFromRun({ graph, meta: { viral_video: viralRunMeta(form, true) }, items: [{ inputs: bindings }] })
  restored.direction.shots = withReferenceCues(restored.direction.shots, cuts, true)
  assert.deepEqual(compileViralVideo(restored, minimax).graph, graph)

  // A weak match, a dissolve, an edited boundary, dialogue or excessive
  // provider padding must not incur the additional generation.
  for (const change of [{ boundary_score: .5 }, { transition_in: 'dissolve' }, { start: 5 }]) {
    const probe = [cuts[0], { ...cuts[1], ...change }, cuts[2]]
    form.direction.shots = withReferenceCues(form.direction.shots, probe, true)
    assert.deepEqual(compileViralVideo(form, minimax).graph.nodes.at(-1).args.viral_durations, [8])
  }
  form.direction.shots = measuredViralShots(cuts, 8, true)
  form.direction.shots[1].speech = 'A short line'
  assert.deepEqual(compileViralVideo(form, minimax).graph.nodes.at(-1).args.viral_durations, [8])
  const short = originalTiming([0, 2, 4])
  short.direction.shots[1].sourceCut = { start: 2, end: 4, transition_in: 'cut', boundary_score: 1 }
  assert.deepEqual(compileViralVideo(short, minimax).graph.nodes.at(-1).args.viral_durations, [4])
})

test('real time mode keeps every edit while grouping provider windows, billing and restoring the complete timeline', () => {
  const form = originalTiming([0, 9.4, 20.5, 26.467, 34.8])
  const model = SAMPLE_MODELS.find(m => m.code === BASE_FORM.model)
  const { graph, bindings } = compileViralVideo(form, model)
  assert.deepEqual(form.direction.shots.map(s => s.seconds), [9.4, 11.1, 5.967, 8.333])
  const renders = graph.nodes.filter(n => n.tool === 'generate_video')
  assert.deepEqual(renders.map(n => [n.args.reference_start, n.args.reference_end, n.args.duration]),
    [[0, 9.4, 10], [9.4, 20.5, 12], [20.5, 34.8, 15]])
  for (const render of renders) {
    const prompt = render.inputs.find(input => input.arg === 'prompt_in')
    assert.equal(prompt.pick, 'video_prompt')
    const plan = graph.nodes.find(n => 'node:' + n.ref === prompt.from)
    assert.equal(plan.args.reference_start, render.args.reference_start)
    assert.equal(plan.args.reference_end, render.args.reference_end)
    assert.match(plan.args.direction, /Quick pauses/)
  }
  assert.equal(bindings.transcript, undefined)
  assert.equal(graph.outputs.final, 'node:join')
  assert.deepEqual(graph.nodes.at(-1).args.viral_durations, [9.4, 11.1, 14.3])
  assert.deepEqual(graph.nodes.at(-1).inputs.map(i => [i.from, i.arg, i.pick]), renders.map(n => ['node:' + n.ref, 'clips', undefined]))
  assert.match(graph.nodes.find(n => n.ref === 'analyze3').args.direction, /Shot 2 \[5.967-14.3s\]/)
  const quote = estimateViralVideoCost(form, model, SAMPLE_MODELS)
  assert.equal(quote.analyzeUsd, .03)
  assert.equal(quote.videoUsd, 1.48)
  assert.equal(estimateViralVideoCost(form, SAMPLE_MODELS.find(m => m.billReferenceVideo), SAMPLE_MODELS).refVideoBilledSec, 37)
  const run = { graph, meta: { viral_video: viralRunMeta(form, true) }, items: [{ inputs: bindings }] }
  assert.equal(viralFormFromRun(run).duration, 34.8)
  assert.equal(viralFormFromRun(run).direction.customShots, false)
  assert.deepEqual(viralReviewPlan(run).map(s => s.seconds), [9.4, 11.1, 5.967, 8.333])
})

test('a fractional ending stays in the performance, not rounded or frozen at 15 seconds', () => {
  const form = originalTiming([0, 1.833, 4.083, 5.125, 12, 15.083])
  const model = SAMPLE_MODELS.find(m => m.code === BASE_FORM.model)
  form.direction.customShots = true
  form.refVideo.fps = 24
  form.direction.shots[2].speech = 'What?!'
  const { graph } = compileViralVideo(form, model)
  assert.equal(graph.nodes.at(-1).args.fps, 24)
  assert.deepEqual(graph.nodes.at(-1).args.viral_durations, [5.125, 9.958])
  assert.equal(graph.nodes.find(n => n.ref === 'video2').args.reference_end, 15.083)
  assert.equal(JSON.stringify(graph).split('What?!').length, 2)
  assert.match(viralDirectionError(form, SAMPLE_MODELS.find(m => m.id === 'google/veo-3.1')), /支持参考视频/)
  assert.match(viralDirectionError(originalTiming([0, 121]), model), /120/)
  assert.match(viralDirectionError({ ...form, duration: 15 }, model), /原片/)
  form.direction.shots[2].seconds = 0
  assert.match(viralDirectionError(form, model), /总和/)
})

test('one uninterrupted performance can exceed a single request without duplicating dialogue', () => {
  const model = SAMPLE_MODELS.find(m => m.code === BASE_FORM.model)
  for (const length of [2, 5.888, 15, 15.08, 16, 25.44, 34, 69, 119.999, 120]) {
    const form = originalTiming([0, length])
    form.direction.customShots = true
    form.direction.shots[0].speech = 'one two three four five six seven eight nine ten'
    const { graph } = compileViralVideo(form, model)
    const lengths = graph.nodes.at(-1).args.viral_durations
    assert.ok(lengths.length <= 8 && lengths.every(s => s <= 15 && s >= 2))
    assert.equal(lengths.reduce((n, s) => n + Math.round(s * 1000), 0), Math.round(length * 1000))
    const lines = graph.nodes.flatMap(n => [...(n.args.direction || '').matchAll(/Spoken words \(verbatim\): "([^"]+)"/g)].map(m => m[1]))
    assert.equal(lines.join(' '), form.direction.shots[0].speech)
  }
})

test('source timeline reserves at least 100 ms per remaining shot after a long manual edit', () => {
  for (const lengths of [[.1, 98.9], [7.9, .1], [.1, 10, .1]]) {
    const shots = lengths.map(seconds => ({ seconds }))
    const adjusted = fitSourceShots(shots, .1 * shots.length)
    assert.ok(adjusted.every(shot => shot.seconds === .1))
  }
})

test('off-camera replies retain their dialogue without sending an extra portrait into later reference clips', () => {
  const form = originalTiming([0, 1.833, 4.083, 5.125, 12, 15.083])
  form.direction.presenter = 'talent'
  form.talentId = 'lead'
  form.supportingTalentId = 'friend'
  form.direction.shots[3].speech = 'Turn around!'
  const model = SAMPLE_MODELS.find(m => m.code === BASE_FORM.model)
  const { graph } = compileViralVideo(form, model)
  for (const ref of ['analyze', 'video']) {
    const first = graph.nodes.find(n => n.ref === ref + '1')
    const next = graph.nodes.find(n => n.ref === ref + '2')
    assert.equal(first.args.reference_roles, 'product,presenter,supporting')
    assert.equal(next.args.reference_roles, 'product,presenter')
    assert.ok(first.inputs.some(i => i.from === 'node:supporting'))
    assert.ok(!next.inputs.some(i => i.from === 'node:supporting'))
  }
  const lines = graph.nodes.find(n => n.ref === 'analyze2').args.direction
  assert.match(lines, /Only the lead is visible/)
  assert.match(lines, /Turn around!/)
})

test('two long scripted shots cut on the requested frame, short exchanges stay together and all takes are priced', () => {
  const form = originalTiming([0, 1.833, 4.083, 5.125, 12, 15.083])
  form.refVideo.fps = 24
  const model = SAMPLE_MODELS.find(m => m.code === BASE_FORM.model)
  form.direction.shots.forEach((s, i) => { s.speech = 'Sentence ' + i })
  const { graph, bindings } = compileViralVideo(form, model)
  assert.deepEqual(graph.nodes.at(-1).args.viral_durations, [5.125, 6.875, 3.083])
  assert.deepEqual(graph.nodes.filter(n => n.tool === 'generate_video').map(n => n.args.duration), [6, 8, 4])
  assert.doesNotMatch(graph.nodes.find(n => n.ref === 'analyze2').args.direction, /Sentence 4/)
  assert.match(graph.nodes.find(n => n.ref === 'analyze3').args.direction, /Sentence 4/)
  const saved = viralFormFromRun({ graph, meta: { viral_video: viralRunMeta(form, true) }, items: [{ inputs: bindings }] })
  assert.equal(saved.refVideo.fps, 24)
  const many = originalTiming(Array.from({ length: 12 }, (_, i) => i * 5))
  many.direction.shots.forEach(s => { s.speech = 'Hi' })
  assert.ok(compileViralVideo(many, model).graph.nodes.at(-1).args.viral_durations.length <= 8)
})

test('C44 manual duration uses only the original-speed opening, with matching captions and quote', () => {
  const seedance = SAMPLE_MODELS.find(m => m.billReferenceVideo)
  const form = { ...BASE_FORM, refVideo: { ...BASE_FORM.refVideo, duration: 59.7 } }
  assert.equal(compileViralVideo(form, seedance).bindings.transcript, undefined)
  form.refVideo.transcriptCues = [
    { start: 1, end: 4, text: 'First line' }, { start: 8, end: 9, text: 'Second line' }, { start: 10, end: 11, text: 'Out of range' },
  ]
  for (const max of [6, 15]) {
    const model = { ...seedance, maxReferenceVideoSeconds: max }
    const { graph, bindings } = compileViralVideo(form, model)
    assert.equal(bindings.transcript[0].text, max === 6 ? 'First line' : 'First line\nSecond line')
    assert.equal(graph.nodes.at(-1).args.reference_video_seconds, Math.min(max, 10))
    assert.equal(estimateViralVideoCost(form, model, SAMPLE_MODELS).refVideoBilledSec, Math.min(max, 10))
  }
  assert.equal(compileViralVideo(form, veo).bindings.transcript[0].text, form.refVideo.transcript)
})

test('timed subtitles go only to their matching analysis nodes, including after restoring the run', () => {
  const form = originalTiming([0, 9.4, 20.5, 26.467, 34.8])
  form.refVideo.transcriptCues = [
    { start: 0, end: 1, text: 'Opening' }, { start: 9.3, end: 10, text: 'Demo' },
    { start: 20.5, end: 23, text: 'Closing' },
  ]
  const { graph, bindings } = compileViralVideo(form, minimax)
  assert.equal(bindings.transcript, undefined)
  for (const [i, text] of ['Opening', 'Demo', 'Closing'].entries()) {
    const plan = graph.nodes.find(n => n.ref === 'analyze' + (i + 1))
    const source = plan.inputs.find(s => s.arg === 'source_text')
    assert.equal(source.from, 'slot:transcript' + (i + 1))
    assert.equal(bindings[source.from.slice(5)][0].text, text)
  }
  const restored = viralFormFromRun({ graph, meta: { viral_video: viralRunMeta(form, true) }, items: [{ inputs: bindings }] })
  assert.deepEqual(compileViralVideo(restored, minimax).bindings, bindings)
})

test('fixed-duration canvas reruns reprice the opening after target, source and model changes', async t => {
  const { estimateOp } = await server.ssrLoadModule('/src/lib/cost.ts')
  const { useEngineStore } = await server.ssrLoadModule('/src/stores/engine.ts')
  const prior = useEngineStore.getState().models
  t.after(() => useEngineStore.setState({ models: prior }))
  const model = SAMPLE_MODELS.find(m => m.billReferenceVideo)
  useEngineStore.setState({ models: [model] })
  const form = { ...BASE_FORM, refVideo: { ...BASE_FORM.refVideo, duration: 34.8 }, duration: 5, model: model.code, resolution: '720p' }
  const { graph, bindings } = compileViralVideo(form, model)
  const board = buildBoardDoc({ graph }, { inputs: bindings, steps: [{ ref: 'analyze', status: 'done', text: 'Script' }] })
  const get = id => board.elements.find(el => el.id === id)
  const [plan, video] = board.elements.filter(el => el.kind === 'op')
  assert.equal(video.args.reference_source_seconds, 34.8)
  assert.equal(video.args.reference_video_seconds, 5)
  plan.args.duration = '15'
  video.args.duration = 15
  const [rerun] = buildOpRuns(video, get)
  assert.equal(rerun.error, undefined)
  assert.equal(rerun.args.reference_video_seconds, 15)
  assert.equal(estimateOp(video, get).usd, billableUsd(3))
  useEngineStore.setState({ models: [{ ...model, maxReferenceVideoSeconds: 8 }] })
  assert.equal(estimateOp(video, get).usd, billableUsd(2.3))
  board.elements.find(el => el.kind === 'video').duration = 6.3
  assert.equal(buildOpRuns(video, get)[0].args.reference_source_seconds, 6.3)
  assert.equal(estimateOp(video, get).usd, billableUsd(2.2))
  assert.equal(video.args.reference_source_seconds, 34.8)
  assert.equal(video.args.reference_video_seconds, 5)
  const old = structuredClone(graph)
  delete old.nodes.at(-1).args.reference_source_seconds
  const restored = buildBoardDoc({ graph: old, meta: { viral_video: viralRunMeta(form, true) } }, { inputs: bindings })
  assert.equal(restored.elements.find(el => el.kind === 'video').duration, 34.8)
})

test('model capacity covers two product angles and actual lead views without shifting the guest on canvas', () => {
  const form = { ...castForm, direction: { ...castForm.direction, productDetail: { url: '/detail.jpg', name: 'Detail' }, outfit: direction.outfit } }
  const model = { ...minimax, maxRefs: 9, referenceImageLimit: 9 }
  const { graph, bindings } = compileViralVideo(form, model)
  assert.equal(graph.nodes[0].args.max_views, 3)
  assert.equal(graph.nodes[1].args.max_views, 1)
  assert.equal(graph.nodes[2].args.reference_roles, 'product,product,scene,outfit,presenter,supporting')
  assert.equal(compileViralVideo(form, { ...model, referenceImageLimit: 7 }).graph.nodes[0].args.max_views, 2)
  assert.throws(() => compileViralVideo(form, { ...model, referenceImageLimit: 5 }), /超出模型上限/)
  const saved = { graph, items: [{ inputs: bindings }], meta: { viral_video: viralRunMeta(form, true) } }
  assert.equal(viralFormFromRun(saved).direction.productDetail.url, '/detail.jpg')
  const board = buildBoardDoc(saved, { inputs: bindings, steps: [
    { ref: 'supporting', status: 'done', outputs: [{ kind: 'image', url: '/guest.png' }] },
    { ref: 'talent', status: 'done', outputs: [{ kind: 'image', url: '/lead.png' }, { kind: 'image', url: '/original.png' }] },
    { ref: 'analyze', status: 'done', text: 'Script' },
  ] })
  const get = id => board.elements.find(el => el.id === id)
  for (const tool of ['analyze_video', 'generate_video']) {
    const [rerun] = buildOpRuns(board.elements.find(el => el.tool === tool), get)
    assert.equal(rerun.error, undefined)
    assert.equal(rerun.args.reference_roles, 'product,product,scene,outfit,presenter,presenter,supporting')
    assert.deepEqual(rerun.args.reference_images.slice(-3).map(id => get(id).url), ['/lead.png', '/original.png', '/guest.png'])
  }
})
