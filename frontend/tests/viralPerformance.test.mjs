import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createTestServer } from './testServer.mjs'

const server = await createTestServer()
const { withReferenceCues, validPerformance } = await server.ssrLoadModule('/src/lib/viralPerformance.ts')
const { viralDirectionPrompt, measuredViralShots, defaultViralDirection } = await server.ssrLoadModule('/src/lib/viralDirection.ts')
const { viralSegments } = await server.ssrLoadModule('/src/lib/viralTiming.ts')
const { viralRunMeta, viralFormFromRun, viralReviewPlan } = await server.ssrLoadModule('/src/lib/viralHistory.ts')

const cuts = [
  { start: 0, end: 2, performance: { audio: 'none', motion_peaks: [1.4] } },
  { start: 2, end: 5, performance: {
    audio: 'mixed', quiet: [{ start: 2.45, end: 2.81 }], motion_peaks: [2.511, 4.7],
    energy_peaks: [2.9, 3.77], pitch_hz: { low: 160, median: 204, high: 285, contour: [190, 276, 182] },
  } },
]
const shot = (seconds, patch) => ({ seconds, action: '', speech: '', camera: 'auto', ...patch })
const prompt = (shots, patch) => viralDirectionPrompt({
  ...defaultViralDirection(5), followSource: true, customShots: true, shots, ...patch,
})

test('mixed audio measurements retain original timing and never invent accent, emotion or spoken words', () => {
  const shots = withReferenceCues(measuredViralShots(cuts, 5, true), cuts, true)
  const result = prompt(shots)
  assert.match(result, /Shot 1 .*Motion peaks 1.4s\.$/m)
  assert.match(result, /Quiet mix 2.45-2.81s\. Motion peaks 2.511s, 4.7s\. Mix peaks 2.9s, 3.77s\. Mix pitch over thirds 190\/276\/182 Hz/)
  assert.doesNotMatch(result, /Accent:|Tone:|Spoken words/)
  assert.doesNotMatch(prompt(shots, { style: ['lighting'] }), /Quiet mix|Motion peaks|Mix pitch|Mix peaks/)
  assert.doesNotMatch(prompt(withReferenceCues(shots, [], true)), /Quiet mix|Motion peaks|Mix pitch|Mix peaks/)
})

test('source windows are projected into a shortened shot and can be replayed at the original time', () => {
  const shots = withReferenceCues(measuredViralShots(cuts, 10), cuts, false)
  assert.equal(shots[1].seconds, 6)
  assert.deepEqual(shots[1].cues.quiet, [{ start: .9, end: 1.62 }])
  const { motion, scale, origin } = shots[1].cues
  assert.equal(origin + motion[0] / scale, 2.511)
  const newCuts = withReferenceCues([shot(2.5), shot(2.5)], cuts, true)
  assert.deepEqual(newCuts[1].cues.quiet, [{ start: 0, end: .31 }])
  assert.equal(newCuts[1].cues.pitch, undefined)
})

test('manual edits win per shot, cue seconds use the clip clock, and only manual values enter metadata', () => {
  const custom = { accent: 'US English', tone: 'Quiet', pauses: '0.3–0.5, 1.8-2', actionBeats: '0.4，1.2', speech: 'Hello!' }
  const shots = withReferenceCues([shot(2), shot(3, custom)], cuts, true)
  const result = prompt(shots)
  assert.match(result, /Shot 2 .*Accent: "US English". Tone: "Quiet". Pause 2.3-2.5s, 3.8-4s. Action beats 2.4s, 3.2s.*Spoken words \(verbatim\): "Hello!"\.$/)
  assert.doesNotMatch(result, /Quiet mix|Mix pitch|2.511/)
  const direction = { ...defaultViralDirection(5), customShots: true, followSource: true, shots }
  const meta = { viral_video: viralRunMeta({ direction, duration: 5 }, true) }
  assert.ok(!JSON.stringify(meta).includes('cues'))
  const run = { meta, items: [{ inputs: { product: [{ url: '/test.jpg' }], ref_video: [{ url: '/ref.mp4' }] } }] }
  assert.deepEqual(viralFormFromRun(run).direction.shots[1], shot(3, custom))
  assert.deepEqual(viralReviewPlan(run)[1], shot(3, custom))
})

test('a continuous performance split into two requests does not duplicate actions or lose a pause across the seam', () => {
  const source = shot(20, { pauses: '9.6-10.2', actionBeats: '1,9.91,10,11.2' })
  const [a, b] = viralSegments([source], { durations: [10, 15] })
  assert.match(prompt(a.shots), /Pause 9.6-10s. Action beats 1s, 9.91s/)
  assert.match(prompt(b.shots), /Pause 0-0.2s. Action beats 0s, 1.2s/)
})

