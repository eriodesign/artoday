import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createTestServer } from './testServer.mjs'

const server = await createTestServer()
const { speechMatchesScript, spokenTimeline, spokenCues, spokenText } = await server.ssrLoadModule('/src/lib/spokenCaptions.ts')
const { buildBoardDoc } = await server.ssrLoadModule('/src/lib/runToBoard.ts')
const { readTimeline } = await server.ssrLoadModule('/src/lib/videoGraph.ts')
const { filmSrt } = await server.ssrLoadModule('/src/lib/film/layers.ts')

test('measured words move shared edit points between words without dropping frames or audio', () => {
  const shots = [{ seconds: 5.125 }, { seconds: 6.875 }, { seconds: 3.083 }]
  const duration = 362 / 24
  const run = {
    graph: { outputs: { final: 'node:join' }, nodes: [{ ref: 'join', tool: 'concat_video', args: { fps: 24 } }] },
    meta: { viral_shot_remake: { shots } },
  }
  const item = {
    inputs: {}, steps: [{ ref: 'join', tool: 'concat_video', status: 'done', result: { duration },
      outputs: [{ kind: 'video', url: '/join.mp4', width: 720, height: 1280 }] }],
  }
  const words = [
    { start: 4.8, end: 5.21, text: 'Spin.' },
    { start: 5.35, end: 5.7, text: 'Yes!' },
    { start: 11.92, end: 12.2, text: 'Down' },
    { start: 14.8, end: duration, text: 'now!' },
  ]
  const build = words => {
    const doc = JSON.parse(JSON.stringify(buildBoardDoc(run, item, { editFilm: true, words })))
    return readTimeline(doc.elements.find(e => e.args?.delivery_edit), id => doc.elements.find(e => e.id === id))
  }
  const timeline = build(words)
  assert.equal(timeline.error, '')
  assert.equal(timeline.plan.duration, duration)
  assert.deepEqual(timeline.main.map(r => r.link.subtitle), ['Spin.', 'Yes!', 'Down now!'])
  assert.deepEqual(timeline.main.map(r => r.edit.trimIn), [0, 126 / 24, 286 / 24])
  assert.deepEqual(timeline.main.map(r => r.edit.sourceEnd), [126 / 24, 286 / 24, duration])
  assert.deepEqual(timeline.jobs.map(j => j.tool), ['concat_video'])
  const srt = filmSrt(timeline.plan.main, timeline.main.map(r => r.link.subtitle), timeline.main.map(r => r.edit))
  assert.match(srt, /00:00:04,800 --> 00:00:05,210\nSpin\./)
  assert.match(srt, /00:00:11,920 --> 00:00:12,200\nDown/)
  assert.match(srt, /00:00:14,800 --> 00:00:15,083\nnow!/)
  assert.deepEqual(build().main.map(r => r.edit.sourceEnd), [5.125, 12, duration])
})

test('no nearby pause preserves the cut and assigns one subtitle by greatest overlap', () => {
  const shots = [{ start: 0, end: 2 }, { start: 2, end: 4 }]
  const words = [{ start: 1.6, end: 3, text: 'over the cut' }, { start: 3, end: 3.8, text: 'now' }]
  const { segments, unresolved, changes } = spokenTimeline(shots, 30, words)
  assert.deepEqual(segments.map(s => s.words), [[], words])
  assert.deepEqual(unresolved, [2])
  assert.deepEqual(changes, [])
  assert.equal(segments[1].start, 2)
  const cue = spokenCues({ from: 2, rate: 2, length: 1 }, spokenText(words), words)[0]
  assert.equal(cue.start, 0)
  assert.ok(Math.abs(cue.end - .9) < 1e-6)
})

test('a missing closing word, repeated line or an empty recording cannot receive a clean match badge', () => {
  const result = { words: [{ text: 'hello', start: 0, end: 1 }], lines: [{ at: 0, to: 1 }],
    match: { script: 10, heard: 10, matched: 10, missing: [], extra: [], share: 1 } }
  assert.equal(speechMatchesScript(result), true)
  for (const diff of [
    { matched: 9, share: .9, missing: ['today'] }, { repeated: ['hello'] }, { heard: 11, extra: ['now'] },
    { said: [{ script: '15', heard: '50' }] },
  ]) assert.equal(speechMatchesScript({ ...result, match: { ...result.match, ...diff } }), false)
  assert.equal(speechMatchesScript({ ...result, lines: [null] }), false)
  assert.equal(speechMatchesScript({ ...result, silent: true }), false)
})

test('short Mandarin sentences do not acquire spaces after punctuation or merge across a full stop', () => {
  const words = ['好，', '看这里。', '转身！'].map((text, i) => ({ start: i * .3, end: i * .3 + .25, text }))
  assert.equal(spokenText(words), '好，看这里。转身！')
  const cues = spokenCues({ from: 0, rate: 1, length: 2 }, spokenText(words), words)
  assert.deepEqual(cues.map(c => c.text), ['好，看这里。', '转身！'])
})

test('a shared timestamp cannot erase the previous sentence after a trim', () => {
  const words = [{ start: .1, end: .6, text: 'Look!' }, { start: .4, end: 1, text: 'Yes.' }]
  const cues = spokenCues({ from: .5, rate: 1, length: 1 }, spokenText(words), words)
  assert.deepEqual(cues.map(c => [c.text, c.start, c.end]), [['Look! Yes.', 0, .5]])
})

test('long lines are balanced without leaving one flashing word or changing the word clock', () => {
  const words = 'ear and they actually stay there even when I move.'.split(' ')
    .map((text, i) => ({ start: i / 4, end: (i + 1) / 4, text }))
  const cues = spokenCues({ from: 0, rate: 1, length: 3 }, spokenText(words), words)
  assert.equal(cues.length, 2)
  assert.ok(cues.every(c => c.words.length > 1 && c.end - c.start >= .75))
  assert.deepEqual(cues.flatMap(c => c.words), words)
})
