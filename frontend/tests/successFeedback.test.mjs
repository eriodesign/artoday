import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createTestServer } from './testServer.mjs'

const server = await createTestServer()
const { playPageWave, snapshotLayoutOverrides } = await server.ssrLoadModule('/src/lib/successFeedback.ts')

function clock(t) {
  const frames = []
  let tick, timeout
  let finishes = 0
  const stubs = {
    window: {
      setTimeout: (cb) => { timeout = cb; return 1 },
      clearTimeout: () => { timeout = undefined },
    },
    document: { hidden: false },
    requestAnimationFrame: (cb) => { tick = cb; return 2 },
    cancelAnimationFrame: () => { tick = undefined },
  }
  for (const [key, value] of Object.entries(stubs)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key)
    globalThis[key] = value
    t.after(() => old ? Object.defineProperty(globalThis, key, old) : delete globalThis[key])
  }
  const stop = playPageWave(1000, (p) => frames.push(p), () => { finishes++ })
  return { frames, stop, advance: (ms) => tick?.(ms), expire: () => timeout?.(), finishes: () => finishes }
}

test('wave starts on its first frame and a long task cannot jump over the reveal', (t) => {
  const wave = clock(t)
  wave.advance(4600)
  wave.advance(4616)
  wave.advance(5416)
  assert.deepEqual(wave.frames.slice(0, 2), [0, 0.016])
  assert.ok(wave.frames[2] > 0.016 && wave.frames[2] < 0.05)
  for (let i = 1; i <= 65; i++) wave.advance(5416 + i * 16)
  wave.expire()
  assert.equal(wave.finishes(), 1)
})

test('skip and route changes cancel the pending render and watchdog', (t) => {
  const wave = clock(t)
  wave.stop()
  wave.advance(100)
  wave.expire()
  assert.equal(wave.frames.length, 0)
  assert.equal(wave.finishes(), 0)
})

test('stuck rendering releases the page and never finishes twice', (t) => {
  const wave = clock(t)
  wave.expire()
  wave.advance(3000)
  wave.expire()
  assert.equal(wave.finishes(), 1)
  assert.equal(wave.frames.length, 0)
})

test('snapshotLayoutOverrides preserves auto margins even when getComputedStyle collapses to 0px', () => {
  const node = {
    computedStyleMap() {
      const entries = new Map([
        ['margin-top', { toString: () => '50px' }],
        ['margin-right', { toString: () => 'auto' }],
        ['margin-bottom', { toString: () => '38px' }],
        ['margin-left', { toString: () => 'auto' }],
      ])
      return { get: (prop) => entries.get(prop) }
    },
  }
  const overrides = snapshotLayoutOverrides(
    node,
    { position: 'static', transform: 'none' },
    { isRoot: false, scrollX: 0, scrollY: 0, shiftRoot: true },
  )
  assert.deepEqual(overrides, {
    'margin-right': 'auto',
    'margin-left': 'auto',
  })
})

test('snapshotLayoutOverrides shifts scrolled root and pins fixed descendants back to the viewport', () => {
  const plainNode = {}
  assert.deepEqual(
    snapshotLayoutOverrides(
      plainNode,
      { position: 'static', transform: 'none' },
      { isRoot: true, scrollX: 12, scrollY: 180, shiftRoot: true },
    ),
    { transform: 'translate(-12px,-180px)' },
  )
  assert.deepEqual(
    snapshotLayoutOverrides(
      plainNode,
      { position: 'fixed', transform: 'translateX(-50%)' },
      { isRoot: false, scrollX: 12, scrollY: 180, shiftRoot: true },
    ),
    { transform: 'translate(12px,180px) translateX(-50%)' },
  )
  assert.deepEqual(
    snapshotLayoutOverrides(
      plainNode,
      { position: 'static', transform: 'none' },
      { isRoot: true, scrollX: 0, scrollY: 180, shiftRoot: false },
    ),
    {},
  )
})
