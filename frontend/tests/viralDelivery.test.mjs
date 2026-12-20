import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createTestServer } from './testServer.mjs'

const server = await createTestServer()
const { deliveryPlan, reviewAt, takeAt, timelineArgs } = await server.ssrLoadModule('/src/lib/viralDelivery.ts')
const { boardInputs, buildBoardDoc } = await server.ssrLoadModule('/src/lib/runToBoard.ts')
const { splitInput, readTimeline } = await server.ssrLoadModule('/src/lib/videoGraph.ts')
const { filmSrt } = await server.ssrLoadModule('/src/lib/film/layers.ts')
const { opSignature, buildOpRuns } = await server.ssrLoadModule('/src/lib/opNodes.ts')
const { validEvents, eventPrompt } = await server.ssrLoadModule('/src/lib/viralPerformance.ts')
const { buildSegmentR2VPrompt, selectRemakeShots, applyBreakdownToShots } = await server.ssrLoadModule('/src/lib/viralShotRemake.ts')

const events = [{ at: 0, note: 'turn' }, { at: .3, note: 'point' }]

test('events use half-open shot and clip intervals and preserve authored actions', () => {
  assert.equal(validEvents(events, .4), true)
  for (const e of [[...events].reverse(), [...events, events[1]], [{ at: 0, note: ' ' }], [{ at: .4, note: 'late' }]]) {
    assert.equal(validEvents(e, .4), false)
  }
  assert.doesNotMatch(eventPrompt(events, 0, 0, .3), /point/)
  assert.match(eventPrompt(events, 1, .3, .4), /1s "point"/)
  const plan = [{ seconds: .4, events }, { seconds: 2, events: [{ at: .8, note: 'smile' }] }]
  const remake = selectRemakeShots(plan)
  assert.equal(remake.length, 1)
  assert.equal(remake[0].events[2].at, 1.2)
  const incoming = [{ start: 0, end: .4, events: [{ at: .1, note: 'model suggestion' }] }]
  assert.deepEqual(applyBreakdownToShots([plan[0]], incoming)[0].events, events)
  assert.deepEqual(applyBreakdownToShots([], incoming)[0].events, incoming[0].events)
  const prompt = buildSegmentR2VPrompt({ start: 4, end: 7.4, shots: [{ ...remake[0], start: 5, end: 7.4 }], seconds: 3.4, clipDuration: 4 },
    'wan', 'en', true, 'source')
  assert.match(prompt, /2.2s "smile"/)
})

function fixture() {
  const shots = [1.833, 2.25, 1.042, 6.875, 3.083].map((seconds, i) => ({ seconds, events, speech: 'Line ' + i }))
  const videos = [1, 2, 3].map(i => ({ ref: 'video' + i, tool: 'generate_video', args: { duration: 8 } }))
  const join = { ref: 'join', tool: 'concat_video', args: { fps: 24, viral_shot_durations: [5.125, 6.875, 3.083], audio_mode: 'source' },
    inputs: [...videos.map(n => ({ arg: 'clips', from: 'node:' + n.ref })), { arg: 'audio_source', from: 'slot:ref_video' }] }
  const nodes = [...videos, join]
  const run = { graph: { nodes, outputs: { final: 'node:join' } }, meta: { viral_shot_remake: { shots } } }
  const item = { inputs: { ref_video: [{ kind: 'video', url: '/ref.mp4' }] }, steps: nodes.map(n => ({
    ref: n.ref, tool: n.tool, status: 'done', outputs: [{ kind: 'video', url: '/' + n.ref + '.mp4', width: 720, height: 1280 }],
    result: { duration: n === join ? 362 / 24 : 8 },
  })) }
  return { run, item, join }
}

test('packed reference takes are billed separately from the shot grid', () => {
  const { run, item, join } = fixture()
  const film = deliveryPlan(run, item)
  assert.equal(film.shots.length, 5)
  assert.equal(film.shots[4].end, 362 / 24)
  assert.equal(takeAt(film.takes, 4.75).ref, 'video1')
  assert.equal(takeAt(film.takes, 5.125).ref, 'video2')
  assert.equal(takeAt(film.takes, 12).ref, 'video3')
  assert.equal(takeAt(film.takes, 362 / 24), undefined)
  join.args.viral_shot_durations = [3, 4]
  assert.deepEqual(deliveryPlan(run, item).takes, [])
})

