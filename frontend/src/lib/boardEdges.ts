import { filmReferences } from './film'
import type { Edge } from '@xyflow/react'
import type { BoardElement, OpInput } from '@/types/board'
import { cn } from '@/lib/utils'
import { effectiveLocked, frameOwnerMap } from '@/lib/layers'
import { isMaskSource, outputKind, pickedOutput } from '@/lib/opNodes'

export type BoardEdge = Edge<{ opId: string; link: OpInput | string }>

// Shared by every wire so an unchanged edge keeps comparing equal across rebuilds.
const wire = { type: 'smoothstep' as const, pathOptions: { borderRadius: 12 }, selectable: false }

/**
 * Reuse visually identical edges to avoid React Flow redraws. Callbacks depend only on the ID and are
 * excluded from comparison.
 */
export function sameEdge(a: BoardEdge, b: BoardEdge): boolean {
  return a.id === b.id && a.source === b.source && a.target === b.target &&
    a.sourceHandle === b.sourceHandle && a.targetHandle === b.targetHandle &&
    a.className === b.className && a.selected === b.selected && a.focusable === b.focusable &&
    a.ariaLabel === b.ariaLabel && a.interactionWidth === b.interactionWidth &&
    a.data?.opId === b.data?.opId && a.data?.link === b.data?.link
}

/** Compute edges only for visible elements, including active generation placeholders. */
export function boardEdges(visible: BoardElement[]): BoardEdge[] {
  const owners = frameOwnerMap(visible)
  const byId = new Map(visible.map((e) => [e.id, e]))
  const getEl = (id: string) => byId.get(id)
  const wireKind = (id: string) => isMaskSource(getEl(id)) ? 'edge-mask' : 'edge-' + outputKind(getEl(id))
  const out: BoardEdge[] = []
  const seen = new Set<string>()
  const connectResult = (opId: string, target: string, state?: string) => {
    out.push({
      ...wire, id: opId + '>' + target, source: opId, sourceHandle: 'out', target, targetHandle: 'in',
      // A pending preview is not an output yet. Detaching it would not cancel the job.
      data: getEl(target)?.kind === 'pending' || effectiveLocked(getEl(opId), owners) ? undefined : { opId, link: target },
      className: cn(wireKind(opId), state),
    })
  }
  for (const el of visible) {
    // Keep provisional links out of outputIds until downstream nodes can use the assets.
    if (el.kind === 'pending' && el.status === 'running' && el.opId && getEl(el.opId)?.kind === 'op') {
      connectResult(el.opId, el.id, 'edge-running')
    }
    if (el.kind === 'film') {
      for (const source of new Set([el.plan, ...el.chapters ?? []].flatMap(filmReferences))) {
        if (byId.get(source)?.kind === 'image') out.push({
          ...wire, id: 'film-ref:' + el.id + ':' + source, source, sourceHandle: 'out',
          target: el.id, targetHandle: 'references', className: 'edge-image film-link', interactionWidth: 0,
        })
      }
      // Scene ownership is derived from the plan, never an executable model input.
      for (const scene of [el.plan, ...el.chapters ?? []].flatMap(plan => plan.scenes)) {
        const source = scene.nodes.at(-1)
        if (source && byId.get(source)?.kind === 'op') out.push({
          ...wire, id: 'reel:' + el.id + ':' + scene.id, source, sourceHandle: 'out',
          target: el.id, targetHandle: 'reels', className: 'edge-video film-link', interactionWidth: 0,
        })
      }
      continue
    }
    if (el.kind !== 'op') continue
    const running = el.status === 'running'
    const locked = effectiveLocked(el, owners)
    for (const i of el.inputs) {
      const source = i.fromOp || i.elementId
      if (!source || !byId.has(source)) continue
      const id = `${source}>${el.id}:${i.port}` + (i.slot ? ':' + i.slot : '')
      if (seen.has(id)) continue
      seen.add(id)
      out.push({
        ...wire, id,
        data: locked ? undefined : { opId: el.id, link: i },
        source,
        sourceHandle: 'out',
        target: el.id,
        targetHandle: `in-${i.port}`,
        // The error colour is reserved for explicit failures: the inputs of a node whose last run failed.
        className: cn(wireKind(source), running && 'edge-running', i.fromOp && 'edge-chain', el.status === 'error' && 'edge-error'),
      })
    }
    const outs = el.outputIds.filter((o) => byId.has(o))
    const picked = outs.length > 1 ? pickedOutput(el, getEl) : undefined
    for (const id of outs) {
      const target = getEl(id)
      const pending = running && ((target?.kind === 'image' && !target.url) || (target?.kind === 'text' && !target.text))
      connectResult(el.id, id, pending ? 'edge-running' : picked && id !== picked ? 'edge-faint' : undefined)
    }
  }
  return out
}
