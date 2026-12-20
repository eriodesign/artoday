import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { createTestServer } from './testServer.mjs'

const server = await createTestServer()
const { OP_SPECS, NODE_LIBRARY, compatibleNodes, opSpecFor, isMaskSource, pickPort, portOutput, nodePreset, renderText, opSignature, needsRun, buildOpRuns, wouldCycle } =
  await server.ssrLoadModule('/src/lib/opNodes.ts')
const { parseRecipeJson } = await server.ssrLoadModule('/src/lib/recipeJson.ts')
const { compileRecipe } = await server.ssrLoadModule('/src/lib/flowGraph.ts')

test('grid presets compile to free native image slicing and ignore stale strip counts', async () => {
  const { recipeOutputs } = await server.ssrLoadModule('/src/lib/recipeExamples.ts')
  for (const [mode, count] of [['grid2', 4], ['grid3', 9]]) {
    const preset = nodePreset('slice_image:' + mode)
    assert.equal(preset.free, true)
    const args = { ...preset.defaults, count: 7 }
    const node = { tool: preset.tool, ref: 'crop', args, links: [] }
    assert.equal(node.tool, 'slice_image')
    assert.equal(opSpecFor(node).params.find(p => p.key === 'direction').when(args), false)
    const recipe = { inputs: [], nodes: [node] }
    assert.equal(compileRecipe(recipe).nodes[0].args.mode, mode)
    assert.equal(recipeOutputs(recipe)[0].count, count)
  }
})

test('all graph ports agree with the server and every library preset resolves to an executable native node', () => {
  const ports = JSON.parse(readFileSync('../backend/internal/flowrun/ports.json', 'utf8'))
  const expected = Object.fromEntries(OP_SPECS.map((spec) => [
    spec.tool, { output: spec.output, inputs: Object.fromEntries(spec.inputs.map((p) => [p.argKey, p.accepts])) },
  ]))
  assert.deepEqual(ports, expected)
  assert.equal(new Set(NODE_LIBRARY.map((s) => s.tool)).size, NODE_LIBRARY.length)
  for (const entry of NODE_LIBRARY) {
    const spec = nodePreset(entry.tool) ?? entry
    const node = { tool: spec.tool, args: structuredClone(spec.defaults) }
    assert.equal(opSpecFor(node).output, entry.output)
    if (entry.tool !== spec.tool) {
      assert.equal(opSpecFor(node).title, entry.title)
      const graph = compileRecipe({ inputs: [], nodes: [{ ...node, ref: 'n', links: [] }] })
      assert.equal(graph.nodes[0].tool, spec.tool)
      assert.deepEqual(graph.nodes[0].args.operation, spec.defaults.operation)
    }
  }
})

test('wire direction, port types and terminal scores filter all connection menus', () => {
  for (const kind of ['image', 'text', 'video']) {
    const sources = compatibleNodes(NODE_LIBRARY, 'upstream', [kind])
    const targets = compatibleNodes(NODE_LIBRARY, 'downstream', [kind])
    assert.ok(sources.length && targets.length)
    assert.ok(sources.every((s) => s.output === kind))
    assert.ok(targets.every((s) => s.inputs.some((p) => p.accepts.includes(kind))))
  }
  assert.deepEqual(compatibleNodes(NODE_LIBRARY, 'downstream', ['video']).map((n) => n.tool), ['generate_video', 'analyze_video', 'concat_video'])
  assert.deepEqual(compatibleNodes(NODE_LIBRARY, 'upstream', []), [])
})

test('reject cycles and media type mismatches during import and compilation', () => {
  const node = (ref, from) => ({ ref, tool: 'prompt_template', links: [{ port: 'texts', from }], args: {} })
  const recipe = { inputs: [{ key: 'a', kind: 'text' }], nodes: [node('n1', 'in:a'), node('n2', 'op:n1')] }
  assert.ok(parseRecipeJson(JSON.stringify(recipe)))
  recipe.inputs[0].kind = 'image'
  assert.equal(parseRecipeJson(JSON.stringify(recipe)), null)
  assert.throws(() => compileRecipe(recipe), /不匹配/)
  recipe.nodes[0].links[0].from = 'op:n2'
  assert.equal(parseRecipeJson(JSON.stringify(recipe)), null)
  assert.throws(() => compileRecipe(recipe), /循环/)
  const ops = [{ kind: 'op', id: 'n', inputs: [], outputIds: ['a'] }, { kind: 'text', id: 'a' }]
  assert.equal(wouldCycle('n', 'a', ops), true)
})

