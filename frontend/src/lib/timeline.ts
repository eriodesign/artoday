import type { OpInput } from '@/types/board'

/** Seconds in the source for trim, seconds in the rendered film for placement. */
export interface ClipEdit {
  spokenWords?: import('@/api/videoAnalysis').SpeechCheckWord[]
  layers?: import('./film/layers').FilmLayer[]
  /** Transition into this clip from the previous shot (first clip ignores it). */
  transitionIn?: import('./film/transitions').TransitionSpec
  /** Fake camera move: constant zoom/pan rate per second, or keyframed moves. */
  camera?: import('./film/camera').CameraSpec
  trimIn?: number
  trimOut?: number
  /** Absolute source cut from a timed render. Keep it when a new take has a slightly different duration. */
  sourceEnd?: number
  rate?: number
  gain?: number
  fade?: number
  /** Keep a continuous picture/audio envelope when splitting a faded clip. */
  fadeWindow?: { offset: number; duration: number }
  look?: 'warm' | 'cool' | 'mono' | ''
  at?: number
  length?: number
}

export type Segment = { duration: number; edit?: ClipEdit; memberDurations?: number[] }
export type Range = {
  at: number; length: number; from: number; rate: number; gain: number; fade: number
  fadeWindow?: ClipEdit['fadeWindow']
}
export const videoTracks = ['clips', 'cutaway', 'soundtrack'] as const

/** Materialize server cuts once on the wires, so reordering or splitting a shot moves its edit too. */
export function importTimelineCuts(inputs: OpInput[], durations: unknown): OpInput[] {
  if (!Array.isArray(durations) || durations.length !== inputs.filter(i => i.port === 'clips').length
    || !durations.every(s => Number.isFinite(s) && s > 0) || inputs.some(i => i.port === 'clips' && i.edit)) return inputs
  let index = 0
  return inputs.map(i => i.port === 'clips'
    ? { ...i, subtitle: i.subtitle ?? '', edit: { sourceEnd: durations[index++] } }
    : i)
}

function numberIn(value: number | undefined, fallback: number, min: number, max: number) {
  const n = value ?? fallback
  if (!Number.isFinite(n) || n < min || n > max) throw new Error('请检查时间轴参数')
  return n
}

export function segmentRange({ duration, edit = {} }: Segment, at = 0): Range {
  if (!Number.isFinite(duration) || duration <= 0) throw new Error('裁切后没有可用片段')
  const rate = numberIn(edit.rate, 1, 0.25, 4)
  const from = numberIn(edit.trimIn, 0, 0, duration)
  // A 15.15 s source shot may be backed by a 15 s render. Hold the last frame as on the server.
  const end = edit.sourceEnd != null ? numberIn(edit.sourceEnd, duration, 0, duration + 0.25)
    : duration - numberIn(edit.trimOut, 0, 0, duration)
  const length = (end - from) / rate
  if (!Number.isFinite(length) || length < 0.05 - 1e-9) throw new Error('裁切后没有可用片段')
  const window = edit.fadeWindow
  const fadeWindow = window && Number.isFinite(window.offset) && window.offset >= 0 && Number.isFinite(window.duration)
    && window.offset + length <= window.duration + 1e-6 ? window : undefined
  return {
    at, length, from, rate, gain: numberIn(edit.gain, 1, 0, 2),
    fade: Math.min((fadeWindow?.duration ?? length) / 2, numberIn(edit.fade, 0, 0, 5)),
    ...(fadeWindow && { fadeWindow }),
  }
}

export function fadeAt(span: Range, elapsed: number) {
  if (!span.fade) return 1
  const at = elapsed + (span.fadeWindow?.offset ?? 0)
  const duration = span.fadeWindow?.duration ?? span.length
  return Math.max(0, Math.min(1, at / span.fade, (duration - at) / span.fade))
}

/** Offline audio uses the same envelope as live playback, including cuts inside a ramp. */
export function scheduleFade(gain: AudioParam, span: Range) {
  gain.setValueAtTime(span.gain * fadeAt(span, 0), span.at)
  if (!span.fade) return
  const { offset, duration } = span.fadeWindow ?? { offset: 0, duration: span.length }
  const rise = span.fade - offset
  const fall = duration - span.fade - offset
  if (rise > 0 && rise < span.length) gain.linearRampToValueAtTime(span.gain, span.at + rise)
  if (fall > Math.max(0, rise) && fall < span.length) gain.setValueAtTime(span.gain, span.at + fall)
  gain.linearRampToValueAtTime(span.gain * fadeAt(span, span.length), span.at + span.length)
}

export function pictureStyle(look: ClipEdit['look'], span: Range, elapsed: number) {
  const opacity = fadeAt(span, elapsed)
  const filter = look === 'mono' ? 'grayscale(1)' : look === 'warm' ? 'sepia(.27) saturate(1.14)'
    : look === 'cool' ? 'saturate(.85) hue-rotate(12deg)' : 'none'
  return { opacity, filter }
}

// Keep track order stable for the inspector. Sort only an index for per-frame lookups.
const insertOrders = new WeakMap<Range[], number[]>()
function byStart(ranges: Range[]) {
  const order = ranges.map((_, i) => i).sort((a, b) => ranges[a].at - ranges[b].at)
  insertOrders.set(ranges, order)
  return order
}

