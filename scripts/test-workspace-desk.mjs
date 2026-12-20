// Only run with an isolated localhost MySQL/Redis installation and mock generation.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'

const base = new URL(process.env.WORK_TEST_URL)
assert.equal(base.hostname, '127.0.0.1')
assert.equal(process.env.AI_PROVIDER, 'mock')
const key = randomUUID().slice(0, 5)
const password = randomUUID()
async function api(actor, team, path, body, status, method) {
  const headers = {}
  if (actor) headers.Authorization = 'Bearer ' + actor.token
  if (team) headers['X-Workspace-ID'] = team
  if (body && !(body instanceof FormData)) {
    headers['Content-Type'] = 'application/json'
    body = JSON.stringify(body)
  }
  const res = await fetch(new URL('/api' + path, base), { method: method || (body ? 'POST' : 'GET'), body, headers })
  const result = await res.json()
  assert.ok(status ? res.status === status : res.ok, path + ' ' + res.status + ' ' + result.message)
  return result.data
}
const bm = await api(null, null, '/auth/login', { email: 'bm', password: readFileSync(process.env.BM_PASSWORD_FILE, 'utf8').trim() })
const first = await api(bm, null, '/bm/enterprises', { name: '北辰设计 ' + key })
const second = await api(bm, null, '/bm/enterprises', { name: '南方设计 ' + key })
async function create(name, role, extra = {}, company = first) {
  const email = randomUUID() + '@example.test'
  await api(bm, null, '/bm/enterprises/' + company.id, { action: 'create', email, name, password, role, ...extra })
  return api(null, null, '/auth/login', { email, password })
}
const manager = await create('沈清', 'manager')
await api(bm, null, '/bm/enterprises/' + second.id, { action: 'bind', email: manager.user.email, role: 'manager' })
const peer = await create('另一位经理', 'manager')
const peerHome = peer.user.home_workspace_id
const privateProject = await api(peer, peerHome, '/projects', { name: '经理独立画布' })
await api(manager, peerHome, '/projects', null, 404)
await api(manager, peerHome, '/projects/' + privateProject.id, null, 404)
await api(manager, peerHome, '/projects', { name: '不能代建' }, 404)
await api(manager, peerHome, '/team/history', null, 404)
await api(manager, peerHome, '/team/groups', null, 404)
assert.ok(!(await api(manager, manager.user.home_workspace_id, '/team/space-summary')).some(s => s.id === peerHome))
assert.ok(!(await api(manager, null, '/enterprise/activity?kind=projects&enterprise=' + first.id)).items.some(p => p.id === privateProject.id))
const lead = await create('林薇', 'supervisor', { team_name: '品牌设计组' })
const staff = await create('杨悦', 'employee')
const viewer = await create('王语', 'employee')
const other = await create('周意', 'employee', {}, second)
const home = staff.user.home_workspace_id
const shared = manager.user.shared_workspace_id
const group = (await api(lead, null, '/enterprise/invitations')).groups[0]
const link = await api(lead, null, '/enterprise/invitations', { action: 'invite', group_id: group.id, email: staff.user.email })
await api(staff, null, '/enterprise/invitations', { action: 'accept', token: link.token })
const spaces = await api(manager, null, '/workspaces')
const sub = spaces.find(s => s.id === home)
const team = spaces.find(s => s.name === '品牌设计组')
assert.ok(team?.group_space && sub?.member_home)
assert.equal(sub.parent_space_id, team.id)
assert.ok(!spaces.some(s => s.id === peerHome))
assert.ok(sub.member_library)
const roots = await api(manager, team.id, '/campaigns')
assert.equal(roots.length, 1)
assert.equal(roots[0].is_default, 1)
assert.equal((await api(manager, home, '/campaigns'))[0].id, roots[0].id)
assert.equal((await api(lead, team.id, '/campaigns'))[0].id, roots[0].id)
const site = await api(lead, team.id, '/campaigns', { name: '美国站' })
const category = await api(lead, team.id, '/campaigns', { parent_id: site.id, name: '接发' })
assert.ok((await api(manager, home, '/campaigns')).some(c => c.id === category.id && c.name === '美国站 / 接发'))
await api(manager, shared, '/campaigns', { parent_id: site.id, name: '越界' }, 404)
const assigned = await api(lead, team.id, '/works', {title: '按团队归类', client_request_id: randomUUID()})
assert.equal((await api(lead, team.id, '/works/' + assigned.id)).campaign_id, roots[0].id)
assert.equal(spaces.filter(s => s.common).length, 2)
await api(staff, home, '/team', { action: 'invite', email: viewer.user.email, role: 'viewer' })
const invitation = (await api(viewer, null, '/team')).inbox[0]
await api(viewer, null, '/team', { action: 'accept', id: invitation.id })
assert.equal((await api(viewer, null, '/workspaces')).find(s => s.id === home).parent_space_id, undefined)
const project = await api(staff, home, '/projects', { name: '春季海报版式' })
const campaign = await api(manager, home, '/campaigns', { name: '春季新品上市' })
const design = await api(staff, home, '/works', {
  title: '首发海报设计', campaign_id: campaign.id, client_request_id: randomUUID(),
  instance: { app_id: 'canvas', project_id: project.id, label: project.name, app_path: '/projects/' + project.id + '/workflow' },
})
await api(staff, home, '/works/' + design.id + '/instances', { app_id: 'market:single', label: '图片编辑', app_path: '/apps/single' })
for (const [kind, title] of [['apps', '图片编辑'], ['canvas', project.name]]) {
  const links = await api(viewer, home, '/team/work-links?kind=' + kind + '&campaign=' + campaign.id)
  assert.equal(links.items[0].label, title)
  assert.equal(links.items[0].work_id, design.id)
}
await api(other, home, '/team/work-links', null, 404)
await api(other, home, '/team/history', null, 404)
await api(bm, null, '/bm/credits', { kind: 'add', amount: 100, user_id: staff.user.id, receipt: randomUUID(), note: '工作台测试' })
const upload = new FormData()
upload.append('file', new Blob([Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')], { type: 'image/png' }), 'test.png')
const photo = await api(staff, home, '/assets/upload', upload)
for (const k of ['assets', 'prompts', 'talents', 'canvas']) {
  const path = '/team/library?kind=' + k
  await api(viewer, home, path, null, 403)
  await api(other, home, path, null, 404)
  await api(manager, peerHome, path, null, 404)
  const result = await api(manager, home, path)
  assert.equal(result.total, k === 'assets' ? 1 : 0)
  if (k === 'assets') assert.ok(result.items[0].url)
}
assert.equal((await api(viewer, home, '/campaigns')).some(c => c.id === roots[0].id), false)
const run = await api(staff, home, '/flow-runs', {
  app_id: 'tpl:test', title: '新品主图精修', client_request_id: randomUUID(),
  graph: { version: 1, slots: [{ key: 'photo', kind: 'image', list: true }], fanout: ['photo'],
    nodes: [{ ref: 'n', tool: 'edit_image', args: { mode: 'edit', raw: true, instruction: 'Keep the original photo.' },
      inputs: [{ arg: 'image', from: 'slot:photo' }] }], outputs: { final: 'node:n' } },
  bindings: { photo: Array.from({ length: 3 }, () => ({ kind: 'image', url: photo.url })) },
})
const path = '/team/history/' + run.id
let preview
for (let i = 0; i < 80; i++) {
  preview = await api(manager, home, path)
  if (preview.status === 'done') break
  await delay(250)
}
assert.equal(preview.status, 'done')
assert.equal(preview.outputs.length, 3)
assert.equal(preview.outputs[0].value.remote_url, undefined)
assert.equal(preview.can_import, true)
assert.equal((await api(manager, home, '/team/history?campaign=' + roots[0].id)).total, 1)
assert.equal((await api(manager, home, '/campaigns')).find(c => c.id === roots[0].id).tasks, 1)
assert.equal((await api(manager, home, '/team/history?state=unlinked')).total, 1)
assert.equal((await api(manager, shared, '/team/history')).total, 0)
assert.equal((await api(viewer, home, '/team/history')).total, 0)
await api(manager, shared, path, null, 404)
await api(lead, team.id, path, null, 404)
await api(viewer, home, path, null, 404)
await api(viewer, home, path + '/work', {}, 403)
await api(manager, shared, path + '/work', {}, 404)
// A manager can act on an exact generated image before anyone creates a work.
const feedback = path + '/feedback'
const key2 = preview.outputs[1].image_key
assert.ok(key2 && preview.can_review_images)
const images = (await api(manager, home, '/team/history?images=1')).items[0].images
assert.equal(images.length, 3)
assert.equal(images[1].key, key2)
const request = { image_key: key2, client_request_id: randomUUID(), action: 'changes', body: '调整右侧留白', point: { x: 0.82, y: 0.42 } }
await api(staff, home, feedback, request, 403)
await api(viewer, home, feedback, request, 404)
await api(other, home, feedback, request, 404)
await api(manager, shared, feedback, request, 404)
await api(manager, home, feedback, { ...request, body: '   ' }, 422)
await api(manager, home, feedback, { ...request, point: { x: 2, y: 0 } }, 422)
await api(manager, home, feedback, { ...request, image_key: '99.0' }, 404)
const [sent, again] = await Promise.all([1, 2].map(() => api(manager, home, feedback, request)))
assert.equal(sent.id, again.id)
await api(peer, home, feedback, { ...request, action: 'approved', client_request_id: randomUUID() }, 409)
const own = await api(staff, home, path)
assert.equal((await api(staff, home, '/team/history?state=changes')).total, 1)
assert.equal(own.can_review_images, false)
assert.equal(own.outputs[1].image_state, 'changes')
assert.deepEqual(own.outputs[1].feedback[0].point, request.point)
assert.ok(!own.outputs[0].feedback && !own.work_id)
const inbox = '/notifications?images=all'
const notices = (await api(staff, shared, inbox)).items.filter(n => n.run_id === run.id)
assert.equal(notices.length, 1)
assert.equal(notices[0].image_number, 2)
assert.equal(notices[0].team_id, home)
assert.equal(notices[0].image_key, key2)
assert.equal(notices[0].kind, 'image.changes')
assert.ok(!(await api(viewer, shared, inbox)).items.some(n => n.run_id === run.id))
await api(staff, shared, '/notifications/read?images=all', { id: notices[0].id }, 200, 'PATCH')
assert.ok((await api(staff, home, inbox)).items.find(n => n.id === notices[0].id).read_at)
const reply = await api(staff, home, feedback, { image_key: key2, action: 'reply', after_id: sent.id, client_request_id: randomUUID(), body: '已确认位置' })
assert.ok((await api(manager, shared, inbox)).items.some(n => n.kind === 'image.reply' && n.image_key === key2))
await api(manager, home, feedback, { image_key: key2, action: 'approved', after_id: reply.id, client_request_id: randomUUID() })
await api(manager, home, feedback, { image_key: images[2].key, action: 'comment', body: '色调合适', client_request_id: randomUUID() })
assert.deepEqual((await api(manager, home, '/team/history?images=1')).items[0].images.map(i => i.state), [undefined, 'approved', 'comment'])
assert.equal((await api(staff, home, path)).outputs[1].feedback.length, 3)
assert.equal((await api(staff, home, '/team/history?state=changes')).total, 0)
assert.equal((await api(manager, home, '/team/history?state=unlinked')).total, 1)
const [snapshot, retry] = await Promise.all([manager, staff].map(actor => api(actor, home, path + '/work', { campaign_id: campaign.id })))
assert.equal(snapshot.id, retry.id)
assert.equal((await api(manager, home, path + '/work', {})).id, snapshot.id)
const history = await api(viewer, home, '/team/history?campaign=' + campaign.id)
assert.equal(history.items.length, 1)
assert.equal(history.items[0].work_id, snapshot.id)
const result = await api(viewer, home, path)
assert.ok(result.version_id && result.outputs[0].value.url.startsWith('/storage/private/team/'))
const work = '/works/' + snapshot.id
const detail = await api(staff, home, work)
assert.equal(detail.assignee_id, staff.user.id)
assert.equal(detail.outputs.length, 3)
assert.equal(result.outputs[1].feedback, undefined)
const sharedPreview = (await api(viewer, home, '/team/history?images=1')).items[0].images
assert.equal(sharedPreview.length, 3)
assert.ok(sharedPreview.every(i => i.url.startsWith('/storage/private/team/') && !i.state))
assert.equal((await api(manager, home, '/team/history?images=1')).items[0].images[1].state, 'approved')
assert.equal((await api(manager, home, path)).outputs[1].image_state, 'approved')
await api(viewer, home, feedback, request, 403)
await api(manager, home, feedback, { image_key: images[0].key, action: 'approved', client_request_id: randomUUID() })
assert.notEqual((await api(manager, home, work)).status, 'done')
await api(viewer, home, work + '/comments', { body: '请核对主图留白', anchor: { kind: 'output' }, output_version_id: detail.outputs[0].output_version_id, version_id: result.version_id })
await api(staff, home, work + '/reviews', { revision: detail.revision, reviewer_id: manager.user.id })
const review = (await api(manager, home, work + '/reviews'))[0]
const summary = await api(manager, shared, '/team/space-summary')
assert.deepEqual(summary[0], { id: home, total: 2, review: 1 })
assert.ok(summary.every(s => s.id !== shared && spaces.find(w => w.id === s.id)?.enterprise_id === sub.enterprise_id))
assert.ok(!(await api(viewer, home, '/team/space-summary')).some(s => s.id === team.id))
await api(other, shared, '/team/space-summary', null, 404)
const approve = { items: detail.outputs.map(o => ({ output_version_id: o.output_version_id, decision: 'approved' })) }
await api(viewer, home, work + '/reviews/' + review.id + '/decisions', approve, 403)
assert.equal((await api(manager, home, '/works?status=review')).total, 1)
await api(manager, home, work + '/reviews/' + review.id + '/decisions', approve)
assert.equal((await api(staff, home, work)).status, 'done')
assert.equal((await api(manager, home, '/team/history?work=' + snapshot.id)).items[0].work_status, 'done')
console.log('Workspace tree, canvas/app links, isolated history, image decisions, replies, cross-space notifications, result snapshot, comments and approval passed')
