import { isMediaPreset } from '@/lib/mediaRouting'
import { OP_BY_TOOL, TEXT_ARGS, promptKey, type PortKind } from '@/lib/opNodes'
import { recipeConnectionError, recipeSkill, type Recipe } from '@/lib/recipes'

/**
 * Compile canvas nodes and connections into a server graph. Map ports to tool arguments here because the
 * frontend owns port definitions. backend/internal/flowrun executes each item with the same parameters as
 * the canvas.
 */

export interface GraphInput {
  arg: string
  multi?: boolean
  /** slot:<key> | node:<ref> */
  from: string
  pick?: 'images' | 'text' | string
  role?: string
}

export interface GraphNode {
  ref: string
  tool: string
  name?: string
  args: Record<string, any>
  skill?: Recipe['skillSnapshot']
  text_key?: string
  inputs: GraphInput[]
  retry?: { from: string; max?: number }
  gate?: { min?: number; field?: string; rerun_from: string; max?: number }
}

export interface ServerGraph {
  version: 1
  slots: Array<{ key: string; kind: PortKind; list?: boolean; label?: string; group_sizes?: number[] }>
  fanout?: string[]
  nodes: GraphNode[]
  outputs?: Record<string, string>
}

export interface CompileOptions {
  /** List slots expand into individual items. Pair multiple lists by index. */
  fanout?: string[]
  outputs?: Record<string, string>
  /**
   * Per-node options include port roles, text or image selection, specific output fields, retries and
   * quality thresholds.
   */
  extra?: Record<string, {
    roles?: Record<string, string>
    picks?: Record<string, 'images' | 'text' | string>
    retry?: GraphNode['retry']
    gate?: GraphNode['gate']
  }>
  defaultModel?: (modality: 'image' | 'video' | 'text' | 'vision') => string | undefined
}

export function compileRecipe(recipe: Recipe, opts: CompileOptions = {}): ServerGraph {
  const problem = recipeConnectionError(recipe)
  if (problem) throw new Error(problem)
  const fanout = opts.fanout ?? []
  const nodes = recipe.nodes.map((n): GraphNode => {
    const spec = OP_BY_TOOL[n.tool]
    if (!spec) throw new Error(`未知节点：${n.tool}`)
    const viralJoin = n.tool === 'concat_video' && (Array.isArray(n.args.viral_durations) || Array.isArray(n.args.viral_shot_durations))
    if (spec.local && n.tool !== 'prompt_template' && !viralJoin) throw new Error(`「${spec.title}」只能在浏览器里运行，不能放进服务端流程`)
    const args: Record<string, any> = { ...spec.defaults, ...n.args }
    if (n.tool === 'generate_video' && typeof args.duration === 'string') {
      const sec = Number(args.duration)
      if (Number.isFinite(sec) && sec > 0) args.duration = sec
    }
    for (const param of spec.params) {
      if (param.type !== 'model' || args[param.key] || args.media_tool || isMediaPreset(args.market_app)) continue
      const m = opts.defaultModel?.(param.modality)
      if (m) args[param.key] = m
    }
    const extra = opts.extra?.[n.ref] ?? {}
    const inputs: GraphInput[] = []
    // Use port declaration order to match canvas assembleRun and fill text placeholders {1}, {2} and so on.
    for (const port of spec.inputs) {
      const links = n.links.filter((l) => l.port === port.key)
      if (!links.length) continue
      for (const l of links) {
        const from = l.from.startsWith('in:') ? `slot:${l.from.slice(3)}` : `node:${l.from.slice(3)}`
        const input: GraphInput = { arg: port.argKey, from }
        if (port.multi) input.multi = true
        const role = extra.roles?.[port.key]
        if (role) input.role = role
        // One server execution per node and item produces every image in that node's latest batch.
        const batchOut = (port.allOutputs || port.runOutputs) && l.from.startsWith('op:')
        // Saved templates store connections, not CompileOptions. The analyzer's
        // primary result can be a still prompt, while video needs the motion script.
        const source = port.argKey === 'prompt_in' && l.from.startsWith('op:')
          ? recipe.nodes.find(node => node.ref === l.from.slice(3)) : undefined
        let pick = TEXT_ARGS.has(port.argKey) ? 'text' : batchOut && !viralJoin ? 'images' : undefined
        if (source?.tool === 'analyze_video') {
          if (port.videoPrompt) pick = 'video_prompt'
          if (n.tool === 'generate_image' && source.args.mode === 'first_frame') pick = 'first_frame_prompt'
        }
        pick = extra.picks?.[port.key] ?? pick
        if (pick) input.pick = pick
        inputs.push(input)
      }
    }
    const node: GraphNode = { ref: n.ref, tool: n.tool, args, text_key: promptKey(n.tool, args), inputs }
    const skill = recipeSkill(recipe, n)
    if (skill) node.skill = skill
    if (n.name) node.name = n.name
    if (extra.retry) node.retry = extra.retry
    if (extra.gate) node.gate = extra.gate
    return node
  })
  return {
    version: 1,
    slots: recipe.inputs.map((i) => ({ key: i.key, kind: i.kind, list: fanout.includes(i.key) || undefined, label: i.label })),
    fanout: fanout.length ? fanout : undefined,
    nodes,
    outputs: opts.outputs,
  }
}
