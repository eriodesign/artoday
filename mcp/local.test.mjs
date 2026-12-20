import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { readFile, readdir, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { fixture, script } from './pairingFixture.mjs'

const run = promisify(execFile)

test('CLI pairs by stdin, isolates profiles, handles uploads and hands off to native MCP', async t => {
  const { home, env, code, browser, native } = await fixture(t)
  const cli = async (args, name = 'Codex · 分镜', overrides = {}) => {
    const proc = run(process.execPath, [script, ...args], {
      env: { ...env, ARTODAY_AGENT: name, ...overrides }, timeout: 6500,
    })
    proc.child.stdin.end(args[0] === '--pair' ? code + '\n' : '')
    const { stdout, stderr } = await proc
    assert.equal(stderr, '')
    assert.ok(!stdout.includes(code))
    return JSON.parse(stdout)
  }
  await assert.rejects(cli(['--pair'], ''), /agentName/)
  const pairing = cli(['--pair'])
  const { socket } = await browser('workspace', ({ name, args, agent }) => ({ name, args, agent }))
  const { agent, scope } = await pairing
  assert.equal(scope, 'workspace')
  assert.equal(agent.name, 'Codex · 分镜')
  assert.deepEqual((await cli(['--pair'])).agent, agent)
  const dir = join(home, '.artoday', 'mcp', 'run')
  const files = await readdir(dir)
  assert.ok(files.length)
  for (const file of files) {
    assert.ok(!(await readFile(join(dir, file), 'utf8')).includes(code.split('-').at(-1)))
    if (process.getuid) {
      assert.equal((await stat(join(dir, file))).mode & 0o077, 0)
      assert.equal((await stat(dir)).mode & 0o077, 0)
    }
  }
  const { read } = await native()
  const handoff = await read('canvas_connect', { agentName: 'Codex · 角色' })
  assert.equal(handoff.agent.name, 'Codex · 角色')
  assert.notEqual(handoff.agent.id, agent.id)
  const second = await cli(['--pair'], 'Codex · 配音')
  assert.notEqual(second.agent.id, agent.id)
  const list = ['--call', 'canvas_list']
  assert.deepEqual((await cli(list)).agent, agent)
  assert.deepEqual((await cli(list, 'Codex · 配音')).agent, second.agent)
  assert.deepEqual((await read('canvas_open', { projectId: 'A' })).agent, handoff.agent)
  await assert.rejects(cli(list, 'Codex · 未授权'), /canvas_connect/)
  await assert.rejects(cli(list, undefined, { ARTODAY_CLIENT: 'antigravity' }), /canvas_connect/)
  await assert.rejects(cli(list, undefined, { ARTODAY_ORIGIN: 'http://localhost:5173' }), /canvas_connect/)
  await assert.rejects(cli(['--call', 'canvas_open', '{"projectId":"../other"}']))
  await assert.rejects(cli(['--call', 'canvas_arrange', '{"columns":2}']), /projectId/)
  const file = join(home, 'sample.wav')
  await writeFile(file, 'RIFF')
  const upload = await cli(['--upload', file, 'A'])
  assert.deepEqual(upload.args, { name: 'sample.wav', data: 'UklGRg==', projectId: 'A' })
  const imgFile = join(home, 'imagen_out.png')
  await writeFile(imgFile, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  const fulfillUpload = await cli(['--upload', imgFile, 'A', '--op', 'op_1', '--provider', 'Antigravity · Imagen 4', '--summary', '由 Imagen 生成'])
  assert.deepEqual(fulfillUpload.args, {
    name: 'imagen_out.png',
    projectId: 'A',
    opId: 'op_1',
    provider: 'Antigravity · Imagen 4',
    summary: '由 Imagen 生成',
    data: 'iVBORw0KGgo=',
  })
  await assert.rejects(cli(['--upload', script, 'A']), /用法/)
  socket.send(JSON.stringify({ type: 'disconnect' }))
  await new Promise(resolve => socket.once('close', resolve))
  assert.deepEqual(await readdir(dir), [])
  await assert.rejects(cli(list), /canvas_connect/)
})
