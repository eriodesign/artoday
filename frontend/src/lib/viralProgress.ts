import type { FlowItem, FlowProgress, FlowRun, FlowStep } from '@/api/flows'
import type { GraphInput } from './flowGraph'
import { publicModelText } from './models'
import { cleanError, publicStatusText } from './brand'
import { normalizeMediaUrl } from './media'
import { recordDate } from './recordTime'
import { directorLinks } from './viralDelivery'
import { t } from '@/stores/locale'

export type ViralTaskState = 'done' | 'running' | 'waiting' | 'failed' | 'cancelled' | 'paused'

interface Status {
  state: ViralTaskState
  pct: number | null
  pctSource?: FlowProgress['pct_source']
  elapsedSec: number | null
  etaSec: number | null
  detail: string
}

export interface ViralTask extends Status {
  ref: string
  title: string
  tool: string
  attempt: number
  segment: number | null
  startedAt: number | null
  updatedAt: number | null
  estimatedSec: number | null
  url?: string
  poster?: string
  script?: string
}

export interface ViralSegment extends Status {
  index: number
  title: string
  refs: string[]
  currentRef: string
  /** Source intervals and edited output intervals, in seconds. Neither uses the billed clip length. */
  start: number
  end: number
  targetStart: number
  targetEnd: number
  url?: string
  poster?: string
}

export interface ViralStage extends Status {
  id: 'sources' | 'analysis' | 'frames' | 'video' | 'join'
  title: string
  refs: string[]
  done: number
  total: number
}

export interface ViralEvent extends Pick<ViralTask, 'ref' | 'title' | 'tool' | 'state' | 'attempt' | 'segment' |
  'pct' | 'pctSource' | 'url' | 'poster' | 'script'> {
  id: string
  text: string
  at: number
}

export interface ViralProgress {
  retaking: boolean
  pct: number
  done: number
  total: number
  elapsedSec: number
  etaSec: number | null
  tasks: ViralTask[]
  stages: ViralStage[]
  segments: ViralSegment[]
  events: ViralEvent[]
}

type Node = FlowRun['nodes'][number] & { inputs?: GraphInput[] }

function timestamp(raw?: string | null) {
  const ms = raw && recordDate(raw).getTime()
  return ms && ms > 0 && Number.isFinite(ms) ? ms : null
}

function positive(n: unknown) {
  const num = Number(n)
  return Number.isFinite(num) && num > 0 ? num : null
}

function text(s: unknown) {
  return typeof s === 'string' ? s.trim() : ''
}

function checkpoint(p?: FlowProgress) {
  // Some providers report 100 before download, media validation and persistence.
  return p && positive(p.pct) ? Math.min(99, Math.round(p.pct)) : null
}

// Model labels are catalog data (often including version numbers), not UI copy.
function progressText(value: string) {
  const video = /^正在提交 (.+) 视频任务（(.+)）…$/.exec(value)
  if (video) return t('正在提交 {model} 视频任务（{spec}）…').replace('{model}', publicModelText(video[1])).replace('{spec}', video[2])
  const image = /^正在使用 (.+) 生成 (.+) 图像…$/.exec(value)
  if (image) return t('正在使用 {model} 生成 {spec} 图像…').replace('{model}', publicModelText(image[1])).replace('{spec}', image[2])
  return t(publicStatusText(value) || '执行中')
}

function taskTitle(node: Node) {
  if (node.name) return t(node.name)
  switch (node.tool) {
    case 'talent_pack': return t('出镜角色')
    case 'analyze_video': return t('拆解原片与编排脚本')
    case 'generate_image': return t('生成首帧')
    case 'generate_video': return t('生成视频')
    case 'concat_video': return t('合并音画')
    default: return node.ref
  }
}

function stepDetail(step: FlowStep) {
  if (step.status === 'failed') return t(cleanError(step.error) || '执行失败')
  if (step.tool === 'analyze_video') {
    const result = step.result
    return text(result?.hook) || text(result?.pacing) || text(result?.blueprint?.shots?.[0]?.action) || t('脚本已就绪')
  }
  return t('已完成')
}

function output(step?: FlowStep) {
  if (step?.status !== 'done') return {}
  const kind = step.tool === 'generate_video' || step.tool === 'concat_video' ? 'video' : 'image'
  const value = step.outputs?.find(v => v.url && v.kind === kind)
  if (!value?.url) return {}
  return {
    url: normalizeMediaUrl(value.url),
    poster: value.poster_url ? normalizeMediaUrl(value.poster_url) : undefined,
  }
}

