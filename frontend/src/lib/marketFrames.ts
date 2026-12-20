import type { FlowValue } from '@/api/flows'
import type { ServerGraph } from '@/lib/flowGraph'
import { parseRatio } from '@/lib/boardLayout'

export type MarketFrame = { ratio: number; label?: string; ref?: string }

export function imageRatio(value?: FlowValue) {
  return value?.width && value?.height && value.width > 0 && value.height > 0 ? value.width / value.height : undefined
}

// The graph is in execution order. Only final outputs reserve space, in delivery order.
export function marketFrames(graph: ServerGraph | undefined, inputs: Record<string, FlowValue[]>, form?: Record<string, any>): MarketFrame[] {
  const nodes = graph?.nodes ?? []
  const refs = graph?.outputs?.final?.split(',').map(from => from.trim().replace(/^node:/, '')).filter(Boolean)
  const finals = refs?.length ? refs.map(ref => nodes.find(n => n.ref === ref))
    : nodes.filter(n => ['generate_image', 'edit_image', 'stitch_images'].includes(n.tool))
  const fallback = typeof form?.aspectRatio === 'string' ? form.aspectRatio : ''
  const count = Number.isInteger(form?.imageCount) ? Math.max(1, Math.min(14, form?.imageCount)) : 1
  return (finals.length ? finals : Array.from({ length: count }, () => undefined)).map(node => {
    if (node?.tool === 'stitch_images') {
      const parts = Math.max(2, node.inputs.length || count)
      const base = parseRatio(fallback) ?? 3 / 4
      const horizontal = node.args?.direction === 'horizontal'
      const ratio = horizontal ? Math.min(6, base * parts) : Math.max(0.2, base / Math.min(parts, 4))
      return { ref: node.ref, label: '拼接长图', ratio }
    }
    const requested = node?.args?.aspect_ratio ?? fallback
    const ratio = typeof requested === 'string' ? parseRatio(requested) : null
    const layout = node?.args?.market_layout
    const base = layout === 'anchor' ? nodes.find(n => n.ref === 'screen1') : node
    const inputsForImage = base?.inputs?.filter(link => link.arg === 'reference_images' || link.arg === 'image') ?? []
    const index = layout && layout !== 'anchor' ? base?.args?.market_refs?.indexOf(layout) : 0
    const sourceLink = inputsForImage[index] ?? base?.inputs?.find(link => link.from.startsWith('slot:'))
    const slot = sourceLink?.from.startsWith('slot:') ? sourceLink.from.slice(5) : undefined
    const source = slot ? inputs[slot]?.[0] : inputs.primary_1?.[0] ?? inputs.primary?.[0]
    return { ref: node?.ref, label: ratio ? requested : undefined, ratio: ratio ?? imageRatio(source) ?? 1 }
  })
}
