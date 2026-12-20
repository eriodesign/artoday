import type { FlowRun } from '@/api/flows'
import type { ViralSegment } from './viralProgress'
import { deliveryPlan } from './viralDelivery'
import { viralReviewPlan } from './viralHistory'

type Span = Pick<ViralSegment, 'start' | 'end' | 'targetStart' | 'targetEnd'>

export function segmentAt(spans: Span[], source: number) {
  return Math.max(0, spans.findLastIndex(s => s.start <= source))
}

export function playbackRatio(s: Span) {
  return s.end > s.start && s.targetEnd > s.targetStart
    ? (s.targetEnd - s.targetStart) / (s.end - s.start) : 1
}

// Keep navigation in reference seconds, including when a shorter edit uses
// a different clock. Raw model takes begin at zero and may have a padded tail.
export function toVideoTime(spans: Span[], source: number, take?: Span) {
  const s = take ?? spans[segmentAt(spans, source)]
  if (!s) return source
  const offset = Math.max(0, Math.min(source, s.end) - s.start)
  return (take ? 0 : s.targetStart) + offset * playbackRatio(s)
}

export function toSourceTime(spans: Span[], video: number, take?: Span) {
  const s = take ?? spans.findLast(span => span.targetStart <= video) ?? spans[0]
  if (!s) return video
  const offset = Math.max(0, video - (take ? 0 : s.targetStart))
  return Math.min(s.end, s.start + offset / playbackRatio(s))
}

// The review plan includes both saved edits and validated analysis results.
// Never invent action points from the number of billable generation calls.
export function playbackCues(run: FlowRun, spans: Span[]) {
  const duration = spans.at(-1)?.targetEnd
  if (!duration) return []
  const saved = run.meta?.viral_video?.controls
  const plan = saved?.followSource && !saved.shots?.length ? [] : viralReviewPlan(run)
  let cursor = 0
  const shots = plan.map(shot => {
    const start = cursor
    cursor += shot.seconds
    return { ...shot, start }
  })
  if (!shots.length || Math.abs(cursor - duration) > .08 || run.meta?.viral_shot_remake) {
    const film = run.items?.[0] && deliveryPlan(run, run.items[0])
    if (!film || Math.abs(film.duration - duration) > .08 ||
        !(run.meta?.viral_shot_remake?.shots || run.meta?.viral_video?.controls?.shots)) return []
    return cues(film.shots, spans)
  }
  return cues(shots, spans)
}

function cues(shots: { start: number; action: string; events?: { at: number; note: string }[] }[], spans: Span[]) {
  const result: { time: number; note: string; event: boolean }[] = []
  for (const { start, action, events } of shots) {
    const points = events?.length ? events : [{ at: 0, note: action }]
    for (const point of points) {
      const time = toSourceTime(spans, Math.round((start + point.at) * 1000) / 1000)
      if (!result.length || time > result.at(-1)!.time) result.push({ time, note: point.note, event: !!events?.length })
    }
  }
  return result
}
