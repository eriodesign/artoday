import type { FlowRun } from '@/api/flows'
import { isGenerationVideoModel, type ModelOption } from '@/lib/models'
import { videoCaps } from '@/lib/modelCaps'
import { viralImageLimit } from '@/lib/viralDirection'
import { directorLinks } from './viralDelivery'
import { isDirectorRun } from './viralDirector'
import { directorFilm } from './viralAutoEdit'

export interface RetryTake {
  index: number
  start: number
  end: number
  duration: number
  images: number
  continuation?: boolean
  model: string
}

export interface RetryChoice {
  model: ModelOption
  resolution: string
  from: string
  overrides: Record<string, Record<string, string>>
}

// The same-model retry also needs a fresh quote for planned continuations.
// Empty patches invalidate other failed branches without changing models.
export function directorRetry(run: FlowRun): Pick<RetryChoice, 'from' | 'overrides'> | undefined {
  if (run.status !== 'failed' || !isDirectorRun(run) || run.items?.length !== 1) return
  const failed = run.items[0].steps?.filter(s => s.status === 'failed').map(s => s.ref)
  if (!failed?.length) return
  return { from: failed[0], overrides: Object.fromEntries(failed.slice(1).map(ref => [ref, {}])) }
}

// A failed analysis stops the whole batch before the render wave. On retry
// the untouched branches will also run, using their existing models.
export function pendingViralTakes(run: FlowRun, retry: RetryTake[]): number[] {
  const steps = new Map(run.items?.[0]?.steps?.map(s => [s.ref, s.status]))
  const affected = new Set(retry.map(t => 'video' + t.index))
  const join = run.graph?.nodes?.find(n => run.graph?.outputs?.final === 'node:' + n.ref)
  for (const [ref, previous] of directorLinks(join)) if (affected.has(previous)) affected.add(ref)
  const pending: number[] = []
  for (const node of run.graph?.nodes ?? []) {
    if (node.tool !== 'generate_video' || !/^video[1-8]$/.test(node.ref) ||
      (steps.get(node.ref) === 'done' && !affected.has(node.ref))) continue
    const index = Number(node.ref.slice(-1))
    if (!retry.some(t => t.index === index)) pending.push(index)
  }
  return pending
}

// Rerun resets descendants, so require independent analysis → video → join
// branches. A modified canvas graph may have other paid descendants.
export function failedViralTakes(run: FlowRun): RetryTake[] {
  if (run.status !== 'failed' || !run.meta?.viral_video?.controls?.followSource || run.items?.length !== 1) return []
  const item = run.items[0]
  const nodes = run.graph?.nodes ?? []
  const steps = new Map(item.steps?.map(s => [s.ref, s.status]))
  const failed = [...steps].filter(([, status]) => status === 'failed').map(([ref]) => ref)
  if (failed.some(ref => !/^(?:analyze|video)[1-8]$/.test(ref))) return []
  const parts = [...new Set(failed.map(ref => Number(ref.slice(-1))))].sort((a, b) => a - b)
  if (parts.some(i => steps.get('video' + i) === 'done')) return []
  return referenceTakes(run, parts)
}

// A completed take may also be regenerated with a different compatible
// provider. Only include isolated branches with the same timing and inputs.
export function completedTakeChoices(run: FlowRun, ref: string, models: ModelOption[]) {
  if (run.status !== 'done' || run.items?.length !== 1 || !/^video[1-8]$/.test(ref)) return []
  return viralRetryChoices(referenceTakes(run, [Number(ref.slice(-1))]), models)
}

