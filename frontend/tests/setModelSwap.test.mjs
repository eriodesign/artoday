import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createTestServer } from './testServer.mjs'

const server = await createTestServer()
const load = name => server.ssrLoadModule('/src/lib/' + name + '.ts')
const { compileSetSwap, DEFAULT_SET_SWAP, setSwapRecipe } = await load('apps')
const { COMMERCE_RECIPES, recipeConnectionError } = await load('recipes')
const { buildBoardDoc } = await load('runToBoard')
const { buildOpRuns, opSignature } = await load('opNodes')
const base = { ...DEFAULT_SET_SWAP, talentId: 'model' }
const image = name => ({ kind: 'image', url: '/storage/' + name + '.jpg' })

test('every swap option can quote with the same pack supplying both photos and identity', () => {
  for (const lock of ['hair_outfit', 'hair', 'outfit']) {
    for (const mode of ['faithful', 'studio']) {
      const graph = compileSetSwap({ ...base, lock, mode })
      assert.deepEqual(graph.fanout, ['photo'])
      assert.equal(graph.outputs.final, mode === 'studio' ? 'node:a1' : 'node:n6')
      const fill = graph.nodes.find(n => n.ref === 'n4')
      assert.deepEqual(fill.inputs.filter(i => i.from === 'node:t1'), [
        { arg: 'reference_images', from: 'node:t1', pick: 'images', multi: true },
        { arg: 'prompt_in', from: 'node:t1', pick: 'text' },
      ])
      assert.equal(fill.inputs.filter(i => i.pick === 'text').length, lock === 'hair' ? 2 : 1)
    }
  }
})

test('built-in model recipes compile but arbitrary photos cannot be wired as text', () => {
  const recipes = COMMERCE_RECIPES.filter(r => r.nodes.some(n => n.tool === 'talent_pack'))
  assert(recipes.length >= 2)
  for (const r of recipes) assert.equal(recipeConnectionError(r), undefined, r.name)
  const recipe = setSwapRecipe(base)
  const prompt = recipe.nodes.find(n => n.ref === 'n4').links.find(l => l.port === 'prompt_in')
  for (const from of ['in:photo', 'op:n1', 'op:unknown', 'op:q1']) {
    prompt.from = from
    assert(recipeConnectionError(recipe), from)
  }
})

test('try-on uses one canonical portrait as target and one real wig per item, never the reverse', () => {
  const graph = compileSetSwap({ ...base, mode: 'wig', model: 'editor', threshold: 7.5 })
  assert.deepEqual(graph.fanout, ['photo'])
  assert.deepEqual(graph.outputs, { final: 'node:wig', qa: 'node:q1' })
  const [front, wig, qa] = graph.nodes
  assert.equal(front.tool, 'talent_pack')
  assert.deepEqual(front.args, { talent_id: 'model', max_views: 1 })
  assert.deepEqual(front.inputs, [])
  assert.equal(wig.tool, 'reference_transfer')
  assert.equal(wig.args.model, 'editor')
  assert.equal(wig.args.aspect, 'hair')
  assert.equal(wig.args.analyze, true)
  assert.equal(wig.args.candidates, 1)
  assert.deepEqual(wig.inputs, [
    { arg: 'target', from: 'node:front' },
    { arg: 'reference', from: 'slot:photo' },
  ])
  assert.equal(qa.args.threshold, 7.5)
  assert.equal(qa.args.product_focus, 'hair / wig')
  assert.deepEqual(qa.inputs.map(i => i.from), ['node:wig', 'slot:photo', 'node:front'])
  assert.deepEqual(qa.gate, { rerun_from: 'wig', max: 1 })
})

test('reopening a swap on the canvas preserves reference order and fills the identity placeholder', () => {
  const graph = compileSetSwap(base)
  const steps = graph.nodes.map(({ ref, tool }) => ({
    ref, tool, status: 'done',
    outputs: ref === 't1' ? [image('front'), image('side')] : [image(ref)],
    text: ref === 't1' ? 'model identity' : undefined,
  }))
  const doc = buildBoardDoc({ graph }, { inputs: { photo: [image('product')] }, steps })
  const get = id => doc.elements.find(e => e.id === id)
  const fill = doc.elements.find(e => e.name === '补画新模特')
  const pack = doc.elements.find(e => e.tool === 'talent_pack')
  const [run] = buildOpRuns(fill, get)
  assert.match(run.args.instruction, /model identity/)
  assert.doesNotMatch(run.args.instruction, /\{1\}/)
  assert.deepEqual(run.refIds.map(id => get(id).url), ['n3', 'product', 'front', 'side'].map(name => image(name).url))
  const signature = opSignature(fill, get)
  pack.outputText = 'updated identity'
  assert.notEqual(opSignature(fill, get), signature)
})