test('detector timestamps select the right part without exposing shared or linked payments', () => {
  const { run, item, join } = fixture()
  let film = deliveryPlan(run, item)
  assert.equal(reviewAt(film, 4.4).index, 2)
  assert.deepEqual(reviewAt(film, 4.4).shared, [0, 1, 2])
  assert.equal(reviewAt(film, 5.125).take.ref, 'video2')
  assert.equal(reviewAt(film, 5.125 - 1 / 24).take.ref, 'video1')
  for (const at of [-1, NaN, 362 / 24]) assert.equal(reviewAt(film, at).take, undefined)
  delete run.meta.viral_shot_remake
  run.graph.nodes[1].inputs = [{ arg: 'continuation_video', from: 'node:video1' }]
  film = deliveryPlan(run, item)
  assert.deepEqual(film.shots.map(s => s.start), [0, 5.125, 12])
  assert.equal(reviewAt(film, 4.4).take, undefined)
  assert.equal(reviewAt(film, 5.125).take.ref, 'video2')
  join.inputs[2].from = 'node:video2'
  assert.deepEqual(deliveryPlan(run, item).takes, [])
  join.inputs[2].from = 'node:video3'
  run.graph.nodes.push({ ref: 'more', inputs: [{ from: 'node:join' }] })
  assert.deepEqual(deliveryPlan(run, item).takes, [])
})

test('director retake range includes the full planned chain, even after a skipped handoff', () => {
  const { run, item, join } = fixture()
  // The first boundary quantizes to 5.125 at 24fps. Only the unrounded
  // source sum (5.114 + 6.886) maps both links to the correct segment.
  join.args = { fps: 24, viral_director: true, viral_durations: [5.114, 6.886, 3.083], viral_continuous_at: [5.114, 12] }
  item.steps[1].result.continuation_skipped = 'source_cut'
  const film = deliveryPlan(run, item)
  const head = reviewAt(film, 4.4)
  assert.equal(head.take.ref, 'video1')
  assert.deepEqual(head.shared, [0, 1, 2])
  assert.deepEqual(head.range, { start: 0, end: 362 / 24, first: 1, last: 3, count: 3, affected: [0, 1, 2, 3, 4] })
  assert.deepEqual(reviewAt(film, 5.125).range,
    { start: 5.125, end: 362 / 24, first: 2, last: 3, count: 2, affected: [3, 4] })
  assert.equal(reviewAt(film, 12).range.count, 1)
  join.args.viral_continuous_at = [5.114]
  assert.equal(reviewAt(film, 0).range.end, 12)
  join.args.viral_continuous_at = [12]
  assert.equal(reviewAt(film, 0).range.end, 5.125)
  join.args.viral_director = false
  assert.equal(reviewAt(film, 5.125).range.end, 12)
})

test('measured comparisons preserve zero scores and discard invalid timestamps and unavailable axes', async () => {
  const { viralMeasurements } = await server.ssrLoadModule('/src/lib/viralHistory.ts')
  const base = { status: 'attention', issues: ['motion_loss', 'seam_jump'],
    metrics: { structure: 100, motion: 0, color: 101, rhythm: -1, camera: null, other: 99 },
    worst_shot: 1,
    shots: [{ start_sec: 0, end_sec: 20.5, sample_sec: 10.25,
      motion_source: 8.66, motion_output: 0, motion_loss: true, motion_at_sec: 10.208, score: 0 }],
    seams: [{ at_sec: 9.4, source_delta: 1, output_delta: 15.78, jump: true }],
  }
  const ok = viralMeasurements(base)
  assert.deepEqual(ok.metrics, [{ axis: 'structure', score: 100 }, { axis: 'motion', score: 0 }])
  assert.equal(ok.worstShot, 1)
  assert.deepEqual(ok.shots, base.shots)
  assert.deepEqual(ok.seams, base.seams)
  const bad = viralMeasurements({ ...base, worst_shot: 2,
    shots: [{ ...base.shots[0], motion_at_sec: 20.5, motion_output: '0' }],
    seams: [null, ...[0, 20.5, Infinity].map(at_sec => ({ ...base.seams[0], at_sec }))],
  })
  assert.equal(bad.worstShot, undefined)
  assert.equal(bad.shots[0].motion_at_sec, undefined)
  assert.equal(bad.shots[0].motion_loss, undefined)
  assert.equal(bad.seams, undefined)
})

