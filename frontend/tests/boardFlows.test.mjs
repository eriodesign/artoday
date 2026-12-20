import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createTestServer } from './testServer.mjs'

const server = await createTestServer()
const { useBoardStore: board } = await server.ssrLoadModule('/src/stores/board.ts')
const { boardFlows, flowRowLayout } = await server.ssrLoadModule('/src/lib/boardFlows.ts')
const { captureSelection, duplicateSelection, writeBoardClipboard, pasteBoardClipboard } =
  await server.ssrLoadModule('/src/lib/boardClipboard.ts')
const { isStale } = await server.ssrLoadModule('/src/lib/opNodes.ts')
const state = board.getState
const shape = { x: 40, y: 25, w: 150, h: 200, createdAt: 1 }
const image = (id, x = 40) => ({ ...shape, x, id, kind: 'image', url: '/' + id + '.webp', name: id })
const op = (id, input, output, more = {}) => ({
  ...shape, id, x: 300, kind: 'op', tool: 'edit_image', args: { mode: 'model_swap' },
  status: output ? 'success' : 'idle', outputIds: output ? [output] : [],
  inputs: [{ port: 'refs', elementId: 'model' }, { port: 'image', elementId: input }], ...more,
})
function setup(elements, selectedIds = []) {
  board.setState({ elements, selectedIds, past: [], future: [], seq: { image: 10, video: 0, text: 0 },
    projectId: 'A', session: 5, viewCenter: { x: 700, y: 350 } })
}
function transfer() {
  const values = new Map()
  return { getData: k => values.get(k) || '', setData: (k, v) => values.set(k, v) }
}

test('120 separate two-step product flows share a model, including direct and pinned edges', () => {
  const elements = [image('model')]
  for (let n = 0; n < 120; n++) {
    const product = 'SKU-' + n
    const swap = op('swap' + n, product, 'inter' + n)
    const retouch = op('retouch' + n, 'inter' + n, 'result' + n)
    if (n % 2) retouch.inputs[1].fromOp = swap.id
    elements.push(image(product), swap, image('inter' + n), retouch, image('result' + n))
  }
  const before = structuredClone(elements)
  const flows = boardFlows(elements)
  assert.equal(flows.length, 120)
  for (const [n, flow] of flows.entries()) {
    assert.deepEqual([...flow.shared], ['model'])
    assert.equal(flow.source.name, 'SKU-' + n)
    assert.equal(flow.result.id, 'result' + n)
    assert.equal(flow.status, 'success')
    assert.equal(flow.completed, 2)
    assert.equal(flow.ids.size, 6)
    assert.equal(flow.search.includes(('SKU-' + n).toLowerCase()), true)
  }
  assert.deepEqual(elements, before)
})

test('live reference producers and pending frames do not join unrelated products', () => {
  const first = op('first', 'a', null, { status: 'running' })
  const second = op('second', 'b', null, { status: 'error' })
  first.inputs[0].fromOp = 'source'
  const flows = boardFlows([image('raw'), op('source', 'raw', 'model', {
    inputs: [{ port: 'image', elementId: 'raw' }],
  }), image('model'), image('a'), image('b'), first, second,
  { ...shape, kind: 'pending', id: 'preview', opId: 'first', status: 'running' }])
  assert.deepEqual(flows.map(f => f.status), ['success', 'running', 'error'])
  assert.equal(flows[1].ids.has('preview'), true)
  assert.equal(flows[2].ids.has('preview'), false)
  assert.equal(flows[1].source.id, 'a')
  assert.equal(flows[2].source.id, 'b')
})

test('selected outputs, waiting for confirmation, changed arguments, and cycles', () => {
  const swap = op('swap', 'a', 'v1', { outputIds: ['v1', 'v2'], pick: 'v1' })
  const list = [image('a'), swap, image('v1'), image('v2')]
  assert.equal(boardFlows(list)[0].result.id, 'v1')
  swap.awaiting = true
  assert.equal(boardFlows(list)[0].status, 'awaiting')
  swap.awaiting = false
  swap.runSig = 'outdated'
  assert.equal(boardFlows(list)[0].status, 'idle')
  const cycle = [op('a', 'r2', 'r1'), op('b', 'r1', 'r2'), image('r1'), image('r2')]
  assert.equal(boardFlows(cycle).length, 1)
})

