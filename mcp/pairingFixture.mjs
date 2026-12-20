import assert from 'node:assert/strict'
import { randomBytes, createHash, createHmac, randomInt } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { WebSocket } from 'ws'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

export const script = fileURLToPath(new URL('./server.mjs', import.meta.url))
const token = () => randomBytes(16).toString('hex')

export async function fixture(t, origin = 'http://127.0.0.1:5173', ttl = 365 * 86400000) {
  const home = await mkdtemp(join(tmpdir(), 'artoday local test '))
  t.after(() => rm(home, { recursive: true, force: true }))
  const env = { HOME: home, USERPROFILE: home, ARTODAY_ORIGIN: origin, ARTODAY_CLIENT: 'codex' }
  const expires = Date.now() + ttl
  const port = randomInt(20000, 44000)
  const url = 'ws://127.0.0.1:' + port
  const code = 'AT3-' + port + '-' + expires + '-' + token()
  const key = createHash('sha256').update(origin + '|' + code).digest('hex')
  const sign = data => createHmac('sha256', Buffer.from(key, 'hex')).update(data).digest('hex')
  const open = (site = origin, path = '') => new WebSocket(url + path, token(), { origin: site })
  async function browser(scope = 'workspace', respond = ({ name, args }) => ({ name, args })) {
    for (let i = 0; i < 150; i++) {
      const socket = open()
      let hello
      try { [hello] = await once(socket, 'message', { signal: AbortSignal.timeout(3000) }) } catch (e) {
        if (e.code !== 'ECONNREFUSED') throw e
        await delay(40)
        continue
      }
      t.after(() => socket.close(4000))
      const { challenge, proof } = JSON.parse(hello)
      const data = 'browser|' + socket.protocol + '|' + challenge
      assert.equal(proof, sign('relay|' + data))
      socket.send(JSON.stringify({ proof: sign('join|' + data), scope }))
      const ready = JSON.parse((await once(socket, 'message'))[0])
      assert.equal(ready.type, 'ready')
      socket.on('message', async raw => {
        const msg = JSON.parse(raw)
        if (msg.id) socket.send(JSON.stringify({ id: msg.id, result: await respond(msg) }))
      })
      return { socket, agents: ready.agents }
    }
    throw new Error('relay did not start')
  }
  async function native(clientId = env.ARTODAY_CLIENT) {
    const client = new Client({ name: clientId, version: '1' })
    await client.connect(new StdioClientTransport({
      command: process.execPath, args: [script], env: { ...env, ARTODAY_CLIENT: clientId },
    }))
    t.after(() => client.close())
    const call = (name, args = {}) => client.callTool({ name, arguments: args })
    const read = async (name, args) => {
      const response = await call(name, args)
      assert.ok(!response.isError, response.content[0].text)
      return JSON.parse(response.content[0].text)
    }
    return { client, call, read, pair: agentName => read('canvas_connect', { code, agentName }) }
  }
  return { home, env, code, expires, browser, native, open }
}
