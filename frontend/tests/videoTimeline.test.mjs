import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFile } from 'node:fs/promises'
import { createTestServer } from './testServer.mjs'

const server = await createTestServer()
const load = name => server.ssrLoadModule('/src/lib/' + name + '.ts')
const { newUgc, ugcRecipe, readUgcLines, ugcTimeline } = await load('ugcVideo')
const { videoPresets } = await load('videoRecipe')
const { arrangeTimeline, timelineSources, pictureAt, pictureStyle, fadeAt, scheduleFade } = await load('timeline')
const { readTimeline, canApprove, foldedBranches, patchEdit, updateTrack, splitInput, duplicateTimelineInput,
  expandTimelineBatch, expandTimelinePreview, replaceTimelineSource } = await load('videoGraph')
const { filmSrt, paintCaption, paintLayers } = await load('film/layers')
const { cameraAt } = await load('film/camera')
const { opSignature, OP_BY_TOOL, needsRun, buildOpRuns } = await load('opNodes')
const { recipeConnectionError, recipeFromOps } = await load('recipes')
const plain = s => s

function graph() {
  const draft = {
    ...newUgc(), product: 'Cup', demo: 'Open lid', lines: ['Hook?', 'Demo.', 'Notes.', 'Wrap.'],
    insert: true, seconds: 6, ratio: '16:9',
  }
  const recipe = ugcRecipe(draft, true, plain)
  const map = new Map(['product', 'presenter'].map(id => [id, { id, kind: 'image' }]))
  const get = id => map.get(id)
  for (const n of recipe.nodes) {
    const out = n.ref + '-out'
    const op = { ...n, kind: 'op', id: n.ref, x: n.dx, y: n.dy, status: 'success', outputIds: [out], lastRun: [out],
      inputs: n.links.map(({ from, ...link }) => ({ ...link, ...(
        from.startsWith('in:') ? { elementId: from.slice(3) } : { elementId: '', fromOp: from.slice(3) }
      ) })),
    }
    map.set(out, { id: out, kind: OP_BY_TOOL[op.tool].output, duration: op.tool === 'concat_video' ? 24 : 6 })
    map.set(op.id, op)
    op.runSig = opSignature(op, get)
  }
  const final = get('final')
  const read = () => readTimeline(final, get)
  return { final, map, read, get }
}

test('UGC supports variable length, isolated dialogue, a shared anchor and a timed insert', () => {
  for (const n of [2, 4, 12]) {
    const lines = Array.from({ length: n }, (_, i) => 'Line ' + (i + 1))
    assert.deepEqual(readUgcLines(lines.map((v, i) => (i + 1) + '. ' + v).join('\n'), n), lines)
  }
  const { final, get, read } = graph()
  const g = read()
  assert.equal(g.error, '')
  assert.equal(g.jobs.length, 0)
  assert.equal(g.plan.duration, 24)
  assert.equal(g.plan.inserts[0].at, 7.5)
  assert.equal(g.plan.inserts[0].length, 3)
  assert.equal(g.main.length, 4)
  for (const [i, row] of g.main.entries()) {
    assert.equal(row.clip.args.aspect_ratio, '16:9')
    assert.equal(row.clip.args.prompt.split('\n').at(-1), final.ugc.lines[i])
    if (i) assert.equal(row.frame.inputs[1].fromOp, 'frame0')
  }
  assert.equal(ugcTimeline(final, get).length, 5)
})

test('edit a single frame without paying again for unaffected branches or accepting an old approval', () => {
  const { final, get, read } = graph()
  const clip = get('clip2')
  assert.equal(canApprove(clip, clip, get, 'frame2-out'), true)
  assert.equal(canApprove(clip, clip, get, 'frame1-out'), false)
  get('frame2').args.prompt += ' closer'
  assert.equal(canApprove(clip, clip, get, 'frame2-out'), false)
  assert.equal(needsRun(final, get), true)
  assert.equal(needsRun(clip, get), true)
  assert.equal(needsRun(get('clip3'), get), false)
  assert.deepEqual([...read().dirty].sort(), ['clip2', 'final', 'frame2'])
  assert.deepEqual(read().jobs.map(n => n.id), ['frame2'])
})

