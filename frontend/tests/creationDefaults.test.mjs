import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { createTestServer } from './testServer.mjs'

const server = await createTestServer()
const { OP_BY_TOOL, OP_SPECS } = await server.ssrLoadModule('/src/lib/opNodes.ts')
const { resolveNode, modelPreferences, emptyDefaults } = await server.ssrLoadModule('/src/lib/creationDefaults.ts')
const spec = OP_BY_TOOL.generate_image

test('model and node defaults inherit independently without changing the node spec', () => {
  const settings = { personal: emptyDefaults(), platform: emptyDefaults() }
  const { personal, platform } = settings
  platform.models = { image: 'default', video: 'video' }
  platform.nodes.generate_image = { count: 2, raw: true, model: 'node' }
  assert.equal(resolveNode(spec, settings).model, 'node')
  personal.models.image = 'own'
  assert.equal(resolveNode(spec, settings).model, 'own')
  personal.nodes.generate_image = { raw: false, model: 'own-node' }
  assert.deepEqual(resolveNode(spec, settings), { count: 2, raw: false, model: 'own-node' })
  assert.equal(resolveNode(spec, settings, [], { image: 'once' }).model, 'once')
  assert.equal(resolveNode(spec, settings, [{ code: 'own', modality: 'image' }]).model, 'own')
  assert.equal(modelPreferences(settings).videoModels[0], 'video')
  assert.equal(spec.defaults.count, 1)
  assert.deepEqual(resolveNode(spec), {})
})

test('server allowlist matches editable controls and excludes content and assets', () => {
  const schema = JSON.parse(readFileSync('../backend/internal/handlers/node_defaults.json', 'utf8'))
  for (const spec of OP_SPECS) {
    const fields = spec.params.filter((p) => !['prompt', 'text', 'talent'].includes(p.type))
    assert.deepEqual(
      Object.keys(schema[spec.tool] ?? {}),
      fields.map((p) => p.key),
    )
    for (const p of fields) {
      assert.deepEqual(
        schema[spec.tool][p.key],
        p.options?.map((o) => o.value) ??
          (p.type === 'number' ? { min: p.min, max: p.max, step: p.step ?? 1 } : p.type),
      )
    }
  }
})

test('platform ID follows the personal route and keeps the node override', () => {
  const settings = { personal: emptyDefaults(), platform: emptyDefaults() }
  settings.platform.models.image = 'nano'
  settings.platform.nodes.generate_image = { model: 'flare' }
  const catalog = [{ modality: 'image', id: 'nano', code: 'user-nano' }, { modality: 'image', id: 'flare', code: 'user-flare' }]
  assert.deepEqual(modelPreferences(settings, catalog).imageModels, ['user-nano'])
  assert.equal(resolveNode(spec, settings, catalog, { image: 'user-nano' }).model, 'user-flare')
})

test('quote images, references and video seconds before rounding credits', async () => {
  const { quoteModel, costCredits } = await server.ssrLoadModule('/src/lib/models.ts')
  const { useAuthStore } = await server.ssrLoadModule('/src/stores/auth.ts')
  const image = { modality: 'image', price: 0.09, pricing: { image: { '2k': 0.015, '4k': 0.025 }, ref: 0.004 } }
  const video = { modality: 'video', price: 1, pricing: { second: { '720p': 0.196, '1080p': 0.483 } } }
  assert.equal(quoteModel(image, '4K', 5, 2), 0.033)
  assert.equal(costCredits(quoteModel(image)), 2)
  assert.equal(costCredits(quoteModel(video)), 98)
  assert.equal(quoteModel(video, '1080P', 10), 4.83)
  assert.equal(quoteModel({ modality: 'video', price: 0.49 }, '720p', 10), 0.49)
  assert.equal(costCredits(0.000001), 1)
  assert.equal(costCredits(0.188 * 5), 94)
  useAuthStore.setState({ user: { credits_per_usd: 125 } })
  assert.equal(costCredits(quoteModel(image)), 2)
})

test('storyboard keeps distinct planning and keyframe models', () => {
  const platform = emptyDefaults()
  platform.models = { text: 'planner', image: 'camera' }
  const args = resolveNode(OP_BY_TOOL.storyboard, { platform, personal: emptyDefaults() })
  assert.equal(args.model, 'camera')
  assert.equal(args.text_model, 'planner')
})