// Stage checkpoints describe completed work, not a constant rate. Only extrapolate
// provider measurements. Fall back to the server quote and retire it when overdue.
function remaining(p: FlowProgress, elapsed: number | null, estimated: number | null, sinceUpdate: number | null) {
  const pct = checkpoint(p)
  if (/^排队中|上游重试中|连接中断/.test(p.text) || (sinceUpdate != null && sinceUpdate >= 60)) return null
  if (p.pct_source === 'provider' && pct && elapsed && sinceUpdate != null && elapsed > sinceUpdate) {
    const left = (elapsed - sinceUpdate) * (100 - pct) / pct - sinceUpdate
    return left > 0 ? Math.ceil(left) : null
  }
  return elapsed != null && estimated && estimated > elapsed ? Math.ceil(estimated - elapsed) : null
}

function inactive(run: FlowRun, item?: FlowItem): ViralTaskState {
  if (run.status === 'cancelled' || item?.status === 'cancelled') return 'cancelled'
  if (run.status === 'queued' || run.status === 'awaiting_confirmation' || run.status === 'running') return 'waiting'
  return 'paused'
}

function taskFor(node: Node, run: FlowRun, item: FlowItem | undefined, now: number): ViralTask {
  const saved = item?.steps?.findLast(s => s.ref === node.ref)
  const active = run.status === 'running' && (!item?.status || item.status === 'running')
    ? (item?.active_steps ?? (item?.progress ? [item.progress] : [])).find(p => p.ref === node.ref)
    : undefined
  const live = active && (!saved || (active.attempt ?? 1) > (saved.attempt ?? 1)) ? active : undefined
  const step = live ? undefined : saved
  const startedAt = timestamp(live?.started_at ?? step?.started_at)
  const updatedAt = timestamp(live?.updated_at ?? step?.finished_at)
  const end = live ? now : updatedAt
  const elapsedSec = startedAt && end ? Math.max(0, Math.floor((end - startedAt) / 1000)) : null
  const state = live ? 'running' : step?.status ?? inactive(run, item)
  const estimatedSec = positive(node.estimated_seconds)
  const etaSec = live ? remaining(live, elapsedSec, estimatedSec, updatedAt && (now - updatedAt) / 1000)
    : state === 'waiting' && run.status === 'running' ? estimatedSec : null
  const detail = live ? progressText(live.text) : step ? stepDetail(step)
    : state === 'cancelled' ? t('已取消') : state === 'paused' ? t('未执行') : t('等待中')
  const script = text(live?.draft_script) || text(step?.result?.script) || text(step?.result?.blueprint?.script)
  return {
    ref: node.ref, title: taskTitle(node), tool: node.tool, state, detail, segment: null,
    attempt: live?.attempt ?? step?.attempt ?? 1, pctSource: live?.pct_source,
    pct: state === 'done' ? 100 : state === 'waiting' ? 0 : checkpoint(live),
    startedAt, updatedAt, elapsedSec, etaSec, estimatedSec, script: script || undefined,
    ...output(step),
  }
}

// Use quoted work as the weight only when every task has a quote. Unknown live
// progress never advances by the wall clock. Legacy runs get equal node weights.
function percentage(tasks: ViralTask[]) {
  if (!tasks.length || tasks.every(task => task.pct == null)) return null
  const weighted = tasks.every(task => task.estimatedSec != null)
  let sum = 0
  let total = 0
  for (const task of tasks) {
    const weight = weighted ? task.estimatedSec! : 1
    sum += weight * (task.pct ?? 0)
    total += weight
  }
  return tasks.every(task => task.state === 'done') ? 100 : Math.min(99, Math.floor(sum / total))
}

