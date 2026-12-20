import { videoCaps } from '@/lib/modelCaps'
import type { ModelOption } from '@/lib/models'
import type { ViralShot } from './viralDirection'
import { pauseWindows, speechWindows } from './viralPerformance'

export const toSeconds = (ms: number) => Math.round(ms) / 1000

export interface ViralSegment {
  start: number
  end: number
  duration: number
  shots: ViralShot[]
  productState?: 'before' | 'featured'
  revealBoundary?: boolean
}

type Segment = ViralSegment

// Keep each scripted line in its own speaking window. Only subdivide a
// line by word when that line itself straddles the provider boundary.
export function fragmentSpeech(shot: ViralShot, from: number, to: number) {
  const windows = speechWindows(shot)
  const lines = windows.length ? shot.speech.trim().split(/\r?\n/) : [shot.speech]
  const intervals = windows.length ? windows : [{ start: 0, end: shot.seconds }]
  const fragmentWindows = []
  const speech = []
  for (const [i, w] of intervals.entries()) {
    const start = Math.max(from, w.start)
    const end = Math.min(to, w.end)
    if (end <= start) continue
    const words = lines[i].match(/\s+|[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]|[^\s\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]+/gu) ?? []
    const index = (at: number) => Math.round(words.length * (at - w.start) / (w.end - w.start))
    const text = words.slice(index(start), index(end)).join('').trim()
    if (text) {
      speech.push(text)
      fragmentWindows.push({ start, end })
    }
  }
  return { fragmentOffset: from, speech: speech.join('\n'), ...(windows.length && { fragmentWindows }) }
}