test('template, line, choice, literal substitution and join match server text nodes', () => {
  const inputs = ['A\n\nC', 'B']
  assert.equal(renderText({ template: '{2} · {1}' }, inputs).text, 'B · A\n\nC')
  assert.equal(renderText({ text_mode: 'line', position: 2 }, inputs).text, 'C')
  assert.equal(renderText({ text_mode: 'pick', position: 2 }, inputs).text, 'B')
  assert.equal(renderText({ text_mode: 'join', separator: ' / ' }, inputs).text, 'A\n\nC / B')
  assert.equal(renderText({ text_mode: 'replace', find_text: 'C', replacement: '$&' }, inputs).text, 'A\n\n$&\nB')
  assert.match(renderText({ text_mode: 'line', position: 4 }, inputs).error, /超出范围/)
  assert.match(renderText({ text_mode: 'replace' }, inputs).error, /查找/)
  const card = { id: 'source', kind: 'text', text: 'one\ntwo' }
  const op = { tool: 'prompt_template', args: { text_mode: 'line', position: 2 }, inputs: [{ port: 'texts', elementId: card.id }] }
  const before = opSignature(op, () => card)
  assert.equal(buildOpRuns(op, () => card)[0].args.template, 'two')
  card.text = 'edited'
  assert.notEqual(opSignature(op, () => card), before)
  assert.match(buildOpRuns(op, () => card)[0].error, /超出范围/)
})

test('video analysis follows changes to the cast or source clip before their old outputs are replaced', () => {
  const board = new Map()
  const get = id => board.get(id)
  function completed(id, tool, args, inputs = []) {
    const output = id + '-out'
    const op = { id, kind: 'op', tool, status: 'success', args, inputs, outputIds: [output], lastRun: [output] }
    board.set(output, { id: output, kind: opSpecFor(op).output })
    board.set(id, op)
    op.runSig = opSignature(op, get)
    return op
  }
  const cast = completed('cast', 'talent_pack', { talent_id: 'lead', max_views: 1 })
  const clip = completed('clip', 'generate_video', { duration: 10 })
  const analysis = completed('analysis', 'analyze_video', { duration: '10' }, [
    { port: 'video', fromOp: clip.id, elementId: clip.outputIds[0] },
    { port: 'refs', fromOp: cast.id, elementId: cast.outputIds[0] },
  ])
  assert.equal(needsRun(analysis, get), false)
  cast.args.talent_id = 'other'
  assert.equal(opSignature(analysis, get), analysis.runSig)
  assert.equal(needsRun(analysis, get), true)
  cast.args.talent_id = 'lead'
  assert.equal(needsRun(analysis, get), false)
  clip.args.duration = 6
  assert.equal(needsRun(analysis, get), true)
})

test('mask suggestions target the mask socket while ordinary images still use the base socket', () => {
  const op = (tool, args = {}) => ({ kind: 'op', tool, args, inputs: [] })
  const composite = op('composite')
  const source = op('transform_image', { operation: 'alpha_mask' })
  assert.equal(pickPort(composite, 'image', isMaskSource(source)).key, 'mask')
  assert.equal(pickPort(composite, 'image').key, 'base')
  assert.equal(pickPort(op('place_on_screen'), 'image', true).key, 'mask')
  assert.equal(isMaskSource(op('key_mask', { output: 'cutout' })), false)
  assert.equal(isMaskSource(op('mask_adjust')), true)
  assert.equal(isMaskSource(op('shape_mask')), true)
  assert.equal(portOutput(nodePreset('transform_image:luma_mask')), 'mask')
  assert.equal(nodePreset('place_on_screen:transparent').defaults.color, 'transparent')
  const combine = op('mask_combine')
  combine.inputs.push({ port: 'a', elementId: 'mask1' })
  assert.equal(pickPort(combine, 'image', true).key, 'b')
})

