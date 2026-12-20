import type { FlowRun } from '@/api/flows'
import type { ServerGraph } from './flowGraph'
import type { ModelOption } from './models'

type Choices = Record<string, number | 'tail'>
type Approval = Record<string, { viral_approve_first: string; viral_continuations?: Choices }>

// The join is in edit order even when the scheduler starts independent takes
// concurrently. A boundary inside a scripted shot is a likely forced split.
export function continuationOptions(run: FlowRun, models: ModelOption[]) {
  const join = fittingJoin(run.graph)
  if (!join || !requestedFirstTake(run)) return []
  const shots = run.meta?.viral_video?.controls?.shots
  let clock = 0
  const edges: number[] = []
  for (const shot of Array.isArray(shots) ? shots : []) {
    if (!Number.isFinite(shot?.seconds) || shot.seconds <= 0) { edges.length = 0; break }
    edges.push(clock += shot.seconds)
  }
  const lengths: number[] = join.args.viral_durations
  const valid = edges.length > 0 && Math.abs(clock - lengths.reduce((a, b) => a + b, 0)) < .05
  let at = 0
  return join.inputs.slice(1).flatMap((link, i) => {
    at += lengths[i]
    const target = run.graph?.nodes.find(n => link.from === 'node:' + n.ref && n.tool === 'generate_video')
    if (!target || !Number.isFinite(at)) return []
    const limit = models.find(m => m.code === target.args.model)?.referenceImageLimit
    const images = target.inputs.filter(input => input.arg === 'reference_images').length
    const available = limit != null && images < Math.min(16, limit)
    return [{ ref: target.ref, at, index: i + 1, available,
      suggested: available && valid && !edges.some(t => Math.abs(t - at) <= .05) }]
  })
}

export function firstApproval(from: string, token: string, choices: Choices = {}): Approval {
  return { [from]: { viral_approve_first: token,
    ...(Object.keys(choices).length && { viral_continuations: { ...choices } }) } }
}

// Pausing is an execution option for this direct run, not a different recipe.
function fittingJoin(graph?: ServerGraph) {
  const join = graph?.nodes.find(n => n.tool === 'concat_video' && graph.outputs?.final === 'node:' + n.ref)
  if (!join || !Array.isArray(join.args?.viral_durations) || join.args.viral_durations.length < 2 ||
      join.inputs?.length !== join.args.viral_durations.length) return
  if (!graph?.nodes.some(n => n.ref === 'look' && n.tool === 'generate_image')) return
  return join
}

export function withFirstTakePreview(graph: ServerGraph): ServerGraph {
  const join = fittingJoin(graph)
  if (!join || join.args.viral_director) throw new Error('当前任务不支持首段预览')
  return { ...graph, nodes: graph.nodes.map(n => n !== join ? n :
    { ...n, args: { ...n.args, viral_preview_first: true } }) }
}

export function requestedFirstTake(run?: FlowRun | null) {
  return fittingJoin(run?.graph)?.args.viral_preview_first === true
}

export function pendingFirstTake(run?: FlowRun | null, models: ModelOption[] = []) {
  if (run?.app_id !== 'viral-video' || run.status !== 'done' || run.work_id || run.own_run === false ||
      run.items?.length !== 1 || run.items[0].status !== 'needs_review') return
  const item = run.items[0]
  const qa = item.qa?.viral_preview
  const join = fittingJoin(run.graph)
  if (!join || join.args.viral_preview_first !== true || item.final?.length || qa?.join !== join.ref ||
      !qa.token || typeof qa.token !== 'string' || typeof qa.ref !== 'string' ||
      join.inputs[0].from !== 'node:' + qa.ref || join.inputs[0].arg !== 'clips') return
  // Never show a later clip or a finished edit under a first-take approval.
  if (item.steps?.some(s => s.status === 'done' && (s.ref === join.ref || (s.tool === 'generate_video' && s.ref !== qa.ref)))) return
  const step = item.steps?.findLast(s => s.ref === qa.ref && s.tool === 'generate_video')
  if (step?.status !== 'done') return
  const output = step.outputs?.find(v => v.kind === 'video' && v.url)
  if (!output?.url) return
  return {
    ...(run.meta?.viral_video?.controls?.continuity === true && {
      guide: item.steps?.findLast(s => s.ref === 'look' && s.status === 'done')?.outputs?.find(v => v.kind === 'image')?.url,
    }),
    output, token: qa.token as string, runId: run.id, index: item.index,
    from: join.ref, overrides: firstApproval(join.ref, qa.token), boundaries: continuationOptions(run, models),
  }
}
