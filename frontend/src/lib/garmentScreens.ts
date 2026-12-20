import { opSignature, wouldCycle } from './opNodes'
import type { BoardElement, OpElement } from '@/types/board'

export const isGarmentApp = (id: string) => id === 'garment_visual' || id === 'garment_detail'

// Keep the same image numbers from planning through rendering. The first
// result may guide styling but never replaces an uploaded model or garment.
export function garmentScreenRoles(screen: number, roles: string[]) {
  return screen === 1 ? roles : [...roles, 'anchor']
}

export function garmentArgs(id: string, roles: string[]) {
  return {
    market_refs: roles,
    ...(id === 'garment_visual' ? { market_variant: roles.includes('model') ? 'model_reference' : 'default' } : {}),
  }
}

// Old garment boards connected every screen directly to the same plan.
// Only join unambiguous siblings with exactly the same original image inputs.
export function upgradeGarmentScreens(elements: BoardElement[]) {
  const byId = new Map(elements.map((el) => [el.id, el]))
  const get = (id: string) => byId.get(id)
  const groups = new Map<string, { app: string; planner: OpElement; ops: OpElement[]; roles: string[] }>()
  for (const op of elements) {
    if (op.kind !== 'op' || op.tool !== 'generate_image' || !op.args.market_screen || op.args.market_refs) continue
    const plan = op.inputs.find((v) => v.port === 'prompt_in')?.fromOp
    const images = op.inputs.filter((v) => v.port === 'refs')
    if (!plan || images.some((v) => v.fromOp || !v.elementId)) continue
    const planner = get(plan)
    if (planner?.kind !== 'op' || planner.tool !== 'analyze_image') continue
    const question = String(planner.args.question)
    const app = question.includes('服装电商视觉生成') ? 'garment_visual' : question.includes('服装电商详情页') ? 'garment_detail' : ''
    if (!app) continue
    const labels = String(op.args.prompt).match(/本张实际输入图片依次为：(服装图[^。]+)。/)?.[1]?.split('、')
    if (!labels || labels.length !== images.length || labels.some((s) => !/^(服装图|模特参考|风格参考)\d+$/.test(s))) continue
    const key = JSON.stringify([plan, labels, ...images.map((v) => v.elementId)])
    const roles = labels.map((s) => s.startsWith('服装图') ? 'primary' : s.startsWith('模特参考') ? 'model' : 'reference')
    const group = groups.get(key) ?? { app, planner, ops: [], roles }
    group.ops.push(op)
    groups.set(key, group)
  }
  for (const { app, planner, ops: group, roles } of groups.values()) {
    const first = group.filter((op) => op.args.market_screen === 1)
    if (first.length !== 1) continue
    if (!planner.args.market_refs) {
      const inputs = planner.inputs.filter((v) => v.port === 'image' || v.port === 'refs')
      const images = first[0].inputs.filter((v) => v.port === 'refs')
      if (inputs.length === images.length && inputs.every((v, i) => !v.fromOp && v.elementId === images[i].elementId)) {
        const current = planner.runSig && planner.runSig === opSignature(planner, get)
        planner.args = { ...planner.args, ...garmentArgs(app, roles) }
        if (current) planner.runSig = opSignature(planner, get)
      }
    }
    for (const op of group) {
      const next = garmentScreenRoles(op.args.market_screen, roles)
      if (next.includes('anchor') && wouldCycle(op.id, first[0].id, elements)) continue
      const current = op.runSig && op.runSig === opSignature(op, get)
      const anchor = { port: 'refs', elementId: '', fromOp: first[0].id }
      if (next.includes('anchor')) op.inputs = [...op.inputs, anchor]
      op.args = { ...op.args, ...garmentArgs(app, next) }
      // Opening a saved canvas must not invalidate paid results or hide previous edits.
      if (current) op.runSig = opSignature(op, get)
    }
  }
}
