import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createTestServer } from './testServer.mjs'

const server = await createTestServer()
const { directorDialogueRepair, directorRetry, failedViralTakes, pendingViralTakes, viralRetryChoices } = await server.ssrLoadModule('/src/lib/viralRetry.ts')

function fixture() {
  const nodes = [1, 2].flatMap(i => [
    { ref: 'analyze' + i, tool: 'analyze_video' },
    {
      ref: 'video' + i, tool: 'generate_video',
      args: { model: 'old', duration: 6, reference_start: (i - 1) * 5.8, reference_end: i * 5.8 },
      inputs: [
        { arg: 'prompt_in', from: 'node:analyze' + i },
        { arg: 'reference_videos', from: 'slot:ref_video' },
        { arg: 'reference_images', from: 'slot:product' },
        { arg: 'reference_images', from: 'node:talent' },
      ],
    },
  ])
  nodes.push({
    ref: 'join', tool: 'concat_video', args: { viral_durations: [5.8, 5.8] },
    inputs: [{ from: 'node:video1' }, { from: 'node:video2' }],
  })
  return {
    status: 'failed', meta: { viral_video: { controls: { followSource: true } } },
    graph: { nodes, outputs: { final: 'node:join' } },
    items: [{
      steps: [{ ref: 'video1', status: 'done' }, { ref: 'video2', status: 'failed' }],
      overrides: { video2: { duration: 8 } },
    }],
  }
}

const model = {
  code: 'other', id: 'wan', modality: 'video', maxReferenceVideos: 1,
  referenceImageLimit: 2, maxReferenceVideoSeconds: 10, pricing: { second: { '720p': .1 } },
}

test('retry keeps successful clips and uses the latest full render duration, not trimmed length', () => {
  const run = fixture()
  const takes = failedViralTakes(run)
  assert.deepEqual(pendingViralTakes(run, takes), [])
  assert.deepEqual(takes, [{ index: 2, duration: 8, start: 5.8, end: 11.6, images: 2, model: 'old' }])
  const choices = viralRetryChoices(takes, [
    model, { ...model, code: 'old' }, { ...model, id: 'kling' }, { ...model, referenceImageLimit: 1 },
    { ...model, maxReferenceVideos: 0 }, { ...model, maxReferenceVideoSeconds: 5 },
  ])
  assert.deepEqual(choices, [{
    model, resolution: '720p', from: 'analyze2',
    overrides: { analyze2: { target_model: 'other' }, video2: { model: 'other', resolution: '720p' } },
  }])
  assert.deepEqual(run, fixture())
})

test('analysis failure also discloses pending siblings, without switching their models', () => {
  const run = fixture()
  run.items[0].steps = [{ ref: 'analyze1', status: 'done' }, { ref: 'analyze2', status: 'failed' }]
  const takes = failedViralTakes(run)
  assert.deepEqual(pendingViralTakes(run, takes), [1])
  assert.deepEqual(Object.keys(viralRetryChoices(takes, [model])[0].overrides), ['analyze2', 'video2'])
})

test('a failed director segment also discloses any previously finished continuation in the estimate', () => {
  const run = fixture()
  assert.equal(directorRetry(run), undefined)
  const join = run.graph.nodes.at(-1)
  join.inputs.forEach(input => { input.arg = 'clips' })
  Object.assign(join.args, { viral_director: true, viral_continuous_at: [5.8] })
  run.items[0].steps = [{ ref: 'video1', status: 'failed' }, { ref: 'video2', status: 'done' }]
  assert.deepEqual(directorRetry(run), { from: 'video1', overrides: {} })
  const takes = failedViralTakes(run)
  assert.deepEqual(pendingViralTakes(run, takes), [2])
  assert.deepEqual(Object.keys(viralRetryChoices(takes, [model])[0].overrides), ['analyze1', 'video1'])
  join.args.viral_continuous_at = []
  assert.deepEqual(pendingViralTakes(run, takes), [])
  run.items[0].steps[1].status = 'failed'
  assert.deepEqual(directorRetry(run), { from: 'video1', overrides: { video2: {} } })
})

test('multi-failure retry covers each branch once', () => {
  const run = fixture()
  run.items[0].steps.push({ ref: 'video1', status: 'failed' }, { ref: 'analyze2', status: 'failed' })
  const [choice] = viralRetryChoices(failedViralTakes(run), [model])
  assert.equal(choice.from, 'analyze1')
  assert.deepEqual(Object.keys(choice.overrides), ['analyze1', 'video1', 'analyze2', 'video2'])
})

test('retry unavailable for unrelated runs, stale failures or extra descendants', () => {
  for (const change of [
    run => { run.status = 'done' },
    run => { run.meta.viral_video.controls.followSource = false },
    run => run.items[0].steps.push({ ref: 'video2', status: 'done' }),
    run => run.items[0].steps.push({ ref: 'other', status: 'failed' }),
    run => run.graph.nodes.push({ ref: 'other', inputs: [{ from: 'node:video2' }] }),
  ]) {
    const run = fixture()
    change(run)
    assert.deepEqual(failedViralTakes(run), [])
  }
})

test('overlapping adjacent director drafts propose a scoped replan only for linked, automatic takes', () => {
  const run = fixture()
  run.status = 'done'
  const join = run.graph.nodes.at(-1)
  Object.assign(join.args, { viral_director: true, viral_continuous_at: [5.8] })
  join.inputs.forEach(i => { i.arg = 'clips' })
  run.items[0].steps = run.graph.nodes.map(n => ({ ref: n.ref, status: 'done', result: {} }))
  const [one, , two] = run.items[0].steps
  one.result.script = 'See these colors. Look how they move. They bounce so nicely. Now the outline and the detail.'
  two.result.script = 'See how they move? They bounce! Now for a closer look at the color.'
  assert.deepEqual(directorDialogueRepair(run), { from: 'analyze2', count: 1 })
  run.work_id = 'assigned'
  assert.equal(directorDialogueRepair(run), undefined)
  delete run.work_id
  run.graph.nodes[2].args = { direction: 'Shot 2. Spoken words (verbatim): "Intentional reprise".' }
  assert.equal(directorDialogueRepair(run), undefined)
  delete run.graph.nodes[2].args
  two.result.script = 'See how they move? Look at the fabric in natural light.'
  assert.equal(directorDialogueRepair(run), undefined)
  one.result.script = two.result.script = '抬手拨开头发，然后看一下前面的细节。'
  assert.deepEqual(directorDialogueRepair(run), { from: 'analyze2', count: 1 })
  join.args.viral_continuous_at = []
  assert.equal(directorDialogueRepair(run), undefined)
})
