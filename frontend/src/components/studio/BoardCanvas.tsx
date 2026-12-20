import { openFilm } from '@/stores/filmDesk'
import { foldedBranches, openVideoStudio } from '@/lib/videoGraph'
import { BoardActivity } from './BoardActivity'
import { BoardMiniMap } from './canvas/BoardMiniMap'
import { BoardMenu } from './canvas/BoardMenu'
import { useCanvasPrefs } from '@/stores/canvasPrefs'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type DragEvent } from 'react'
import { useBoardWiring } from './canvas/useBoardWiring'
import {
  EdgeToolbar, Position, ReactFlowProvider, ViewportPortal, SelectionMode, type EdgeMouseHandler,
  applyNodeChanges, useReactFlow, useStore, type Node, type NodeChange, type NodeMouseHandler, type Viewport, type XYPosition,
} from '@xyflow/react'
import { AnimatedEmpty } from '@/components/AnimatedEmpty'
import { CanvasSurface, CanvasViewer } from './canvas/CanvasSurface'
import { useBoardStore } from '@/stores/board'
import { useStudioUi } from '@/stores/studioUi'
import { useStudioStore } from '@/stores/studio'
import { boundsOf, openingViewport } from '@/lib/boardLayout'
import { snapBox, type Guide } from '@/lib/boardSnap'
import { isArtboardText } from './canvas/format'
import { showCopyPreview, moveCopyPreview } from './canvas/copyPreview'
import { AgentChoreographyLayer } from './canvas/AgentChoreographyLayer'
import { cancelChoreographyNodes } from '@/lib/agentChoreography'
import { SnapGuides } from './canvas/SnapGuides'
import { effectiveLocked, frameOwnerMap, inFrame, visibleElements } from '@/lib/layers'
import { duplicateSelection, pasteBoardClipboard, writeBoardClipboard } from '@/lib/boardClipboard'
import { fileMediaKind } from '@/lib/media'
import { addFilesToBoard } from '@/lib/boardUpload'
import { cn } from '@/lib/utils'
import { motionMs } from '@/lib/motion'
import { canvasFit } from './canvas/fitState'
import { studioActions } from '@/lib/studioActions'
import { Unplug } from 'lucide-react'
import { opSpecFor } from '@/lib/opNodes'
import { boardEdges, sameEdge, type BoardEdge } from '@/lib/boardEdges'
import type { BoardElement, OpElement } from '@/types/board'
import { boardNodeTypes, type BoardNodeData } from './BoardNodes'
import { SelectionToolbar } from './SelectionToolbar'
import { FlowOverview, FocusBar, useFlowControls, useFlowView } from './FlowOverview'
import { BoardChrome } from './BoardChrome'
import { JumpPalette } from './canvas/JumpPalette'

type BoardNode = Node<BoardNodeData>
type DragInput = { clientX?: number; clientY?: number; altKey?: boolean; ctrlKey?: boolean; metaKey?: boolean }

/** Auto-measure expanded AI nodes and design text from their content. */
function autoHeight(el: BoardElement) {
  return el.kind === 'op' || (el.kind === 'text' && el.tone === 'plain')
}

// React Flow mounts every unmeasured node without handle geometry, even with
// onlyRenderVisibleElements. Seed the same ports as BoardNodes / OperationCard.
// ResizeObserver takes over when the card enters the viewport.
function initialHandles(el: BoardElement): NonNullable<BoardNode['handles']> {
  if (el.kind === 'frame' || (el.kind === 'pending' && !el.opId)) return []
  const spec = el.kind === 'op' ? opSpecFor(el) : undefined
  const inputs = spec ? spec.inputs.map(p => 'in-' + p.key) : el.kind === 'film' ? ['references', 'reels'] : ['in']
  const handles: NonNullable<BoardNode['handles']> = inputs.map((id, i) => ({
    id, type: 'target', position: Position.Left, width: 9, height: 9,
    x: -4.5, y: el.h * (i + 0.5) / inputs.length - 4.5,
  }))
  if (el.kind !== 'pending' && el.kind !== 'film' && spec?.output !== 'score') handles.push({
    id: 'out', type: 'source', position: Position.Right, width: 9, height: 9,
    x: el.w - 4.5, y: el.h / 2 - 4.5,
  })
  return handles
}

function toNode(el: BoardElement, selected: boolean, bare?: boolean, locked = !!el.locked): BoardNode {
  return {
    id: el.id,
    type: el.kind,
    position: { x: el.x, y: el.y },
    data: { el, bare, locked },
    width: el.w,
    height: autoHeight(el) ? undefined : el.h,
    selected,
    // Locked layers and their descendants cannot be selected or dragged on the canvas. Unlock them in the layers panel.
    draggable: locked ? false : undefined,
    selectable: locked ? false : undefined,
    zIndex: el.kind === 'frame' ? -1 : undefined,
  }
}

/** Track whether the pointer is over the composer while dragging a canvas element as a reference. */
function overComposer(event: DragInput, composer: Element | null, cachedRect?: DOMRect | null): boolean {
  if (typeof event.clientX !== 'number' || typeof event.clientY !== 'number') return false
  if (!composer?.isConnected) return false
  const rect = cachedRect ?? composer.getBoundingClientRect()
  if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) return false
  return document.elementsFromPoint(event.clientX, event.clientY).includes(composer)
}

function sameGuides(a: Guide[], b: Guide[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    const x = a[i], y = b[i]
    if (x.vertical !== y.vertical || x.at !== y.at || x.start !== y.start || x.end !== y.end || x.gap !== y.gap || x.middle !== y.middle) {
      return false
    }
  }
  return true
}

function isTyping(target: EventTarget | null) {
  const el = target as HTMLElement | null
  if (!el) return false
  return el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable
}

function movableChildren(visible: BoardElement[], frame: BoardElement) {
  return visible.filter((el) => el.kind !== 'frame' && !el.locked && inFrame(el, frame))
}

