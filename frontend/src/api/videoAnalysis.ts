import type { ImportEvent } from '@/lib/videoImportProgress'
import { postVideoStream } from './videoStream'
import http from '@/lib/http'
import { emptyShot } from '@/lib/drama'
import { isEpisode, newEpisode, newScene, type Episode, type SceneTransition } from '@/lib/episode'
import { currentLocale } from '@/stores/locale'
import type { Locale } from '@/i18n'

export interface VideoProbeInfo {
  width: number
  height: number
  fps: number
  duration: number
  has_audio: boolean
  codec?: string
}

export interface TransitionDetail {
  type: string
  start_frame: number
  end_frame: number
  start: number
  end: number
  duration: number
  direction?: string
  via?: string
  mode?: string
}

export interface MotionEvent {
  t0: number
  t1: number
  box: [number, number, number, number]
  area: number
  kind: 'appear' | 'disappear' | 'change'
  easing: 'ease_out' | 'ease_in' | 'linear' | 'ease_in_out' | 'instant'
  sweep?: string
  slide?: string
  scale?: boolean
  colour?: string
}

export interface MotionLayer {
  share: number
  box: [number, number, number, number]
}

export interface MotionSequence {
  n: number
  events: number[]
  t0: number
  interval: number
  each: number
}

export interface StaticElement {
  box: [number, number, number, number]
  shape: 'hline' | 'vline' | 'block'
  colour: string
}

export interface MotionAnalysis {
  fps: number
  events: MotionEvent[]
  layer?: MotionLayer
  sequences?: MotionSequence[]
  static?: StaticElement[]
}

export interface PaletteSwatch {
  hex: string
  share: number
}

export interface ColorPalette {
  background?: string
  colours: PaletteSwatch[]
}

// Absolute seconds on the source timeline. Audio includes the whole mix.
export interface ShotPerformance {
  audio: 'none' | 'silent' | 'mixed' | 'unavailable'
  quiet?: { start: number; end: number }[]
  pitch_hz?: { low: number; median: number; high: number; contour: number[] }
  energy_peaks?: number[]
  motion_peaks?: number[]
}

export interface InterpretedShot {
  start: number
  end: number
  language?: string
  accent?: string
  tone?: string
  action?: string
}

export function interpretVideo(payload: {
  video_url: string
  shots: { start: number; end: number }[]
  language: Locale
} & ({ dry_run: true } | { dry_run: false; max_credits: number; model?: string }), signal: AbortSignal) {
  return http.post<unknown, { credits: number; model?: string; shots?: InterpretedShot[] }>('/video/performance', payload, {
    timeout: payload.dry_run ? 30_000 : 300_000, inlineErrors: true, working: false, signal,
  })
}

export interface SpeechCheckWord {
  text: string
  start: number
  end: number
}

export interface SpeechCheckMatch {
  script: number
  heard: number
  matched: number
  share: number
  missing: string[]
  extra: string[]
  repeated?: string[]
  said?: { script: string; heard: string }[]
}

export interface SpeechCheckResult {
  silent?: boolean
  words: SpeechCheckWord[]
  spans: [number, number][]
  match: SpeechCheckMatch
  lines: ({ at: number; to: number } | null)[]
  credits: number
  model?: string
}

export function checkSpeech(payload: {
  video_url: string
  project_id?: string
  lines: string[]
  transcript_only?: boolean
  language?: string
} & ({ dry_run: true } | { dry_run: false; max_credits: number; model?: string }), signal?: AbortSignal) {
  return http.post<unknown, { credits: number; model?: string } & Partial<SpeechCheckResult>>('/video/speech-check', payload, {
    timeout: payload.dry_run ? 30_000 : 300_000, inlineErrors: true, working: false, signal,
  })
}

export interface VideoPlaybook {
  hook_type: string
  narrative_type?: 'standard' | 'before_after_reveal'
  reveal_shot?: number
  presenter_type: 'hands' | 'none' | 'talent' | 'auto'
  presenter_label: string
  speech_type: string
  promo_mechanic: string
  opening: string
  pain_point: string
  visual_elements: string[]
  summary: string
}

