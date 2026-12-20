import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createTestServer } from './testServer.mjs'

// Run from frontend with node --test tests/board.test.mjs. Use Vite's real aliases and TS transform.
const server = await createTestServer()
const { useBoardStore: board } = await server.ssrLoadModule('/src/stores/board.ts')
const { default: http } = await server.ssrLoadModule('/src/lib/http.ts')
const { openingViewport } = await server.ssrLoadModule('/src/lib/boardLayout.ts')
const { snapBox } = await server.ssrLoadModule('/src/lib/boardSnap.ts')
const state = board.getState
const frame = { id: 'frame', kind: 'frame', x: 0, y: 0, w: 100, h: 80, createdAt: 1 }
const response = (url) => url.endsWith('/canvas') ? { id: url, canvas_json: {} } : { name: url }

test('standalone text leaves room for the card without changing design or artboard bounds', async () => {
  const { isArtboardText, visibleNodeRect } = await server.ssrLoadModule('/src/components/studio/canvas/format.ts')
  const rect = { x: 10, y: 25, w: 70, h: 32 }
  const text = Object.freeze({ ...rect, id: 't', kind: 'text', tone: 'plain', text: '文字' })
  const card = { x: -8, y: -27, w: 106, h: 102 }
  assert.deepEqual(visibleNodeRect(text, []), card)
  assert.deepEqual(visibleNodeRect(text, [{ ...frame, memberIds: ['t'] }]), card)
  assert.deepEqual(visibleNodeRect(text, [{ ...frame, hidden: true }]), card)
  assert.equal(isArtboardText(text, [frame]), true)
  assert.deepEqual(visibleNodeRect(text, [frame]), rect)
  assert.deepEqual(visibleNodeRect({ ...text, tone: 'note' }, []), rect)
  assert.deepEqual(visibleNodeRect({ ...text, tone: 'card' }, []), rect)
})

test('late load cannot overwrite a newer project', async () => {
  const slow = Promise.withResolvers()
  http.get = async (url) => url === '/projects/A' ? slow.promise : response(url)
  const loadA = state().load('A')
  await state().load('B')
  slow.resolve({ name: 'A' })
  await loadA
  assert.equal(state().projectName, '/projects/B')
})

test('flush during save queues the latest snapshot and isolates the next session', async () => {
  http.get = async (url) => response(url)
  await state().load('A')
  const first = Promise.withResolvers()
  const sent = []
  http.post = async (url, body) => {
    sent.push([url, body.canvas_json.elements[0].x])
    if (sent.length === 1) await first.promise
  }
  state().addElements([frame])
  const save1 = state().save()
  state().updateElement(frame.id, { x: 42 })
  const save2 = state().save()
  assert.equal(sent.length, 1)
  await state().load('B')
  state().addElements([frame])
  first.resolve()
  await Promise.all([save1, save2])
  assert.deepEqual(sent, [['/projects/A/canvas/save', 0], ['/projects/A/canvas/save', 42]])
  assert.equal(state().dirty, true)
  assert.equal(state().projectId, 'B')
})

test('failed writes are retryable and failed loads cannot save an empty board', async () => {
  http.get = async (url) => response(url)
  await state().load('C')
  state().addElements([frame])
  http.post = async () => { throw new Error('offline') }
  await assert.rejects(state().save(), /offline/)
  assert.equal(state().dirty && state().saveFailed && !state().saving, true)
  let writes = 0
  http.post = async () => { writes++ }
  await state().save()
  assert.equal(state().saveFailed || state().dirty, false)
  http.get = async () => { throw new Error('offline') }
  await assert.rejects(state().load('D'), /offline/)
  state().addElements([frame])
  await state().save()
  assert.equal(writes, 1)
})

test('redo removes dangling selection', () => {
  state().reset()
  state().addElements([frame])
  state().removeElements([frame.id])
  state().undo()
  state().setSelection([frame.id])
  state().redo()
  assert.deepEqual(state().selectedIds, [])
})

