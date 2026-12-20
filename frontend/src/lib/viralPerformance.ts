import type { InterpretedShot, ShotPerformance, ShotReport } from '@/api/videoAnalysis'
import type { ViralShot } from './viralDirection'

export interface PerformanceEdits {
  events?: ActionEvent[]
  accent?: string
  accentLanguage?: string
  tone?: string
  pauses?: string
  actionBeats?: string
}

// Seconds from the start of the shot. Preserve the actor, action and outcome
// together so the same cue can be edited, rendered and reviewed.
export interface ActionEvent { at: number; note: string }

export function validEvents(events: unknown, seconds: number): events is ActionEvent[] {
  return Array.isArray(events) && events.length <= 8 && events.every((e, i) =>
    Number.isFinite(e?.at) && e.at >= 0 && e.at < seconds && (!i || e.at > events[i - 1].at) &&
    typeof e.note === 'string' && e.note.trim().length > 0 && e.note.length <= 120)
}

export function eventPrompt(events: ActionEvent[] | undefined, start = 0, left = 0, right = Infinity) {
  const points = events?.filter(e => e.at >= left && e.at < right)
    .map(e => round(start + e.at - left) + 's ' + JSON.stringify(e.note.trim()))
  return points?.length ? 'Required actions at clip times (do not speak): ' + points.join(' → ') + '.' : ''
}

type Window = { start: number; end: number }
type Cut = Window & Pick<ShotReport, 'performance'> & Partial<Pick<ShotReport, 'transition_in' | 'boundary_score'>>

export interface ReferenceCues {
  origin: number
  scale: number
  audio: ShotPerformance['audio']
  pitch?: ShotPerformance['pitch_hz']
  motion: number[]
  energy: number[]
  quiet: Window[]
}

const round = (time: number) => Math.round(time * 1000) / 1000

export function alignedPerformance(shots: ViralShot[], cuts: Window[]) {
  let start = 0
  return shots.length > 0 && shots.length === cuts.length && shots.every((shot, i) => {
    const end = round(start + shot.seconds)
    const cut = cuts[i]
    // Container and video stream durations can differ by an audio packet.
    const tolerance = i === shots.length - 1 ? .05 : .002
    const same = !!cut && Math.abs(start - cut.start) < .002 && Math.abs(end - cut.end) <= tolerance
    start = end
    return same
  })
}

// Never import the source's transcript or substitute a different product's
// claims. The inferred accent is relevant only to the language heard.
export function applyPerformance(shots: ViralShot[], result: InterpretedShot[], language: string) {
  if (!alignedPerformance(shots, result)) return
  const clean = (value: unknown, length: number) => typeof value === 'string' ? value.trim().slice(0, length) : ''
  return shots.map((shot, i) => {
    const cue = result[i]
    const accent = clean(cue.accent, 90)
    const heard = clean(cue.language, 10).toLowerCase().split('-')[0]
    return {
      ...shot,
      ...(!shot.accent?.trim() && accent && heard === language && heard !== 'und' && {
        accent, accentLanguage: heard,
      }),
      ...(!shot.tone?.trim() && heard && heard !== 'und' && { tone: clean(cue.tone, 150) }),
      action: shot.action.trim() ? shot.action : clean(cue.action, 300),
    }
  })
}

// Keep measurements out of the editable script. Recompute on every boundary
// edit, trim or new upload, so overrides never carry stale source signals.
export function withReferenceCues(shots: ViralShot[], cuts: Cut[], followSource: boolean): ViralShot[] {
  // History stores user edits, not probe data. Restore cut confidence only
  // against the same measured timeline, including clips without audio.
  if (followSource) {
    const aligned = alignedPerformance(shots, cuts)
    shots = shots.map(({ sourceCut, ...shot }, i) => aligned ? { ...shot, sourceCut: cuts[i] } : shot)
  }
  const sourceLength = cuts.at(-1)?.end
  if (!sourceLength || !cuts.some(c => c.performance)) {
    if (!shots.some(s => s.cues)) return shots
    return shots.map(({ cues, ...shot }) => shot)
  }
  const length = shots.reduce((sum, s) => sum + s.seconds, 0)
  const mapped = !followSource && shots.every(s => cuts.some(c => c === s.sourceCut))
  let elapsed = 0
  return shots.map(({ cues: _old, ...shot }, index) => {
    const start = elapsed
    elapsed = round(start + shot.seconds)
    // In the short version, retained cuts are snapped to whole seconds.
    // Project from their original positions when the mapping is still known.
    const origin = followSource ? start : mapped ? shot.sourceCut!.start : start / length * sourceLength
    const end = followSource ? elapsed : mapped ? shots[index + 1]?.sourceCut?.start ?? sourceLength : elapsed / length * sourceLength
    if (!(end > origin)) return shot
    const parts = cuts.filter(c => c.end > origin && c.start < end && c.performance)
    if (!parts.length) return shot
    const scale = shot.seconds / (end - origin)
    const local = (s: number) => round((s - origin) * scale)
    const peaks = (field: 'motion_peaks' | 'energy_peaks') => parts.flatMap(c => c.performance![field] ?? [])
      .filter(s => s >= origin && s < end).map(local).sort((a, b) => a - b)
    const quiet = parts.flatMap(c => c.performance!.quiet ?? [])
      .filter(q => q.end > origin && q.start < end)
      .map(q => ({ start: local(Math.max(q.start, origin)), end: local(Math.min(q.end, end)) }))
      .filter(q => q.end > q.start)
    const match = parts.length === 1 && Math.abs(parts[0].start - origin) < .002 && Math.abs(parts[0].end - end) < .002
    const audio = parts.find(c => c.performance!.audio === 'mixed')?.performance?.audio ?? parts[0].performance!.audio
    return { ...shot, cues: {
      origin, scale, audio, pitch: match ? parts[0].performance?.pitch_hz : undefined,
      motion: peaks('motion_peaks'), energy: peaks('energy_peaks'), quiet,
    } }
  })
}

