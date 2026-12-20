import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createTestServer } from './testServer.mjs'

// Contract tests for the timeline effects: shot transitions, camera moves,
// text-layer motion and loops, captions and SRT, and the spoken-line budget.

const server = await createTestServer()
const load = name => server.ssrLoadModule('/src/lib/' + name + '.ts')
const {
  TRANSITION_NAMES, TRANSITION_DEFAULTS, DIRECTED_TRANSITIONS, ONE_SIDED_TRANSITIONS, transitionFrames, resolveTransition,
  timelineTransitions, transitionProgress, transitionState, compactTransition, ease, clamp01, hash01, coverScale,
} = await load('film/transitions')
const { cameraAt, splitCamera, cameraPeak, edgeShown, STILL_CAMERA } = await load('film/camera')
const { filmMotionState, motionName, motionSeconds, IDENTITY_MOTION, MOTION_DEFAULTS } = await load('film/motion')
const { loopState, IDENTITY_LOOP, LOOP_DEFAULTS, LOOP_AMOUNT_RANGE } = await load('film/loop')
const { splitLayers, counterText, captionPages, paintLayers, paintCaption, filmSrt } = await load('film/layers')
const { spokenChars, wideText, speechRate, shotSpeechFits, narrationFit } = await load('narrationBudget')
const { splitInput } = await load('videoGraph')
const { cuesSrt } = await load('spokenCaptions')

const canvas = { width: 1080, height: 1920 }
const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps

test('the kind list, defaults and easing vocabulary', () => {
  assert.deepEqual([...TRANSITION_NAMES], ['fade', 'flash', 'dissolve', 'wipe', 'slide', 'zoom', 'spin', 'blur', 'glitch', 'shake', 'whip'])
  assert.deepEqual([...DIRECTED_TRANSITIONS], ['slide', 'whip'])
  assert.deepEqual(new Set(ONE_SIDED_TRANSITIONS), new Set(['blur', 'zoom', 'shake', 'flash', 'whip', 'glitch', 'fade', 'spin']))
  for (const kind of TRANSITION_NAMES) {
    const base = TRANSITION_DEFAULTS[kind]
    assert.equal(transitionFrames(kind, 60), 2 * transitionFrames(kind, 30))
    assert.equal(transitionFrames(kind, 24), Math.max(1, Math.round(base.frames * .8)))
    assert.equal(base.direction, 'left')
    assert.equal(base.mode, 'push')
  }
  for (const kind of ['linear', 'in', 'out', 'in-out']) {
    assert.equal(ease(kind, 0), 0)
    assert.equal(ease(kind, 1), 1)
    assert.equal(ease(kind, -3), 0)
    assert.equal(ease(kind, 9), 1)
    let last = 0
    for (let i = 1; i <= 100; i++) {
      const v = ease(kind, i / 100)
      assert.ok(v >= last)
      last = v
    }
  }
  assert.equal(ease('in-out', .5), .5)
  for (const t of [.1, .3, .45]) assert.ok(near(ease('in-out', t) + ease('in-out', 1 - t), 1))
  assert.ok(ease('in', .3) < .3 && ease('out', .3) > .3)
  assert.equal(clamp01(NaN), 0)
  assert.equal(clamp01(1.5), 1)
  for (const i of [0, 1, 2, 999, -7]) {
    const v = hash01(i)
    assert.ok(v >= 0 && v < 1)
    assert.equal(v, hash01(i))
  }
  assert.notEqual(hash01(1), hash01(2))
  assert.equal(coverScale(0, canvas), 1)
  assert.ok(near(coverScale(90, canvas), 1920 / 1080))
  assert.ok(coverScale(20, canvas) > 1)
})

test('resolving stored transitions', () => {
  const dissolve = resolveTransition({ kind: 'dissolve' }, 90, 90, 90, 30)
  assert.equal(dissolve.a, 84)
  assert.equal(dissolve.frames, 12)
  assert.equal(dissolve.boundary, 90)
  assert.equal(dissolve.direction, 'left')
  assert.equal(dissolve.side, 'both')
  assert.equal(dissolve.strength, 1)
  assert.equal(dissolve.ease, 'in-out')
  const long = resolveTransition({ kind: 'wipe', frames: 999 }, 30, 30, 90, 30)
  assert.equal(long.frames, 30)
  assert.equal(long.a, 15)
  const after = resolveTransition({ kind: 'blur', side: 'after', frames: 6 }, 90, 90, 90, 30)
  assert.deepEqual([after.a, after.ease], [90, 'out'])
  const before = resolveTransition({ kind: 'blur', side: 'before', frames: 6 }, 90, 90, 90, 30)
  assert.deepEqual([before.a, before.ease], [84, 'in'])
  assert.equal(resolveTransition({ kind: 'fade' }, 0, 0, 90, 30), undefined)
  assert.equal(resolveTransition({ kind: 'morph' }, 90, 90, 90, 30), undefined)
  assert.equal(resolveTransition({ kind: 'fade' }, 80, 90, 90, 30), undefined)
  assert.equal(resolveTransition({ kind: 'fade', frames: 0 }, 90, 90, 90, 30).frames, 12)
  assert.equal(resolveTransition({ kind: 'fade', frames: 3.6 }, 90, 90, 90, 30).frames, 4)
  assert.equal(resolveTransition({ kind: 'fade', frames: NaN }, 90, 90, 90, 60).frames, 24)
  const explicit = resolveTransition({ kind: 'slide', ease: 'linear', side: 'after', via: 'white', mode: 'cover', strength: 2 }, 90, 90, 90, 30)
  assert.deepEqual([explicit.ease, explicit.via, explicit.mode, explicit.strength], ['linear', 'white', 'cover', 2])

  const spans = [{ at: 0, length: 3 }, { at: 3, length: 3 }]
  const edits = [{}, { transitionIn: { kind: 'slide' } }]
  const resolved = timelineTransitions(spans, edits, 30)
  assert.equal(resolved.length, 2)
  assert.equal(resolved[0], undefined)
  assert.deepEqual([resolved[1].boundary, resolved[1].frames, resolved[1].a], [90, 10, 85])
  assert.equal(timelineTransitions(spans, [{ transitionIn: { kind: 'fade' } }], 30)[0], undefined)
  assert.equal(timelineTransitions(spans, [{}, {}], 30)[1], undefined)
})

