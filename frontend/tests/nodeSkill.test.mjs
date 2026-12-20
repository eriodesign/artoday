import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createTestServer } from './testServer.mjs'

const server = await createTestServer()
const { OP_BY_TOOL, buildOpRuns, opSignature, isStale } = await server.ssrLoadModule('/src/lib/opNodes.ts')
const skill = { slug: 'lighting', version: 2, instructions: 'Keep the key light on the left.' }
const get = id => id === 'note' ? { id, kind: 'text', text: 'Street.' } : { id, kind: 'image', url: id + '.png' }

for (const [tool, key] of [
  ['generate_image', 'prompt'], ['generate_video', 'prompt'], ['edit_image', 'instruction'], ['generate_text', 'instruction'],
]) {
  test(tool + ' appends a fixed skill once per run and retains the editable prompt', () => {
    const spec = OP_BY_TOOL[tool]
    assert.ok(spec.acceptsSkill)
    const op = { kind: 'op', tool, args: { ...spec.defaults, [key]: 'Dusk.' }, inputs: [], outputIds: [], status: 'success' }
    if (tool !== 'generate_text') op.inputs.push({ port: 'prompt_in', elementId: 'note' })
    if (tool === 'edit_image') op.inputs.push(...['a', 'b'].map(elementId => ({ port: 'image', elementId })))
    const before = buildOpRuns(op, get)
    const attached = { ...op, skill, runSig: opSignature(op, get) }
    assert.ok(isStale(attached, get))
    const runs = buildOpRuns(attached, get)
    assert.equal(runs.length, tool === 'edit_image' ? 2 : 1)
    for (const [i, run] of runs.entries()) {
      assert.equal(run.args[key], before[i].args[key] + '\n\n' + skill.instructions)
      if (tool !== 'generate_text') assert.match(run.args[key], /Street\./)
    }
    assert.deepEqual(buildOpRuns(attached, get), runs)
    assert.equal(attached.args[key], 'Dusk.')
    assert.deepEqual(buildOpRuns({ ...attached, skill: undefined }, get), before)
  })
}

test('processing tools never receive an unrelated skill prompt', () => {
  const op = { kind: 'op', tool: 'concat_video', args: {}, inputs: [], outputIds: [], status: 'idle' }
  assert.deepEqual(buildOpRuns({ ...op, skill }, get), buildOpRuns(op, get))
})

test('a saved workflow retains per-node versions on canvas and in the server graph', async () => {
  const { isRecipe, recipeFromOps, recipeSkill } = await server.ssrLoadModule('/src/lib/recipes.ts')
  const { compileRecipe } = await server.ssrLoadModule('/src/lib/flowGraph.ts')
  const op = { kind: 'op', id: 'a', tool: 'generate_image', args: { prompt: 'Dusk.' }, inputs: [], x: 0, y: 0 }
  const saved = recipeFromOps([{ ...op, skill }, { ...op, id: 'b' }], get, 'Demo')
  const recipe = JSON.parse(JSON.stringify(saved))
  assert.ok(isRecipe(recipe))
  assert.deepEqual(compileRecipe(recipe).nodes.map(n => n.skill), [skill, undefined])
  const fallback = { ...skill, version: 3, instructions: 'Warm light.' }
  recipe.skillSnapshot = fallback
  assert.deepEqual(recipe.nodes.map(n => recipeSkill(recipe, n)), [skill, fallback])
  assert.deepEqual(compileRecipe(recipe).nodes.map(n => n.skill), [skill, fallback])
  recipe.nodes[0].skill.instructions = {}
  assert.equal(isRecipe(recipe), false)
})
