import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createTestServer } from './testServer.mjs'

const server = await createTestServer()
const { boardOverlaps, repairBoardOverlaps } = await server.ssrLoadModule('/src/lib/boardOverlap.ts')
const { useBoardStore: board } = await server.ssrLoadModule('/src/stores/board.ts')
const image = (id, x = 0, y = 0, extra) => ({ id, x, y, w: 100, h: 80, kind: 'image', url: '/' + id, ...extra })
const op = (id, tool, outputIds = [], inputs = []) => ({
  id, kind: 'op', tool, outputIds, inputs, x: 0, y: 0, w: 300, h: 330, status: 'success', args: {},
})
const apply = (elements, patches) => elements.map(el => ({ ...el, ...patches[el.id] }))

test('repair is local, avoids obstacles, keeps selection, and uses one undo/redo entry', () => {
  const elements = [image('a'), image('b'), image('c', 0, 120), image('d', 100), image('other', 414)]
  const original = structuredClone(elements)
  const { patches } = repairBoardOverlaps(elements)
  assert.deepEqual(elements, original)
  assert.deepEqual(Object.keys(patches), ['b'])
  assert.ok(patches.b.y >= 200)
  board.setState({ elements, past: [], future: [], selectedIds: ['a', 'b'] })
  board.getState().updateMany(patches, { history: true })
  const after = board.getState().elements
  assert.deepEqual(repairBoardOverlaps(after).patches, {})
  assert.equal(board.getState().dirty, true)
  board.getState().undo()
  assert.deepEqual(board.getState().elements, original)
  assert.deepEqual(board.getState().selectedIds, ['a', 'b'])
  board.getState().redo()
  assert.deepEqual(board.getState().elements, after)
})

test('overlaid artwork, protected nodes and collapsed branches are never rearranged', () => {
  const group = { id: 'group', kind: 'frame', x: 900, y: 0, w: 240, h: 240, memberIds: ['m1', 'm2'] }
  const art = { id: 'art', kind: 'frame', x: 400, y: 0, w: 300, h: 300 }
  const elements = [group, art, image('m1', 900), image('m2', 900), image('art1', 430), image('art2', 430),
    image('hidden', 0, 0, { hidden: true }), image('locked', 0, 0, { locked: true }),
    { ...op('run', 'generate_image'), status: 'running' }, image('busy', 0, 0, { kind: 'pending' }),
    op('up', 'generate_image', ['folded']), image('folded'),
    { ...op('root', 'generate_video', [], [{ port: 'first', fromOp: 'up', elementId: 'folded' }]), collapsed: true, x: 1300 }]
  assert.equal(boardOverlaps(elements).conflicts.size, 0)
  const visible = [...elements, image('free')]
  const { patches } = repairBoardOverlaps(visible)
  assert.deepEqual(Object.keys(patches), ['free'])
  assert.equal(boardOverlaps(apply(visible, patches)).conflicts.size, 0)
})

test('focused flows keep shared inputs and other flows stationary, including rotated bounds', () => {
  const elements = [image('source'), image('target', 0, 78, { rotation: 90 }), image('outside', 0, 140)]
  const view = { scope: new Set(['source', 'target']), shared: new Set(['source']) }
  const { patches } = repairBoardOverlaps(elements, view)
  assert.deepEqual(Object.keys(patches), ['target'])
  assert.ok(patches.target.y > 220)
  assert.equal(boardOverlaps(apply(elements, patches)).conflicts.size, 0)
})

test('standalone text includes card padding, dense stacks separate without a scan limit', () => {
  const card = { id: 'text', kind: 'text', x: 0, y: 100, w: 90, h: 50, tone: 'plain', text: 'A' }
  const elements = [card, ...Array.from({ length: 450 }, (_, i) => image('photo' + i))]
  const { patches } = repairBoardOverlaps(elements)
  assert.ok(patches.text)
  assert.equal(boardOverlaps(apply(elements, patches)).conflicts.size, 0)
})

test('interleaved film scenes use script order and keep detached renders in their own column', () => {
  const film = { id: 'film', kind: 'film', x: -500, y: 0, w: 300, h: 220, plan: { scenes: [] } }
  const elements = [film, image('ref', 0, -200)]
  const video = (id, y) => image(id, 1860, y, { kind: 'video', w: 512, h: 288, meta: { op: 'video' } })
  for (let i = 0; i < 2; i++) {
    const scene = { nodes: [], approved: [] }
    film.plan.scenes.push(scene)
    for (let j = 0; j < 3; j++) {
      const key = i + '-' + j
      const y = i * 950 + j * 760
      const frame = op('frame' + key, 'generate_image', ['img' + key], [{ port: 'refs', elementId: 'ref' }])
      const clip = op('clip' + key, 'generate_video', ['take' + key], [{ port: 'first', fromOp: frame.id, elementId: 'img' + key }])
      scene.nodes.push(frame.id, clip.id)
      scene.approved.push('take' + key)
      elements.push({ ...frame, y }, image('img' + key, 360, y, { w: 512, h: 288 }),
        { ...clip, x: 980, y, pick: 'take' + key }, video('take' + key, y + 320), video('old' + key, y))
    }
    scene.nodes.push('join' + i)
    elements.push({ ...op('join' + i, 'concat_video'), x: 2600, y: 760 + i * 950 })
  }
  const original = structuredClone(elements)
  const { patches } = repairBoardOverlaps(elements)
  assert.deepEqual(elements, original)
  assert.equal(patches.ref, undefined)
  assert.ok(Object.values(patches).every(p => Object.keys(p).sort().join() === 'x,y'))
  const result = apply(elements, patches)
  assert.equal(boardOverlaps(result).conflicts.size, 0)
  const get = id => result.find(el => el.id === id)
  const takes = film.plan.scenes.flatMap(scene => scene.approved.map(get))
  assert.ok(takes.every((el, i) => !i || el.y > takes[i - 1].y + takes[i - 1].h))
  for (const take of takes) {
    const key = take.id.slice(4)
    assert.equal(take.y, get('img' + key).y)
    assert.ok(get('old' + key).x > get('join0').x + get('join0').w)
  }
  assert.deepEqual(repairBoardOverlaps(result).patches, {})
})