const shortcutsBlocked = (e: Event) => {
  const ui = useStudioUi.getState()
  return e.defaultPrevented || isTyping(e.target) || ui.marketDialog || ui.previewId || ui.markId || ui.layerIds || ui.adjustId || ui.compareId ||
    ui.engineDialogOpen || document.querySelector('[role="dialog"][data-state="open"],[role="alertdialog"][data-state="open"]') ||
    (e.target instanceof Element && e.target.closest('[data-film-desk],[role="dialog"],[role="menu"],[role="listbox"]'))
}

function BoardInner({ spaceDown, setSpaceDown, openLibrary }: {
  spaceDown: boolean
  setSpaceDown: (down: boolean) => void
  openLibrary: (at: XYPosition) => void
}) {
  const prefs = useCanvasPrefs()
  const rf = useReactFlow()
  const { scope, shared, go, flows } = useFlowView()
  const elements = useBoardStore((s) => s.elements)
  const selectedIds = useBoardStore((s) => s.selectedIds)
  const focusRequest = useBoardStore((s) => s.focusRequest)
  const tool = useStudioUi((s) => s.tool)
  const showMinimap = useStudioUi((s) => s.showMinimap)
  const openPreview = useStudioUi((s) => s.openPreview)

  const wrapperRef = useRef<HTMLDivElement>(null)
  const [nodes, setNodes] = useState<BoardNode[]>([])
  const [dropActive, setDropActive] = useState(false)
  // Resync after dropping into chat to restore the original position and preserve output view filters and markers.
  const [nodesNonce, setNodesNonce] = useState(0)
  const showRelations = useStudioUi((s) => s.showRelations)
  const wiring = useBoardWiring(wrapperRef, openLibrary)
  const owners = useMemo(() => frameOwnerMap(elements), [elements])
  const folded = useMemo(() => foldedBranches(elements), [elements])
  useEffect(() => {
    // Selecting an internal layer explicitly reveals it, including nested groups.
    if (!folded.size || selectedIds.length !== 1) return
    const patches: Record<string, Partial<OpElement>> = {}
    for (const [root, children] of folded) if (children.has(selectedIds[0])) patches[root] = { collapsed: false }
    if (Object.keys(patches).length && useBoardStore.getState().teamRole !== 'viewer') useBoardStore.getState().updateMany(patches)
  }, [folded, selectedIds])
  const visible = useMemo(() => {
    const hidden = new Set<string>()
    folded.forEach(ids => ids.forEach(id => hidden.add(id)))
    const list = visibleElements(elements, owners).filter(el => !hidden.has(el.id))
    return scope ? list.filter(el => scope.has(el.id)) : list
  }, [elements, owners, scope, folded])
  const groupByChild = useMemo(() => {
    const groups = new Map<string, BoardElement>()
    for (const el of visible) {
      if (el.kind === 'frame' && !el.locked) el.memberIds?.forEach((id) => groups.set(id, el))
    }
    return groups
  }, [visible])
  const layout = useMemo(() => {
    const frames = visible.filter((el) => el.kind === 'frame').filter(f => !f.memberIds)
    return visible.map((el) => ({
      el,
      bare: el.kind === 'text'
        ? isArtboardText(el, frames)
        : (!prefs.showLabels && (el.kind === 'image' || el.kind === 'video')) ||
          (el.kind !== 'frame' && owners.has(el.id)),
      locked: effectiveLocked(el, owners),
    }))
  }, [visible, owners, prefs.showLabels])

  const panMode = tool === 'hand' || spaceDown
  const [wire, setWire] = useState<{ id: string; at: XYPosition } | null>(null)
  const selectWire = useCallback((id: string, point: XYPosition) => {
    useBoardStore.getState().setSelection([])
    useStudioUi.getState().setEditingText(null)
    setWire({ id, at: rf.screenToFlowPosition(point) })
  }, [rf])
  const onWireClick = useCallback<EdgeMouseHandler<BoardEdge>>((event, edge) => {
    if (panMode) return
    if (!edge.data) {
      setWire(null)
      useBoardStore.getState().setSelection([])
      return
    }
    event.preventDefault()
    selectWire(edge.id, { x: event.clientX, y: event.clientY })
  }, [panMode, selectWire])
  // Keep wire selection independent from React Flow's node marquee selection.
  const edgeCache = useRef(new Map<string, BoardEdge>())
  const edges = useMemo(() => showRelations ? boardEdges(visible).map((edge): BoardEdge => {
    if (!edge.data || panMode) return { ...edge, focusable: false }
    return {
      ...edge,
      selected: wire?.id === edge.id,
      className: cn(edge.className, 'board-wire'),
      ariaLabel: '画布连线，按 Delete 或退格键断开',
      domAttributes: {
        onFocus(event) {
          if (!event.currentTarget.matches(':focus-visible')) return
          const rect = event.currentTarget.getBoundingClientRect()
          selectWire(edge.id, { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 })
        },
      },
    }
  }).map((edge) => {
    // Every board change rebuilds the wires. Reuse unchanged ones so React Flow
    // only redraws edges whose route or state actually changed.
    const prev = edgeCache.current.get(edge.id)
    return prev && sameEdge(prev, edge) ? prev : edge
  }) : [], [visible, showRelations, panMode, wire, selectWire])
  useEffect(() => {
    edgeCache.current = new Map(edges.map((edge) => [edge.id, edge]))
  }, [edges])
  const connection = wire && !selectedIds.length && !panMode && edges.find(e => e.selected)?.data
  useEffect(() => {
    if (wire && !connection) setWire(null)
  }, [wire, connection])
  const disconnect = useCallback(() => {
    if (connection) studioActions.disconnect(connection.opId, connection.link)
    setWire(null)
  }, [connection])

  const frameChildren = useRef<Map<string, { ids: string[]; origin: { x: number; y: number }; starts: Record<string, { x: number; y: number }> }>>(new Map())

  // Map elements to React Flow nodes and retain local positions during a drag so progress events cannot move them back.
  useLayoutEffect(() => {
    const sel = new Set(selectedIds)
    setNodes((prev) => {
      const prevById = new Map(prev.map((n) => [n.id, n]))
      const next = layout.map(({ el, bare, locked }) => {
        const p = prevById.get(el.id)
        // Selecting an output outlines and labels its sources, preserves sibling outputs and dims unrelated items. Selecting a source highlights its outputs.
        const selected = sel.has(el.id)
        // Reuse unchanged nodes and retain measurements during box selection to avoid rerendering the full canvas.
        if (p && p.data.el === el && p.data.bare === bare &&
          Boolean(p.data.locked) === locked &&
          (p.draggable === false) === locked &&
          p.selected === selected &&
          (p.dragging || (p.position.x === el.x && p.position.y === el.y))) return p
        const n = toNode(el, selected, bare, locked)
        // A measured auto-height node must stay visible while React Flow observes
        // its next layout. Losing measured here blurs the editor on every line break.
        if (p?.measured && p.type === n.type && (autoHeight(el) || (p.width === n.width && p.height === n.height))) {
          n.measured = p.measured
        } else {
          n.handles = initialHandles(el)
          // fitView only includes nodes with measured bounds. Use the saved size
          // for distant nodes without constraining the CSS height of editable text.
          n.measured = { width: el.w, height: Math.max(1, el.h) }
        }
        if (p?.dragging) return { ...n, position: p.position, dragging: true }
        return n
      })
      return next.length === prev.length && next.every((node, i) => node === prev[i]) ? prev : next
    })
  }, [layout, selectedIds, nodesNonce])

  const updateViewCenter = useCallback(() => {
    const wrap = wrapperRef.current
    if (!wrap) return
    const r = wrap.getBoundingClientRect()
    const c = rf.screenToFlowPosition({ x: r.left + r.width / 2, y: r.top + r.height / 2 })
    useBoardStore.getState().setViewCenter({ x: Math.round(c.x), y: Math.round(c.y) })
  }, [rf])

  // Side panels change the viewport center. Place new assets inside the visible area.
  const restoring = useRef(false)
  const opening = useRef<BoardElement[] | null>(visible)
  useEffect(() => {
    const wrap = wrapperRef.current
    if (!wrap) return
    let last: DOMRect | null = null
    canvasFit.clear()
    const observer = new ResizeObserver(() => {
      if (!wrap.clientWidth || !wrap.clientHeight) return
      const rect = wrap.getBoundingClientRect()
      const prev = last
      last = rect
      if (opening.current) {
        const mode = useCanvasPrefs.getState().opening
        const vp = openingViewport(opening.current, !scope && mode === 'resume' ? useBoardStore.getState().viewport : null, wrap.clientWidth, wrap.clientHeight)
        // A shared model can be hundreds of rows away. Frame the product and
        // its own steps first, keeping the original coordinates untouched.
        const initialIds = useBoardStore.getState().focusRequest?.ids
        const b = scope ? boundsOf(opening.current.filter(el => !shared?.has(el.id)))
          : initialIds && boundsOf(opening.current.filter(el => initialIds.includes(el.id)))
        if (b) {
          vp.zoom = Math.max(0.05, Math.min(1, (wrap.clientWidth - 144) / b.w, (wrap.clientHeight - 158) / b.h))
          vp.x = wrap.clientWidth / 2 + 16 - (b.x + b.w / 2) * vp.zoom
          vp.y = wrap.clientHeight / 2 - (b.y + b.h / 2) * vp.zoom
        } else if (mode === 'actual') {
          vp.x = wrap.clientWidth / 2 - (wrap.clientWidth / 2 - vp.x) / vp.zoom
          vp.y = wrap.clientHeight / 2 - (wrap.clientHeight / 2 - vp.y) / vp.zoom
          vp.zoom = 1
        }
        opening.current = null
        restoring.current = true
        wrap.style.setProperty('--board-zoom', String(vp.zoom))
        void rf.setViewport(vp).then(updateViewCenter).finally(() => { restoring.current = false })
        return
      }
      // A side panel opening or closing moves the pane's edge. Keep the content where it is on
      // screen, or keep fitting if the user just asked for a fit and has not moved since.
      if (prev && (prev.width !== rect.width || prev.height !== rect.height || prev.left !== rect.left || prev.top !== rect.top)) {
        if (canvasFit.active) void rf.fitView({ padding: 0.2 })
        else if (prev.left !== rect.left || prev.top !== rect.top) {
          const { x, y, zoom } = rf.getViewport()
          void rf.setViewport({ x: x - (rect.left - prev.left), y: y - (rect.top - prev.top), zoom })
        }
      }
      updateViewCenter()
    })
    observer.observe(wrap)
    return () => observer.disconnect()
  }, [rf, updateViewCenter])

  // Pan to a newly requested result when it appears outside the viewport.
  useEffect(() => {
    if (!focusRequest || !wrapperRef.current || opening.current) return
    const els = focusRequest.ids.filter(id => !scope || scope.has(id)).map((id) => useBoardStore.getState().get(id)).filter(Boolean) as BoardElement[]
    const b = boundsOf(els)
    if (!b) return
    const { x: tx, y: ty, zoom } = rf.getViewport()
    const W = wrapperRef.current.clientWidth
    const H = wrapperRef.current.clientHeight
    const sx = b.x * zoom + tx
    const sy = b.y * zoom + ty
    const visible = sx >= 64 && sy >= 60 && sx + b.w * zoom <= W - 26 && sy + b.h * zoom <= H - 52
    if (focusRequest.onlyIfOffscreen && visible) return
    const fits = b.w * zoom < W * 0.85 && b.h * zoom < H * 0.85
    canvasFit.clear()
    if (fits) rf.setCenter(b.x + b.w / 2, b.y + b.h / 2, { zoom, duration: motionMs(450) })
    else rf.fitBounds({ x: b.x, y: b.y, width: b.w, height: b.h }, { padding: 0.2, duration: motionMs(450) })
    window.setTimeout(updateViewCenter, motionMs(450) + 50)
  }, [focusRequest, rf, updateViewCenter])

  const grab = useRef<XYPosition | null>(null)
  const dragCopy = useRef<{ ids: string[]; cancelled?: boolean } | null>(null)
  const preview = useRef<HTMLDivElement>(null)
  const lastUserMoveRef = useRef(0)

  // React Flow measures new cards as they enter the viewport. Keep their live
  // bounds locally, then update layout/export data once per pan or zoom.
  const moving = useRef(false)
  const measured = useRef(new Map<string, { el: BoardElement; height: number }>())
  const commitHeights = useCallback(() => {
    if (!measured.current.size) return
    const current = useBoardStore.getState().elements
    let next: BoardElement[] | undefined
    current.forEach((el, i) => {
      const entry = measured.current.get(el.id)
      // An edit or generation event may have replaced the card during the gesture.
      if (!entry || entry.el !== el) return
      next ??= current.slice()
      next[i] = { ...el, h: entry.height }
    })
    measured.current.clear()
    if (next) useBoardStore.setState({ elements: next })
  }, [])
  const onNodesChange = useCallback((changes: NodeChange<BoardNode>[]) => {
    if (dragCopy.current) {
      // The controlled nodes and their wires stay where they are during a copy.
      changes = changes.filter(c => c.type !== 'position')
      if (!changes.length) return
    }
    // Persist measured heights for AI nodes and text so layout, alignment and merged exports can use them.
    const heights = new Map<string, number>()
    for (const c of changes) {
      if (c.type === 'dimensions' && c.dimensions && c.dimensions.height > 0) {
        heights.set(c.id, c.dimensions.height)
      }
    }
    setNodes(ns => {
      const next = applyNodeChanges(changes, ns)
      // Once measured, let React Flow retain the real bounds across edits and moves.
      if (heights.size) for (const n of next) {
        if (n.handles && heights.has(n.id)) delete n.handles
      }
      return next
    })
    if (heights.size) {
      const board = useBoardStore.getState()
      for (const [id, height] of heights) {
        const el = board.get(id)
        if (!el || !autoHeight(el) || Math.abs(el.h - height) <= 1) measured.current.delete(id)
        else measured.current.set(id, { el, height: Math.round(height) })
      }
      if (!moving.current) commitHeights()
    }
    const selChanges = changes.filter((c) => c.type === 'select')
    if (selChanges.length) {
      const st = useBoardStore.getState()
      const ownerMap = frameOwnerMap(st.elements)
      const cur = new Set(st.selectedIds)
      for (const c of selChanges) {
        if (c.type !== 'select') continue
        if (c.selected) {
          if (!effectiveLocked(st.get(c.id), ownerMap)) cur.add(c.id)
        } else cur.delete(c.id)
      }
      const order = st.elements.map((e) => e.id).filter((id) => cur.has(id))
      st.setSelection(order)
    }
  }, [commitHeights])

  const targets = useRef<BoardElement[]>([])
  const snapView = useRef<(Viewport & { w: number; h: number; nearby: BoardElement[] }) | null>(null)
  const composer = useRef<Element | null>(null)
  const composerRect = useRef<DOMRect | null>(null)
  const [guides, setGuides] = useState<Guide[]>([])

  const [copying, setCopying] = useState(false)
  // React Flow begins drag tracking only after crossing its movement threshold.
  // Anchor a copy to the initial press so even a fast first move is preserved.
  const copyDelta = useCallback((event: DragInput) => {
    if (!dragCopy.current || !grab.current || event.clientX == null || event.clientY == null) return
    const pos = rf.screenToFlowPosition({ x: event.clientX, y: event.clientY })
    return { x: pos.x - grab.current.x, y: pos.y - grab.current.y }
  }, [rf])

  const onNodeDragStart = useCallback((event: DragInput, node: BoardNode, dragged: BoardNode[]) => {
    useStudioUi.getState().setDragging(true)
    composer.current = document.querySelector('[data-composer-drop]')
    composerRect.current = composer.current ? composer.current.getBoundingClientRect() : null
    snapView.current = null
    frameChildren.current.clear()
    const moved = dragged.length ? dragged : [node]
    cancelChoreographyNodes(moved.map(n => n.id))
    // Latch the modifier at drag start so releasing Option before the mouse still copies.
    dragCopy.current = event.altKey ? { ids: [...new Set(moved.map(n => groupByChild.get(n.id)?.id ?? n.id))] } : null
    setCopying(!!dragCopy.current)
    const excluded = new Set(moved.map((n) => n.id))
    for (const n of moved) {
      const el = useBoardStore.getState().get(n.id)
      if (!el) continue
      const group = groupByChild.get(el.id)
      if (el.kind !== 'frame' && !group) continue
      // Move a whole group when any member is dragged and leave unrelated layers in place.
      const inside = group
        ? [group, ...movableChildren(visible, group).filter((child) => child.id !== el.id)]
        : movableChildren(visible, el)
      for (const child of inside) excluded.add(child.id)
      frameChildren.current.set(el.id, {
        ids: inside.map((c) => c.id),
        origin: { x: el.x, y: el.y },
        starts: Object.fromEntries(inside.map((c) => [c.id, { x: c.x, y: c.y }])),
      })
    }
    if (dragCopy.current && preview.current) {
      const roots = new Set(dragCopy.current.ids)
      showCopyPreview(preview.current, visible.filter(el => roots.has(el.id) || roots.has(owners.get(el.id)?.id ?? '')))
      const delta = copyDelta(event)
      if (delta) moveCopyPreview(preview.current, delta.x, delta.y)
    }
    targets.current = visible.filter((el) => !excluded.has(el.id) && el.kind !== 'pending')
  }, [visible, groupByChild, owners, copyDelta])

  // Apply one snap offset to the entire selection. Keep React Flow's raw coordinates and record one history entry on release.
  const alignDrag = useCallback((raw: BoardNode[], event: DragInput, over: boolean) => {
    const delta = copyDelta(event)
    const moved = delta ? raw.map(n => ({
      ...n,
      position: { x: n.data.el.x + delta.x, y: n.data.el.y + delta.y },
    })) : raw
    const bypass = over || event.metaKey || event.ctrlKey
    const wrap = wrapperRef.current
    if (bypass || !useCanvasPrefs.getState().snap || !wrap || !targets.current.length) {
      setGuides((cur) => cur.length ? [] : cur)
      return moved
    }
    const { x, y, zoom } = rf.getViewport()
    const w = wrap.clientWidth
    const h = wrap.clientHeight
    // Targets are fixed for a drag. Invalidate when auto-pan or resize moves the viewport.
    const last = snapView.current
    if (!last || last.x !== x || last.y !== y || last.zoom !== zoom || last.w !== w || last.h !== h) {
      const nearby = targets.current.filter(e =>
        e.x * zoom + x < w && e.y * zoom + y < h && (e.x + e.w) * zoom + x > 0 && (e.y + e.h) * zoom + y > 0)
      snapView.current = { x, y, zoom, w, h, nearby }
    }
    const box = boundsOf(moved.map((n) => ({ ...n.position, w: n.data.el.w, h: n.data.el.h })))!
    const snap = snapBox(box, snapView.current!.nearby, zoom)
    setGuides((cur) => sameGuides(cur, snap.guides) ? cur : snap.guides)
    if (!snap.dx && !snap.dy) return moved
    return moved.map((n) => ({ ...n, position: { x: n.position.x + snap.dx, y: n.position.y + snap.dy } }))
  }, [rf, copyDelta])

  const onNodeDrag = useCallback((event: DragInput, node: BoardNode, dragged: BoardNode[]) => {
    const over = overComposer(event, composer.current, composerRect.current)
    useStudioUi.getState().setChatDropHover(over)
    const raw = dragged.length ? dragged : [node]
    if (dragCopy.current?.cancelled) return
    const moved = alignDrag(raw, event, over)
    if (dragCopy.current) {
      const { position, data } = moved[0]
      moveCopyPreview(preview.current, position.x - data.el.x, position.y - data.el.y)
      return
    }
    if (!frameChildren.current.size && raw === moved) return
    const positions = new Map(moved.map((n) => [n.id, n.position]))
    for (const n of moved) {
      const fc = frameChildren.current.get(n.id)
      if (!fc) continue
      const dx = n.position.x - fc.origin.x
      const dy = n.position.y - fc.origin.y
      for (const id of fc.ids) positions.set(id, { x: fc.starts[id].x + dx, y: fc.starts[id].y + dy })
    }
    setNodes((ns) => ns.map((n) => {
      const position = positions.get(n.id)
      return position ? { ...n, position } : n
    }))
  }, [alignDrag])

  const onNodeDragStop = useCallback((event: DragInput, node: BoardNode, dragged: BoardNode[]) => {
    useStudioUi.getState().setDragging(false)
    useStudioUi.getState().setChatDropHover(false)
    const over = overComposer(event, composer.current, composerRect.current)
    const moved = alignDrag(dragged.length ? dragged : [node], event, over)
    targets.current = []
    snapView.current = null
    composer.current = null
    composerRect.current = null
    setGuides([])
    const copy = dragCopy.current
    dragCopy.current = null
    grab.current = null
    preview.current?.replaceChildren()
    setCopying(false)
    if (over || copy) {
      frameChildren.current.clear()
      // Ordinary drags into the chat moved real nodes. Copy drags only moved the preview.
      if (!copy) {
        setNodes((ns) => ns.map((n) => {
          const el = useBoardStore.getState().get(n.id)
          if (!el || (!n.dragging && n.position.x === el.x && n.position.y === el.y)) return n
          return { ...n, position: { x: el.x, y: el.y }, dragging: false }
        }))
        setNodesNonce((v) => v + 1)
      }
      if (copy?.cancelled) return
      if (over) {
        useStudioStore.getState().pin(moved.map((n) => n.id))
        useStudioUi.getState().focusComposer()
      } else if (copy) {
        const first = moved[0]
        const origin = useBoardStore.getState().get(first.id)
        if (origin) {
          const dx = first.position.x - origin.x
          const dy = first.position.y - origin.y
          if (dx || dy) duplicateSelection(copy.ids, { x: dx, y: dy })
        }
      }
      return
    }
    const patches: Record<string, Partial<BoardElement>> = {}
    const round = (v: number) => Math.round(v * 1000) / 1000
    for (const n of moved) patches[n.id] = { x: round(n.position.x), y: round(n.position.y) }
    for (const [frameId, fc] of frameChildren.current) {
      const f = moved.find((n) => n.id === frameId)
      if (!f) continue
      const dx = f.position.x - fc.origin.x
      const dy = f.position.y - fc.origin.y
      for (const id of fc.ids) patches[id] = { x: round(fc.starts[id].x + dx), y: round(fc.starts[id].y + dy) }
    }
    frameChildren.current.clear()
    const board = useBoardStore.getState()
    for (const [root, children] of folded) {
      const op = board.get(root)
      if (!op || patches[root]?.x == null || patches[root].y == null) continue
      const dx = patches[root].x! - op.x
      const dy = patches[root].y! - op.y
      for (const id of children) {
        const child = board.get(id)
        if (child && !effectiveLocked(child, owners)) patches[id] = { x: round(child.x + dx), y: round(child.y + dy) }
      }
    }
    const changed = Object.entries(patches).some(([id, p]) => {
      const e = board.get(id)
      return e && (e.x !== p.x || e.y !== p.y)
    })
    if (changed) {
      board.updateMany(patches, { history: true })
      const group = moved.length === 1 && groupByChild.get(moved[0].id)
      if (group) board.setSelection([group.id])
    } else setNodesNonce((v) => v + 1)
  }, [alignDrag, groupByChild, folded, owners])

  const onMoveStart = useCallback((event: MouseEvent | TouchEvent | null) => {
    moving.current = true
    // Only the user's own pan or zoom ends a fit. Programmatic moves arrive without an event.
    if (event) {
      lastUserMoveRef.current = Date.now()
      canvasFit.clear()
    }
  }, [])
  const onMoveEnd = useCallback((_: unknown, vp: Viewport) => {
    moving.current = false
    commitHeights()
    if (!scope && !restoring.current) useBoardStore.getState().setViewport({ x: Math.round(vp.x), y: Math.round(vp.y), zoom: Number(vp.zoom.toFixed(3)) })
    // Avoid invalidating the whole subtree on every zoom tick.
    wrapperRef.current?.style.setProperty('--board-zoom', String(vp.zoom))
    updateViewCenter()
  }, [scope, updateViewCenter, commitHeights])

  const pasteInPlace = useRef(false)
  // Shortcuts read the current view through a ref, so the window listeners are bound
  // once instead of on every board change (each progress event rebuilt them).
  const view = useRef({ visible, connection, disconnect, go, scope, flows, wire })
  useLayoutEffect(() => { view.current = { visible, connection, disconnect, go, scope, flows, wire } })
  // Keyboard shortcuts.
  useEffect(() => {
    const cancelCopy = () => {
      if (!dragCopy.current) return
      dragCopy.current.cancelled = true
      preview.current?.replaceChildren()
      useStudioUi.getState().setChatDropHover(false)
      setGuides([])
      setCopying(false)
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (shortcutsBlocked(e)) return
      const { visible, connection, disconnect, go, scope, flows, wire } = view.current
      const st = useBoardStore.getState()
      const mod = e.metaKey || e.ctrlKey
      if (e.isComposing) return
      if (dragCopy.current) {
        if (e.key === 'Escape') {
          e.preventDefault()
          cancelCopy()
        }
        return
      }
      pasteInPlace.current = mod && e.shiftKey && e.code === 'KeyV'
      // Only the platform's native modifier emits clipboard events. Chromium
      // on macOS also omits the paste event for Command + Shift + V.
      if (mod && !e.altKey && !useStudioUi.getState().dragging) {
        const mac = /Mac|iPhone|iPad/.test(navigator.platform)
        const alternate = mac ? !e.metaKey : !e.ctrlKey
        if (alternate && !e.shiftKey && (e.code === 'KeyC' || e.code === 'KeyX') && !window.getSelection()?.toString()) {
          if (!e.repeat && writeBoardClipboard(null, e.code === 'KeyX')) e.preventDefault()
          return
        }
        if (e.code === 'KeyV' && (alternate || (mac && e.shiftKey)) && pasteBoardClipboard(null, e.shiftKey)) {
          e.preventDefault()
          return
        }
      }
      if (e.code === 'Space') {
        if (mod || e.altKey || (e.target instanceof Element && e.target.closest('button') && !e.target.closest('.canvas-footer'))) return
        e.preventDefault()
        setSpaceDown(true)
        return
      }
      const sel = st.selectedIds
      if (connection && (e.key === 'Delete' || e.key === 'Backspace')) {
        e.preventDefault()
        disconnect()
        return
      }
      if ((e.key === 'Delete' || e.key === 'Backspace') && sel.length) {
        e.preventDefault()
        // Protect locked layers and members of locked groups from keyboard deletion.
        const ownerMap = frameOwnerMap(st.elements)
        st.removeElements(sel.filter((id) => !effectiveLocked(st.get(id), ownerMap)))
      } else if (e.key.startsWith('Arrow') && sel.length) {
        // Nudge with arrow keys. Hold Shift for 10 px steps.
        e.preventDefault()
        const step = e.shiftKey ? 10 : 1
        const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0
        const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0
        const ownerMap = frameOwnerMap(st.elements)
        const patches: Record<string, Partial<BoardElement>> = {}
        for (const id of sel) {
          const el = st.get(id)
          if (!el || effectiveLocked(el, ownerMap)) continue
          patches[id] = { x: el.x + dx, y: el.y + dy }
          if (el.kind === 'frame') {
            for (const child of movableChildren(visible, el)) {
              if (!effectiveLocked(child, ownerMap)) patches[child.id] = { x: child.x + dx, y: child.y + dy }
            }
          }
        }
        st.updateMany(patches, { history: !e.repeat })
      } else if (mod && (e.code === 'BracketRight' || e.code === 'BracketLeft') && sel.length) {
        // Check physical keys because Shift changes e.key to a closing or opening brace.
        e.preventDefault()
        const up = e.code === 'BracketRight'
        st.reorder(sel, up ? (e.shiftKey ? 'front' : 'forward') : (e.shiftKey ? 'back' : 'backward'))
      } else if (mod && e.shiftKey && e.key.toLowerCase() === 'l' && sel.length) {
        e.preventDefault()
        studioActions.toggleLock(sel)
      } else if (mod && e.shiftKey && e.key.toLowerCase() === 'h' && sel.length) {
        e.preventDefault()
        studioActions.toggleHidden(sel)
      } else if (mod && e.key.toLowerCase() === 'g' && sel.length) {
        e.preventDefault()
        if (e.repeat) return
        if (e.shiftKey) studioActions.ungroup(sel)
        else studioActions.group(sel)
      } else if (mod && e.key.toLowerCase() === 'e' && sel.length) {
        e.preventDefault()
        void studioActions.flatten(sel)
      } else if (!mod && e.shiftKey && e.code === 'Digit3' && (flows.length || scope)) {
        e.preventDefault()
        if (!e.repeat) go('grid')
      } else if (!mod && e.shiftKey && e.code === 'Digit1') {
        e.preventDefault()
        canvasFit.mark()
        rf.fitView({ padding: 0.2, duration: motionMs(250) })
      } else if (!mod && e.shiftKey && e.code === 'Digit2' && sel.length) {
        e.preventDefault()
        canvasFit.clear()
        rf.fitView({ nodes: sel.map((id) => ({ id })), padding: 0.2, duration: motionMs(250) })
      } else if ((mod && !e.shiftKey && e.key.toLowerCase() === 'k') || (!mod && e.key === '/')) {
        e.preventDefault()
        useStudioUi.getState().setJumpOpen(true)
      } else if (!mod && !e.shiftKey && e.key.toLowerCase() === 'm') {
        e.preventDefault()
        useStudioUi.getState().toggleMinimap()
      } else if (!mod && e.key.toLowerCase() === 't') {
        e.preventDefault()
        studioActions.addDesignText()
      } else if (!mod && e.key.toLowerCase() === 'f') {
        e.preventDefault()
        studioActions.addFrame()
      } else if (mod && e.key.toLowerCase() === 'z') {
        e.preventDefault()
        if (e.shiftKey) st.redo()
        else st.undo()
      } else if (mod && e.key.toLowerCase() === 'y') {
        e.preventDefault()
        st.redo()
      } else if (mod && e.key.toLowerCase() === 'a') {
        e.preventDefault()
        const ownerMap = frameOwnerMap(st.elements)
        st.setSelection(visible.filter((el) => el.kind !== 'pending' && !effectiveLocked(el, ownerMap)).map((el) => el.id))
      } else if (mod && e.key.toLowerCase() === 'd' && st.selectedIds.length) {
        e.preventDefault()
        if (e.repeat) return
        const ids = duplicateSelection(sel)
        if (ids?.length) st.focus(ids, true)
      } else if (e.key === 'Escape') {
        if (!wire && !sel.length && scope) go('grid')
        setWire(null)
        st.setSelection([])
      } else if (mod && (e.key === '0' || e.key === '1')) {
        e.preventDefault()
        if (e.key === '1') {
          canvasFit.clear()
          rf.zoomTo(1, { duration: motionMs(200) })
        } else {
          canvasFit.mark()
          rf.fitView({ padding: 0.2, duration: motionMs(300) })
        }
      } else if (mod && (e.key === '=' || e.key === '+')) {
        e.preventDefault()
        canvasFit.clear()
        rf.zoomIn({ duration: motionMs(150) })
      } else if (mod && e.key === '-') {
        e.preventDefault()
        canvasFit.clear()
        rf.zoomOut({ duration: motionMs(150) })
      } else if (!mod && e.key.toLowerCase() === 'v') {
        useStudioUi.getState().setTool('select')
      } else if (!mod && e.key.toLowerCase() === 'h') {
        useStudioUi.getState().setTool('hand')
      }
    }
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') setSpaceDown(false)
      if (e.code === 'KeyV') pasteInPlace.current = false
    }
    const onCopy = (e: ClipboardEvent) => {
      if (shortcutsBlocked(e) || !e.clipboardData || useStudioUi.getState().dragging || window.getSelection()?.toString()) return
      if (writeBoardClipboard(e.clipboardData, e.type === 'cut')) e.preventDefault()
    }
    const onPaste = (e: ClipboardEvent) => {
      if (shortcutsBlocked(e) || useStudioUi.getState().dragging) return
      const files = Array.from(e.clipboardData?.files ?? []).filter((f) => fileMediaKind(f))
      if (files.length) {
        e.preventDefault()
        void addFilesToBoard(files)
      } else if (e.clipboardData && pasteBoardClipboard(e.clipboardData, pasteInPlace.current)) {
        e.preventDefault()
      }
      pasteInPlace.current = false
    }
    // Intercept arrow keys before React Flow moves a focused node locally so nudges enter canvas history.
    const onNodeKey = (e: KeyboardEvent) => {
      if ((!e.key.startsWith('Arrow') && e.code !== 'Space') || !(e.target instanceof Element) ||
        !e.target.matches('.studio-board .react-flow__node, .studio-board .react-flow__nodesselection-rect')) return
      onKeyDown(e)
      if (e.defaultPrevented) e.stopPropagation()
    }
    const onBlur = () => {
      setSpaceDown(false)
      if (dragCopy.current) {
        cancelCopy()
        useStudioUi.getState().setDragging(false)
      }
    }
    window.addEventListener('keydown', onNodeKey, true)
    window.addEventListener('blur', onBlur)
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    window.addEventListener('copy', onCopy)
    window.addEventListener('cut', onCopy)
    window.addEventListener('paste', onPaste)
    return () => {
      window.removeEventListener('keydown', onNodeKey, true)
      window.removeEventListener('blur', onBlur)
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('copy', onCopy)
      window.removeEventListener('cut', onCopy)
      window.removeEventListener('paste', onPaste)
    }
  }, [rf, setSpaceDown])

  const onDrop = useCallback((e: DragEvent) => {
    if (!e.currentTarget.contains(e.target as globalThis.Node)) return
    e.preventDefault()
    setDropActive(false)
    const files = Array.from(e.dataTransfer.files ?? [])
    if (!files.length) return
    const at = rf.screenToFlowPosition({ x: e.clientX, y: e.clientY })
    void addFilesToBoard(files, at)
  }, [rf])

  const onNodeClick = useCallback<NodeMouseHandler<BoardNode>>((e, n) => {
    // A plain click inside a multi-selection selects only the clicked node, overriding React Flow's default.
    if (panMode || n.data.el.locked || e.shiftKey || e.metaKey || e.ctrlKey) return
    const cur = useBoardStore.getState().selectedIds
    const id = groupByChild.get(n.id)?.id ?? n.id
    if (cur.length > 1 || cur[0] !== id) useBoardStore.getState().setSelection([id])
  }, [panMode, groupByChild])
  const onNodeDoubleClick = useCallback<NodeMouseHandler<BoardNode>>((_, n) => {
    if (n.type === 'image' || n.type === 'video') openPreview(n.id)
    const el = n.data.el
    if (el.kind === 'film' && !n.data.locked) openFilm(undefined, el.id)
    if (el.kind !== 'op' || n.data.locked) return
    if (el.tool === 'concat_video') openVideoStudio(el.id)
    else if (el.collapsed) useBoardStore.getState().updateElement(el.id, { collapsed: false }, { history: true })
  }, [openPreview])

  const empty = elements.length === 0

  return (
    <BoardMenu visible={visible} edges={edges} openLibrary={openLibrary} resetWire={() => setWire(null)}>
    <div
      ref={wrapperRef}
      onMouseDownCapture={e => {
        if (e.button !== 0) return
        grab.current = rf.screenToFlowPosition({ x: e.clientX, y: e.clientY })
      }}
      onDoubleClick={panMode ? undefined : wiring.onDoubleClick}
      className={cn('studio-board relative h-full w-full', panMode && 'tool-hand', copying && 'copy-drag')}
      onDragOver={(e) => {
        if (!e.currentTarget.contains(e.target as globalThis.Node)) return
        if (Array.from(e.dataTransfer.types).includes('Files')) {
          e.preventDefault()
          setDropActive(true)
        }
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDropActive(false)
      }}
      onDrop={onDrop}
    >
      {copying && <div className="pointer-events-none absolute left-1/2 top-16 z-50 -translate-x-1/2 rounded-full bg-editor-text px-3 py-1.5 text-xs text-sheet shadow">
        松开复制 · Esc 取消
      </div>}
      <CanvasSurface
        nodes={nodes}
        edges={edges}
        onEdgeClick={panMode ? undefined : onWireClick}
        nodeTypes={boardNodeTypes}
        onNodesChange={onNodesChange}
        {...wiring.connections}
        connectionRadius={36}
        onNodeDragStart={onNodeDragStart}
        onNodeDrag={onNodeDrag}
        onNodeDragStop={onNodeDragStop}
        onNodeClick={onNodeClick}
        onNodeDoubleClick={onNodeDoubleClick}
        onMoveStart={onMoveStart}
        onMoveEnd={onMoveEnd}
        onPaneClick={() => { setWire(null); useBoardStore.getState().setSelection([]); useStudioUi.getState().setEditingText(null) }}
        panOnDrag={panMode ? [0, 1] : [1]}
        selectionOnDrag={!panMode}
        selectionMode={SelectionMode.Partial}
        nodesConnectable={!panMode}
        nodesDraggable={!panMode}
        elementsSelectable={!panMode}
        multiSelectionKeyCode={['Meta', 'Shift', 'Control']}
        onlyRenderVisibleElements
      >
        <BoardActivity />
        <AgentChoreographyLayer wrapperRef={wrapperRef} nodes={nodes} edges={edges} lastUserMoveRef={lastUserMoveRef} />
        <ViewportPortal>
          <div ref={preview} aria-hidden="true" data-i18n-skip="" className="board-copy-preview" />
        </ViewportPortal>
        {showMinimap && <BoardMiniMap nodes={nodes} />}
        {wire && connection && (
          <EdgeToolbar edgeId={wire.id} x={wire.at.x} y={wire.at.y} isVisible>
            <button type="button" className="nodrag nopan flex -translate-y-6 items-center gap-1.5 whitespace-nowrap rounded-lg border border-line bg-sheet px-2.5 py-1.5 text-xs font-medium text-editor-text shadow-md hover:text-hot"
              onClick={disconnect} title="Delete / Backspace">
              <Unplug size={14} />删除连线
            </button>
          </EdgeToolbar>
        )}
        <SelectionToolbar />
      </CanvasSurface>

      {guides.length > 0 && <SnapGuides guides={guides} />}

      {empty && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <div className="flex flex-col items-center gap-2 text-center">
            <AnimatedEmpty scene="canvas" width={136} />
            <div className="text-[13px] font-bold text-editor-text">双击空白处打开节点库</div>
            <div className="text-xs text-mute">从端口向左或向右拉线，查找可连接的节点</div>
          </div>
        </div>
      )}

      {wiring.overlays}
      <JumpPalette />

      {dropActive && (
        <div className="pointer-events-none absolute inset-3 z-50 flex items-center justify-center rounded-xl border-2 border-dashed border-mark bg-lime/15">
          <div className="rounded-md border border-line bg-sheet px-3 py-2 text-xs font-[650] text-editor-text">松手即可添加到画布</div>
        </div>
      )}
    </div>
    </BoardMenu>
  )
}

