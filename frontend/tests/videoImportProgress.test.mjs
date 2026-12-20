import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createTestServer } from './testServer.mjs'

const server = await createTestServer()
const { downloadPercent, readVideoImport } = await server.ssrLoadModule('/src/lib/videoImportProgress.ts')
const stream = text => new ReadableStream({
  start(controller) {
    for (const b of new TextEncoder().encode(text)) controller.enqueue(Uint8Array.of(b))
    controller.close()
  },
})

test('read import events across chunk boundaries and accept one legacy JSON result', async () => {
  const result = JSON.stringify({ code: 0, data: { title: '测试', url: '/clip.mp4' } })
  const seen = []
  const read = text => readVideoImport(stream(text), event => seen.push(event))
  const data = await read('{"stage":"download","bytes":1,"total":3}\r\n{"stage":"probe"}\n' + result + '\n')
  assert.deepEqual(data, await read(result))
  assert.equal(downloadPercent(seen[0]), 33)
  assert.equal(downloadPercent(seen[1]), undefined)
  assert.equal(downloadPercent({stage: 'download', bytes: 3}), undefined)
  assert.equal(seen.length, 2)
})

test('a completed transfer is not a successful import without a terminal result', async () => {
  const read = text => readVideoImport(stream(text), () => {})
  await assert.rejects(read('{"stage":"download","bytes":2,"total":2}\n'), /视频链接解析失败/)
  await assert.rejects(read('{"stage":"store"}\n{"code":503,"message":"保存失败"}'), /保存失败/)
  await assert.rejects(read('{"code":402,"message":"credits","data":{"message":"积分不足"}}'), /积分不足/)
})