test('reject inverted, overlapping, malformed, out-of-shot and duplicate times without discarding user edits', () => {
  for (const pauses of ['1-0.2', '.2-.4,.3-.7', '0.8-1.1', 'hi', '-1', '1', '0.3-0.3', '0.3-0.6-']) {
    assert.equal(validPerformance(shot(1, { pauses })), false, pauses)
  }
  for (const actionBeats of ['1', '1.2', '0.5,0.3', '0.2,0.2', '0.1234', '-0.2']) {
    assert.equal(validPerformance(shot(1, { actionBeats })), false, actionBeats)
  }
  assert.ok(validPerformance(shot(1, { pauses: '.1-.2, 0.3-1', actionBeats: '0, .999' })))
})

test('audio-assisted interpretation respects edits, original dialogue, language and source cut boundaries', async () => {
  const { applyPerformance } = await server.ssrLoadModule('/src/lib/viralPerformance.ts')
  const shots = [shot(1, { action: 'Keep this', speech: 'My line', tone: 'Dry' }), shot(2), shot(2)]
  const cue = { accent: 'Regional', tone: 'Excited', action: 'Look away', speech: 'Never use this' }
  const result = [
    { ...cue, start: 0, end: 1, language: 'en-US' },
    { ...cue, start: 1, end: 3, language: 'es' },
    { ...cue, start: 3, end: 5, language: 'und' },
  ]
  const next = applyPerformance(shots, result, 'en')
  assert.deepEqual(next[0], { ...shots[0], accent: 'Regional', accentLanguage: 'en' })
  assert.deepEqual(next[1], { ...shots[1], action: 'Look away', tone: 'Excited' })
  assert.deepEqual(next[2], { ...shots[2], action: 'Look away' })
  assert.deepEqual(applyPerformance(next, result, 'en'), next)
  assert.equal(applyPerformance(shots, [], 'en'), undefined)
  assert.equal(applyPerformance(shots, [{ ...result[0], start: .1 }, ...result.slice(1)], 'en'), undefined)
  assert.equal(applyPerformance([shot(.8), shot(2.2), shot(2)], result, 'en'), undefined)
  assert.equal(shots[0].accent, undefined)
})

test('line breaks bind speech to explicit pause windows once, including leading and trailing silence', () => {
  const take = shot(3, { pauses: '0-0.3,1.4-1.6,2.9-3', speech: 'First.\nSecond!' })
  const result = prompt([shot(2), take])
  assert.match(result, /One spoken line per window in order: 2.3-3.4s, 3.6-4.9s/)
  assert.equal(result.match(/First\./g)?.length, 1)
  assert.doesNotMatch(prompt([shot(2), { ...take, speech: 'One line' }]), /One spoken line/)
  assert.doesNotMatch(prompt([shot(2), { ...take, fragmentOffset: 0 }]), /One spoken line/)
})

test('a forced provider seam follows a breath without moving a cut or increasing duration tiers', () => {
  const take = shot(19, {
    pauses: '9.0-9.4', speech: 'Look!\nWatch how these twists move when I turn around.',
    actionBeats: '8.5,10.2',
  })
  const [a, b] = viralSegments([take])
  assert.deepEqual([a.start, a.end, b.start, b.end], [0, 9.2, 9.2, 19])
  assert.deepEqual([a.duration, b.duration], [10, 10])
  assert.deepEqual([a.shots[0].speech, b.shots[0].speech], take.speech.split('\n'))
  assert.match(prompt(a.shots), /Pause 9-9.2s\. One spoken line per window in order: 0-9s\./)
  assert.match(prompt(b.shots), /Pause 0-0.2s\. One spoken line per window in order: 0.2-9.8s\..*Action beats 1s/)
  const [c, d] = viralSegments([{ ...take, seconds: 20 }])
  assert.deepEqual([c.end, d.end, c.duration, d.duration], [10, 20, 10, 10])
  assert.equal(c.shots[0].speech, 'Look!\nWatch')
  assert.equal(d.shots[0].speech, 'how these twists move when I turn around.')
  assert.match(prompt(c.shots), /0-9s, 9.4-10s/)
  assert.match(prompt(d.shots), /0-10s/)
})

test('recommended seams use measured mixed-track pauses only when no authored pauses exist', () => {
  const cues = { audio: 'mixed', quiet: [{ start: 9.7, end: 10 }, { start: 9.3, end: 9.4 }], energy: [], motion: [] }
  const run = patch => viralSegments([shot(19, { cues, ...patch })])[0].end
  assert.equal(run({}), 9.85)
  assert.equal(run({ pauses: '9-9.2' }), 9.1)
  assert.equal(run({ cues: { ...cues, audio: 'none' } }), 9.5)
  assert.equal(viralSegments([shot(9, { cues }), shot(10)])[0].end, 9)
  const long = shot(18, { pauses: '9.3-9.7' })
  assert.equal(viralSegments([long])[0].end, 9.5)
  assert.equal(viralSegments([long], { billReferenceVideo: true })[0].end, 9)
})
