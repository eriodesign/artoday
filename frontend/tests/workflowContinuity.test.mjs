import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createTestServer } from './testServer.mjs'

const server = await createTestServer()
const load = (name) => server.ssrLoadModule('/src/' + name + '.ts')
const { modelIssues, plannedOps } = await load('lib/runModels')
const { confirmModels, useRunCheck } = await load('stores/runCheck')
const { hashRow, matchBaseline } = await load('lib/tableBatch')
const { shotState, shotVersion } = await load('lib/shotReview')
const { proofPage } = await load('lib/frameProof')
const op = (id, tool, args, fromOp) => ({
  id, tool, args, kind: 'op', inputs: fromOp ? [{ port: 'first', fromOp }] : [], status: 'idle', outputIds: [],
})
const planner = op('shots', 'storyboard', { text_model: 'old', model: 'image' })
const clip = op('clip', 'generate_video', { model: 'video' }, 'shots')
const catalog = ['text','image','video'].map((modality) => ({ code: modality, modality, id: modality }))
test('planning is checked before either the selected video or its upstream is submitted', () => {
  const elements = [clip, planner]
  assert.deepEqual(plannedOps(elements, ['clip']).map((x) => x.id), ['shots','clip'])
  const plan = plannedOps(elements, ['shots'], true)
  assert.equal(plan.length, 2)
  const issues = modelIssues(plan, catalog, {})
  assert.deepEqual(issues.map((i) => [i.id, i.field, i.options.map((m) => m.code)]), [['shots', 'text_model', ['text']]])
  assert.equal(planner.args.text_model, 'old')
  assert.equal(clip.args.model, 'video')
})
test('cancelling a model change resolves without overrides and concurrent clicks cannot confirm a second run', async () => {
  const issues = modelIssues([planner], catalog, {})
  const pending = confirmModels([planner], issues)
  const check = useRunCheck.getState().check
  assert.equal(await confirmModels([planner], issues), undefined)
  check.finish()
  assert.equal(await pending, undefined)
  const second = confirmModels([planner], issues)
  check.finish()
  const patch = new Map([['shots', { text_model: 'text' }]])
  useRunCheck.getState().check.finish(patch)
  assert.equal(await second, patch)
  assert.equal(useRunCheck.getState().check, null)
})
test('inherited models and video input capabilities are checked separately', () => {
  const video = op('clip','generate_video',{})
  const options = [...catalog, { code: 'firstOnly', modality: 'video', requiresImage: true }]
  assert.deepEqual(modelIssues([video], options, { video: 'gone' })[0].options.map((m) => m.code), ['video'])
  assert.equal(modelIssues([video], options, {}).length, 0)
  assert.equal(modelIssues([{...planner, args:{text_model:'text',model:'image'}}],catalog,{}).length,0)
})
test('only the failed third shot needs resubmission and an edit keeps its old clip', () => {
  const shot = { motion:'slide', duration:5 }
  shot.versionKey = shotVersion('/a', shot)
  const done = { status:'done', final:[{ kind:'video',url:'/clip' }] }
  const states = Array.from({length:6}, (_,i) => shotState('/a',shot,i === 2 ? {status:'failed'} : done))
  assert.deepEqual(states.map((s) => s.retryable), [false,false,true,false,false,false])
  assert.equal(states.filter((s) => s.reusable).length,5)
  const edit = shotState('/a',{...shot,duration:8},done)
  assert.equal(edit.reusable,false)
  assert.equal(edit.clip,'/clip')
  assert.equal(shotState('/new',shot,done).stale,true)
})
test('baseline counts duplicates once, ignores order and does not store raw content', async () => {
  const a = await hashRow('member private caption')
  const b = await hashRow('other')
  assert.match(a,/^[a-f0-9]{64}$/)
  assert.deepEqual(matchBaseline([a,b],[b,a,a]),[true,true,false])
})
test('portable review contains only the selected snapshot and escaped notes', () => {
  const version = { created:1, url:'/private', notes:[{x:0.25,y:0.6,text:'<script>alert(1)</script>'}] }
  const html = proofPage('A&B',3,version,'data:image/png;base64,AAAA')
  assert.match(html,/A&amp;B · v4/)
  assert.match(html,/left:25%;top:60%/)
  assert.doesNotMatch(html,/<script>|private/)
  assert.throws(() => proofPage('x',0,version,'https://example.com/'))
})

