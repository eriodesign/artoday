import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createTestServer } from './testServer.mjs'

const server = await createTestServer()
const { directorOutcome } = await server.ssrLoadModule('/src/lib/viralHistory.ts')
const { directorDialogueRepair } = await server.ssrLoadModule('/src/lib/viralRetry.ts')
const { ViralDirectorResult } = await server.ssrLoadModule('/src/components/video/ViralDirectorResult.tsx')
const render = run => renderToStaticMarkup(createElement(ViralDirectorResult, { run, download: 'download' }))

function fixture() {
  const output = { kind: 'video', url: '/storage/selected.mp4' }
  const nodes = [1, 2].flatMap(i => [
    { ref: 'analyze' + i, tool: 'analyze_video' },
    { ref: 'video' + i, tool: 'generate_video', args: { model: 'test', duration: 6, reference_start: (i - 1) * 6, reference_end: i * 6 },
      inputs: [{ from: 'node:analyze' + i, arg: 'prompt_in' }, { from: 'slot:ref_video', arg: 'reference_videos' },
        { from: 'slot:product', arg: 'reference_images' }] },
  ])
  const join = { ref: 'join', tool: 'concat_video',
    args: { viral_director: true, viral_durations: [6, 6], viral_continuous_at: [6] },
    inputs: [1, 2].map(i => ({ arg: 'clips', from: 'node:video' + i })) }
  const edit = {
    duration: 12, selected: 'speech_mix', speech: 'repaired', repaired: true, reused: 2,
    actions: [{ action: 'turn_left', start: 0, end: 2, status: 'match', observed: 0, evidence: 'Side view then back' },
      { action: 'hand_over_head', start: 5, end: 6, observed: 5.4, status: 'match', evidence: 'Right hand raised' }],
  }
  const review = { status: 'unverified', issues: [], shots: [{ start_sec: 0, end_sec: 12, sample_sec: 6 }] }
  const report = { selected: 'cuts', candidates: [{ method: 'original' }, { method: 'cuts' }], auto_edit: edit }
  const step = { ref: 'join', tool: 'concat_video', status: 'done', outputs: [output],
    result: { url: output.url, duration: 12, viral_review: review, viral_director: report } }
  const item = { final: [output], steps: [...nodes.map(({ ref, tool }) => ({ ref, tool, status: 'done',
    result: { script: 'Turn around and see how these curls fall naturally over your shoulders' } })), step] }
  const run = { app_id: 'viral-video', status: 'done', items: [item],
    graph: { outputs: { final: 'node:join' }, nodes: [...nodes, join] } }
  return { run, edit, report, step, review, item }
}

test('director summary distinguishes measured events from motion and suppresses a second billed dialogue repair', () => {
  const { run, edit, report } = fixture()
  const original = structuredClone(run)
  const result = directorOutcome(run)
  assert.equal(result.warning, undefined)
  assert.equal(result.autoEdit.selected, 'speech_mix')
  assert.equal(result.autoEdit.repaired, true)
  assert.equal(result.autoEdit.reused, 2)
  assert.equal(result.autoEdit.matched, 2)
  assert.equal(result.autoEdit.total, 2)
  assert.equal(result.autoEdit.events[0].observed, 0)
  assert.equal(result.autoEdit.events[0].action, '向左转')
  assert.equal(directorDialogueRepair(run), undefined)
  assert.deepEqual(run, original)
  report.candidates.push({ method: 'gesture' })
  report.selected = 'gesture'
  assert.equal(directorOutcome(run).method, 'gesture')
  assert.equal(directorOutcome(run).versions, 3)
  Object.assign(edit, { selected: 'source_takes', repaired: false, speech: 'verified' })
  assert.equal(directorOutcome(run).autoEdit.speech, 'verified')
  assert.equal(directorOutcome(run).autoEdit.repaired, false)
  delete report.auto_edit
  assert.equal(directorOutcome(run).autoEdit, undefined)
  assert.deepEqual(directorDialogueRepair(run), { from: 'analyze2', count: 1 })
})

test('the final cut may combine the best shots from up to five candidates', () => {
  const { run, report, edit } = fixture()
  report.candidates = ['original', 'cuts', 'motion', 'gesture', 'hybrid'].map(method => ({ method }))
  report.selected = 'hybrid'
  assert.equal(directorOutcome(run).versions, 5)
  assert.equal(directorOutcome(run).method, 'hybrid')
  assert.match(render(run), /已比较 5 个剪辑版本/)
  assert.match(render(run), /已自动择优拼接画面/)
  edit.visual_repaired = true
  assert.equal(render(run).match(/已自动择优拼接画面/g)?.length, 1)
  report.selected = 'original'
  assert.match(render(run), /已自动择优拼接画面/)
  assert.doesNotMatch(render(run), /保留首版剪辑/)
  edit.visual_repaired = 'true'
  assert.doesNotMatch(render(run), /已自动择优拼接画面/)
  report.candidates.push({ method: 'reframe' })
  assert.equal(directorOutcome(run).versions, 0)
  assert.match(render(run), /部分检查未完成/)
})

