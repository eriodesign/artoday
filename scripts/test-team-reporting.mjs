// Use only with a disposable local database and no paid providers.
// AI_PROVIDER=mock WORK_TEST_URL=http://127.0.0.1:8788 node scripts/test-team-reporting.mjs
import { teamAccounts } from './test-team-accounts.mjs'
import assert from 'node:assert/strict'
import { randomUUID as key } from 'node:crypto'

const base = new URL(process.env.WORK_TEST_URL || 'about:blank')
assert.equal(base.hostname, '127.0.0.1')
assert.equal(process.env.AI_PROVIDER, 'mock')
const accounts = {}
let team = ''
async function api(actor, path, body, status = 200, space = team, method = body ? 'POST' : 'GET') {
  const headers = { 'Content-Type': 'application/json' }
  if (actor) headers.Authorization = 'Bearer ' + accounts[actor].token
  if (space) headers['X-Workspace-ID'] = space
  const result = await fetch(new URL('/api' + path, base), { headers, method, body: JSON.stringify(body) })
  const payload = await result.json()
  assert.ok(status === 200 ? result.ok : result.status === status,
    `${actor} ${method} ${path}: ${result.status} ${payload.message || ''}`)
  return payload.data
}
const uid = who => accounts[who].id
const directory = (actor = 'owner') => api(actor, '/team')
const member = async (name, actor) => (await directory(actor)).members.find(m => m.user_id === uid(name))
const invite = (actor, person, role = 'editor', status = 200) =>
  api(actor, '/team', { action: 'invite', email: accounts[person].email, role }, status)
const accept = async (name, by) => {
  const pending = (await api(name, '/team', undefined, 200, '')).inbox[0]
  assert.equal(pending.name, accounts[by].name)
  await api(name, '/team', { action: 'accept', id: pending.id }, 200, '')
}
const configure = async (person, changes, status = 200, actor = 'owner') =>
  api(actor, '/team', { action: 'organization', id: (await member(person)).id, ...changes }, status)
const setManager = (person, manager, status) => configure(person, { manager_id: manager ? uid(manager) : '' }, status)
const assign = (actor, who, title, status, extra) => api(actor, '/works', {
  client_request_id: key(), assignee_id: uid(who), title, ...extra,
}, status)
const instance = { app_id: 'tpl:test', app_path: '/apps/t/test', label: '主图设计' }
await teamAccounts(api, accounts, {
  owner: '林一', head: '周宁', zhang: '张三', li: '李四', one: '王五', two: '赵六',
  intern: '小满', viewer: '顾青', outsider: '宋晴', invitee: '新成员',
})
team = (await api('owner', '/workspaces', { name: '视觉设计部' })).id
for (const role of ['head', 'zhang', 'one', 'two', 'intern', 'viewer']) {
  await invite('owner', role, role === 'viewer' ? 'viewer' : 'editor')
  await accept(role, 'owner')
}
await invite('zhang', 'li', 'editor', 409)
await configure('zhang', { can_invite: true }, 403, 'zhang')
await configure('zhang', { can_invite: true })
assert.equal((await directory('zhang')).can_invite, true)
await invite('zhang', 'li')
assert.equal((await member('li')).pending, true)
assert.equal((await member('li', 'zhang')).invited_by, uid('zhang'))
assert.equal(await member('li', 'head'), undefined)
await setManager('li', 'owner', 422)
await setManager('one', 'li', 422)
await api('head', '/team', { action: 'revoke', id: (await member('li')).id }, 409)
await accept('li', 'zhang')
assert.equal((await member('li')).manager_id, null)
assert.equal((await member('li', 'zhang')).email, '')
await configure('viewer', { can_invite: true })
await invite('viewer', 'invitee', 'editor', 409)
await invite('viewer', 'invitee', 'viewer')
const pending = await member('invitee')
await configure('viewer', { can_invite: false })
await api('invitee', '/team', { action: 'accept', id: pending.id }, 409, '')
assert.equal(await member('invitee'), undefined)
console.log('Delegated invites, private addresses, role ceiling, revocation and independent reporting passed')