/** Current viewport transform for positioning floating controls in screen coordinates. */
export function useViewportTransform() {
  return useStore((s) => s.transform)
}

export function BoardCanvas() {
  const [spaceDown, setSpaceDown] = useState(false)
  const [libraryAt, setLibraryAt] = useState<XYPosition | null>(null)
  const { grid, active } = useFlowControls()
  useEffect(() => { setSpaceDown(false); setLibraryAt(null) }, [grid, active?.id])
  if (grid) return <FlowOverview />
  return (
    <div className="flex h-full min-h-0 flex-col">
      {active && <FocusBar />}
      <ReactFlowProvider key={active?.id ?? 'board'}>
        <div className="canvas-workspace relative min-h-0 w-full flex-1">
          <BoardInner spaceDown={spaceDown} setSpaceDown={setSpaceDown} openLibrary={setLibraryAt} />
          <BoardChrome spaceDown={spaceDown} libraryAt={libraryAt} setLibraryAt={setLibraryAt} />
        </div>
      </ReactFlowProvider>
    </div>
  )
}

// Keep the normal node renderers, but do not mount studio editing handlers in a viewer session.
export function SharedPreview() {
  const elements = useBoardStore((s) => s.elements)
  const nodes = useMemo(() => {
    const visible = visibleElements(elements)
    const frames = visible.filter(el => el.kind === 'frame')
    return visible.map(el => toNode(el, false, isArtboardText(el, frames)))
  }, [elements])
  return <div className="studio-board min-h-0 flex-1 [&_.react-flow__nodes]:pointer-events-none [&_.react-flow__node]:pointer-events-none!">
    <CanvasViewer nodes={nodes} nodeTypes={boardNodeTypes} minZoom={0.02} />
  </div>
}
