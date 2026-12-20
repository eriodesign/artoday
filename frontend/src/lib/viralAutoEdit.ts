import type { FlowRun } from '@/api/flows'

// Only the current, downloadable file can supply a verdict. A manual rejoin
// may retain old plans, measurements, or a previous file under the same run ID.
export function directorFilm(run: FlowRun) {
  const item = run.items?.[0]
  if (run.app_id !== 'viral-video' || run.status !== 'done' || !item || run.items?.length !== 1) return
  const join = run.graph?.nodes?.find(n => n.tool === 'concat_video' && n.args?.viral_director === true &&
    run.graph.outputs?.final === 'node:' + n.ref)
  const step = join && item.steps?.findLast(s => s.ref === join.ref)
  const final = item.final?.find(v => v.kind === 'video')?.url
  if (!join || !final || !step || step.status !== 'done' || step.tool !== join.tool ||
    step.result?.url !== final || step.outputs?.find(v => v.kind === 'video')?.url !== final) return
  const report = step.result.viral_director
  if (!report) return
  const clips = join.inputs?.filter(i => i.arg === 'clips') ?? []
  const edit = report.auto_edit
  const autoEdit = summarizeEdit(edit, clips.length, step.result.duration)
  return { item, clips, report, review: step.result.viral_review, autoEdit }
}

const speechStates = ['verified', 'repaired', 'attention', 'unavailable', 'none'] as const
const lipSyncStates = ['voiceover', 'aligned', 'unverified'] as const
export const actionVerdictLabels = {
  match: '动作相符', drift: '时间偏移', different: '动作不同', missing: '未看到动作', unclear: '证据不足',
}
const actionNames: Record<string, string> = {
  turn_back_left_lane: '左侧转身回正', turn_back_right_lane: '右侧转身回正', pose_left_lane: '左侧姿态', pose_right_lane: '右侧姿态',
  turn_left: '向左转', turn_right: '向右转', tilt_left: '向左倾', tilt_right: '向右倾', look_down: '低头',
  approach: '靠近镜头', hair_sweep_left: '向左拨发', hair_sweep_right: '向右拨发', hand_over_head: '手掠过头顶',
}
type Observation = {
  action: string
  start: number
  end: number
  observed?: number
  evidence: string
  status: keyof typeof actionVerdictLabels
}

// Unreadable events still count against coverage. A motion spike or an empty
// evidence string is never a verified action, even if marked as a match.
function summarizeEdit(edit: Record<string, unknown> | undefined, clips: number, duration?: number) {
  if (!edit || typeof edit.duration !== 'number' || !(edit.duration > 0 && edit.duration <= 180) ||
    (duration != null && (!Number.isFinite(duration) || Math.abs(edit.duration - duration) > .1)) ||
    typeof edit.reused !== 'number' || !Number.isInteger(edit.reused) || edit.reused < 0 || edit.reused > clips ||
    (edit.selected !== 'source_takes' && edit.selected !== 'speech_mix') || typeof edit.repaired !== 'boolean') return
  const speech = speechStates.find(s => s === edit.speech) ?? 'unavailable'
  const repaired = edit.repaired && edit.selected === 'speech_mix'
  const lipSync = repaired && edit.lip_sync != null
    ? lipSyncStates.find(s => s === edit.lip_sync) ?? 'unverified' : undefined
  const events: Observation[] = []
  const raw = Array.isArray(edit.actions) ? edit.actions : []
  for (const row of raw) {
    const valid = typeof row?.status === 'string' && Object.hasOwn(actionVerdictLabels, row.status) &&
      typeof row.action === 'string' && row.action.trim() &&
      Number.isFinite(row.start) && Number.isFinite(row.end) && row.start >= 0 &&
      row.start < row.end && row.end <= edit.duration + .1 &&
      (row.observed == null ? row.status === 'missing' || row.status === 'unclear' :
        Number.isFinite(row.observed) && row.observed >= 0 && row.observed <= edit.duration + .1) &&
      typeof row.evidence === 'string' && row.evidence.trim()
    if (valid) events.push({
      action: Object.hasOwn(actionNames, row.action) ? actionNames[row.action] : row.action.trim(),
      status: row.status, start: row.start, end: row.end, observed: row.observed ?? undefined,
      evidence: row.evidence.trim(),
    })
  }
  return {
    duration: edit.duration, reused: edit.reused, selected: edit.selected, repaired, lipSync,
    visualRepaired: edit.visual_repaired === true,
    speech: speech === 'repaired' && !repaired ? 'unavailable' as const : speech,
    events, total: raw.length, matched: events.filter(e => e.status === 'match').length,
    missing: events.some(e => e.status === 'missing'), drift: events.some(e => e.status === 'drift'),
    different: events.some(e => e.status === 'different'),
    unclear: events.some(e => e.status === 'unclear') || !events.length || events.length < raw.length,
  }
}
