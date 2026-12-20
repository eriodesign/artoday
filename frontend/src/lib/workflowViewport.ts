const DEFAULT_NODE_OFFSET = { x: 210, y: 180 }

export function visibleCanvasCenterPosition(offset = DEFAULT_NODE_OFFSET) {
  const rf = (window as any).__rfInstance
  const canvas = document.querySelector('.workflow-canvas-root')
  if (!rf || typeof rf.screenToFlowPosition !== 'function') {
    return { x: 0, y: 0 }
  }
  const rect = canvas?.getBoundingClientRect()
  const screenX = rect ? rect.left + rect.width / 2 : window.innerWidth / 2
  const screenY = rect ? rect.top + rect.height / 2 : window.innerHeight / 2
  const center = rf.screenToFlowPosition({ x: screenX, y: screenY })
  return { x: center.x - offset.x, y: center.y - offset.y }
}
