import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createTestServer } from './testServer.mjs'

const server = await createTestServer()
const { imageSrc, displayWidth, originalImageSrc } = await server.ssrLoadModule('/src/lib/imageUrl.ts')
globalThis.window = { location: { origin: 'https://artoday.app' }, devicePixelRatio: 2 }

test('use the CDN for generated copies, with one width and preserved query parameters', () => {
  const remote = 'https://cdn.example.com/assets/demo/a.jpg?v=2&width=160'
  assert.equal(imageSrc('/storage/generated/a.png', 480, remote), 'https://cdn.example.com/assets/demo/a.jpg?v=2&width=480')
  assert.equal(imageSrc(remote, 128), 'https://cdn.example.com/assets/demo/a.jpg?v=2&width=128')
})

test('full portrait previews bypass the storage thumbnail redirect without altering CDN links', () => {
  const file = '/storage/private/talents/1/portrait.png'
  const cdn = 'https://cdn.example.com/assets/demo/a.png'
  assert.equal(originalImageSrc(cdn), cdn)
  assert.equal(originalImageSrc(file), undefined)
  assert.equal(originalImageSrc(file + '?sig=xyz&width=256&preview=1'), file + '?sig=xyz&original=1')
})

test('private previews retain their signed path and never switch to a public copy', () => {
  const original = '/storage/private/talents/1/a.png?sig=xyz'
  const src = imageSrc(original, 256, 'https://cdn.example.com/assets/demo/a.jpg')
  assert.equal(src, original + '&width=256&preview=1')
  assert.equal(imageSrc(src, 800), original + '&width=800&preview=1')
})

test('scale by display size and limit large previews', () => {
  assert.equal(displayWidth(76), 256)
  assert.equal(displayWidth(200), 480)
  assert.equal(displayWidth(2048), 1280)
  assert.equal(imageSrc('http://localhost:8787/storage/imports/a.webp', 480), '/storage/imports/a.webp?width=480&preview=1')
  for (const url of ['blob:example', 'data:image/png;base64,a', '/storage/a.mp4', '/examples/demo.jpg', 'https://example.org/storage/x.jpg']) {
    assert.equal(imageSrc(url, 128), url)
  }
})

test('a missing private signature never triggers a raw image request', () => {
  for (const sig of ['', '?sig=']) assert.equal(imageSrc('/storage/private/talents/3/card.png' + sig, 256), undefined)
})
