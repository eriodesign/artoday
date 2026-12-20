import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createTestServer } from './testServer.mjs'

const server = await createTestServer()
const { buildOpRuns } = await server.ssrLoadModule('/src/lib/opNodes.ts')

function fixture() {
  const refs = { port: 'refs', elementId: 'product' }
  const plan = {
    id: 'plan', kind: 'op', tool: 'analyze_video', outputIds: ['script'],
    args: { duration: '8', mode: 'r2v', reference_roles: 'product', reference_start: '0', reference_end: '7.501' },
    inputs: [{ port: 'video', elementId: 'source' }, refs],
  }
  const video = {
    id: 'video', kind: 'op', tool: 'generate_video',
    args: { duration: 8, reference_roles: 'product', reference_start: 0, reference_end: 7.501 },
    inputs: [{ port: 'ref_videos', elementId: 'source' }, { port: 'prompt_in', fromOp: 'plan', elementId: 'script' }, refs],
  }
  const board = {
    plan, product: { kind: 'image' }, script: { kind: 'text', text: 'Script' },
    source: { kind: 'video' }, other: { kind: 'video' },
  }
  const run = (op = video) => buildOpRuns(op, id => board[id])[0]
  return { plan, video, board, run }
}

test('single-node reruns check the actual selected reference video, not the cached output', () => {
  const { plan, video, board, run } = fixture()
  assert.equal(run(plan).error, undefined)
  assert.equal(run().error, undefined)
  board.takes = { kind: 'op', outputIds: ['source', 'other'], pick: 'other' }
  video.inputs[0].fromOp = 'takes'
  assert.match(run().error, /重新连接/)
  board.takes.pick = 'source'
  assert.deepEqual(run().args.reference_videos, ['source'])
  video.inputs.push({ port: 'ref_videos', elementId: 'other' })
  assert.match(run().error, /一条参考视频/)
  plan.inputs.shift()
  assert.match(run(plan).error, /一条参考视频/)
})

test('a different interval of the same length or a disconnected plan cannot drive a paid take', () => {
  const { video, plan, run } = fixture()
  Object.assign(plan.args, { reference_start: 7.501, reference_end: 15.002 })
  assert.match(run().error, /参考区间/)
  Object.assign(video.args, { reference_start: 7.501, reference_end: 15.0020000001 })
  assert.equal(run().error, undefined)
  video.args.reference_end = 15.003
  assert.match(run().error, /参考区间/)
  video.args.reference_end = 15.002
  video.args.duration = 9
  assert.match(run().error, /目标时长/)
  video.args.duration = 8
  delete video.inputs[1].fromOp
  assert.match(run().error, /参考区间/)
})

test('intervals must be complete and fit the requested render including fractional endings', () => {
  const { plan, video, run } = fixture()
  for (const args of [plan.args, video.args]) Object.assign(args, { reference_end: 15.083, duration: 15 })
  assert.equal(run().error, undefined)
  plan.args.reference_end = 15.151
  assert.match(run(plan).error, /区间无效/)
  delete plan.args.reference_end
  assert.match(run().error, /区间无效/)
  delete plan.args.reference_start
  assert.match(run().error, /区间无效/)
})

test('whole-video roles still require a shared source, legacy graphs without roles stay compatible', () => {
  const { video, plan, run } = fixture()
  for (const args of [plan.args, video.args]) {
    delete args.reference_start
    delete args.reference_end
  }
  video.inputs[0].elementId = 'other'
  assert.match(run().error, /重新连接/)
  delete plan.args.reference_roles
  delete video.args.reference_roles
  assert.equal(run().error, undefined)
})
