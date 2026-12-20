import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createTestServer } from './testServer.mjs'

const server = await createTestServer()
const { buildViralProgress: model } = await server.ssrLoadModule('/src/lib/viralProgress.ts')

const now = Date.parse('2026-12-17T08:01:00Z')
const ago = seconds => new Date(now - seconds * 1000).toISOString()
const step = (node, start, end, extra = {}) => ({
  ref: node.ref, tool: node.tool, status: 'done', attempt: 1,
  started_at: ago(start), finished_at: ago(end), ...extra,
})
const live = (node, pct, elapsed, extra = {}) => ({
  ref: node.ref, text: '处理中', pct, attempt: 1,
  started_at: ago(elapsed), updated_at: ago(0), ...extra,
})
const clip = ref => ({ arg: 'clips', from: 'node:' + ref })
const takes = [1, 2].map(i => ({
  ref: 'video' + i, tool: 'generate_video', estimated_seconds: 180,
  inputs: [{ arg: 'prompt_in', from: 'node:analyze' + i }],
  args: { duration: 10, reference_start: (i - 1) * 8.2, reference_end: i * 8.2 },
}))
const plans = [1, 2].map(i => ({ ref: 'analyze' + i, tool: 'analyze_video', estimated_seconds: 12 }))
const join = {
  ref: 'join', tool: 'concat_video', estimated_seconds: 30, inputs: takes.map(n => clip(n.ref)),
  args: { viral_durations: [8.2, 8.2] },
}
const flow = (nodes = [...plans, ...takes, join], item = {}, status = 'running') => ({
  id: 'viral', app_id: 'viral-video', created_at: ago(300), started_at: '2026-12-17 16:00:00', status,
  nodes: nodes.map(({ ref, tool, estimated_seconds }) => ({ ref, tool, estimated_seconds })),
  graph: { nodes: nodes.map(({ estimated_seconds, ...node }) => node) },
  items: [{ status, steps: [], ...item }],
})

test('concurrent provider and stage checkpoints use different ETA bases and preserve exact edit clocks', () => {
  const run = flow(undefined, {
    steps: plans.map(plan => step(plan, 60, 40, { result: { script: 'Look!', blueprint: { shots: [{ action: '展示发丝' }] } } })),
    active_steps: [
      live(takes[0], 50, 40, { pct_source: 'provider' }),
      live(takes[1], 10, 40, { pct_source: 'stage' }),
    ],
  })
  const initial = structuredClone(run)
  const result = model(run, now)
  assert.deepEqual(run, initial)
  assert.equal(result.elapsedSec, 60)
  assert.equal(result.done, 2)
  assert.equal(result.total, 5)
  assert.equal(result.pct, Math.floor(100 * (12 + 12 + 90 + 18) / (12 + 12 + 180 + 180 + 30)))
  assert.deepEqual(result.stages.map(s => [s.id, s.state, s.pct, s.elapsedSec]), [
    ['analysis', 'done', 100, 20], ['video', 'running', 30, 40], ['join', 'waiting', 0, null],
  ])
  assert.deepEqual(result.segments.map(s => [s.title, s.start, s.end, s.targetStart, s.targetEnd, s.etaSec]), [
    ['展示发丝', 0, 8.2, 0, 8.2, 40], ['展示发丝', 8.2, 16.4, 8.2, 16.4, 140],
  ])
  assert.equal(result.etaSec, 170)
  const later = model(run, now + 5000)
  assert.equal(later.etaSec, 165)
  assert.equal(later.pct, result.pct)
  assert.equal(model(run, now + 65000).etaSec, null)
})

test('events retain distinct parallel updates and only one accumulated spoken script per active attempt', () => {
  const first = live(plans[0], 20, 3, { text: '对齐动作', updated_at: ago(2) })
  const final = live(plans[0], 55, 3, { text: '编写脚本', draft_script: 'It feels' })
  const other = live(plans[1], 0, 2, { updated_at: ago(1) })
  const run = flow(undefined, { active_steps: [final, other], progress_events: [first, other, { ...final, draft_script: '' }] })
  const initial = model(run, now)
  assert.deepEqual(initial.events.map(e => [e.segment, e.pct, e.script]), [
    [1, 20, undefined], [2, null, undefined], [1, 55, 'It feels'],
  ])
  final.draft_script = 'It feels great'
  final.updated_at = ago(-1)
  const result = model(run, now + 1000)
  assert.equal(result.events.length, 3)
  assert.equal(result.events.at(-1).id, initial.events.at(-1).id)
  assert.equal(result.events.at(-1).script, final.draft_script)
  assert.equal(result.tasks[0].script, final.draft_script)
  assert.equal(result.segments[1].currentRef, 'analyze2')
  assert.equal(result.segments[1].pct, null)
})