test('director previews live toggles before execution and disconnect leaves the original intact', async () => {
  const { directorPreview } = await server.ssrLoadModule('/src/lib/opNodes.ts')
  const preset = nodePreset('prompt_template:director')
  const note = { id: 'note', kind: 'op', tool: preset.tool, inputs: [], outputIds: ['stale'],
    args: { ...preset.defaults, light: ' 柔光 ', composition_off: true, mood: '安静' } }
  const get = id => ({ note, stale: { kind: 'text', text: '旧设置' } })[id]
  const image = { kind: 'op', tool: 'generate_image', args: { prompt: '山间的树' }, outputIds: [],
    inputs: [{ fromOp: 'note', elementId: '', port: 'prompt_in' }] }
  const noteText = '光线：柔光\n情绪：安静'
  assert.equal(directorPreview(note, get), noteText)
  assert.equal(buildOpRuns(note, get)[0].args.template, noteText)
  assert.equal(directorPreview(image, get), noteText + '\n山间的树')
  assert.equal(directorPreview({ ...image, args: { prompt: '山间的树，{1}' } }, get), '山间的树，' + noteText)
  assert.equal(directorPreview({ ...image, inputs: [] }, get), undefined)
  assert.equal(image.args.prompt, '山间的树')
  assert.equal(renderText({ ...note.args, mood_off: true, light_off: true }, ['上游']).text, '上游')
  assert.match(renderText({ text_mode: 'director' }, []).error, /便签/)
})

test('a story reference keeps its purpose when other links change, and new images require a purpose', async () => {
  const { connectInput, invalidatedArgs } = await server.ssrLoadModule('/src/lib/opNodes.ts')
  const preset = nodePreset('market:story_frames')
  const op = { tool: preset.tool, args: { ...preset.defaults, market_refs: ['model', 'primary'] },
    inputs: ['actor', 'prop'].map(elementId => ({ elementId, port: 'refs' })) }
  const inputs = op.inputs.slice(1)
  const args = invalidatedArgs(op, 'refs', inputs)
  assert.deepEqual(args.market_refs, ['primary'])
  const next = connectInput({ ...op, inputs, args }, { elementId: 'new', port: 'refs' }, true)
  const get = id => ({ id, kind: 'image', url: id + '.png' })
  assert.match(buildOpRuns({ ...op, ...next }, get)[0].error, /用途/)
  next.args.market_refs[1] = 'scene'
  assert.deepEqual(buildOpRuns({ ...op, ...next }, get)[0].refIds, ['prop', 'new'])
})

test('a free curve node can be batched, exported, reopened and evaluated at every shade', async () => {
  const { curveTable, curveX, curveArgs } = await server.ssrLoadModule('/src/lib/toneCurve.ts')
  assert.deepEqual(curveTable(curveX), Array.from({ length: 256 }, (_, i) => i))
  const points = [8, 45, 154, 210, 250]
  const table = curveTable(points)
  assert.deepEqual(curveX.map(x => table[x]), points)
  assert.equal(table[32], 27)
  assert.equal(table[224], 230)
  const preset = nodePreset('transform_image:curves')
  const op = { tool: preset.tool, args: curveArgs(points), inputs: ['a', 'b'].map(elementId => ({ elementId, port: 'image' })) }
  const runs = buildOpRuns(op, id => ({ kind: 'image', id }))
  assert.equal(preset.free, true)
  assert.deepEqual(runs.map(r => r.args.image), ['a', 'b'])
  assert.ok(runs.every(r => r.args.curve_mid === 154))
  const recipe = { id: 'test', name: '调色', category: '基础创作', inputs: [{ key: 'src', kind: 'image', label: '原图' }],
    nodes: [{ ref: 'tone', name: '曲线', tool: op.tool, dx: 0, dy: 0, args: op.args, links: [{ port: 'image', from: 'in:src' }] }] }
  const saved = parseRecipeJson(JSON.stringify({ format: 'creator.app', version: 1, app: recipe }))
  assert.deepEqual(saved.nodes[0].args, op.args)
  assert.equal(compileRecipe(saved).nodes[0].args.curve_white, 250)
})

