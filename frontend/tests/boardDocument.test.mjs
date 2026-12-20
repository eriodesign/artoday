import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createTestServer } from './testServer.mjs'

const server = await createTestServer()
const { useBoardStore: board } = await server.ssrLoadModule('/src/stores/board.ts')
const { default: http } = await server.ssrLoadModule('/src/lib/http.ts')
const { newEpisode } = await server.ssrLoadModule('/src/lib/episode.ts')
const { CanvasFormatError, repairBoardGraph } = await server.ssrLoadModule('/src/lib/boardDocument.ts')
const state = board.getState
const box = { x: 10, y: 100, w: 300, h: 330, createdAt: 42 }
const source = { ...box, id: 'source', kind: 'image', url: '/storage/example.jpg', label: '图8' }
const clip = { ...box, id: 'clip', kind: 'video', url: '/storage/example.mp4' }
const op = {
  ...box, id: 'render', kind: 'op', tool: 'generate_video', status: 'success',
  inputs: [{ port: 'first', elementId: 'source' }], outputIds: ['clip'], pick: 'clip', args: {},
}

function fixture(raw, role) {
  const writes = []
  http.get = async url => url.endsWith('/canvas')
    ? { id: 'canvas', revision: 'original', canvas_json: raw }
    : { name: 'test', team_role: role }
  http.post = async (url, body) => {
    writes.push({ url, body })
    return { revision: 'saved' }
  }
  return writes
}

test('elements-only film opens without writing, repair keeps original nodes and guards the revision', async () => {
  const plan = newEpisode('zh')
  plan.scenes[0].nodes = ['render']
  plan.scenes[0].approved = ['clip']
  const film = { ...box, id: 'film', kind: 'film', plan }
  const raw = { elements: [source, op, clip, film] }
  const original = structuredClone(raw)
  const writes = fixture(raw)
  await state().load('movie')
  assert.deepEqual(state().elements, raw.elements)
  assert.equal(state().seq.image, 8)
  state().updateElement(op.id, { h: 75 }, { derived: true })
  await state().save()
  assert.equal(writes.length, 0)
  assert.equal(state().dirty, false)
  await state().save({ repairFormat: true })
  assert.equal(writes.length, 1)
  const { url, body } = writes[0]
  assert.equal(url, '/projects/movie/canvas/save')
  assert.equal(body.canvas_id, 'canvas')
  assert.equal(body.base_revision, 'original')
  assert.equal(body.canvas_json.schema, 'creator.board')
  assert.equal(body.canvas_json.version, 1)
  assert.deepEqual(body.canvas_json.elements, original.elements)
  assert.deepEqual(raw, original)
  assert.equal(state().formatRepair, null)
  assert.equal(state().savedRevision(), 'saved')
  const again = fixture(body.canvas_json)
  await state().load('movie')
  assert.equal(state().formatRepair, null)
  await state().save({ repairFormat: true })
  assert.deepEqual(again, [])
})

test('old talent IDs do not trigger a background save before the format repair', async () => {
  const raw = { elements: [{ ...source, meta: { talent: { id: 123 } } }] }
  const writes = fixture(raw)
  await state().load('legacy-talent')
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(state().dirty, false)
  assert.equal(state().elements[0].meta.talent.id, 123)
  await state().save()
  assert.deepEqual(writes, [])
})

test('an edit wins over the initial format repair and is saved by the usual path', async () => {
  const writes = fixture({ elements: [source] })
  await state().load('edit')
  state().updateElement('source', { y: 505 })
  await state().save()
  assert.equal(writes[0].body.canvas_json.elements[0].y, 505)
  assert.equal(writes[0].body.canvas_json.schema, 'creator.board')
  assert.equal(state().formatRepair, null)
})

test('a failed repair leaves a clean document retryable without an automatic write', async () => {
  fixture({ elements: [source] })
  await state().load('repair')
  let attempts = 0
  http.post = async () => { attempts++; throw Error('offline') }
  await assert.rejects(state().save({ repairFormat: true }), /offline/)
  assert.equal(state().dirty, false)
  assert.ok(state().formatRepair)
  await state().save()
  assert.equal(attempts, 1)
  http.post = async () => { throw Error('canvas_conflict') }
  await assert.rejects(state().save({ repairFormat: true }), /canvas_conflict/)
  assert.equal(state().conflict, true)
  assert.deepEqual(state().elements, [source])
})

test('viewers can read the legacy document but cannot repair it', async () => {
  const writes = fixture({ elements: [source] }, 'viewer')
  await state().load('view')
  assert.equal(state().formatRepair, null)
  assert.deepEqual(state().elements, [source])
  await state().save({ repairFormat: true })
  assert.deepEqual(writes, [])
})

