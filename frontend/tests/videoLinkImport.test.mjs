import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createTestServer } from './testServer.mjs'

const server = await createTestServer()
const { videoUploadHint, videoReference, clipTranscriptCues } = await server.ssrLoadModule('/src/api/viralVideo.ts')

test('unavailable sources explain the local upload path before any paid lookup', () => {
  for (const text of ['https://youtu.be/abc', '分享 https://m.youtube.com/shorts/x?t=123']) {
    assert.match(videoUploadHint(text), /上传本地视频.*未扣费/)
  }
  for (const text of ['分享 https://v.douyin.com/demo/ 打开抖音', 'https://www.douyin.com/video/6918273131559881997', 'https://notyoutube.com/test.mp4', 'https://example.org/clip.mp4?src=youtube.com', 'https://www.tiktok.com/@maker/video/123']) {
    assert.equal(videoUploadHint(text), '')
  }
})

test('library and pasted video keep the same timing, attribution and clip boundaries', () => {
  const media = {
    url: '/storage/video.mp4', duration: 15.083, platform: 'tiktok', author: 'demo',
    source_url: 'https://www.tiktok.com/@demo/video/123', transcript: 'One two three',
    transcript_cues: [
      { start: 0, end: 1.11, text: 'One' },
      { start: 1.11, end: 3.77, text: 'two' },
      { start: 3.77, end: 6.01, text: 'three' },
    ],
  }
  const linked = videoReference({ ...media, asset_id: 'asset', title: 'Demo' }, '')
  const library = videoReference({ ...media, id: 'asset', name: 'Demo' }, '')
  assert.deepEqual(library, { ...linked, sourceKind: 'library' })
  assert.equal(linked.assetId, 'asset')
  assert.equal(linked.sourceUrl, media.source_url)
  assert.equal(linked.author, 'demo')
  assert.equal(linked.duration, 15.083)
  assert.deepEqual(clipTranscriptCues(linked.transcriptCues, 1.11, 3.77), [{ start: 0, end: 2.66, text: 'two' }])
  assert.deepEqual(clipTranscriptCues(linked.transcriptCues, 3.3, 4), [
    { start: 0, end: .47, text: 'two' }, { start: .47, end: .7, text: 'three' },
  ])
  assert.equal(clipTranscriptCues(undefined, 1, 2), undefined)
})

test('Douyin links use local media and preserve optional captions', () => {
  const ref = videoReference({
    asset_id: 'dy-1', title: 'Demo', author: 'Artist', platform: 'douyin',
    url: '/storage/video.mp4', poster_url: '/storage/cover.jpg', duration: 10.17,
    source_url: 'https://www.douyin.com/video/6918273131559881997', transcript: 'Demo caption',
  }, '')
  assert.equal(ref.platform, 'douyin')
  assert.equal(ref.duration, 10.17)
  assert.equal(ref.transcript, 'Demo caption')
  assert.match(ref.url, /storage\/video\.mp4$/)
  assert.match(ref.posterUrl, /storage\/cover\.jpg$/)
})