test('viewport restores visible content and falls back to newest readable work', () => {
  const saved = { x: 30, y: 20, zoom: 1 }
  const recent = { ...frame, x: 5000, createdAt: 2 }
  assert.deepEqual(openingViewport([frame, recent], saved, 800, 600), saved)
  assert.deepEqual(openingViewport([recent], saved, 800, 600), { x: -4650, y: 260, zoom: 1 })
  assert.deepEqual(openingViewport([frame, recent], null, 800, 600), { x: -4650, y: 260, zoom: 1 })
})

test('unrecognized canvas data never becomes an editable empty board', async () => {
  http.get = async (url) => url.endsWith('/canvas')
    ? { id: 'old', canvas_json: { nodes: [frame] } }
    : response(url)
  await assert.rejects(state().load('old'), /画布格式/)
  assert.equal(state().projectId, null)
})

test('edge snaps use screen pixels, with the gap measured after alignment', () => {
  const target = { ...frame, x: 200, y: 4 }
  const { guides, dx, dy } = snapBox(frame, [target], 1)
  assert.deepEqual([dx, dy, guides.length, guides[0].gap], [0, 4, 1, 100])
  assert.equal(snapBox(frame, [target], 2).guides.length, 0)
  assert.equal(snapBox(frame, [{ ...target, y: 9 }], 0.5).dy, 9)
})

test('snap to center and choose the closer neighbor for spacing', () => {
  const neighbor = { ...frame, x: 170, y: 12, h: 60 }
  const { guides, dy } = snapBox(frame, [{ ...neighbor, x: 300 }, neighbor], 1)
  assert.equal(dy, 2)
  assert.deepEqual([guides[0].at, guides[0].gap], [42, 70])
  assert.deepEqual(snapBox(frame, [], 1), { dx: 0, dy: 0, guides: [] })
})

test('pan and zoom never dirty a read-only session', async () => {
  http.get = async (url) => response(url)
  await state().load('viewport')
  state().setViewport({ x: 20, y: 30, zoom: 0.8 })
  assert.equal(state().dirty, false)
  state().addElements([frame])
  state().setViewport({ x: 40, y: 50, zoom: 1 })
  assert.equal(state().dirty, true)
})

test('queued writes use the last acknowledged revision even after leaving', async () => {
  http.get = async (url) => ({ ...response(url), revision: 'v1' })
  await state().load('slow')
  const gate = Promise.withResolvers()
  const sent = []
  http.post = async (_, body) => {
    sent.push(body.base_revision)
    await gate.promise
    return { revision: 'v2' }
  }
  state().addElements([frame])
  const first = state().save()
  state().updateElement(frame.id, { x: 90 })
  const second = state().save()
  state().reset()
  gate.resolve()
  await Promise.all([first, second])
  assert.deepEqual(sent, ['v1', 'v2'])
})

test('conflict pauses writes and saving a copy never overwrites the original', async () => {
  http.get = async (url) => ({ ...response(url), revision: 'old' })
  await state().load('shared')
  const writes = []
  http.post = async (url) => {
    writes.push(url)
    if (url === '/projects/shared/canvas/save') throw new Error('canvas_conflict')
    if (url === '/projects') return { id: 'copy' }
  }
  state().addElements([frame])
  await assert.rejects(state().save(), /canvas_conflict/)
  assert.equal(state().dirty && state().conflict, true)
  await assert.rejects(state().save(), /另存/)
  assert.equal(await state().saveCopy(), 'copy')
  assert.deepEqual(writes, ['/projects/shared/canvas/save', '/projects', '/projects/copy/canvas/save'])
  assert.equal(state().dirty, false)
})

test('lost acknowledgement retries the identical document', async () => {
  http.get = async (url) => response(url)
  await state().load('retry')
  const sent = []
  http.post = async (_, body) => {
    sent.push(body.canvas_json)
    if (sent.length === 1) throw new Error('timeout')
  }
  state().addElements([frame])
  await assert.rejects(state().save(), /timeout/)
  await new Promise((resolve) => setTimeout(resolve, 5))
  await state().save()
  assert.deepEqual(sent[0], sent[1])
})