// A continuation waits for the previous clip in edit order, even though that
// dependency is stored on the join rather than the video node. Director
// boundaries use cumulative source seconds before frame rounding.
function etaDependencies(nodes: Node[]) {
  const deps = new Map(nodes.map(node => [node.ref, node.inputs?.map(input => input.from) ?? []]))
  for (const join of nodes) {
    if (join.tool !== 'concat_video') continue
    const choices = join.args?.viral_preview_first ? join.args.viral_continuations : undefined
    for (const [ref, previous] of directorLinks(join)) deps.get(ref)?.push('node:' + previous)
    if (!choices) continue
    const clips = join.inputs?.filter(input => input.arg === 'clips' && input.from.startsWith('node:')) ?? []
    for (let i = 1; i < clips.length; i++) {
      const ref = clips[i].from.slice(5)
      // A chosen frame at time zero is also a valid continuation.
      if (choices[ref] != null) deps.get(ref)?.push(clips[i - 1].from)
    }
  }
  return deps
}

// The runner launches ready nodes together, then waits for the slowest sibling
// before starting the next wave. A queued, stalled or failed branch has no ETA.
function eta(tasks: ViralTask[], deps: Map<string, string[]>) {
  let pending = tasks.filter(task => task.state !== 'done')
  if (!pending.length || pending.some(task => task.etaSec == null)) return null
  let sec = 0
  while (pending.length) {
    const refs = new Set(pending.map(task => 'node:' + task.ref))
    const wave = pending.filter(task => !deps.get(task.ref)?.some(from => refs.has(from)))
    if (!wave.length) return null
    sec += Math.max(...wave.map(task => task.etaSec!))
    pending = pending.filter(task => !wave.includes(task))
  }
  return Math.ceil(sec)
}

// Avoid counting parallel jobs or gaps between retries twice.
function elapsed(tasks: ViralTask[], now: number) {
  const spans = tasks.flatMap(task => {
    const end = task.state === 'running' ? now : task.updatedAt
    return task.startedAt && end ? [{ start: task.startedAt, end }] : []
  }).sort((a, b) => a.start - b.start)
  let last = 0
  let total = 0
  for (const span of spans) {
    total += Math.max(0, span.end - Math.max(last, span.start))
    last = Math.max(last, span.end)
  }
  return spans.length ? Math.floor(total / 1000) : null
}

function focus(tasks: ViralTask[]) {
  return tasks.find(task => task.state === 'failed') ?? tasks.find(task => task.state === 'running') ??
    tasks.find(task => task.state !== 'done') ?? tasks[tasks.length - 1]
}

function stageList(tasks: ViralTask[], deps: Map<string, string[]>, now: number) {
  // Analysis and script writing share a single backend operation, as do
  // joining and export. Never invent a stage that has no corresponding work.
  const stages: Record<ViralStage['id'], string> = {
    sources: t('准备素材'), analysis: t('拆解原片与编排脚本'), frames: t('生成首帧'),
    video: t('生成视频'), join: t('合并音画与导出'),
  }
  const stage = (task: ViralTask): ViralStage['id'] => {
    if (task.tool === 'analyze_video') return 'analysis'
    if (task.tool === 'generate_image' && task.ref !== 'look') return 'frames'
    if (task.tool === 'generate_video') return 'video'
    if (task.tool === 'concat_video') return 'join'
    return 'sources'
  }
  return (Object.keys(stages) as ViralStage['id'][]).flatMap(id => {
    const children = tasks.filter(task => stage(task) === id)
    if (!children.length) return []
    const current = focus(children)
    return [{
      id, title: stages[id], refs: children.map(task => task.ref), detail: current.detail,
      state: current.state, pct: percentage(children), elapsedSec: elapsed(children, now), etaSec: eta(children, deps),
      done: children.filter(task => task.state === 'done').length, total: children.length,
    }]
  })
}

