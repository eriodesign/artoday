// Run only on a disposable local JWT install with mock providers and a test BM.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'

const base = new URL(process.env.WORK_TEST_URL)
assert.ok(['127.0.0.1', 'localhost'].includes(base.hostname) && process.env.AI_PROVIDER === 'mock')
const key = randomUUID().slice(0, 8)
const password = randomUUID()
const email = name => name + key + '@example.test'
async function request(actor, path, data, team, expected, method = data ? 'POST' : 'GET') {
  const response = await fetch(new URL('/api' + path, base), {
    method,
    headers: { 'Content-Type': 'application/json', ...(actor && { Authorization: 'Bearer ' + actor.token }), ...(team && { 'X-Workspace-ID': team }) },
    body: data && JSON.stringify(data),
  })
  const body = await response.json()
  assert.ok(expected ? response.status === expected : response.ok, path + ' ' + response.status + ' ' + body.message)
  return body.data
}
const login = name => request(null, '/auth/login', { email: email(name), password })
const bm = await request(null, '/auth/login', { email: 'bm', password: readFileSync(process.env.BM_PASSWORD_FILE, 'utf8').trim() })
assert.equal(bm.user.account_type, 'bm')
// The local HTTPS mail sink writes a file per example.test recipient.
assert.ok(process.env.TEST_MAIL_DIR)
async function registered(name, fields = {}, expected = 201) {
  const address = email(name)
  await request(null, '/auth/mail-code', { email: address, purpose: 'register' })
  const code = readFileSync(process.env.TEST_MAIL_DIR + '/' + address, 'utf8').trim()
  return request(null, '/auth/register', { email: address, password, code, account_type: 'personal', ...fields }, null, expected)
}
await request(null, '/auth/register', { email: email('private'), password, account_type: 'personal' }, null, 422)
const personal = await registered('private', { role: 'manager' })
assert.equal(personal.user.credits_balance, 20)
const founder = await registered('founder', { account_type: 'enterprise', enterprise_name: '自助注册 ' + key, role: 'bm' })
assert.equal(founder.user.enterprise_role, 'manager')
assert.equal(founder.user.credits_balance, 20)
assert.ok(founder.user.home_workspace_id && founder.user.shared_workspace_id)
await request(founder, '/bm/enterprises', null, null, 403)
await request(founder, '/enterprise', { action: 'bind', email: personal.user.email, role: 'employee' }, null, 403)
await request(founder, '/enterprise', { action: 'create', name: '下属', email: email('newstaff'), password, role: 'employee' })
assert.equal((await login('newstaff')).user.credits_balance, 0)
assert.equal(personal.user.account_type, 'personal')
await request(personal, '/team', null, null, 403)
await request(personal, '/shared-apps', null, null, 403)
await request(personal, '/workspaces', { name: '禁止创建' }, null, 403)
await request(personal, '/bm/enterprises', null, null, 403)
await request(personal, '/enterprise', null, null, 403)
const company = await request(bm, '/bm/enterprises', { name: '北辰设计 ' + key })
const admin = '/bm/enterprises/' + company.id
const create = (actor, path, name, role, lead_id) => request(actor, path, { action: 'create', name, email: email(name), password, role, lead_id })
await create(bm, admin, 'manager', 'manager')
const manager = await login('manager')
await create(manager, '/enterprise', 'lead', 'supervisor', manager.user.id)
const lead = await login('lead')
const employee = await create(manager, '/enterprise', 'employee', 'employee', lead.user.id)
let staff = await login('employee')
assert.equal(employee.user_id, staff.user.id)
const home = staff.user.home_workspace_id
const shared = staff.user.shared_workspace_id
await create(bm, admin, 'other', 'manager')
const other = await login('other')
const rivalCompany = await request(bm, '/bm/enterprises', { name: '南方设计 ' + key })
await create(bm, '/bm/enterprises/' + rivalCompany.id, 'rival', 'manager')
const rival = await login('rival')
await request(manager, '/enterprise', { action: 'role', user_id: staff.user.id, role: 'manager' }, null, 403)
await request(manager, '/enterprise', { action: 'remove', user_id: other.user.id }, null, 403)
await request(lead, '/enterprise', null, null, 403)
await request(manager, '/team', { action: 'invite', email: personal.user.email, role: 'editor' }, home, 409)
await request(manager, '/team', { action: 'invite', email: rival.user.email, role: 'editor' }, home, 409)
const team = await request(staff, '/team', null, home)
const grant = team.members.find(m => m.user_id === manager.user.id)
assert.ok(grant.managed)
await request(staff, '/team', { action: 'remove', id: grant.id }, home, 409)
const extra = await request(staff, '/workspaces', { name: '新品工作室' })
const project = await request(staff, '/projects', { name: '春季海报' })
await request(rival, '/projects/' + project.id, null, home, 404, 'DELETE')
await request(manager, '/projects/' + project.id, { name: '春季海报 · 审阅' }, home, 200, 'PUT')
await request(manager, '/projects/' + project.id, null, home, 200, 'DELETE')
assert.equal((await request(other, '/projects?scope=trash', null, home))[0].id, project.id)
await request(manager, '/projects/' + project.id + '/restore', {})
const folder = await request(manager, '/project-folders', { name: '春季系列' }, home)
const added = await request(manager, '/projects', { name: '预热', folder_id: folder.id }, home)
assert.equal(added.user_id, staff.user.id)
const canvas = await request(staff, '/projects/' + project.id + '/canvas')
async function canJoin(actor) {
  const url = new URL('/ws?room=canvas:' + canvas.id + '&user_id=' + manager.user.id, base)
  url.protocol = 'ws:'
  const socket = new WebSocket(url, actor ? ['artoday', 'auth.' + actor.token] : ['artoday'])
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Canvas handshake timed out')), 5000)
    socket.onerror = () => { clearTimeout(timer); resolve(false) }
    socket.onmessage = event => {
      clearTimeout(timer)
      socket.close()
      const message = JSON.parse(event.data)
      resolve(socket.protocol === 'artoday' && message.type === 'room.joined' && message.peers.some(p => p.user_id === actor?.user.id))
    }
  })
}
assert.equal(await canJoin(manager), true)
for (const actor of [null, personal, rival, lead]) assert.equal(await canJoin(actor), false)
const work = await request(staff, '/works', { title: '新品主图', client_request_id: randomUUID() }, extra.id)
for (const actor of [manager, other]) {
  const spaces = await request(actor, '/workspaces')
  for (const id of [home, extra.id, shared]) assert.ok(spaces.find(s => s.id === id && s.collaboration))
  assert.ok((await request(actor, '/projects', null, home)).some(p => p.id === project.id))
  assert.equal((await request(actor, '/projects/' + project.id)).team_role, 'editor')
  assert.ok((await request(actor, '/works/' + work.id, null, extra.id)).permissions.manage)
  assert.ok((await request(actor, '/enterprise/activity?kind=works&user=' + staff.user.id)).items.some(w => w.id === work.id))
  assert.ok((await request(actor, '/enterprise/activity?kind=projects')).items.some(p => p.id === project.id))
  await request(actor, '/enterprise/activity?kind=runs')
}
await request(manager, '/works/' + work.id + '/comments', { body: '补充细节图', required: true }, extra.id)
assert.equal((await request(staff, '/works/' + work.id + '/comments', null, extra.id))[0].body, '补充细节图')
for (const actor of [rival, personal, lead]) {
  await request(actor, '/projects/' + project.id, null, null, 404)
  await request(actor, '/works/' + work.id, null, extra.id, 404)
}
await request(lead, '/works', { title: '主管派单', assignee_id: staff.user.id, client_request_id: randomUUID() }, shared)
const assigned = await request(lead, '/works', { title: '保留负责人', assignee_id: staff.user.id, client_request_id: randomUUID() }, shared)
await request(manager, '/enterprise', { action: 'role', user_id: staff.user.id, role: 'supervisor', lead_id: manager.user.id })
assert.equal((await request(manager, '/works/' + assigned.id, null, shared)).assignee_id, staff.user.id)
await request(manager, '/enterprise', { action: 'role', user_id: staff.user.id, role: 'employee', lead_id: lead.user.id })
staff = await login('employee')
const transfer = { action: 'transfer', user_id: staff.user.id, amount: 60, receipt: randomUUID() }
await request(manager, '/enterprise', transfer, null, 402)
await request(bm, '/bm/credits', { kind: 'add', amount: 100, user_id: manager.user.id, receipt: randomUUID(), note: '企业测试' })
await request(rival, '/enterprise', transfer, null, 403)
const parallel = await Promise.allSettled([transfer, { ...transfer, receipt: randomUUID() }].map(body => request(manager, '/enterprise', body)))
assert.equal(parallel.filter(r => r.status === 'fulfilled').length, 1)
assert.equal((await request(manager, '/auth/me')).credits_balance, 40)
assert.equal((await request(staff, '/auth/me')).credits_balance, 60)
const once = { ...transfer, amount: 5, receipt: randomUUID() }
await request(manager, '/enterprise', once)
await request(manager, '/enterprise', once, null, 409)
assert.equal((await request(staff, '/auth/me')).credits_balance, 65)
await request(bm, admin, { action: 'role', user_id: manager.user.id, role: 'employee' })
await request(manager, '/enterprise', null, null, 401)
assert.equal(await canJoin(manager), false)
await request(await login('manager'), '/projects/' + project.id, null, null, 404)
await request(bm, admin, { action: 'remove', user_id: other.user.id }, null, 409)
await request(other, '/enterprise', { action: 'remove', user_id: staff.user.id })
await request(staff, '/auth/me', null, null, 401)
await request(null, '/auth/login', { email: staff.user.email, password }, null, 403)
assert.ok((await request(other, '/works/' + work.id, null, extra.id)).permissions.manage)
assert.ok(!(await request(other, '/team/groups', null, home)).members.some(m => m.user_id === staff.user.id))
await request(other, '/works', { title: '离职后不能派单', assignee_id: staff.user.id, client_request_id: randomUUID() }, home, 422)
console.log('Enterprise isolation, reporting, oversight, transfers, handover and offboarding passed')