test('lost acknowledgement followed by edits reconciles the old revision first', async () => {
  http.get = async (url) => ({ ...response(url), revision: 'v1' })
  await state().load('replay')
  const sent = []
  http.post = async (_, body) => {
    sent.push(body)
    if (sent.length === 1) throw new Error('timeout')
    return { revision: 'v' + sent.length }
  }
  state().addElements([frame])
  await assert.rejects(state().save(), /timeout/)
  state().updateElement(frame.id, { x: 81 })
  await state().save()
  assert.deepEqual(sent.map((b) => b.base_revision), ['v1', 'v1', 'v2'])
  assert.deepEqual(sent[0], sent[1])
  assert.equal(sent[2].canvas_json.elements[0].x, 81)
  assert.equal(state().dirty, false)
})

test('private URLs are signed once before mounting, metadata does not autosave', async () => {
  const path = '/storage/private/talents/3/card.png'
  const oldWindow = globalThis.window
  globalThis.window = { location: { origin: 'https://artoday.app' } }
  try {
    const elements = [1, 2].map((n) => ({ ...frame, id: 'img' + n, kind: 'image', url: path }))
    http.get = async (url) => url.endsWith('/canvas')
      ? { id: 'canvas', canvas_json: { schema: 'creator.board', version: 1, elements } }
      : response(url)
    const calls = []
    http.post = async (url, body) => {
      calls.push([url, body.urls])
      return { urls: { [path]: path + '?sig=signed' } }
    }
    await state().load('private')
    assert.deepEqual(calls, [['/storage/sign', [path]]])
    assert.equal(state().elements[0].url, path + '?sig=signed')
    assert.equal(elements[0].url, path)
    state().updateElement('img1', { naturalW: 120 }, { derived: true })
    assert.equal(state().dirty, false)
  } finally { globalThis.window = oldWindow }
})

test('reopening an accepted canvas job follows events without resubmitting', async () => {
  const { followNodeJob } = await server.ssrLoadModule('/src/lib/nodeJobs.ts')
  const nodeJob = { id: 'job_123456789', opId: 'frame', msgId: 'message', calls: [{ id: 'tc_123456789' }] }
  const op = { ...frame, kind: 'op', tool: 'generate_image', args: {}, inputs: [], outputIds: [], status: 'running' }
  const elements = [{ ...op, nodeJob }, { ...op, id: 'legacy' }]
  http.get = async url => url.endsWith('/canvas')
    ? { id: 'canvas', canvas_json: { schema: 'creator.board', version: 1, elements } }
    : response(url)
  await state().load('reopened')
  assert.equal(state().get('frame').status, 'running')
  assert.equal(state().get('legacy').status, 'idle')
  const events = []
  let posts = 0
  http.post = async () => { posts++ }
  http.get = async (url, config) => {
    assert.equal(url, '/projects/reopened/node-jobs/job_123456789')
    assert.equal(config.params.after, 0)
    return { events: ['{"type":"TOOL_CALL_RESULT"}', '{"type":"RUN_FINISHED"}'] }
  }
  await followNodeJob('reopened', state().get('frame').nodeJob.id, undefined, new AbortController().signal,
    event => events.push(event.type), () => {})
  assert.equal(posts, 0)
  assert.deepEqual(events, ['TOOL_CALL_RESULT'])
})

test('generation slots connect immediately without becoming usable outputs', async () => {
  const { boardEdges } = await server.ssrLoadModule('/src/lib/boardEdges.ts')
  const input = { ...frame, kind: 'image', id: 'ref' }
  const op = { ...frame, kind: 'op', id: 'op', tool: 'generate_image', args: {}, status: 'running',
    inputs: [{ elementId: 'ref', port: 'ref' }], outputIds: [] }
  const slot = { ...frame, id: 'p1', kind: 'pending', opId: op.id, status: 'running' }
  const second = { ...slot, id: 'p2' }
  const upload = { ...slot, id: 'upload', opId: undefined }
  const failed = { ...slot, id: 'failed', status: 'error' }
  const edges = boardEdges([input, op, slot, second, upload, failed])
  assert.deepEqual(edges.map(e => [e.source, e.target]), [['ref', 'op'], ['op', 'p1'], ['op', 'p2']])
  assert.ok(edges.every(e => e.className.includes('edge-running')))
  assert.equal(edges[1].targetHandle, 'in')
  assert.deepEqual(op.outputIds, [])
  assert.deepEqual(boardEdges([slot]), [])
  const result = { ...input, id: 'final' }
  const finished = boardEdges([input, { ...op, status: 'success', outputIds: ['final'] }, result])
  assert.deepEqual(finished.map(e => e.target), ['op', 'final'])
  assert.ok(finished.every(e => !e.className.includes('edge-running')))
})

