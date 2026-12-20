import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createTestServer } from './testServer.mjs'

const server = await createTestServer()
const { readViralStream } = await server.ssrLoadModule('/src/components/video/useViralStream.ts')
const first = { ref: 'plan1', attempt: 1, text: '拆解视频', pct: 20, updated_at: '2026-12-17T07:02:01Z' }
const run = {
  id: 'abc', app_id: 'viral-video', status: 'running',
  nodes: [{ ref: 'plan1' }, { ref: 'plan2' }, { ref: 'prior' }],
  items: [{ index: 0, status: 'running', steps: [{ ref: 'prior', attempt: 1, status: 'done' }], active_steps: [first], progress_events: [first] }],
}
function stream(...events) {
  const payload = events.map(event => 'data: ' + JSON.stringify(event) + '\r\n\r\n').join('')
  // Deliberately split inside multibyte text and across event separators.
  const bytes = new TextEncoder().encode(payload)
  return new Response(new ReadableStream({
    start(ctrl) {
      for (let offset = 0; offset < bytes.length; offset += 7) ctrl.enqueue(bytes.slice(offset, offset + 7))
      ctrl.close()
    },
  }))
}
const snapshot = { kind: 'snapshot', run }
const progress = (patch) => ({ kind: 'progress', index: 0, progress: { ...first, ...patch } })
const refresh = { kind: 'refresh' }
const noop = () => {}

test('viral stream merges concurrent snapshots and partial script without replaying tokens or completed attempts', async () => {
  const drafts = []
  const report = progress({ ref: 'plan2', pct: 52, pct_source: 'provider', text: '生成中' })
  const script = { text: '编写口播', pct: 70, pct_source: 'stage', draft_script: '先看' }
  await readViralStream(stream(snapshot, { kind: 'heartbeat' }, progress({}), progress({ ref: 'prior' }), report,
    progress({ ...script, updated_at: '2026-12-17T07:02:02Z' }),
    progress({ ...script, draft_script: '先看发丝', updated_at: '2026-12-17T07:02:03Z' }),
    progress({ updated_at: '2026-12-17T07:02:00Z' }), refresh),
  'abc', new AbortController().signal, snap => drafts.push(snap), noop)
  assert.equal(drafts.length, 4)
  assert.deepEqual(drafts[0], run)
  assert.equal(drafts[2].items[0].progress.draft_script, '先看')
  const item = drafts.at(-1).items[0]
  assert.equal(item.progress.draft_script, '先看发丝')
  assert.deepEqual(item.active_steps.map(p => p.pct), [70, 52])
  assert.deepEqual(item.progress_events.map(p => p.text), ['拆解视频', '生成中', '编写口播'])
  assert.equal(item.progress_events.some(p => p.draft_script), false)
})

test('viral stream rejects a mismatched or shared snapshot and treats an unexpected EOF as a fallback signal', async () => {
  for (const patch of [{ own_run: false }, { id: 'other' }, { app_id: 'other' }]) {
    await assert.rejects(readViralStream(stream({ kind: 'snapshot', run: { ...run, ...patch } }, refresh),
      'abc', new AbortController().signal, () => assert.fail('cross-run leak'), noop), /unmatched run/)
  }
  await assert.rejects(readViralStream(stream(snapshot), 'abc', new AbortController().signal, noop, noop), /stream closed/)
})

test('switching tasks aborts delivery immediately', async () => {
  const controller = new AbortController()
  const seen = []
  await assert.rejects(readViralStream(stream(snapshot, progress({ ref: 'plan2' }), refresh), 'abc', controller.signal,
    snap => { seen.push(snap); controller.abort() }, noop), { name: 'AbortError' })
  assert.equal(seen.length, 1)
})
