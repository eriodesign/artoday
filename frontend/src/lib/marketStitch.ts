import type { CreateFlowRun, FlowRun, FlowValue } from '@/api/flows'
import { isDetail } from './marketKit'
import { frameValue } from './marketSession'

export type DetailPanel = { number: number; image: FlowValue }

// Execution order can differ from screen order. Never feed the previous
// composite back into itself, or drop the proof from a resumed series.
export function detailPanels(run: FlowRun): DetailPanel[] {
  if (!isDetail(run.meta?.workflow) || run.meta?.stage !== 'image' || run.items.length !== 1) return []
  const panels: DetailPanel[] = []
  const proof = run.meta?.phase === 'rest' ? run.items[0].inputs.anchor_1?.[0] : undefined
  if (proof?.url) panels.push({ number: 1, image: proof })
  for (const node of run.graph?.nodes ?? []) {
    if (node.tool !== 'generate_image' || !/^screen\d+$/.test(node.ref)) continue
    const image = frameValue(run, node.ref)
    if (image?.kind === 'image' && image.url) panels.push({ number: Number(node.ref.slice(6)), image })
  }
  return panels.sort((a, b) => a.number - b.number)
}

export function stitchRequest(panels: DetailPanel[], width: number): CreateFlowRun {
  if (panels.length < 2 || panels.length > 14 || panels.some(p => !p.image.url)) throw new Error('长图拼接输入有误')
  const slots = panels.map(p => ({ key: 'screen' + p.number, kind: 'image' as const }))
  return {
    app_id: 'stitch', title: '拼接长图',
    bindings: Object.fromEntries(slots.map(({ key }, i) => [key, [panels[i].image]])),
    graph: {
      version: 1, slots,
      nodes: [{ ref: 'long', tool: 'stitch_images', args: { direction: 'vertical', width },
        inputs: slots.map(({ key }) => ({ arg: 'images', from: 'slot:' + key, multi: true })) }],
      outputs: { final: 'node:long' },
    },
  }
}
