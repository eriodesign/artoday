import { useBoardStore } from '@/stores/board'
import type { OpElement } from '@/types/board'

/** Select and reveal an element on the canvas. */
export function focusOnBoard(ids: string[]) {
  const st = useBoardStore.getState()
  const live = ids.filter((id) => st.get(id))
  if (!live.length) return
  st.setSelection(live)
  st.focus(live)
}

/** Search backwards for the latest output still on the canvas. */
export function latestOutputId(op: OpElement): string | undefined {
  const st = useBoardStore.getState()
  for (let i = op.outputIds.length - 1; i >= 0; i--) if (st.get(op.outputIds[i])) return op.outputIds[i]
  return undefined
}

/** Select the node and keep related outputs visible. */
export function focusStep(op: OpElement) {
  const st = useBoardStore.getState()
  st.setSelection([op.id])
  st.focus([op.id, ...op.outputIds], true)
}

/** Use measured React Flow layout dimensions for arrangement. Zoom does not change them. */
export function measuredSize(id: string): { w: number; h: number } | undefined {
  const node = document.querySelector<HTMLElement>(`.react-flow__node[data-id="${CSS.escape(id)}"]`)
  if (!node || !node.offsetWidth || !node.offsetHeight) return undefined
  return { w: node.offsetWidth, h: node.offsetHeight }
}