test('unknown envelopes, future versions and corrupted legacy nodes stay protected', async () => {
  for (const raw of [
    { elements: [source], layers: [] }, { elements: [op], schema: 'other' },
    { elements: [source], version: 2 }, { schema: 'creator.board', version: 2, elements: [source] },
    { elements: [null] }, { elements: [source, source] }, { elements: [{ ...source, w: 0 }] },
    { elements: [{ ...box, id: 'f', kind: 'film', plan: {} }] }, { elements: [{ ...op, inputs: [{}] }] },
    { elements: [source, { ...box, id: 'unknown', kind: 'other' }] }, { elements: [] }, [],
  ]) {
    const writes = fixture(raw)
    await assert.rejects(state().load('invalid'), err => err instanceof CanvasFormatError &&
      err.ownerCanvasId === 'canvas' && err.raw === raw)
    assert.equal(state().projectId, null)
    assert.equal(state().formatRepair, null)
    await state().save({ repairFormat: true })
    assert.deepEqual(writes, [])
  }
})

const edit = (id, inputs, extra = {}) => ({ ...box, id, kind: 'op', tool: 'edit_image', status: 'success', args: {}, inputs, outputIds: [], ...extra })

test('a clean graph keeps its identity, dangling links are dropped without touching content', () => {
  const clean = [source, op, clip]
  assert.equal(repairBoardGraph(clean), clean)

  const up = edit('up', [{ port: 'image', elementId: 'source' }], { outputIds: ['clip'] })
  const broken = edit('broken', [
    { port: 'image', elementId: 'gone' },
    { port: 'refs', elementId: '', fromOp: 'missing-op' },
    { port: 'refs', elementId: 'lost-output', fromOp: 'up' },
  ], {
    outputIds: ['clip', 'gone-output'], pick: 'gone-output', lastRun: ['gone-output', 'clip'],
    needs: [{ port: 'refs', label: '服装图', internal: ['missing-op', 'up'] }],
  })
  const group = { ...box, id: 'group', kind: 'frame', title: '编组', memberIds: ['source', 'nope', 'group'] }
  const fixed = repairBoardGraph([source, clip, up, broken, group, source])
  assert.deepEqual(fixed.map(el => el.id), ['source', 'clip', 'up', 'broken', 'group'], 'duplicate ids keep the first')
  assert.equal(fixed[0], source)
  assert.equal(fixed[2], up, 'untouched nodes keep their identity')
  const repaired = fixed[3]
  assert.deepEqual(repaired.inputs, [{ port: 'refs', elementId: '', fromOp: 'up' }])
  assert.deepEqual(repaired.outputIds, ['clip'])
  assert.equal(repaired.pick, undefined)
  assert.deepEqual(repaired.lastRun, ['clip'])
  assert.deepEqual(repaired.needs[0].internal, ['up'])
  assert.deepEqual(fixed[4].memberIds, ['source'])
})

test('an upstream cycle loses only the closing link', () => {
  const a = edit('a', [{ port: 'image', elementId: 'source' }, { port: 'refs', elementId: '', fromOp: 'b' }])
  const b = edit('b', [{ port: 'image', elementId: '', fromOp: 'a' }])
  const fixed = repairBoardGraph([source, a, b])
  const links = fixed.flatMap(el => el.kind === 'op' ? el.inputs.filter(i => i.fromOp).map(i => el.id + '<' + i.fromOp) : [])
  assert.equal(links.length, 1)
})

test('opening a board with dangling links repairs memory only and never saves', async () => {
  const dangling = { ...op, inputs: [...op.inputs, { port: 'last', elementId: 'deleted' }], outputIds: ['clip', 'deleted-clip'] }
  const raw = { schema: 'creator.board', version: 1, elements: [source, dangling, clip] }
  const writes = fixture(raw)
  await state().load('dangling')
  const loaded = state().get('render')
  assert.deepEqual(loaded.inputs, op.inputs)
  assert.deepEqual(loaded.outputIds, ['clip'])
  assert.equal(state().dirty, false)
  await state().save()
  assert.deepEqual(writes, [])
})

test('deleting a former output also clears a stale pick and last batch', () => {
  board.setState({ elements: [source, clip, { ...op, outputIds: [], pick: 'clip', lastRun: ['clip'] }] })
  state().removeElements(['clip'])
  const after = state().get('render')
  assert.equal(after.pick, undefined)
  assert.deepEqual(after.lastRun, [])
})
