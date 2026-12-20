// Run only against a disposable, local AI_PROVIDER=mock database.
// WORK_TEST_URL=http://127.0.0.1:8788 node scripts/test-team-work.mjs
import { teamAccounts } from './test-team-accounts.mjs'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'

const base = new URL(process.env.WORK_TEST_URL ?? 'about:blank')
assert.equal(base.hostname, '127.0.0.1', 'Set WORK_TEST_URL to an isolated local server')
assert.equal(process.env.AI_PROVIDER, 'mock')
const accounts = {}
let team = ''
const key = () => randomUUID()
async function api(actor, path, body, method = body ? 'POST' : 'GET', status = 0, space = team) {
  const headers = {}
  if (actor) headers.Authorization = 'Bearer ' + accounts[actor].token
  if (space) headers['X-Workspace-ID'] = space
  if (body && !(body instanceof FormData)) {
    headers['Content-Type'] = 'application/json'
    body = JSON.stringify(body)
  }
  const response = await fetch(new URL('/api' + path, base), { method, headers, body })
  const result = await response.json()
  assert.ok(status ? response.status === status : response.ok, `${actor} ${method} ${path}: ${response.status} ${result.message}`)
  return result.data
}
await teamAccounts(api, accounts, { owner: '宋晴', lead: '李雯', editor: '林言', peer: '苏洋', viewer: '小北', outsider: '晓清' })
const uid = role => accounts[role].id
const created = await api('owner', '/workspaces', { name: '设计协作组', description: '协作测试' })
assert.equal(created.collaboration, true)
assert.equal(created.role, 'owner')
team = created.id
const currentSpace = async actor => (await api(actor, '/workspaces')).find(s => s.id === team)
assert.equal((await currentSpace('owner')).collaboration, true)
assert.equal((await api('owner', '/workspaces/' + team, { name: created.name }, 'PUT')).collaboration, true)
for (const role of ['lead', 'editor', 'peer', 'viewer']) {
  await api('owner', '/team', { action: 'invite', role: role === 'viewer' ? 'viewer' : 'editor', email: accounts[role].email })
  await api(role, '/team/groups', undefined, 'GET', 404)
  assert.equal(await currentSpace(role), undefined)
  const directoryEntry = await currentSpace('owner')
  assert.equal(directoryEntry.pending_invites, true)
  assert.equal(directoryEntry.collaboration, true)
  const pending = await api(role, '/team', undefined, 'GET', 0, '')
  await api(role, '/team', { action: 'accept', id: pending.inbox[0].id }, 'POST', 0, '')
  assert.equal((await currentSpace(role)).collaboration, true)
  assert.equal((await currentSpace('owner')).pending_invites, false)
}
assert.equal((await api('owner', '/workspaces/' + team, { name: created.name }, 'PUT')).collaboration, true)
console.log('Solo, pending and joined workspace visibility passed')
const group = await api('owner', '/team/groups', { name: '视觉设计', members: ['lead', 'editor'].map(role => ({
  user_id: uid(role), lead: role === 'lead', primary: true,
})) })
assert.equal((await api('editor', '/team/groups')).members.length, 5)
const { id: campaign } = await api('lead', '/campaigns', { name: '春夏新品' })
const create = { client_request_id: key(), title: '新品详情页 • 主图与文案', brief: '明亮自然光，保留面料纹理。', campaign_id: campaign,
  group_id: group.id, assignee_id: uid('editor'), reviewer_id: uid('lead'),
  instance: { app_id: 'tpl:test', app_path: '/apps/t/test', label: '商品精修' } }
