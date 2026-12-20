import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'
import { createTestServer, routerSsr } from './testServer.mjs'

const server = await createTestServer(routerSsr)
const { workspaceCommand } = await server.ssrLoadModule('/src/lib/canvasWorkspace.ts')
const { useBoardStore: board } = await server.ssrLoadModule('/src/stores/board.ts')
const { default: http } = await server.ssrLoadModule('/src/lib/http.ts')
const { useAuthStore } = await server.ssrLoadModule('/src/stores/auth.ts')
const projects = [{ id: 'A', name: '主图', cover_url: 'private' }, { id: 'B', name: '海报' }, { id: 'C', team_role: 'viewer' }]
const notes = [{ title: '检查', text: '确认背景' }]
let role, navigated
const navigate = path => {
  navigated = path
  window.location = { pathname: path, href: path }
  void board.getState().load(path.split('/').pop())
}
const command = (name, args = {}, check = () => {}) =>
  workspaceCommand('team', name, args, navigate, check, Date.now() + 2000)

beforeEach(async () => {
  globalThis.window = { location: { href: '/projects/A', pathname: '/projects/A' }, setTimeout, clearTimeout }
  globalThis.localStorage = { getItem: key => key === 'artoday.activeWorkspace.user' ? 'team' : null }
  useAuthStore.setState({ user: { id: 'user' } })
  role = 'editor'
  navigated = null
  http.get = async (url, config) => {
    if (url === '/projects') {
      assert.equal(config.headers['X-Workspace-ID'], 'team')
      return projects
    }
    if (url === '/workspaces') return [{ id: 'team', role }]
    return url.endsWith('/canvas') ? { id: 'canvas', canvas_json: {} } : { name: url }
  }
  await board.getState().load('A')
})

test('workspace list exposes only editable project IDs and names and rechecks membership', async () => {
  assert.deepEqual(await command('canvas_list'), {
    currentProjectId: 'A', total: 2, projects: [{ id: 'A', name: '主图' }, { id: 'B', name: '海报' }],
  })
  for (const projectId of ['C', 'outside']) await assert.rejects(command('canvas_open', { projectId }), /不在已授权/)
  assert.equal(navigated, null)
  role = 'viewer'
  await assert.rejects(command('canvas_list'), /编辑权限/)
  await assert.rejects(command('canvas_inspect'), /编辑权限/)
  await assert.rejects(command('canvas_notes', { projectId: 'A', notes }), /编辑权限/)
  assert.equal(board.getState().elements.length, 0)
})

test('missing, stale and revoked targets cannot change the board', async () => {
  await assert.rejects(command('canvas_notes', { notes }), /projectId/)
  await assert.rejects(command('canvas_notes', { projectId: 'B', notes }), /projectId/)
  await assert.rejects(command('canvas_notes', { projectId: 'A', notes }, () => { throw new Error('revoked') }), /revoked/)
  const pending = command('canvas_notes', { projectId: 'A', notes })
  navigate('/projects/B')
  await assert.rejects(pending, /已切换/)
  assert.equal(board.getState().elements.length, 0)
})

test('switch waits for pending edits to save, stops on failure and awaits the new canvas', async () => {
  await command('canvas_notes', { projectId: 'A', notes })
  http.post = async () => { throw new Error('offline') }
  await assert.rejects(command('canvas_open', { projectId: 'B' }), /保存失败/)
  assert.equal(navigated, null)
  const saved = Promise.withResolvers()
  http.post = () => saved.promise
  const saving = board.getState().save()
  const opening = command('canvas_open', { projectId: 'B' })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(navigated, null)
  saved.resolve({})
  await saving
  assert.deepEqual(await opening, { projectId: 'B', name: '海报' })
  assert.equal(navigated, '/projects/B')
  assert.equal((await command('canvas_inspect')).projectId, 'B')
})

const run = (name, args = {}) => command('canvas_' + name, { projectId: 'A', ...args })

test('import, build and edit a graph, delete and undo with connections intact', async () => {
  http.post = async url => {
    assert.equal(url, '/import/link')
    return { title: '商品', images: ['one', 'two'].map(url => ({ url, width: 500, height: 600 })) }
  }
  const { imageIds } = await run('import', { source: 'page', url: 'https://example.com/' })
  assert.equal(imageIds.length, 1)
  const { id } = await run('add', { kind: 'op', tool: 'edit_image', inputs: [{ port: 'image', id: imageIds[0] }] })
  await run('update', { id, params: { mode: 'replace_person' } })
  assert.equal(board.getState().get(id).args.mode, 'replace_person')
  await assert.rejects(run('update', { id, inputs: [{ port: 'image', id }] }), /循环/)
  await assert.rejects(run('update', { id, params: { mode: 'unknown' } }), /参数值/)
  await assert.rejects(run('delete', { ids: [id, 'missing'] }), /不存在/)
  await run('delete', { ids: imageIds })
  assert.deepEqual(board.getState().get(id).inputs, [])
  await run('undo')
  assert.equal(board.getState().get(id).inputs[0].elementId, imageIds[0])
  await run('undo', { redo: true })
  assert.equal(board.getState().get(imageIds[0]), undefined)
})

test('a revoked import cannot land on the board and project deletion respects scope', async () => {
  let revoked = false
  http.post = async () => {
    revoked = true
    return { images: [{ url: 'private', width: 50, height: 50 }] }
  }
  await assert.rejects(command('canvas_import', { projectId: 'A', source: 'page', url: 'https://example.com' }, () => {
    if (revoked) throw new Error('revoked')
  }), /revoked/)
  assert.equal(board.getState().elements.length, 0)
  await assert.rejects(run('trash'), /先切换/)
  await assert.rejects(run('trash', { projectId: 'C' }), /不在已授权/)
  http.delete = async url => assert.equal(url, '/projects/B')
  assert.deepEqual(await run('trash', { projectId: 'B' }), { trashed: 'B' })
})