test('planning from a product image offers only vision-capable planners', () => {
  const detail = op('sku','detail_page',{ model:'image', text_model:'gone' })
  detail.inputs = [{ port:'refs', elementId:'sku-1' }]
  const options = [...catalog, {code:'multi',modality:'text',vision:true}]
  assert.deepEqual(modelIssues([detail],options,{})[0].options.map((m) => m.code),['multi'])
})

const { locateResults } = await load('lib/resultLocation')
const { restoreShotRun, switchShotRun, shotDuration } = await load('lib/shotReview')

test('history locates the original media after replacement without reusing a single copy twice', () => {
  const first = { kind: 'image', id: 'first', url: '/storage/a.png?v=1' }
  const second = { ...first, id: 'second' }
  const part = { elementIds: ['first', 'second'], savedMedia: [first, second] }
  const other = { ...first, url: '/storage/edited.png' }
  const kept = { ...second, url: '/storage/a.png?v=2' }
  const before = locateResults(part, [other, kept])
  assert.deepEqual(before.live, [kept])
  assert.deepEqual(before.removed, [first])
  const copy = { ...first, id: 'copy' }
  assert.deepEqual(locateResults(part, [other, kept, copy]).live, [copy, kept])
  assert.deepEqual(locateResults({ elementIds: ['first', 'old'] }, [other]).missing, ['old'])
  assert.deepEqual(locateResults({ elementIds: ['old'] }, [copy]).removed, [])
})

test('shot confirmation is tied to its inputs, rejected clips are excluded and prior clips can be restored', () => {
  const url = '/storage/still.png'
  const old = { runId: 'first', item: 2, motion: 'zoom', duration: 6 }
  old.versionKey = shotVersion(url, old)
  const edit = { ...old, motion: 'slide' }
  edit.confirmedKey = shotVersion(url, edit)
  assert.equal(shotState(url + '?sig=abc', edit).confirmed, true)
  assert.equal(shotState(url, { ...edit, duration: 8 }).confirmed, false)
  assert.equal(shotState('/storage/new.png', edit).confirmed, false)
  const next = switchShotRun(edit, { runId: 'retry', item: 0, versionKey: edit.confirmedKey })
  assert.equal(shotState(url, next).confirmed, false)
  const item = { status: 'done', review_status: 'rejected', final: [{ kind: 'video', url: '/video' }] }
  assert.equal(shotState(url, next, item).reusable, false)
  const restored = restoreShotRun(url, next, next.previous[0])
  assert.equal(restored.motion, old.motion)
  assert.equal(restored.item, 2)
  assert.equal(restored.previous[0].runId, 'retry')
  assert.equal(restoreShotRun('/storage/different.png', next, next.previous[0]), undefined)
  assert.equal(restoreShotRun(url, next, { versionKey: 'invalid' }), undefined)
  assert.deepEqual([1, 5, 8.5, 20].map((duration) => shotDuration({ duration })), [4, 5, 8, 15])
})

