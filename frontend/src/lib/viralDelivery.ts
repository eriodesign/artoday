import type { FlowItem, FlowRun } from '@/api/flows'
import type { GraphNode } from './flowGraph'
import { validEvents, type ActionEvent } from './viralPerformance'

export type DeliveryShot = {
  start: number
  end: number
  action: string
  speech: string
  events: ActionEvent[]
}

type Run = Pick<FlowRun, 'graph'> & Partial<Pick<FlowRun, 'meta'>>
type Item = Pick<FlowItem, 'steps' | 'overrides'>

export function joinDurations(args: Record<string, unknown>) {
  return args.viral_shot_durations ?? args.viral_durations
}

// Match the server's planned links, in join order, before rounding to frames.
// Reruns invalidate a successor even when the previous render skipped its
// handoff after inspecting the source. Never infer this from saved outputs.
export function directorLinks(join?: Partial<Pick<GraphNode, 'tool' | 'args' | 'inputs'>>) {
  const links = new Map<string, string>()
  const at = join?.args?.viral_continuous_at
  const durations = join?.args ? joinDurations(join.args) : undefined
  const allowed = join?.args?.viral_director === true || Array.isArray(join?.args?.viral_shot_durations)
  if (join?.tool !== 'concat_video' || !allowed ||
      !Array.isArray(at) || !at.length || !Array.isArray(durations)) return links
  const clips = join.inputs?.filter(i => i.arg === 'clips') ?? []
  let elapsed = 0
  let next = 0
  for (let i = 1; i < clips.length; i++) {
    elapsed += durations[i - 1]
    if (typeof at[next] === 'number' && Math.abs(elapsed - at[next]) <= .005) {
      links.set(clips[i].from.slice(5), clips[i - 1].from.slice(5))
      next++
    }
  }
  return links
}

// Source, model take and edit clocks need not coincide. In particular, the
// three opening shots of a dialogue may share a single billable take.
export function deliveryPlan(run: Run, item: Item) {
  const nodes = run.graph?.nodes ?? []
  const final = nodes.find(n => 'node:' + n.ref === run.graph?.outputs?.final)
  if (!final || !['concat_video', 'generate_video'].includes(final.tool)) return
  const result = item.steps?.findLast(s => s.ref === final.ref && s.status === 'done')?.result
  const args = { ...final.args, ...item.overrides?.[final.ref] }
  const fps = [24, 25, 30].includes(args.fps) ? Number(args.fps) : 30
  const meta = run.meta?.viral_video
  const lengths = joinDurations(args)
  const duration = Number(result?.duration) || (Array.isArray(lengths) && lengths.every(n => Number.isFinite(n) && n > 0)
    ? lengths.reduce((a, b) => a + b, 0) : Number(meta?.duration ?? args.duration))
  if (!Number.isFinite(duration) || duration <= 0 || duration > 120.25) return
  const quantize = (t: number) => Math.round(t * fps) / fps
  let cursor = 0
  const clips = final.tool === 'concat_video' ? final.inputs?.filter(i => i.arg === 'clips') ?? []
    : [{ from: 'node:' + final.ref }]
  const timed = Array.isArray(lengths) && lengths.length === clips.length &&
    lengths.every(n => Number.isFinite(n) && n > 0) && Math.abs(lengths.reduce((a, b) => a + b, 0) - duration) < .08
  const intervals: { start: number; end: number }[] = []
  const takes = (timed || final.tool === 'generate_video' ? clips : []).flatMap((input, i) => {
    const node = nodes.find(n => 'node:' + n.ref === input.from && n.tool === 'generate_video')
    const start = quantize(cursor)
    cursor += Array.isArray(lengths) ? Number(lengths[i]) : duration
    const end = quantize(cursor)
    if (end <= start) return []
    intervals.push({ start, end })
    // Consent is bound to the original clip. It can be inspected and
    // re-edited but cannot be replaced under that approval.
    if (i === 0 && final.args?.viral_preview_first === true) return []
    // A rerun propagates to all descendants. Never label a reused take, a
    // linked continuation or an edit with downstream work as a local retake.
    if (!node || clips.some((other, j) => i !== j && other.from === input.from) ||
        nodes.some(n => n.inputs?.some(i => i.from === 'node:' + final.ref ||
          (n !== final && i.from === input.from)))) return []
    return [{ ref: node.ref, start, end }]
  })
  const saved = run.meta?.viral_shot_remake?.shots ?? meta?.controls?.shots
  const shots: DeliveryShot[] = []
  cursor = 0
  if (Array.isArray(saved) && saved.length <= 120) for (const s of saved) {
    if (!Number.isFinite(s?.seconds) || s.seconds < .05) { shots.length = 0; break }
    const start = quantize(cursor)
    cursor += s.seconds
    const end = quantize(cursor)
    const action = typeof s.action === 'string' ? s.action : ''
    const speech = typeof s.speech === 'string' ? s.speech : ''
    const events = validEvents(s.events, s.seconds) && s.events.length ? s.events :
      typeof s.actionBeats === 'string' ? s.actionBeats.split(/[,，、;；]/).filter((p: string) => p.trim())
        .map(Number).filter((at: number) => at >= 0 && at < s.seconds).slice(0, 8)
        .map((at: number) => ({ at, note: action })) : []
    shots.push({ start, end, action, speech, events })
  }
  if (!shots.length || Math.abs(cursor - duration) > .08 || quantize(duration) <= shots.at(-1)!.start) {
    shots.length = 0
    if (intervals.length && Math.abs(intervals.at(-1)!.end - duration) < .08) {
      for (const { start, end } of intervals) shots.push({ start, end, action: '', speech: '', events: [] })
    } else shots.push({ start: 0, end: duration, action: '', speech: '', events: [] })
  }
  shots.at(-1)!.end = quantize(duration)
  // Never quote an apparently local segment if a planned successor cannot
  // be mapped to its own editable take.
  const editable = final.args?.viral_director === true && takes.length !== clips.length ? [] : takes
  return { final, shots, takes: editable, duration, fps }
}