test('progress steps evenly and peaks at the cut for one-sided transitions', () => {
  const both = resolveTransition({ kind: 'wipe', frames: 10 }, 90, 90, 90, 30)
  const ps = Array.from({ length: 10 }, (_, i) => transitionProgress(both, both.a + i))
  assert.ok(near(ps[4], 5 / 11))
  assert.ok(ps.every(p => p > 0 && p < 1))
  for (let i = 0; i < 10; i++) assert.ok(near(ps[i] + ps[9 - i], 1))
  const after = resolveTransition({ kind: 'blur', side: 'after', frames: 6 }, 90, 90, 90, 30)
  assert.equal(transitionProgress(after, after.a), 0)
  assert.ok(near(transitionProgress(after, after.a + 1), 1 / 6))
  const before = resolveTransition({ kind: 'blur', side: 'before', frames: 6 }, 90, 90, 90, 30)
  assert.equal(transitionProgress(before, before.a + 5), 1)
  assert.ok(near(transitionProgress(before, before.a + 4), 5 / 6))
})

test('every kind shows a picture throughout and starts and ends on a single shot', () => {
  for (const kind of TRANSITION_NAMES) {
    for (const side of ['both', 'after', 'before']) {
      const tr = resolveTransition({ kind, side, frames: 10 }, 90, 90, 90, 30)
      for (const p of [0, .1, .25, .5, .75, .9, 1]) {
        const state = transitionState(tr, p, canvas)
        for (const layer of [state.old, state.next]) {
          for (const v of [layer.opacity, layer.scale, layer.rotate, layer.blur, ...layer.translate, ...layer.smear]) assert.ok(Number.isFinite(v), kind)
          assert.ok(layer.scale >= 1 - 1e-12, kind)
          assert.ok(layer.smear.every(s => s >= 0) && layer.blur >= 0, kind)
        }
        if (p > 0 && p < 1) assert.ok(state.old.opacity > 0 || state.next.opacity > 0, kind + ' ' + side + ' ' + p)
        if (side === 'after') assert.ok(state.old.opacity === 0 && state.next.z > state.old.z, kind)
        if (side === 'before') assert.ok(state.next.opacity === 0 && state.old.z > state.next.z, kind)
        if (state.overlay) assert.ok(state.overlay.opacity >= 0 && /^#[0-9a-f]{6}$/i.test(state.overlay.color))
        if (side !== 'both' && state.overlay) assert.ok(state.overlay.opacity > 0)
      }
      if (side !== 'both') continue
      const start = transitionState(tr, 0, canvas)
      const end = transitionState(tr, 1, canvas)
      const visible = s => s.opacity > 0 && Math.max(...s.translate.map(Math.abs)) < 1 - 1e-9 &&
        (!s.clip || (s.clip.kind === 'circle' ? s.clip.radius > 0 : s.clip.hidden.every(h => h < 1)))
      assert.ok(visible(start.old), kind)
      assert.ok(!visible(start.next) || start.next.z < start.old.z, kind)
      assert.ok(visible(end.next), kind)
      assert.ok(!visible(end.old) || end.old.z < end.next.z, kind)
      for (const s of [start, end]) assert.ok(!s.overlay || s.overlay.opacity === 0, kind)
    }
  }
  // Unknown stored directions behave as 'left'.
  const odd = transitionState(resolveTransition({ kind: 'slide', direction: 'diagonal' }, 90, 90, 90, 30), .5, canvas)
  assert.deepEqual(odd.old.translate, [-.5, 0])
})

test('slide, wipe, fade and flash geometry', () => {
  const slide = (extra, p) => transitionState(resolveTransition({ kind: 'slide', ...extra }, 90, 90, 90, 30), p, canvas)
  const cover = slide({ mode: 'cover', direction: 'left' }, .5)
  assert.deepEqual(cover.old.translate, [0, 0])
  assert.deepEqual(cover.next.translate, [.5, 0])
  assert.ok(cover.next.z > cover.old.z)
  const up = slide({ direction: 'up' }, .5)
  assert.ok(near(up.old.translate[1], -.5) && near(up.next.translate[1], .5))
  assert.equal(up.old.translate[0], 0)
  const reveal = slide({ mode: 'reveal', direction: 'right' }, .5)
  assert.deepEqual(reveal.next.translate, [0, 0])
  assert.ok(reveal.old.z > reveal.next.z && near(reveal.old.translate[0], .5))

  const center = transitionState(resolveTransition({ kind: 'wipe', direction: 'center-out' }, 90, 90, 90, 30), .5, canvas)
  assert.deepEqual(center.next.clip, { kind: 'circle', radius: .5 })
  assert.equal(center.old.opacity, 1)
  const edges = transitionState(resolveTransition({ kind: 'wipe', direction: 'edges-in' }, 90, 90, 90, 30), .25, canvas)
  assert.ok(edges.old.z > edges.next.z && edges.old.clip.kind === 'circle' && edges.old.clip.radius < 1)

  const left = resolveTransition({ kind: 'wipe', frames: 10 }, 90, 90, 90, 30)
  const wiped = transitionState(left, transitionProgress(left, left.a + 4), canvas)
  assert.equal(wiped.next.clip.kind, 'rect')
  assert.deepEqual(wiped.next.clip.hidden.slice(0, 3), [0, 0, 0])
  assert.ok(near(wiped.next.clip.hidden[3], 1 - ease('in-out', 5 / 11)))
  assert.equal(wiped.old.opacity, 1)
  assert.equal(wiped.next.z, 1)
  for (const [direction, index] of [['right', 1], ['up', 0], ['down', 2]]) {
    const s = transitionState(resolveTransition({ kind: 'wipe', direction }, 90, 90, 90, 30), .3, canvas)
    assert.ok(s.next.clip.hidden[index] > 0 && s.next.clip.hidden.filter(Boolean).length === 1, direction)
  }

  const flash = resolveTransition({ kind: 'flash', frames: 6 }, 90, 90, 90, 30)
  assert.ok(transitionState(flash, transitionProgress(flash, flash.a + 2), canvas).overlay.opacity > 0)
  const fade = resolveTransition({ kind: 'fade', via: 'white' }, 90, 90, 90, 30)
  const mid = transitionState(fade, .5, canvas)
  assert.equal(mid.overlay.opacity, 1)
  assert.equal(mid.overlay.color.toLowerCase(), '#ffffff')
  assert.ok(transitionState(fade, .1, canvas).overlay)
  const weak = transitionState(resolveTransition({ kind: 'fade', strength: .2 }, 90, 90, 90, 30), .5, canvas)
  assert.ok(weak.overlay.opacity <= .2 + 1e-9)
})

test('glitch is deterministic, spin covers the frame and one-sided blur peaks at the cut', () => {
  const spec = { kind: 'glitch', frames: 8 }
  const a = resolveTransition(spec, 90, 90, 90, 30)
  const b = resolveTransition(spec, 90, 90, 90, 30)
  const frames = tr => Array.from({ length: tr.frames }, (_, i) => transitionState(tr, transitionProgress(tr, tr.a + i), canvas))
  assert.deepEqual(frames(a), frames(b))
  const spin = transitionState(resolveTransition({ kind: 'spin' }, 90, 90, 90, 30), .4, canvas)
  assert.ok(Math.abs(spin.old.rotate) > 1 && spin.old.scale >= coverScale(spin.old.rotate, canvas) - 1e-12)
  const blur = resolveTransition({ kind: 'blur', side: 'after' }, 90, 90, 90, 30)
  const first = transitionState(blur, 0, canvas)
  const last = transitionState(blur, 1, canvas)
  assert.equal(first.old.opacity, 0)
  assert.ok(first.next.blur > 0)
  assert.ok(first.next.blur >= transitionState(blur, .3, canvas).next.blur)
  assert.equal(last.next.blur, 0)
  const ahead = resolveTransition({ kind: 'whip', side: 'before', direction: 'right' }, 90, 90, 90, 30)
  const behind = resolveTransition({ kind: 'whip', side: 'after', direction: 'right' }, 90, 90, 90, 30)
  assert.ok(transitionState(ahead, 1, canvas).old.translate[0] > 0)
  assert.ok(transitionState(behind, 0, canvas).next.translate[0] < 0)
  assert.ok(transitionState(ahead, 1, canvas).old.smear[0] > 0 && transitionState(ahead, 1, canvas).old.smear[1] === 0)
  const fadeAfter = resolveTransition({ kind: 'fade', side: 'after' }, 90, 90, 90, 30)
  assert.equal(transitionState(fadeAfter, 1, canvas).overlay, undefined)
  assert.equal(transitionState(resolveTransition({ kind: 'dissolve', side: 'after' }, 90, 90, 90, 30), .5, canvas).next.opacity, 1)
})

test('compaction stores only what differs from the defaults', () => {
  assert.deepEqual(compactTransition('whip', { frames: 8, direction: 'down', side: 'after', ease: 'linear', strength: 1 }),
    { kind: 'whip', direction: 'down', ease: 'linear', side: 'after' })
  assert.deepEqual(compactTransition('fade', { side: 'both', via: 'black', frames: 12 }), { kind: 'fade' })
  assert.deepEqual(compactTransition('slide', {}), { kind: 'slide' })
  assert.deepEqual(compactTransition('fade', { frames: 9, via: 'white', mode: 'cover', strength: 1.5 }),
    { kind: 'fade', frames: 9, via: 'white', mode: 'cover', strength: 1.5 })
})

test('rate cameras push, pull and pan without showing an edge', () => {
  assert.deepEqual(cameraAt(undefined, 1, 5), STILL_CAMERA)
  assert.deepEqual(cameraAt({ zoom: .04 }, 5, 5), { scale: 1.2, translate: [0, 0] })
  assert.ok(near(cameraAt({ zoom: -.04 }, 0, 5).scale, 1.2))
  assert.equal(cameraAt({ zoom: -.04 }, 5, 5).scale, 1)
  assert.equal(cameraAt({ zoom: .5 }, .2, 1).scale, 1.1)
  assert.equal(cameraAt({ zoom: .5 }, .6, 1).scale, 1.3)
  const pan = cameraAt({ pan: [.1, 0] }, 4, 4)
  assert.ok(near(pan.scale, 1.4) && near(pan.translate[0], .2))
  assert.deepEqual(cameraAt({ pan: [.1, 0] }, 2, 4).translate, [0, 0])
  for (let t = 0; t <= 4; t += .5) {
    const c = cameraAt({ pan: [.1, -.05], zoom: -.02 }, t, 4)
    assert.ok(Math.abs(c.translate[0]) <= (c.scale - 1) / 2 + 1e-12 && Math.abs(c.translate[1]) <= (c.scale - 1) / 2 + 1e-12)
  }
  assert.ok(near(cameraAt({ zoom: .04, window: { offset: 2, duration: 5 } }, 1, 99).scale, 1.12))
  assert.deepEqual(splitCamera({ zoom: .04 }, 2, 5), [{ zoom: .04, window: { offset: 0, duration: 5 } }, { zoom: .04, window: { offset: 2, duration: 5 } }])
  for (const bad of [{ zoom: NaN }, { pan: 'x' }, { pan: [NaN] }, {}]) assert.deepEqual(cameraAt(bad, 1, 2), STILL_CAMERA)
  const rate = { zoom: -.1, pan: [.2, -.1] }
  const [a, b] = splitCamera(rate, .8, 2)
  for (let t = 0; t <= 2; t += .1) {
    const want = cameraAt(rate, t, 2)
    const got = t < .8 ? cameraAt(a, t, .8) : cameraAt(b, t - .8, 1.2)
    assert.ok(near(got.scale, want.scale, 1e-8) && got.translate.every((v, i) => near(v, want.translate[i], 1e-8)))
  }
})

test('keyframed cameras ease between holds and survive splits', () => {
  const focus = cameraAt({ moves: [{ from: 0, to: 60, scale: [1, 2], focus: [.25, .5], ease: 'linear' }] }, 1, 2, 30)
  assert.equal(focus.scale, 1.5)
  assert.ok(near(focus.translate[0], .125))
  assert.equal(focus.translate[1], 0)
  assert.equal(cameraAt({ moves: [{ from: 0, to: 30, scale: [1, 1.5], ease: 'linear' }] }, 5, 6).scale, 1.5)
  assert.equal(cameraAt({ moves: [{ from: 30, to: 60, scale: [1.2, 1.5] }] }, .5, 3).scale, 1.2)
  assert.equal(cameraAt({ moves: [{ from: 0, to: 12, scale: [1, 2] }] }, .2, 1).scale, 1.5)
  assert.equal(cameraAt({ moves: [{ from: 0, to: 30, scale: [1, 1.5] }, { from: 20, to: 90, scale: [1.2, 1] }] }, 2, 4).scale, 1.5)
  for (const t of [0, .5, 1, 3]) assert.equal(cameraAt({ moves: [{ from: 0, to: 30, scale: [.5, .8] }] }, t, 4).scale, 1)
  assert.deepEqual(cameraAt({ moves: 'none' }, 1, 2), STILL_CAMERA)
  assert.deepEqual(cameraAt({ moves: [] }, 1, 2), STILL_CAMERA)
  assert.equal(cameraAt({ moves: [{ from: 'a', to: 3, scale: [2, 2] }] }, 1, 2).scale, 1)
  const shifted = cameraAt({ moves: [{ from: 0, to: 10, scale: [1.4, 1.4], shift: [[0, 0], [.1, -.1]] }] }, 1, 2, 10)
  assert.ok(near(shifted.translate[0], .1) && near(shifted.translate[1], -.1))

  const spec = { moves: [
    { from: 3, to: 20, scale: [1.1, 1.8], shift: [[0, 0], [.1, .05]], focus: [.7, .2], ease: 'in' },
    { from: 26, to: 40, scale: [1.5, 1.2], ease: 'in-out' },
    { from: 40, to: 40, scale: [1.2, 1.3] },
  ] }
  for (const fps of [24, 30, 60]) {
    const total = 2
    for (const cutFrame of [1, 3, 10, 20, 23, 30, 40, 40.5, 45]) {
      const cut = cutFrame / 30
      const [a, b] = splitCamera(spec, cut, total, fps)
      const cutAt = cut * fps
      assert.ok(a.moves.every(m => m.from >= 0 && m.to <= cutAt + 1e-9))
      assert.ok(b.moves.every(m => m.from >= 0 && m.to <= total * fps - cutAt + 1e-9))
      for (let f = 0; f < total * fps; f++) {
        const want = cameraAt(spec, f / fps, total, fps)
        const got = f / fps < cut ? cameraAt(a, f / fps, cut, fps) : cameraAt(b, f / fps - cut, total - cut, fps)
        assert.ok(near(got.scale, want.scale, 1e-8), `scale at ${f} after cut ${cutFrame} @${fps}`)
        assert.ok(got.translate.every((v, i) => near(v, want.translate[i], 1e-8)), `translate at ${f} after cut ${cutFrame} @${fps}`)
      }
    }
  }
  const [, tail] = splitCamera({ moves: [{ from: 0, to: 30, scale: [1, 2], ease: 'out' }] }, .5, 2, 30)
  assert.equal(tail.moves[0].ease, 'out')
  assert.ok(tail.moves[0].phase[0] > 0 && tail.moves[0].phase[1] === 1)
  const [, hold] = splitCamera({ moves: [{ from: 0, to: 15, scale: [1, 1.6] }] }, 1, 2, 30)
  assert.deepEqual(hold.moves.map(m => [m.from, m.scale]), [[0, [1.6, 1.6]]])

  assert.equal(cameraPeak({ moves: [{ from: 0, to: 30, scale: [1, 1.8] }] }, 2), 1.8)
  assert.equal(cameraPeak(undefined, 2), 1)
  assert.ok(near(cameraPeak({ zoom: -.1 }, 2), 1.2))
  assert.equal(edgeShown({ from: 0, to: 30, scale: [1, 1.4], shift: [[0, 0], [.1, 0]] }), 0)
  assert.ok(near(edgeShown({ from: 0, to: 30, scale: [1, 1.2], shift: [[0, 0], [.2, 0]] }), .1))
})

test('layer motion presets enter and leave from rest', () => {
  for (const motion of ['still', 'none', undefined, 'unknown']) assert.deepEqual(filmMotionState(motion, 'enter', .3), { ...IDENTITY_MOTION })
  assert.equal(motionName('rise'), 'slide')
  assert.equal(motionName('still'), 'none')
  assert.equal(motionName('bogus'), 'none')
  assert.equal(motionSeconds('none'), 0)
  assert.ok(motionSeconds('type') > motionSeconds('fade') && motionSeconds('fade') > 0 && motionSeconds('fade') < 1)
  assert.equal(MOTION_DEFAULTS.slide.direction, 'up')
  assert.equal(MOTION_DEFAULTS.wipe.direction, 'right')
  for (const name of ['fade', 'pop', 'scale-in', 'slide', 'wipe', 'type', 'blur']) {
    for (const [phase, t] of [['enter', 1], ['exit', 0]]) {
      const s = filmMotionState(name, phase, t)
      for (const key of Object.keys(IDENTITY_MOTION)) {
        const want = [IDENTITY_MOTION[key]].flat()
        assert.ok([s[key]].flat().every((v, i) => near(v, want[i])), name + ' ' + phase)
      }
    }
  }
  for (const s of [filmMotionState('slide', 'enter', 0, { direction: 'up' }), filmMotionState('rise', 'enter', 0),
    filmMotionState('slide', 'enter', 0, { direction: undefined })]) {
    assert.ok(s.translate[1] > 0)
    assert.equal(s.translate[0], 0)
  }
  assert.ok(Math.abs(filmMotionState('slide', 'exit', 0, { direction: 'up' }).translate[1]) < 1e-9)
  assert.ok(filmMotionState('slide', 'exit', 1, { direction: 'up' }).translate[1] < 0)
  assert.ok(filmMotionState('slide', 'enter', 0, { direction: 'left' }).translate[0] > 0)
  const wipe = filmMotionState('wipe', 'enter', .25, { direction: 'right' })
  assert.ok(wipe.clip[1] > 0)
  assert.equal(wipe.clip[3], 0)
  assert.ok(filmMotionState('wipe', 'exit', .5, { direction: 'right' }).clip[3] > 0)
  assert.equal(filmMotionState('type', 'enter', .4).chars, .4)
  assert.ok(filmMotionState('blur', 'enter', 0).blur > 0)
  const sharp = filmMotionState('blur', 'enter', 1)
  assert.deepEqual([sharp.opacity, sharp.blur], [1, 0])
  assert.ok(Array.from({ length: 19 }, (_, i) => filmMotionState('pop', 'enter', (i + 1) / 20).scale).some(s => s > 1))
  assert.ok(filmMotionState('pop', 'enter', 0, { overshoot: 0 }).scale < 1)
  let last = 0
  for (let i = 0; i <= 20; i++) {
    const opacity = filmMotionState('fade', 'enter', i / 20).opacity
    assert.ok(opacity >= last)
    last = opacity
  }
  assert.ok(filmMotionState('fade', 'enter', .5).opacity > .5)
  assert.ok(filmMotionState('scale-in', 'enter', .5).scale < 1)
})

test('layer loops start at rest and use the stored amount units', () => {
  assert.deepEqual(loopState(undefined, 1, 1, .3), { ...IDENTITY_LOOP })
  assert.deepEqual(loopState('wobble', 1, 1, .3), { ...IDENTITY_LOOP })
  for (const preset of Object.keys(LOOP_DEFAULTS)) {
    assert.deepEqual(loopState(preset, undefined, 1.2, 0), { ...IDENTITY_LOOP }, preset)
    const [lo, hi] = LOOP_AMOUNT_RANGE[preset]
    if (preset !== 'blink') assert.ok(lo < 0 && hi >= 2 * LOOP_DEFAULTS[preset], preset)
  }
  assert.deepEqual(LOOP_AMOUNT_RANGE.blink, [0, 1])
  assert.deepEqual({ ...LOOP_DEFAULTS }, { pulse: .06, float: .015, sway: 6, blink: 1, spin: 1 })
  assert.deepEqual(loopState('pulse', .1, 2, 0), { ...IDENTITY_LOOP })
  assert.ok(near(loopState('pulse', .1, 2, 1).scale, 1.1))
  assert.ok(near(loopState('float', .02, 2, .5).translate[1], -.02))
  assert.equal(loopState('float', .02, 2, .5).translate[0], 0)
  assert.ok(near(loopState('sway', 6, 2, .5).rotate, 6))
  assert.ok(near(loopState('blink', .8, 2, 1.5).opacity, .2))
  assert.equal(loopState('blink', .8, 2, .5).opacity, 1)
  assert.ok(near(loopState('spin', 1, 2, .5).rotate, 90))
  assert.equal(loopState('blink', 5, 2, 1.5).opacity, 0)
  assert.ok(near(loopState('spin', 1, 0, .25).rotate, 90))
  assert.ok(near(loopState('pulse', undefined, 1, .5).scale, 1 + LOOP_DEFAULTS.pulse))
  assert.ok(loopState('sway', -6, 2, .5).rotate < 0)
})

test('split layers keep their exit time and their clocks', () => {
  const [[left], [right]] = splitLayers([{ from: 0, to: 1, exit: 'fade', text: 'x' }], .25)
  assert.deepEqual([left.from, left.to, left.exitAfter], [0, .25, .75])
  assert.deepEqual([right.from, right.to, right.exitAfter], [-.25, .75, undefined])
  const [[l2], [r2]] = splitLayers([{ from: .2, to: 1.6, text: 'x' }], 1)
  assert.equal(l2.to, 1)
  assert.equal('exitAfter' in l2, false)
  assert.equal(r2.from, -.8)
  assert.ok(near(r2.to, .6))
  const [onlyLeft, onlyRight] = splitLayers([{ from: 0, to: .5, text: 'a' }, { from: 1.5, to: 2, text: 'b' }], 1)
  assert.deepEqual(onlyLeft.map(l => l.text), ['a'])
  assert.deepEqual(onlyRight.map(l => [l.text, l.from, l.to]), [['b', .5, 1]])
  const [[chained]] = splitLayers([{ from: 0, to: .25, exit: 'fade', exitAfter: .75, text: 'x' }], .1)
  assert.ok(near(chained.exitAfter, .9))

  const input = { port: 'clips', elementId: 'shot', edit: {
    layers: [{ text: 'Sale', style: 'label', from: 0, to: 2, x: 50, y: 50, size: 5, color: '#123456', motion: 'still', exit: 'fade' }],
    camera: { moves: [{ from: 0, to: 60, scale: [1, 1.5], ease: 'in-out' }] },
  } }
  const [a, b] = splitInput(input, 2, .8, 30)
  assert.deepEqual([a.edit.layers[0].to, a.edit.layers[0].exitAfter], [.8, 1.2])
  assert.ok(near(b.edit.layers[0].from, -.8))
  for (const f of [0, 10, 23, 24, 40, 59]) {
    const want = cameraAt(input.edit.camera, f / 30, 2, 30)
    const got = f < 24 ? cameraAt(a.edit.camera, f / 30, .8, 30) : cameraAt(b.edit.camera, (f - 24) / 30, 1.2, 30)
    assert.ok(near(got.scale, want.scale, 1e-8))
  }
})

test('counters count up from zero to the written number', () => {
  assert.equal(counterText('100%', 0), '0%')
  assert.equal(counterText('100%', 1), '100%')
  assert.equal(counterText('$1,250.50', 1), '$1,250.50')
  assert.equal(counterText('$1,250.50', 0), '$0.00')
  assert.equal(counterText('N/A', .5), 'N/A')
  assert.equal(counterText('Top 3 of 100', 1), 'Top 3 of 100')
  assert.equal(counterText('  98 分  ', 2), '98 分')
  const half = counterText('12,500+', .5)
  assert.match(half, /^[\d,]+\+$/)
  assert.ok(half.includes(','))
  const n = Number(half.replace(/[,+]/g, ''))
  assert.ok(n > 6250 && n < 12500)
  let last = -1
  for (let i = 0; i <= 20; i++) {
    const v = Number(counterText('1,000 users', i / 20).split(' ')[0].replaceAll(',', ''))
    assert.ok(v >= last)
    last = v
  }
  assert.equal(counterText('-40°', 1), '-40°')
  assert.equal(counterText('-40°', 0), '0°')
})

function recorder(width = 720, height = 1280) {
  const calls = []
  const ctx = { canvas: { width, height }, calls }
  for (const name of ['save', 'restore', 'translate', 'rotate', 'scale', 'beginPath', 'rect', 'roundRect', 'clip', 'fill', 'fillText', 'strokeText', 'fillRect']) {
    ctx[name] = (...args) => calls.push([name, ctx.fillStyle, ...args])
  }
  ctx.measureText = text => ({ width: [...text].length * 12 })
  return ctx
}

test('text layers paint with motion, accents, contrast and guarded legacy fields', () => {
  const layer = { text: 'Big *deal* today', style: 'title', from: 0, to: 3, x: 50, y: 20, size: 6, color: '#ffffff', motion: 'fade' }
  const ctx = recorder()
  paintLayers(ctx, [layer], 2)
  const fills = ctx.calls.filter(c => c[0] === 'fillText')
  assert.deepEqual(fills.map(c => [c[1], c[2]]), [['#ffffff', 'Big '], ['#d8ff54', 'deal'], ['#ffffff', ' today']])
  assert.ok(ctx.calls.some(c => c[0] === 'strokeText'))
  assert.equal(ctx.calls.filter(c => c[0] === 'save').length, ctx.calls.filter(c => c[0] === 'restore').length)

  const odd = recorder()
  paintLayers(odd, [{ ...layer, text: 'Odd *star' }], 2)
  assert.deepEqual(odd.calls.filter(c => c[0] === 'fillText').map(c => [c[1], c[2]]), [['#ffffff', 'Odd star']])

  for (const [color, ink] of [['#111122', '#fff'], ['#f4f4f0', '#141414']]) {
    const plate = recorder()
    paintLayers(plate, [{ ...layer, style: 'label', text: '*New*', color, motion: 'still' }], 1)
    assert.deepEqual(plate.calls.filter(c => c[0] === 'fill' || c[0] === 'fillText').map(c => [c[0], c[1]]), [['fill', color], ['fillText', ink]])
    assert.equal(plate.calls.find(c => c[0] === 'fillText')[2], 'New')
  }

  const fading = recorder()
  paintLayers(fading, [{ ...layer, motion: 'fade' }], .05)
  assert.ok(fading.globalAlpha > 0 && fading.globalAlpha < 1)
  const typing = recorder()
  paintLayers(typing, [{ ...layer, text: 'abcdefghij', motion: 'type' }], motionSeconds('type') * .3)
  assert.equal(typing.calls.filter(c => c[0] === 'fillText').map(c => c[2]).join(''), 'abc')
  const hidden = recorder()
  paintLayers(hidden, [layer, { ...layer, text: '   ' }], 3)
  assert.equal(hidden.calls.length, 0)
  const counting = recorder()
  paintLayers(counting, [{ ...layer, style: 'counter', text: '100%', motion: 'still' }], 0)
  assert.equal(counting.calls.find(c => c[0] === 'fillText')[2], '0%')
  const long = recorder()
  paintLayers(long, [{ ...layer, text: 'x'.repeat(200), motion: 'still' }], 1)
  assert.equal(long.calls.find(c => c[0] === 'fillText')[2].length, 96)
  const edge = recorder()
  paintLayers(edge, [{ ...layer, text: 'Wide label here', style: 'price', x: 0, motion: 'still' }], 1)
  const [, , x] = edge.calls.find(c => c[0] === 'translate')
  assert.ok(x > 0)

  // Older or hand-written documents: no direction, unknown ids, odd loops.
  const legacy = recorder()
  for (const extra of [{ motion: 'rise' }, { motion: 'slide', exit: 'wipe' }, { motion: 'wipe' }, { motion: 'zoomy', exit: 'nope' },
    { loop: 'sway', loopPeriod: 0, loopAmount: NaN }, { loop: 'mystery' }, { size: NaN, x: NaN, color: 'red', style: 'odd' }]) {
    for (const t of [0, .1, 1.5, 2.9]) paintLayers(legacy, [{ ...layer, ...extra, direction: undefined }], t)
  }
  paintLayers(legacy, [null, 3, { text: 'x' }], 1)
  assert.ok(legacy.calls.some(c => c[0] === 'fillText'))
  const looping = recorder()
  paintLayers(looping, [{ ...layer, motion: 'still', loop: 'sway' }], .9)
  assert.ok(looping.calls.some(c => c[0] === 'rotate'))
})

test('caption pages wrap words, keep timing monotonic and follow measured cues', () => {
  const sentence = 'one two three four five six seven eight nine ten eleven twelve'
  const pages = captionPages(sentence, s => s.length * 10, 120)
  const tokens = pages.flatMap(p => p.lines.flatMap(l => l.tokens))
  assert.equal(tokens.map(t => t.text.trim()).join(' '), sentence)
  assert.ok(pages.every(p => p.lines.length <= 2 && p.lines.every(l => l.width <= 120)))
  assert.ok(pages.every(p => p.lines.every(l => !l.tokens[0].text.startsWith(' ') && l.width === l.tokens.reduce((s, t) => s + t.width, 0))))
  assert.equal(tokens[0].start, 0)
  assert.equal(tokens.at(-1).end, 1)
  for (let i = 0; i < tokens.length; i++) {
    assert.ok(tokens[i].end > tokens[i].start)
    if (i) assert.ok(tokens[i].start >= tokens[i - 1].start && tokens[i].end >= tokens[i - 1].end)
  }
  const chinese = captionPages('这款假发很轻', s => s.length * 10, 1000)
  assert.equal(chinese.length, 1)
  assert.equal(chinese[0].lines.length, 1)
  assert.equal(chinese[0].lines[0].tokens.length, 6)
  const punctuated = captionPages('  Hello,   world 3.5 kg!  ', s => s.length * 10, 1000)[0].lines[0].tokens
  assert.deepEqual(punctuated.map(t => t.text), ['Hello', ',', ' world', ' 3.5', ' kg', '!'])
  assert.ok(punctuated[1].end - punctuated[1].start < punctuated[0].end - punctuated[0].start)
  assert.deepEqual(captionPages('   ', s => s.length, 100), [])
  const wide = captionPages('Supercalifragilistic', s => s.length * 10, 50)
  assert.equal(wide[0].lines[0].tokens.length, 1)

  const cue = { start: .1, end: .7, text: 'Try it!', words: [{ text: 'Try', start: .1, end: .3 }, { text: 'it!', start: .6, end: .7 }] }
  const timed = captionPages(cue.text, s => s.length, 80, 2, cue)[0].lines[0].tokens
  assert.deepEqual(timed.map(t => t.text), ['Try', ' it!'])
  assert.ok(near(timed[1].start, .5 / .6))
  assert.ok(timed[0].end < timed[1].start)
})

test('captions draw only inside measured cues and reuse their layout', () => {
  const words = [{ text: 'Hello', start: .2, end: .6 }, { text: 'there.', start: .65, end: 1 }, { text: 'Bye.', start: 2, end: 2.4 }]
  const span = { at: 0, from: 0, rate: 1, length: 3, gain: 1, fade: 0 }
  const text = 'Hello there. Bye.'
  for (const style of ['clean', 'highlight', 'pill', 'typewriter']) {
    const quiet = recorder()
    paintCaption(quiet, text, 1.5, 3, { style, span, words })
    assert.equal(quiet.calls.length, 0, style)
    const speaking = recorder()
    paintCaption(speaking, text, .7, 3, { style, span, words })
    const drawn = speaking.calls.filter(c => c[0] === 'fillText').map(c => c[2]).join('')
    assert.ok(drawn.includes('Hello') && !drawn.includes('Bye'), style)
  }
  const rewritten = recorder()
  paintCaption(rewritten, 'Something else', 1.5, 3, { span, words })
  assert.ok(rewritten.calls.some(c => c[0] === 'fillText'))
  const blank = recorder()
  paintCaption(blank, '  ', 1, 3, {})
  assert.equal(blank.calls.length, 0)

  const highlight = recorder()
  paintCaption(highlight, 'alpha beta gamma', 1.5, 3, { style: 'highlight' })
  const box = highlight.calls.findIndex(c => c[0] === 'fill')
  assert.ok(box >= 0 && highlight.calls[box][1] === '#d8ff54')
  assert.ok(highlight.calls.some(c => c[0] === 'fillText' && c[1] === '#121212'))
  const pill = recorder()
  paintCaption(pill, 'alpha beta gamma', 1.5, 3, { style: 'pill' })
  assert.ok(pill.calls.some(c => c[0] === 'fill'))
  assert.ok(pill.calls.some(c => c[0] === 'fillText' && c[1] === '#d8ff54'))
  const typed = recorder()
  paintCaption(typed, 'alpha beta gamma', .3, 3, { style: 'typewriter' })
  assert.deepEqual(typed.calls.filter(c => c[0] === 'fillText').map(c => c[2]), ['alpha'])
  assert.ok(!typed.calls.some(c => c[0] === 'fillRect'))
  const caret = recorder()
  paintCaption(caret, 'alpha beta gamma', .7, 3, { style: 'typewriter' })
  assert.ok(caret.calls.some(c => c[0] === 'fillRect'))

  let measured = 0
  const ctx = recorder()
  ctx.measureText = s => { measured++; return { width: s.length * 12 } }
  const alternate = () => {
    paintCaption(ctx, 'first shot words', 1, 3, { style: 'highlight' })
    paintCaption(ctx, 'second shot words', 1, 3, { style: 'highlight' })
  }
  alternate()
  const once = measured
  for (let i = 0; i < 30; i++) alternate()
  assert.equal(measured, once)
})

test('the film SRT uses measured phrases or whole shots', () => {
  const range = { at: 5, from: .2, rate: 2, length: .4, gain: 1, fade: 0 }
  assert.match(filmSrt([range], ['Rewritten'], [{ spokenWords: [{ text: 'Other', start: .2, end: .5 }] }]), /00:00:05,000 --> 00:00:05,400\nRewritten/)
  const words = [{ start: 0, end: .5, text: 'Hello' }, { start: .51, end: 1, text: 'there!' }]
  assert.equal(filmSrt([{ at: 0, from: 0, rate: 1, length: 1, gain: 1, fade: 0 }], ['Hello there!'], [{ spokenWords: words }]),
    cuesSrt([{ at: 0, to: 1, text: 'Hello there!' }]))
  assert.equal(filmSrt([range, { ...range, at: 6 }], ['  ', 'Two\r\n\r\nlines']),
    cuesSrt([{ at: 6, to: 6.4, text: 'Two\nlines' }]))
})

test('spoken lines are budgeted against the shot length', () => {
  assert.deepEqual(spokenChars('Hello, world! 你好。'), Array.from('Helloworld你好'))
  assert.equal(wideText('你好 hi'), true)
  assert.equal(wideText('hello 你'), false)
  assert.equal(wideText('...'), false)
  const shots = [
    { seconds: 2, speech: 'A short line.' },
    { seconds: 2, speech: 'This single line has far too many words for a two second shot at an ordinary speaking pace.' },
    { seconds: 3, speech: '' },
    { seconds: 2, speech: '今天直播间的姐妹们一定要试试这款假发，轻薄透气还不挑脸型' },
  ]
  const fits = shotSpeechFits(shots, 'en')
  assert.equal(fits[0].over, false)
  assert.equal(fits[1].over, true)
  assert.equal(fits[2], undefined)
  assert.equal(fits[3].over, true)
  assert.ok(fits[3].capacity < fits[1].capacity)
  for (const fit of fits.filter(Boolean)) {
    assert.equal(fit.capacity, Math.max(1, Math.round(fit.rate * fit.seconds)))
    assert.equal(fit.excess, fit.over ? fit.characters - fit.capacity : 0)
  }
  assert.deepEqual(shotSpeechFits([{ seconds: 0, speech: 'x' }]), [undefined])

  const narration = narrationFit([
    { seconds: 2, speech: 'One two three four five six seven eight nine ten' },
    { seconds: 2, speech: 'eleven twelve thirteen fourteen fifteen sixteen' },
  ], 'en')
  assert.equal(narration.characters, 81)
  assert.equal(narration.over, true)
  assert.ok(narration.reduction > 0 && narration.reduction < 1)
  assert.equal(Math.round(narration.reduction * 100) / 100, narration.reduction)
  assert.ok(narration.reduction >= 1 - narration.capacity / narration.characters)
  const silent = narrationFit([{ seconds: 2, speech: ' ' }], 'en')
  assert.deepEqual(silent, { characters: 0, capacity: 0, rate: speechRate('en', 'latin').charactersPerSecond, over: false, reduction: 0 })

  const latin = speechRate(undefined, 'hello')
  const cjk = speechRate(undefined, '你好')
  assert.deepEqual(speechRate('zh-CN', 'hello there'), latin)
  assert.equal(latin.wide, false)
  assert.deepEqual(speechRate('en', '你好世界'), cjk)
  assert.equal(cjk.wide, true)
  assert.deepEqual(speechRate('auto', '你好'), cjk)
  assert.ok(cjk.charactersPerSecond * 2 < latin.charactersPerSecond)
  assert.equal(speechRate('ja_JP', 'こんにちは').wide, true)
})