test('duplicating a group maps all links, keeps its external reference, and takes one undo', () => {
  const frame = { ...shape, id: 'group', kind: 'frame', memberIds: ['a', 'one', 'b', 'two', 'c'], reviews: [{}] }
  const one = op('one', 'a', 'b', { pick: 'b', lastRun: ['b'], costUsd: 1 })
  const two = op('two', 'b', 'c', { needs: [{ port: 'image', internal: ['one'] }] })
  two.inputs[1].fromOp = 'one'
  const output = { ...image('c', 700), meta: { op: 'edit', sourceIds: ['a', 'b', 'model'], costUsd: 2 } }
  const original = [image('model'), image('a'), one, image('b', 500), two, output, frame]
  setup(original)
  const originalData = structuredClone(original)
  const ids = duplicateSelection(['group'], { x: 70, y: -20 })
  const [a, o1, b, o2, c, group] = state().elements.slice(original.length)
  assert.deepEqual(ids, [group.id])
  assert.deepEqual(group.memberIds, [a.id, o1.id, b.id, o2.id, c.id])
  assert.equal(group.reviews, undefined)
  assert.equal(a.x, 110)
  assert.equal(a.y, 5)
  assert.deepEqual(o1.inputs.map(i => i.elementId), ['model', a.id])
  assert.deepEqual(o1.outputIds, [b.id])
  assert.equal(o1.pick, b.id)
  assert.deepEqual(o1.lastRun, [b.id])
  assert.equal(o1.costUsd, undefined)
  assert.equal(o2.inputs[1].fromOp, o1.id)
  assert.equal(o2.inputs[1].elementId, b.id)
  assert.deepEqual(o2.needs[0].internal, [o1.id])
  assert.deepEqual(c.meta.sourceIds, [a.id, b.id, 'model'])
  assert.equal(c.meta.costUsd, undefined)
  assert.equal(isStale(o2, state().get), false)
  assert.equal(boardFlows(state().elements).length, 2)
  assert.equal(new Set([a.label, b.label, c.label]).size, 3)
  assert.equal(state().past.length, 1)
  state().undo()
  assert.deepEqual(state().elements, originalData)
  state().redo()
  assert.equal(state().elements.length, original.length + 6)
})

test('cut then move reconnects only unchanged neighbors, repeat paste creates new ids', () => {
  const clip = transfer()
  const original = [image('a'), image('model'), op('one', 'a', 'b'), image('b')]
  setup(original, ['a'])
  assert.equal(writeBoardClipboard(clip, true), true)
  assert.equal(state().get('a'), undefined)
  assert.equal(state().get('one').inputs.length, 1)
  assert.equal(pasteBoardClipboard(transfer(), true), false)
  assert.equal(pasteBoardClipboard(clip, true), true)
  assert.deepEqual(state().get('one').inputs, original[2].inputs)
  assert.equal(state().get('a').x, 40)
  assert.equal(pasteBoardClipboard(clip, false), true)
  assert.notEqual(state().selectedIds[0], 'a')
  assert.notEqual(state().get(state().selectedIds[0]).x, 40)
  setup(original, ['a'])
  writeBoardClipboard(clip, true)
  state().updateElement('one', { name: 'changed' })
  pasteBoardClipboard(clip, false)
  assert.equal(state().get('one').name, 'changed')
  assert.equal(state().get('one').inputs.length, 1)
})