test('edits and subtitles belong to individual connections even if both sides use one video', () => {
  const { final, get, read } = graph()
  const [left, right] = splitInput(patchEdit(final.inputs[1], { rate: 2, trimIn: 1, trimOut: 1 }), 6, 1)
  assert.equal(left.edit.trimOut, 3)
  assert.equal(right.edit.trimIn, 3)
  right.subtitle = 'new caption'
  final.inputs.splice(1, 1, left, right)
  final.inputs.at(-1).edit = { at: 1, length: 2 }
  const g = read()
  assert.deepEqual([...g.dirty], ['final'])
  assert.equal(g.plan.duration, 20)
  const args = buildOpRuns(final, get)[0].args
  assert.deepEqual(args.clips, ['clip0-out', 'clip1-out', 'clip1-out', 'clip2-out', 'clip3-out'])
  const track = timelineSources(final.inputs, link => [get(link.fromOp).outputIds[0]])
  assert.equal(track.main[1].subtitle, 'Demo.')
  assert.equal(track.main[2].subtitle, 'new caption')
  const recipe = recipeFromOps([...g.ops].reverse(), get, 'Saved')
  assert.equal(recipeConnectionError(recipe), undefined)
  assert.equal(recipe.nodes.at(-1).links[2].edit.trimIn, 3)
  assert.equal(recipe.nodes.at(-1).links[2].subtitle, 'new caption')
  assert.equal(recipe.inputs.length, 2)
  assert.deepEqual(recipe.inputs.map(i => i.label).sort(), ['商品原图', '出镜人参考图'].sort())
})

test('main audio, overlays across a cut, fades and out-of-range edits', () => {
  const main = [{ duration: 5, edit: { trimOut: 2, fade: 4 } }, { duration: 6, edit: { rate: 2 } }]
  const overlay = { duration: 4, edit: { at: 2, length: 2 } }
  const plan = arrangeTimeline(main, [overlay], { duration: 9, edit: { at: 1, gain: 0.6 } })
  assert.equal(plan.duration, 6)
  assert.equal(plan.main[0].fade, 1.5)
  assert.equal(plan.inserts[0].gain, 0)
  assert.equal(plan.sound.gain, 0.6)
  assert.equal(plan.sound.length, 5)
  assert.deepEqual(pictureAt(plan, 3.5), { index: 1, overlay: 0, elapsed: 0.5, position: 1.5, rate: 1 })
  assert.equal(pictureAt(plan, 2).index, 0)
  assert.equal(pictureAt(plan, 4).overlay, -1)
  assert.equal(pictureAt(plan, 5).position, 4)
  assert.equal(pictureAt(plan, plan.duration).index, 1)
  assert.equal(pictureStyle('mono', plan.main[0], 0.75).opacity, 0.5)
  assert.throws(() => arrangeTimeline(main, [overlay, overlay]), /重叠/)
  assert.throws(() => arrangeTimeline(main, [{ duration: 6, edit: { at: 5, length: 2 } }]), /超出/)
  assert.throws(() => arrangeTimeline([{ duration: 1, edit: { rate: 0 } }]))
  assert.throws(() => arrangeTimeline([{ duration: 1, edit: { trimIn: 1 } }]))
  assert.throws(() => timelineSources([{ port: 'clips' }], () => []))
})

test('a legacy insert keeps its position after reorder, and explicit removal clears the required port', () => {
  const { final, get, read } = graph()
  delete final.inputs.at(-1).edit
  const prev = read()
  const { inputs } = updateTrack(final, [...final.inputs].reverse(), prev)
  assert.equal(inputs[0].edit.at, 7.5)
  assert.equal(inputs[0].edit.trimIn, 1.5)
  Object.assign(final, updateTrack(final, inputs.slice(1)))
  assert.ok(!final.args.ugc_cutaway)
  assert.equal(ugcTimeline(final, get).length, 4)
  final.inputs[1] = { port: 'clips', elementId: 'clip2-out', subtitle: '' }
  assert.equal(read().main[1].video.id, 'clip2-out')
})

