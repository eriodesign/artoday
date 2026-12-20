import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'
import { createTestServer, routerSsr } from './testServer.mjs'

const server = await createTestServer(routerSsr)

const { workspaceCommand } = await server.ssrLoadModule('/src/lib/canvasWorkspace.ts')
const { useBoardStore: board } = await server.ssrLoadModule('/src/stores/board.ts')
const { default: http } = await server.ssrLoadModule('/src/lib/http.ts')
const { useAuthStore } = await server.ssrLoadModule('/src/stores/auth.ts')
const { buildEpisodeFromAnalysis } = await server.ssrLoadModule('/src/api/videoAnalysis.ts')
const { isEpisode } = await server.ssrLoadModule('/src/lib/episode.ts')

const projects = [{ id: 'P1', name: '参考拆镜项目' }]
const navigate = path => { window.location = { pathname: path, href: path } }
const call = (name, args = {}) =>
  workspaceCommand('team', name, { projectId: 'P1', ...args }, navigate, () => {}, Date.now() + 5000)

const mockAnalysis = {
  video: { width: 1080, height: 1920, fps: 30, duration: 11.2, has_audio: true, codec: 'h264' },
  shot_count: 3,
  shots: [
    {
      index: 1, start_frame: 0, end_frame: 90, start: 0, end: 3.0, duration: 3.0, fps: 30,
      transition_in: 'start', boundary_score: 0,
      motion: { fps: 15, events: [{ t0: 0.2, t1: 0.8, box: [0.1, 0.2, 0.8, 0.2], area: 0.16, kind: 'appear', easing: 'ease_out', slide: 'up', colour: '#ff5a36' }] },
      palette: { background: '#101218', colours: [{ hex: '#101218', share: 0.7 }, { hex: '#ff5a36', share: 0.2 }] },
    },
    {
      index: 2, start_frame: 90, end_frame: 210, start: 3.0, end: 7.0, duration: 4.0, fps: 30,
      transition_in: 'wipe', boundary_score: 0.91,
      transition: { type: 'wipe', start_frame: 84, end_frame: 96, start: 2.8, end: 3.2, duration: 0.4, direction: 'left' },
      motion: { fps: 15, events: [], sequences: [{ n: 3, events: [0, 1, 2], t0: 3.4, interval: 0.12, each: 0.3 }] },
    },
    {
      index: 3, start_frame: 210, end_frame: 336, start: 7.0, end: 11.2, duration: 4.2, fps: 30,
      transition_in: 'dissolve', boundary_score: 0.88,
      transition: { type: 'dissolve', start_frame: 204, end_frame: 216, start: 6.8, end: 7.2, duration: 0.4 },
    },
  ],
  palette: { background: '#101218', colours: [{ hex: '#101218', share: 0.65 }, { hex: '#ff5a36', share: 0.25 }] },
  remake_blueprint: {
    ratio: '9:16',
    target_seconds: 12,
    motion_personality: 'Energetic',
    pacing_summary: '共 3 镜，总时长 11.2s，平均 3.73s/镜，建议动效人格：Energetic',
    transition_counts: { wipe: 1, dissolve: 1 },
    palette: ['#101218', '#ff5a36'],
    shots: [
      { shot_index: 1, ref_start: 0, ref_end: 3.0, ref_duration: 3.0, recommended_seconds: 4, transition: 'cut', ref_transition: 'start', camera_hint: 'static', motion_summary: '1个动效事件', dominant_colour: '#101218' },
      { shot_index: 2, ref_start: 3.0, ref_end: 7.0, ref_duration: 4.0, recommended_seconds: 4, transition: 'cut', ref_transition: 'wipe left', camera_hint: 'static', motion_summary: '交错序列(3项,间隔0.12s)', has_stagger: true },
      { shot_index: 3, ref_start: 7.0, ref_end: 11.2, ref_duration: 4.2, recommended_seconds: 4, transition: 'dissolve', ref_transition: 'dissolve', camera_hint: 'push_in', motion_summary: '入场转场:dissolve(0.40s)' },
    ],
  },
  attribution: ['rea-video (Apache-2.0)'],
}