test('retry replaces older failure, finished attempt wins over a late live poll, failures keep playable siblings', () => {
  const failure = step(takes[0], 20, 10, { status: 'failed', error: '超时' })
  const ok = step(takes[1], 20, 5, { outputs: [{ kind: 'video', url: '/clip.mp4', poster_url: '/poster.jpg' }] })
  const run = flow(undefined, {
    steps: [...plans.map(plan => step(plan, 30, 20)), failure, ok],
    active_steps: [live(takes[0], 100, 4, { attempt: 2 }), live(takes[1], 55, 18)],
    started_at: ago(4),
  })
  const retry = model(run, now)
  assert.equal(retry.elapsedSec, 4)
  assert.equal(retry.segments[0].pct, 99)
  assert.equal(retry.segments[0].state, 'running')
  assert.equal(retry.segments[1].state, 'done')
  assert.equal(retry.segments[1].url, '/clip.mp4')
  assert.equal(retry.segments[1].poster, '/poster.jpg')
  assert.equal(retry.events.at(-1).attempt, 2)
  run.status = 'failed'
  run.finished_at = ago(1)
  const failed = model(run, now + 50000)
  assert.equal(failed.segments[0].state, 'failed')
  assert.equal(failed.segments[0].detail, '超时')
  assert.equal(failed.segments[1].url, '/clip.mp4')
  assert.equal(failed.etaSec, null)
  assert.equal(failed.tasks.at(-1).state, 'paused')
  assert.equal(failed.elapsedSec, 3)
})

test('first-take review cannot look like a completed film, even when run.status is done', () => {
  const run = flow(undefined, {
    status: 'needs_review', qa: { viral_preview: { ref: 'video1' } },
    steps: [...plans.map(p => step(p, 50, 40)), step(takes[0], 40, 0, { outputs: [{ kind: 'video', url: '/first' }] })],
  }, 'done')
  const result = model(run, now)
  assert.ok(result.pct < 100)
  assert.equal(result.etaSec, null)
  assert.deepEqual(result.segments.map(s => s.state), ['done', 'paused'])
  assert.equal(result.segments[0].url, '/first')
  assert.equal(result.segments[1].url, undefined)
})

test('raw preview frames and packed R2V shots are attributed to actual graph clips in join order', () => {
  const shots = [{ start: 0, end: 2.5, action: '开场' }, { start: 2.5, end: 4, action: '近景' }, { start: 4, end: 6, action: '转身' }]
  const nodes = shots.map((_, index) => ({ ref: 'frame' + (index + 1), tool: 'generate_image' }))
  const preview = flow(nodes, { steps: [step(nodes[0], 45, 30, { outputs: [{ kind: 'image', url: '/still' }] })] })
  preview.meta = { viral_stage: 'shot_frames', viral_shot_remake: { shots } }
  const frames = model(preview, now)
  assert.equal(frames.segments.length, 3)
  assert.equal(frames.segments[0].poster, '/still')
  assert.equal(frames.segments[0].url, undefined)
  const render = flow([
    { ...takes[1], args: { reference_start: 4, reference_end: 6 }, inputs: [{ from: 'slot:frame_3' }] },
    { ...takes[0], args: { reference_start: 0, reference_end: 4 }, inputs: [{ from: 'slot:frame_1' }, { from: 'slot:frame_2' }] },
    { ...join, args: { viral_shot_durations: [4, 2] }, inputs: [...join.inputs, { arg: 'audio_source', from: 'slot:ref_video' }] },
  ], { inputs: { frame_3: [{ kind: 'image', url: '/last.jpg' }] } })
  render.meta = { viral_stage: 'shot_render', viral_shot_remake: { shots } }
  const result = model(render, now)
  assert.deepEqual(result.segments.map(s => [s.currentRef, s.start, s.end, s.targetEnd, s.title]), [
    ['video1', 0, 4, 4, '开场'], ['video2', 4, 6, 6, '转身'],
  ])
  assert.equal(result.segments[1].poster, '/last.jpg')
})

test('a single frame preview and a generated standalone video do not depend on a join', () => {
  const plan = { ...plans[0], ref: 'analyze' }
  const key = { ref: 'keyframe', tool: 'generate_image', inputs: [{ from: 'node:analyze' }], estimated_seconds: 85 }
  const run = flow([plan, key], { active_steps: [live(plan, 20, 2)] })
  run.meta = { viral_stage: 'preview', viral_video: { duration: 8, clip_duration: 11 } }
  const first = model(run, now)
  assert.deepEqual(first.segments[0].refs, ['analyze', 'keyframe'])
  assert.equal(first.segments[0].end, 11)
  assert.equal(first.segments[0].targetEnd, 8)
  assert.equal(first.etaSec, 95)
  const node = { ref: 'video', tool: 'generate_video', args: { duration: 8 } }
  const completed = flow([node], { steps: [step(node, 55, 10, { outputs: [{ kind: 'video', url: '/final' }] })] }, 'done')
  completed.finished_at = ago(10)
  const final = model(completed, now)
  assert.equal(final.pct, 100)
  assert.equal(final.segments[0].url, '/final')
  assert.equal(final.elapsedSec, 50)
  assert.equal(final.etaSec, null)
})