test('folded sequences keep shared dependencies, source images and the root visible', () => {
  const { final, get, map } = graph()
  final.collapsed = true
  const hidden = () => foldedBranches([...map.values()]).get(final.id)
  assert.equal(hidden().size, 20)
  assert.equal(hidden().has('product'), false)
  assert.equal(hidden().has('final'), false)
  map.set('external', { ...get('clip1'), id: 'external' })
  assert.equal(hidden().has('frame1'), false)
  assert.equal(hidden().has('frame0'), false)
  assert.equal(hidden().has('frame2'), true)
  get('frame2').locked = true
  assert.equal(hidden().has('frame2'), false)
})

test('parent sequences cannot implicitly approve a nested UGC video', () => {
  const { final, get } = graph()
  const parent = { ...final, id: 'outer', args: {}, ugc: undefined, inputs: [{ fromOp: final.id, elementId: '', port: 'clips' }] }
  get('clip2').args.prompt += ' amended'
  assert.equal(readTimeline(parent, get).nested, final)
  assert.equal(readTimeline(parent, get).plan.duration, 24)
})

test('video presets compile to editable native nodes with translated labels', async () => {
  const labels = new Set()
  const presets = videoPresets(s => { labels.add(s); return s })
  assert.equal(presets.length, 3)
  for (const p of presets) {
    assert.equal(recipeConnectionError(p), undefined)
    assert.equal(p.nodes.length, 7)
    assert.equal(p.nodes.at(-1).tool, 'concat_video')
    assert.equal(p.nodes.at(-1).links.length, 3)
  }
  // Runway keyframes take the person first and an optional garment second. The person can come from the library.
  const lookbook = presets.find(p => p.id === 'lookbook')
  assert.deepEqual(lookbook.inputs.map(i => [i.key, !!i.person, !!i.optional]), [['source', true, false], ['outfit', false, true]])
  for (const frame of lookbook.nodes.filter(n => n.tool === 'generate_image')) {
    assert.deepEqual(frame.links.filter(l => l.from.startsWith('in:')).map(l => l.from), ['in:source', 'in:outfit'])
    assert.match(frame.args.prompt, /second reference image is given, it is the garment/)
  }
  assert.ok(presets.filter(p => p.id !== 'lookbook').every(p => p.inputs.length === 1))
  for (const name of ['VideoTimeline', 'VideoInspector', 'VideoStudio', 'VideoRehearsal']) {
    const src = await readFile('src/components/studio/' + name + '.tsx', 'utf8')
    for (const match of src.matchAll(/\bt\('([^']*[\u4e00-\u9fa5][^']*)'\)/g)) labels.add(match[1])
  }
  for (const locale of ['en', 'ja', 'ko', 'fr', 'de', 'es']) {
    const messages = (await server.ssrLoadModule('/src/i18n/locales/' + locale + '.ts')).default
    for (const label of labels) assert.ok(messages[label], locale + ' missing ' + label)
  }
})

test('app discovery and canvas share video editors and preset IDs without launching jobs', async () => {
  const { videoEntries, matchVideos } = await server.ssrLoadModule('/src/components/video/entries.ts')
  const { appGroups, videoCategory } = await load('market')
  assert.ok(appGroups.includes(videoCategory))
  const entries = videoEntries(plain)
  const ids = rows => rows.map(r => r.id)
  assert.deepEqual(ids(entries), ids(videoEntries(plain, true)))
  assert.equal(new Set(ids(entries)).size, 10)
  assert.deepEqual(ids(matchVideos(entries, '分镜 短剧', videoCategory)), ['drama'])
  assert.deepEqual(ids(matchVideos(entries, '', videoCategory, ['video:episode', 'text_image'])), ['episode'])
  assert.deepEqual(ids(matchVideos(entries, 'production', 'Video production')), ids(entries))
  assert.deepEqual(ids(entries.filter(r => r.recipe)), ids(videoPresets(plain)))
})

