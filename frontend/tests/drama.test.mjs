import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createTestServer } from './testServer.mjs'

const vite = await createTestServer()
const load = name => vite.ssrLoadModule('/src/lib/' + name + '.ts')
const { dramaCast, dramaRecipe, dramaInstruction, exampleDrama, readScript, newDrama, MAX_SHOTS } = await load('drama')
const { buildOpRuns, clipSubtitles, isStale, opSignature, resolveInput, OP_BY_TOOL } = await load('opNodes')
const { recipeFromOps } = await load('recipes')
const t = text => text

test('import keeps the original script language and ignores blank lines, including pasted Windows text', () => {
  const draft = newDrama()
  draft.shots = readScript('  平台 ｜ 凛：来たよ！\r\n\n Night | A: The sky | outside \n Close-up')
  assert.deepEqual(draft.shots.map(s => [s.action, s.dialogue]), [
    ['平台', '凛：来たよ！'], ['Night', 'A: The sky | outside'], ['Close-up', ''],
  ])
  assert.match(dramaInstruction('駅の幽霊', 3, draft), /exactly 3 shots[\s\S]+駅の幽霊/)
  const recipe = dramaRecipe(draft, 0, t)
  assert.deepEqual(recipe.nodes[0].links, [])
  for (const i of [2, 4]) assert.deepEqual(recipe.nodes[i].links, [{ port: 'refs', from: 'op:frame0' }])
  assert.ok(!recipe.nodes[0].args.prompt.includes('来たよ'))
  assert.match(recipe.nodes[1].args.prompt, /Only 凛 speaks[\s\S]*Speak exactly once: “来たよ！”/)
  assert.ok(!recipe.nodes[3].args.prompt.includes('来たよ'))
  assert.deepEqual(recipe.nodes.at(-1).links.map(l => l.subtitle), ['凛：来たよ！', 'A: The sky | outside', ''])
})

test('invalid drafts never compile into billable steps', () => {
  const draft = exampleDrama(t)
  for (const invalid of [newDrama(), { ...draft, shots: [] }, { ...draft, shots: readScript('one') },
    { ...draft, shots: Array(MAX_SHOTS + 1).fill(draft.shots[0]) }, { ...draft, ratio: 'auto' },
    { ...draft, shots: draft.shots.map(s => ({ ...s, seconds: 0 })) }]) {
    assert.throws(() => dramaRecipe(invalid, 0, t))
  }
  assert.throws(() => dramaRecipe(draft, 4, t))
})