test('handles older progress records, unknown percentages, waiting approvals and cancelled runs', () => {
  const run = flow([{ ref: 'video', tool: 'generate_video', args: { duration: 4 } }], {
    progress: { ref: 'video', text: '执行中', pct: 0 },
  })
  assert.equal(model(run, now).tasks[0].pct, null)
  assert.equal(model(run, now).etaSec, null)
  assert.equal(model(run, now, 2).etaSec, 60)
  assert.equal(model(run, now, .5).etaSec, null)
  for (const status of ['queued', 'awaiting_confirmation', 'budget', 'interrupted', 'cancelled']) {
    const current = model({ ...run, status }, now, 10)
    assert.equal(current.etaSec, null)
    assert.equal(current.events.length, 0)
    assert.equal(current.segments[0].state, status === 'cancelled' ? 'cancelled'
      : ['queued', 'awaiting_confirmation'].includes(status) ? 'waiting' : 'paused')
  }
})

test('preview ETA covers the first clip only, then resumes with unfinished clips after approval', () => {
  const preview = { ...join, args: { ...join.args, viral_preview_first: true } }
  const run = flow([...plans, ...takes, preview], {
    steps: plans.map(node => step(node, 60, 40)),
    active_steps: [live(takes[0], 50, 40, { pct_source: 'provider' })],
  })
  const before = model(run, now)
  assert.equal(before.etaSec, 40)
  assert.equal(before.segments[1].etaSec, null)
  assert.equal(before.tasks.at(-1).etaSec, null)
  run.items[0].steps.push(step(takes[0], 40, 15, { outputs: [{ kind: 'video', url: '/first' }] }))
  run.items[0].active_steps = [live(takes[1], 25, 10, { pct_source: 'provider' })]
  const resumed = model(run, now)
  assert.equal(resumed.segments[1].etaSec, 30)
  assert.equal(resumed.etaSec, 60)
})

test('approved continuations serialize in edit order and retain parallel work and completed clips', () => {
  const [one, two, three, four] = [1, 2, 3, 4].map(i => ({
    ...takes[0], ref: 'video' + i, inputs: [], estimated_seconds: i === 3 ? 100 : 180,
  }))
  const preview = {
    ...join, inputs: [one, four, two, three].map(node => clip(node.ref)),
    args: { viral_durations: [8, 8, 8, 8], viral_preview_first: true },
  }
  const run = flow([one, two, three, four, preview], {
    steps: [step(one, 60, 40)],
    active_steps: [live(four, 25, 10, { pct_source: 'provider' })],
    overrides: { join: { viral_continuations: { video4: 0, video2: 'tail', video3: 'tail' } } },
  })
  const original = structuredClone(run)
  const serial = model(run, now)
  assert.equal(serial.stages.find(stage => stage.id === 'video').etaSec, 30 + 180 + 100)
  assert.equal(serial.etaSec, 30 + 180 + 100 + 30)
  assert.deepEqual(run, original)

  delete run.items[0].overrides.join.viral_continuations.video3
  // The runner waits for both video4 and video3 before launching video2.
  assert.equal(model(run, now).etaSec, Math.max(30, 100) + 180 + 30)
  run.items[0].steps.push(step(two, 35, 25))
  assert.equal(model(run, now).etaSec, Math.max(30, 100) + 30)
})

test('director handoffs follow source seconds and clip order without an approval stop', () => {
  const [one, two, three, four] = [1, 2, 3, 4].map(i => ({
    ...takes[0], ref: 'video' + i, inputs: [], estimated_seconds: i === 3 ? 100 : 180,
  }))
  const edit = {
    ...join, inputs: [one, four, two, three].map(node => clip(node.ref)),
    args: { viral_director: true, viral_durations: [9.4, 11.1, 6, 8.3], viral_continuous_at: [9.404, 20.5] },
  }
  const run = flow([one, two, three, four, edit], {
    active_steps: [live(one, 25, 10, { pct_source: 'provider' }), live(three, 0, 5)],
  })
  const untouched = structuredClone(run)
  const serial = model(run, now)
  assert.equal(serial.etaSec, Math.max(30, 95) + 180 + 180 + 30)
  assert.equal(serial.stages[0].etaSec, Math.max(30, 95) + 180 + 180)
  assert.equal(serial.retaking, false)
  assert.deepEqual(run, untouched)
  run.items[0].steps = [step(one, 20, 12)]
  assert.equal(model(run, now).etaSec, 180 + 180 + 30)
  edit.args.viral_continuous_at = [20.506]
  assert.equal(model(run, now).etaSec, 180 + 30)
  edit.args.viral_director = false
  edit.args.viral_continuous_at = [20.5]
  assert.equal(model(run, now).etaSec, 180 + 30)
})

