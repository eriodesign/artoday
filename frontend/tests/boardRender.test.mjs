import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createTestServer } from './testServer.mjs'

// Run from frontend with node --test tests/boardRender.test.mjs.
// Guards the canvas render budget: unchanged data must keep its identity.
const server = await createTestServer()
const { useBoardStore: board, sameItems } = await server.ssrLoadModule('/src/stores/board.ts')
const { opDependencies } = await server.ssrLoadModule('/src/lib/opNodes.ts')
const { boardEdges, sameEdge } = await server.ssrLoadModule('/src/lib/boardEdges.ts')
const state = board.getState

const image = (id, extra = {}) => ({ id, kind: 'image', x: 0, y: 0, w: 100, h: 100, url: `/storage/${id}.png`, createdAt: 1, ...extra })
const edit = (id, input, outputIds, extra = {}) => ({
  id, kind: 'op', tool: 'edit_image', x: 0, y: 0, w: 280, h: 90, createdAt: 1,
  args: { mode: 'edit', prompt: 'p' }, inputs: [input], outputIds, status: 'success', ...extra,
})

function chain() {
  return [
    image('src'), image('a1'), image('b1'), image('other'),
    edit('opA', { port: 'image', elementId: 'src' }, ['a1']),
    edit('opB', { port: 'image', elementId: '', fromOp: 'opA' }, ['b1']),
  ]
}

test('no-op element updates keep the board, history and save state untouched', () => {
  state().reset()
  state().addElements(chain(), { history: false })
  board.setState({ dirty: false })
  const before = state().elements
  state().updateElement('opA', { status: 'success', prompt: undefined }, { history: true })
  state().updateElement('missing', { x: 4 })
  state().updateMany({ src: { x: 0, y: 0 }, missing: { x: 1 } }, { history: true })
  assert.equal(state().elements, before)
  assert.equal(state().past.length, 0)
  assert.equal(state().dirty, false)

  state().updateMany({ src: { x: 0, y: 0 }, a1: { x: 9 } }, { history: true })
  assert.notEqual(state().elements, before)
  assert.equal(state().get('src'), before.find(e => e.id === 'src'), 'unchanged element keeps its identity')
  assert.equal(state().get('a1').x, 9)
  assert.equal(state().past.length, 1)
  assert.equal(state().dirty, true)
})

test('a node card depends on its upstream chain only', () => {
  state().reset()
  state().addElements(chain(), { history: false })
  const deps = () => opDependencies(state().get('opB'), state().get)
  const first = deps()
  for (const id of ['opB', 'opA', 'src', 'a1', 'b1']) assert.ok(first.includes(state().get(id)), id)
  assert.ok(!first.includes(state().get('other')))

  // Progress on an unrelated element does not touch the card.
  state().updateElement('other', { x: 50 })
  assert.ok(sameItems(first, deps()))
  // A new upstream result or upstream progress does.
  state().updateElement('opA', { progress: 40 }, { derived: true })
  assert.ok(!sameItems(first, deps()))
  const second = deps()
  state().updateElement('a1', { url: '/storage/a2.png' })
  assert.ok(!sameItems(second, deps()))
})

test('rebuilt wires compare equal until their route or state changes', () => {
  const els = chain()
  const before = boardEdges(els)
  const again = boardEdges(els.map(e => e.id === 'other' ? { ...e, x: 20 } : e))
  assert.equal(before.length, again.length)
  before.forEach((edge, i) => assert.ok(sameEdge(edge, again[i]), edge.id))

  const running = boardEdges(els.map(e => e.id === 'opB' ? { ...e, status: 'running' } : e))
  const changed = running.filter((edge, i) => !sameEdge(before[i], edge)).map(edge => edge.id)
  // Only the running node's input wire animates. Its finished output keeps its wire.
  assert.deepEqual(changed, ['opA>opB:image'])
})

test('only the inputs of a failed node take the error colour', () => {
  const els = chain()
  const failed = boardEdges(els.map(e => e.id === 'opB' ? { ...e, status: 'error' } : e))
  const errors = failed.filter(edge => edge.className.split(' ').includes('edge-error')).map(edge => edge.id)
  assert.deepEqual(errors, ['opA>opB:image'])
  assert.ok(!boardEdges(els).some(edge => edge.className.includes('edge-error')))
})