test('archived shot renders only offer offline review if every clip follows the original', async () => {
  const { viralOutputCheck } = await server.ssrLoadModule('/src/lib/viralHistory.ts')
  const { run, item } = fixture()
  run.app_id = 'viral-video'
  run.status = item.status = 'done'
  run.items = [item]
  run.meta.viral_stage = 'shot_render'
  run.meta.viral_shot_remake.render_mode = 'r2v'
  item.final = item.steps.at(-1).outputs
  item.steps.at(-1).result.url = item.final[0].url
  item.inputs.product = [{ kind: 'image', url: '/product.jpg' }]
  for (const n of run.graph.nodes.slice(0, 3)) n.inputs = [
    { arg: 'reference_images', from: 'slot:product' }, { arg: 'reference_videos', from: 'slot:ref_video' },
  ]
  assert.equal(viralOutputCheck(run).canCheck, true)
  assert.equal(viralOutputCheck({ ...run, work_id: 'work' }).canCheck, false)
  run.graph.nodes[2].inputs.pop()
  assert.equal(viralOutputCheck(run), undefined)
})

test('both server joins preserve exact cuts and a single source soundtrack', () => {
  const { join } = fixture()
  join.inputs.splice(2, 1)
  for (const key of ['viral_shot_durations', 'viral_durations']) {
    join.args = { audio_mode: 'source', [key]: [3, 4.5] }
    const inputs = boardInputs(join, { ref_video: ['mic'] }, { video1: 'x', video2: 'y' }, {})
    assert.deepEqual(inputs.map(i => i.edit?.sourceEnd), [3, 4.5, undefined])
    assert.deepEqual(inputs.at(-1), { port: 'soundtrack', elementId: 'mic' })
    assert.equal(timelineArgs(join).mute_audio, true)
    join.args.audio_mode = 'mute'
    assert.equal(boardInputs(join, { ref_video: ['mic'] }, {}, {}).length, 2)
    assert.equal(timelineArgs(join).mute_audio, true)
    join.args.audio_mode = 'generated'
    assert.equal(timelineArgs(join).mute_audio, undefined)
  }
})

test('reopened editor uses the actual final file, never queues generation, and exports subtitles', () => {
  const { run, item } = fixture()
  const doc = JSON.parse(JSON.stringify(buildBoardDoc(run, item, { editFilm: true })))
  const get = id => doc.elements.find(e => e.id === id)
  const op = doc.elements.find(e => e.args?.delivery_edit)
  const graph = readTimeline(op, get)
  assert.equal(graph.error, '')
  assert.deepEqual(graph.jobs.map(n => n.tool), ['concat_video'])
  assert.equal(graph.main.length, 5)
  assert.ok(graph.main.every(row => row.video.url === '/join.mp4' && row.done))
  assert.equal(graph.plan.duration, 362 / 24)
  assert.equal(buildOpRuns(op, get)[0].error, undefined)
  const srt = filmSrt(graph.plan.main, graph.main.map(r => r.link.subtitle))
  assert.match(srt, /00:00:12,000 --> 00:00:15,083\nLine 4/)
  const before = opSignature(op, get)
  op.inputs[0].edit.layers = [{ from: .2, to: 1.6, text: 'A' }]
  assert.notEqual(opSignature(op, get), before)
  const [a, b] = splitInput(op.inputs[0], graph.plan.duration, 1)
  assert.equal(a.edit.layers[0].to, 1)
  assert.equal(b.edit.layers[0].from, -.8)
  assert.equal(b.edit.trimIn, 1)
  assert.equal(b.edit.sourceEnd, 44 / 24)
})