test('returning a partial batch to canvas keeps its row, input order and editable node arguments', async () => {
  const { buildBoardDoc } = await load('lib/runToBoard')
  const { itemSource, itemRow, editablePrompt } = await load('lib/flowItem')
  const { buildOpRuns, needsRun } = await load('lib/opNodes')
  const image = (label) => ({ kind: 'image', url: '/' + label, label })
  const caption = { ref: 'caption', tool: 'prompt_template', args: { template: '默认标题' } }
  const photo = {
    ref: 'photo', tool: 'edit_image', args: { mode: 'copy_layout', instruction: '默认', text: '默认', count: 2 },
    skill: { slug: 'layout', version: 4, instructions: '柔光' },
    inputs: [{ arg: 'image', from: 'slot:product' }, { arg: 'reference_images', from: 'slot:master', multi: true }, { arg: 'prompt_in', from: 'node:caption' }],
  }
  const run = { graph: { nodes: [caption, photo], slots: [{ key: 'product' }, { key: 'master' }] }, meta: { batch: { rows: [1, 3] } } }
  const item = {
    index: 1, inputs: { missing: null, master: [image('front'), image('side')], product: [image('blue')] },
    overrides: { caption: { template: '舒适贴合' }, photo: { instruction: '蓝色 {1}', text: '', count: 1 } },
    steps: [{ ref: 'caption', status: 'done', text: '舒适贴合' }, {
      ref: 'photo', status: 'done', args: { instruction: '已展开，勿写回', image: 'temporary' }, outputs: [image('result')],
    }],
  }
  assert.equal(itemRow(run, item), 3)
  assert.equal(itemSource(run, item).label, 'blue')
  assert.deepEqual(editablePrompt(caption, item), { key: 'template', text: '舒适贴合' })
  const { elements } = JSON.parse(JSON.stringify(buildBoardDoc(run, item)))
  const get = (id) => elements.find((el) => el.id === id)
  const ops = elements.filter((el) => el.kind === 'op')
  assert.equal(ops[0].args.template, '舒适贴合')
  assert.deepEqual(ops[1].args, { mode: 'copy_layout', instruction: '蓝色 {1}', text: '', count: 1 })
  assert.ok(ops.every((op) => !needsRun(op, get)))
  const [next] = buildOpRuns(ops[1], get)
  assert.equal(next.args.instruction, '蓝色 舒适贴合\n\n柔光')
  assert.equal(get(next.args.image).name, 'blue')
  assert.deepEqual(next.args.reference_images.map((id) => get(id).name), ['front', 'side'])
  assert.equal(photo.args.instruction, '默认')
  ops[1].args.text = '新文案'
  assert.equal(needsRun(ops[1], get), true)
  assert.equal(needsRun(ops[0], get), false)
})

test('legacy tasks and empty optional inputs can still be opened', async () => {
  const { buildBoardDoc } = await load('lib/runToBoard')
  const { itemSource, itemRow } = await load('lib/flowItem')
  const run = { graph: { slots: null, nodes: [{ ref: 'a', tool: 'generate_image', args: { prompt: 'sunset' } }] } }
  const item = { index: 0, inputs: { references: null }, steps: null }
  assert.equal(itemSource(run, item), undefined)
  assert.equal(itemRow(run, item), undefined)
  const doc = buildBoardDoc(run, item)
  assert.equal(doc.elements[0].args.prompt, 'sunset')
  assert.equal(doc.elements[0].status, 'idle')
})

test('a joined film keeps its aspect ratio and does not require a poster or another run', async () => {
  const { buildBoardDoc } = await load('lib/runToBoard')
  const { needsRun } = await load('lib/opNodes')
  const { formatCost } = await load('lib/models')
  const clip = (url) => ({ kind: 'video', url, width: 1280, height: 720 })
  const graph = {
    slots: [{ key: 'clips' }], outputs: { final: 'node:join' },
    nodes: [{ ref: 'join', tool: 'concat_video', args: {}, inputs: [{ arg: 'clips', from: 'slot:clips', multi: true }] }],
  }
  const item = {
    inputs: { clips: [clip('/first.mp4'), clip('/second.mp4')] },
    steps: [{ ref: 'join', status: 'done', outputs: [clip('/film.mp4')] }],
  }
  const { elements } = buildBoardDoc({ graph }, item)
  const op = elements.find((el) => el.kind === 'op')
  const get = (id) => elements.find((el) => el.id === id)
  const result = get(op.outputIds[0])
  assert.equal(result.meta.op, 'concat')
  assert.equal(result.w / result.h, 16 / 9)
  assert.equal(needsRun(op, get), false)
  assert.equal(formatCost(0), '0 积分')
})