function segmentList(run: FlowRun, tasks: ViralTask[], nodes: Node[], deps: Map<string, string[]>, now: number) {
  const item = run.items?.[0]
  const join = nodes.find(n => n.tool === 'concat_video')
  const durations = join?.args?.viral_durations ?? join?.args?.viral_shot_durations
  const shots = run.meta?.viral_shot_remake?.shots
  const videos = nodes.filter(n => n.tool === 'generate_video')
  const ordered = join?.inputs?.flatMap(input =>
    videos.filter(v => input.from === 'node:' + v.ref && input.arg === 'clips')) ?? []
  const ends = videos.length ? (ordered.length === videos.length ? ordered : videos)
    : nodes.filter(n => n.tool === 'generate_image' && n.ref !== 'look')
  let cursor = 0
  const segments: ViralSegment[] = []
  for (const [i, node] of ends.entries()) {
    const index = i + 1
    const args = node.args
    const frame = node.inputs?.find(input => /^slot:(?:frame_\d+|keyframe)$/.test(input.from))?.from.slice(5)
    const frameIndex = frame?.startsWith('frame_') ? Number(frame.slice(6)) - 1 : i
    const shot = Array.isArray(shots) ? shots[frameIndex] : undefined
    const single = ends.length === 1 && !join
    const rawStart = args?.reference_start ?? shot?.start
    const start = rawStart === 0 ? 0 : positive(rawStart) ?? cursor
    const end = positive(args?.reference_end ?? shot?.end)
    const length = positive(durations?.[i]) ?? (end && end > start ? end - start : null) ??
      positive(shot?.seconds) ?? positive(args?.duration) ?? (single ? positive(run.meta?.viral_video?.duration) : null)
    if (!length) continue
    const targetStart = cursor
    cursor = Math.round((targetStart + length) * 1000) / 1000

    // Source analysis, optional keyframe, and video belong to one take. Shared
    // identity/look nodes and the final join are never assigned to a take.
    const branch = tasks.filter(task => task.ref === node.ref ||
      (task.tool === 'analyze_video' || task.ref === 'keyframe') &&
      (single || node.inputs?.some(input => input.from === 'node:' + task.ref) ||
        task.ref === 'analyze' + node.ref.replace(/^video/, '')))
    for (const task of branch) task.segment = index
    const current = focus(branch)
    const outputTask = branch.find(task => task.ref === node.ref)!
    const savedFrame = frame && item?.inputs?.[frame]?.find(v => v.kind === 'image')?.url
    const still = branch.find(task => task.tool === 'generate_image')?.url
    const plan = branch.find(task => task.tool === 'analyze_video')
    const result = plan && item?.steps?.findLast(s => s.ref === plan.ref && s.status === 'done')?.result
    const sourceLength = single ? positive(args?.reference_video_seconds ?? run.meta?.viral_video?.clip_duration) : null
    segments.push({
      index, refs: branch.map(task => task.ref), currentRef: current.ref,
      title: text(result?.blueprint?.shots?.[0]?.action) || text(shot?.action) || outputTask.title,
      start, end: end && end > start ? end : sourceLength ?? cursor,
      targetStart, targetEnd: cursor, state: current.state, detail: current.detail,
      pct: current.pct, pctSource: current.pctSource, elapsedSec: elapsed(branch, now), etaSec: eta(branch, deps),
      url: node.tool === 'generate_video' ? outputTask.url : undefined,
      poster: outputTask.poster || still || (savedFrame ? normalizeMediaUrl(savedFrame) : undefined),
    })
  }
  return segments
}

function eventList(run: FlowRun, item: FlowItem | undefined, tasks: ViralTask[], retaking: boolean) {
  const events = new Map<string, ViralEvent>()
  for (const task of tasks) {
    const { ref, title, tool, segment, attempt } = task
    const base = { ref, title, tool, segment }
    const lastUpdate = new Map<number, number>()
    const progress = (p: FlowProgress, draft?: string) => {
      const at = timestamp(p.updated_at) ?? timestamp(p.started_at) ?? 0
      lastUpdate.set(p.attempt ?? attempt, at)
      const pct = checkpoint(p)
      const id = [run.id, ref, p.attempt ?? attempt, draft ? 'script' : [at, pct, p.text].join(':')].join(':')
      events.set(id, {
        ...base, id, at, state: 'running', text: retaking && p.attempt === 2
          ? t('自动补拍中') + ' · ' + progressText(p.text) : progressText(p.text), pct, pctSource: p.pct_source,
        attempt: p.attempt ?? attempt, script: draft,
      })
    }
    const current = task.state === 'running' ? item?.active_steps?.find(p => p.ref === ref) ?? item?.progress : undefined
    for (const event of item?.progress_events ?? []) {
      if (event.ref !== ref || (event.attempt && event.attempt > attempt)) continue
      // Draft tokens update the current snapshot timestamp but do not append
      // new history entries. Keep one stable feed line for this checkpoint.
      if (current && current.attempt === event.attempt && current.text === event.text && current.pct === event.pct) continue
      progress(event)
    }
    if (current) progress(current, task.script)
    for (const step of item?.steps ?? []) {
      if (step.ref !== ref || (retaking && step.tool === 'concat_video')) continue
      const id = [run.id, ref, step.attempt ?? 1, step.status].join(':')
      const script = text(step.result?.script) || text(step.result?.blueprint?.script)
      // SQL step timestamps lose fractions of a second. Keep the terminal
      // event after its own last high-resolution checkpoint in the live feed.
      const at = Math.max(timestamp(step.finished_at) ?? timestamp(step.started_at) ?? 0, lastUpdate.get(step.attempt ?? 1) ?? 0)
      events.set(id, {
        ...base, id, attempt: step.attempt ?? 1, at,
        state: step.status, text: stepDetail(step), pct: step.status === 'done' ? 100 : null,
        script: script || undefined, ...output(step),
      })
    }
  }
  return Array.from(events.values()).sort((a, b) => a.at - b.at)
}

