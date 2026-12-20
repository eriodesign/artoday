import { useBoardStore } from '@/stores/board'
import type { OpElement } from '@/types/board'

/** 在画布上选中并定位 */
export function focusOnBoard(ids: string[]) {
  const st = useBoardStore.getState()
  const live = ids.filter((id) => st.get(id))
  if (!live.length) return
  st.setSelection(live)
  st.focus(live)
}

/** 一步运行最近的产出（倒序找还在画布上的） */
export function latestOutputId(op: OpElement): string | undefined {
  const st = useBoardStore.getState()
  for (let i = op.outputIds.length - 1; i >= 0; i--) if (st.get(op.outputIds[i])) return op.outputIds[i]
  return undefined
}

/** 选中节点，并让相关输出留在视口内 */
export function focusStep(op: OpElement) {
  const st = useBoardStore.getState()
  st.setSelection([op.id])
  st.focus([op.id, ...op.outputIds], true)
}

/** 节点的实际渲染尺寸（整理流程用）：React Flow 节点的布局尺寸不受缩放影响 */
export function measuredSize(id: string): { w: number; h: number } | undefined {
  const node = document.querySelector<HTMLElement>(`.react-flow__node[data-id="${CSS.escape(id)}"]`)
  if (!node || !node.offsetWidth || !node.offsetHeight) return undefined
  return { w: node.offsetWidth, h: node.offsetHeight }
}
