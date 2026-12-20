import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createTestServer } from './testServer.mjs'

const server = await createTestServer()
const { talentApps, talentForm, talentZoneValues, hasModelZone, splitTalentInputs } = await server.ssrLoadModule('/src/lib/talentApps.ts')

const view = (view, extra = {}) => ({ id: view, kind: 'image', status: 'approved', url: '/storage/private/talents/x/' + view + '.png', width: 900, height: 1200, view, is_canonical: view === 'front', ...extra })
const amara = { id: 'Tal3nt0Aa', name: 'Amara', source: 'ai', assets: ['front', '3q_left', 'full_body', 'back', 'smile'].map((v) => view(v)) }
const shen = { id: 'Ab3Cd4Ef5', name: '沈夏', source: 'real', assets: [view('source_photo')] }

test('every app that takes a person is listed once, starting with the set swap', () => {
  const apps = talentApps()
  const keys = apps.map((a) => a.key)
  assert.equal(keys[0], 'set-model-swap')
  assert.equal(new Set(keys).size, keys.length)
  for (const id of ['product_main', 'garment_visual', 'garment_detail', 'extreme_detail', 'buyer_show', 'story_frames', 'wig_tryon']) {
    assert.ok(keys.includes(id), id)
    assert.ok(hasModelZone(id))
  }
  assert.deepEqual(apps.filter((a) => a.kind === 'photo').map((a) => a.to), ['/apps/edit/outfit', '/apps/edit/pose', '/apps/edit/batch-replace-clothing'])
  assert.equal(hasModelZone('product_poster'), false)
})

test('model zones get the identity pack; the wig try-on only the confirmed front', () => {
  const apps = Object.fromEntries(talentApps().map((a) => [a.key, a]))
  const main = talentForm(apps.product_main, amara)
  assert.equal(main.recipeId, 'product_main')
  assert.deepEqual(main.values.model.map((v) => v.view), ['front', '3q_left', 'full_body'])
  assert.ok(main.values.model.every((v) => v.group === 'talent:Tal3nt0Aa' && v.talent_id === 'Tal3nt0Aa'))
  assert.deepEqual(talentForm(apps.wig_tryon, amara).values.model.map((v) => v.view), ['front'])
  // Use original photos for a real person's identity pack when needed. Disable wig try-on until a front view is approved.
  assert.deepEqual(talentZoneValues('buyer_show', shen).model.map((v) => v.view), ['source_photo'])
  assert.equal(talentForm(apps.wig_tryon, shen), null)
  assert.equal(talentForm(apps['set-model-swap'], amara), null)
})

test('photo edits get one view: try-on prefers full body, pose the front, real talents fall back to the original photo', () => {
  const apps = Object.fromEntries(talentApps().map((a) => [a.key, a]))
  const outfit = talentForm(apps.outfit, amara)
  assert.equal(outfit.recipeId, 'single')
  assert.deepEqual(outfit.values.primary.map((v) => v.view), ['full_body'])
  assert.deepEqual(talentForm(apps.pose, amara).values.primary.map((v) => v.view), ['front'])
  assert.deepEqual(talentForm(apps['batch-replace-clothing'], shen).values.primary.map((v) => v.view), ['source_photo'])
  assert.equal(talentForm(apps.outfit, { ...amara, assets: [view('back')] }), null)
})

test('views placed from the library go to the model zone when an app opens from the canvas', () => {
  const v = (id, view) => ({ kind: 'image', url: id + view, talent_id: id, group: 'talent:' + id, view })
  const product = { kind: 'image', url: 'jacket.jpg' }
  const selection = [v('a', 'front'), product, v('b', 'front'), v('a', '3q_left'), v('a', 'full_body'), v('a', 'smile'), v('c', 'front')]
  // Product hero images accept up to two people with three views each in input order. Keep product inputs unchanged.
  const main = splitTalentInputs('product_main', selection)
  assert.deepEqual(main.people.map((x) => x.url), ['afront', 'a3q_left', 'afull_body', 'bfront'])
  assert.deepEqual(main.rest, [product])
  assert.deepEqual(splitTalentInputs('buyer_show', selection).people.map((x) => x.talent_id), ['a', 'a', 'a'])
  // Leave apps without a talent slot unchanged.
  assert.deepEqual(splitTalentInputs('product_poster', selection), { people: [], rest: selection })
})
