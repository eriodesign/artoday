import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createTestServer } from './testServer.mjs'

const server = await createTestServer()
const { normalizeModels, findModel, modelDisplay } = await server.ssrLoadModule('/src/lib/models.ts')

const model = { id: 'deepseek-flash', modality: 'text', vendor: 'DeepSeek' }
test('exact routes keep separate labels and prices independent of list order', () => {
  const entries = [
    { ...model, code: 'direct', channel: 'official', estimated_usd: 0.02 },
    { ...model, code: 'other', channel: 'ArgoLink', estimated_usd: 0.01 },
    { ...model, code: 'other-2', channel: 'ArgoLink', estimated_usd: 0.02 },
  ]
  for (const list of [entries, [...entries].reverse()]) {
    const options = normalizeModels(list)
    assert.equal(options.length, 3)
    assert.equal(findModel(options, 'direct').official, true)
    assert.equal(findModel(options, 'other').official, false)
    assert.equal(modelDisplay(findModel(options, 'other-2')), 'DeepSeek Flash · B')
    assert.equal(modelDisplay(undefined, 'argolink-text-flash'), '模型')
    assert.equal(modelDisplay(findModel(options, 'direct')), 'DeepSeek Flash')
    assert.equal(modelDisplay(findModel(options, 'other')), 'DeepSeek Flash · A')
    assert.equal(findModel(options, 'other').price, 0.01)
    assert.equal(findModel(options, 'other-2').price, 0.02)
  }
})

test('a brand or hidden upstream code cannot prove an official route', () => {
  const [hidden] = normalizeModels([{ ...model, code: model.id }])
  const [unknown] = normalizeModels([{ ...model, code: 'custom-deepseek' }])
  assert.equal(hidden.official, false)
  assert.equal(unknown.official, false)
})

test('legacy IDs keep automatic routing and text and vision selections remain distinct', () => {
  const entries = normalizeModels([
    { ...model, code: 'official-text', channel: 'official' },
    { ...model, code: 'official-vision', channel: 'official', modality: 'vision' },
  ])
  assert.match(modelDisplay(findModel(entries, 'official-text')), /Flash · 文本/)
  assert.match(modelDisplay(findModel(entries, 'official-vision')), /Flash · 识图/)
  assert.equal(findModel(entries, model.id).code, model.id)
  assert.equal(findModel(entries, model.id).official, false)
})

test('public names hide gateways before and after catalog load without changing routing', async () => {
  const { modelNameForCode, publicModelText } = await server.ssrLoadModule('/src/lib/models.ts')
  for (const [code, name] of [
    ['argolink-happywan', 'HappyWan'],
    ['WaveSpeed-video-kling40', 'Kling 4.0'],
    ['wavespeed-ai/flux-2-max/edit', 'FLUX 2 Max'],
    ['argolink-video-seedance-25-flash', 'Seedance 2.5 Flash'],
    ['ZhenZhen_video_minimax_h3_v2', 'MiniMax H3 V2'],
    ['ArgoLink Video HappyWan', 'HappyWan'],
    ['newgateway-video-happywan', 'HappyWan'],
    ['sx-wan-3', 'Wan 3'],
    ['fal.ai/happywan', 'HappyWan'],
    ['openrouter/deepseek/deepseek-flash', 'DeepSeek Flash'],
  ]) {
    const catalog = normalizeModels([{ code, id: code, channel: 'internal', modality: 'video' }])
    assert.equal(modelNameForCode([], code), name)
    assert.equal(modelNameForCode(catalog, code).split(' · ')[0], name)
    assert.equal(catalog[0].code, code)
    assert.equal(catalog[0].id, code)
  }
  assert.equal(publicModelText('WaveSpeed'), '模型')
  assert.equal(publicModelText('HappyWan · ArgoLink'), 'HappyWan')
  assert.equal(publicModelText('MiniMax H3 V2'), 'MiniMax H3 V2')
  assert.equal(modelNameForCode([], null), '')
})

test('model routing metadata stays out of progress, old error messages and accessible names', async () => {
  const { cleanError, publicStatusText } = await server.ssrLoadModule('/src/lib/brand.ts')
  for (const text of ['第 1 段 · WaveSpeed-video-wan-3', '调用 ArgoLink-HappyWan', 'ZhenZhen_video_minimax', '错误 · OpenRouter', '模型服务 · 贞贞工坊']) {
    for (const label of [cleanError(text), publicStatusText(text), modelDisplay({ label: text })]) {
      assert.doesNotMatch(label, /wavespeed|argolink|zhenzhen|openrouter|贞贞/i)
    }
  }
  assert.equal(publicStatusText('第 2 段 · 35%'), '第 2 段 · 35%')
})

test('prefixed model ids and new channel metadata keep distinct prices under public labels', () => {
  const channels = ['argolink', 'wavespeed', 'future-gateway']
  const list = normalizeModels(channels.map((channel, index) => ({
    id: channel + '-happywan', code: channel + '-video-happywan', channel, modality: 'video', estimated_usd: index + 1,
  })))
  for (const [i, channel] of channels.entries()) {
    const option = findModel(list, channel + '-video-happywan')
    assert.match(modelDisplay(option), /^HappyWan · [ABC]$/)
    assert.equal(option.price, i + 1)
  }
  assert.equal(new Set(list.map(m => modelDisplay(m))).size, 3)
})
