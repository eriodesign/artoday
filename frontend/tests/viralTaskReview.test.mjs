import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createTestServer, routerSsr } from './testServer.mjs'

const server = await createTestServer(routerSsr)
const { useTasksStore, viralTaskReview } = await server.ssrLoadModule('/src/stores/tasks.ts')
const { useWorkspacePrefs } = await server.ssrLoadModule('/src/stores/workspacePrefs.ts')
const { default: http } = await server.ssrLoadModule('/src/lib/http.ts')
const { toast } = await server.ssrLoadModule('/src/lib/toast.ts')

const clip = { id: 'abc123', app_id: 'viral-video', title: '试穿', total: 1, status: 'done', viral_review_state: 'first_take' }
const film = { ...clip, id: 'xyz321', viral_review_state: 'attention' }
test('only a completed private C44 review opens the exact run for confirmation', () => {
  assert.equal(viralTaskReview(clip).path, '/apps/viral-video?run=abc123')
  assert.equal(viralTaskReview(clip).label, '首段待确认')
  assert.equal(viralTaskReview(film).label, '待核对')
  for (const patch of [{ own_run: false }, { user_id: 'other' }, { work_id: 'team' }, { id: 'bad&restore=x' }]) {
    assert.equal(viralTaskReview({ ...clip, ...patch }).path, undefined)
    assert.equal(viralTaskReview({ ...film, ...patch }).action, '查看详情')
  }
  for (const patch of [{ viral_review_state: undefined }, { status: 'running' }, { failed_count: 1 },
    { total: 3 }, { app_id: 'market:wig_tryon' }]) {
    assert.equal(viralTaskReview({ ...clip, ...patch }), undefined)
  }
})

test('task poll marks both reviews as pending and opens the clip without starting a new draft', async () => {
  const messages = [], paths = []
  globalThis.document = { visibilityState: 'hidden', title: 'Artoday' }
  globalThis.window = { history: { pushState: (_, __, url) => paths.push(url) }, dispatchEvent() {} }
  globalThis.PopStateEvent = Event
  const runs = [clip, film]
  useWorkspacePrefs.setState({ notices: { confirmation: true, success: true, failure: false } })
  useTasksStore.setState({ loaded: true, runs: runs.map(r => ({ ...r, status: 'running' })) })
  http.get = async () => runs
  toast.success = () => assert.fail('a review is not a success notification')
  toast.message = (text, options) => messages.push({ text, action: options.action })
  await useTasksStore.getState().refresh()
  assert.deepEqual(messages.map(x => x.text), ['「试穿」首段待确认', '「试穿」视频已生成，请核对'])
  assert.equal(document.title, '（! 2）Artoday')
  messages[0].action.onClick()
  assert.deepEqual(paths, ['/apps/viral-video?run=abc123'])
  assert.deepEqual(useTasksStore.getState().unseen, ['xyz321'])
  http.get = async () => [{ ...clip, viral_review_state: 'attention' }, film]
  await useTasksStore.getState().refresh()
  await useTasksStore.getState().refresh()
  assert.equal(messages.length, 3)
  assert.equal(messages[2].text, '「试穿」视频已生成，请核对')
})
