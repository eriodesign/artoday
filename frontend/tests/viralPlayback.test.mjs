import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { createTestServer } from './testServer.mjs'

const server = await createTestServer()
after(() => server.close())
const { segmentAt, playbackRatio, toVideoTime, toSourceTime, playbackCues } =
  await server.ssrLoadModule('/src/lib/viralPlayback.ts')
const { watchMediaPair, watchFirstFrame, bufferedPercent } = await server.ssrLoadModule('/src/lib/viralMediaPair.ts')

const spans = [
  { start: 0, end: 9.4, targetStart: 0, targetEnd: 9.4 },
  { start: 9.4, end: 20.5, targetStart: 9.4, targetEnd: 14.95 },
  { start: 20.5, end: 26.47, targetStart: 14.95, targetEnd: 20.92 },
]

test('reference and edit clocks respect take boundaries and fractional durations', () => {
  assert.equal(segmentAt(spans, 9.399), 0)
  assert.equal(segmentAt(spans, 9.4), 1)
  assert.equal(segmentAt(spans, 26.47), 2)
  assert.equal(toVideoTime(spans, 20.5), 14.95)
  assert.equal(toSourceTime(spans, 14.95), 20.5)
  assert.ok(Math.abs(playbackRatio(spans[1]) - .5) < 1e-8)
  for (const t of [0, 4, 9.4, 11, 20.49, 20.5, 26, 26.47]) {
    assert.ok(Math.abs(toSourceTime(spans, toVideoTime(spans, t)) - t) < 1e-8)
  }
})

test('a standalone preview starts at zero and its padded tail cannot seek into another take', () => {
  const take = spans[1]
  assert.equal(toVideoTime(spans, take.start, take), 0)
  assert.equal(toSourceTime(spans, 0, take), take.start)
  assert.equal(toSourceTime(spans, 8, take), take.end)
  assert.ok(Math.abs(toVideoTime(spans, 12, take) - 1.3) < 1e-8)
})

test('authored shot offsets are relative to the edit, never to the next reference segment', () => {
  const shot = { camera: 'auto', action: 'turn', speech: '' }
  const shots = [{ ...shot, seconds: 9.4 }, { ...shot, seconds: 5.55, events: [{ at: 1, note: 'lift' }] },
    { ...shot, seconds: 5.97 }]
  const run = {
    items: [{ inputs: { ref_video: [{ url: '/ref.mp4' }], product: [{ url: '/product.png' }] } }],
    meta: { viral_video: { duration: 20.92, controls: { followSource: true, shots } } },
  }
  const points = playbackCues(run, spans)
  assert.deepEqual(points.map(v => v.note), ['turn', 'lift', 'turn'])
  assert.ok(Math.abs(points[1].time - 11.4) < 1e-8)
  assert.equal(points[2].time, 20.5)
  delete run.meta.viral_video.controls.shots
  assert.deepEqual(playbackCues(run, spans), [])
})

class Video extends EventTarget {
  paused = true
  readyState = 4
  event(type) { this.dispatchEvent(new Event(type)) }
  async play() { this.paused = false }
  pause() {
    if (this.paused) return
    this.paused = true
    queueMicrotask(() => this.event('pause'))
  }
  load() {
    this.readyState = 0
    this.event('loadstart')
  }
}

test('buffer reporting ignores gaps and waits for measurable media', () => {
  const video = new Video()
  video.buffered = { length: 2, start: i => [0, 8][i], end: i => [2, 10][i] }
  assert.equal(bufferedPercent(video), null)
  video.duration = 10
  assert.equal(bufferedPercent(video), 40)
  video.buffered = { length: 0 }
  assert.equal(bufferedPercent(video), null)
})

test('first frame waits through slow transfers, then retries an unavailable file just once', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const video = new Video()
  video.readyState = 0
  const stages = []
  const stop = watchFirstFrame(video, stage => stages.push(stage))
  for (let i = 0; i < 10; i++) {
    t.mock.timers.tick(3000)
    video.event('progress')
  }
  assert.deepEqual(stages, ['loading'])
  video.error = { code: 4 }
  video.event('error')
  video.event('error')
  t.mock.timers.tick(1800)
  video.event('error')
  t.mock.timers.tick(30000)
  assert.deepEqual(stages, ['loading', 'retrying', 'loading', 'error'])
  stop()
})

