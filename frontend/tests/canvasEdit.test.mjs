import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createTestServer } from './testServer.mjs'

// Run from frontend with node --test tests/canvasEdit.test.mjs. MCP edits go through the live board.
const server = await createTestServer()
const { useBoardStore: board } = await server.ssrLoadModule('/src/stores/board.ts')
const { canvasEdit } = await server.ssrLoadModule('/src/lib/canvasEdit.ts')
const state = board.getState

const box = { x: 0, y: 0, w: 100, h: 100, createdAt: 1 }
const text = (id, extra = {}) => ({ ...box, id, kind: 'text', title: '', text: id, label: '文本' + id.length, tone: 'card', ...extra })

function setup(elements) {
  state().reset()
  state().addElements(elements, { history: false })
}

test('MCP edits never bypass a lock, an explicit unlock still works', () => {
  setup([text('free'), text('locked', { locked: true })])
  assert.throws(() => canvasEdit('canvas_update', { id: 'locked', text: 'changed' }), /已锁定/)
  assert.throws(() => canvasEdit('canvas_delete', { ids: ['free', 'locked'] }), /已锁定/)
  assert.throws(() => canvasEdit('canvas_reorder', { ids: ['locked'], where: 'front' }), /已锁定/)
  assert.equal(state().elements.length, 2)
  assert.equal(state().get('locked').text, 'locked')

  canvasEdit('canvas_update', { id: 'locked', locked: false, text: 'unlocked' })
  assert.equal(state().get('locked').locked, false)
  assert.equal(state().get('locked').text, 'unlocked')
  canvasEdit('canvas_delete', { ids: ['free'] })
  assert.equal(state().get('free'), undefined)
})

test('members of a locked group stay protected even when unlocked themselves', () => {
  const group = { ...box, id: 'group', kind: 'frame', title: '编组', memberIds: ['inside'], locked: true }
  setup([text('inside'), group])
  assert.throws(() => canvasEdit('canvas_update', { id: 'inside', locked: false, text: 'x' }), /编组或画板已锁定/)
  assert.throws(() => canvasEdit('canvas_delete', { ids: ['inside'] }), /编组或画板已锁定/)
})