test('disconnecting a wire preserves layers and undoes as one change', async () => {
  const { boardEdges } = await server.ssrLoadModule('/src/lib/boardEdges.ts')
  const { studioActions } = await server.ssrLoadModule('/src/lib/studioActions.ts')
  const ref = { ...frame, id: 'ref', kind: 'image', url: '/input.webp' }
  const a = { ...ref, id: 'a' }
  const b = { ...ref, id: 'b' }
  const op = { ...frame, id: 'op', kind: 'op', tool: 'edit_image', status: 'success',
    inputs: [{ elementId: 'ref', port: 'image' }, { elementId: 'ref', port: 'refs' }],
    args: { keep_spec: 'old', lock_mask_url: '/old', instruction: 'edit' },
    outputIds: ['a', 'b'], lastRun: ['a', 'b'], pick: 'a' }
  const elements = [ref, op, a, b]
  board.setState({ elements, past: [], future: [], dirty: false })
  const edges = boardEdges(elements)
  const cut = ({ data }) => studioActions.disconnect(data.opId, data.link)
  cut(edges.find(e => e.targetHandle === 'in-image'))
  assert.deepEqual(state().get('op').inputs, [op.inputs[1]])
  assert.deepEqual(state().get('op').args, { instruction: 'edit' })
  assert.equal(state().dirty, true)
  state().undo()
  assert.deepEqual(state().elements, elements)
  cut(edges.find(e => e.target === 'a'))
  assert.equal(state().elements.length, 4)
  assert.deepEqual(state().get('op').lastRun, ['b'])
  assert.deepEqual(state().get('op').outputIds, ['b'])
  assert.equal(state().get('op').pick, undefined)
  assert.deepEqual(state().get('a'), a)
  state().undo()
  assert.deepEqual(state().elements, elements)
  state().redo()
  assert.deepEqual(state().get('op').outputIds, ['b'])
})

test('same-port slots, upstream wires, locked nodes and temporary outputs stay distinct', async () => {
  const { boardEdges } = await server.ssrLoadModule('/src/lib/boardEdges.ts')
  const { studioActions } = await server.ssrLoadModule('/src/lib/studioActions.ts')
  const source = { ...frame, id: 'src', kind: 'image' }
  const upstream = { ...frame, id: 'up', kind: 'op', tool: 'generate_image', inputs: [], outputIds: [], args: {} }
  const inputs = [{ elementId: 'src', port: 'refs', slot: 'a' }, { elementId: 'src', port: 'refs', slot: 'b' },
    { elementId: 'src', fromOp: 'up', port: 'refs' }]
  const op = { ...upstream, id: 'op', inputs, status: 'running' }
  const pending = { ...frame, id: 'pending', kind: 'pending', opId: op.id, status: 'running' }
  const elements = [source, upstream, op, pending]
  board.setState({ elements, past: [], future: [] })
  const edges = boardEdges(elements)
  assert.equal(new Set(edges.map(e => e.id)).size, 4)
  assert.equal(edges.find(e => e.target === 'pending').data, undefined)
  studioActions.disconnect('op', edges[1].data.link)
  studioActions.disconnect('op', edges[2].data.link)
  assert.deepEqual(state().get('op').inputs, [inputs[0]])
  state().updateElement('op', { locked: true })
  assert.ok(boardEdges(state().elements).every(e => !e.data))
  studioActions.disconnect('op', inputs[0])
  assert.deepEqual(state().get('op').inputs, [inputs[0]])
})