test('playhead cuts honor absolute source trims, speed and minimum output frames', () => {
  const input = { port: 'clips', elementId: 'take', edit: { trimIn: 2, rate: 4, sourceEnd: 10 } }
  const [left, right] = splitInput(input, 12, 0.75)
  assert.equal(left.edit.sourceEnd, 5)
  assert.equal(right.edit.trimIn, 5)
  assert.equal(right.edit.sourceEnd, 10)
  const plan = arrangeTimeline([left, right].map(link => ({ duration: 12, edit: link.edit })))
  assert.equal(plan.duration, 2)
  assert.equal(plan.main[1].at, 0.75)
  for (const offset of [NaN, 0, 0.03, 1.97, 2]) assert.throws(() => splitInput(input, 12, offset))
})

test('batch preview uses the export order, per-take timing, selected single take and original row indices', () => {
  const { final, map, get, read } = graph()
  const clip = get('clip0')
  map.set('other', { kind: 'video', id: 'other', duration: 8 })
  clip.outputIds.push('other')
  clip.lastRun = [...clip.outputIds]
  clip.pick = 'other'
  final.args = {}
  final.inputs = [
    { elementId: '', fromOp: clip.id, port: 'clips', edit: { rate: 2, trimOut: 1, trimIn: 1 } },
    { elementId: 'clip1-out', port: 'cutaway' },
    { elementId: '', fromOp: clip.id, port: 'clips', subtitle: '' },
  ]
  const grouped = read()
  assert.equal(grouped.error, '')
  assert.equal(grouped.plan.duration, 13)
  assert.equal(grouped.main[0].video.id, 'clip0-out')
  assert.equal(grouped.main[1].video.id, 'other')
  const expanded = expandTimelinePreview(grouped, get)
  assert.deepEqual(expanded.main.map(r => r.video.id), buildOpRuns(final, get)[0].args.clips)
  assert.deepEqual(expanded.main.map(r => r.index), [0, 0, 2])
  assert.deepEqual(expanded.plan.main.map(r => r.length), [2, 3, 8])
  assert.equal(expanded.plan.inserts, grouped.plan.inserts)
  assert.equal(expanded.plan.inserts[0].at, 2.75)
  assert.equal(expandTimelinePreview(expanded, get), expanded)
  const [first, second] = expandTimelineBatch(grouped.main[0])
  first.edit.rate = 1
  assert.equal(second.edit.rate, 2)
  assert.equal(final.inputs[0].edit.rate, 2)
  assert.equal(first.fromOp, undefined)
  assert.equal(grouped.main.length, 2)
  final.inputs.push(...[1, 2].map(() => ({ elementId: 'other', port: 'cutaway', edit: { at: 1, length: 2 } })))
  const broken = read()
  assert.match(broken.error, /重叠/)
  assert.equal(expandTimelinePreview(broken, get), broken)
})

test('duplicate inserts use a free interval and preserve the original trim, speed and overlay index', () => {
  const { final, read } = graph()
  const g = read()
  const copy = duplicateTimelineInput(g, g.inserts[0])
  assert.equal(copy.edit.at, 10.5)
  assert.equal(copy.edit.trimIn, 1.5)
  const duplicate = duplicateTimelineInput(g, g.main[0])
  assert.notEqual(duplicate, g.main[0].link)
  assert.deepEqual(duplicate, g.main[0].link)
  Object.assign(final, updateTrack(final, [copy, ...final.inputs], g))
  const { plan } = read()
  assert.equal(pictureAt(plan, 7.5).overlay, 1)
  assert.equal(pictureAt(plan, 10.5).overlay, 0)
  assert.equal(pictureAt(plan, 13.5).overlay, -1)
  final.inputs = [final.inputs[1], { ...copy, edit: { at: 0, length: 6 } }]
  const full = read()
  assert.equal(duplicateTimelineInput(full, full.inserts[0]), undefined)
  const auto = arrangeTimeline([{ duration: 6 }], [{ duration: 2 }, { duration: 2, edit: { at: .5, length: 2 } }])
  assert.equal(auto.inserts[0].length, 3)
  assert.equal(auto.inserts[0].at, 2.5)
  for (const seconds of [34.8, .8]) {
    const [detail] = arrangeTimeline([{ duration: 5 }], [{ duration: seconds }]).inserts
    assert.equal(detail.rate, 1)
    assert.equal(detail.length, Math.min(2.5, seconds))
    assert.equal(detail.from + detail.length / 2, seconds / 2)
    assert.equal(detail.at + detail.length / 2, 2.5)
  }
})

