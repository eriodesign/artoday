import type { BoardElement, OpElement } from '@/types/board'

/**
 * 从画布数据推导流程关系（不单独存）：
 * - producer：产出 → 生成它的 AI 节点
 * - intermediate：被下游节点用掉的产出（绿幕、遮罩、提示词…）。作品视图里收起，只在流程视图出现。
 *   上传的原图、手动添加的元素永远不是中间结果；同一节点的多个版本只要下游跟随这个节点，就都算过程产物。
 * - chain(id)：生成这张图经过的全部节点（含上游），按执行顺序排列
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

/** 作品视图里要不要显示这个元素：AI 节点和中间结果不显示 */
export function visibleInDesign(el: BoardElement, index: FlowIndex) {
  return el.kind !== 'op' && !index.intermediate.has(el.id)
}

/** 产出这个元素的 AI 节点（生成步骤） */
export function producerOf(id: string | undefined, elements: BoardElement[]): OpElement | undefined {
  if (!id) return undefined
  return elements.find((e): e is OpElement => e.kind === 'op' && e.outputIds.includes(id))
}

/** 作品视图里一次生成的「来源 → 成品」关系（界面打磨 C1 / C3） */
export interface DesignRelation {
  /** 产出成品的那一步 */
  op: OpElement
  /** 作品视图里看得到的成品（按位置从左到右） */
  outputs: string[]
  /** 作品视图里看得到的来源素材：顺着上游一直找到上传的原图等（中间结果、隐藏的步骤跳过） */
  sources: string[]
  /** 链路里「模特」步骤选的模特 */
  talentIds: string[]
  /** 链路上的生成步骤（按执行顺序，不含「模特」「提示词模板」这类准备步骤） */
  steps: OpElement[]
}

/**
 * 作品视图把 AI 步骤和中间结果收起来了，原图和成品之间看不出关系：这里按节点数据推导「哪些看得到的素材做出了哪些看得到的成品」。
 * 每个产出可见成品的步骤一组；来源顺着输入往上找（上游节点 → 它的输入；中间结果 → 产出它的节点），直到碰到作品视图里可见的元素。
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