test('replacing a failed video cancels retries, and seeking never resets first-frame readiness', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const video = new Video()
  const stages = []
  const report = stage => stages.push(stage)
  video.error = { code: 2 }
  watchFirstFrame(video, report)()
  video.error = null
  const stop = watchFirstFrame(video, report)
  t.mock.timers.tick(30000)
  video.event('seeking')
  video.event('canplay')
  video.error = { code: 2 }
  video.event('error')
  t.mock.timers.tick(30000)
  assert.deepEqual(stages, ['retrying', 'ready', 'error'])
  stop()
})

test('the pair waits for the second decoder and holds both clocks until the latest seek resolves', async () => {
  const source = new Video(), output = new Video()
  output.readyState = 0
  let state
  const pair = watchMediaPair(source, output, next => { state = next })
  pair.play()
  assert.equal(state.output, 'loading')
  assert.ok(source.paused && output.paused)
  output.readyState = 4
  output.event('canplay')
  assert.ok(!source.paused && !output.paused)
  source.event('waiting')
  await Promise.resolve()
  assert.ok(source.paused && output.paused && state.playing)
  output.seeking = true
  output.event('seeking')
  source.event('canplay')
  output.event('seeked') // an earlier point resolved while another seek is pending
  assert.equal(state.output, 'seeking')
  assert.ok(source.paused && output.paused)
  output.seeking = false
  output.event('seeked')
  assert.ok(!source.paused && !output.paused)
  output.event('waiting')
  pair.pause()
  output.event('canplay')
  assert.ok(source.paused && output.paused && !state.playing)
  pair.dispose()
})

test('only the failed side reloads and a stale play rejection cannot poison its replacement', async () => {
  const source = new Video(), output = new Video()
  let state, reject
  const pair = watchMediaPair(source, output, next => { state = next })
  output.play = () => new Promise((_, no) => { reject = no })
  pair.play()
  output.event('error')
  assert.equal(state.output, 'error')
  assert.ok(source.paused && !state.playing)
  pair.reload('output')
  assert.equal(state.output, 'loading')
  assert.equal(source.readyState, 4)
  output.readyState = 4
  output.event('loadeddata')
  reject(new Error('interrupted by reload'))
  await Promise.resolve()
  assert.equal(state.output, 'ready')
  pair.dispose()
  source.event('waiting')
  assert.equal(state.source, 'ready')
})

test('a silent startup reconnects once, stops the spinner and still accepts a late frame', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const video = new Video()
  video.readyState = 0
  const stages = []
  const stop = watchFirstFrame(video, stage => stages.push(stage))
  t.mock.timers.tick(5000)
  t.mock.timers.tick(10000)
  t.mock.timers.tick(60000)
  assert.deepEqual(stages, ['loading', 'retrying', 'loading', 'timeout'])
  video.readyState = 2
  video.event('loadeddata')
  assert.equal(stages.at(-1), 'ready')
  stop()
})

test('late and disposed preview requests cannot replace the active film', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  for (const replaced of [true, false]) {
    const video = new Video()
    video.readyState = 0
    let resolve, active
    const stop = watchFirstFrame(video, () => {}, signal => {
      active = signal
      return new Promise(r => { resolve = r })
    })
    t.mock.timers.tick(5000)
    assert.equal(active.aborted, false)
    if (replaced) stop()
    else {
      video.readyState = 2
      video.event('loadeddata')
    }
    assert.equal(active.aborted, true)
    resolve(new Blob(['late']))
    await Promise.resolve()
    assert.equal(video.src, undefined)
    if (!replaced) stop()
  }
})

test('buffer stalls use the cached copy once and revoke it on unmount', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const video = new Video()
  const stages = []
  const revoke = t.mock.method(URL, 'revokeObjectURL')
  const stop = watchFirstFrame(video, stage => stages.push(stage), async () => new Blob(['film']))
  video.readyState = 1
  video.event('waiting')
  t.mock.timers.tick(5000)
  await Promise.resolve()
  assert.match(video.src, /^blob:/)
  video.event('loadstart')
  video.readyState = 3
  video.event('canplay')
  assert.deepEqual(stages, ['ready', 'retrying', 'loading', 'ready'])
  stop()
  assert.equal(revoke.mock.calls[0].arguments[0], video.src)
})

test('a silent reference releases the playable edit and rejoins when data arrives', () => {
  const source = new Video(), output = new Video()
  source.readyState = 0
  let state
  const pair = watchMediaPair(source, output, next => { state = next })
  pair.play()
  assert.ok(output.paused)
  pair.timeout('source')
  assert.equal(state.source, 'error')
  assert.ok(!output.paused && source.paused)
  source.readyState = 4
  source.event('canplay')
  assert.ok(!source.paused && !output.paused)
  output.event('waiting')
  pair.timeout('output')
  assert.ok(!state.playing && source.paused)
  pair.dispose()
})