test('a continuous long shot keeps its tail, speech and events across the model limit', () => {
  const shots = selectRemakeShots([{
    seconds: 20.5, camera: 'auto', speech: 'one two three four', action: 'show the back',
    events: [{ at: 10.25, note: 'turn' }, { at: 20, note: 'wave' }],
  }])
  assert.equal(shots.length, 2)
  assert.equal(shots[0].end, shots[1].start)
  assert.equal(shots[1].end, 20.5)
  assert.equal(shots[0].events, undefined)
  assert.deepEqual(shots[1].events.map(e => e.at), [0, 9.75])
  assert.equal(shots.map(s => s.speech).join(' '), 'one two three four')
})

test('retaking a completed reference clip offers only compatible providers and isolates its analysis', async () => {
  const { normalizeModels } = await server.ssrLoadModule('/src/lib/models.ts')
  const { completedTakeChoices } = await server.ssrLoadModule('/src/lib/viralRetry.ts')
  const models = normalizeModels([{
    id: 'argolink-video-kling-40-flash', code: 'argolink-video-kling-40-flash', modality: 'video',
    durations: [5, 10], max_refs: 7, max_reference_videos: 1, max_reference_video_seconds: 10,
    pricing: { second: { '720p': 0.14 } },
  }])
  const { run, item, join } = fixture()
  run.status = 'done'
  run.items = [item]
  join.args = { viral_durations: [5.125, 6.875, 3.083] }
  const target = run.graph.nodes[1]
  target.args = { model: 'wan', reference_start: 5.125, reference_end: 12, duration: 10 }
  target.inputs = [{ arg: 'prompt_in', from: 'node:analyze2' }, { arg: 'reference_videos', from: 'slot:ref_video' },
    { arg: 'reference_images', from: 'slot:product' }]
  run.graph.nodes.push({ tool: 'analyze_video', ref: 'analyze2' })
  const [offer] = completedTakeChoices(run, 'video2', models)
  assert.equal(offer.from, 'analyze2')
  assert.deepEqual(Object.keys(offer.overrides), ['analyze2', 'video2'])
  join.args.fps = 24
  join.args.viral_preview_first = true
  assert.equal(completedTakeChoices(run, 'video2', models).length, 0)
  const approved = deliveryPlan(run, item)
  assert.equal(takeAt(approved.takes, 1), undefined)
  assert.equal(takeAt(approved.takes, 5.125).ref, 'video2')
  assert.equal(approved.shots.length, 5)
  delete join.args.viral_preview_first
  target.args.duration = 11
  assert.equal(completedTakeChoices(run, 'video2', models).length, 0)
  target.args.duration = 10
  run.graph.nodes.push({ ref: 'duplicate', inputs: [{ from: 'node:video2' }] })
  assert.equal(completedTakeChoices(run, 'video2', models).length, 0)
})

test('measured speech survives editor restore and follows trim, speed, empty pauses and rewrites', async () => {
  const { spokenCues, spokenText } = await server.ssrLoadModule('/src/lib/spokenCaptions.ts')
  const { captionPages } = await server.ssrLoadModule('/src/lib/film/layers.ts')
  const { run, item } = fixture()
  const words = [
    { text: 'Try', start: .1, end: .3 },
    { text: 'it!', start: .6, end: .7 },
    { text: 'Now', start: 1.4, end: 1.6 },
    { text: '试', start: 2, end: 2.5 },
    { text: '试', start: 2.6, end: 2.8 },
  ]
  const doc = JSON.parse(JSON.stringify(buildBoardDoc(run, item, { editFilm: true, words })))
  const op = doc.elements.find(e => e.args?.delivery_edit)
  assert.equal(op.args.hide_captions, false)
  assert.equal(op.args.caption_style, 'highlight')
  const { main, jobs } = readTimeline(op, id => doc.elements.find(e => e.id === id))
  assert.deepEqual(jobs.map(n => n.tool), ['concat_video'])
  assert.deepEqual(main.map(r => r.link.subtitle), ['Try it! Now', '试试', '', '', ''])
  const span = { at: 5, from: .2, rate: 2, length: .4 }
  const srt = filmSrt([span], [main[0].link.subtitle], [main[0].edit])
  assert.match(srt, /00:00:05,000 --> 00:00:05,250\nTry it!/)
  assert.doesNotMatch(srt, /Now/)
  assert.match(filmSrt([span], ['Rewritten'], [main[0].edit]), /00:00:05,000 --> 00:00:05,400\nRewritten/)
  const cues = spokenCues({ at: 0, from: 0, length: 3, rate: 1 }, spokenText(words), words)
  assert.deepEqual(cues.map(c => c.text), ['Try it!', 'Now 试试'])
  const tokens = captionPages(cues[0].text, s => s.length, 80, 2, cues[0])[0].lines[0].tokens
  assert.ok(Math.abs(tokens[1].start - .5 / .6) < 1e-6)
  assert.equal(tokens[0].end < tokens[1].start, true)
})

