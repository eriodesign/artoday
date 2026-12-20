import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createTestServer } from './testServer.mjs'

const server = await createTestServer()
const load = name => server.ssrLoadModule('/src/lib/' + name + '.ts')
const { compileViralVideo, defaultViralDirection } = await load('viralVideo')
const { buildBoardDoc } = await load('runToBoard')
const { repairBoardGraph } = await load('boardDocument')
const { buildOpRuns, opSpecFor, resolveInput } = await load('opNodes')
const { arrangeTimeline, importTimelineCuts, timelineSources } = await load('timeline')
const { patchEdit, readTimeline, splitInput, updateTrack } = await load('videoGraph')

function reopen(seconds, draft = false) {
  const duration = seconds.reduce((a, b) => a + b, 0)
  const direction = defaultViralDirection(duration)
  const model = { id: 'minimax-h3-v2', code: 'zhenzhen-video-minimax-h3-v2', maxReferenceVideos: 3, maxReferenceVideoSeconds: 15 }
  const { graph, bindings } = compileViralVideo({
    product: { url: '/storage/product.jpg', name: 'Product', width: 800, height: 800 },
    refVideo: { url: '/storage/original.mp4', name: 'Clip', width: 450, height: 800, duration },
    direction: { ...direction, followSource: true, shots: seconds.map(s => ({ ...direction.shots[0], seconds: s })) },
    duration, aspectRatio: '9:16', language: 'en', resolution: '768p', model: model.code, prompt: '',
  }, model)
  const steps = draft ? [] : graph.nodes.map(({ ref, tool }) => ({
    ref, tool, status: 'done',
    ...tool === 'analyze_video' ? { text: 'Plan', result: { video_prompt: 'Speak clearly' } }
      : { outputs: [{ kind: 'video', url: '/storage/' + ref + '.mp4' }] },
  }))
  const doc = buildBoardDoc({ graph }, { inputs: bindings, steps }, { draft })
  const elements = repairBoardGraph(JSON.parse(JSON.stringify(doc.elements)))
  const get = id => elements.find(e => e.id === id)
  const ops = elements.filter(e => e.kind === 'op')
  const join = ops.at(-1)
  const read = () => readTimeline(join, get)
  assert.equal(join.tool, 'concat_video')
  assert.equal(read().error, '')
  assert.ok(Math.abs(read().plan.duration - duration) < 1e-6)
  return { elements, ops, get, join, read }
}

test('source-timed drafts, imported results and local exports use the same fractional boundaries', () => {
  const cuts = [9.4, 11.1, 5.967, 8.333]
  reopen(cuts, true)
  const { elements, ops, get, join, read } = reopen(cuts)
  assert.equal(read().dirty.size, 0)
  for (const op of ops) assert.equal(buildOpRuns(op, get)[0].error, undefined)
  const tracks = timelineSources(join.inputs, link => resolveInput(link, opSpecFor(join).inputs[0], get))
  assert.deepEqual(tracks.main.map(c => c.edit.sourceEnd), join.args.viral_durations)
  const local = arrangeTimeline(tracks.main.map((c, i) => ({ ...c, duration: read().main[i].duration + 0.04 })))
  assert.deepEqual(local, read().plan)
  assert.ok(local.main.every(range => range.rate === 1))

  const first = read().main[0].clip
  const other = { ...get(first.outputIds[0]), id: 'another-take', url: '/storage/new.mp4' }
  elements.push(other)
  first.outputIds.push(other.id)
  first.pick = other.id
  assert.deepEqual(read().main[0].ids, [other.id])
  assert.deepEqual(read().plan, local)
  assert.deepEqual(read().jobs, [join])
})

test('each imported cut moves with its clip, survives splitting, and yields to manual tail trimming', () => {
  const { join, read } = reopen([9.4, 11.1])
  const previous = read()
  Object.assign(join, updateTrack(join, [...join.inputs].reverse(), previous))
  assert.deepEqual(read().plan.main.map(r => r.length), [11.1, 9.4])
  const [first, last] = join.inputs
  assert.throws(() => splitInput(last, 10, 9.6), /裁切/)
  const halves = splitInput(last, 10, 4)
  Object.assign(join, updateTrack(join, [first, ...halves], read()))
  assert.equal(read().plan.duration, 20.5)
  assert.equal(read().plan.main[2].from, 4)
  const shorter = patchEdit(first, { trimOut: 2 })
  assert.deepEqual(shorter.edit, { trimOut: 2 })
  Object.assign(join, updateTrack(join, [shorter, ...halves], read()))
  assert.equal(read().plan.duration, 19.4)
  assert.deepEqual(importTimelineCuts(join.inputs, join.args.viral_durations), join.inputs)
})

test('one short render is cut to the source endpoint and validates shots against source time', () => {
  const { ops, get, read } = reopen([2, 0.417])
  assert.equal(read().plan.duration, 2.417)
  assert.equal(read().main.length, 1)
  assert.equal(buildOpRuns(ops[0], get)[0].error, undefined)
  ops[0].args.direction = 'Shot 1 [0-2.1s]: Movement'
  assert.match(buildOpRuns(ops[0], get)[0].error, /镜头时长/)
})

test('small shortages hold the final frame without retiming; missing source footage fails', () => {
  const [link] = importTimelineCuts([{ elementId: 'take', port: 'clips' }], [15.15])
  const film = duration => arrangeTimeline([{ ...link, duration }])
  assert.equal(film(15).duration, 15.15)
  assert.equal(film(15).main[0].rate, 1)
  assert.throws(() => film(13), /时间轴参数/)
})