export function takeAt(takes: { ref: string; start: number; end: number }[], at: number) {
  return takes.find(t => t.start <= at && at < t.end)
}

// Reports describe detected source shots. A saved script, a merged take and
// the detector can use three different shot numbers at the same instant.
export function reviewAt(film: NonNullable<ReturnType<typeof deliveryPlan>>, at: number) {
  const index = film.shots.findIndex(s => s.start <= at && at < s.end)
  const take = index < 0 ? undefined : takeAt(film.takes, at)
  if (!take) return { index, take, shared: [], range: undefined }
  const first = film.takes.indexOf(take)
  let last = first
  const links = directorLinks(film.final)
  while (last + 1 < film.takes.length && links.get(film.takes[last + 1].ref) === film.takes[last].ref) last++
  const through = (end: number) => film.shots.flatMap((s, i) => s.start < end && s.end > take.start ? [i] : [])
  const end = film.takes[last].end
  const range = { start: take.start, end, first: first + 1, last: last + 1, count: last - first + 1, affected: through(end) }
  return { index, take, shared: through(take.end), range }
}

export function timelineArgs(n: Pick<GraphNode, 'args' | 'tool'>) {
  return n.tool === 'concat_video' && n.args?.mute_audio == null && ['mute', 'source'].includes(n.args?.audio_mode)
    ? { ...n.args, mute_audio: true } : n.args
}

// Never put an event rounded up to a cut into the next take. An untimed
// shot asks about its principal action and cannot supply a timing verdict.
export function actionTargets(shots: DeliveryShot[]) {
  return shots.flatMap((s, i) => s.events.length
    ? s.events.map(e => ({ shot: i + 1, at: Math.min(s.end - .001, s.start + e.at), note: e.note }))
    : [{ shot: i + 1, at: (s.start + s.end) / 2, untimed: true, note: Array.from(s.action).slice(0, 160).join('') }])
}

export function takeTiming(result: unknown) {
  const rows = (result as { take_timing?: unknown })?.take_timing
  return Array.isArray(rows) ? rows.flatMap(row => {
    const { take, source_in: start, source_out: end, rate, check_tail: check } = row ?? {}
    return Number.isInteger(take) && take >= 1 && Number.isFinite(start) && start >= 0 &&
      Number.isFinite(end) && end > start && Number.isFinite(rate) && rate >= 1 && rate <= 1.201
      ? [{ take: Number(take), start: Number(start), end: Number(end), rate: Number(rate), check: check === true }] : []
  }) : []
}
