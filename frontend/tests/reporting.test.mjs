import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createTestServer } from './testServer.mjs'

const server = await createTestServer()
const { reportingTree } = await server.ssrLoadModule('/src/lib/reporting.ts')
const { lessonFor, lessons } = await server.ssrLoadModule('/src/views/helpLessons.ts')

test('inviting a peer does not make them a report, supervisors and their teams move together', () => {
  const team = [
    { user_id: 'you', role: 'owner' },
    { user_id: 'zhang', manager_id: 'you', role: 'editor' },
    { user_id: 'li', invited_by: 'zhang', manager_id: 'you', role: 'editor' },
    { user_id: 'wang', manager_id: 'li', role: 'editor' },
    { user_id: 'zhao', manager_id: 'li', role: 'editor' },
    { user_id: 'viewer', invited_by: 'you', role: 'viewer' },
  ]
  const tree = reportingTree(team)
  assert.equal(tree.reports('zhang').size, 0)
  assert.equal(tree.totals.get('you'), 4)
  assert.equal(tree.reports('you', true).size, 2)
  assert.deepEqual(tree.reports('li'), new Set(['wang', 'zhao']))
  assert.deepEqual(tree.roots.map(m => m.user_id), ['you', 'viewer'])
  const move = reportingTree(team.map(m => m.user_id === 'li' ? { ...m, manager_id: 'zhang' } : m))
  assert.equal(move.reports('you', true).size, 1)
  assert.equal(move.totals.get('you'), 4)
  assert.equal(move.totals.get('zhang'), 3)
  assert.deepEqual(move.reports('li'), tree.reports('li'))
})

test('orphaned lines and viewers cannot grant management, even with a stale roster', () => {
  const people = [
    { user_id: 'you', role: 'owner', manager_id: 'staff' },
    { user_id: 'viewer', role: 'viewer', manager_id: 'you' },
    { user_id: 'staff', role: 'editor', manager_id: 'viewer' },
    { user_id: 'peer', role: 'editor', manager_id: 'departed' },
  ]
  const tree = reportingTree(people)
  assert.deepEqual(tree.reports('you'), new Set(['viewer']))
  assert.equal(tree.reports('viewer').size, 0)
  assert.equal(tree.reports('staff').size, 0)
  assert.equal(tree.reports('departed').size, 0)
})

test('reporting lines support more than three levels and independent branches', () => {
  const chain = Array.from({ length: 1200 }, (_, i) => ({
    user_id: String(i), manager_id: i ? String(i - 1) : null, role: i ? 'editor' : 'owner',
  }))
  const tree = reportingTree(chain.reverse())
  assert.equal(tree.reports('0').size, 1199)
  assert.equal(tree.totals.get('1'), 1198)
  assert.deepEqual(tree.reports('99', true), new Set(['100']))
})

test('help lesson links resolve inside the right chapter and each has three illustrated steps', () => {
  assert.ok(lessonFor('team', 'reporting'))
  assert.equal(lessonFor('canvas', 'reporting'), undefined)
  assert.equal(lessonFor('apps', 'missing'), undefined)
  for (const [topic, size] of Object.entries({ canvas: 4, apps: 3, team: 6 })) {
    assert.equal(new Set(lessons[topic].map(l => l.id)).size, size)
    for (const lesson of lessons[topic]) {
      assert.equal(lesson.steps.length, 3)
      assert.equal(lessonFor(topic, lesson.id), lesson)
    }
  }
})

test('video guides link to the next lesson and have translations for every step', async () => {
  const [direct, director, share] = lessons.apps
  assert.equal(direct.related, '/help?topic=apps&lesson=' + director.id)
  assert.equal(director.related, '/help?topic=apps&lesson=' + share.id)
  assert.equal(share.to, '/tasks')
  for (const lang of ['en', 'ja', 'ko', 'es', 'fr', 'de']) {
    const { default: dict } = await server.ssrLoadModule('/src/i18n/locales/' + lang + '.ts')
    assert.ok(dict['视频复刻指南'])
    for (const { label, heading, note, steps, action, link } of lessons.apps) {
      for (const key of [label, heading, note, ...steps.flat(), action, link]) {
        assert.ok(dict[key], lang + ' missing ' + key)
      }
    }
  }
})
