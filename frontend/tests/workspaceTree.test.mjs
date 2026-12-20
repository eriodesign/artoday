import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createTestServer } from './testServer.mjs'

const server = await createTestServer()
const { workspaceTree, workspaceDestination, companyDirectory, displaySpace } = await server.ssrLoadModule('/src/lib/workspaceTree.ts')
const first = { enterprise_id: 'a', enterprise_name: '锐意企创' }
const second = { enterprise_id: 'b', enterprise_name: '米库' }
const list = [
  { ...first, id: 'employee', member_home: true, parent_space_id: 'team', name: 'Emma 的空间' },
  { ...first, id: 'team', group_space: true, name: '品牌组' },
  { ...first, id: 'shared', common: true, name: '企业协作空间' },
  { ...second, id: 'other', common: true, name: '企业协作空间' },
  { ...second, id: 'hidden-parent', member_home: true, parent_space_id: 'team', name: 'Tina 的空间' },
  { id: 'legacy', name: '海报设计' },
]
test('keep company identity, team hierarchy and legacy workspaces distinct', () => {
  const [a, b, legacy] = workspaceTree(list, '')
  assert.deepEqual(a.branches.map(r => r.space.id), ['shared', 'team'])
  assert.deepEqual(a.branches[1].children.map(c => c.id), ['employee'])
  assert.deepEqual(b.branches.map(r => r.space.id), ['other', 'hidden-parent'])
  assert.equal(legacy.branches[0].space.id, 'legacy')
})
test('search shows the parent of a matched child, all children of a team and only matching companies', () => {
  const [a] = workspaceTree(list, ' emMA ')
  assert.equal(a.branches.length, 1)
  assert.equal(a.branches[0].space.id, 'team')
  assert.equal(workspaceTree(list, '品牌')[0].branches[0].children[0].id, 'employee')
  assert.equal(workspaceTree(list, '米库')[0].branches.length, 2)
  assert.equal(workspaceTree(list, '企业协作空间').length, 2)
  assert.deepEqual(workspaceTree(list, '不存在'), [])
})
test('keep standalone spaces out of the employer menu without removing their settings', () => {
  assert.equal(companyDirectory(list).length, list.length - 1)
  assert.equal(companyDirectory(list).some(s => !s.enterprise_id), false)
  assert.equal(displaySpace(list[2]), '全员共享')
  assert.equal(workspaceTree(companyDirectory(list), '全员共享').length, 2)
  assert.equal(workspaceDestination('/workspace', '?view=library&kind=prompts&offset=42'), '/workspace?view=library&kind=prompts')
})
test('changing workspaces preserves the view and drops workspace-specific ids and filters', () => {
  for (const view of ['campaigns', 'apps', 'history', 'canvas', 'reviews']) {
    assert.equal(workspaceDestination('/workspace', '?view=' + view + '&run=x&work=y&campaign_id=old&user=a&offset=40'), '/workspace?view=' + view)
  }
  assert.equal(workspaceDestination('/workspace', '?view=unknown'), '/workspace')
  assert.equal(workspaceDestination('/works/123', '?tab=review'), '/workspace')
  assert.equal(workspaceDestination('/reviews', ''), '/workspace?view=reviews')
  assert.equal(workspaceDestination('/tasks', '?run=123'), '/workspace?view=history')
})