await setManager('head', 'owner')
for (const name of ['zhang', 'li']) await setManager(name, 'head')
for (const name of ['one', 'two']) await setManager(name, 'li')
await setManager('intern', 'one')
await setManager('li', 'li', 422)
await setManager('li', 'intern', 422)
await setManager('head', 'two', 422)
await setManager('one', 'viewer', 422)
await setManager('one', 'outsider', 422)
await configure('two', { manager_id: uid('zhang') }, 403, 'li')
assert.equal((await member('li')).invited_by, uid('zhang'))
assert.equal((await member('li')).manager_id, uid('head'))
assert.equal((await api('zhang', '/team/groups')).members.find(m => m.user_id === uid('intern')).manager_id, uid('one'))
const secondTeam = (await api('head', '/workspaces', { name: '独立工作区' }, 200, '')).id
await api('head', '/team', { action: 'organization', id: (await member('li')).id, manager_id: uid('head') }, 422, secondTeam)
await api('head', '/works?reports=all&manager_id=' + uid('outsider'), undefined, 404)
await api('head', '/works?reports=other', undefined, 422)
console.log('Owner-only hierarchy, independent workspaces, self and indirect cycle checks passed')

const work = await assign('head', 'one', '夹克上身照', 200, { instance })
const item = '/works/' + work.id
const draft = item + '/draft?instance=' + work.instance_id
const other = await assign('head', 'zhang', '户外主图', 200, { instance, collaborators: [uid('one')] })
const rootTask = await assign('head', 'li', '安排本周计划')
await assign('li', 'two', '本周选题')
await assign('head', 'intern', '场景图整理')
await assign('zhang', 'li', '邀请人不可直接派单', 403)
await assign('li', 'zhang', '不能跨支派单', 403)
const original = await api('one', item)
assert.equal(original.requires_review, 1)
assert.equal(original.reviewer_id, uid('li'))
assert.equal(original.reviewer_auto, 1)
assert.equal((await api('zhang', item)).permissions.manage, false)
assert.equal((await api('head', item)).permissions.manage, true)
assert.equal((await api('head', item)).permissions.review, false)
assert.equal((await api('li', item)).permissions.review, true)
await api('li', item, { revision: original.revision, assignee_id: uid('zhang') }, 403, team, 'PATCH')
await api('zhang', draft, { base_revision: 0, draft: {} }, 403, team, 'PUT')
await api('head', draft, { base_revision: 0, draft: { f: { prompt: '橙色夹克' } } }, 200, team, 'PUT')
assert.equal((await api('li', draft)).draft.f.prompt, '橙色夹克')
assert.equal((await api('head', '/works?reports=direct')).total, 2)
assert.equal((await api('head', '/works?reports=all')).total, 5)
assert.equal((await api('li', '/team/dashboard?reports=all')).total, 3)
assert.equal((await api('li', '/team/dashboard?reports=direct')).total, 2)
assert.equal((await api('head', '/works?reports=all&manager_id=' + uid('li'))).total, 3)
assert.equal((await api('zhang', '/works?reports=all')).total, 0)
assert.equal((await api('zhang', '/works?reports=all&manager_id=' + uid('li') + '&editable=1')).total, 0)
assert.equal((await api('li', '/works?editable=1')).total, 4)
await api('one', '/works/' + other.id + '/presence', { state: 'editing', session: key(), instance_id: other.instance_id })
const live = await api('li', '/team/activity?reports=direct')
assert.equal(live.members.length, 2)
assert.ok(live.sessions.some(s => s.user_id === uid('one') && s.work_id === other.id))
assert.ok(live.subjects.some(s => s.id === other.id))
assert.equal((await api('zhang', '/team/activity?reports=all')).sessions.length, 0)
assert.equal((await api('li', '/works/' + rootTask.id)).reviewer_id, uid('head'))
console.log('Three reporting levels, assignment, editing, scope filters and cross-team assistance passed')

