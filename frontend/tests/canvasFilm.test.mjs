import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'
import { createTestServer, routerSsr } from './testServer.mjs'

const server = await createTestServer(routerSsr)

const { workspaceCommand } = await server.ssrLoadModule('/src/lib/canvasWorkspace.ts')
const { useBoardStore: board } = await server.ssrLoadModule('/src/stores/board.ts')
const { default: http } = await server.ssrLoadModule('/src/lib/http.ts')
const { useAuthStore } = await server.ssrLoadModule('/src/stores/auth.ts')
const { opSignature } = await server.ssrLoadModule('/src/lib/opNodes.ts')

const projects = [{ id: 'P1', name: '影视工作室' }]
const navigate = path => { window.location = { pathname: path, href: path } }
const call = (name, args = {}) =>
  workspaceCommand('team', name, { projectId: 'P1', ...args }, navigate, () => {}, Date.now() + 5000)

function makeWavBase64(seconds, sampleRate = 24000) {
  const byteRate = sampleRate * 2
  const dataSize = Math.round(seconds * byteRate)
  const buf = new ArrayBuffer(44 + dataSize)
  const v = new DataView(buf)
  const put = (off, s) => { for (let i = 0; i < s.length; i++) v.setUint8(off + i, s.charCodeAt(i)) }
  put(0, 'RIFF'); v.setUint32(4, 36 + dataSize, true); put(8, 'WAVE')
  put(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true)
  v.setUint32(24, sampleRate, true); v.setUint32(28, byteRate, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true)
  put(36, 'data'); v.setUint32(40, dataSize, true)
  return Buffer.from(buf).toString('base64')
}

beforeEach(async () => {
  globalThis.window = {
    location: { href: '/projects/P1', pathname: '/projects/P1', origin: 'http://127.0.0.1:5173' },
    setTimeout, clearTimeout, dispatchEvent: () => true,
  }
  globalThis.localStorage = { getItem: key => key === 'artoday.activeWorkspace.user' ? 'team' : null, setItem: () => {}, removeItem: () => {} }
  useAuthStore.setState({ user: { id: 'u1' } })
  http.get = async url => {
    if (url === '/projects') return projects
    if (url === '/workspaces') return [{ id: 'team', role: 'editor' }]
    if (url === '/talents') return [{
      id: 'tal_hero', name: '林岚演员', identity_spec: '黑色短发，冷峻眼神',
      views: { front: '/storage/tal_front.jpg', '3q_left': '/storage/tal_3ql.jpg', face_closeup: '/storage/tal_close.jpg' },
    }]
    if (url === '/episode-voices') return {
      available: true, sync: true,
      voices: { zh: ['zf_xiaobei', 'minimax:female-yujie'] },
      cloud: { minimax: true, design: true, clone: true, lipsync: true },
    }
    if (url === '/flow-runs/run_master_1') return {
      id: 'run_master_1', status: 'done',
      items: [{ progress: { pct: 100, text: '完成' }, final: [{ kind: 'video', url: '/storage/films/ep1.mp4?sig=hidden' }] }],
    }
    return url.endsWith('/canvas') ? { id: 'c1', canvas_json: {} } : { name: '影视工作室' }
  }
  http.post = async (url, body) => {
    if (url === '/assets/upload') return { id: 'aud_1', type: 'audio', url: '/storage/audio/bgm_a.wav?sig=strip', name: 'bgm_a.wav' }
    if (url === '/episode-voices/design') return { voice_id: 'minimax:custom:linlan_v1', src: 'data:audio/wav;base64,' + makeWavBase64(3.0) }
    if (url === '/episode-voices/clone') {
      assert.equal(body.consent, true)
      return { voice_id: 'minimax:custom:cloned_v2' }
    }
    if (url === '/episode-voices/preview') return { src: 'data:audio/wav;base64,' + makeWavBase64(5.8) }
    if (url === '/flow-runs') {
      assert.equal(body.app_id, 'drama-master')
      return { id: 'run_master_1', estimate: { total_usd: 0.1 } }
    }
    return {}
  }
  await board.getState().load('P1')
})