test('picker reports model brand, per-output tariff and account-specific credits', async () => {
  const { modelBrand, modelPriceLabel } = await server.ssrLoadModule('/src/lib/models.ts')
  const { useAuthStore } = await server.ssrLoadModule('/src/stores/auth.ts')
  const before = useAuthStore.getState().user
  try {
    useAuthStore.setState({ user: { credits_per_usd: 100 } })
    assert.equal(modelBrand('wavespeed-ai/flux-2-max/edit'), 'Black Forest Labs')
    assert.equal(modelBrand('glm-5.3-flash'), '智谱')
    assert.equal(modelBrand('kimi-k3.1-pro'), '月之暗面')
    assert.equal(modelBrand('x-ai/grok-imagine-image-v2.0/edit'), 'xAI')
    const m = { modality: 'image', pricing: { image: { '2k': 0.015, '4k': 0.04 }, ref: 0.002 } }
    assert.equal(modelPriceLabel(m, '2K', 5, 1), '2 积分 / 张')
    assert.equal(modelPriceLabel(m, '4K', 5, 3), '5 积分 / 张')
    assert.equal(modelPriceLabel({ modality: 'text', price: 0.02 }), '≈ 2 积分 / 次')
    assert.equal(modelPriceLabel({ modality: 'vision', price: 0 }), '待估价')
    assert.equal(modelPriceLabel({ modality: 'video', pricing: { second: { '720p': 0.2 } } }, '720p', 8), '160 积分 / 8 秒')
  } finally { useAuthStore.setState({ user: before }) }
})

test('historical run errors use the current engine name and keep step details', async () => {
  const { cleanError, ENGINE_NAME } = await server.ssrLoadModule('/src/lib/brand.ts')
  assert.equal(ENGINE_NAME, '模型服务')
  for (const name of ['星核引擎', '星河引擎', '算汐']) {
    assert.equal(cleanError(`第 1 张：${name}：此模型不支持请求的分辨率`), '第 1 张：模型服务：此模型不支持请求的分辨率')
  }
})

test('older rejected runs explain moderation instead of reporting an outage', async () => {
  const { cleanError, contentRejected } = await server.ssrLoadModule('/src/lib/brand.ts')
  const old = '去水印 · 第 1 张：模型服务暂时不可用（prompt or image unsafe）'
  assert.ok(contentRejected(old))
  assert.match(cleanError(old), /未通过内容审核/)
  assert.doesNotMatch(cleanError(old), /暂时不可用|unsafe/)
  assert.equal(contentRejected('模型服务暂时不可用（timeout）'), false)
})

test('credit display rounds charges and previews to whole magnitudes', async () => {
  const { wholeCredits, creditLabel } = await server.ssrLoadModule('/src/lib/credits.ts')
  assert.deepEqual([0, 0.000001, 2.8, 7, 7.0000000001, 10.5, -0.1, -4.5].map(wholeCredits), [0, 1, 3, 7, 7, 11, -1, -5])
  assert.equal(creditLabel(10001.2), '10,002')
  assert.equal(creditLabel(null), '—')
})