function entries(value?: string) {
  return value?.trim() ? value.trim().split(/[,，、;；]/).map(s => s.trim()) : []
}

function seconds(value: string) {
  return /^(?:\d+|\d*\.\d{1,3})$/.test(value) ? Number(value) : NaN
}

function readEdits(shot: ViralShot) {
  const motion = entries(shot.actionBeats).map(seconds)
  const quiet = entries(shot.pauses).map(pair => {
    const [start, end, extra] = pair.split(/\s*[-–—]\s*/).map(seconds)
    return { start, end: extra === undefined ? end : NaN }
  })
  return { motion, quiet }
}

export function validPerformance(shot: ViralShot) {
  const { motion, quiet } = readEdits(shot)
  return (!shot.events || validEvents(shot.events, shot.seconds)) &&
    motion.every((v, i) => v >= 0 && v < shot.seconds && (!i || v > motion[i - 1])) &&
    quiet.every(({ start, end }, i) => start >= 0 && end > start && end <= shot.seconds && (!i || start >= quiet[i - 1].end))
}

// Prefer authored pauses over quiet audio. Only use measured gaps long
// enough to leave room for the end of one word and the start of the next.
export function pauseWindows(shot: ViralShot) {
  if (shot.pauses?.trim()) return validPerformance(shot) ? readEdits(shot).quiet : []
  return shot.cues?.audio === 'mixed' ? shot.cues.quiet.filter(q => q.end - q.start >= .24 - 1e-6) : []
}

// A user can assign one line of dialogue to each speaking interval. Do not
// guess where to split a sentence, or repeat it in the timing instructions.
export function speechWindows(shot: ViralShot) {
  if (!shot.pauses?.trim() || !shot.speech.trim() || shot.fragmentOffset != null || !validPerformance(shot)) return []
  const windows: Window[] = []
  let cursor = 0
  for (const gap of readEdits(shot).quiet) {
    if (cursor < gap.start) windows.push({ start: cursor, end: gap.start })
    cursor = gap.end
  }
  if (cursor < shot.seconds) windows.push({ start: cursor, end: shot.seconds })
  const lines = shot.speech.trim().split(/\r?\n/)
  return windows.length === lines.length && lines.every(s => s.trim()) ? windows : []
}

// Manual cues refer to the start of the user's shot. The provider receives
// seconds from the start of its own clip, even for split continuous takes.
export function performancePrompt(shot: ViralShot, start: number, pace: boolean, action: boolean) {
  const cues = shot.cues
  const manual = readEdits(shot)
  const left = shot.fragmentOffset ?? 0
  const right = round(left + shot.seconds)
  const at = (t: number) => round(start + t - left)
  const mapTimes = (values: number[]) => values.filter(v => v >= left && v < right).map(t => at(t) + 's').join(', ')
  const quiet = (manual.quiet.length ? manual.quiet : pace ? cues?.quiet ?? [] : [])
    .filter(q => q.start < right && q.end > left)
    .map(q => at(Math.max(left, q.start)) + '-' + at(Math.min(right, q.end)) + 's').join(', ')
  const motion = mapTimes(manual.motion.length ? manual.motion : action ? cues?.motion ?? [] : [])
  const energy = pace ? mapTimes(cues?.energy ?? []) : ''
  const contour = cues?.pitch?.contour
  const delivery = (shot.fragmentWindows ?? speechWindows(shot)).map(w => at(w.start) + '-' + at(w.end) + 's').join(', ')
  const accent = shot.accent?.trim()
  const tone = shot.tone?.trim()
  return [
    accent && 'Accent: ' + JSON.stringify(accent) + '.',
    tone && 'Tone: ' + JSON.stringify(tone) + '.',
    quiet && (manual.quiet.length ? 'Pause ' : 'Quiet mix ') + quiet + '.',
    delivery && 'One spoken line per window in order: ' + delivery + '. Pace each line to fill its window once. No ad-libs.',
    eventPrompt(shot.events, start, left, right),
    motion && (manual.motion.length ? 'Action beats ' : 'Motion peaks ') + motion + '.',
    energy && 'Mix peaks ' + energy + '.',
    pace && !tone && shot.fragmentOffset == null && contour?.length === 3 && contour.every(v => v > 0)
      ? 'Mix pitch over thirds ' + contour.map(Math.round).join('/') + ' Hz.' : '',
  ].filter(Boolean).join(' ')
}