export interface VideoBreakdownShot {
  index: number
  start: number
  end: number
  product_state?: 'before' | 'featured'
  shot_type: string
  camera: string
  framing: string
  visual: string
  frame_prompt: string
  motion_prompt: string
  speech: string
  on_screen_text: string
  events?: import('@/lib/viralPerformance').ActionEvent[]
}

export interface VideoBreakdownResponse {
  credits: number
  model?: string
  playbook?: VideoPlaybook
  shots?: VideoBreakdownShot[]
}

export interface ExtractedShotFrame {
  index: number
  start: number
  end: number
  at: number
  url: string
  width: number
  height: number
}

export function breakdownVideo(payload: {
  video_url: string
  shots: { start: number; end: number }[]
  language: Locale
} & ({ dry_run: true } | { dry_run: false; max_credits: number; model?: string }), signal: AbortSignal) {
  return http.post<unknown, VideoBreakdownResponse>('/video/breakdown', payload, {
    timeout: payload.dry_run ? 30_000 : 300_000, inlineErrors: true, working: false, signal,
  })
}

export function extractShotFrames(payload: {
  video_url: string
  shots: { start: number; end: number }[]
}, signal?: AbortSignal) {
  return http.post<unknown, { frames: ExtractedShotFrame[] }>('/video/shot-frames', payload, {
    timeout: 60_000, inlineErrors: true, working: false, signal,
  })
}

export interface ShotReport {
  index: number
  start_frame: number
  end_frame: number
  start: number
  end: number
  duration: number
  fps: number
  transition_in: string
  boundary_score: number
  beats?: number[]
  flash_s?: number
  transition?: TransitionDetail
  motion?: MotionAnalysis
  performance?: ShotPerformance
  palette?: ColorPalette
}

export interface BlueprintShot {
  shot_index: number
  ref_start: number
  ref_end: number
  ref_duration: number
  recommended_seconds: number
  transition: SceneTransition
  ref_transition: string
  camera_hint: string
  motion_summary: string
  has_stagger?: boolean
  dominant_colour?: string
}

export interface RemakeBlueprint {
  ratio: '9:16' | '16:9' | '1:1' | '3:4'
  target_seconds: number
  motion_personality: string
  pacing_summary: string
  transition_counts: Record<string, number>
  palette?: string[]
  shots: BlueprintShot[]
}

export interface RevealCue {
  type: 'before_after'
  reveal_shot: number
  at_sec: number
  transition?: string
  transition_sec?: number
  confidence: number
  border_diff: number
  center_diff: number
  center_hist?: number
}

export interface VideoAnalysisResult {
  video: VideoProbeInfo
  shot_count: number
  shots: ShotReport[]
  palette?: ColorPalette
  reveal?: RevealCue
  remake_blueprint: RemakeBlueprint
  attribution: string[]
}

export interface CurveMove {
  prop: 'x' | 'y' | 'w' | 'h' | 'ink'
  pulse?: boolean
  from: number
  to?: number
  peak?: number
  start_s: number
  duration_s: number
  frames: number
  overshoot_pct?: number
  anticipation_pct?: number
  ease?: string
  rmse?: number
  next?: string[]
  curve?: number[]
  gsap?: string
}

export interface CurveResult {
  start: number
  seconds: number
  roi: [number, number, number, number]
  fps: number
  bg: [number, number, number]
  moves: CurveMove[]
}

export interface CurveComparison {
  prop: string
  at_s: number
  yours?: string
  start_offset_s?: number
  duration_frames?: string
  pulse?: boolean
  peak?: string
  ease?: string
  same_family?: boolean
  overshoot_pct?: string
  curve_rmse?: number
}

export interface MeasureCurveResponse {
  curve: CurveResult
  video: VideoProbeInfo
  compare_curve?: CurveResult
  comparison?: CurveComparison[]
}

export interface MotionTemplateSummary {
  id: string
  kind: string
  category: string
  title: string
  title_zh: string
  description: string
  tags: string[]
  duration: number
  width: number
  height: number
  preview_poster?: string
  preview_video?: string
  source_url: string
  license: string
}