beforeEach(() => {
  globalThis.window = {
    location: { href: '/projects/P1', pathname: '/projects/P1', origin: 'http://127.0.0.1:5173' },
    setTimeout, clearTimeout, dispatchEvent: () => true,
  }
  globalThis.localStorage = { getItem: key => key === 'artoday.activeWorkspace.user' ? 'team' : null, setItem: () => {}, removeItem: () => {} }
  useAuthStore.setState({ user: { id: 'u1' } })
  http.get = async (url, cfg) => {
    if (url === '/projects') return projects
    if (url === '/workspaces') return [{ id: 'team', role: 'editor' }]
    if (url === '/motion-templates') return { total: 60, offset: 0, limit: 20, categories: [], items: [{ id: 'lt-clean-bar', title: 'Clean Bar', title_zh: '极简色条人名条' }], upstream: 'hyperframes', commit: '3b13ee8c', license: 'Apache-2.0' }
    if (url === '/motion-templates/lt-clean-bar') return { id: 'lt-clean-bar', title: 'Clean Bar', title_zh: '极简色条人名条', html: '<!doctype html><script>gsap</script>' }
    if (url === '/motion-rules') return { topic: cfg?.params?.topic || 'all', personalities: [{ archetype: 'Playful' }], sound_rules: ['-16 LUFS'] }
    throw new Error('unexpected GET ' + url)
  }
  http.post = async (url, body) => {
    if (url === '/video/analyze') {
      assert.equal(body.video_url, '/storage/uploads/ref.mp4')
      return mockAnalysis
    }
    if (url === '/video/measure-curve') {
      assert.equal(body.video_url, '/storage/uploads/ref.mp4')
      return {
        video: mockAnalysis.video,
        curve: {
          start: body.start, seconds: body.seconds, roi: [0, 0, 1080, 1920], fps: 30, bg: [16, 18, 24],
          moves: [{ prop: 'y', from: 900, to: 600, start_s: 0.2, duration_s: 0.5, frames: 15, ease: 'back.out(1.4)', rmse: 0.012, overshoot_pct: 8.4 }],
        },
      }
    }
    throw new Error('unexpected POST ' + url)
  }
  board.setState({
    session: 1, projectId: 'P1', projectName: '参考拆镜项目', canvasId: 'C1',
    loading: false, saving: false, dirty: false, conflict: false, teamRole: 'owner',
    filmId: null, selectedIds: [], viewCenter: { x: 0, y: 0 },
    elements: [
      { id: 'vid-1', kind: 'video', label: '视频1', name: '爆款参考.mp4', url: '/storage/uploads/ref.mp4', x: 0, y: 0, w: 360, h: 640, createdAt: 1 },
    ],
  })
})

test('buildEpisodeFromAnalysis handles 1-shot, 3-shot, and 10-shot blueprints validly', () => {
  const plan3 = buildEpisodeFromAnalysis(mockAnalysis, { title: '同款短片', language: 'zh' })
  assert.equal(isEpisode(plan3), true)
  assert.equal(plan3.ratio, '9:16')
  assert.equal(plan3.scenes.length, 1)
  assert.equal(plan3.scenes[0].shots.length, 3)

  // Single-shot video expands cleanly to 2 shots to satisfy EpisodeStudio schema
  const oneShot = {
    ...mockAnalysis,
    shot_count: 1,
    remake_blueprint: { ...mockAnalysis.remake_blueprint, shots: [mockAnalysis.remake_blueprint.shots[0]] },
  }
  const plan1 = buildEpisodeFromAnalysis(oneShot)
  assert.equal(isEpisode(plan1), true)
  assert.equal(plan1.scenes[0].shots.length, 2)

  // 10-shot video splits into 2 valid scenes without a 1-shot tail
  const tenShots = {
    ...mockAnalysis,
    shot_count: 10,
    remake_blueprint: {
      ...mockAnalysis.remake_blueprint,
      shots: Array.from({ length: 10 }, (_, i) => ({ ...mockAnalysis.remake_blueprint.shots[0], shot_index: i + 1 })),
    },
  }
  const plan10 = buildEpisodeFromAnalysis(tenShots)
  assert.equal(isEpisode(plan10), true)
  assert.equal(plan10.scenes.length, 2)
  assert.ok(plan10.scenes.every(s => s.shots.length >= 2 && s.shots.length <= 12))
})

test('MCP video_analyze, video_measure_curve, and motion_templates work end-to-end', async () => {
  const analyzed = await call('video_analyze', { videoId: 'vid-1', applyToFilm: true, createNotes: true, title: '爆款复刻' })
  assert.equal(analyzed.shot_count, 3)
  assert.equal(analyzed.appliedToFilm, true)
  assert.ok(analyzed.filmId)
  assert.equal(analyzed.filmShots, 3)
  assert.equal(analyzed.noteIds.length, 3)

  const curve = await call('video_measure_curve', { videoId: 'vid-1', start: 0, seconds: 1.5, roi: [0.1, 0.2, 0.8, 0.3] })
  assert.equal(curve.curve.moves[0].ease, 'back.out(1.4)')

  const list = await call('motion_templates', { action: 'search', category: 'lower-third' })
  assert.equal(list.total, 60)

  const tpl = await call('motion_templates', { action: 'get', id: 'lt-clean-bar' })
  assert.ok(tpl.html.includes('gsap'))

  const rules = await call('motion_templates', { action: 'rules', topic: 'sound' })
  assert.equal(rules.topic, 'sound')
})