await api('peer', '/works', create, 'POST', 403)
await api('lead', '/works', { ...create, instance: { ...create.instance, app_path: '/apps/t/single' } }, 'POST', 422)
const mine = await api('lead', '/works', { title: '自主工作转派', client_request_id: key() })
const reassignment = '/works/' + mine.id
assert.equal((await api('lead', reassignment)).requires_review, 0)
const transferred = await api('lead', reassignment, { revision: mine.revision, assignee_id: uid('editor') }, 'PATCH')
const assigned = await api('editor', reassignment)
assert.equal(assigned.requires_review, 1)
assert.equal(assigned.reviewer_id, uid('lead'))
await api('editor', reassignment, { revision: transferred.revision, requires_review: false }, 'PATCH', 403)
await api('lead', reassignment, { revision: transferred.revision, requires_review: false }, 'PATCH')
assert.equal((await api('editor', reassignment)).requires_review, 0)
const work = await api('lead', '/works', create)
assert.deepEqual(await api('lead', '/works', create), work)
const item = '/works/' + work.id
const instance = work.instance_id
const draft = item + '/draft?instance=' + instance
await api('editor', draft + '&app_id=market:other', undefined, 'GET', 422)
await api('editor', draft + '&app_id=market:other', { base_revision: 0, draft: {} }, 'PUT', 422)
assert.equal((await api('editor', item)).requires_review, 1)
assert.equal((await api('peer', item)).permissions.edit, false)
await api('outsider', item, undefined, 'GET', 404)
await api('editor', item, undefined, 'GET', 404, '')
await api('viewer', draft, { base_revision: 0, draft: {} }, 'PUT', 403)
await api('peer', draft, { base_revision: 0, draft: {} }, 'PUT', 403)
const upload = new FormData()
upload.append('file', new Blob([Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')], { type: 'image/png' }), 'photo.png')
const photo = await api('editor', '/assets/upload', upload)
assert.deepEqual(await api('owner', '/team/assets'), [])
const libraryFile = { url: photo.url, label: '夹克主图', category: '秋装' }
await api('viewer', '/team/assets', libraryFile, 'POST', 403)
await api('editor', '/team/assets', libraryFile)
for (const q of ['主图', '秋装']) {
  const items = await api('viewer', '/team/assets?q=' + encodeURIComponent(q))
  assert.equal(items.length, 1)
  assert.equal(items[0].label, libraryFile.label)
  assert.equal((await fetch(new URL(items[0].url, base))).status, 200)
}
assert.deepEqual(await api('owner', '/team/assets?q=' + encodeURIComponent('%')), [])
await api('outsider', '/team/assets', undefined, 'GET', 404)
console.log('Opt-in team library, viewer access and scoped search passed')
await api('lead', draft, { base_revision: 0, draft: { image: photo.url } }, 'PUT', 422)
await api('editor', draft, { base_revision: 0, draft: { files: { photo: [{ url: 'https://example.test/photo.jpg' }] } } }, 'PUT', 422)
const saved = await api('editor', draft, { base_revision: 0, draft: { f: { prompt: '春天' }, image: photo.url } }, 'PUT')
const sharedPhoto = saved.draft.image
assert.ok(sharedPhoto.startsWith('/storage/private/team/'))
assert.equal((await fetch(new URL(sharedPhoto, base))).status, 200)
assert.equal((await fetch(new URL(sharedPhoto.split('?')[0], base))).status, 404)
await api('editor', '/assets/' + photo.id, undefined, 'DELETE', 409)
const conflict = await api('lead', draft, { base_revision: 0, draft: { f: { prompt: '夏天' } } }, 'PUT', 409)
assert.equal(conflict.revision, 1)
const proposed = await api('peer', draft + '&proposal=1', { base_revision: 0, draft: { f: { prompt: '秋天' } } }, 'PUT')
assert.equal(proposed.revision, 1)
const proposal = await api('peer', item + '/versions', { instance_id: instance, revision: work.revision, draft_revision: 1, proposal: true })
assert.equal((await api('lead', draft)).draft.f.prompt, '春天')
assert.equal((await api('editor', item)).head_id, null)
await api('editor', item + '/versions/' + proposal.id + '/adopt', { revision: 1, draft_revision: 1, include_draft: true })
assert.equal((await api('lead', draft)).draft.f.prompt, '秋天')
const backup = (await api('editor', item + '/versions')).find(v => v.kind === 'backup')
assert.equal((await api('editor', item + '/versions/' + backup.id)).draft.f.prompt, '春天')
const ping = { session: key(), state: 'editing', instance_id: instance }
await api('editor', item + '/presence', ping)
const activity = await api('lead', '/team/activity?group_id=' + group.id)
assert.ok(activity.sessions.some(s => s.user_id === uid('editor')))
assert.equal(activity.subjects[0].id, work.id)
assert.equal((await api('lead', '/team/dashboard?managed=1')).active, 2)
assert.equal((await api('peer', '/works')).total, 2)
assert.equal((await api('peer', '/works?campaign_id=' + campaign)).total, 1)
await api('editor', item + '/presence', { ...ping, state: 'offline' })
console.log('Team boundary, assignment, draft conflict, proposal, media and presence passed')

const makeRun = (n, extra = {}) => ({
  app_id: 'tpl:test', title: '商品精修', work_id: work.id, instance_id: instance, client_request_id: key(), draft_revision: 2,
  graph: { version: 1, slots: [{ key: 'photo', kind: 'image', list: true }], fanout: ['photo'],
    nodes: [{ ref: 'n', tool: 'edit_image', args: { mode: 'edit', raw: true, instruction: 'Keep the original photo.' },
      inputs: [{ arg: 'image', from: 'slot:photo' }] }], outputs: { final: 'node:n' } },
  bindings: { photo: Array.from({ length: n }, () => ({ kind: 'image', url: sharedPhoto })) }, ...extra,
})
async function finish(id) {
  for (let i = 0; i < 150; i++) {
    const r = await api('peer', '/flow-runs/' + id)
    if (r.status === 'done') {
      assert.equal(r.credits, undefined)
      assert.equal(r.own_run, false)
      assert.ok(r.items[0].final[0].url.startsWith('/storage/private/team/'))
      return r
    }
    assert.ok(['running', 'queued'].includes(r.status), 'unexpected terminal state ' + r.status)
    await delay(300)
  }
  assert.fail('Mock flow did not finish')
}
const initial = makeRun(12)
await api('peer', '/flow-runs', initial, 'POST', 403)
assert.equal((await api('editor', '/flow-runs', { ...initial, dry_run: true })).estimate.items, 12)
const run = await api('editor', '/flow-runs', initial)
assert.equal((await api('editor', '/flow-runs', initial)).id, run.id)
await finish(run.id)
await api('editor', '/flow-runs/' + run.id + '/items/0/rerun', {}, 'POST', 422)
await api('editor', '/flow-runs/' + run.id + '/items/0/review', { status: 'approved' }, 'POST', 422)
await api('editor', '/flow-runs/' + run.id, undefined, 'GET', 404, '')
assert.equal((await api('editor', '/flow-runs', undefined, 'GET', 0, '')).length, 0)
let current = await api('editor', item)
assert.equal(current.outputs.length, 12)
const previous = current
const fifth = current.outputs[4]
const single = draft + '&target_version=' + fifth.output_version_id
const baseFifth = await api('lead', single)
assert.equal(baseFifth.revision, 0)
assert.equal(baseFifth.draft.values.photo.length, 1)
assert.equal(baseFifth.draft.f.prompt, '秋天')
await api('lead', single, { base_revision: 0, draft: { ...baseFifth.draft, f: { prompt: '仅第五项' } } }, 'PUT')
assert.equal((await api('editor', draft)).draft.f.prompt, '秋天')
const redo = makeRun(12, { parent_run_id: run.id, target_output_id: fifth.id, target_version_id: fifth.output_version_id, draft_revision: 1 })
assert.equal((await api('lead', '/flow-runs', { ...redo, dry_run: true })).estimate.items, 1)
await api('lead', '/flow-runs', { ...redo, target_version_id: current.outputs[0].output_version_id }, 'POST', 409)
const retry = await api('lead', '/flow-runs', redo)
await finish(retry.id)
current = await api('editor', item)
assert.equal(current.outputs.length, 12)
assert.equal(current.outputs[4].creator_id, uid('lead'))
assert.equal(current.outputs[4].run_id, retry.id)
const originalTask = await api('peer', '/team/history/' + run.id)
const retryTask = await api('peer', '/team/history/' + retry.id)
assert.equal(originalTask.outputs.length, 12)
assert.equal(originalTask.outputs[4].output_version_id, fifth.output_version_id)
assert.deepEqual(retryTask.outputs.map(item => item.output_version_id), [current.outputs[4].output_version_id])
assert.notEqual(originalTask.version_id, retryTask.version_id)
await api('lead', single, undefined, 'GET', 409)
await api('lead', '/flow-runs', { ...redo, client_request_id: key() }, 'POST', 409)
const latestFifth = await api('editor', draft + '&target_version=' + current.outputs[4].output_version_id)
assert.equal(latestFifth.draft.f.prompt, '仅第五项')
assert.equal((await api('lead', '/flow-runs/' + retry.id)).own_run, true)
assert.equal((await api('editor', '/flow-runs/' + retry.id)).own_run, false)
for (const [i, o] of previous.outputs.entries()) {
  assert.equal(o.output_version_id === current.outputs[i].output_version_id, i !== 4)
}
assert.equal((await api('peer', item + '/versions/' + previous.head_id)).outputs[4].output_version_id, fifth.output_version_id)
console.log('12 outputs, payer identity, 5th-only regeneration and immutable history passed')
const batch = { anchor: { kind: 'output' }, body: '请检查这组', output_version_ids: current.outputs.slice(0, 3).map(o => o.output_version_id) }
await api('viewer', item + '/comments', { ...batch, output_version_ids: [...batch.output_version_ids, fifth.output_version_id] }, 'POST', 422)
assert.equal((await api('viewer', item + '/comments')).length, 0)
await api('viewer', item + '/comments', batch)
assert.equal((await api('viewer', item + '/comments')).length, 3)
const note = await api('viewer', item + '/comments', {
  body: '这里有一道阴影', anchor: { kind: 'rect', points: [{ x: .1, y: .2 }, { x: .5, y: .7 }] },
  output_version_id: current.outputs[4].output_version_id, mentions: [uid('editor')],
})
await api('editor', item + '/comments', { body: '收到', parent_id: note.id })
await api('lead', item + '/comments/' + note.id, { required: true, assignee_id: uid('editor') }, 'PATCH')
await api('editor', item + '/reviews', { revision: current.revision }, 'POST', 422)
await api('editor', item + '/comments/' + note.id, { status: 'resolved' }, 'PATCH')
const more = Array.from({ length: 8 }, (_, i) => ({ kind: 'text', text: '商品文案 ' + (i + 1) }))
await api('editor', item + '/versions', { revision: current.revision, instance_id: instance, draft_revision: 2, outputs: more })
current = await api('editor', item)
assert.equal(current.outputs.length, 20)
await api('editor', item, { revision: current.revision, status: 'done' }, 'PATCH', 422)
const round = await api('editor', item + '/reviews', { revision: current.revision })
const decisionURL = item + '/reviews/' + round.id + '/decisions'
await api('editor', decisionURL, { items: [] }, 'POST', 422)
const decisions = current.outputs.map((o, i) => ({ output_version_id: o.output_version_id, decision: i < 17 ? 'approved' : 'rejected', reason: i < 17 ? '' : '请精简文案' }))
await api('peer', decisionURL, { items: decisions }, 'POST', 403)
await api('lead', decisionURL, { items: decisions })
current = await api('editor', item)
assert.equal(current.approved_count, 17)
assert.equal(current.status, 'changes')
await api('editor', item + '/versions', { revision: current.revision, instance_id: instance, draft_revision: 2,
  outputs: current.outputs.slice(17).map((o,i) => ({ kind: 'text', text: '春夏款 ' + i, target_output_id: o.id })) })
current = await api('editor', item)
const next = await api('editor', item + '/reviews', { revision: current.revision })
const pending = (await api('lead', item + '/reviews'))[0].items
assert.equal(pending.length, 3)
await api('lead', item + '/reviews/' + next.id + '/decisions', { items: pending.map(p => ({ output_version_id: p.output_version_id, decision: 'approved' })) })
assert.equal((await api('viewer', item)).status, 'done')
assert.equal((await api('peer', item + '/delivery')).outputs.length, 20)
assert.ok((await api('editor', '/notifications')).unread)
await api('editor', '/notifications/read', { all: true }, 'PATCH')
assert.equal((await api('editor', '/notifications')).unread, 0)
const headers = actor => ({ Authorization: 'Bearer ' + accounts[actor].token, 'X-Workspace-ID': team })
const file = await fetch(new URL('/api' + item + '/delivery/download', base), { headers: headers('peer') })
assert.equal(file.status, 200)
const directory = mkdtempSync(join(tmpdir(), 'team-delivery-'))
try {
  const path = join(directory, 'work.zip')
  writeFileSync(path, Buffer.from(await file.arrayBuffer()))
  execFileSync('unzip', ['-t', path])
  const manifest = JSON.parse(execFileSync('unzip', ['-p', path, 'manifest.json'], { encoding: 'utf8' }))
  assert.equal(manifest.outputs.length, 20)
  assert.equal(manifest.outputs.filter(o => o.file.endsWith('.txt')).length, 8)
  assert.equal(JSON.stringify(manifest).includes('?sig='), false)
  assert.equal(manifest.version_id, (await api('editor', item)).head_id)
} finally { rmSync(directory, { recursive: true, force: true }) }
const project = await api('owner', '/projects', { name: '宣传稿画布' })
const privateProject = await api('owner', '/projects', { name: '个人画布' }, 'POST', 0, '')
const link = project => ({ app_id: 'canvas', app_path: '/projects/' + project.id + '/workflow', project_id: project.id, label: project.name })
await api('owner', '/works', { client_request_id: key(), title: '禁止跨空间关联', instance: link(privateProject) }, 'POST', 404)
const board = await api('editor', '/works', { client_request_id: key(), title: '创意画布', instance: link(project) })
const boardPath = '/works/' + board.id
const path = '/projects/' + project.id + '/canvas'
const canvas = await api('editor', path)
const savedBoard = await api('editor', path + '/save', { canvas_id: canvas.id, base_revision: canvas.revision,
  canvas_json: { schema: 'creator.board', version: 1, elements: [{ id: 'n001', type: 'text', text: '一版' }] } })
const snapshot = { instance_id: board.instance_id, canvas_id: canvas.id, base_revision: savedBoard.revision, revision: board.revision }
await api('peer', boardPath + '/canvas-snapshots', snapshot, 'POST', 403)
await api('editor', boardPath + '/canvas-snapshots', { ...snapshot, base_revision: canvas.revision }, 'POST', 409)
const pinned = await api('editor', boardPath + '/canvas-snapshots', snapshot)
await api('editor', path + '/save', { canvas_id: canvas.id, base_revision: savedBoard.revision,
  canvas_json: { schema: 'creator.board', version: 1, elements: [] } })
assert.equal((await api('viewer', boardPath + '/versions/' + pinned.id + '/canvas')).canvas_json.elements[0].text, '一版')
await api('viewer', boardPath + '/comments', { body: '调整字号', version_id: pinned.id, anchor: { kind: 'node', instance_id: board.instance_id, key: 'n001' } })
assert.equal((await api('lead', '/works?project_id=' + project.id)).total, 1)
assert.equal((await api('lead', boardPath + '/comments'))[0].anchor.key, 'n001')
console.log('Team canvas scope, stale snapshots, pinned content and node comments passed')
const viewerURL = (await api('viewer', item)).outputs[0].value.url
const roster = await api('owner', '/team')
const signal = AbortSignal.timeout(12000)
const stream = await fetch(new URL('/api/team/events', base), { headers: headers('viewer'), signal })
assert.equal(stream.status, 200)
const reader = stream.body.pipeThrough(new TextDecoderStream()).getReader()
const snapshotFrame = (await reader.read()).value
assert.match(snapshotFrame, /snapshot/)
assert.match(snapshotFrame, /"role":"viewer"/)
const viewer = roster.members.find(m => m.email === accounts.viewer.email)
await api('owner', '/team', { action: 'role', id: viewer.id, role: 'editor' })
let changed = ''
while (!changed.includes('"role":"editor"')) {
  const message = await reader.read()
  if (message.done) break
  changed += message.value
}
assert.match(changed, /"role":"editor"/)
await api('owner', '/team', { action: 'remove', id: viewer.id })
await api('viewer', item, undefined, 'GET', 404)
let events = ''
while (!events.includes('revoked')) {
  const message = await reader.read()
  if (message.done) break
  events += message.value
}
assert.match(events, /revoked/)
await reader.cancel()
assert.equal((await fetch(new URL(viewerURL, base))).status, 404)
console.log('Comments, 17/20 pass, 3 resubmitted, delivery, notification and revocation passed')


// Spreadsheet requests can finish out of order. Local item index 0 must
// never clobber another spreadsheet row or change an unrelated approval.
const spreadsheet = await api('editor', '/works', { client_request_id: key(), title: '表格任务', instance: create.instance })
const sheet = '/works/' + spreadsheet.id
const rowsRun = rows => makeRun(rows.length, { work_id: spreadsheet.id, instance_id: spreadsheet.instance_id, draft_revision: 0,
  item_overrides: rows.map(i => ({ n: { instruction: 'Row ' + i } })), meta: { batch: { id: 'local-batch', rows } } })
const parts = await Promise.all([[4, 5], [1, 2, 3]].map(rows => api('editor', '/flow-runs', rowsRun(rows))))
await Promise.all(parts.map(r => finish(r.id)))
const completeSheet = await api('lead', sheet)
assert.deepEqual(completeSheet.outputs.map(o => o.slot), ['0:0', '1:0', '2:0', '3:0', '4:0'])
for (const o of completeSheet.outputs) {
  const d = await api('lead', sheet + '/draft?instance=' + spreadsheet.instance_id + '&target_version=' + o.output_version_id)
  assert.equal(d.draft.overrides.n.instruction, 'Row ' + (1 + Number(o.slot.split(':')[0])))
  assert.equal(d.draft.values.photo.length, 1)
  assert.ok(d.draft.values.photo[0].url.startsWith('/storage/private/team/'))
}
const remove = { revision: completeSheet.revision, instance_id: spreadsheet.instance_id, draft_revision: 0,
  remove_output_version_ids: [completeSheet.outputs[1].output_version_id] }
await api('peer', sheet + '/versions', remove, 'POST', 403)
await api('editor', sheet + '/versions', { ...remove, remove_output_version_ids: [fifth.output_version_id] }, 'POST', 409)
await api('editor', sheet + '/versions', remove)
const fewer = await api('editor', sheet)
assert.equal(fewer.outputs.length, 4)
assert.equal((await api('peer', sheet + '/versions/' + completeSheet.head_id)).outputs.length, 5)
await api('editor', sheet + '/versions/' + completeSheet.head_id + '/adopt', {
  revision: fewer.revision, output_ids: [completeSheet.outputs[1].id] })
const restored = await api('editor', sheet)
assert.deepEqual(restored.outputs.map(o => o.output_version_id), completeSheet.outputs.map(o => o.output_version_id))
await api('editor', sheet, { revision: restored.revision, status: 'blocked', blocker: '等待主图' }, 'PATCH')
assert.ok((await api('lead', '/notifications')).items.some(n => n.kind === 'work.blocked' && n.work_id === spreadsheet.id))
const blocked = await api('lead', sheet)
await api('editor', sheet, { revision: blocked.revision, status: 'active', reviewer_id: uid('lead'), requires_review: true }, 'PATCH')
// Only authorized editors may confirm copy. The next run is billed to its caller.
const plan = await api('lead', '/works', { title: '跨账号策划', assignee_id: uid('editor'), group_id: group.id,
  client_request_id: key(), instance: { app_id: 'market:product_main', app_path: '/apps/t/product_main', label: '商品主图' } })
const planFields = { imageCount: 1, aspectRatio: '1:1', resolution: '2K', targetPlatform: 'taobao',
  productMainMode: 'auto', productMainScreenPlanMode: 'auto' }
const planDraft = await api('editor', '/works/' + plan.id + '/draft?instance=' + plan.instance_id, {
  base_revision: 0, draft: { f: planFields, assets: { primary: [{ url: photo.url, kind: 'image' }] } },
}, 'PUT')
const planURL = '/works/' + plan.id + '/draft?instance=' + plan.instance_id
const revised = await api('lead', planURL, { base_revision: 1, draft: { ...planDraft.draft, label: '主管建议' } }, 'PUT')
await api('lead', planURL, { base_revision: revised.revision, draft: { ...revised.draft, label: '主管修改' } }, 'PUT')
const backups = (await api('peer', '/works/' + plan.id + '/versions')).filter(v => v.kind === 'backup')
assert.equal(backups.length, 1)
assert.equal(backups[0].creator_id, uid('editor'))
assert.equal((await api('peer', '/works/' + plan.id + '/versions/' + backups[0].id)).draft.label, undefined)
const planRequest = (stage, extra = {}) => ({
  app_id: 'market:product_main', work_id: plan.id, instance_id: plan.instance_id, draft_revision: 3,
  title: '商品主图', client_request_id: key(), meta: { workflow: 'product_main', stage, input: planFields, ...extra },
  graph: { version: 1, slots: [{ key: 'primary_1', kind: 'image' }], nodes: [{
    ref: 'n', tool: stage === 'review' ? 'analyze_image' : 'generate_image',
    args: stage === 'review' ? { task: 'custom', question: '商品描述' } : { prompt: '封面', count: 1 },
    inputs: [{ arg: stage === 'review' ? 'image' : 'reference_images', from: 'slot:primary_1' }],
  }], outputs: { final: 'node:n' } },
  bindings: { primary_1: planDraft.draft.assets.primary },
})
const planned = await api('editor', '/flow-runs', planRequest('review'))
let planning
for (let i = 0; i < 75; i++) {
  planning = await api('lead', '/flow-runs/' + planned.id)
  if (!['queued', 'running'].includes(planning.status)) break
  await delay(150)
}
assert.equal(planning.status, 'awaiting_confirmation')
assert.equal(planning.can_confirm, true)
assert.equal((await api('peer', '/flow-runs/' + planned.id)).can_confirm, false)
const confirm = planRequest('image', { confirmedFrom: planned.id })
await api('peer', '/flow-runs', { ...confirm, proposal: true }, 'POST', 403)
const confirmed = await api('lead', '/flow-runs', confirm)
await finish(confirmed.id)
const continued = await api('lead', '/flow-runs/' + confirmed.id)
assert.ok(continued.own_run)
assert.equal(continued.parent_run_id, planned.id)
assert.equal((await api('editor', '/flow-runs/' + planned.id)).status, 'done')
assert.equal((await api('lead', '/flow-runs', confirm)).id, confirmed.id)
await api('editor', '/flow-runs', { ...confirm, client_request_id: key() }, 'POST', 409)
console.log('Cross-account copy approval, payer and idempotency passed')

const reviewSheet = await api('editor', sheet + '/reviews', { revision: (await api('editor', sheet)).revision })
const lead = roster.members.find(m => m.email === accounts.lead.email)
await api('owner', '/team', { action: 'role', id: lead.id, role: 'viewer' })
assert.equal((await api('lead', sheet)).permissions.edit, false)
assert.equal((await api('editor', sheet + '/reviews')).find(r => r.id === reviewSheet.id).status, 'withdrawn')
await api('owner', '/team', { action: 'role', id: lead.id, role: 'editor' })
assert.equal((await api('lead', sheet)).permissions.edit, false)
assert.equal((await api('lead', sheet)).reviewer_id, null)
const reassigned = await api('editor', sheet)
await api('editor', sheet, { revision: reassigned.revision, requires_review: false }, 'PATCH')
await api('editor', sheet, { revision: (await api('editor', sheet)).revision, status: 'done' }, 'PATCH')
assert.equal((await api('editor', sheet)).status, 'done')
console.log('Batch row identity, supervisor alerts, review withdrawal and revocation on demotion passed')

// Explicit copies must neither reassign nor confer access to the original.
const definition = (publication, name) => ({
  name, category: 'board_recipe',
  workflow_json: { name, publication, inputs: [], nodes: [
    { ref: 'image', tool: 'generate_image', links: [], args: { prompt: '春季商品图' }, dx: 0, dy: 0 },
  ] },
})
const privateApp = await api('editor', '/templates', definition('draft', '私有工作流'), 'POST', 0, '')
const versioned = { app_id: 'tpl:tpl_' + privateApp.id, app_path: '/apps/t/tpl_' + privateApp.id, label: privateApp.name, template_version: 1 }
const attachApp = () => ({ title: '模板副本', client_request_id: key(), instance: versioned })
await api('editor', '/works', attachApp(), 'POST', 403)
await api('editor', '/templates/' + privateApp.id, definition('published', '已发布版本'), 'PUT', 0, '')
assert.equal((await api('editor', '/team/templates'))[0].version, 2)
assert.equal((await api('peer', '/team/templates')).length, 0)
await api('editor', '/works', attachApp(), 'POST', 404)
versioned.template_version = 2
await api('peer', '/works', attachApp(), 'POST', 404)
const pinnedApp = await api('editor', '/works', attachApp())
const copyURL = '/works/' + pinnedApp.id + '/instances/' + pinnedApp.instance_id + '/template'
await api('outsider', copyURL, undefined, 'GET', 404)
await api('editor', '/templates/' + privateApp.id, definition('published', '升级后的版本'), 'PUT', 0, '')
await api('editor', '/templates/' + privateApp.id, undefined, 'DELETE', 0, '')
const copyDetails = await api('peer', copyURL)
assert.equal(copyDetails.recipe.name, '已发布版本')
assert.equal(copyDetails.version, 2)
assert.equal(copyDetails.recipe.nodes[0].args.prompt, '春季商品图')
console.log('Only published owner templates can be pinned. Team copy survived source changes and deletion.')

const personal = makeRun(1, { work_id: undefined, instance_id: undefined, bindings: { photo: [{ kind: 'image', url: photo.url }] } })
const original = await api('editor', '/flow-runs', personal, 'POST', 0, '')
for (let i = 0; i < 100; i++) {
  const status = (await api('editor', '/flow-runs/' + original.id, undefined, 'GET', 0, '')).status
  if (status === 'done') break
  assert.ok(['queued', 'running'].includes(status))
  await delay(200)
}
const unlinked = await api('owner', '/enterprise/runs/' + original.id + '/results')
assert.ok(unlinked.items[0].outputs.length)
await api('lead', '/enterprise/runs/' + original.id + '/results', undefined, 'GET', 404)
const copy = { title: '从个人空间复制', client_request_id: key(), instance: create.instance,
  import_draft: { values: personal.bindings }, import_run_id: original.id }
await api('peer', '/works', copy, 'POST', 404)
const copied = await api('editor', '/works', copy)
const readable = await api('lead', '/works/' + copied.id)
assert.equal(readable.outputs.length, 1)
assert.equal(readable.outputs[0].run_id, null)
assert.equal(readable.runs.length, 0)
assert.ok(readable.outputs[0].value.url.startsWith('/storage/private/team/'))
await api('lead', '/flow-runs/' + original.id, undefined, 'GET', 404)
assert.equal((await api('editor', '/flow-runs/' + original.id, undefined, 'GET', 0, '')).id, original.id)
const assignee = roster.members.find(m => m.email === accounts.editor.email)
await api('owner', '/team', { action: 'remove', id: assignee.id })
assert.equal((await api('owner', '/works/' + copied.id)).assignee_id, uid('owner'))
await api('editor', '/works/' + copied.id, undefined, 'GET', 404)
console.log('Opt-in personal copy, source privacy and departure handoff passed')
for (const role of ['peer', 'lead']) {
  const member = roster.members.find(m => m.email === accounts[role].email)
  await api(role, '/team', { action: 'leave', id: member.id })
  assert.equal(await currentSpace(role), undefined)
  assert.equal((await currentSpace('owner')).collaboration, true)
}
console.log('Enterprise workspace stays visible after last guest leaves')
