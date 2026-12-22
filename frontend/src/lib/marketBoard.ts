import { createProject } from '@/api/projects'
import http from './http'
import { repairBoardGraph } from './boardDocument'
import { compileMarket, inputLabel, slots } from './marketFlow'
import { defaults, formSpecs, type Assets, type Fields } from './marketKit'
import { buildBoardDoc } from './runToBoard'
import { OP_BY_TOOL } from './opNodes'
import type { BoardDoc } from '@/types/board'

// Copies and new boards must contain the actual compiled steps, not the
// catalog's summary nodes. Leave the user's current uploads out of copies.
export function marketTemplate(id: string, fields?: Fields, assets: Assets = {}, initial?: Fields) {
  const spec = formSpecs.get(id)!
  const f = { ...(initial ?? defaults(spec)), ...fields }
  const values = { ...assets }
  for (const slot of slots(spec, f)) {
    if (slot.required && !values[slot.zone]?.length) values[slot.zone] = [{ kind: 'image' }]
  }
  if (id === 'product_poster' && f.posterStyle === 'fashion' && !values.reference?.length) values.reference = [{ kind: 'image' }]
  if (id === 'story_frames' && !fields) f.story = '清晨的木质咖啡馆，一位咖啡师用铜壶冲泡手冲咖啡，深绿陶杯，暖调胶片摄影。'
  if (id === 'text_to_image' && !fields) {
    f.aspectRatio = '3:2'
    f.prompt = '蓝色盐湖上方悬浮着巨大的粉水晶拱门，一艘红色小舟和清晨的天空倒映在湖面。超现实风景摄影，光线柔和。'
  }
  if (id === 'sku') f.skuVariants = f.skuVariants.map((v: Fields, i: number) => ({ ...v, name: v.name || '变体 ' + (i + 1) }))
  return compileMarket(spec, f, values)
}

// Empty required slots become the editor's ordinary connection hints.
export function marketDraft(id: string, fields?: Fields, assets: Assets = {}, initial?: Fields) {
  const { graph, bindings, meta } = marketTemplate(id, fields, assets, initial).request
  const inputs = Object.fromEntries(Object.entries(bindings).filter(([, v]) => !!v[0]?.url))
  const doc = buildBoardDoc({ graph }, { inputs, steps: null }, { draft: true })
  const ops = doc.elements.filter((el) => el.kind === 'op')
  for (const [i, node] of graph.nodes.entries()) {
    const op = ops[i]
    for (const [index, link] of node.inputs.entries()) {
      if (!link.from.startsWith('slot:') || inputs[link.from.slice(5)]) continue
      const port = OP_BY_TOOL[op.tool].inputs.find((p) => p.argKey === link.arg)?.key
      if (!port) continue
      const rawZone = link.from.slice(5).split('_')[0]
      const variantMatch = rawZone.match(/^variant(\d+)$/)
      const label = variantMatch
        ? '变体图 ' + (Number(variantMatch[1]) + 1)
        : id === 'product_detail' && rawZone === 'reference'
          ? graph.slots.find(slot => slot.key === link.from.slice(5))?.label || inputLabel(formSpecs.get(id)!, meta!.input, rawZone)
          : inputLabel(formSpecs.get(id)!, meta!.input, rawZone)
      const internal = op.inputs.flatMap((v) => v.port === port && v.fromOp ? [v.fromOp] : [])
      const slot = ops[0].id + ':' + link.from.slice(5)
      op.needs = [...(op.needs || []), { port, label, internal, slot, index }]
    }
  }
  return doc
}

export async function saveMarketBoard(name: string, doc: BoardDoc) {
  const project = await createProject({ name })
  await http.post('/projects/' + project.id + '/canvas/save', { canvas_json: { ...doc, elements: repairBoardGraph(doc.elements) } })
  return '/projects/' + project.id + '/workflow'
}
