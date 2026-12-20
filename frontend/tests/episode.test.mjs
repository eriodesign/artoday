import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createTestServer } from './testServer.mjs'

const vite = await createTestServer()
const { importEpisodeScript, checkDialogue, continuityChecks, newEpisode, newReference, isEpisode, inspectScene, sceneRecipe, episodeExport, duration, writeEpisode, sizeScenes, unwritten } = await vite.ssrLoadModule('/src/lib/episode.ts')
const { opSignature, buildOpRuns } = await vite.ssrLoadModule('/src/lib/opNodes.ts')
const t = v => v
const prep = () => {
  const data = newEpisode('fr')
  Object.assign(data.cast[0], { image: 'lea', name: 'Léa', detail: 'manteau rouge', voice: 'calme' })
  Object.assign(data.sets[0], { image: 'cafe', name: 'Gare', detail: 'horloge bleue' })
  data.scenes.forEach((scene, i) => {
    scene.beat = 'Chapitre ' + i
    scene.shots.forEach((shot, j) => {
      shot.action = 'Plan ' + (i * 6 + j)
      shot.dialogue = j % 2 === 0 ? 'Léa : Bonjour ' + j : ''
    })
  })
  return data
}

function shoot(data) {
  const elements = new Map(['lea', 'cafe'].map(id => [id, { id, kind: 'image', url: '/storage/' + id }]))
  const get = id => elements.get(id)
  data.scenes.forEach((scene, i) => {
    const { recipe, slots, sources } = inspectScene(data, i, get, t)
    scene.sources = sources
    for (const n of recipe.nodes) {
      const id = i + '-' + n.ref
      const out = id + '-out'
      const inputs = n.links.map(l => ({
        port: l.port, subtitle: l.subtitle, ...(l.from.startsWith('op:')
          ? { fromOp: i + '-' + l.from.slice(3), elementId: '' } : { elementId: slots[l.from.slice(3)] }),
      }))
      const op = { kind: 'op', id, inputs, status: 'success', outputIds: [out], lastRun: [out], args: n.args, tool: n.tool }
      elements.set(id, op)
      scene.nodes.push(id)
      elements.set(out, { id: out, kind: n.tool === 'generate_image' ? 'image' : 'video', url: '/storage/' + out + '?sig=x', duration: 10 })
      op.runSig = opSignature(op, get)
    }
    scene.approved = inspectScene(data, i, get, t).rows.map(row => row.signature)
  })
  return { elements, get }
}

test('30 minutes survive board JSON, 180 reviewed shots export in story order with speaker captions', () => {
  const data = prep()
  const { get } = shoot(data)
  const restored = JSON.parse(JSON.stringify(data))
  assert.ok(isEpisode(restored))
  assert.equal(restored.scenes.reduce((s, v) => s + duration(v), 0), 1800)
  const { graph, bindings } = episodeExport(restored, 'project', get, t)
  assert.equal(bindings.clips.length, 180)
  assert.equal(bindings.clips.at(-1).url, '/storage/29-clip5-out')
  assert.equal(bindings.clips[6].url, '/storage/1-clip0-out')
  const plan = graph.nodes[0].args.drama_timeline
  assert.equal(plan.language, 'fr')
  assert.equal(plan.shots[0].subtitle, 'Léa : Bonjour 0')
  assert.equal(plan.shots[1].subtitle, '')
  assert.equal(plan.shots.reduce((s, v) => s + v.seconds, 0), 1800)
  assert.ok(!isEpisode({ ...restored, scenes: [] }))
  restored.scenes[0].shots[0].seconds = 80
  assert.ok(!isEpisode(restored))
})