test('locking and hiding a group or frame cascades to all descendants and clears selection', async () => {
  const { frameOwnerMap, effectiveLocked, effectiveHidden, visibleElements } = await server.ssrLoadModule('/src/lib/layers.ts')
  const { boardEdges } = await server.ssrLoadModule('/src/lib/boardEdges.ts')
  const { studioActions } = await server.ssrLoadModule('/src/lib/studioActions.ts')

  const imgA = { id: 'a', kind: 'image', url: '/a.png', x: 100, y: 100, w: 200, h: 200, createdAt: 1 }
  const imgB = { id: 'b', kind: 'image', url: '/b.png', x: 340, y: 100, w: 200, h: 200, createdAt: 2, hidden: true }
  const op = { id: 'op1', kind: 'op', tool: 'edit_image', x: 120, y: 340, w: 200, h: 120, args: {}, inputs: [{ elementId: 'a', port: 'image' }], outputIds: [], status: 'idle', createdAt: 3 }
  const grp = { id: 'g1', kind: 'frame', title: '编组 1', memberIds: ['a', 'b', 'op1'], x: 84, y: 84, w: 472, h: 392, createdAt: 4 }
  const artChild = { id: 'c', kind: 'image', url: '/c.png', x: 720, y: 120, w: 100, h: 100, createdAt: 5 }
  const art = { id: 'f1', kind: 'frame', title: '画板 1', x: 700, y: 100, w: 300, h: 300, createdAt: 6 }
  const free = { id: 'free', kind: 'image', url: '/f.png', x: 1200, y: 100, w: 100, h: 100, createdAt: 7 }

  board.setState({ elements: [imgA, imgB, op, grp, artChild, art, free], selectedIds: ['a', 'g1', 'free'], past: [], future: [] })

  // Lock group: cascades effectiveLocked to all members, deselects group & members, blocks disconnect & ungroup
  studioActions.toggleLock(['g1'])
  let owners = frameOwnerMap(state().elements)
  assert.equal(effectiveLocked(state().get('g1'), owners), true)
  assert.equal(effectiveLocked(state().get('a'), owners), true)
  assert.equal(effectiveLocked(state().get('op1'), owners), true)
  assert.equal(effectiveLocked(state().get('free'), owners), false)
  assert.deepEqual(state().selectedIds, ['free'])
  assert.ok(boardEdges(visibleElements(state().elements)).every((e) => !e.data))
  studioActions.disconnect('op1', op.inputs[0])
  assert.equal(state().get('op1').inputs.length, 1)
  studioActions.ungroup(['g1'])
  assert.ok(state().get('g1'), 'locked group cannot be ungrouped')

  // Unlock group: restores unlocked members cleanly
  studioActions.toggleLock(['g1'])
  owners = frameOwnerMap(state().elements)
  assert.equal(effectiveLocked(state().get('a'), owners), false)
  assert.equal(effectiveLocked(state().get('op1'), owners), false)

  // Hide group: hides group and all members from visibleElements, deselects members
  state().setSelection(['a', 'free'])
  studioActions.toggleHidden(['g1'])
  owners = frameOwnerMap(state().elements)
  assert.equal(effectiveHidden(state().get('g1'), owners), true)
  assert.equal(effectiveHidden(state().get('a'), owners), true)
  assert.equal(effectiveHidden(state().get('op1'), owners), true)
  const visIds = visibleElements(state().elements, owners).map((e) => e.id)
  assert.deepEqual(visIds, ['c', 'f1', 'free'])
  assert.deepEqual(state().selectedIds, ['free'])

  // Unhide group: reveals 'a' & 'op1' while preserving 'b' own hidden state
  studioActions.toggleHidden(['g1'])
  owners = frameOwnerMap(state().elements)
  assert.equal(effectiveHidden(state().get('a'), owners), false)
  assert.equal(effectiveHidden(state().get('b'), owners), true)

  // Artboard (frame without memberIds) lock & hide also cascades via geometric containment
  studioActions.toggleLock(['f1'])
  studioActions.toggleHidden(['f1'])
  owners = frameOwnerMap(state().elements)
  assert.equal(effectiveLocked(state().get('c'), owners), true)
  assert.equal(effectiveHidden(state().get('c'), owners), true)
  assert.ok(!visibleElements(state().elements, owners).some((e) => e.id === 'c'))
})

