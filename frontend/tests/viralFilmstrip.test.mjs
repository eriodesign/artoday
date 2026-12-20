import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { createTestServer } from './testServer.mjs'

const server = await createTestServer()
after(() => server.close())
const { sampleFilmstrip } = await server.ssrLoadModule('/src/components/video/useFilmstrip.ts')

// Drive metadata, seeks, visibility and stalls separately, with no media/network clock.
function timeline(t) {
  const requests = []
  const updates = []
  const cache = new Map()
  let intersect, timeout
  const video = {
    set src(url) { requests.push(url) },
    duration: 12, videoWidth: 480, videoHeight: 720,
    removeAttribute() {}, load() {},
  }
  const cell = (film, at) => ({ dataset: { film, at }, getContext: () => ({ drawImage() {} }) })
  const cells = [cell('one', 1), cell('one', 3), cell('two', 2)]
  const row = { querySelectorAll: () => cells }
  const mocks = {
    window: { setTimeout(cb) { timeout = cb }, clearTimeout() { timeout = undefined } },
    document: { createElement: tag => tag === 'video' ? video : cell() },
    IntersectionObserver: class {
      constructor(callback) { intersect = callback }
      observe() {}
      disconnect() {}
    },
  }
  for (const [key, value] of Object.entries(mocks)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { configurable: true, value })
    t.after(() => original ? Object.defineProperty(globalThis, key, original) : delete globalThis[key])
  }
  const mount = () => sampleFilmstrip(row, cache, update => updates.push(update))
  const show = (...indices) => intersect(cells.map((target, i) => ({
    target, isIntersecting: true, boundingClientRect: { width: indices.includes(i) ? 50 : 0 },
  })))
  return { video, requests, updates, mount, show, timer: () => timeout, cells }
}

test('filmstrip samples visible cells serially and reuses decoded frames after switching views', t => {
  const { video, cells, requests, updates, mount, show, timer } = timeline(t)
  const dispose = mount()
  show(0, 1)
  assert.deepEqual(updates.at(-1), { ready: 0, failed: 0, total: 2 })
  video.onloadedmetadata()
  assert.equal(video.currentTime, 1)
  video.onseeked()
  assert.equal(video.currentTime, 3)
  video.onseeked()
  assert.deepEqual(requests, ['one'])
  assert.equal(timer(), undefined)
  dispose()
  show(2) // Already queued observer notifications may arrive after cleanup.
  for (const cell of cells) delete cell.dataset.ready
  const stop = mount()
  show(0, 1, 2)
  assert.deepEqual(updates.at(-1), { ready: 2, failed: 0, total: 3 })
  assert.deepEqual(requests, ['one', 'two'])
  stop()
  assert.equal(timer(), undefined)
})

test('a stalled source releases the queue and retry only decodes missing cells', t => {
  const { video, requests, updates, mount, show, timer } = timeline(t)
  const dispose = mount()
  show(0, 1, 2)
  timer()()
  assert.deepEqual(requests, ['one', 'two'])
  video.onloadedmetadata()
  video.onseeked()
  assert.deepEqual(updates.at(-1), { ready: 1, failed: 2, total: 3 })
  dispose()
  const stop = mount()
  show(0, 1, 2)
  video.onloadedmetadata()
  video.onseeked()
  video.onseeked()
  assert.deepEqual(requests, ['one', 'two', 'one'])
  assert.deepEqual(updates.at(-1), { ready: 3, failed: 0, total: 3 })
  stop()
})
