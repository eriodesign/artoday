import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { catalogSnapshot, marketContract } from '../scripts/sync-market-catalog.mjs'

test('Go embeds the current market contract without UI copy or generation prompts', () => {
  const file = new URL('../../backend/internal/flowrun/market_catalog.json', import.meta.url)
  const snapshot = catalogSnapshot()
  assert.equal(readFileSync(file, 'utf8'), snapshot, 'Run node frontend/scripts/sync-market-catalog.mjs')
  assert.doesNotMatch(snapshot, /"(instruction|guide|guidance|label|prompt|title|d)":/)
})

test('the server contract derives options and text checks for a new image editor', () => {
  const spec = {
    id: 'new_editor', imageEdit: { mode: 'edit' }, ratios: ['auto'], counts: '=原图数',
    assets: [{ zone: 'primary', required: true, max: 6 }],
    fields: [
      { n: 'palette', o: ['day', 'night'], d: 'night' },
      { n: 'accent', t: 'string', format: 'hex' },
      { n: 'caption', t: 'string', label: '印刷文字', required: true, literal: true },
    ],
  }
  const result = JSON.parse(JSON.stringify(marketContract(spec)))
  assert.deepEqual(result.limits, { primary: 6 })
  assert.deepEqual(result.enums, { palette: ['day', 'night'] })
  assert.deepEqual(result.textFields, [
    { name: 'accent', hex: true }, { name: 'caption', required: true, printedPrefix: '印刷文字：' },
  ])
  assert.throws(() => marketContract({ ...spec, renderer: 'story' }), /edit mode/)
  assert.throws(() => marketContract({ ...spec, counts: [99] }), /counts/)
  assert.throws(() => marketContract({ ...spec, assets: [...spec.assets, ...spec.assets] }), /per-image/)
  spec.fields[0].d = 'missing'
  assert.throws(() => marketContract(spec), /enum/)
})
