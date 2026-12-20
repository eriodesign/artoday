import type { BoardElement, OpElement } from '@/types/board'

/**
 * Derive workflow relations from the canvas. producer maps outputs to nodes. intermediate hides consumed
 * results in the output view, including followed versions but excluding uploads and manual elements.
 * chain(id) returns upstream and producing nodes in execution order.
 */
export interface FlowIndex {
  producer: Map<string, OpElement>
  intermediate: Set<string>
  chain: (outputId: string) => OpElement[]
}

export function buildFlowIndex(elements: BoardElement[]): FlowIndex {
  const ops = elements.filter((e): e is OpElement => e.kind === 'op')
  const opById = new Map(ops.map((o) => [o.id, o]))
  const producer = new Map<string, OpElement>()
  for (const o of ops) for (const id of o.outputIds) producer.set(id, o)
  const intermediate = new Set<string>()
  for (const o of ops) {
    for (const i of o.inputs) {
      const up = i.fromOp ? opById.get(i.fromOp) : undefined
      if (up) for (const id of up.outputIds) intermediate.add(id)
      if (i.elementId && producer.has(i.elementId)) intermediate.add(i.elementId)
    }
  }
  const upstream = (o: OpElement) => o.inputs
    .map((i) => (i.fromOp ? opById.get(i.fromOp) : producer.get(i.elementId)))
    .filter((x): x is OpElement => !!x && x.id !== o.id)
  const chain = (outputId: string) => {
    const start = producer.get(outputId)
    if (!start) return []
    const out: OpElement[] = []
    const seen = new Set<string>()
    const visit = (o: OpElement) => {
      if (seen.has(o.id)) return
      seen.add(o.id)
      for (const u of upstream(o)) visit(u)
      out.push(o)
    }
    visit(start)
    return out
  }
  return { producer, intermediate, chain }
}

/** Hide AI nodes and intermediate results from the outputs view. */
export function visibleInDesign(el: BoardElement, index: FlowIndex) {
  return el.kind !== 'op' && !index.intermediate.has(el.id)
}

/** The AI node that produced this element. */
export function producerOf(id: string | undefined, elements: BoardElement[]): OpElement | undefined {
  if (!id) return undefined
  return elements.find((e): e is OpElement => e.kind === 'op' && e.outputIds.includes(id))
}

/** A source-to-output relationship for one generation in the outputs view. */
export interface DesignRelation {
  /** The step that produced the final output. */
  op: OpElement
  /** Visible outputs ordered from left to right. */
  outputs: string[]
  /** Trace upstream to visible sources such as uploads, skipping intermediate outputs and hidden steps. */
  sources: string[]
  /** The person selected by the talent step in the chain. */
  talentIds: string[]
  /** Generation steps in execution order, excluding setup such as talent and prompt templates. */
  steps: OpElement[]
}

/**
 * Group visible outputs by producing step. Trace each input through hidden nodes and intermediate outputs
 * until a visible source is found, preserving provenance in the simplified outputs view.
 */
export function designRelations(elements: BoardElement[], index = buildFlowIndex(elements)): DesignRelation[] {
  const byId = new Map(elements.map((e) => [e.id, e]))
  const ops = elements.filter((e): e is OpElement => e.kind === 'op')
  const opById = new Map(ops.map((o) => [o.id, o]))
  const visible = (id: string) => {
    const el = byId.get(id)
    return !!el && !el.hidden && visibleInDesign(el, index)
  }
  const out: DesignRelation[] = []
  for (const op of ops) {
    const outputs = op.outputIds.filter(visible).sort((a, b) => (byId.get(a)!.x - byId.get(b)!.x) || (byId.get(a)!.y - byId.get(b)!.y))
    if (!outputs.length) continue
    const sources: string[] = []
    const talentIds: string[] = []
    const seen = new Set<string>()
    const walk = (o: OpElement) => {
      if (seen.has(o.id)) return
      seen.add(o.id)
      if (o.tool === 'talent_pack' && o.args?.talent_id) talentIds.push(String(o.args.talent_id))
      for (const i of o.inputs) {
        const up = i.fromOp ? opById.get(i.fromOp) : undefined
        if (up) { walk(up); continue }
        if (!i.elementId) continue
        if (visible(i.elementId)) { if (!sources.includes(i.elementId) && !outputs.includes(i.elementId)) sources.push(i.elementId); continue }
        const p = index.producer.get(i.elementId)
        if (p) walk(p)
      }
    }
    walk(op)
    const steps = index.chain(outputs[0]).filter((o) => o.tool !== 'talent_pack' && o.tool !== 'prompt_template')
    out.push({ op, outputs, sources, talentIds, steps })
  }
  return out
}