test('canvas pricing rounds each independently submitted job before summing the workflow', async () => {
  const { useEngineStore } = await server.ssrLoadModule('/src/stores/engine.ts')
  const { useAuthStore } = await server.ssrLoadModule('/src/stores/auth.ts')
  const { estimateFlow, estimateOp, costLabel } = await server.ssrLoadModule('/src/lib/cost.ts')
  const { marketDraft } = await server.ssrLoadModule('/src/lib/marketBoard.ts')
  const { costCredits, billableUsd } = await server.ssrLoadModule('/src/lib/models.ts')
  const previous = useEngineStore.getState().models
  const user = useAuthStore.getState().user
  const photo = key => ({ kind: 'image', url: '/storage/' + key + '.jpg' })
  try {
    useAuthStore.setState({ user: { credits_per_usd: 100 } })
    useEngineStore.setState({ models: [{ modality: 'image', id: 'test', code: 'test', isDefault: true, price: 0.0525 }] })
    const board = marketDraft('single', { editPreset: 'outfit', outfitMode: 'compare', prompt: '试穿' },
      { primary: [photo('person')], aux: [photo('first'), photo('second')] })
    const flow = estimateFlow(board.elements)
    assert.equal(costLabel(flow, ''), '12 积分')
    assert.equal(flow.calls, 2)
    const lookup = id => board.elements.find(el => el.id === id)
    const [a, b] = flow.toRun
    assert.equal(costCredits(estimateOp(a, lookup).usd), 6)
    const batch = { ...a, inputs: [...a.inputs, { ...a.inputs[0], elementId: b.inputs[1].elementId }] }
    assert.equal(costCredits(estimateOp(batch, lookup).usd), 12)
    const singleJob = { ...a, tool: 'generate_image', args: { model: 'test', count: 2 }, inputs: [] }
    assert.equal(costCredits(estimateOp(singleJob, lookup).usd), 11)
    useAuthStore.setState({ user: { credits_per_usd: 125 } })
    assert.equal(costLabel(estimateFlow(board.elements), ''), '14 积分')
    assert.ok(Number.isNaN(billableUsd(NaN)))
    assert.equal(billableUsd(0), 0)
  } finally {
    useAuthStore.setState({ user })
    useEngineStore.setState({ models: previous })
  }
})

test('image size follows the selected line, including 1K-only edits and unpriced legacy lines', async () => {
  const { imageCaps, marketResolutions } = await server.ssrLoadModule('/src/lib/modelCaps.ts')
  const model = { modality: 'image', id: 'gpt-image-2.6-economy', code: 'sx-gpt-image-2.6-economy',
    pricing: { image: { '1k': 0.006286 } } }
  assert.deepEqual(marketResolutions(model), ['1K'])
  assert.deepEqual(imageCaps({ ...model, pricing: {} }).resolutions, ['1K'])
  assert.deepEqual(marketResolutions(), ['2K', '4K'])
  assert.deepEqual(marketResolutions({ ...model, pricing: { image: { '4k': 1, '1k': 1, '2k': 1 } } }), ['2K', '4K'])
  assert.deepEqual(imageCaps({ ...model, pricing: { image: { '4k': 0, '2k': 1, '1k': 1 } } }).resolutions, ['1K', '2K'])
  const settings = { personal: emptyDefaults(), platform: emptyDefaults() }
  settings.personal.models.image = model.code
  settings.platform.nodes.edit_image = { resolution: '2K' }
  assert.equal(resolveNode(OP_BY_TOOL.edit_image, settings, [model]).resolution, '1K')
  assert.equal(resolveNode(spec, settings, [model]).resolution, '1K')
  assert.equal(settings.platform.nodes.edit_image.resolution, '2K')
})

test('automatic sizing survives model selection, restored forms and canvas defaults', async () => {
  const { marketResolutions, imageSizeOptions } = await server.ssrLoadModule('/src/lib/modelCaps.ts')
  const { cleanError } = await server.ssrLoadModule('/src/lib/brand.ts')
  for (const code of ['muse-image', 'sx-muse-image', 'anima-v1', 'sx-anima-v1']) {
    const model = { code, id: code, modality: 'image', pricing: {} }
    const settings = { personal: emptyDefaults(), platform: emptyDefaults() }
    settings.personal.models.image = code
    settings.platform.nodes.generate_image = { resolution: '4K' }
    assert.deepEqual(marketResolutions(undefined, code), ['auto'])
    assert.deepEqual(marketResolutions(model), ['auto'])
    assert.deepEqual(imageSizeOptions(model), ['auto'])
    assert.equal(resolveNode(spec, settings, [model]).resolution, 'auto')
    assert.equal(settings.platform.nodes.generate_image.resolution, '4K')
  }
  assert.deepEqual(marketResolutions({ code: 'another-muse-image', pricing: {} }), ['2K', '4K'])
  assert.equal(cleanError('算汐：此模型自动选择尺寸，请省略 resolution'), '该模型仅支持自动尺寸')
})