test('source replacement removes invalid cuts and stale word timing but keeps compatible edits and captions', () => {
  const { final, get, read, map } = graph()
  const layer = { text: 'A', from: 0, to: .2 }
  final.inputs[0].edit = { trimIn: 3, sourceEnd: 5, look: 'warm', spokenWords: [{ text: 'A', start: 3, end: 4 }], layers: [layer] }
  map.set('short', { id: 'short', kind: 'video', duration: 1 })
  const row = read().main[0]
  const shorter = replaceTimelineSource(row, { elementId: 'short', port: 'replace' }, get)
  assert.deepEqual(shorter.edit, { look: 'warm', layers: [layer] })
  assert.equal(shorter.port, 'clips')
  assert.equal(shorter.subtitle, final.inputs[0].subtitle)
  assert.equal(shorter.fromOp, undefined)
  const full = replaceTimelineSource(row, { fromOp: 'clip1', elementId: '', port: 'replace' }, get)
  assert.deepEqual(full.edit, { ...shorter.edit, trimIn: 3, sourceEnd: 5 })
  final.inputs[0] = { elementId: 'product', port: 'clips' }
  assert.match(read().error, /失效/)
  final.inputs = [shorter, ...[1, 2].map(() => ({ elementId: 'short', port: 'soundtrack' }))]
  assert.match(read().error, /失效/)
})

test('a timed split at speed assigns a straddling word once and preserves source-based SRT timing', () => {
  const spokenWords = [{ text: 'One', start: 1, end: 1.5 }, { text: 'Two', start: 2.8, end: 3.1 },
    { text: 'Three', start: 3.5, end: 4.9 }]
  const input = { elementId: 'take', port: 'clips', subtitle: 'One Two Three', edit: { spokenWords, trimIn: 1, rate: 2 } }
  const parts = splitInput(input, 5, 1)
  assert.deepEqual(parts.map(p => p.subtitle), ['One Two', 'Three'])
  assert.deepEqual(parts.flatMap(p => p.edit.spokenWords), spokenWords)
  const plan = arrangeTimeline(parts.map(p => ({ duration: 5, edit: p.edit })))
  const srt = filmSrt(plan.main, parts.map(p => p.subtitle), parts.map(p => p.edit))
  assert.equal(srt.match(/Two/g).length, 1)
  assert.match(srt, /00:00:01,250 --> 00:00:01,950\nThree/)
  assert.deepEqual(splitInput({ ...input, subtitle: 'Manual' }, 5, 1).map(p => p.subtitle), ['Manual', 'Manual'])
  assert.equal(splitInput({ port: 'clips', elementId: 'take' }, .35, .3).length, 2)
})

test('camera motion, layer exit and label colors remain continuous across splits', () => {
  const camera = { moves: [{ from: 0, to: 12, scale: [1, 2] }] }
  assert.equal(cameraAt(camera, .2, 1, 30).scale, 1.5)
  const layer = { text: 'Test', from: 0, to: 1, style: 'label', color: '#111122',
    size: 4, motion: 'still', exit: 'fade', x: 50, y: 50 }
  for (const spec of [camera, { zoom: -.1, pan: [.2, -.1] }]) {
    const input = { port: 'clips', elementId: 'x', edit: { layers: [layer], camera: spec } }
    const [a, b] = splitInput(input, 1, .25)
    assert.deepEqual(cameraAt(a.edit.camera, .2, .25, 30), cameraAt(spec, .2, 1, 30))
    assert.deepEqual(cameraAt(b.edit.camera, .1, .75, 30), cameraAt(spec, .35, 1, 30))
    const colors = []
    const ctx = { canvas: { width: 720, height: 1280 }, save() {}, restore() {}, translate() {}, rect() {}, beginPath() {},
      fill() { colors.push(this.fillStyle) }, fillText() { colors.push(this.fillStyle) }, measureText: () => ({ width: 80 }) }
    paintLayers(ctx, a.edit.layers, .23)
    assert.equal(ctx.globalAlpha, 1)
    assert.deepEqual(colors, ['#111122', '#fff'])
    paintLayers(ctx, b.edit.layers, .73)
    assert.ok(ctx.globalAlpha < 1)
  }
})