test('active jobs and locked layers cannot be cut or duplicated as live jobs', () => {
  const job = op('run', 'input', null, { status: 'running', nodeJob: { id: 'server' }, progress: 0.5 })
  const pending = { ...shape, kind: 'pending', id: 'tmp', opId: 'run' }
  const elements = [image('input'), job, pending, { ...shape, kind: 'frame', id: 'locked', locked: true, memberIds: ['input'] }]
  setup(elements)
  assert.equal(captureSelection(elements, ['input'], true), undefined)
  assert.equal(captureSelection(elements, ['run'], true), undefined)
  const ids = duplicateSelection(['run', 'tmp'], { x: 100, y: 50 })
  assert.equal(ids.length, 1)
  assert.equal(state().get(ids[0]).nodeJob, undefined)
  assert.equal(state().get(ids[0]).status, 'idle')
  assert.equal(state().get(ids[0]).progress, undefined)
  assert.equal(state().get('run').status, 'running')
})

test('different project does not reattach matching private node identifiers', () => {
  const clip = transfer()
  setup([image('a'), image('model'), op('one', 'a', 'b'), image('b')], ['one'])
  assert.equal(writeBoardClipboard(clip, false), true)
  board.setState({ elements: [image('a'), image('model')], projectId: 'B', session: 6 })
  assert.equal(pasteBoardClipboard(clip, false), true)
  const copy = state().get(state().selectedIds[0])
  assert.deepEqual(copy.inputs, [])
  assert.deepEqual(copy.outputIds, [])
  assert.equal(copy.status, 'idle')
})

test('row arrangement groups branches by product, leaves protected rows alone and is idempotent', () => {
  const elements = [
    image('model', -500), image('a'), op('edit', 'a', 'b'), image('b'),
    op('finish', 'b', 'c'), image('c'), op('branch', 'b', 'd'), image('d'),
    image('other'), op('swap', 'other', 'done'), image('done'),
    image('locked'), op('never', 'locked', null, { locked: true }),
    { ...shape, id: 'frame', kind: 'frame', memberIds: ['group'] }, op('group', 'model', null),
    op('wait', 'model', null, { status: 'running' }),
  ]
  const original = structuredClone(elements)
  const flows = boardFlows(elements)
  const { count, patches, first } = flowRowLayout(elements, flows)
  assert.equal(count, 2)
  assert.equal(first.includes('finish'), true)
  assert.equal(first.includes('other'), false)
  for (const id of ['locked', 'never', 'model', 'group', 'wait']) assert.equal(patches[id], undefined)
  assert.ok(patches.edit.x < patches.b.x && patches.b.x < patches.finish.x)
  assert.equal(patches.finish.x, patches.branch.x)
  assert.ok(patches.c.y + shape.h < patches.d.y)
  assert.ok(patches.d.y + shape.h < patches.other.y)
  assert.equal(patches.other.x, patches.a.x)
  assert.equal(patches.swap.x, patches.edit.x)
  assert.deepEqual(elements, original)
  const arranged = elements.map(el => ({ ...el, ...patches[el.id] }))
  assert.deepEqual(flowRowLayout(arranged, boardFlows(arranged)).patches, {})
  assert.equal(flowRowLayout(elements, [flows[1]]).patches.edit, undefined)
})

test('focused estimates include a required upstream once and exclude unrelated products', async () => {
  const { estimateFlow } = await server.ssrLoadModule('/src/lib/cost.ts')
  const source = op('gen', 'raw', null, { inputs: [{ port: 'image', elementId: 'raw' }] })
  const one = op('one', 'a', null)
  const two = op('two', 'b', null)
  for (const item of [one, two]) item.inputs[0] = { port: 'refs', elementId: '', fromOp: 'gen' }
  const list = [source, one, two, image('raw'), image('a'), image('b'), op('unrelated', 'b', null)]
  const flows = boardFlows(list)
  assert.deepEqual(estimateFlow(list, flows[1].ids).toRun.map(el => el.id), ['gen', 'one'])
  assert.deepEqual(estimateFlow(list, new Set(['one', 'two'])).toRun.map(el => el.id), ['gen', 'one', 'two'])
  assert.equal(estimateFlow(list, new Set()).calls, 0)
})
