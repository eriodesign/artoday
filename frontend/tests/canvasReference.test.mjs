import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createTestServer } from './testServer.mjs'

const server = await createTestServer()
const { buildOpRuns, connectInput, splitToolArgs, patchNodeArgs } = await server.ssrLoadModule('/src/lib/opNodes.ts')
const { modelIssues } = await server.ssrLoadModule('/src/lib/runModels.ts')
const source = { id: 'book', kind: 'image', naturalW: 225, naturalH: 225 }
const copy = { id: 'caption', kind: 'text', text: '制作错题本封面，留出班级和姓名' }
const lookup = id => [source, copy].find(el => el.id === id)
const link = { port: 'refs', elementId: source.id }
const node = { kind: 'op', tool: 'generate_image', id: 'result', inputs: [link],
  args: { prompt: '', aspect_ratio: 'auto', count: 1 }, outputIds: [], status: 'error' }

test('retrying an image-only canvas node keeps its editable prompt empty and binds the original', () => {
  const [run] = buildOpRuns(structuredClone(node), lookup)
  assert.equal(run.error, undefined)
  assert.deepEqual(run.refIds, ['book'])
  assert.deepEqual(run.args, { ...node.args, reference_images: ['book'], canvas_reference: true, canvas_target: 'scene' })
  assert.equal(node.args.canvas_reference, undefined)
})

test('adding a reference to a text node preserves its brief and explicit ratio', () => {
  const text = { ...node, inputs: [{ port: 'prompt_in', elementId: 'caption' }], args: { ...node.args, aspect_ratio: '3:4' } }
  const wired = { ...text, ...connectInput(text, link, true) }
  const [run] = buildOpRuns(wired, lookup)
  assert.equal(run.args.prompt, copy.text)
  assert.equal(run.args.aspect_ratio, '3:4')
  assert.equal(run.args.canvas_reference, true)
  assert.deepEqual(run.args.reference_images, ['book'])
  assert.equal(buildOpRuns(text, lookup)[0].args.canvas_reference, undefined)
  assert.equal(buildOpRuns(wired, id => id === 'caption' ? copy : undefined)[0].error, '请检查参考图连线')
})

test('specialised image prompts retain their existing reference semantics', () => {
  for (const extra of [{ market_app: 'product_poster' }, { market_screen: 1 }, { reference_roles: 'product' }]) {
    const run = buildOpRuns({ ...node, args: { ...node.args, ...extra } }, lookup)[0]
    assert.equal(run.args.canvas_reference, undefined)
  }
})
test('short and detailed book design briefs both target the printed face', () => {
  const inputs = [link, { port: 'prompt_in', elementId: 'caption' }]
  for (const text of [
    '以这个参考图为蓝本，制作一个英语封面，以参考图书本正面的设计为参考',
    '以这个参考图为蓝本，制作一个单独的英语错题本封面用于印刷打印，以参考图书本正面的设计为参考，全屏仅英语错题本 可印刷作为封面',
    '英语封面', '英语封面。', '保留原配色只要单独的封面', '只要封面，不要保留背景', '做一本书的封面，不要样机', 'Design a notebook cover without a mockup',
  ]) {
    const [run] = buildOpRuns({ ...node, inputs }, id => id === 'caption' ? { ...copy, text } : lookup(id))
    assert.equal(run.args.canvas_target, 'cover', text)
    assert.equal(run.args.prompt, text)
  }
})

test('whole-scene edits, extracted artwork and explicit choices do not leak into each other', () => {
  const compile = (prompt, extra = {}) => buildOpRuns({ ...node, args: { ...node.args, prompt, ...extra } }, lookup)[0].args
  for (const brief of ['保留背景，只把封面上的字改成英语', '制作英语封面的样机', '做一个视频封面', '只替换封面', '模糊封面', '保留前面的封面', '把整张图翻译成英语']) {
    assert.equal(compile(brief).canvas_target, 'scene', brief)
  }
  assert.equal(compile('只提取封面上的图案').canvas_target, 'artwork')
  assert.equal(compile('制作英语封面', { raw: true }).canvas_target, undefined)
  assert.equal(compile('制作英语封面', { reference_scope: 'scene' }).canvas_target, 'scene')
  assert.equal(compile('', { reference_scope: 'cover' }).canvas_target, 'cover')
})

test('broken or empty connections cannot silently change a paid request', () => {
  const run = extra => buildOpRuns({ ...node, inputs: [link, extra] }, lookup)[0]
  assert.ok(run({ port: 'refs', elementId: 'missing' }).error)
  assert.ok(run({ port: 'refs', elementId: copy.id }).error)
  assert.ok(run({ port: 'prompt_in', elementId: 'missing' }).error)
  assert.ok(run({ port: 'prompt_in', elementId: source.id }).error)
  const [empty] = buildOpRuns({ ...node, inputs: [link, { port: 'prompt_in', elementId: copy.id }] },
    id => id === copy.id ? { ...copy, text: '   ' } : lookup(id))
  assert.ok(empty.error)
})

test('the active node decides where an incoming brief belongs', () => {
  const compile = (tool, args, port = 'prompt_in') => buildOpRuns({
    ...node, tool, args, inputs: [{ port, elementId: copy.id }],
  }, lookup)[0].args
  for (const tool of ['compose_document', 'detail_page']) assert.equal(compile(tool, {}).prompt, copy.text)
  assert.equal(compile('generate_text', {}, 'source').source_text, copy.text)
  const swap = compile('edit_image', { mode: 'model_swap', model_desc: 'A', instruction: 'B' })
  assert.ok(swap.model_desc.includes(copy.text) && swap.model_desc.includes('A'))
  assert.equal(swap.instruction, 'B')
  assert.equal(patchNodeArgs({ tool: 'edit_image', args: { mode: 'outpaint', aspect_ratio: '16:9' } }, { mode: 'copy_layout' }).aspect_ratio, undefined)
})

test('history does not restore stale bindings, and video stills keep their role', () => {
  const args = splitToolArgs('generate_image', { canvas_reference: true, canvas_target: 'cover', reference_images: ['old'] })
  for (const key of ['canvas_reference', 'canvas_target', 'reference_images']) assert.equal(args[key], undefined)
  const video = { ...node, tool: 'generate_video', args: splitToolArgs('generate_video', { reference_videos: ['old'] }) }
  assert.equal(video.args.reference_videos, undefined)
  const [run] = buildOpRuns(video, lookup)
  assert.equal(run.error, undefined)
  assert.deepEqual(run.args.reference_images, ['book'])
  assert.ok(buildOpRuns({ ...video, inputs: [{ ...link, port: 'last' }] }, lookup)[0].error)
})
test('preflight offers only models with room for the wired materials', () => {
  for (const [tool, modality, inputs] of [
    ['edit_image', 'image', [{ ...link, port: 'image' }, link]],
    ['generate_video', 'video', [link, { port: 'ref_videos', elementId: 'clip' }]],
  ]) {
    const op = { ...node, tool, inputs, args: { model: 'small' } }
    const catalog = [{ modality, code: 'small', maxRefs: 1, maxReferenceVideos: 0 },
      { modality, code: 'fits', maxRefs: 2, maxReferenceVideos: 1 }]
    const [issue] = modelIssues([op], catalog, {})
    assert.deepEqual(issue.options.map(x => x.code), ['fits'])
  }
})
await server.close()