test('upstream audio, voice clone/design, dubbing and lipsync models classify, price and filter cleanly', async () => {
  const { normalizeModels, modelPriceLabel, quoteModel } = await server.ssrLoadModule('/src/lib/models.ts')
  const { supports, effectiveRoleModel, roles } = await server.ssrLoadModule('/src/lib/creationDefaults.ts')
  const { useAuthStore } = await server.ssrLoadModule('/src/stores/auth.ts')
  const { translateText } = await server.ssrLoadModule('/src/i18n/index.ts')
  const before = useAuthStore.getState().user
  try {
    useAuthStore.setState({ user: { credits_per_usd: 100 } })
    const raw = [
      { id: 'minimax/speech-2.8-turbo', code: 'minimax/speech-2.8-turbo', modality: 'audio', capabilities: ['speech', 'tts'], estimated_usd: 0.09, pricing: { unit: '1000_chars', per_1k_chars: 0.09 }, is_default: true },
      { id: 'minimax/speech-2.8-hd', code: 'minimax/speech-2.8-hd', modality: 'audio', capabilities: ['speech', 'tts'], estimated_usd: 0.15, pricing: { unit: '1000_chars', per_1k_chars: 0.15 } },
      { id: 'minimax/voice-clone', code: 'minimax/voice-clone', modality: 'audio', capabilities: ['voice_clone'], estimated_usd: 2.4, pricing: { unit: 'request' } },
      { id: 'minimax/voice-design', code: 'minimax/voice-design', modality: 'audio', capabilities: ['voice_design'], estimated_usd: 4.65, pricing: { unit: 'request' } },
      { id: 'elevenlabs/eleven-v4-turbo', code: 'elevenlabs/eleven-v4-turbo', modality: 'audio', capabilities: ['speech', 'tts'], estimated_usd: 0.06, pricing: { unit: '1000_chars', per_1k_chars: 0.06 } },
      { id: 'elevenlabs/eleven-v4', code: 'elevenlabs/eleven-v4', modality: 'audio', capabilities: ['speech', 'tts'], estimated_usd: 0.12, pricing: { unit: '1000_chars', per_1k_chars: 0.12 } },
      { id: 'elevenlabs/eleven-v3', code: 'elevenlabs/eleven-v3', modality: 'audio', capabilities: ['speech', 'tts'], estimated_usd: 0.3, pricing: { unit: '1000_chars', per_1k_chars: 0.3 } },
      { id: 'elevenlabs/dubbing-audio', code: 'elevenlabs/dubbing-audio', modality: 'audio', capabilities: ['audio_dubbing'], estimated_usd: 0.015, pricing: { unit: 'second', per_second: 0.015 } },
      { id: 'elevenlabs/dubbing', code: 'elevenlabs/dubbing', modality: 'video', capabilities: ['video_dubbing'], estimated_usd: 0.015, pricing: { unit: 'second', per_second: 0.015 } },
      { id: 'sync/lipsync-3', code: 'sync/lipsync-3', modality: 'video', capabilities: ['lipsync'], estimated_usd: 0.2025, pricing: { unit: 'second', per_second: 0.2025 } },
      { id: 'sync/lipsync-3/avatar', code: 'sync/lipsync-3/avatar', modality: 'video', capabilities: ['lipsync', 'lipsync_avatar'], estimated_usd: 0.2025, pricing: { unit: 'second', per_second: 0.2025 } },
      { id: 'sync/lipsync-2-pro', code: 'sync/lipsync-2-pro', modality: 'video', capabilities: ['lipsync'], estimated_usd: 0.1575, pricing: { unit: 'second', per_second: 0.1575 } },
      { id: 'kling-v2', code: 'kling-v2', modality: 'video', capabilities: ['t2v', 'i2v'], estimated_usd: 0.5, pricing: { second: { '720p': 0.1 } }, is_default: true },
    ]
    const catalog = normalizeModels(raw)
    const byId = (id) => catalog.find((m) => m.id === id)
    for (const r of ['speech', 'lipsync', 'voice_clone', 'voice_design', 'dubbing']) {
      assert.ok(r in roles, `role ${r} missing from creationDefaults.roles`)
    }
    assert.equal(byId('minimax/speech-2.8-turbo').brand, 'MiniMax')
    assert.equal(byId('minimax/speech-2.8-hd').label, 'Speech 2.8 HD')
    assert.equal(byId('elevenlabs/eleven-v4-turbo').brand, 'ElevenLabs')
    assert.equal(byId('elevenlabs/eleven-v4-turbo').label, 'Eleven V4 Turbo')
    assert.equal(byId('sync/lipsync-3/avatar').brand, 'Sync')
    assert.equal(byId('sync/lipsync-3/avatar').label, 'Lipsync 3 Avatar')
    assert.equal(byId('sync/lipsync-2-pro').label, 'Lipsync 2 Pro')

    // Pricing labels and unit translations
    assert.equal(modelPriceLabel(byId('minimax/speech-2.8-turbo')), '9 积分 / 千字')
    assert.equal(translateText(modelPriceLabel(byId('minimax/speech-2.8-turbo')), 'en'), '9 credits / 1k chars')
    assert.equal(modelPriceLabel(byId('sync/lipsync-3')), '21 积分 / 秒')
    assert.equal(translateText(modelPriceLabel(byId('sync/lipsync-3')), 'en'), '21 credits / s')
    assert.equal(quoteModel(byId('sync/lipsync-3'), '', 10), 2.025)
    assert.equal(modelPriceLabel(byId('minimax/voice-clone')), '240 积分 / 次')
    assert.equal(modelPriceLabel(byId('minimax/voice-design')), '465 积分 / 次')

    // Strict role separation: lipsync and video dubbing must NOT appear in regular video generation
    assert.deepEqual(catalog.filter((m) => supports(m, 'video')).map((m) => m.id), ['kling-v2'])
    assert.deepEqual(catalog.filter((m) => supports(m, 'text')).map((m) => m.id), [])
    assert.equal(catalog.filter((m) => supports(m, 'speech')).length, 5)
    assert.equal(catalog.filter((m) => supports(m, 'lipsync')).length, 3)
    assert.deepEqual(catalog.filter((m) => supports(m, 'voice_clone')).map((m) => m.id), ['minimax/voice-clone'])
    assert.deepEqual(catalog.filter((m) => supports(m, 'voice_design')).map((m) => m.id), ['minimax/voice-design'])
    assert.equal(catalog.filter((m) => supports(m, 'dubbing')).length, 2)

    // Personal -> Platform -> Engine defaults resolution
    const personal = { ...emptyDefaults(), models: { speech: 'elevenlabs/eleven-v4-turbo' } }
    const platform = { ...emptyDefaults(), models: { speech: 'minimax/speech-2.8-hd', lipsync: 'sync/lipsync-2-pro' } }
    assert.equal(effectiveRoleModel('speech', catalog, {}, personal, platform)?.id, 'elevenlabs/eleven-v4-turbo')
    assert.equal(effectiveRoleModel('speech', catalog, {}, emptyDefaults(), platform)?.id, 'minimax/speech-2.8-hd')
    assert.equal(effectiveRoleModel('speech', catalog, {}, emptyDefaults(), emptyDefaults())?.id, 'minimax/speech-2.8-turbo')
    assert.equal(effectiveRoleModel('lipsync', catalog, {}, emptyDefaults(), platform)?.id, 'sync/lipsync-2-pro')
    assert.equal(effectiveRoleModel('lipsync', catalog, { lipsync: 'sync/lipsync-3' }, emptyDefaults(), emptyDefaults())?.id, 'sync/lipsync-3')
  } finally { useAuthStore.setState({ user: before }) }
})

test('a text-only video is priced as the model the backend switches to', async () => {
  const { textVideoModel } = await server.ssrLoadModule('/src/lib/cost.ts')
  const models = [
    { code: 'wavespeed-video-wan26-flash', id: 'alibaba/wan-2.6/image-to-video-flash', modality: 'video', isDefault: true, capabilities: ['i2v', 'video_gen'] },
    { code: 'argolink-video-kling-40', id: 'kling-4.0', modality: 'video', capabilities: ['t2v', 'i2v', 'video_gen'] },
    { code: 'argolink-video-wan-3', id: 'wan-3', modality: 'video', capabilities: ['t2v', 'i2v', 'video_gen'] },
  ]
  assert.equal(textVideoModel(models, 'wavespeed-video-wan26-flash'), 'argolink-video-wan-3')
  assert.equal(textVideoModel(models, 'argolink-video-kling-40'), 'argolink-video-kling-40')
})