function referenceTakes(run: FlowRun, parts: number[]): RetryTake[] {
  const item = run.items[0]
  const nodes = run.graph?.nodes ?? []
  const join = nodes.find(n => n.tool === 'concat_video' && run.graph?.outputs?.final === 'node:' + n.ref)
  if (!join || !Array.isArray(join.args?.viral_durations) || nodes.some(n => n.inputs?.some(i => i.from === 'node:' + join.ref))) return []
  // Switching providers also reruns analysis. Approved previews can
  // only retry downstream videos with their existing plans.
  if (join.args.viral_preview_first && (run.status === 'done' || item.steps?.some(s =>
    s.status === 'done' && 'node:' + s.ref === join.inputs?.find(i => i.arg === 'clips')?.from))) return []
  const takes: RetryTake[] = []
  for (const index of parts) {
    const video = nodes.find(n => n.ref === 'video' + index && n.tool === 'generate_video')
    const plan = nodes.find(n => n.ref === 'analyze' + index && n.tool === 'analyze_video')
    if (!video || !plan ||
      !video.inputs?.some(i => i.from === 'node:' + plan.ref && i.arg === 'prompt_in') ||
      video.inputs.filter(i => i.arg === 'reference_videos').length !== 1 ||
      !join.inputs?.some(i => i.from === 'node:' + video.ref) ||
      nodes.some(n => n.inputs?.some(i =>
        (i.from === 'node:' + plan.ref && n !== video) || (i.from === 'node:' + video.ref && n !== join)))) return []
    const args = { ...video.args, ...item.overrides?.[video.ref] }
    const start = Number(args.reference_start)
    const end = Number(args.reference_end)
    const duration = Number(args.duration)
    const images = video.inputs.filter(i => i.arg === 'reference_images').reduce((sum, i) => {
      const pack = nodes.find(n => n.tool === 'talent_pack' && i.from === 'node:' + n.ref)
      return sum + (pack ? Math.max(1, Number(pack.args?.max_views) || 3) : 1)
    }, 0)
    if (!images || !(end > start && start >= 0 && Number.isFinite(end)) || !duration) return []
    // Director handoffs are injected at execution time, without a graph
    // edge. Reserve their slot even if a later source check skips the frame.
    const continuation = directorLinks(join).has(video.ref)
    takes.push({ index, start, end, duration, images: images + (continuation ? 1 : 0),
      ...(continuation && { continuation }), model: args.model })
  }
  return takes
}

export function viralRetryChoices(takes: RetryTake[], models: ModelOption[]): RetryChoice[] {
  if (!takes.length) return []
  const choices: RetryChoice[] = []
  for (const model of models) {
    if (!isGenerationVideoModel(model) || !model.maxReferenceVideos) continue
    const caps = videoCaps(model)
    const maxImages = viralImageLimit(model)
    if (takes.some(t => model.code === t.model || maxImages < t.images ||
      (t.continuation && model.referenceImageLimit == null) || !caps.durations.includes(t.duration) ||
      t.end - t.start > (model.maxReferenceVideoSeconds || 15) + .0001)) continue
    for (const resolution of caps.resolutions) {
      const overrides: RetryChoice['overrides'] = {}
      for (const take of takes) {
        overrides['analyze' + take.index] = { target_model: model.code }
        overrides['video' + take.index] = { model: model.code, resolution }
      }
      choices.push({ model, resolution, from: 'analyze' + takes[0].index, overrides })
    }
  }
  return choices
}

// Compare adjacent planned lines, never the presenter's identity or an
// inferred transcript. A repeated name or a short catchphrase is insufficient.
function repeatedDialogue(a: string, b: string) {
  const tokens = (line: string): string[] => line.normalize('NFKC').toLowerCase()
    .replace(/([\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}])/gu, ' $1 ')
    .match(/[\p{L}\p{M}\p{N}]+/gu) ?? []
  const left = tokens(a)
  const right = tokens(b)
  if (Math.min(left.length, right.length) < 8) return false
  const phrases = (words: string[]) => new Set(words.slice(2).map((w, i) => words[i] + ' ' + words[i + 1] + ' ' + w))
  const prior = phrases(left)
  const next = phrases(right)
  const shared = [...next].filter(p => prior.has(p)).length
  return shared >= 3 && shared >= Math.min(prior.size, next.size) * .18
}

// Repair only a verified plan → take → final chain. Reuse the same model,
// presenter and shared still. A server quote includes linked successors.
export function directorDialogueRepair(run: FlowRun): { from: string; count: number } | undefined {
  if (run.status !== 'done' || !isDirectorRun(run) || run.items?.length !== 1 || run.work_id || run.own_run === false) return
  if (directorFilm(run)?.autoEdit?.repaired) return
  const nodes = run.graph?.nodes ?? []
  const join = nodes.find(n => 'node:' + n.ref === run.graph?.outputs?.final)
  const links = directorLinks(join)
  const item = run.items[0]
  if (!item.steps?.length || item.steps.some(s => s.status !== 'done')) return
  const script = (ref: string) => {
    const plan = ref.replace(/^video/, 'analyze')
    const node = nodes.find(n => n.ref === plan)
    if (String(node?.args?.direction ?? '').includes('Spoken words (verbatim):')) return ''
    const result = item.steps?.findLast(s => s.ref === plan)?.result
    const text = result?.script ?? result?.blueprint?.script
    return typeof text === 'string' ? text : ''
  }
  for (const [ref, previous] of links) {
    if (!/^video[1-8]$/.test(ref) || !/^video[1-8]$/.test(previous)) continue
    if (!repeatedDialogue(script(previous), script(ref))) continue
    const affected = new Set([ref])
    for (const [next, prior] of links) if (affected.has(prior)) affected.add(next)
    const takes = referenceTakes(run, [...affected].map(key => Number(key.slice(5))))
    if (takes.length === affected.size) return { from: ref.replace(/^video/, 'analyze'), count: affected.size }
  }
}