test('full film studio MCP lifecycle: open, bible, talent, voice design/measure, mix, sync, approve, export, FCPXML and next episode', async () => {
  // 1. Create and open a 2-scene x 2-shot film project
  const opened = await call('film_open', { create: true, title: '雨夜末班车', ratio: '16:9', language: 'zh', dubbing: true, scenesCount: 2, shotsPerScene: 2 })
  assert.equal(opened.created, true)
  assert.equal(opened.scenes, 2)
  assert.equal(opened.shots, 4)

  // canvas_inspect surfaces film summary fields
  const inspectedCanvas = await call('canvas_inspect')
  const filmLayer = inspectedCanvas.layers.find(l => l.id === opened.filmId)
  assert.equal(filmLayer.kind, 'film')
  assert.equal(filmLayer.title, '雨夜末班车')
  assert.equal(filmLayer.dubbing, true)
  assert.equal(filmLayer.open, true)

  // 2. Setup models & cloud lipsync
  const setup = await call('film_setup', {
    episodeName: '第一集：空站台', style: '冷蓝霓虹悬疑电影质感',
    speechModel: 'minimax/speech-2.8-hd', lipsyncModel: 'sync/lipsync-3', dubbingLipsync: true,
  })
  assert.equal(setup.dubbingLipsync, true)

  // 3. Character & Set Bible + Multi-angle Talent binding
  const summary0 = await call('film_inspect')
  const firstCastId = summary0.cast[0].id
  const firstSetId = summary0.sets[0].id
  await call('film_bible', { kind: 'cast', action: 'upsert', id: firstCastId, name: '林岚', voice: '冷峻低沉女侦探声线' })
  const bound = await call('film_bible', { kind: 'cast', action: 'bind_talent', id: firstCastId, talentId: 'tal_hero' })
  assert.equal(bound.talentId, 'tal_hero')
  assert.equal(bound.imageIds.length, 3)

  await call('film_bible', { kind: 'sets', action: 'upsert', id: firstSetId, name: '雨夜站台', detail: '湿滑石砖、冷蓝灯箱', image: bound.imageIds[0] })

  // 4. Voice catalog, persona design, and audio upload + clone consent guard
  const catalog = await call('film_voices', { action: 'catalog' })
  assert.equal(catalog.cloud.design, true)
  const designed = await call('film_voices', { action: 'design', characterId: '林岚' })
  assert.equal(designed.voiceId, 'minimax:custom:linlan_v1')
  assert.equal(designed.bound, true)

  // Upload WAV via canvas_upload (returns public audio url, stripped of query params)
  const uploadedAudio = await call('canvas_upload', { name: 'bgm_a.wav', data: makeWavBase64(1.0) })
  assert.equal(uploadedAudio.type, 'audio')
  assert.equal(uploadedAudio.url, '/storage/audio/bgm_a.wav')

  await assert.rejects(call('film_voices', { action: 'clone', characterId: '林岚', audioUrl: uploadedAudio.url }), /授权/)
  const cloned = await call('film_voices', { action: 'clone', characterId: '林岚', audioUrl: uploadedAudio.url, consent: true })
  assert.equal(cloned.voiceId, 'minimax:custom:cloned_v2')

  // 5. Author scenes, blocking & shots + Audio-first measure with autoFit
  await call('film_scene', { action: 'import_outline', text: '林岚赶到空站台\n列车缓缓进站' })
  await call('film_scene', {
    action: 'update', sceneIndex: 0, location: '雨夜站台', lighting: '冷蓝霓虹雨夜',
    blocking: { 林岚: { x: 45, y: 60, angle: 225, pose: 'stand' } },
    shots: [
      { action: '林岚撑伞走向站台边缘', dialogue: '林岚：末班车已经停了，可为什么灯还亮着？', seconds: 5, framing: 'medium', camera: 'tracking' },
      { action: '站台时钟指向零点零分', dialogue: '', seconds: 5, framing: 'close', camera: 'push_in', castIds: [] },
    ],
  })
  await call('film_scene', {
    action: 'set_shots', sceneIndex: 1,
    shots: [
      { action: '空列车滑入站台', dialogue: '', seconds: 5, framing: 'wide', camera: 'pan' },
      { action: '林岚转身望向车窗倒影', dialogue: '林岚：你是谁？', seconds: 5, framing: 'close', camera: 'push_in' },
    ],
  })

  const measured = await call('film_voices', { action: 'measure', sceneIndex: 0, autoFit: true })
  assert.equal(measured.measured, 1)
  assert.equal(measured.adjusted, 1)
  assert.equal(measured.shots[0].speechSeconds, 5.5)
  assert.equal(measured.shots[0].recommendedSeconds, 8) // auto-aligned from 5s -> 8s!

  // 6. Four-bus BGM mix with scene-based J/L-Cut and auto_crossfade
  await call('film_mix', { action: 'configure', loudnorm: true, smoothDuck: true })
  await call('film_mix', { action: 'add_cue', bus: 'musicCues', url: uploadedAudio.url, name: 'Theme 1', startScene: 0, endScene: 0 })
  await call('film_mix', { action: 'add_cue', bus: 'musicCues', url: uploadedAudio.url, name: 'Theme 2', startScene: 1, endScene: 1 })
  const faded = await call('film_mix', { action: 'auto_crossfade', overlap: 2.0 })
  assert.equal(faded.musicCues.length, 2)
  assert.ok(faded.musicCues[0].end > faded.musicCues[1].start)

  // 7. Sync all scenes to canvas op nodes
  const synced = await call('film_produce', { action: 'sync', all: true })
  assert.equal(synced.syncedScenes.length, 2)

  // Simulate generated keyframes & videos on all 4 shots so we can test handoff, approve, export & FCPXML
  const st = board.getState()
  const film = st.get(opened.filmId)
  const expectedDurs = [8, 5, 5, 5]
  let shotCursor = 0
  for (let si = 0; si < 2; si++) {
    const sc = film.plan.scenes[si]
    for (let j = 0; j < 2; j++) {
      const frameOp = st.get(sc.nodes[2 * j])
      const clipOp = st.get(sc.nodes[2 * j + 1])
      const imgId = `img_${si}_${j}`
      const vidId = `vid_${si}_${j}`
      st.addElements([
        { id: imgId, kind: 'image', url: `/storage/${imgId}.jpg`, x: 0, y: 0, w: 320, h: 180, createdAt: 1 },
        { id: vidId, kind: 'video', url: `/storage/${vidId}.mp4`, duration: expectedDurs[shotCursor++], x: 0, y: 0, w: 320, h: 180, createdAt: 1 },
      ])
      const fPatch = { status: 'success', outputIds: [imgId], lastRun: [imgId], runSig: opSignature(frameOp, board.getState().get) }
      st.updateElement(frameOp.id, fPatch, { history: false })
      const freshClip = board.getState().get(clipOp.id)
      const cPatch = { status: 'success', outputIds: [vidId], lastRun: [vidId], runSig: opSignature(freshClip, board.getState().get) }
      st.updateElement(clipOp.id, cPatch, { history: false })
    }
  }

  // Approve scene 0 shot 0, then attach handoff frame to shot 1 without losing shot 0 approval!
  await call('film_produce', { action: 'approve', sceneIndex: 0, shotIndex: 0 })
  await call('film_produce', { action: 'capture_handoff', sceneIndex: 0, shotIndex: 1, elementId: 'img_0_0' })
  // Re-stamp frame1 & clip1 after handoff wiring update
  const sc0After = board.getState().get(opened.filmId).plan.scenes[0]
  const f1 = board.getState().get(sc0After.nodes[2])
  board.getState().updateElement(f1.id, { runSig: opSignature(f1, board.getState().get) }, { history: false })
  const c1 = board.getState().get(sc0After.nodes[3])
  board.getState().updateElement(c1.id, { runSig: opSignature(c1, board.getState().get) }, { history: false })

  const sc0Inspect = await call('film_inspect', { view: 'scene', sceneIndex: 0 })
  assert.equal(sc0Inspect.shots[0].approved, true)
  assert.equal(sc0Inspect.shots[1].handoffFrame, 'img_0_0')

  // Approve remaining shots across both scenes
  await call('film_produce', { action: 'approve', sceneIndex: 0, all: true })
  await call('film_produce', { action: 'approve', sceneIndex: 1, all: true })

  // 8. Export master & poll status (verifying signed query stripped!)
  const exported = await call('film_produce', { action: 'export' })
  assert.equal(exported.masterId, 'run_master_1')
  const status = await call('film_produce', { action: 'export_status' })
  assert.equal(status.status, 'done')
  assert.equal(status.videoUrl, '/storage/films/ep1.mp4')

  // 9. Inspect FCPXML & dialogue book
  const fcpxml = await call('film_inspect', { view: 'fcpxml' })
  assert.match(fcpxml.xml, /<fcpxml version="1\.10">/)
  assert.match(fcpxml.xml, /Theme 1/)
  const book = await call('film_inspect', { view: 'dialogue_book' })
  assert.equal(book.roles[0].role, '林岚')

  // 10. Open next episode inheriting cast, multi-angle views, cloned voiceId & audio models
  const ep2 = await call('film_open', { newEpisode: true, episodeName: '第二集：车厢倒影' })
  assert.equal(ep2.episodeIndex, 1)
  assert.equal(ep2.episodes, 2)
  const ep2Summary = await call('film_inspect', { episodeIndex: 1 })
  assert.equal(ep2Summary.setup.episodeName, '第二集：车厢倒影')
  assert.equal(ep2Summary.cast[0].voiceId, 'minimax:custom:cloned_v2')
  assert.equal(ep2Summary.cast[0].talentId, 'tal_hero')
  assert.equal(ep2Summary.setup.speechModel, 'minimax/speech-2.8-hd')
})
