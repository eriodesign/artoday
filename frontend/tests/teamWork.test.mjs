import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createTestServer, routerSsr } from './testServer.mjs'

const server = await createTestServer(routerSsr)
const { canonical, mergeDraft, changedFields, suggestedTitle } = await server.ssrLoadModule('/src/lib/workDraft.ts')

test('team file comparisons ignore temporary read signatures without conflating spaces', () => {
  const a = { kind: 'image', url: '/storage/private/team/one/user1/2049/imgA?sig=A' }
  const b = { url: '/storage/private/team/one/user2/2090/imgA?sig=B', kind: 'image' }
  const c = { ...b, url: b.url.replace('one', 'two') }
  assert.equal(canonical(a), canonical(b))
  assert.notEqual(canonical(a), canonical(c))
  assert.equal(changedFields(a, b).length, 0)
  assert.equal(changedFields(b, c)[0].key, 'url')
})

test('conflict choices keep unrelated local and remote changes', () => {
  const base = { f: { prompt: 'base', ratio: '1:1', frame: [{ title: 'title' }] }, files: ['one'] }
  const mine = { f: { prompt: 'new', ratio: '1:1', frame: [{ title: 'edited' }] }, files: ['one', 'local'] }
  const theirs = { f: { prompt: 'other', ratio: '3:4', frame: [{ title: 'title' }] }, files: ['one', 'remote'] }
  for (const choice of ['mine', 'theirs']) {
    const result = mergeDraft(base, mine, theirs, choice)
    assert.deepEqual(result.conflicts, ['f.prompt'])
    assert.equal(result.draft.f.prompt, choice === 'mine' ? 'new' : 'other')
    assert.equal(result.draft.f.ratio, '3:4')
    assert.equal(result.draft.f.frame[0].title, 'edited')
    assert.deepEqual(result.draft.files, ['one', 'remote', 'local'])
  }
  assert.equal(base.f.frame[0].title, 'title')
  assert.deepEqual(theirs.files, ['one', 'remote'])
})

test('removed entries and reordered lists are never silently resurrected', () => {
  const base = { slots: ['frame1','frame2','frame3'] }
  const { draft, conflicts } = mergeDraft(base, { slots: ['frame1'] }, { slots: ['frame2','frame1','frame3'] })
  assert.deepEqual(conflicts, ['slots'])
  assert.deepEqual(draft.slots, ['frame1'])
  assert.deepEqual(mergeDraft({ a: 1 }, {}, { a: 2 }).conflicts, ['a'])
})

test('automatic work titles are short, useful, and do not include media URLs', () => {
  assert.equal(suggestedTitle('海报', { f: { prompt: '  春季\n  外套 ' } }), '春季 外套 · 海报')
  assert.equal(suggestedTitle('海报', { prompt: '/storage/private/team/1/2/3/4?sig=x' }), '海报')
  assert.ok(Array.from(suggestedTitle('海报', { prompt: '🌞'.repeat(130) })).length < 40)
})

test('a pending autosave flushes the latest edit with the acknowledged revision', async () => {
  const { WorkEditor } = await server.ssrLoadModule('/src/lib/workEditor.ts')
  const { default: http } = await server.ssrLoadModule('/src/lib/http.ts')
  const original = { get: http.get, request: http.request, window: globalThis.window, storage: globalThis.localStorage }
  const stored = new Map()
  globalThis.window = { setTimeout, clearTimeout }
  globalThis.localStorage = { getItem: key => stored.get(key), setItem: (key, v) => stored.set(key,v), removeItem: key => stored.delete(key) }
  try {
    const calls = []
    let resume
    const slow = new Promise(resolve => { resume = resolve })
    http.get = async () => ({ revision: 2, draft: { title: 'base' } })
    http.request = async config => {
      assert.equal(config.headers['X-Workspace-ID'], 'space')
      const { draft, base_revision } = config.data
      calls.push([draft.title, base_revision])
      if (calls.length === 1) await slow
      return { revision: base_revision + 1, draft }
    }
    const editor = new WorkEditor({ id: 'work', instance: 'app', uid: 'me', team: 'space', app: 'example',
      initial: {}, title: 'example', path: '/apps/t/example', proposal: false, version: '',
      restore() {}, notify() {}, link() {} })
    await editor.load()
    editor.change({ title: 'first' }, true)
    const save = editor.flush()
    await Promise.resolve()
    editor.change({ title: 'second' }, true)
    resume()
    await save
    assert.deepEqual(calls, [['first',2],['second',3]])
    assert.equal(editor.revision, 4)
    assert.equal(editor.dirty, false)
    assert.equal(stored.size, 0)
    editor.close()
  } finally {
    http.get = original.get
    http.request = original.request
    globalThis.window = original.window
    globalThis.localStorage = original.storage
  }
})

test('a conflicted redo becomes a proposal for that exact result and leaves the main draft intact', async () => {
  const { WorkEditor } = await server.ssrLoadModule('/src/lib/workEditor.ts')
  const { default: http } = await server.ssrLoadModule('/src/lib/http.ts')
  const original = { get: http.get, request: http.request, window: globalThis.window, storage: globalThis.localStorage }
  const stored = new Map()
  globalThis.window = { setTimeout, clearTimeout }
  globalThis.localStorage = { getItem: key => stored.get(key), setItem: (key, v) => stored.set(key, v), removeItem: key => stored.delete(key) }
  try {
    let submitted
    let branch
    const online = { revision: 4, draft: { prompt: 'changed remotely' } }
    http.get = async url => {
      if (url === '/works/w') return { revision: 9 }
      const params = new URL(url, 'https://example.test').searchParams
      assert.equal(params.get('instance'), 'app')
      assert.equal(params.get('app_id'), 'market:single')
      assert.equal(params.get('target_version'), 'fifth')
      return params.has('proposal') ? { revision: 0, draft: online.draft } : { revision: 3, draft: { prompt: 'original' } }
    }
    http.request = async ({ url, data }) => {
      if (url.endsWith('/versions')) {
        submitted = data
        return { id: 'new' }
      }
      if (!url.includes('proposal=1')) throw Object.assign(new Error('conflict'), { status: 409, data: online })
      branch = data.draft
      return { revision: 1, draft: data.draft }
    }
    const editor = new WorkEditor({ id: 'w', instance: 'app', uid: 'me', team: 'space', app: 'market:single', rendition: 'fifth',
      initial: {}, title: '编辑', path: '/apps/edit/custom', proposal: false, version: '',
      restore() {}, notify() {}, link() {} })
    await editor.load()
    editor.change({ prompt: 'local proposal' }, true)
    await assert.rejects(editor.flush(), /冲突/)
    assert.equal(editor.blocked, true)
    await editor.resolve('proposal')
    assert.deepEqual({ ...branch }, { prompt: 'local proposal' })
    assert.deepEqual(submitted, { instance_id: 'app', revision: 9, draft_revision: 1, proposal: true, target_version_id: 'fifth' })
    assert.deepEqual(editor.snapshot, online.draft)
    assert.equal(editor.blocked, false)
    assert.equal(stored.size, 0)
    editor.close()
  } finally {
    http.get = original.get
    http.request = original.request
    globalThis.window = original.window
    globalThis.localStorage = original.storage
  }
})
