import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createTestServer } from './testServer.mjs'

const server = await createTestServer()
const { recordDate, formatRecordTime, defaultTimeZone } = await server.ssrLoadModule('/src/lib/recordTime.ts')

test('Beijing display is independent of the client time zone and keeps explicit offsets', () => {
  assert.equal(defaultTimeZone, 'Asia/Shanghai')
  for (const raw of ['2026-12-14 00:05:02', '2026-12-14T00:05:02+08:00', '2026-12-13T16:05:02Z', '2026-12-13T11:05:02-0500']) {
    assert.equal(formatRecordTime(raw), '2026-12-14 00:05')
    assert.equal(formatRecordTime(raw, 'UTC', true), '2026-12-13 16:05:02')
    assert.equal(formatRecordTime(raw, 'America/New_York', true), '2026-12-13 11:05:02')
    assert.equal(formatRecordTime(raw, 'invalid-zone'), '2026-12-14 00:05')
  }
  assert.equal(recordDate('2026-12-14').toISOString(), '2026-12-13T16:00:00.000Z')
  assert.equal(formatRecordTime('unknown'), 'unknown')
  assert.equal(formatRecordTime(''), '')
})