test('voiceover is never presented as lip sync and legacy repairs retain the neutral wording', () => {
  const { run, edit } = fixture()
  edit.lip_sync = 'voiceover'
  const html = render(run)
  assert.match(html, /已采用自动旁白，未做口型同步/)
  assert.doesNotMatch(html, /已自动修复口播|已修复口播并对齐口型/)
  assert.equal(directorDialogueRepair(run), undefined)
  edit.lip_sync = 'aligned'
  assert.match(render(run), /已修复口播并对齐口型/)
  for (const value of ['unverified', 'unknown']) {
    edit.lip_sync = value
    assert.match(render(run), /已修复口播，口型同步尚未验证/)
  }
  delete edit.lip_sync
  assert.match(render(run), /已自动修复口播/)
  Object.assign(edit, { selected: 'source_takes', repaired: false, lip_sync: 'aligned' })
  assert.doesNotMatch(render(run), /已修复口播并对齐口型/)
})

test('stale steps, different files and incomplete measurements do not produce positive assertions', () => {
  for (const invalidate of [
    f => { f.step.result.url = '/old.mp4' },
    f => { f.item.final = [{ kind: 'video', url: '/new.mp4' }] },
    f => { f.step.outputs = [{ kind: 'video', url: '/old.mp4' }] },
    f => { f.item.steps.push({ ...f.step, status: 'failed' }) },
    f => { f.run.status = 'running' },
  ]) {
    const data = fixture()
    invalidate(data)
    assert.equal(directorOutcome(data.run), undefined)
  }
  for (const patch of [{ duration: 8 }, { reused: 3 }, { selected: 'unknown' }, { repaired: 'yes' }]) {
    const { run, edit } = fixture()
    Object.assign(edit, patch)
    const result = directorOutcome(run)
    assert.equal(result.autoEdit, undefined)
    assert.match(result.warning, /部分检查未完成/)
  }
  const { run, step } = fixture()
  delete step.result.viral_review
  assert.equal(directorDialogueRepair(run), undefined)
  assert.match(directorOutcome(run).warning, /部分检查未完成/)
})

test('unreadable events lower coverage and absent measurements do not count as matches', () => {
  for (const patch of [{ status: 'unclear' }, { status: 'unknown' }, { evidence: ' ' }, { start: -1 },
    { observed: null }, { observed: NaN }, { observed: 80 }, { end: 99 }, { action: '' }]) {
    const { edit, run } = fixture()
    Object.assign(edit.actions[0], patch)
    const summary = directorOutcome(run)
    assert.equal(summary.autoEdit.matched, 1)
    assert.equal(summary.autoEdit.total, 2)
    assert.equal(summary.actionWarning, '动作核对证据不足')
  }
  const { run, edit } = fixture()
  delete edit.actions
  Object.assign(edit, { speech: 'unavailable', selected: 'source_takes', repaired: false })
  assert.equal(directorOutcome(run).speechWarning, '口播核对证据不足')
  assert.equal(directorOutcome(run).actionWarning, '动作核对证据不足')
  edit.speech = 'none'
  assert.equal(directorOutcome(run).speechWarning, undefined)
})

test('both final review issues and per-action verdicts surface in the director summary', () => {
  for (const [status, warning] of [['missing', /未在成片/], ['different', /仍有差异/], ['drift', /时机/]]) {
    const { run, edit, review } = fixture()
    edit.actions[1].status = status
    assert.match(directorOutcome(run).actionWarning, warning)
    edit.actions[1].status = 'match'
    review.issues = ['action_' + status, 'speech_repeat']
    assert.match(directorOutcome(run).actionWarning, warning)
    assert.match(directorOutcome(run).speechWarning, /仍有重复/)
    review.issues = ['action_unverified', 'speech_missing', 'seam_jump']
    assert.match(directorOutcome(run).actionWarning, /证据不足/)
    assert.match(directorOutcome(run).speechWarning, /未在成片/)
    assert.match(render(run), /部分画面衔接仍有跳变/)
    review.issues = ['speech_unverified']
    assert.equal(directorOutcome(run).speechWarning, '口播核对证据不足')
  }
})