test('layer editor saves a native stack next to the source and edits it atomically', async t => {
  const saveSoon = state().saveSoon
  let saves = 0
  board.setState({ saveSoon: () => { saves++ } })
  t.after(() => board.setState({ saveSoon }))
  const { openLayerDocument, textLayer, resizeLayer, layerRegion } = await server.ssrLoadModule('/src/lib/layerStack.ts')
  const { layerFilter } = await server.ssrLoadModule('/src/lib/layers.ts')
  const source = { id: 'tin', kind: 'image', label: '图1', url: '/storage/tin.png', x: 20, y: 15, w: 520, h: 347,
    naturalW: 1200, naturalH: 800, createdAt: 1 }
  state().reset()
  board.setState({ elements: [source], seq: { image: 1, video: 0, text: 0 } })
  const open = id => openLayerDocument([id], state().elements, state().newId)
  const doc = open(source.id)
  assert.deepEqual(doc.frame.pixelSize, { w: 1200, h: 800 })
  assert.notEqual(doc.layers[0].id, source.id)
  const text = textLayer(doc.frame, 'ink', 'HELLO')
  const half = resizeLayer(text, text.w / 2)
  assert.equal(half.style.fontSize, text.style.fontSize / 2)
  assert.deepEqual(layerRegion(source, { x: 54, y: 43 }, { x: 0, y: 0 }), { x: 20, y: 15, w: 34, h: 28 })
  const frameId = state().saveLayerStack(doc, [...doc.layers, half])
  const saved = state().get(frameId)
  assert.ok(saved.x > source.x + source.w)
  assert.equal(state().get(source.id), source)
  assert.deepEqual(saved.memberIds, [doc.layers[0].id, 'ink'])
  assert.equal(state().get('ink').label, '文本1')
  const loaded = open('ink')
  assert.equal(loaded.frame.id, frameId)
  // A second artboard under the stack must not take ownership of its layers.
  const under = { ...saved, id: 'under', memberIds: undefined, layerStack: undefined }
  assert.equal(openLayerDocument([under.id], [under, ...state().elements], state().newId), null)
  const input = { id: 'other', kind: 'op', tool: 'edit_image', inputs: [{ elementId: 'ink', port: 'instruction' }], args: {}, outputIds: [] }
  state().addElements([input])
  const img = { ...loaded.layers[0], opacity: .4, adjustments: { saturation: 0 } }
  assert.equal(layerFilter(img), 'brightness(100%) contrast(100%) saturate(0%)')
  assert.equal(state().saveLayerStack(loaded, [img]), frameId)
  assert.equal(state().get('ink'), undefined)
  assert.deepEqual(state().get(input.id).inputs, [])
  assert.equal(state().get(img.id).opacity, .4)
  assert.equal(state().saveLayerStack(loaded, [img]), null)
  assert.equal(saves, 2)
  state().undo()
  assert.equal(state().get('ink').text, 'HELLO')
  assert.equal(state().get(input.id).inputs.length, 1)
  state().redo()
  assert.equal(state().get('ink'), undefined)
  state().reset()
})