test('cast, recurring locations, original dialogue, voice, adjacent scenes and exclusions reach the intended tools', () => {
  const data = prep()
  const { get } = shoot(data)
  const keyframe = buildOpRuns(get('29-frame1'), get)[0].args
  assert.deepEqual(keyframe.reference_images, ['lea', 'cafe'])
  assert.match(keyframe.prompt, /Léa.*reference #1.*rouge/)
  assert.match(keyframe.prompt, /Gare.*reference #2.*bleue/)
  const video = buildOpRuns(get('29-clip0'), get)[0].args
  assert.deepEqual(video.reference_images, ['lea'])
  assert.match(video.prompt, /Français[\s\S]*Léa: calme[\s\S]*Speak exactly once: “Bonjour 0”/)
  assert.doesNotMatch(video.prompt, /Léa : Bonjour 0/)
  assert.equal(video.first_frame, '29-frame0-out')
  assert.match(writeEpisode(data), /^EPISODE OUTLINE\nExactly 30 lines/)
  assert.match(writeEpisode(data, 1), /Plan 5[\s\S]*Chapitre 1[\s\S]*Chapitre 2/)
  data.scenes[1].excluded = [data.cast[0].id]
  data.sets.push({ ...newReference(), name: 'Paris' })
  data.scenes[1].location = data.sets[1].id
  const scene = sceneRecipe(data, 1, t)
  assert.equal(scene.inputs.length, 0)
  assert.match(scene.nodes[0].args.prompt, /Paris/)
  assert.doesNotMatch(scene.nodes[0].args.prompt, /Léa|Gare/)
})

test('changes to language, continuity, references, takes, graph and subtitles invalidate the approved edit', () => {
  for (const change of [
    (d, g) => { g('0-frame1').inputs.reverse() },
    (d, g) => { g('0-clip1').args.prompt = 'other' },
    (d, g) => { g('0-clip1-out').url += 'x'; g('0-clip1-out').duration = 5 },
    (d, g) => { g('0-clip1-out').url = '/storage/different' },
    (d, g) => { g('0-clip1').status = 'running' },
    (d, g) => { g('lea').url = '/storage/other.png' },
    d => { d.language = 'ja' }, d => { d.subtitles = false }, d => { d.scenes[0].notes = 'Nuit' },
    d => { d.cast[0].voice = 'autre voix' }, d => { d.scenes[0].shots[0].dialogue = 'Au revoir' },
  ]) {
    const data = prep()
    data.scenes.length = 1
    const { get } = shoot(data)
    change(data, get)
    assert.throws(() => episodeExport(data, 'project', get, t), /审核/)
  }
})

test('an independently dubbed clip needs review and replaces only the selected shot', () => {
  const data = prep()
  data.scenes.length = 1
  const { get, elements } = shoot(data)
  elements.set('dubbing', { id: 'dubbing', kind: 'video', url: '/storage/speech.mp4', duration: 10 })
  data.scenes[0].replacements = ['dubbing']
  const state = inspectScene(data, 0, get, t)
  assert.equal(state.reviewed, 50)
  assert.throws(() => episodeExport(data, 'project', get, t))
  data.scenes[0].approved[0] = state.rows[0].signature
  assert.equal(episodeExport(data, 'project', get, t).bindings.clips[0].url, '/storage/speech.mp4')
  elements.delete('dubbing')
  assert.throws(() => episodeExport(data, 'project', get, t))
})

test('importing 180 lines respects scene boundaries and keeps the timing and camera setup', () => {
  const e = newEpisode('zh')
  const lines = Array.from({ length: 180 }, (_, i) => '动作' + i + '｜叶澄：再见')
  e.scenes[1].shots[0].camera = 'orbit'
  assert.equal(importEpisodeScript(e, lines.slice(1).join('\n')), undefined)
  assert.equal(importEpisodeScript(e, [...lines, 'extra'].join('\n')), undefined)
  const scenes = importEpisodeScript(e, lines.join('\r\n'))
  assert.equal(scenes[1].shots[0].action, '动作6')
  assert.equal(scenes[1].shots[0].camera, 'orbit')
  assert.equal(scenes.at(-1).shots.at(-1).dialogue, '叶澄：再见')
  assert.equal(scenes.reduce((n, scene) => n + duration(scene), 0), 1800)
  assert.deepEqual(checkDialogue('叶澄：再见', 'zh', [{ name: '叶澄' }]), { language: false, name: false })
  assert.deepEqual(checkDialogue('小林：Goodbye', 'zh', [{ name: '叶澄' }]), { language: true, name: true })
})

test('shot-specific cast, alternate portraits, silence and matching references survive saved episodes', async () => {
  const { continuityChecks } = await vite.ssrLoadModule('/src/lib/episode.ts')
  const e = prep()
  e.scenes.length = 1
  const actor = { ...newReference(), name: 'Max', image: 'max', portrait: 'face', fullBody: 'coat' }
  e.cast.push(actor)
  const s = e.scenes[0]
  const [first, second, insert, fourth] = s.shots
  Object.assign(first, { castIds: [actor.id], framing: 'close', dialogue: 'Max: Bonjour' })
  Object.assign(second, { castIds: [actor.id], framing: 'wide' })
  Object.assign(insert, { castIds: [], dialogue: '' })
  Object.assign(fourth, { castIds: [actor.id], dialogue: 'Léa: 再见' })
  const checks = continuityChecks(e, s)
  assert.equal(checks[0].voice, true)
  assert.equal(checks[1].voice, false)
  assert.equal(checks[3].speaker && checks[3].language, true)
  const saved = JSON.parse(JSON.stringify(e))
  assert.ok(isEpisode(saved))
  const { recipe, slots } = inspectScene(saved, 0, () => undefined, t)
  const node = id => recipe.nodes.find(n => n.ref === id)
  const refs = id => node(id).links.filter(l => l.port === 'refs').map(l => slots[l.from.slice(3)])
  assert.deepEqual(refs('frame0'), ['face', 'cafe'])
  assert.deepEqual(refs('clip0'), ['face'])
  assert.deepEqual(refs('frame1'), ['coat', 'cafe'])
  assert.deepEqual(refs('frame2'), ['cafe'])
  assert.deepEqual(refs('clip2'), [])
  assert.deepEqual(refs('frame3'), ['max', 'cafe'])
  assert.match(node('frame0').args.prompt, /Max · reference #1[\s\S]*Gare · reference #2[\s\S]*Close-up/)
  assert.doesNotMatch(node('clip0').args.prompt, /Léa|calme|reference #2/)
  assert.match(node('frame2').args.prompt, /No people/)
  assert.match(writeEpisode(saved, 0), /Shot 1: close \/ Max/)
  saved.scenes[0].shots[0].castIds = 'Max'
  assert.equal(isEpisode(saved), false)
  s.excluded = [actor.id]
  assert.doesNotMatch(sceneRecipe(e, 0, t).nodes[0].args.prompt, /Max/)
  assert.equal(continuityChecks(e, s)[0].speaker, true)
})

test('linked shots share an endpoint, follow earlier frames and invalidate downstream approvals', async () => {
  const { recipeConnectionError } = await vite.ssrLoadModule('/src/lib/recipes.ts')
  const { plannedOps } = await vite.ssrLoadModule('/src/lib/runModels.ts')
  const e = prep()
  e.scenes.length = 1
  const s = e.scenes[0]
  s.shots[1].join = 'match'
  s.shots[2].join = 'reference'
  s.shots[3].join = 'reference'
  assert.equal(recipeConnectionError(sceneRecipe(e, 0, t)), undefined)
  const { elements, get } = shoot(e)
  // The fixture builds nodes in document order. This clip depends on a later frame.
  get('0-clip0').runSig = opSignature(get('0-clip0'), get)
  const { rows } = inspectScene(e, 0, get, t)
  s.approved = rows.map(r => r.signature)
  const args = id => buildOpRuns(get('0-' + id), get)[0].args
  assert.equal(args('clip0').last_frame, args('clip1').first_frame)
  assert.deepEqual(args('frame2').reference_images, ['lea', 'cafe', '0-frame1-out'])
  assert.equal(episodeExport(e, 'demo', get, t).bindings.clips.length, 6)
  get('0-frame1').status = 'idle'
  const edited = inspectScene(e, 0, get, t)
  assert.deepEqual(edited.rows.map(r => r.approved), [false, false, false, false, true, true])
  const planned = plannedOps([...elements.values()], ['0-clip0', '0-clip1', '0-clip3']).map(op => op.id)
  assert.equal(planned.filter(id => id === '0-frame1').length, 1)
  assert.ok(planned.indexOf('0-frame2') < planned.indexOf('0-frame3'))
  assert.throws(() => episodeExport(e, 'demo', get, t), /审核/)
  s.shots[1].join = 'invalid'
  assert.equal(isEpisode(e), false)
})

test('an optional visual check uses only the visible cast, set and prior still, in the UI language', async () => {
  const { keyframeAudit } = await vite.ssrLoadModule('/src/lib/episode.ts')
  const { recipeConnectionError } = await vite.ssrLoadModule('/src/lib/recipes.ts')
  const e = prep()
  const s = e.scenes[0]
  e.cast[0].portrait = 'face'
  e.cast.push({ ...newReference(), name: 'Absent', image: 'hidden' })
  s.shots[1].castIds = [e.cast[0].id]
  s.shots[1].framing = 'close'
  const { question, inputs } = keyframeAudit(e, s, s.shots[1], 'current', 'prev', 'de')
  assert.match(question, /Image 2.*Léa[\s\S]*Image 3.*Gare[\s\S]*Image 4.*Previous shot/)
  assert.match(question, /Reply in Deutsch/)
  assert.doesNotMatch(question, /Absent/)
  assert.deepEqual(inputs.map(i => i.elementId), ['current', 'face', 'cafe', 'prev'])
  assert.deepEqual(inputs.map(i => i.port), ['image', 'refs', 'refs', 'refs'])
  const recipe = sceneRecipe(e, 0, t)
  assert.equal(recipeConnectionError(recipe), undefined)
  assert.ok(!recipe.nodes.some(n => n.tool === 'analyze_image'))
})

const { dubbedDrama } = await vite.ssrLoadModule('/src/lib/episode.ts')
const { dialogueFinish, toggleDubbing, readDialogue, shotCue, dialogueText } = await vite.ssrLoadModule('/src/lib/episodeVoices.ts')

function voiced() {
  const e = prep()
  e.language = 'zh'
  e.subtitles = false
  e.cast[0].name = '小雨'
  e.cast[0].voiceId = 'zf_xiaobei'
  e.cast.push({ ...newReference(), name: '阿安', voiceId: 'zm_yunjian' })
  e.scenes = e.scenes.slice(0, 2)
  for (const scene of e.scenes) {
    scene.shots[0].dialogue = '小雨：还有明天。'
    scene.shots[1].dialogue = '阿安: 走吧。'
    scene.shots.slice(2).forEach(shot => { shot.dialogue = '' })
  }
  Object.assign(e, toggleDubbing(e, true))
  return e
}

test('same role across scenes keeps a voice through rename, reload and export with subtitles off', () => {
  const e = JSON.parse(JSON.stringify(voiced()))
  assert.ok(isEpisode(e))
  e.cast[0].name = '雨'
  const { get } = shoot(e)
  const plan = episodeExport(e, 'demo', get, t).graph.nodes[0].args.drama_timeline
  for (const i of [0, 6]) {
    const a = plan.shots[i], b = plan.shots[i + 1]
    assert.equal(plan.voices[a.speaker], 'zf_xiaobei')
    assert.equal(plan.voices[b.speaker], 'zm_yunjian')
    assert.equal(a.line, '还有明天。')
    assert.equal(a.subtitle, '')
    assert.equal(plan.shots[i + 2].line, undefined)
    const clip = get(i / 6 + '-clip0')
    assert.equal(clip.args.generate_audio, false)
    assert.ok(!clip.args.prompt.includes(a.line))
  }
  e.cast[0].voiceId = 'zf_xiaoyi'
  for (const i of [0, 1]) {
    const status = inspectScene(e, i, get, t)
    assert.ok(status.synced && status.rows[0].done && !status.rows[0].approved && status.rows[1].approved)
  }
  assert.throws(() => episodeExport(e, 'demo', get, t))
  Object.assign(e, toggleDubbing(e, false))
  assert.equal(dialogueText(e, e.scenes[0].shots[0]), '雨：还有明天。')
  assert.equal(e.scenes[0].shots[0].speakerId, e.cast[0].id)
})

test('duplicate voice, unknown speaker or removed character never get auto-assigned to another actor', () => {
  const e = voiced()
  const { get } = shoot(e)
  assert.ok(!shotCue(e, readDialogue(e, '陌生人：你好。')))
  e.cast[1].voiceId = e.cast[0].voiceId
  assert.throws(() => episodeExport(e, 'demo', get, t))
  e.cast.pop()
  assert.equal(inspectScene(e, 1, get, t).complete, false)
  assert.throws(() => episodeExport(e, 'demo', get, t))
})

test('short drama reuses the episode renderer and preserves shot direction and reference assignments', () => {
  const draft = { ...prep(), videoModel: 'chosen-model', direction: '夜景', shots: prep().scenes[0].shots }
  const e = dubbedDrama(draft, ['actor'], 'premise', 'en')
  assert.equal(e.scenes.length, 1)
  assert.equal(e.cast[0].image, 'actor')
  assert.equal(e.cast[0].name, 'Léa')
  assert.equal(e.scenes[0].shots[0].speakerId, e.cast[0].id)
  assert.equal(e.scenes[0].shots[0].dialogue, 'Bonjour 0')
  assert.equal(e.style, '夜景')
  assert.ok(!e.dubbing && e.audio)
  assert.equal(sceneRecipe(e, 0, t).nodes[1].args.model, 'chosen-model')
  assert.ok(isEpisode(e))
})

test('native dialogue carries the selected voice across scenes, without reading the name or dubbing over the take', () => {
  const e = voiced()
  Object.assign(e, toggleDubbing(e, false), { subtitles: false, audio: true })
  e.cast[0].voice = 'clear warm alto'
  e.cast[1].voice = 'quiet low baritone'
  e.scenes[0].shots[0].delivery = 'quiet disbelief'
  const { get } = shoot(e)
  for (const i of [0, 1]) {
    const clip = get(i + '-clip0').args
    assert.equal(clip.generate_audio, true)
    assert.match(clip.prompt, /Only 小雨 speaks in Mandarin Chinese/)
    assert.match(clip.prompt, /clear warm alto/)
    assert.match(clip.prompt, /lips and jaw in sync/)
    assert.match(clip.prompt, /Speak exactly once: “还有明天。”/)
    assert.doesNotMatch(clip.prompt, /quiet low baritone|Silent performance/)
    assert.equal(clip.prompt.includes('quiet disbelief'), i === 0)
    assert.match(get(i + '-clip1').args.prompt, /quiet low baritone/)
    assert.match(get(i + '-clip2').args.prompt, /Ambient sound only/)
  }
  const plan = episodeExport(e, 'demo', get, t).graph.nodes[0].args.drama_timeline
  assert.equal(plan.voices, undefined)
  assert.equal(plan.shots[0].audio, 'dialogue')
  assert.equal(plan.shots[0].subtitle, '')
  assert.equal(plan.shots[2].audio, undefined)
  e.scenes[0].shots[0].delivery = 'angry'
  assert.ok(!inspectScene(e, 0, get, t).synced)
})

test('offscreen dialogue and cutaways never animate a listener or bring an absent actor into frame', () => {
  const e = voiced()
  Object.assign(e, toggleDubbing(e, false), { audio: true })
  const s = e.scenes[0]
  s.shots[0].castIds = [e.cast[1].id]
  for (const offscreen of [false, true]) {
    s.shots[0].offscreen = offscreen
    const { nodes } = sceneRecipe(e, 0, t)
    assert.doesNotMatch(nodes.find(n => n.ref === 'frame0').args.prompt, /小雨|mouth unobstructed/)
    assert.match(nodes.find(n => n.ref === 'clip0').args.prompt, /Off-camera dialogue[\s\S]*Only 小雨/)
    assert.equal(continuityChecks(e, s)[0].speaker, !offscreen)
  }
  e.audio = false
  const { get } = shoot(e)
  assert.equal(episodeExport(e, 'demo', get, t).graph.nodes[0].args.drama_timeline.shots[0].audio, 'mute')
})

test('voice anchors survive scene moves and do not change approved takes, captions or offscreen performers', () => {
  const e = voiced()
  Object.assign(e, toggleDubbing(e, false), { audio: true, subtitles: false })
  e.scenes[1].shots[1].offscreen = true
  const { get } = shoot(e)
  const rows = e.scenes.flatMap((_, i) => inspectScene(e, i, get, t).rows)
  const { defaults } = dialogueFinish(e, rows)
  e.sync = { anchors: defaults, faces: { [rows[0].take]: 'left', [rows[7].take]: 'right' } }
  const plan = () => episodeExport(e, 'demo', get, t).graph.nodes[0].args.drama_timeline
  assert.ok(isEpisode(JSON.parse(JSON.stringify(e))))
  assert.equal(plan().voices, undefined)
  assert.equal(plan().shots[0].subtitle, '')
  assert.equal(plan().shots[2].sync, undefined)
  assert.deepEqual(plan().shots[0].sync, { role: e.cast[0].id, reference: 1, face: 'left' })
  assert.deepEqual(plan().shots[7].sync, { role: e.cast[1].id, reference: 2, face: 'off' })
  e.scenes.reverse()
  assert.equal(plan().shots[0].sync.reference, 7)
  assert.equal(plan().shots[6].sync.face, 'left')
  e.sync.anchors[e.cast[0].id] = rows[1].take
  assert.throws(plan, /样音/)
  e.sync.anchors[e.cast[0].id] = 'deleted'
  assert.throws(plan, /样音/)
  e.sync.faces[rows[0].take] = 'bogus'
  assert.ok(!isEpisode(e))
  delete e.sync
  assert.equal(plan().shots[0].sync, undefined)
})

test('blocking and prop continuity follow the shot cast and invalidate only the changed scene', () => {
  const e = prep()
  e.scenes = e.scenes.slice(0, 2)
  const s = e.scenes[0]
  e.props = [{ ...newReference(), name: 'Ticket', detail: 'blue paper', image: 'cafe' }]
  s.props = { [e.props[0].id]: 'torn corner' }
  s.lighting = 'neon light'
  s.blocking = { [e.cast[0].id]: { x: 25, y: 75, angle: 90, pose: 'sit' } }
  s.shots[1].castIds = []
  const { nodes } = sceneRecipe(e, 0, t)
  for (const node of nodes.slice(0, 2)) {
    assert.match(node.args.prompt, /25%.*75%.*90 degrees/)
    assert.match(node.args.prompt, /Ticket.*blue paper.*torn corner/)
    assert.match(node.args.prompt, /neon light/)
  }
  assert.doesNotMatch(nodes[2].args.prompt, /Blocking for/)
  const { get } = shoot(e)
  assert.ok(inspectScene(e, 0, get, t).approved)
  e.outlineDraft = 'not applied'
  s.scriptDraft = 'draft'
  assert.ok(inspectScene(e, 0, get, t).approved)
  s.blocking[e.cast[0].id].x = 55
  assert.equal(inspectScene(e, 0, get, t).synced, false)
  assert.ok(inspectScene(e, 1, get, t).approved)
  assert.ok(isEpisode(JSON.parse(JSON.stringify(e))))
  s.blocking[e.cast[0].id].x = '55'
  assert.equal(isEpisode(e), false)
})

const { nextEpisode, episodeReport, dialogueBook, designDefaults, sheetPrompt, designBrief } = await vite.ssrLoadModule('/src/lib/filmProduction.ts')

test('episodes inherit the approved look and voice, not pending generations, scripts or approvals', () => {
  const e = prep()
  Object.assign(e.cast[0], { voiceId: 'v1', anchors: 'scarf', sheetOp: 'pending' })
  e.props = [{ ...newReference(), name: 'Ticket', variant: 'torn' }]
  e.master = { id: 'master1', signature: 'v1' }
  e.outlineDraft = 'do not copy'
  const second = nextEpisode(e)
  assert.ok(isEpisode(second))
  assert.equal(second.cast[0].sheetOp, undefined)
  assert.equal(second.cast[0].voiceId, 'v1')
  assert.equal(second.cast[0].image, 'lea')
  assert.equal(second.master, undefined)
  assert.equal(second.outlineDraft, undefined)
  assert.equal(second.scenes.length, 1)
  assert.notEqual(second.scenes[0].id, e.scenes[0].id)
  assert.equal(second.scenes[0].location, e.sets[0].id)
  second.cast[0].name = 'new'
  second.props[0].variant = 'folded'
  assert.equal(e.cast[0].name, 'Léa')
  assert.equal(e.props[0].variant, 'torn')
  assert.ok(!isEpisode({ ...second, charsPerSecond: 0 }))
  assert.ok(!isEpisode({ ...second, targetSeconds: -10 }))
  second.scenes[0].shots[0].pauseSeconds = -0.1
  assert.ok(!isEpisode(second))
})

test('runtime, opening hook, dialogue book, off-screen and review warnings share live episode data', () => {
  const e = nextEpisode(prep())
  Object.assign(e, { targetSeconds: 5, charsPerSecond: 4, hook: 'Bonjour' })
  const s = e.scenes[0]
  const shot = s.shots[0]
  Object.assign(shot, { action: 'Train', speakerId: e.cast[0].id, dialogue: 'Bonjour !', delivery: 'calme', actionSeconds: 3, pauseSeconds: 0.25 })
  s.excluded.push(e.cast[0].id)
  const result = episodeReport(e)
  assert.equal(result.estimated, 5)
  assert.equal(result.speech, 1.75)
  assert.ok(result.hookFound && result.onBudget)
  assert.equal(result.flagged.length, 0)
  assert.deepEqual(dialogueBook(e)[0].lines[0], { shot: '01-01', line: 'Bonjour !', offscreen: true, delivery: 'calme', seconds: 1.75, pause: 0.25, planned: '00:10' })
  shot.dialogue = 'A'.repeat(36)
  assert.equal(episodeReport(e).flagged.length, 1)
  assert.equal(episodeReport(e).hookFound, false)
  assert.equal(episodeReport(e).onBudget, false)
})

test('design suggestions fill allowlisted blank fields and guide the art and screenplay', () => {
  const e = prep()
  const r = e.cast[0]
  const patch = designDefaults('cast', r, JSON.stringify({ id: 'other', name: 'bad', image: 'wrong', voiceId: 'wrong', detail: 'blue', motive: 'home', anchors: ['hat', 'scarf'] }))
  assert.deepEqual(patch, { motive: 'home', anchors: 'hat · scarf' })
  Object.assign(r, patch)
  assert.match(writeEpisode(e), /home/)
  assert.match(designBrief(e, 'cast', r), /Léa/)
  assert.match(sheetPrompt('cast', r, ''), /front, side and rear/)
  assert.match(sheetPrompt('sets', e.sets[0], ''), /No people/)
  assert.match(sheetPrompt('props', { ...newReference(), scale: '57 mm' }, ''), /57 mm/)
  assert.match(JSON.stringify(sceneRecipe(e, 0, t)), /scarf/)
})

test('carry reviewed voice samples across episodes without adding frames, stale clips or duplicate voices', () => {
  const first = voiced()
  Object.assign(first, toggleDubbing(first, false), { audio: true })
  const { get } = shoot(first)
  const rows = first.scenes.flatMap((_, i) => inspectScene(first, i, get, t).rows)
  const { defaults } = dialogueFinish(first, rows)
  first.sync = { anchors: defaults, faces: { [rows[0].take]: 'left' } }
  const second = nextEpisode(first, get)
  assert.deepEqual(second.sync.faces, {})
  assert.equal(second.cast[0].sample.url, '/storage/0-clip0-out')
  assert.ok(isEpisode(JSON.parse(JSON.stringify(second))))
  second.scenes[0].shots = first.scenes[0].shots.map(s => ({ ...s }))
  const { get: next } = shoot(second)
  for (let i = 0; i < 6; ++i) next('0-clip' + i + '-out').url = '/storage/b-' + i
  second.scenes[0].approved = inspectScene(second, 0, next, t).rows.map(r => r.signature)
  const payload = episodeExport(second, 'demo', next, t)
  const timeline = payload.graph.nodes[0].args.drama_timeline
  assert.equal(timeline.shots.length, 6)
  assert.deepEqual(timeline.voice_samples, [10, 10])
  assert.deepEqual(timeline.shots[0].sync, { role: first.cast[0].id, reference: 7, face: 'auto' })
  assert.equal(timeline.shots[1].sync.reference, 8)
  assert.equal(payload.bindings.clips.length, 8)
  assert.equal(payload.bindings.clips[6].url, '/storage/0-clip0-out')
  assert.equal(nextEpisode(second, next).cast[1].sample.take, first.sync.anchors[first.cast[1].id])
  second.cast[1].sample.url = second.cast[0].sample.url
  assert.throws(() => episodeExport(second, 'demo', next, t), /样音/)
  second.cast[0].sample.url = '/storage/private/a'
  assert.ok(!isEpisode(second))
  first.scenes[0].approved = []
  assert.equal(nextEpisode(first, get).cast[0].sample, undefined)
})

test('film readings, restored CDN media and the continuous mix stay separate from captions and approvals', () => {
  const e = voiced()
  Object.assign(e, toggleDubbing(e, false), { audio: true, subtitles: true })
  const { get, elements } = shoot(e)
  const rows = e.scenes.flatMap((_, i) => inspectScene(e, i, get, t).rows)
  const { defaults, lines } = dialogueFinish(e, rows)
  const guides = Object.fromEntries(e.cast.map(actor => [actor.id, actor.voiceId]))
  const take = rows[0].take
  const music = { url: '/storage/score.wav', name: 'score.wav', level: 40 }
  e.sync = { anchors: defaults, faces: {}, guides, readings: { [take]: { line: lines[0].line, text: '还，有明天。' } }, mix: { clean: true, music } }
  assert.ok(isEpisode(e))
  const plan = () => episodeExport(e, 'demo', get, t).graph.nodes[0].args.drama_timeline
  const before = plan()
  for (const el of elements.values()) {
    if (el.url) el.url = el.url.replace('/storage/', 'https://cdn.example.com/assets/creator/storage/')
  }
  assert.deepEqual(plan(), before)
  assert.equal(before.shots[0].reading, '还，有明天。')
  assert.match(before.shots[0].subtitle, /还有明天/)
  assert.deepEqual(before.guide_voices, guides)
  assert.equal(before.mix.music.level, 40)
  const next = nextEpisode(e, get)
  assert.deepEqual(next.sync.guides, guides)
  assert.deepEqual(next.sync.mix, { clean: true })
  assert.equal(next.sync.readings, undefined)
  e.sync.readings[take].line = 'stale'
  assert.equal(plan().shots[0].reading, lines[0].line)
  guides[e.cast[0].id] = guides[e.cast[1].id]
  assert.throws(plan, /发音人/)
  e.sync.mix.clean = false
  assert.equal(plan().guide_voices, undefined)
  assert.equal(plan().mix, undefined)
  assert.equal(plan().shots[0].reading, undefined)
})

test('multi-angle talent views match blocking orientation, cast supports up to 12 roles and flags crowded shots', async () => {
  const { MAX_CAST, characterImages, sceneConsistencyAudit } = await vite.ssrLoadModule('/src/lib/episode.ts')
  const { filmReferences } = await vite.ssrLoadModule('/src/lib/film.ts')
  assert.equal(MAX_CAST, 12)
  const e = prep()
  e.scenes.length = 1
  const lead = e.cast[0]
  lead.talentId = 'tal_1'
  lead.views = { front: 'v_front', '3q_left': 'v_3ql', profile_right: 'v_pr', back: 'v_back', face_closeup: 'v_close', full_body: 'v_full' }
  lead.image = 'v_front'
  // Add 4 more cast members (5 total — exceeds legacy cap of 3)
  for (let i = 0; i < 4; i++) {
    e.cast.push({ ...newReference(), name: 'Role ' + (i + 2), image: 'lea' })
  }
  assert.ok(isEpisode(JSON.parse(JSON.stringify(e))))
  assert.deepEqual(characterImages(lead, { action: '', dialogue: '', seconds: 5, camera: 'auto' }, { x: 40, y: 50, angle: 225, pose: 'stand' }), ['v_front', 'v_3ql'])
  assert.deepEqual(characterImages(lead, { action: '', dialogue: '', seconds: 5, camera: 'auto' }, { x: 40, y: 50, angle: 85, pose: 'stand' }), ['v_front', 'v_pr'])
  assert.deepEqual(characterImages(lead, { action: '', dialogue: '', seconds: 5, camera: 'auto' }, { x: 40, y: 50, angle: 10, pose: 'stand' }), ['v_front', 'v_back'])
  assert.deepEqual(characterImages(lead, { action: '', dialogue: '', seconds: 5, camera: 'auto', framing: 'close' }), ['v_front', 'v_close'])
  assert.deepEqual(characterImages(lead, { action: '', dialogue: '', seconds: 5, camera: 'auto', framing: 'wide' }), ['v_front', 'v_full'])
  assert.ok(filmReferences(e).includes('v_3ql') && filmReferences(e).includes('v_back'))
  // 5 characters present in shot 0 triggers crowded warning
  assert.equal(continuityChecks(e, e.scenes[0])[0].crowded, true)
  e.scenes[0].shots[0].castIds = [lead.id]
  e.scenes[0].blocking = { [lead.id]: { x: 50, y: 50, angle: 225, pose: 'stand' } }
  assert.equal(continuityChecks(e, e.scenes[0])[0].crowded, false)
  const { recipe, slots } = inspectScene(e, 0, () => undefined, t)
  const frame0 = recipe.nodes.find(n => n.ref === 'frame0')
  const clip0 = recipe.nodes.find(n => n.ref === 'clip0')
  assert.deepEqual(frame0.links.filter(l => l.port === 'refs').map(l => slots[l.from.slice(3)]), ['v_front', 'v_3ql', 'cafe'])
  assert.deepEqual(clip0.links.filter(l => l.port === 'refs').map(l => slots[l.from.slice(3)]), ['v_front', 'v_3ql'])
  const qa = sceneConsistencyAudit(['img1', 'img2', 'img3'])
  assert.equal(qa.args.mode, 'set')
  assert.equal(qa.inputs.length, 3)
})

test('dedicated clean audio voice samples, MiniMax cloud voices, decoupled 4-bus BGM mix and FCPXML export', async () => {
  const { masterSignature } = await vite.ssrLoadModule('/src/lib/episode.ts')
  const { episodeFcpxml } = await vite.ssrLoadModule('/src/lib/filmExport.ts')
  const { audioAnchorKey } = await vite.ssrLoadModule('/src/lib/episodeVoices.ts')

  // 1. Clean uploaded voiceSample works as anchor across episodes (reference: 0, audio_samples map)
  const e = voiced()
  Object.assign(e, toggleDubbing(e, false), { audio: true, subtitles: true })
  e.cast[0].voiceSample = { url: '/storage/heroine_clean.wav', name: 'heroine.wav' }
  e.cast[1].voiceSample = { url: '/storage/hero_clean.mp3', name: 'hero.mp3' }
  const { get } = shoot(e)
  const rows = e.scenes.flatMap((_, i) => inspectScene(e, i, get, t).rows)
  const finish0 = dialogueFinish(e, rows)
  assert.equal(finish0.defaults[e.cast[0].id], audioAnchorKey('/storage/heroine_clean.wav'))
  e.sync = { anchors: finish0.defaults, faces: {} }
  const payload = episodeExport(e, 'demo', get, t)
  const tl = payload.graph.nodes[0].args.drama_timeline
  assert.equal(tl.shots[0].sync.reference, 0)
  assert.deepEqual(tl.audio_samples, { [e.cast[0].id]: '/storage/heroine_clean.wav', [e.cast[1].id]: '/storage/hero_clean.mp3' })
  assert.equal(payload.bindings.clips.length, 12) // no extra video bindings needed for audio samples
  const ep2 = nextEpisode(e, get)
  assert.equal(ep2.cast[0].voiceSample.url, '/storage/heroine_clean.wav')
  assert.equal(ep2.sync.anchors[e.cast[0].id], audioAnchorKey('/storage/heroine_clean.wav'))

  // 2. Decoupled 4-bus mix works in dubbing mode with MiniMax cloud Voice IDs and delivery cues
  const dub = voiced()
  dub.language = 'ja'
  dub.cast[0].voiceId = 'minimax:custom:heroine_cold_01'
  dub.cast[1].voiceId = 'minimax:male-qn-jingying'
  dub.scenes[0].shots[0].delivery = '压低声音，愤怒质问'
  dub.mix = {
    loudnorm: true,
    smoothDuck: true,
    musicCues: [
      { id: 'c1', url: '/storage/theme_a.mp3', name: 'Theme A', start: 0, end: 62, level: 38, loop: true, fadeIn: 1.5, fadeOut: 2.5 },
      { id: 'c2', url: '/storage/theme_b.wav', name: 'Theme B', start: 59.5, end: 120, level: 42, loop: true, fadeIn: 2.5, fadeOut: 3.0 },
    ],
    ambienceCues: [
      { id: 'a1', url: '/storage/rain.wav', name: 'Rain', start: 0, end: 120, level: 24, loop: true, fadeIn: 1.0, fadeOut: 1.0 },
    ],
    sfxCues: [
      { id: 's1', url: '/storage/riser.wav', name: 'Riser', start: 58.5, end: 61, level: 65 },
    ],
  }
  assert.ok(isEpisode(JSON.parse(JSON.stringify(dub))))
  const { get: getDub } = shoot(dub)
  const dubRows = dub.scenes.flatMap((_, i) => inspectScene(dub, i, getDub, t).rows)
  const dubExport = episodeExport(dub, 'demo', getDub, t).graph.nodes[0].args.drama_timeline
  assert.equal(dubExport.voices[dub.cast[0].id], 'minimax:custom:heroine_cold_01')
  assert.equal(dubExport.shots[0].delivery, '压低声音，愤怒质问')
  assert.equal(dubExport.mix.loudnorm, true)
  assert.equal(dubExport.mix.smooth_duck, true)
  assert.equal(dubExport.mix.music_cues.length, 2)
  assert.equal(dubExport.mix.music_cues[0].loop, true)
  assert.equal(dubExport.mix.music_cues[1].start, 59.5)
  assert.equal(dubExport.mix.ambience_cues.length, 1)
  assert.equal(dubExport.mix.sfx_cues.length, 1)
  const sigA = masterSignature(dubRows, dialogueFinish(dub, dubRows), dub.mix)
  dub.mix.musicCues[0].level = 50
  const sigB = masterSignature(dubRows, dialogueFinish(dub, dubRows), dub.mix)
  assert.notEqual(sigA, sigB)

  // 3. FCPXML v1.10 export includes video spine, dialogue markers and continuous audio lanes
  const states = dub.scenes.map((_, i) => inspectScene(dub, i, getDub, t))
  const xml = episodeFcpxml(dub, states)
  assert.match(xml, /<fcpxml version="1\.10">/)
  assert.match(xml, /Theme A/)
  assert.match(xml, /Theme B/)
  assert.match(xml, /role="effects\.ambience"/)
  assert.match(xml, /role="effects\.sfx"/)
  assert.match(xml, /<marker [^>]*还有明天/)

  // 4. ElevenLabs voices, episode speech/lipsync overrides, dubbingLipsync and series inheritance
  const { validVoiceForLanguage, isCloudVoice } = await vite.ssrLoadModule('/src/lib/episodeVoices.ts')
  assert.ok(validVoiceForLanguage('elevenlabs:EXAVITQu4vr4xnSDxMaL', 'zh'))
  assert.ok(validVoiceForLanguage('elevenlabs:custom:narrator_01', 'ja'))
  assert.ok(isCloudVoice('elevenlabs:EXAVITQu4vr4xnSDxMaL'))
  assert.ok(!isCloudVoice('zf_xiaobei'))

  const cloud = voiced()
  cloud.language = 'ja'
  cloud.cast[0].voiceId = 'minimax:custom:heroine_cold_01'
  cloud.cast[1].voiceId = 'elevenlabs:EXAVITQu4vr4xnSDxMaL'
  cloud.speechModel = 'elevenlabs/eleven-v4-turbo'
  cloud.lipsyncModel = 'sync/lipsync-3'
  cloud.dubbingLipsync = true
  cloud.scenes[0].shots[1].offscreen = true
  assert.ok(isEpisode(JSON.parse(JSON.stringify(cloud))))
  assert.equal(isEpisode({ ...cloud, speechModel: 'x'.repeat(200) }), false)
  assert.equal(isEpisode({ ...cloud, dubbingLipsync: 'yes' }), false)

  const { get: getCloud } = shoot(cloud)
  const cloudRows = cloud.scenes.flatMap((_, i) => inspectScene(cloud, i, getCloud, t).rows)
  const cloudExport = episodeExport(cloud, 'demo', getCloud, t).graph.nodes[0].args.drama_timeline
  assert.equal(cloudExport.speech_model, 'elevenlabs/eleven-v4-turbo')
  assert.equal(cloudExport.lipsync_model, 'sync/lipsync-3')
  assert.equal(cloudExport.dubbing_lipsync, true)
  assert.equal(cloudExport.shots[1].offscreen, true)
  assert.equal(cloudExport.voices[cloud.cast[1].id], 'elevenlabs:EXAVITQu4vr4xnSDxMaL')

  const sigCloudA = masterSignature(cloudRows, dialogueFinish(cloud, cloudRows), cloud.mix, {
    speechModel: cloud.speechModel, lipsyncModel: cloud.lipsyncModel, dubbingLipsync: cloud.dubbingLipsync,
  })
  const sigCloudB = masterSignature(cloudRows, dialogueFinish(cloud, cloudRows), cloud.mix, {
    speechModel: 'minimax/speech-2.8-hd', lipsyncModel: cloud.lipsyncModel, dubbingLipsync: cloud.dubbingLipsync,
  })
  assert.notEqual(sigCloudA, sigCloudB)

  const inherited = nextEpisode(cloud, getCloud)
  assert.equal(inherited.speechModel, 'elevenlabs/eleven-v4-turbo')
  assert.equal(inherited.lipsyncModel, 'sync/lipsync-3')
  assert.equal(inherited.dubbingLipsync, true)
})

function fakeWavDataUrl(seconds, sampleRate = 24000) {
  const byteRate = sampleRate * 2 // 16-bit mono PCM
  const dataSize = Math.round(seconds * byteRate)
  const buf = new ArrayBuffer(44 + dataSize)
  const v = new DataView(buf)
  const writeStr = (off, s) => { for (let i = 0; i < s.length; i++) v.setUint8(off + i, s.charCodeAt(i)) }
  writeStr(0, 'RIFF')
  v.setUint32(4, 36 + dataSize, true)
  writeStr(8, 'WAVE')
  writeStr(12, 'fmt ')
  v.setUint32(16, 16, true)
  v.setUint16(20, 1, true)
  v.setUint16(22, 1, true)
  v.setUint32(24, sampleRate, true)
  v.setUint32(28, byteRate, true)
  v.setUint16(32, 2, true)
  v.setUint16(34, 16, true)
  writeStr(36, 'data')
  v.setUint32(40, dataSize, true)
  return 'data:audio/wav;base64,' + Buffer.from(buf).toString('base64')
}

test('audio-first dialogue pacing, auto crossfade BGM cues and handoff end-frame continuity', async () => {
  const { autoCrossfadeMusicCues } = await vite.ssrLoadModule('/src/lib/episode.ts')
  const { wavDurationFromDataUrl, recommendedShotSeconds, measureShotDialogue } = await vite.ssrLoadModule('/src/lib/episodeVoices.ts')

  // 1. WAV RIFF duration parsing & recommended VIDEO_DURATIONS snapping
  const wav58 = fakeWavDataUrl(5.8) // includes 0.3s backend pre-roll => 5.5s natural speech
  assert.ok(Math.abs(wavDurationFromDataUrl(wav58) - 5.8) < 0.01)
  assert.equal(wavDurationFromDataUrl('not-a-wav'), 0)
  assert.equal(recommendedShotSeconds(3.0), 4)
  assert.equal(recommendedShotSeconds(5.5), 8) // 5.5 + 0.6 = 6.1 => snaps to 8s (valid VIDEO_DURATION)
  assert.equal(recommendedShotSeconds(11.0), 12)
  assert.equal(recommendedShotSeconds(18.0), 15)

  const e = voiced()
  e.scenes = [e.scenes[0]]
  e.scenes[0].shots[0].seconds = 5
  const probe = await measureShotDialogue(e, e.scenes[0].shots[0], async payload => {
    assert.equal(payload.seconds, 15)
    return { src: wav58 }
  })
  assert.equal(probe.speechSeconds, 5.5)
  assert.equal(probe.recommendedSeconds, 8)
  assert.equal(probe.naturalFit, false)
  assert.equal(probe.fitsCurrent, false) // (5 - 0.5) * 1.2 = 5.4 < 5.5

  // 2. autoCrossfadeMusicCues produces seamless overlapping cues passing isEpisode
  const rawCues = [
    { id: 'c1', url: '/storage/a.mp3', name: 'A', start: 0, end: 30, level: 38 },
    { id: 'c2', url: '/storage/b.mp3', name: 'B', start: 30, end: 60, level: 40 },
  ]
  const aligned = autoCrossfadeMusicCues(rawCues, 60, 2.0)
  assert.equal(aligned[0].end, 31)
  assert.equal(aligned[1].start, 29)
  assert.equal(aligned[0].loop, true)
  assert.equal(aligned[1].loop, true)
  assert.ok(aligned[0].fadeOut >= 2.0 && aligned[1].fadeIn >= 2.0)
  e.mix = { loudnorm: true, smoothDuck: true, musicCues: aligned }
  assert.ok(isEpisode(JSON.parse(JSON.stringify(e))))

  // 3. handoffFrame wires into shot i frame without invalidating shot i-1 approval
  const e3 = voiced()
  e3.scenes = [e3.scenes[0]]
  const { elements, get } = shoot(e3)
  assert.equal(inspectScene(e3, 0, get, t).rows[0].approved, true)
  elements.set('handoff_0', { id: 'handoff_0', kind: 'image', url: '/storage/handoff_0.jpg' })
  e3.scenes[0].shots[1].handoffFrame = 'handoff_0'
  assert.ok(isEpisode(JSON.parse(JSON.stringify(e3))))
  const live = inspectScene(e3, 0, get, t)
  assert.equal(live.reusable, true)
  assert.equal(live.patches[0].changed, false)
  assert.equal(live.patches[2].changed, true) // frame1 changed
  assert.ok(live.patches[2].inputs.some(inp => inp.elementId === 'handoff_0'))
  assert.match(live.patches[2].args.prompt, /rendered end frame of the preceding shot/)
  // Applying only frame1's patch preserves shot 0 approval!
  Object.assign(get('0-frame1'), { inputs: live.patches[2].inputs, args: live.patches[2].args })
  const afterPatch = inspectScene(e3, 0, get, t)
  assert.equal(afterPatch.synced, true)
  assert.equal(afterPatch.rows[0].approved, true)
  assert.equal(afterPatch.rows[1].approved, false)
})

test('a blank episode can be resized before writing; once written it is locked', () => {
  const data = newEpisode('zh')
  assert.equal(unwritten(data), true)
  const firstId = data.scenes[0].id
  data.scenes = sizeScenes(data, 2, 4, 5)
  assert.equal(isEpisode(data), true)
  assert.deepEqual(data.scenes.map(s => s.shots.length), [4, 4])
  assert.equal(data.scenes.reduce((n, s) => n + duration(s), 0), 40)
  assert.equal(data.scenes[0].id, firstId, 'existing scenes keep their ids')
  data.scenes = sizeScenes(data, 5, 2, 10)
  assert.equal(isEpisode(data), true)
  assert.equal(new Set(data.scenes.map(s => s.location)).size, 1)
  data.scenes[3].shots[1].action = 'Léa ouvre la porte'
  assert.equal(unwritten(data), false)
  assert.equal(unwritten({ ...newEpisode('zh'), outlineDraft: '第一场' }), false)
})