/** A direct C44 run contains one item; parallel work lives in its graph branches. */
export function buildViralProgress(run: FlowRun, nowMs = Date.now(), estimateMinutes?: number): ViralProgress {
  const item = run.items?.[0]
  const estimates = new Map(run.nodes?.map(node => [node.ref, node.estimated_seconds]))
  const nodes: Node[] = (run.graph?.nodes?.length ? run.graph.nodes : run.nodes ?? []).map(node => ({
    ...node, args: { ...node.args, ...item?.overrides?.[node.ref] }, estimated_seconds: estimates.get(node.ref),
  }))
  const tasks = nodes.map(node => taskFor(node, run, item, nowMs))
  // The first edit stays persisted until the second pass wins. Do not
  // present that saved join as complete, or omit its second render from ETA.
  const join = nodes.find(n => n.tool === 'concat_video' && n.args?.viral_director === true &&
    n.args.viral_retake_once === true)
  const retake = join && (item?.attempts ?? 1) === 1 ? tasks.find(task =>
    task.state === 'running' && task.attempt === 2 && (task.tool === 'generate_video' || task.ref === join.ref)) : undefined
  if (join && retake) {
    retake.detail = t('自动补拍中') + ' · ' + retake.detail
    if (retake.tool === 'generate_video') {
      tasks[nodes.indexOf(join)] = taskFor(join, run, undefined, nowMs)
    }
  }
  // Preview runs stop at the first clip. Its approval token is private, so
  // infer the initial gate only while that first clip has not been produced.
  const preview = nodes.find(node => node.tool === 'concat_video' && node.args?.viral_preview_first === true)
  const first = preview?.inputs?.find(input => input.arg === 'clips')?.from
  const blocked = new Set<ViralTask>()
  if (first && tasks.some(task => 'node:' + task.ref === first && task.state !== 'done')) {
    for (const task of tasks) {
      if (task.state === 'waiting' && (task.ref === preview?.ref || task.tool === 'generate_video' && 'node:' + task.ref !== first)) {
        task.etaSec = null
        task.detail = t('生成首段后暂停，确认后再做其余片段。')
        blocked.add(task)
      }
    }
  }
  const deps = etaDependencies(nodes)
  const segments = segmentList(run, tasks, nodes, deps, nowMs)
  const done = tasks.filter(task => task.state === 'done').length
  const queued = run.status === 'queued' || run.status === 'awaiting_confirmation'
  const start = queued ? timestamp(run.created_at)
    : timestamp(item?.started_at) ?? timestamp(run.started_at) ?? timestamp(run.created_at)
  const end = queued || run.status === 'running' ? nowMs : timestamp(item?.finished_at) ?? timestamp(run.finished_at)
  const elapsedSec = start && end ? Math.max(0, Math.floor((end - start) / 1000)) : elapsed(tasks, nowMs) ?? 0
  const quoted = positive(estimateMinutes)
  const fallback = quoted && quoted * 60 > elapsedSec && tasks.every(task => !task.estimatedSec && task.state !== 'failed')
    ? Math.ceil(quoted * 60 - elapsedSec) : null
  const etaSec = run.status === 'running' ? eta(tasks.filter(task => !blocked.has(task)), deps) ?? fallback : null
  const pct = percentage(tasks) ?? 0
  return {
    retaking: !!retake, tasks, segments, stages: stageList(tasks, deps, nowMs), events: eventList(run, item, tasks, !!retake),
    pct: run.status === 'done' ? pct : Math.min(99, pct),
    done, total: tasks.length, elapsedSec, etaSec,
  }
}