function latestStart(ranges: Range[], at: number, order?: number[]) {
  let lo = 0, hi = ranges.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (ranges[order?.[mid] ?? mid].at <= at + 1e-9) lo = mid + 1
    else hi = mid
  }
  return order?.[lo - 1] ?? lo - 1
}

export function pictureAt(plan: ReturnType<typeof arrangeTimeline>, time: number) {
  const at = Math.max(0, Math.min(plan.duration - 0.001, time || 0))
  const index = latestStart(plan.main, at)
  const candidate = latestStart(plan.inserts, at, insertOrders.get(plan.inserts) ?? byStart(plan.inserts))
  const insert = plan.inserts[candidate]
  const overlay = insert && at < insert.at + insert.length - 1e-9 ? candidate : -1
  const range = plan.inserts[overlay] ?? plan.main[index]
  return { index, overlay, elapsed: Math.max(0, at - plan.main[index].at), rate: range.rate,
    position: range.from + Math.max(0, at - range.at) * range.rate }
}

/** Prefer the next available gap, falling back to a full-length gap before the selection. */
export function freeInsertAt(inserts: Range[], duration: number, length: number, after: number) {
  let cursor = 0
  let earlier: number | undefined
  for (const { at, length: used } of [...inserts].sort((a, b) => a.at - b.at)) {
    if (Math.max(cursor, after) + length <= at + 1e-9) return Math.max(cursor, after)
    if (cursor + length <= at + 1e-9) earlier ??= cursor
    cursor = Math.max(cursor, at + used)
  }
  if (Math.max(cursor, after) + length <= duration + 1e-9) return Math.max(cursor, after)
  return earlier ?? (cursor + length <= duration + 1e-9 ? cursor : undefined)
}

/** The main track is the clock. Inserts can span cuts, never extend or reorder speech. */
export function arrangeTimeline(clips: Segment[], overlays: Segment[] = [], audio?: Segment) {
  let duration = 0
  let second: Range | undefined
  const main = clips.map((clip, i): Range & { members?: Range[] } => {
    const at = duration
    // The editor can collapse a batch onto a single wire. Export applies trims to each member.
    if (clip.memberDurations?.length) {
      const members = clip.memberDurations.map(seconds => {
        const range = segmentRange({ duration: seconds, edit: clip.edit }, duration)
        duration += range.length
        return range
      })
      if (!i) second = members[1]
      if (i === 1) second ??= members[0]
      return { ...members[0], at, length: duration - at, members }
    }
    const range = segmentRange(clip, duration)
    duration += range.length
    return range
  })
  if (!main.length) throw new Error('请添加视频片段')
  function place(source: Segment, picture: boolean) {
    const range = segmentRange(source)
    delete range.fadeWindow
    const edit = source.edit ?? {}
    const anchor = second ?? main[1] ?? main[0]
    // Old UGC projects played the middle half of the detail over the second shot.
    if (picture && edit.at == null && edit.length == null) {
      const rate = range.length / anchor.length * range.rate
      // A new source can be much longer or shorter than the anchor. Center a
      // playable excerpt at its own speed rather than making the track invalid.
      if (rate < 0.25 || rate > 4 || anchor.length < .1) {
        const length = Math.min(range.length, Math.max(.05, anchor.length / 2))
        return { ...range, at: anchor.at + (anchor.length - length) / 2, length,
          from: range.from + (range.length - length) * range.rate / 2, gain: 0 }
      }
      return { ...range, at: anchor.at + anchor.length / 4, length: anchor.length / 2,
        from: range.from + range.length * range.rate / 4, rate, gain: 0 }
    }
    const at = numberIn(edit.at, 0, 0, duration)
    const length = numberIn(edit.length, Math.min(range.length, duration - at), 0.05, range.length + 0.001)
    if (at + length > duration + 0.001) throw new Error('覆盖范围超出成片时长')
    return { ...range, at, length, fade: Math.min(range.fade, length / 2), gain: picture ? 0 : range.gain }
  }
  const inserts = overlays.map(o => place(o, true))
  if (inserts.length > 1) {
    const placed = inserts.filter((_, i) => overlays[i].edit?.at != null || overlays[i].edit?.length != null)
    for (const [i, range] of inserts.entries()) {
      if (overlays[i].edit?.at != null || overlays[i].edit?.length != null) continue
      const at = freeInsertAt(placed, duration, range.length, range.at)
      if (at == null) throw new Error('画面覆盖时段不能重叠')
      range.at = at
      placed.push(range)
    }
  }
  const order = byStart(inserts)
  for (let i = 1; i < order.length; i++) {
    const prev = inserts[order[i - 1]]
    if (inserts[order[i]].at < prev.at + prev.length - 0.001) throw new Error('画面覆盖时段不能重叠')
  }
  return { main, inserts, sound: audio && place(audio, false), duration }
}

/** Keep the exact connection (and its metadata), including multiple uses of one take. */
export function timelineSources(inputs: OpInput[], resolve: (i: OpInput) => string[]) {
  const track = (port: string) => inputs.filter(i => i.port === port).flatMap(input => {
    const ids = resolve(input)
    if (!ids.length) throw new Error('视频素材已失效，请重新连接')
    return ids.map(id => ({ id, edit: input.edit, subtitle: input.subtitle ?? '' }))
  })
  const main = track('clips')
  const inserts = track('cutaway')
  const sound = track('soundtrack')
  if (sound.length > 1 || !main.length) throw new Error('请检查时间轴参数')
  return { main, inserts, sound: sound[0] }
}