test('a native panorama node preserves its horizontal FOV through recipe export and execution', async () => {
  const { cameraArgs, projectView } = await server.ssrLoadModule('/src/lib/panorama.ts')
  const preset = nodePreset('transform_image:panorama')
  assert.equal(preset.free, true)
  const args = cameraArgs({ yaw: -102, pitch: 27, fov: 57 }, '9:16')
  const op = { tool: preset.tool, args, inputs: [{ elementId: 'src', port: 'image' }] }
  const [run] = buildOpRuns(op, id => ({ kind: 'image', id }))
  assert.equal(run.args.image, 'src')
  for (const [k, v] of Object.entries(args)) assert.equal(run.args[k], v)
  const recipe = { id: 'test', name: '全景', category: '基础创作', inputs: [{ key: 'src', kind: 'image', label: '原图' }],
    nodes: [{ ref: 'camera', name: '全景', tool: op.tool, dx: 0, dy: 0, args, links: [{ port: 'image', from: 'in:src' }] }] }
  const saved = parseRecipeJson(JSON.stringify({ format: 'creator.app', version: 1, app: recipe }))
  assert.deepEqual(saved.nodes[0].args, args)
  const restored = compileRecipe(saved).nodes[0].args
  for (const [k, v] of Object.entries(args)) assert.equal(restored[k], v)
  // Same samples as TestPanoramaSeamAndPoles in the server implementation.
  const src = { width: 8, height: 4, data: new Uint8ClampedArray(128) }
  for (let y = 0; y < 4; y++) {
    for (let x = 0; x < 8; x++) src.data.set([x * x * 4, y * 60, 0, 255], 4 * (y * 8 + x))
  }
  const dst = { width: 1, height: 1, data: new Uint8ClampedArray(4) }
  for (const [yaw, pitch, r, g] of [[0, 0, 50, 90], [90, 0, 122, 90], [-90, 0, 10, 90], [180, 0, 98, 90], [-180, 0, 98, 90], [0, 90, 50, 0], [0, -90, 50, 180]]) {
    projectView(src, dst, { yaw, pitch, fov: 90 })
    assert.deepEqual([...dst.data], [r, g, 0, 255])
  }
})

test('story lenses are native editable controls and survive saving and recompiling', async () => {
  const { patchNodeArgs } = await server.ssrLoadModule('/src/lib/opNodes.ts')
  const preset = nodePreset('market:story_frames')
  const op = { tool: preset.tool, args: { ...preset.defaults, prompt: '夕阳' }, inputs: [] }
  assert.deepEqual(opSpecFor(op).params.slice(-2).map(p => [p.key, p.options.length]), [['focal_mm', 7], ['aperture', 7]])
  op.args = patchNodeArgs(op, { focal_mm: '35', aperture: '2.8' })
  assert.equal(op.args.prompt, '夕阳')
  const recipe = { id: 'test', name: '分镜', category: '基础创作', inputs: [],
    nodes: [{ ref: 'shot', name: '镜头', tool: op.tool, dx: 0, dy: 0, args: op.args, links: [] }] }
  const saved = parseRecipeJson(JSON.stringify({ format: 'creator.app', version: 1, app: recipe }))
  for (const args of [buildOpRuns(op, () => undefined)[0].args, compileRecipe(saved).nodes[0].args]) {
    assert.equal(args.aperture, '2.8')
    assert.equal(args.focal_mm, '35')
    assert.equal(args.market_app, 'story_frames')
  }
})

test('saved library presets recover their inspector, ports and compiler from native arguments', () => {
  const keys = NODE_LIBRARY.map(item => item.tool)
  assert.equal(new Set(keys).size, keys.length)
  for (const key of keys) {
    const preset = nodePreset(key)
    if (!preset) continue
    const op = { tool: preset.tool, args: structuredClone(preset.defaults), inputs: [] }
    const restored = opSpecFor(op)
    assert.equal(restored, preset, key)
    assert.equal(portOutput(restored, op.args), portOutput(preset), key)
    buildOpRuns(op, () => undefined)
    assert.deepEqual(op.args, preset.defaults, key + ' mutated saved arguments')
  }
})

test('the canvas and server compiler take skill support from the same declaration', async () => {
  const { promptKey } = await server.ssrLoadModule('/src/lib/opNodes.ts')
  const skill = { instructions: 'Shared direction' }
  for (const spec of OP_SPECS.filter(s => s.acceptsSkill)) {
    const args = structuredClone(spec.defaults)
    const op = { tool: spec.tool, args, inputs: [], skill }
    const [run] = buildOpRuns(op, () => undefined)
    const graph = compileRecipe({ inputs: [], nodes: [{ ...op, links: [], ref: 'test' }], skillSnapshot: skill })
    const [node] = graph.nodes
    assert.equal(node.skill, skill)
    assert.equal(node.text_key, promptKey(op.tool, args))
    assert.ok(run.args[node.text_key].includes(skill.instructions), op.tool)
  }
})
