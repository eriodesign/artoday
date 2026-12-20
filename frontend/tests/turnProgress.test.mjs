import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createTestServer } from './testServer.mjs'

const server = await createTestServer()
const { toolProgress, turnActivity } = await server.ssrLoadModule('/src/lib/turnProgress.ts')

test('legacy stage percentage takes precedence and is displayed only once', () => {
  assert.deepEqual(toolProgress('生成中 35%', 60), { text: '生成中', percent: 35 })
  assert.deepEqual(toolProgress('生成中 7％（上游重试中）', 65), { text: '生成中（上游重试中）', percent: 7 })
  assert.deepEqual(toolProgress('排队中', 0), { text: '排队中', percent: 0 })
  assert.deepEqual(toolProgress('正在生成 3 张关键帧…', 20), { text: '正在生成 3 张关键帧…', percent: 20 })
  assert.equal(toolProgress('生成中').percent, undefined)
})

test('one shared stage for the canvas and the assistant, without exposing reasoning or stale progress', () => {
  const call = { type: 'tool', title: '生成图像', status: 'running', progress: 60, statusText: '生成中 35%' }
  const activity = (...parts) => turnActivity({ parts })
  assert.equal(activity({ type: 'status', text: '规划中\nprivate', done: false }).title, '规划中')
  assert.deepEqual(activity(call), { title: '生成图像', detail: '生成中', percent: 35 })
  assert.equal(activity(call, call).percent, undefined)
  assert.equal(activity({ ...call, status: 'error' }).percent, undefined)
  assert.equal(activity({ type: 'confirm', decision: 'pending' }).title, '等待确认')
})
