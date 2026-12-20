import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createTestServer } from './testServer.mjs'

const server = await createTestServer()
const load = name => server.ssrLoadModule('/src/lib/' + name + '.ts')
const { newUgc, readUgcLines, speechSeconds, completeUgc, ugcRecipe, ugcTimeline, ugcInstruction } = await load('ugcVideo')
const { buildOpRuns, opSignature, OP_BY_TOOL, clipSubtitles } = await load('opNodes')
const { recipeFromOps } = await load('recipes')
const t = s => s
const plan = () => ({
  ...newUgc(), product: 'Steel mug', demo: 'fold handle inward once',
  lines: ['Packing light?', 'The handle folds flat.', 'Check your bag first.'],
  direction: 'Side light. Warm voice.', insert: true, videoModel: 'video-id', imageModel: 'image-id',
})

function graph(draft = plan(), presenter = true) {
  const { nodes } = ugcRecipe(draft, presenter, t)
  const elements = new Map(['product','presenter'].map(id => [id, { kind: 'image', id }]))
  const get = id => elements.get(id)
  const ops = nodes.map(n => {
    const out = { kind: OP_BY_TOOL[n.tool].output, id: n.ref + '-out' }
    const op = {
      ...n, id: n.ref, kind: 'op', x: n.dx, y: n.dy, outputIds: [out.id], lastRun: [out.id], status: 'success',
      inputs: n.links.map(link => ({ port: link.port, subtitle: link.subtitle,
        ...(link.from.startsWith('in:') ? { elementId: link.from.slice(3) } : { elementId: '', fromOp: link.from.slice(3) }),
      })),
    }
    elements.set(out.id, out)
    elements.set(n.ref, op)
    op.runSig = opSignature(op, get)
    return op
  })
  const run = id => buildOpRuns(get(id), get)[0]
  return { elements, get, ops, run }
}

test('UGC brief and three-line suggestions reject ambiguous or incomplete copy', () => {
  assert.equal(completeUgc(newUgc()), false)
  assert.equal(completeUgc({ ...plan(), audio: false, subtitles: false }), false)
  assert.throws(() => ugcRecipe({ ...plan(), lines: ['A', ' ', 'C'] }, false, t))
  assert.deepEqual(readUgcLines('1. Hola\r\n2. 演示\n\n3. Encore'), ['Hola','演示','Encore'])
  for (const s of ['a\nb', 'a\nb\nc\nd', 'a\nb\n' + 'c'.repeat(161)]) assert.equal(readUgcLines(s), undefined)
  assert.match(ugcInstruction(plan(), 'fr'), /fr.*\n.*fold handle/)
  assert.ok(speechSeconds('看看杯子！') < 7)
  assert.ok(speechSeconds('The handle folds flat. '.repeat(6)) > 7)
})

test('every presenter shot uses the product, and shot 2 and 3 refer directly to the opening', () => {
  const { run, get, ops, elements } = graph()
  assert.equal(ops.length, 9)
  assert.deepEqual(run('frame0').args.reference_images, ['product','presenter'])
  for (const i of [1, 2]) assert.deepEqual(run('frame' + i).args.reference_images, ['product','frame0-out'])
  assert.deepEqual(run('frame3').args.reference_images, ['product'])
  assert.equal(run('frame1').args.raw, true)
  assert.equal(run('frame1').args.model, 'image-id')
  assert.match(run('frame1').args.prompt, /fold handle inward once/)
  assert.match(run('frame2').args.prompt, /AFTER.*fold handle inward once/)
  elements.delete('product')
  assert.match(run('frame0').error, /参考图/)
  assert.match(run('frame2').error, /参考图/)
  assert.match(run('frame3').error, /参考图/)
  assert.equal(get('final').ugc.lines.length, 3)
})

test('only reviewed first frames can trigger paid video, including after a replacement', () => {
  const { run, get, elements } = graph()
  const draft = plan()
  for (const i of [0, 1, 2, 3]) {
    assert.match(run('clip' + i).error, /核对首帧/)
    get('clip' + i).reviewedFrameId = 'frame' + i + '-out'
    const video = run('clip' + i)
    assert.equal(video.error, undefined)
    assert.equal(video.args.first_frame, 'frame' + i + '-out')
    assert.equal(video.args.model, 'video-id')
    assert.equal(video.args.generate_audio, i !== 3)
    assert.equal(video.args.duration, 8)
    assert.equal(video.args.aspect_ratio, '9:16')
    assert.deepEqual(draft.lines.filter(line => video.args.prompt.includes(line)), draft.lines.slice(i, i + 1))
    assert.ok(!('ugc' in video.args))
  }
  const anchor = get('frame0')
  elements.set('new', { kind: 'image', id: 'new' })
  anchor.outputIds.push('new')
  assert.match(run('clip0').error, /核对首帧/)
  const shots = ugcTimeline(get('final'), get)
  assert.deepEqual(shots.map(s => s.done), [false, false, false, true])
})

test('cutaway is a separate muted track and cannot extend, reorder or silently replace narration', () => {
  const { run, get, ops } = graph()
  const final = get('final')
  final.inputs.unshift(final.inputs.pop())
  const mix = run('final')
  assert.deepEqual(mix.args.clips, ['clip0-out','clip1-out','clip2-out'])
  assert.equal(mix.args.cutaway, 'clip3-out')
  assert.deepEqual([...clipSubtitles(final.inputs, get).values()], plan().lines)
  get('clip0').reviewedFrameId = 'frame0-out'
  const saved = recipeFromOps(ops, get, 'saved').nodes
  assert.deepEqual(saved.at(-1).ugc, plan())
  assert.equal(saved[0].ugcRole, 'pair')
  assert.equal(saved[1].reviewedFrameId, undefined)
  assert.ok(saved.at(-1).links.some(l => l.port === 'cutaway'))
  final.inputs.shift()
  assert.match(run('final').error, /特写/)
  assert.equal(ugcTimeline(final, get).length, 0)
})

test('editing reference wires cannot silently swap the presenter for the product', () => {
  const { get } = graph()
  assert.equal(ugcTimeline(get('final'), get).length, 4)
  get('frame1').inputs.reverse()
  assert.equal(ugcTimeline(get('final'), get).length, 0)
  get('frame1').inputs.reverse()
  get('frame2').inputs[1].fromOp = 'frame1'
  assert.equal(ugcTimeline(get('final'), get).length, 0)
})

test('phone demonstration without a portrait or extra track works with only subtitles', () => {
  const { run, get, ops } = graph({ ...plan(), audio: false, insert: false }, false)
  assert.equal(ops.length, 7)
  assert.deepEqual(run('frame0').args.reference_images, ['product'])
  get('clip1').reviewedFrameId = 'frame1-out'
  assert.equal(run('clip1').args.generate_audio, false)
  assert.doesNotMatch(run('clip1').args.prompt, /The handle folds flat/)
  assert.deepEqual(run('final').refIds, ['clip0-out','clip1-out','clip2-out'])
  assert.equal(run('final').error, undefined)
})