test('one image and one independently editable video per shot, with ordered cast and local-only subtitles', () => {
  const draft = { ...exampleDrama(t), ratio: '16:9', audio: false }
  draft.shots.reverse()
  draft.shots[0].seconds = 8
  const { nodes } = dramaRecipe(draft, 2, t)
  const byId = new Map(['cast0','cast1'].map(id => [id, { id, kind: 'image' }]))
  const get = id => byId.get(id)
  const ops = nodes.map(node => {
    const id = node.ref
    const output = { id: id + '-out', kind: OP_BY_TOOL[node.tool].output }
    const op = {
      ...node, id, x: node.dx, y: node.dy, kind: 'op', status: 'success', outputIds: [output.id], lastRun: [output.id],
      inputs: node.links.map(({ port, from, subtitle }) => from.startsWith('op:')
        ? { port, fromOp: from.slice(3), elementId: '', subtitle } : { port, elementId: from.slice(3) }),
    }
    byId.set(id, op)
    byId.set(output.id, output)
    op.runSig = opSignature(op, get)
    return op
  })
  assert.equal(ops.length, 7)
  const final = ops.at(-1)
  assert.deepEqual(dramaCast(final, get), ['cast0', 'cast1'])
  for (let i = 0; i < 3; i++) {
    const frame = buildOpRuns(ops[2 * i], get)[0]
    assert.deepEqual(frame.args.reference_images, ['cast0', 'cast1'])
    assert.equal(frame.args.count, 1)
    const [video] = buildOpRuns(ops[2 * i + 1], get)
    assert.equal(video.args.first_frame, 'frame' + i + '-out')
    assert.equal(video.args.duration, draft.shots[i].seconds)
    assert.equal(video.args.camera, draft.shots[i].camera)
    assert.equal(video.args.aspect_ratio, '16:9')
    assert.equal(video.args.generate_audio, false)
    assert.equal(video.args.drama, undefined)
    if (draft.shots[i].dialogue) assert.ok(!video.args.prompt.includes(draft.shots[i].dialogue))
  }
  assert.deepEqual(buildOpRuns(final, get)[0].refIds, ['clip0-out', 'clip1-out', 'clip2-out'])
  const roundtrip = recipeFromOps(ops, get, 'test').nodes.at(-1)
  assert.deepEqual(roundtrip.drama, draft)
  assert.deepEqual(roundtrip.links.map(l => l.subtitle), draft.shots.map(s => s.dialogue))
  final.inputs[1].subtitle = 'Retitled'
  assert.equal(isStale(final, get), true)
  assert.ok(!ops.slice(0, -1).some(op => isStale(op, get)))
  const clip = get('clip1')
  byId.set('take2', { id: 'take2', kind: 'video' })
  clip.outputIds.push('take2')
  clip.lastRun = [...clip.outputIds]
  assert.equal(clipSubtitles(final.inputs, get).get('take2'), 'Retitled')
  assert.deepEqual(buildOpRuns(final, get)[0].refIds, ['clip0-out', 'take2', 'clip2-out'])
  clip.pick = 'clip1-out'
  assert.equal(clipSubtitles(final.inputs, get).get('clip1-out'), 'Retitled')
  // Non-drama concatenation still processes the complete batch.
  assert.deepEqual(resolveInput({ fromOp: clip.id }, OP_BY_TOOL.concat_video.inputs[0], get), clip.lastRun)
  draft.subtitles = false
  assert.ok(dramaRecipe(draft, 0, t).nodes.at(-1).links.every(l => l.subtitle === ''))
})

test('short drama and episode use the same framing and transition inputs', async () => {
  const { recipeConnectionError } = await load('recipes')
  const draft = exampleDrama(t)
  draft.shots[1].join = 'reference'
  draft.shots[2].join = 'match'
  draft.shots[2].framing = 'full'
  const recipe = dramaRecipe(draft, 1, t)
  assert.equal(recipeConnectionError(recipe), undefined)
  assert.deepEqual(recipe.nodes[2].links.map(l => l.from), ['in:cast0', 'op:frame0'])
  assert.equal(recipe.nodes[3].links.find(l => l.port === 'last').from, 'op:frame2')
  assert.match(recipe.nodes[4].args.prompt, /feet visible/)
  assert.equal(recipe.nodes.at(-1).drama.shots[2].join, 'match')
  draft.shots[0].framing = 'constructor'
  assert.throws(() => dramaRecipe(draft, 1, t))
})

test('short drama separates delivery from words and distinguishes an off-camera voice from the visible reply', () => {
  const draft = exampleDrama(t)
  draft.shots[2].delivery = '停顿后追问'
  const { nodes } = dramaRecipe(draft, 0, t)
  const args = id => nodes.find(n => n.ref === id).args
  assert.match(args('clip1').prompt, /Off-camera dialogue/)
  assert.match(args('frame2').prompt, /mouth unobstructed/)
  assert.match(args('clip2').prompt, /Only 小林 speaks[\s\S]*停顿后追问[\s\S]*Speak exactly once: “你是谁？”/)
  assert.equal(args('clip2').generate_audio, true)
  assert.doesNotMatch(args('frame2').prompt, /停顿后追问|你是谁/)
  draft.shots[2].delivery = 'x'.repeat(141)
  assert.throws(() => dramaRecipe(draft, 0, t))
})

test('unlabelled dialogue keeps clock times and uses the selected native video model', () => {
  const draft = { ...exampleDrama(t), videoModel: 'chosen-model' }
  draft.shots[0].dialogue = '明天 10:30 再见。'
  const { nodes } = dramaRecipe(draft, 1, t)
  assert.match(nodes[1].args.prompt, /Speak exactly once: “明天 10:30 再见。”/)
  assert.ok(nodes.filter(n => n.tool === 'generate_video').every(n => n.args.model === 'chosen-model'))
})