export interface MotionTemplate extends MotionTemplateSummary {
  html: string
}

export interface MotionCategoryCount {
  id: string
  label: string
  label_zh: string
  count: number
}

export interface MotionTemplateListResponse {
  total: number
  offset: number
  limit: number
  categories: MotionCategoryCount[]
  items: MotionTemplateSummary[]
  upstream: string
  commit: string
  license: string
}

export interface MotionRulesResponse {
  topic: string
  personalities?: Array<{ archetype: string; label_zh: string; duration_ms: string; easing: string; gsap_ease: string; overshoot: string; keywords: string }>
  durations?: Array<{ element: string; duration: string; rationale: string }>
  easings?: Array<{ role: string; css_bezier: string; gsap: string; description: string }>
  emotions?: Array<{ emotion: string; character: string; path: string; easing: string; duration: string }>
  choreography?: string[]
  critical_rules?: string[]
  sound_rules?: string[]
  sfx_cues?: Array<{ sound: string; trigger: string; timing: string }>
  remake_workflow?: string[]
  attribution: string[]
}

export function analyzeVideo(payload: {
  video_url?: string
  asset_id?: string
  project_id?: string
  include_motion?: boolean
  include_performance?: boolean
  include_palette?: boolean
  min_shot_s?: number
  cut_threshold?: number
  max_motion_shots?: number
}, signal?: AbortSignal, report?: (event: ImportEvent) => void) {
  if (report && typeof ReadableStream !== 'undefined') return postVideoStream<VideoAnalysisResult>('/video/analyze', payload, report, 95_000, signal)
  return http.post<unknown, VideoAnalysisResult>('/video/analyze', payload, {
    signal, timeout: 95_000, working: !signal, inlineErrors: !!signal,
  })
}

export function measureVideoCurve(payload: {
  video_url?: string
  asset_id?: string
  project_id?: string
  start: number
  seconds: number
  roi: [number, number, number, number]
  normalized_roi?: boolean
  bg?: [number, number, number]
  thr?: number
  compare_video_url?: string
  compare_asset_id?: string
  compare_start?: number
}) {
  return http.post<unknown, MeasureCurveResponse>('/video/measure-curve', payload)
}

export function listMotionTemplates(params?: { q?: string; category?: string; tag?: string; offset?: number; limit?: number }) {
  return http.get<unknown, MotionTemplateListResponse>('/motion-templates', { params })
}

export function getMotionTemplate(id: string) {
  return http.get<unknown, MotionTemplate>(`/motion-templates/${encodeURIComponent(id)}`)
}

export function getMotionRules(topic: 'all' | 'motion' | 'sound' | 'remake' = 'all') {
  return http.get<unknown, MotionRulesResponse>('/motion-rules', { params: { topic } })
}

const VALID_SECONDS = [4, 5, 6, 8, 10, 12, 15] as const

function snapSeconds(n: number): number {
  return VALID_SECONDS.reduce((best, cur) => Math.abs(cur - n) < Math.abs(best - n) ? cur : best, 5)
}

function mapCamera(hint: string): string {
  switch (hint) {
    case 'push_in': return 'push_in'
    case 'whip_pan': return 'pan'
    case 'orbit': return 'orbit'
    case 'handheld': return 'handheld'
    default: return 'static'
  }
}

/**
 * Compiles a VideoAnalysisResult into a valid Artoday EpisodeStudio plan
 * ready to pass to openFilm(plan).
 */