test('legacy episode reopens as one film, saves with the board and detaches on duplicate', async () => {
  const { newEpisode } = await server.ssrLoadModule('/src/lib/episode.ts')
  const { snapshot } = await server.ssrLoadModule('/src/stores/board.ts')
  const { captureSelection, cloneSelection } = await server.ssrLoadModule('/src/lib/boardClipboard.ts')
  const { boardEdges } = await server.ssrLoadModule('/src/lib/boardEdges.ts')
  const plan = newEpisode('zh')
  plan.scenes = plan.scenes.slice(0, 1)
  Object.assign(plan.scenes[0], { nodes: ['concat'], approved: ['proof'], scriptDraft: 'keep me' })
  plan.cast[0].image = 'portrait'
  let doc = { schema: 'creator.board', version: 1, elements: [
    { ...frame, id: 'portrait', kind: 'image', url: '/storage/actor.jpg' },
    { ...frame, id: 'concat', kind: 'op', tool: 'concat_video', inputs: [], outputIds: [], args: {} },
  ], episode: plan }
  http.get = async url => url.endsWith('/canvas') ? { id: 'legacy', canvas_json: structuredClone(doc) } : { name: 'film' }
  await state().load('movie')
  const first = state().elements.find(el => el.kind === 'film')
  assert.ok(first)
  await state().load('movie')
  assert.deepEqual(state().get(first.id).plan, plan)
  doc = JSON.parse(JSON.stringify(snapshot(state())))
  assert.equal(doc.episode, undefined)
  await state().load('movie')
  assert.equal(state().elements.filter(el => el.kind === 'film').length, 1)
  assert.deepEqual(boardEdges(state().elements).filter(e => e.target === first.id).map(e => e.source).sort(), ['concat', 'portrait'])
  const [copy] = cloneSelection(captureSelection(state().elements, [first.id]), { x: 0, y: 400 })
  assert.deepEqual(state().get(copy).plan.scenes[0].nodes, [])
  assert.deepEqual(state().get(copy).plan.scenes[0].approved, [])
  assert.equal(state().get(copy).plan.scenes[0].scriptDraft, 'keep me')
  assert.deepEqual(state().get(first.id).plan, plan)
  state().undo()
  assert.equal(state().get(copy), undefined)
  state().redo()
  assert.equal(state().get(copy).kind, 'film')
  doc.elements.find(e => e.kind === 'film').plan.scenes = []
  await assert.rejects(state().load('movie'), /无法识别画布格式/)
  state().reset()
})

test('optimistic blob upload previews hand off cleanly and never persist to canvas_json', async () => {
  const { snapshot } = await server.ssrLoadModule('/src/stores/board.ts')
  const {
    peekUploadPreview,
    registerUploadPreview,
    releaseUploadPreview,
    registerUploadTask,
    retryUploadTask,
  } = await server.ssrLoadModule('/src/lib/uploadPreview.ts')

  const revoked = []
  const origRevoke = URL.revokeObjectURL
  URL.revokeObjectURL = (u) => { revoked.push(u) }
  try {
    state().reset()
    let retried = 0
    const pending = {
      id: 'up1',
      kind: 'pending',
      mediaKind: 'image',
      taskId: 'upload',
      previewUrl: 'blob:https://artoday.app/local-1',
      status: 'running',
      title: '上传中',
      name: 'IMG_6866.PNG',
      statusText: 'IMG_6866.PNG',
      progress: 42,
      x: 10,
      y: 20,
      w: 300,
      h: 400,
      createdAt: 1,
    }
    state().addElements([pending])
    assert.equal(snapshot(state()).elements.length, 0)
    assert.equal(JSON.stringify(snapshot(state())).includes('blob:'), false)

    registerUploadTask('up1', () => { retried++ })
    assert.equal(retryUploadTask('up1'), true)
    assert.equal(retried, 1)

    const cdnUrl = 'https://cdn.example.com/assets/creator/storage/uploads/2026/12/14/demo.png'
    registerUploadPreview(cdnUrl, pending.previewUrl)
    assert.equal(peekUploadPreview(cdnUrl), pending.previewUrl)
    releaseUploadPreview(cdnUrl)
    assert.equal(peekUploadPreview(cdnUrl), undefined)
    assert.deepEqual(revoked, [pending.previewUrl])

    // Removing a failed upload pending element revokes its previewUrl and clears its retry hook
    const failed = { ...pending, id: 'up2', previewUrl: 'blob:https://artoday.app/local-2', status: 'error' }
    state().addElements([failed])
    registerUploadTask('up2', () => { retried++ })
    state().removeElements(['up2'])
    assert.equal(retryUploadTask('up2'), false)
    assert.ok(revoked.includes('blob:https://artoday.app/local-2'))
  } finally {
    URL.revokeObjectURL = origRevoke
    state().reset()
  }
})