// The cut list belongs to the user. Provider requests may bundle several
// shots, or span a long take. Keep both timelines on the same millisecond grid.
export function viralSegments(shots: ViralShot[], model?: ModelOption, revealShot?: number): Segment[] {
  if (revealShot && revealShot >= 2 && revealShot <= shots.length) {
    const beforeShots = shots.slice(0, revealShot - 1)
    const afterShots = shots.slice(revealShot - 1)
    const beforeMs = beforeShots.reduce((sum, s) => sum + Math.round(s.seconds * 1000), 0)
    const afterMs = afterShots.reduce((sum, s) => sum + Math.round(s.seconds * 1000), 0)
    if (beforeMs >= 2000 && afterMs >= 2000) {
      const first = viralSegments(beforeShots, model)
      const second = viralSegments(afterShots, model)
      if (first.length && second.length && first.length + second.length <= 8) {
        return [
          ...first.map(part => ({ ...part, productState: 'before' as const })),
          ...second.map((part, i) => ({
            ...part,
            start: toSeconds(beforeMs + Math.round(part.start * 1000)),
            end: toSeconds(beforeMs + Math.round(part.end * 1000)),
            productState: 'featured' as const,
            ...(i === 0 ? { revealBoundary: true } : {}),
          })),
        ]
      }
    }
  }
  const durations = videoCaps(model).durations
  const limit = Math.min(15, model?.maxReferenceVideoSeconds || 15, Math.max(...durations)) * 1000
  const minimum = 2000
  let total = 0
  const timeline = shots.map(shot => {
    const start = total
    total += Math.round(shot.seconds * 1000)
    return { start, end: total, shot }
  })
  if (!Number.isFinite(total) || total < minimum || total > 120000 || limit < minimum) return []
  const boundaries = [0]
  let start = 0
  while (start < total) {
    // Even a small overhang can contain a final word or gesture.
    const remaining = total - start
    const capacity = (8 - boundaries.length) * limit
    let end = total
    if (remaining > limit) {
      if (remaining > capacity + limit || !capacity) return []
      // Prefer a natural edit that leaves enough room for every future cut.
      // Balance the pieces if an uninterrupted take exceeds the model limit.
      const earliest = Math.max(start + minimum, total - capacity)
      const latest = Math.min(start + limit, total - minimum)
      const cuts = timeline.filter(t => t.end >= earliest && t.end <= latest)
      const balanced = start + Math.round(remaining / Math.ceil(remaining / limit))
      const nearest = cuts.sort((a, b) => Math.abs(a.end - balanced) - Math.abs(b.end - balanced))[0]
      end = nearest?.end ?? Math.max(earliest, balanced)
    }
    boundaries.push(end)
    start = end
  }
  const billedMs = (ms: number) => (durations.find(d => d * 1000 >= ms) ?? Math.max(...durations)) * 1000
  // Move only forced splits in continuous takes. Never disturb an actual
  // shot boundary, add another request or increase either render's price tier.
  for (let i = 1; i < boundaries.length - 1; i++) {
    const cut = boundaries[i]
    const t = timeline.find(part => part.start < cut && cut < part.end)
    if (!t) continue
    const prev = boundaries[i - 1]
    const next = boundaries[i + 1]
    const gaps = pauseWindows(t.shot)
    if (gaps.some(g => g.start * 1000 <= cut - t.start && cut - t.start <= g.end * 1000)) continue
    const referenceSeconds = (p: number) => Math.ceil((p - prev) / 1000) + Math.ceil((next - p) / 1000)
    const candidates = gaps.map(g => t.start + Math.round((g.start + g.end) * 500))
      .filter(p => Math.abs(p - cut) <= 1500 &&
        (!model?.billReferenceVideo || referenceSeconds(p) <= referenceSeconds(cut)) &&
        p - prev >= minimum && p - prev <= Math.min(limit, billedMs(cut - prev)) &&
        next - p >= minimum && next - p <= Math.min(limit, billedMs(next - cut)))
    boundaries[i] = candidates.sort((a, b) => Math.abs(a - cut) - Math.abs(b - cut))[0] ?? cut
  }
  const result = boundaries.slice(1).map((end, i) => {
    const start = boundaries[i]
    const shots = timeline.filter(t => t.end > start && t.start < end).map(t => {
      const left = Math.max(start, t.start)
      const right = Math.min(end, t.end)
      if (left === t.start && right === t.end) return { ...t.shot, seconds: toSeconds(right - left) }
      return { ...t.shot, ...fragmentSpeech(t.shot, toSeconds(left - t.start), toSeconds(right - t.start)), seconds: toSeconds(right - left) }
    })
    return { start: toSeconds(start), end: toSeconds(end), duration: billedMs(end - start) / 1000, shots }
  })
  // Rendering independently scripted lines in one long take can move a
  // hard cut or repeat a line. Preserve short exchanges together and only
  // separate complete shots that fit without padding more than 25% of a render.
  const separate: Segment[] = []
  for (const part of result) {
    const sizes = part.shots.map(shot => durations.find(d => d >= shot.seconds))
    if (part.shots.length < 2 || part.shots.some((shot, i) =>
      shot.fragmentOffset != null || !shot.speech.trim() || shot.seconds < 3 ||
      shot.seconds < (sizes[i] ?? Infinity) * .75)) {
      separate.push(part)
      continue
    }
    let at = part.start
    part.shots.forEach((shot, i) => {
      const end = toSeconds((at + shot.seconds) * 1000)
      separate.push({ start: at, end, shots: [shot], duration: sizes[i]! })
      at = end
    })
  }
  if (separate.length > 8) return result

  // A model can move or lose a scene change inside a single take. Anchor
  // the strongest measured cut on the join timeline without displacing
  // scripted exchanges. Keep adjacent beats under two seconds together.
  let spare = 8 - separate.length
  return separate.flatMap(part => {
    if (!spare || part.shots.length < 2 || part.shots.some(s => s.fragmentOffset != null || s.speech.trim())) return [part]
    const start = Math.round(part.start * 1000)
    const end = Math.round(part.end * 1000)
    // Limit extra billed generation time to 25% of the original tier.
    const budget = part.duration * 1000 * 1.25
    let at = start
    let best: { index: number; time: number; score: number } | undefined
    for (let i = 1; i < part.shots.length; i++) {
      at += Math.round(part.shots[i - 1].seconds * 1000)
      const cut = part.shots[i].sourceCut
      const score = cut?.boundary_score ?? 0
      if (cut?.transition_in !== 'cut' || Math.round(cut.start * 1000) !== at ||
        !Number.isFinite(score) || score < .7 || (best && best.score >= score)) continue
      if (at - start < minimum || end - at < minimum || billedMs(at - start) + billedMs(end - at) > budget) continue
      best = { index: i, time: at, score }
    }
    if (!best) return [part]
    spare--
    const cut = toSeconds(best.time)
    return [
      { start: part.start, end: cut, duration: billedMs(best.time - start) / 1000, shots: part.shots.slice(0, best.index) },
      { start: cut, end: part.end, duration: billedMs(end - best.time) / 1000, shots: part.shots.slice(best.index) },
    ]
  })
}

// Redistribute edited boundaries without ever changing the source runtime.
// Round cumulative positions so fractional remainders cannot drift.
export function fitSourceShots(shots: ViralShot[], duration: number): ViralShot[] {
  const ms = Math.round(duration * 1000)
  const sum = shots.reduce((total, s) => total + s.seconds, 0)
  if (!sum || Math.round(sum * 1000) === ms) return shots
  const minMs = Math.min(100, Math.floor(ms / shots.length))
  let offset = 0
  let last = 0
  return shots.map((shot, i) => {
    offset += shot.seconds
    // Clamp each boundary, keeping space for every shot still to come.
    const latest = ms - (shots.length - i - 1) * minMs
    const next = Math.min(latest, Math.max(last + minMs, Math.round(ms * offset / sum)))
    const seconds = toSeconds(next - last)
    last = next
    return { ...shot, seconds }
  })
}
