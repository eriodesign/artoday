import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createTestServer } from './testServer.mjs'

const server = await createTestServer()
const { createFilmPainter } = await server.ssrLoadModule('/src/lib/filmFrame.ts')
const { arrangeTimeline } = await server.ssrLoadModule('/src/lib/timeline.ts')
const { TRANSITION_NAMES } = await server.ssrLoadModule('/src/lib/film/transitions.ts')

const { stretchAudio } = await server.ssrLoadModule('/src/lib/filmTempo.ts')

function film(edits, inserts = [], fps = 30) {
  const plan = arrangeTimeline(edits.map(edit => ({ duration: 2, edit })), inserts)
  return createFilmPainter(plan, { edits, inserts, fps })
}

test('the transition clock never leaks discarded frames before or after a cut', () => {
  const painter = film([{ trimIn: .25, trimOut: .25, rate: 1.5 }, {
    trimIn: .5, trimOut: .5, transitionIn: { kind: 'dissolve', frames: 12 },
  }])
  for (let i = 0; i < 60; i++) {
    const frames = painter.at(i / 30)
    assert.equal(frames.length, i >= 24 && i < 36 ? 2 : 1)
    for (const p of frames) {
      const expected = p.index ? Math.max(i - 30, 0) / 30 : Math.min(i, 29) / 30
      assert.equal(p.elapsed, expected)
      assert.equal(p.position, p.index ? .5 + expected : .25 + expected * 1.5)
    }
  }
  assert.deepEqual(painter.at(2), painter.at(59 / 30))
  assert.deepEqual(painter.at(-1), painter.at(0))
  assert.equal(painter.at(1)[0].position, 1.7)
})

test('overlapping one-sided transitions partition the project once, without duplicated timestamps', () => {
  const painter = film([{ trimOut: 1 }, {
    trimOut: 1, transitionIn: { kind: 'slide', side: 'after', frames: 22 },
  }, { trimOut: 1, transitionIn: { kind: 'flash', side: 'before', frames: 22 } }])
  assert.deepEqual(painter.sections.map(s => [s.from, s.to]), [[0, 30], [30, 52], [52, 60], [60, 90]])
  assert.deepEqual(painter.at(51 / 30).map(p => p.index), [0, 1])
  assert.deepEqual(painter.at(52 / 30).map(p => p.index), [1, 2])
})

test('cross-cut insert keeps its local look, fade, camera and speed while the subtitle clock advances', () => {
  const painter = film([{}, { transitionIn: { kind: 'wipe', frames: 20 } }], [
    { duration: 3, edit: { at: 1.5, length: 1, trimIn: .2, rate: 2, fade: .4, look: 'mono', camera: { zoom: .5 } } },
  ])
  assert.deepEqual(painter.at(2), [{ index: 1, overlay: 0, position: 1.2, rate: 2, elapsed: 0 }])
  assert.equal(painter.at(1.9)[0].elapsed, 1.9)
  assert.equal(painter.at(2.5)[0].overlay, -1)
  const ctx = { canvas: { width: 320, height: 180 }, save() {}, restore() {}, translate() {}, fillRect() {},
    scale(x) { this.zoom = x }, drawImage() {} }
  painter.paint(ctx, 1.7, () => ({ videoWidth: 320, videoHeight: 180 }))
  assert.equal(ctx.globalAlpha, .5)
  assert.equal(ctx.filter, 'grayscale(1)')
  assert.equal(ctx.zoom, 1.1)
  painter.paint(ctx, 2.1, () => ({ naturalWidth: 320, naturalHeight: 180 }))
  assert.equal(ctx.globalAlpha, 1)
  assert.equal(ctx.zoom, 1.3)
})

test('all transitions accept decoded and live sources with a single reused scratch canvas', () => {
  let allocated = 0
  const scratch = { canvas: { width: 0, height: 0 }, fillRect() {}, save() {}, restore() {}, translate() {}, scale() {}, drawImage() {} }
  const ctx = { ...scratch, canvas: { width: 320, height: 180 }, beginPath() {}, rect() {}, clip() {}, rotate() {}, arc() {} }
  const old = globalThis.document
  globalThis.document = { createElement() { allocated++; return { getContext: () => scratch } } }
  try {
    const painter = film([{}, ...TRANSITION_NAMES.map(kind => ({ transitionIn: { kind, frames: 10 } }))])
    const seen = new Set()
    for (let i = 0; i < TRANSITION_NAMES.length; i++) {
      for (let k = -5; k < 5; k++) {
        const t = 2 * (i + 1) + k / 30
        const requested = painter.at(t)
        painter.paint(ctx, t, p => {
          assert.ok(requested.some(r => r.index === p.index && r.position === p.position))
          seen.add(p.index)
          return p.index % 2 ? { displayWidth: 180, displayHeight: 320, draw() {} } : { videoWidth: 320, videoHeight: 180 }
        })
      }
    }
    assert.equal(allocated, 1)
    assert.equal(seen.size, TRANSITION_NAMES.length + 1)
  } finally {
    if (old === undefined) delete globalThis.document
    else globalThis.document = old
  }
})

test('retiming preserves pitch and stereo phase, including slow motion and right-only audio', async () => {
  const sr = 48000
  const tone = Float32Array.from({ length: sr / 2 }, (_, i) => Math.sin(440 * i * Math.PI * 2 / sr))
  for (const rate of [.25, .5, 1.5, 2, 4]) {
    const left = new Float32Array(tone.length / rate)
    const right = new Float32Array(left.length)
    const silent = rate === .5
    await stretchAudio([tone.map(x => silent ? 0 : -x), tone], [left, right], rate, sr)
    let crossings = 0
    for (let i = 1; i < right.length; i++) {
      if (right[i] > 0 && right[i - 1] <= 0) crossings++
      assert.ok(Math.abs(silent ? left[i] : right[i] + left[i]) < 1e-6)
    }
    const observed = crossings * sr / right.length
    assert.ok(Math.abs(observed - 440) <= 10, 'Observed ' + observed + ' Hz at ' + rate + '×')
  }
})

test('timing a short silent trim writes exactly the requested samples', async () => {
  for (const rate of [.25, 1.25, 4]) {
    const input = new Float32Array(600)
    const output = new Float32Array(Math.round(input.length / rate)).fill(NaN)
    await stretchAudio([input], [output], rate, 48000)
    assert.ok(output.every(value => value === 0))
  }
})