// Link an existing login to two companies. Never merge its previous projects.
const existing = await registered('director')
const original = await request(existing, '/projects', { name: '原有个人项目' })
const bind = (path, who, role, lead_id, team_name) => request(bm, path, { action: 'bind', email: who.user.email, role, lead_id, team_name })
await bind(admin, existing, 'manager')
const second = '/bm/enterprises/' + rivalCompany.id
await bind(second, existing, 'manager')
const director = await login('director')
const firstPath = '/enterprise?enterprise=' + company.id
const secondPath = '/enterprise?enterprise=' + rivalCompany.id
assert.equal((await request(director, firstPath)).id, company.id)
assert.equal((await request(director, secondPath)).id, rivalCompany.id)
await request(other, secondPath, null, null, 403)
await request(other, '/enterprise/activity?kind=works&enterprise=' + rivalCompany.id, null, null, 403)
assert.equal((await request(director, '/projects?personal=1'))[0].id, original.id)
await request(other, '/projects/' + original.id, null, null, 404)
await request(rival, '/projects/' + original.id, null, null, 404)
const all = await request(director, '/workspaces')
const secondSpace = all.find(s => s.common && s.enterprise_id === rivalCompany.id)
assert.ok(secondSpace)
const special = await request(director, '/workspaces', { name: '第二企业' }, secondSpace.id)
assert.ok((await request(rival, '/workspaces')).some(w => w.id === special.id))
assert.ok(!(await request(other, '/workspaces')).some(w => w.id === special.id))
const supervisor = await registered('supervisor')
await bind(admin, supervisor, 'supervisor', director.user.id, '测试主管团队')
const invited = await registered('invited')
const previous = await request(invited, '/projects', { name: '加入前' })
const invites = '/enterprise/invitations'
const groups = await request(supervisor, invites)
const group = groups.groups[0]
assert.equal(group.name, '测试主管团队')
const send = { action: 'invite', group_id: group.id, email: invited.user.email }
await request(personal, invites, send, null, 403)
await request(lead, invites, send, null, 403)
const fresh = await request(supervisor, invites, { ...send, email: email('newinvite') })
const newEmployee = await registered('newinvite', { employee_invite: fresh.token })
assert.equal(newEmployee.user.credits_balance, 0)
await request(newEmployee, invites, { action: 'accept', token: fresh.token })
assert.equal((await login('newinvite')).user.enterprise_role, 'employee')
const firstInvite = await request(supervisor, invites, send)
const pending = (await request(supervisor, invites)).pending[0]
await request(supervisor, invites, { action: 'revoke', id: pending.id })
await request(invited, invites, { action: 'accept', token: firstInvite.token }, null, 409)
const invite = await request(supervisor, invites, send)
const join = { action: 'accept', token: invite.token }
await request(personal, invites, join, null, 409)
assert.equal((await request(invited, invites, { ...join, action: 'preview' })).team, group.name)
await request(invited, invites, join)
await request(invited, invites, join, null, 409)
assert.equal((await request(invited, '/auth/me')).enterprise_role, 'employee')
assert.equal((await request(director, firstPath)).members.find(m => m.id === invited.user.id).lead_id, supervisor.user.id)
const inviteeTeams = await request(invited, '/workspaces')
const joined = inviteeTeams.find(s => s.name === group.name)
assert.ok(joined)
const sharedRoster = await request(invited, '/team/groups', null, shared)
assert.ok(sharedRoster.links.some(m => m.group_id === group.id && m.user_id === invited.user.id && m.is_primary))
await request(supervisor, '/works', { title: '确认加入后派单', assignee_id: invited.user.id, client_request_id: randomUUID() }, joined.id)
await request(supervisor, '/works', { title: '全员空间派单', assignee_id: invited.user.id, client_request_id: randomUUID() }, shared)
await request(other, '/projects/' + previous.id, null, null, 404)
await request(rival, '/team/groups', null, joined.id, 404)
await request(bm, second, { action: 'remove', user_id: director.user.id })
const remaining = await login('director')
assert.equal((await request(remaining, firstPath)).id, company.id)
await request(remaining, secondPath, null, null, 403)
assert.ok(!(await request(remaining, '/workspaces')).some(s => s.enterprise_id === rivalCompany.id))
// The daily signup cap applies across both self-service account types.
await registered('quota', { account_type: 'enterprise', enterprise_name: '限额测试 ' + key }, 429)
await request(null, '/auth/login', { email: email('quota'), password }, null, 401)
console.log('Two companies, historical privacy, manager handover, named teams, invitation binding and assignment passed')