test('offline Whisper import is local, respects the master clock and shares the editor SRT format', async () => {
  const { parseSpokenWords, cuesSrt, spokenTimeline } = await server.ssrLoadModule('/src/lib/spokenCaptions.ts')
  const words = [{ start: 0, end: .5, word: ' Hello' }, { start: .51, end: 1.03, word: 'there!' }]
  const expected = [{ start: 0, end: .5, text: 'Hello' }, { start: .51, end: 1, text: 'there!' }]
  for (const shape of [words, { words }, { segments: [{ words }] }, expected]) {
    assert.deepEqual(parseSpokenWords(JSON.stringify(shape), 1), expected)
  }
  for (const invalid of ['{', '[]', 'null', '{ "segments": [{}] }', JSON.stringify(words.reverse()),
    JSON.stringify([{ start: 0, end: 1.2, text: 'long' }]), JSON.stringify([{ start: 0, end: 0, word: 'empty' }])]) {
    assert.equal(parseSpokenWords(invalid, 1), undefined)
  }
  assert.deepEqual(parseSpokenWords(JSON.stringify([{ start: .2, end: .2, word: 'I' },
    { start: .2, end: .45, word: "can't" }]), 1), [{ start: .2, end: .45, text: "I can't" }])
  assert.equal(cuesSrt([{ at: 0, to: 1, text: 'Hello there!' }]),
    filmSrt([{ at: 0, from: 0, rate: 1, length: 1 }], ['Hello there!'], [{ spokenWords: expected }]))
  assert.equal(spokenTimeline([{ start: 0, end: 1 }], 30, expected).segments[0].words.length, 2)
})

test('director summary is bound to the selected movie and hides stale claims on a rejoin', async () => {
  const { directorOutcome } = await server.ssrLoadModule('/src/lib/viralHistory.ts')
  const url = '/storage/selected.mp4'
  const output = { kind: 'video', url }
  const join = { ref: 'finish', tool: 'concat_video', args: { viral_director: true }, inputs: [{ arg: 'clips', from: 'node:take2' }] }
  const result = { url, viral_director: { selected: 'motion', candidates: [{ method: 'original' }, { method: 'motion' }], retake: 'kept' },
    viral_review: { status: 'attention', issues: ['seam_jump'], shots: [{ start_sec: 0, end_sec: 6, sample_sec: 3 }] } }
  const item = { final: [output], steps: [
    { ref: 'take2', tool: 'generate_video', status: 'done', result: { continuation: { from: 'take1', at: 3.22 } } },
    { ...join, status: 'done', outputs: [output], result },
  ] }
  const run = { app_id: 'viral-video', status: 'done', items: [item], graph: { outputs: { final: 'node:finish' }, nodes: [join] } }
  assert.deepEqual(directorOutcome(run), {
    method: 'motion', versions: 2, links: 1, shots: 1, retake: 'kept', warning: '部分画面衔接仍有跳变',
  })
  for (const status of ['running', 'queued', 'failed']) assert.equal(directorOutcome({ ...run, status }), undefined)
  item.final = [{ ...output, url: '/storage/other.mp4' }]
  assert.equal(directorOutcome(run), undefined)
  item.final = [output]
  result.viral_director.selected = 'reframe'
  result.viral_director.candidates[1].method = 'reframe'
  result.viral_review.issues = ['speech_extra', 'seam_jump']
  assert.equal(directorOutcome(run).warning, '实录口播可能多出未计划的内容')
  result.viral_review.issues = ['blank_frames']
  assert.equal(directorOutcome(run).warning, '部分画面可能为空白')
  result.viral_director.selected = 'cuts'
  assert.equal(directorOutcome(run), undefined)
})
