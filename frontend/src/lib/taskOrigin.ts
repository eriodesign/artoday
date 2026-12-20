import type { FlowRun, FlowRunSummary, FlowValue } from '@/api/flows'
import { editorRoute, marketRunPath } from './marketEditor'
import { formSpecs } from './marketKit'
import { itemArgs } from './flowItem'
import { OP_BY_TOOL } from './opNodes'
import type { Recipe } from './recipes'

export const validRunKey = (id?: string | null): id is string => !!id && /^[a-zA-Z0-9_-]+$/.test(id)

export function taskAppName(r: FlowRunSummary) {
  const id = r.app_id
  if (id === 'viral-video') return 'TikTok 带货视频爆款复刻'
  if (id.startsWith('market:')) return editorRoute(r.meta?.editor)?.title || formSpecs.get(id.slice(7))?.title || '应用'
  if (typeof r.meta?.recipe_name === 'string') return r.meta.recipe_name
  if (id === 'set-model-swap') return '组图换模特'
  if (id === 'storyboard-join') return '分镜成片'
  if (id === 'storyboard-clips') return '分镜视频'
  if (id === 'drama-master') return '视频短剧'
  if (id === 'quick-edit') return '一句话修改'
  if (id.startsWith('talent:')) return '模特生成'
  if (id.startsWith('media:')) return '媒体工具'
  return '应用'
}

// The URL carries a public run ID only. Resolve the signed inputs from the
// current workspace on entry, never from the poll response or browser storage.
export function taskAppPath(r: FlowRunSummary) {
  if (!validRunKey(r.id)) return
  const id = r.app_id
  const query = new URLSearchParams({ restore: r.id })
  if (id.startsWith('market:') && formSpecs.has(id.slice(7))) {
    if (r.status === 'awaiting_confirmation') return '/apps/runs/' + r.id
    return marketRunPath(r) + '?' + query
  }
  if (id === 'viral-video') {
    if (r.status === 'done' && !r.work_id && r.own_run !== false) return '/apps/viral-video?run=' + r.id
    return '/apps/viral-video?' + query
  }
  if (id === 'set-model-swap') return '/apps/set-model-swap/run?' + query
  if (id.startsWith('tpl:') && validRunKey(id.slice(4))) {
    // A few older graph templates now share a slug with a market form.
    if (formSpecs.has(id.slice(4))) query.set('template', '1')
    return '/apps/t/' + id.slice(4) + '?' + query
  }
  if (id.startsWith('media:') && validRunKey(id.slice(6))) return '/apps/tools?tool=' + id.slice(6) + '&' + query
  if (id === 'quick-edit' && validRunKey(r.meta?.source_run)) return '/apps/runs/' + r.meta!.source_run + '?quick=' + r.id
  if (id.startsWith('talent:') && validRunKey(id.slice(7))) return '/talents/' + id.slice(7) + '?' + query
  if (validRunKey(r.project_id)) return '/projects/' + r.project_id
}

// Fan-out splits one input list over items. Common inputs are repeated on
// each item and must be brought back once, even if they contain several files.
export function taskInputs(run: FlowRun) {
  const values: Record<string, FlowValue[]> = Object.create(null)
  for (const item of [...run.items].sort((a, b) => a.index - b.index)) {
    for (const [key, files] of Object.entries(item.inputs || {})) {
      if (values[key] && !run.graph.fanout?.includes(key)) continue
      values[key] = [...(values[key] || []), ...files]
    }
  }
  return values
}

// A personal template can be renamed, edited or removed after submission.
// Reconstruct the actual ports and nodes from the run. Only use the current
// template for display hints and labels, never for its executable defaults.
export function taskTemplate(run: FlowRun, current?: Recipe): Recipe | undefined {
  const { nodes, slots } = run.graph
  if (!nodes.length) return
  const steps: Recipe['nodes'] = []
  for (const node of nodes) {
    const op = OP_BY_TOOL[node.tool]
    if (!op) return
    const links: Recipe['nodes'][number]['links'] = []
    for (const wire of node.inputs ?? []) {
      const port = op.inputs.find(p => p.argKey === wire.arg)
      if (!port || !/^(slot|node):/.test(wire.from)) return
      links.push({ port: port.key, from: (wire.from.startsWith('slot:') ? 'in:' : 'op:') + wire.from.slice(5) })
    }
    steps.push({ ref: node.ref, name: node.name, tool: node.tool, args: node.args ?? {},
      skill: node.skill, links, dx: steps.length * 360, dy: 0 })
  }
  return {
    id: run.app_id.slice(4), name: run.meta?.recipe_name || current?.name || run.title,
    desc: current?.desc || '', nodes: steps, form: current?.form,
    inputs: (slots ?? []).map(({ key, label, kind }) => {
      const hint = current?.inputs.find(i => i.key === key && i.kind === kind)
      return { key, kind, label: label || hint?.label || key, person: hint?.person }
    }),
  }
}

export function taskArgs(run: FlowRun, index = 0) {
  const item = run.items.find(item => item.index === index) ?? {}
  return Object.fromEntries(run.graph.nodes.map(n => [n.ref, itemArgs(n, item)]))
}