await api('one', item + '/versions', {
  revision: original.revision, instance_id: work.instance_id, draft_revision: 1,
  outputs: [{ kind: 'text', text: '夹克商品文案' }],
})
const beforeReview = await api('one', item)
const review = await api('one', item + '/reviews', { revision: beforeReview.revision })
assert.equal((await api('li', item + '/reviews'))[0].reviewer_id, uid('li'))
const decision = { items: [{ output_version_id: beforeReview.outputs[0].output_version_id, decision: 'approved' }] }
await api('head', item + '/reviews/' + review.id + '/decisions', decision, 403)
const fixed = await assign('owner', 'one', '指定审核人', 200, { reviewer_id: uid('head') })
await setManager('one', 'zhang')
const moved = await api('one', item)
assert.equal(moved.status, 'active')
assert.equal(moved.reviewer_id, uid('zhang'))
assert.equal((await api('one', item + '/reviews'))[0].status, 'withdrawn')
assert.equal((await api('one', '/works/' + fixed.id)).reviewer_id, uid('head'))
assert.equal((await api('li', item)).permissions.edit, false)
assert.equal((await api('zhang', item)).permissions.edit, true)
await api('li', item + '/reviews/' + review.id + '/decisions', decision, 403)
const next = await api('one', item + '/reviews', { revision: moved.revision })
await api('zhang', item + '/reviews/' + next.id + '/decisions', decision)
assert.equal((await api('one', item)).status, 'done')
await setManager('one', 'li')
assert.equal((await api('one', item)).reviewer_id, uid('zhang'))
const transferred = await assign('head', 'zhang', '工作改派')
await api('head', '/works/' + transferred.id, { revision: transferred.revision, assignee_id: uid('one') }, 200, team, 'PATCH')
assert.equal((await api('one', '/works/' + transferred.id)).reviewer_id, uid('li'))
const self = await assign('one', 'one', '自主创作', 200, { requires_review: true })
assert.equal((await api('one', '/works/' + self.id)).reviewer_id, uid('li'))
await api('one', '/works/' + self.id, { revision: self.revision, status: 'blocked', blocker: '需要换底图' }, 200, team, 'PATCH')
assert.ok((await api('li', '/notifications')).items.some(n => n.kind === 'work.blocked' && n.work_id === self.id))
// When the supervisor submits a voluntary review on a report's behalf,
// the default may not resolve back to the submitting supervisor.
const assisted = await assign('two', 'two', '主管代为送审', 200, { instance })
const assistedPath = '/works/' + assisted.id
await api('two', assistedPath + '/draft?instance=' + assisted.instance_id,
  { base_revision: 0, draft: { f: { prompt: '封面' } } }, 200, team, 'PUT')
await api('two', assistedPath + '/versions', {
  revision: assisted.revision, instance_id: assisted.instance_id, draft_revision: 1,
  outputs: [{ kind: 'text', text: '封面标题' }],
})
const voluntary = await api('li', assistedPath)
assert.equal(voluntary.requires_review, 0)
assert.equal(voluntary.reviewer_id, null)
await api('li', assistedPath + '/reviews', { revision: voluntary.revision, reviewer_id: uid('li') }, 422)
await api('li', assistedPath + '/reviews', { revision: voluntary.revision })
assert.equal((await api('owner', assistedPath + '/reviews'))[0].reviewer_id, uid('owner'))
// A group assignment predating the supervisor should keep its assigning
// lead on a metadata edit, then follow a newly appointed direct supervisor.
await setManager('two', '')
const group = await api('owner', '/team/groups', { name: '海报组', members: ['head', 'two'].map(actor => ({
  user_id: uid(actor), lead: actor === 'head', primary: true,
})) })
const fallback = await assign('head', 'two', '海报文案', 200, { group_id: group.id })
const groupPath = '/works/' + fallback.id
assert.equal((await api('two', groupPath)).reviewer_id, uid('head'))
await api('owner', groupPath, {
  revision: fallback.revision, title: '海报文案二稿', reviewer_id: '', requires_review: true,
}, 200, team, 'PATCH')
assert.equal((await api('two', groupPath)).reviewer_id, uid('head'))
await setManager('two', 'li')
assert.equal((await api('two', groupPath)).reviewer_id, uid('li'))
assert.equal((await api('li', '/works?reports=direct&group_id=' + group.id)).total, 1)
console.log('Default and explicit review routing, transfer, withdrawal, approval and supervisor notifications passed')

// Two concurrent changes cannot make peers report to each other.
const race = await Promise.allSettled([setManager('one', 'two'), setManager('two', 'one')])
assert.equal(race.filter(r => r.status === 'fulfilled').length, 1)
assert.match(race.find(r => r.status === 'rejected').reason.message, /422/)
await setManager('one', 'li')
await setManager('two', 'li')
await configure('li', { can_invite: true })
await invite('li', 'invitee')
const li = await member('li')
await api('owner', '/team', { action: 'role', role: 'viewer', id: li.id })
assert.equal((await member('one')).manager_id, null)
assert.equal((await member('intern')).manager_id, uid('one'))
assert.equal((await directory('li')).can_invite, false)
assert.equal(await member('invitee'), undefined)
assert.equal((await api('li', '/works/' + self.id)).permissions.edit, false)
await api('owner', '/team', { action: 'role', role: 'editor', id: li.id })
assert.equal((await api('li', '/works/' + self.id)).permissions.edit, false)
await setManager('one', 'li')
await api('li', '/team', { action: 'leave', id: li.id })
assert.equal((await member('one')).manager_id, null)
await invite('owner', 'li')
await accept('li', 'owner')
assert.equal((await member('li')).manager_id, null)
assert.equal((await directory('li')).can_invite, false)
assert.equal((await api('li', '/works/' + self.id)).permissions.manage, false)
console.log('Concurrent moves, demotion, revoked invitations, departure and safe rejoin passed')
