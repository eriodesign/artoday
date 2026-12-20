import { useEffect, useId, useLayoutEffect, useRef } from 'react'
import {
  Background, BackgroundVariant, Panel, ReactFlow, ReactFlowProvider, useReactFlow, useStore,
  type Edge, type Node, type ReactFlowProps, type FitViewOptions,
} from '@xyflow/react'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useCanvasPrefs } from '@/stores/canvasPrefs'
import { CanvasZoom } from './CanvasDock'
import { canvasFit } from './fitState'
import '@/styles/canvas.css'

/** The editor and viewers share gesture preferences, zoom limits and the board background. */
export function CanvasSurface<N extends Node, E extends Edge>({ children, ...props }: ReactFlowProps<N, E>) {
  const prefs = useCanvasPrefs()
  const id = useId()
  const root = useRef<HTMLDivElement>(null)
  const rf = useReactFlow()
  // React Flow handles cursor-anchored zoom. Only intercept zoom gestures for the center preference.
  useEffect(() => {
    const wrapper = root.current
    if (!wrapper || prefs.zoomAtCursor) return
    const wheel = (event: WheelEvent) => {
      if (!prefs.zoomOnScroll && !event.metaKey && !event.ctrlKey) return
      const control = event.target instanceof Element && event.target.closest('.nowheel, textarea, input, select, [role="dialog"]')
      if (control && wrapper.contains(control)) return
      if (!event.deltaY || !event.cancelable) return
      event.preventDefault()
      event.stopPropagation()
      canvasFit.clear()
      const delta = event.deltaY * (event.deltaMode === 1 ? 0.05 : event.deltaMode === 2 ? 1 : 0.002)
      void rf.zoomTo(Math.min(6, Math.max(0.05, rf.getZoom() * 2 ** (-delta * (event.ctrlKey ? 10 : 1)))))
    }
    wrapper.addEventListener('wheel', wheel, { capture: true, passive: false })
    return () => wrapper.removeEventListener('wheel', wheel, true)
  }, [prefs.zoomAtCursor, prefs.zoomOnScroll, rf])

  return (
    <ReactFlow<N, E>
      ref={root}
      minZoom={0.05}
      maxZoom={6}
      panOnScroll={!prefs.zoomOnScroll}
      zoomOnScroll={prefs.zoomOnScroll}
      zoomOnPinch
      zoomOnDoubleClick={false}
      panActivationKeyCode={null}
      deleteKeyCode={null}
      selectionKeyCode={null}
      proOptions={{ hideAttribution: true }}
      {...props}
    >
      <Background id={id} variant={prefs.background === 'grid' ? BackgroundVariant.Lines : BackgroundVariant.Dots}
        gap={19} size={prefs.background === 'grid' ? 1 : 1.25}
        color={prefs.background === 'plain' ? 'transparent' : 'rgb(var(--c-board-dot))'} bgColor="rgb(var(--c-board))" />
      {children}
    </ReactFlow>
  )
}

// Keep the zoom controls clear of the fitted content, including on short viewports.
const previewFit: FitViewOptions = { padding: { x: '28px', top: '20px', bottom: '76px' }, maxZoom: 1.7 }
const narrowFit: FitViewOptions = { ...previewFit, padding: { x: '18px', top: '64px', bottom: '76px' } }

function PreviewControls({ center }: { center?: { x: number; y: number } }) {
  const { fitView, getViewport, setViewport } = useReactFlow()
  const width = useStore((s) => s.width)
  const height = useStore((s) => s.height)
  const ready = useStore(s => !!s.panZoom)
  const last = useRef<{ x: number; y: number } | null>(null)
  const fitOptions = center && width <= 484 ? narrowFit : previewFit
  useLayoutEffect(() => {
    if (!width || !height || !ready) return
    if (!center) {
      if (!last.current) void fitView(fitOptions)
      last.current = { x: 0, y: 0 }
      return
    }
    // Recenter a pristine 1:1 view when the panel changes size. A pan, zoom,
    // fit or jump belongs to the user and must survive all subsequent polls.
    const next = { x: width / 2 - center.x, y: height / 2 - center.y }
    if (last.current) {
      const { x, y, zoom } = getViewport()
      if (zoom !== 1 || Math.abs(last.current.x - x) > 1 || Math.abs(last.current.y - y) > 1) return
      if (next.x === last.current.x && next.y === last.current.y) return
    }
    last.current = next
    void setViewport({ ...next, zoom: 1 })
  }, [width, height, ready, center, getViewport, setViewport, fitView, fitOptions])
  return <Panel position="bottom-left">
    <TooltipProvider delayDuration={250}><CanvasZoom fitOptions={fitOptions} /></TooltipProvider>
  </Panel>
}

type ViewerProps<N extends Node> = Pick<ReactFlowProps<N>, 'nodeTypes' | 'minZoom' | 'edges' | 'children'> & {
  nodes: N[]
  controls?: boolean
  center?: { x: number; y: number }
}

/** Always isolate a viewer, including when an app dialog is opened inside the editor. */
export function CanvasViewer<N extends Node>({ controls, nodes, center, children, ...props }: ViewerProps<N>) {
  return <ReactFlowProvider>
    <CanvasSurface nodes={nodes} {...props} className="cursor-grab" fitView={!controls}
      nodesDraggable={false} nodesConnectable={false} elementsSelectable={false} nodesFocusable={false} edgesFocusable={false}>
      {controls && <PreviewControls center={center} />}
      {children}
    </CanvasSurface>
  </ReactFlowProvider>
}