test('automatic retake keeps the original edit private until the second pass is settled', () => {
  const edit = { ...join, args: { ...join.args, viral_director: true, viral_retake_once: true, viral_continuous_at: [8.2] } }
  const run = flow([...plans, ...takes, edit], {
    attempts: 1,
    steps: [...plans.map(plan => step(plan, 90, 80)),
      ...[...takes, edit].map(n => step(n, 70, 30, { outputs: [{ kind: 'video', url: '/' + n.ref + '.mp4' }] }))],
    active_steps: [live(takes[1], 50, 10, { attempt: 2, pct_source: 'provider' })],
  })
  const untouched = structuredClone(run)
  const retry = model(run, now)
  assert.deepEqual(run, untouched)
  assert.equal(retry.retaking, true)
  assert.equal(retry.etaSec, 10 + 30)
  assert.ok(retry.pct < 100)
  assert.deepEqual(retry.segments.map(s => [s.state, s.url]), [['done', '/video1.mp4'], ['running', undefined]])
  assert.match(retry.segments[1].detail, /自动补拍中/)
  assert.equal(retry.tasks.at(-1).state, 'waiting')
  assert.equal(retry.tasks.at(-1).url, undefined)
  assert.equal(retry.events.some(e => e.url === '/join.mp4'), false)
  assert.match(retry.events.at(-1).text, /自动补拍中/)

  run.items[0].active_steps = [live(edit, 50, 6, { attempt: 2, pct_source: 'stage' })]
  const comparing = model(run, now)
  assert.equal(comparing.retaking, true)
  assert.equal(comparing.tasks.at(-1).state, 'running')
  assert.equal(comparing.etaSec, 24)
  assert.equal(comparing.events.some(e => e.url === '/join.mp4'), false)
  // A completed run may keep the first take or publish the new version.
  run.status = 'done'
  run.items[0].status = 'done'
  assert.equal(model(run, now).tasks.at(-1).url, '/join.mp4')
  run.items[0].steps.at(-1).attempt = 2
  run.items[0].steps.at(-1).outputs[0].url = '/selected.mp4'
  const final = model(run, now)
  assert.equal(final.retaking, false)
  assert.equal(final.tasks.at(-1).url, '/selected.mp4')
  assert.equal(final.pct, 100)
  assert.equal(final.etaSec, null)
})

test('ordinary retries do not acquire automatic retake status or alter a saved join', () => {
  for (const [authorized, attempts] of [[false, 1], [true, 2]]) {
    const edit = { ...join, args: { ...join.args, viral_director: true, viral_retake_once: authorized } }
    const run = flow([...takes, edit], {
      attempts, steps: [step(edit, 10, 5)], active_steps: [live(takes[0], 50, 2, { attempt: 2 })],
    })
    const result = model(run, now)
    assert.equal(result.retaking, false)
    assert.equal(result.tasks.at(-1).state, 'done')
  }
})

test('does not extrapolate through gateway queues, retry notices or an expired provider forecast', () => {
  for (const [text, pct, update] of [['排队中', 0, 0], ['生成中（上游重试中）', 3, 0], ['生成中', 98, 5]]) {
    const run = flow([takes[0]], {
      active_steps: [live(takes[0], pct, 40, { text, pct_source: 'provider', updated_at: ago(update) })],
    })
    const result = model(run, now)
    assert.equal(result.etaSec, null)
    assert.equal(result.tasks[0].etaSec, null)
  }
})

test('a second-resolution completed step follows its subsecond checkpoints and never exposes a raw prompt', () => {
  const run = flow(undefined, {
    progress_events: [live(plans[1], 90, 6, { updated_at: ago(.25) })],
    steps: [step(plans[1], 6, 1, { text: 'technical prompt', result: { script: 'Final script' } })],
  })
  const { events } = model(run, now)
  assert.equal(events.at(-1).state, 'done')
  assert.equal(events.at(-1).script, 'Final script')
  assert.ok(!JSON.stringify(events).includes('technical prompt'))
})

test('live and replayed model progress show the model without its gateway', () => {
  const p = live(takes[0], 15, 2, { text: '正在提交 argolink-video-happywan 视频任务（720p）…' })
  const run = flow(undefined, { active_steps: [p], progress_events: [p] })
  const result = model(run, now)
  assert.match(result.tasks.find(task => task.ref === p.ref).detail, /HappyWan/)
  assert.ok(result.events.some(event => event.text.includes('HappyWan')))
  assert.doesNotMatch(result.events.map(event => event.text).join(' '), /argolink/i)
  assert.match(p.text, /argolink/)
})
