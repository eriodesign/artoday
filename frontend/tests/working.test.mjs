import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createTestServer } from './testServer.mjs'

const server = await createTestServer()
const { beginWorking, withWorking, useWorkingCount } = await server.ssrLoadModule('/src/lib/working.ts')

test('working lasts through overlapping requests and repeated cleanup', async () => {
  const end = beginWorking()
  await withWorking(async () => assert.equal(useWorkingCount.getState(), 2))
  assert.equal(useWorkingCount.getState(), 1)
  end()
  end()
  assert.equal(useWorkingCount.getState(), 0)
})

test('errors and cancellation release only the failing request', async () => {
  const end = beginWorking()
  for (const error of [new Error('failed'), new DOMException('cancelled', 'AbortError')]) {
    await assert.rejects(withWorking(async () => { throw error }), error)
    assert.equal(useWorkingCount.getState(), 1)
  }
  end()
  assert.equal(useWorkingCount.getState(), 0)
})