test('keyframes crossing a 24fps cut retain easing and resolve to editable local frame numbers', () => {
  const spec = { moves: [
    { from: 0, to: 12, scale: [1, 2], shift: [[0, 0], [.2, -.1]], focus: [.3, .4], ease: 'in-out' },
    { from: 18, to: 36, scale: [1.3, 1], ease: 'out' },
  ] }
  const input = { port: 'clips', elementId: 'video', edit: { camera: spec } }
  for (const cut of [4, 6, 12, 15, 18, 20, 32, 36, 43]) {
    const [a, b] = splitInput(input, 2, cut / 24, 24)
    assert.ok(a.edit.camera.moves.every(m => m.to <= cut && m.from >= 0))
    assert.ok(b.edit.camera.moves.every(m => m.to <= 48 - cut && m.from >= 0))
    for (let frame = 0; frame < 48; frame++) {
      const expected = cameraAt(spec, frame / 24, 2, 24)
      const actual = frame < cut ? cameraAt(a.edit.camera, frame / 24, cut / 24, 24)
        : cameraAt(b.edit.camera, (frame - cut) / 24, 2 - cut / 24, 24)
      assert.ok(Math.abs(actual.scale - expected.scale) < 1e-8)
      assert.ok(actual.translate.every((p, i) => Math.abs(p - expected.translate[i]) < 1e-8))
    }
  }
})

test('split clips do not restart picture and sound fades inside a ramp or a hold', () => {
  const initial = { port: 'clips', elementId: 'video', edit: { fade: 1, gain: 1.5 } }
  const [a, rest] = splitInput(initial, 6, .25)
  const [b, tail] = splitInput(rest, 6, 2)
  const [c, d] = splitInput(tail, 6, 3)
  const plan = arrangeTimeline([a, b, c, d].map(({ edit }) => ({ duration: 6, edit })))
  for (const span of plan.main) {
    for (let n = 0; n <= 10; n++) {
      const elapsed = n * span.length / 10
      const time = span.at + elapsed
      assert.ok(Math.abs(pictureStyle('', span, elapsed).opacity - Math.min(1, time, 6 - time)) < 1e-8)
    }
    const points = []
    scheduleFade({ setValueAtTime(v, t) { points.push([v, t]) }, linearRampToValueAtTime(v, t) { points.push([v, t]) } }, span)
    assert.deepEqual(points[0], [1.5 * fadeAt(span, 0), span.at])
    assert.deepEqual(points.at(-1), [1.5 * fadeAt(span, span.length), span.at + span.length])
    assert.ok(points.every(([v, t]) => v === 1.5 * Math.min(1, t, 6 - t)))
  }
  const unfaded = patchEdit(d, { fade: 0 })
  assert.equal(unfaded.edit.fadeWindow, undefined)
  const points = []
  scheduleFade({ setValueAtTime(v, t) { points.push([v, t]) } }, arrangeTimeline([{ duration: 6, edit: unfaded.edit }]).main[0])
  assert.deepEqual(points, [[1.5, 0]])
})

test('subtitle layout measures a steady shot once and reflows after a size or style change', () => {
  let calls = 0
  const ctx = { canvas: { width: 720, height: 1280 }, save() {}, restore() {}, fillText() {}, strokeText() {},
    measureText(text) { calls++; return { width: text.length * 10 } } }
  const draw = style => paintCaption(ctx, 'Draw a title', .3, 3, { style })
  draw('clean')
  const first = calls
  assert.ok(first > 0)
  for (let i = 0; i < 90; i++) draw('clean')
  assert.equal(calls, first)
  ctx.canvas.width = 640
  draw('clean')
  assert.ok(calls > first)
  const resized = calls
  draw('typewriter')
  assert.ok(calls > resized)
})
