import test from 'node:test'
import assert from 'node:assert/strict'
import { createTestServer } from './testServer.mjs'

const vite = await createTestServer()
const { imageRoute, mediaPrice } = await vite.ssrLoadModule('/src/lib/mediaRouting.ts')
const { defaults, formSpecs, imageEditArgs } = await vite.ssrLoadModule('/src/lib/marketKit.ts')
for (const [app, route] of [['remove_watermark', 'watermark'], ['batch_upscale', 'upscale'], ['batch_cutout', 'cutout']]) {
  test(app + ' resolves correctly on existing and new boards', () => {
    const spec = formSpecs.get(app)
    const args = imageEditArgs(spec, defaults(spec))
    assert.equal(imageRoute(args), route)
    assert.equal(imageRoute({ ...args, model: 'manual' }), undefined)
    assert.equal(imageRoute({ ...args, custom_instruction: true }), undefined)
    assert.equal(imageRoute({ ...args, market_fields: { notes: 'custom' } }), undefined)
    assert.equal(imageRoute({ ...args, market_app: 'single' }), undefined)
  })
}
test('specialized estimate uses server unit price including credit multiplier', () => {
  const tools = [{ id: 'watermark', available: true, resolution: '', unit_prices: [{ resolution: '', garments: 0, usd: .11 }] }]
  assert.equal(mediaPrice(tools, 'watermark', { resolution: '2K' }), .11)
  assert.equal(mediaPrice([], 'watermark', {}), undefined)
})
