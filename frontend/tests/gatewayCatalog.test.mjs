import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createTestServer } from './testServer.mjs'

const server = await createTestServer()
const { normalizeModels, pickDefaultAgentModel } = await server.ssrLoadModule('/src/lib/models.ts')
const { imageCaps, videoCaps } = await server.ssrLoadModule('/src/lib/modelCaps.ts')
const { textVideoModel } = await server.ssrLoadModule('/src/lib/cost.ts')

// Rows as the built-in gateway publishes them (capabilities already mapped by the backend).
const models = normalizeModels([
  { id: 'gemini-2.5-flash', code: 'gemini-flash', modality: 'text', vendor: 'google', family: 'gemini', roles: ['agent', 'text_default'], capabilities: ['llm_chat', 'tools', 'vision'] },
  { id: 'gpt-5-mini', code: 'openai-chat', modality: 'text', vendor: 'openai', family: 'gpt', capabilities: ['llm_chat', 'tools'] },
  { id: 'gemini-3-pro-image-preview', code: 'gemini-pro-image', modality: 'image', family: 'nano-banana-pro', roles: ['edit'],
    capabilities: ['image_gen', 't2i', 'i2i', 'edit'], max_refs: 14, aspect_ratios: ['1:1', '9:16'], resolutions: ['1k', '4k'] },
  { id: 'fal-ai/kling-video/v2.1/standard/image-to-video', code: 'fal-kling-i2v', modality: 'video', family: 'kling', capabilities: ['video_gen', 'i2v'], durations: [5, 10], resolutions: ['720p'] },
  { id: 'fal-ai/kling-video/v2.1/master/text-to-video', code: 'fal-kling-t2v', modality: 'video', family: 'kling', capabilities: ['video_gen', 't2v'], durations: [5, 10] },
  { id: 'veo-3.1-fast-generate-preview', code: 'gemini-veo', modality: 'video', family: 'veo', capabilities: ['video_gen', 't2v', 'i2v', 'first_last_frame'] },
])
const byCode = Object.fromEntries(models.map((m) => [m.code, m]))

test('the agent role picks the planner', () => {
  assert.equal(pickDefaultAgentModel(models), 'gemini-flash')
  assert.equal(pickDefaultAgentModel(models.filter((m) => m.code !== 'gemini-flash')), 'openai-chat')
})

test('declared image options are authoritative', () => {
  const caps = imageCaps(byCode['gemini-pro-image'])
  assert.deepEqual(caps.aspects, ['1:1', '9:16'])
  assert.deepEqual(caps.resolutions, ['1K', '4K'])
  assert.equal(caps.maxRefs, 14)
})

test('video flags follow capabilities, options follow the catalog', () => {
  assert.equal(byCode['fal-kling-i2v'].requiresImage, true)
  assert.equal(byCode['fal-kling-t2v'].requiresImage, false)
  assert.equal(byCode['gemini-veo'].endFrame, true)
  assert.equal(byCode['fal-kling-i2v'].endFrame, false)
  assert.deepEqual(videoCaps(byCode['fal-kling-i2v']).durations, [5, 10])
  assert.deepEqual(videoCaps(byCode['fal-kling-i2v']).resolutions, ['720p'])
})

test('text-to-video falls back within the catalog family', () => {
  assert.equal(textVideoModel(models, 'fal-kling-i2v'), 'fal-kling-t2v')
  assert.equal(textVideoModel(models, 'gemini-veo'), 'gemini-veo')
})


test('demo labels do not expose internal route names', async () => {
  const { publicModelText, modelNameForCode } = await server.ssrLoadModule('/src/lib/models.ts')
  assert.equal(publicModelText('mock-image'), 'Demo Image')
  assert.equal(publicModelText('Mock Video'), 'Demo Video')
  const catalog = normalizeModels([{ code: 'mock-image', id: 'mock-image', modality: 'image' }])
  assert.equal(modelNameForCode(catalog, 'mock-image'), 'Demo Image')
  assert.equal(catalog[0].code, 'mock-image')
})
