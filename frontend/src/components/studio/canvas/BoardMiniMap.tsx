import { memo, useEffect, useMemo, useRef } from 'react'
import { Panel, useStore, useStoreApi, type Node } from '@xyflow/react'
import { XYMinimap } from '@xyflow/system'

const width = 105
const height = 62
const padding = 5
const fills = {
  frame: 'rgb(var(--c-editor-border) / 0.45)',
  media: 'rgb(var(--c-editor-border))',
  op: 'rgb(var(--c-mark) / 0.35)',
  pending: 'rgb(var(--c-lime))',
  selected: 'rgb(var(--c-ready) / 0.45)',
}

// Studio nodes have absolute board coordinates, including group members.
// Batch paths so a drag only rebuilds the moving portion of a large map.
const batchSize = 128
const Shapes = memo(function Shapes({ nodes }: { nodes: Node[] }) {
  const paths = { frame: '', media: '', op: '', pending: '', selected: '' }
  for (const node of nodes) {
    const { x, y } = node.position
    const w = node.measured?.width ?? node.width ?? node.initialWidth
    const h = node.measured?.height ?? node.height ?? node.initialHeight
    if (node.hidden || !w || !h) continue
    const kind = node.selected ? 'selected'
      : node.type === 'frame' || node.type === 'pending' || node.type === 'op' ? node.type : 'media'
    paths[kind] += `M${x} ${y}h${w}v${h}h${-w}Z`
  }
  return (Object.keys(paths) as (keyof typeof fills)[]).map(kind =>
    paths[kind] && <path key={kind} fill={fills[kind]} d={paths[kind]} />)
}, (a, b) => a.nodes.length === b.nodes.length && a.nodes.every((n, i) => n === b.nodes[i]))

function geometry(nodes: Node[]) {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity
  const shapes = []
  for (let i = 0; i < nodes.length; i += batchSize) {
    shapes.push(<Shapes key={i} nodes={nodes.slice(i, i + batchSize)} />)
  }
  for (const node of nodes) {
    const { x, y } = node.position
    const w = node.measured?.width ?? node.width ?? node.initialWidth
    const h = node.measured?.height ?? node.height ?? node.initialHeight
    if (node.hidden || !w || !h) continue
    left = Math.min(left, x)
    top = Math.min(top, y)
    right = Math.max(right, x + w)
    bottom = Math.max(bottom, y + h)
  }
  return { left, top, right, bottom, shapes }
}

export const BoardMiniMap = memo(function BoardMiniMap({ nodes }: { nodes: Node[] }) {
  const graph = useMemo(() => geometry(nodes), [nodes])
  const store = useStoreApi()
  const [tx, ty, zoom] = useStore(s => s.transform)
  const paneWidth = useStore(s => s.width)
  const paneHeight = useStore(s => s.height)
  const panZoom = useStore(s => s.panZoom)
  const translateExtent = useStore(s => s.translateExtent)
  const svg = useRef<SVGSVGElement>(null)
  const vx = -tx / zoom, vy = -ty / zoom, vw = paneWidth / zoom, vh = paneHeight / zoom
  const left = Math.min(graph.left, vx), top = Math.min(graph.top, vy)
  const right = Math.max(graph.right, vx + vw), bottom = Math.max(graph.bottom, vy + vh)
  const scale = Math.max((right - left) / (width - 2 * padding), (bottom - top) / (height - 2 * padding), 0.001)
  const w = scale * width, h = scale * height
  const x = (left + right - w) / 2, y = (top + bottom - h) / 2
  const scaleRef = useRef(scale)
  scaleRef.current = scale

  useEffect(() => {
    if (!svg.current || !panZoom) return
    const map = XYMinimap({
      domNode: svg.current, panZoom,
      getTransform: () => store.getState().transform,
      getViewScale: () => scaleRef.current,
    })
    map.update({ translateExtent, width: paneWidth, height: paneHeight, pannable: true, zoomable: true, zoomStep: 1 })
    return () => map.destroy()
  }, [panZoom, paneWidth, paneHeight, store, translateExtent])

  return <Panel position="bottom-right" className="react-flow__minimap studio-minimap" data-testid="rf__minimap">
    <svg ref={svg} className="react-flow__minimap-svg" width={width} height={height}
      viewBox={`${x} ${y} ${w} ${h}`} role="img" aria-label="画布概览">
      {graph.shapes}
      <path fill="rgb(var(--c-editor-surface) / 0.55)" fillRule="evenodd"
        d={`M${x} ${y}h${w}v${h}h${-w}Z M${vx} ${vy}h${vw}v${vh}h${-vw}Z`} />
      <rect x={vx} y={vy} width={vw} height={vh} fill="none" stroke="rgb(var(--c-ready))" strokeWidth={scale} />
    </svg>
  </Panel>
})
