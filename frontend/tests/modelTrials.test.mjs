import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createTestServer } from './testServer.mjs'

const server = await createTestServer()
const { modelTrials } = await server.ssrLoadModule('/src/views/modelTrials.ts')
const { reviewBase, scenes } = await server.ssrLoadModule('/src/views/modelReviewData.ts')
const { LOCALES, loadLocaleDict } = await server.ssrLoadModule('/src/i18n/index.ts')

test('public comparisons contain only published assets and measure every take against the source shots', () => {
  assert.match(reviewBase, /^https:\/\/cdn\.example\.com\/assets\/creator\/help\/model-review\/[\da-f]+\/$/)
  const files = new Set()
  for (const { id, duration } of modelTrials) {
    const { cuts, beats, reference, takes } = scenes[id]
    assert.equal(cuts[0], 0)
    assert.ok(cuts.every((s, i) => (!i || s > cuts[i - 1]) && s < duration))
    assert.ok(beats.every(([s], i) => (!i || s > beats[i - 1][0]) && s < duration))
    assert.equal(takes[0].key, id === 'solo' ? 'wearEdit' : 'chatEdit')
    for (const clip of [reference, ...takes]) {
      assert.match(clip.file, /^[\w-]+\.mp4$/)
      assert.ok(!files.has(clip.file))
      files.add(clip.file)
      assert.ok(!('run' in clip))
      assert.equal(clip.shots.length, cuts.length)
      if (clip.lines) assert.equal(clip.lines.length, cuts.length)
      if (clip.edit) assert.ok(takes.some(parent => !parent.edit && parent.key === clip.edit.parent))
      for (const { energy, motion } of clip.shots) {
        assert.ok([...energy, ...motion].every(time => time >= 0 && time <= duration))
      }
    }
  }
  assert.equal(files.size, 15)
})

test('comparison tracks use ordered full-track intervals and settled whole credits', () => {
  for (const { duration, reference, trials } of modelTrials) {
    const names = new Set(trials.map(trial => trial.model + trial.version))
    assert.equal(names.size, trials.length)
    assert.ok(trials.every(({ charged }) => Number.isSafeInteger(charged) && charged > 0))
    for (const intervals of [reference, ...trials.map(trial => trial.quiet)]) {
      let last = 0
      for (const [start, end] of intervals) {
        assert.ok(last <= start && end <= duration)
        assert.ok(end - start >= 0.24 - 1e-8)
        last = end
      }
    }
  }
})

test('model test scenarios and listening notes have a translation in each interface language', async () => {
  for (const { code } of LOCALES) {
    if (code === 'zh') continue
    const dict = await loadLocaleDict(code)
    for (const group of modelTrials) {
      const notes = group.trials.flatMap(trial => [trial.version, trial.takeaway, trial.speech, trial.action])
      const scene = scenes[group.id]
      for (const [, label] of scene.beats) notes.push(label)
      for (const take of scene.takes) {
        if (take.edit) notes.push(take.edit.label, take.edit.note)
        else notes.push(take.mode)
      }
      if (group.analysisNote) notes.push(group.analysisNote)
      for (const key of [group.title, group.goal, group.guidance, group.renderPlan, group.prompt, group.tip, ...notes]) {
        assert.ok(dict[key], code + ' ' + key)
      }
    }
  }
})