export function buildEpisodeFromAnalysis(
  analysis: VideoAnalysisResult,
  opts?: { title?: string; brief?: string; language?: Locale },
): Episode {
  const bp = analysis.remake_blueprint
  const plan = newEpisode(opts?.language ?? currentLocale())
  const setId = plan.sets[0].id
  plan.title = (opts?.title?.trim() || '参考视频复刻').slice(0, 80)
  plan.ratio = (['9:16', '16:9', '1:1', '3:4'].includes(bp.ratio) ? bp.ratio : '9:16') as Episode['ratio']
  const paletteHint = bp.palette?.length ? `主色板 ${bp.palette.slice(0, 4).join(' / ')}。` : ''
  plan.style = `动效人格：${bp.motion_personality}。${paletteHint}${bp.pacing_summary}`.slice(0, 450)
  plan.premise = [opts?.brief?.trim(), bp.pacing_summary].filter(Boolean).join('\n').slice(0, 2400)
  plan.targetSeconds = Math.max(4, Math.min(3600, bp.target_seconds || Math.round(analysis.video.duration)))

  const srcShots = bp.shots.length ? bp.shots : [{
    shot_index: 1,
    ref_start: 0,
    ref_end: analysis.video.duration,
    ref_duration: analysis.video.duration,
    recommended_seconds: snapSeconds(analysis.video.duration),
    transition: 'cut' as SceneTransition,
    ref_transition: 'start',
    camera_hint: 'static',
    motion_summary: `整段参考（${analysis.video.duration.toFixed(2)}s）`,
  }]

  // EpisodeStudio scenes require 2..12 shots per scene. Chunk evenly (<=8/scene) without leaving a 1-shot tail.
  const chunks: BlueprintShot[][] = []
  if (srcShots.length === 1) {
    const s = srcShots[0]
    const half = Math.max(4, snapSeconds(s.ref_duration / 2))
    chunks.push([
      { ...s, recommended_seconds: half, motion_summary: `${s.motion_summary}（前半段起势）` },
      { ...s, shot_index: 2, recommended_seconds: half, motion_summary: `${s.motion_summary}（后半段收尾）` },
    ])
  } else {
    let i = 0
    while (i < srcShots.length) {
      let take = Math.min(8, srcShots.length - i)
      if (srcShots.length - (i + take) === 1) take -= 1
      chunks.push(srcShots.slice(i, i + take))
      i += take
    }
  }

  plan.scenes = chunks.map((group, idx) => {
    const first = group[0]
    const last = group[group.length - 1]
    const scene = newScene(setId)
    scene.beat = `第 ${idx + 1} 场 · 参考 ${first.ref_start.toFixed(1)}s–${last.ref_end.toFixed(1)}s（${group.length} 镜）`
    scene.notes = group.map(s => `#${s.shot_index} ${s.ref_transition} ${s.ref_duration.toFixed(2)}s`).join(' | ').slice(0, 420)
    if (idx > 0 && ['cut', 'dissolve', 'fade_black'].includes(first.transition)) {
      scene.transition = first.transition
    }
    scene.shots = group.map(s => ({
      ...emptyShot(),
      seconds: snapSeconds(s.recommended_seconds),
      camera: mapCamera(s.camera_hint),
      action: `[参考镜 #${s.shot_index} · ${s.ref_start.toFixed(2)}–${s.ref_end.toFixed(2)}s · 入场:${s.ref_transition}] ${s.motion_summary}${s.dominant_colour ? ` · 主色 ${s.dominant_colour}` : ''}`.slice(0, 1800),
    }))
    return scene
  })

  if (!isEpisode(plan)) {
    throw new Error('参考视频分镜编译结果校验未通过')
  }
  return plan
}

export type VideoAnalysisTab = 'shots' | 'curve' | 'templates' | 'rules'

export function openVideoAnalysis(detail?: { videoId?: string; tab?: VideoAnalysisTab }) {
  window.dispatchEvent(new CustomEvent('artoday:video-analysis', { detail: detail ?? {} }))
}

export type ActionVerdict = {
  index: number
  status: 'match' | 'drift' | 'different' | 'missing' | 'unclear'
  observed_sec: number | null
  evidence: string
}

export function reviewVideoActions(payload: {
  project_id?: string
  video_url: string
  shots: { start: number; end: number }[]
  action_review: { source_url: string; targets: { shot: number; at: number; note: string }[] }
  language: Locale
} & ({ dry_run: true } | { dry_run: false; max_credits: number; model: string }), signal: AbortSignal) {
  return http.post<unknown, { credits: number; model: string; action_review?: boolean; checks?: ActionVerdict[] }>('/video/breakdown', payload, {
    timeout: payload.dry_run ? 30_000 : 160_000, inlineErrors: true, working: false, signal,
  })
}
