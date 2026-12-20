import type { BoardElement } from '@/types/board'

/**
 * One inert visual snapshot per drag. The portal is already in board coordinates,
 * so each pointer move only changes one transform, even for a large selection.
 */
export function showCopyPreview(host: HTMLDivElement, layers: BoardElement[]) {
  const mounted = new Map(Array.from(host.closest('.studio-board')!.querySelectorAll<HTMLElement>(
    '.react-flow__nodes > .react-flow__node[data-id]',
  ), node => [node.dataset.id, node]))
  const fragment = document.createDocumentFragment()
  for (const el of layers) {
    if (el.kind === 'pending') continue
    const source = mounted.get(el.id)
    const item = document.createElement('div')
    item.className = 'copy-preview-item'
    item.style.cssText = 'left:' + el.x + 'px;top:' + el.y + 'px;width:' + el.w + 'px;height:' + el.h + 'px'
    if (el.kind === 'frame') item.style.zIndex = '-1'
    if (source) {
      // Reuse the rendered thumbnail and typography. Never mount a second set of
      // interactive controls, ports, media players or React Flow node identities.
      for (const child of source.children) item.append(child.cloneNode(true))
      item.querySelectorAll('.react-flow__resize-control,.react-flow__handle,[data-port-row],[data-op-card] > .nodrag').forEach(node => node.remove())
      item.querySelectorAll('video').forEach(video => {
        video.removeAttribute('src')
        video.removeAttribute('autoplay')
        video.replaceChildren()
      })
      item.querySelectorAll('[id],[data-id],[data-op-card],[name]').forEach(node => {
        for (const attr of ['id', 'data-id', 'data-op-card', 'name']) node.removeAttribute(attr)
      })
    }
    fragment.append(item)
  }
  host.inert = true
  host.style.transform = ''
  host.replaceChildren(fragment)
}

export function moveCopyPreview(host: HTMLDivElement | null, dx: number, dy: number) {
  if (host) host.style.transform = 'translate3d(' + dx + 'px,' + dy + 'px,0)'
}
