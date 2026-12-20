import type { FlowItem, FlowRun } from '@/api/flows'
import { promptKey } from '@/lib/opNodes'

type Node = FlowRun['nodes'][number]

// New servers return every live node. Older runs have a single progress record.
export function activeSteps(item?: FlowItem) {
  if (!item || (item.status && item.status !== 'running')) return []
  return item.active_steps ?? (item.progress ? [item.progress] : [])
}

export function itemRow(run: Pick<FlowRun, 'meta'>, item: Pick<FlowItem, 'index'>): number | undefined {
  const row = run.meta?.batch?.rows?.[item.index]
  return Number.isSafeInteger(row) && row > 0 ? row : undefined
}

// Keep placeholders and original parameters. step.args already includes resolved assets, upstream text and skill instructions.
export function itemArgs(node: Node, item: Pick<FlowItem, 'overrides'>) {
  const args = { ...node.args, ...item.overrides?.[node.ref] }
  if (node.tool === 'concat_video') {
    // An approval belongs to one persisted take, never to a canvas copy.
    delete args.viral_approve_first
    delete args.viral_continuations
    delete args.viral_preview_first
    delete args.viral_retake_once
    // Relays are re-planned against the measured source in the app. The
    // canvas copy contains the native editable clips and their exact timing.
    delete args.viral_director
    delete args.viral_continuous_at
  }
  return args
}

export function editablePrompt(node: Node, item: Pick<FlowItem, 'overrides'>) {
  const args = itemArgs(node, item)
  const key = promptKey(node.tool, args)
  return { key, text: typeof args[key] === 'string' ? args[key] as string : '' }
}

// Object key order does not define port order. Template transfer takes its source from image and its master from reference_images.
export function itemSource(run: Pick<FlowRun, 'graph'>, item: Pick<FlowItem, 'inputs'>) {
  const graph = run.graph
  const inputs = item.inputs ?? {}
  const links = (graph?.nodes ?? []).flatMap((node) => node.inputs ?? [])
    .filter((link) => link.from.startsWith('slot:') && ['image', 'first_frame', 'source'].includes(link.arg))
  const keys = new Set([
    ...links.map((link) => link.from.slice(5)),
    ...(graph?.fanout ?? []),
    ...(graph?.slots ?? []).map((slot) => slot.key),
    ...Object.keys(inputs),
  ])
  for (const key of keys) {
    const value = inputs[key]?.find((v) => v.kind === 'image' && v.url)
    if (value) return value
  }
}
