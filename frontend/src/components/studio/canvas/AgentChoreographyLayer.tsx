import { useCallback, useEffect, useLayoutEffect, useRef, useState, type MutableRefObject, type RefObject } from 'react'
import { ViewportPortal, useReactFlow, type Edge, type Node } from '@xyflow/react'
import {
  WIRE_COLORS,
  burstSpeedMultiplier,
  curvedCursorPoint,
  easeInOutCubic,
  easeOutCubic,
  portPointForElement,
  smoothWirePath,
  subscribeChoreography,
  subscribeChoreographyCancel,
  type ChoreographyEvent,
  type ChoreographyStep,
  type Point,
} from '@/lib/agentChoreography'
import { motionMs, reducedMotion } from '@/lib/motion'
import { useBoardStore } from '@/stores/board'
import { useCanvasPrefs } from '@/stores/canvasPrefs'
import { t } from '@/stores/locale'

interface AgentShell {
  id: string
  label: string
  mark?: string
  color: string
}

interface ActiveStep {
  step: ChoreographyStep
  startedAt: number
  duration: number
  fromPos: Point
  revealed: Set<string>
  sourcePinged?: boolean
  wireFrom?: Point
  wireTo?: Point
}

interface MovePin {
  visualX: number
  visualY: number
  targetX: number
  targetY: number
  expiresAt: number
}

interface QueuedStep {
  step: ChoreographyStep
  waitUntil?: number
}

interface AgentLane extends AgentShell {
  pos: Point
  hasPos: boolean
  idleSince: number
  fading: boolean
  waitFrames: number
  queue: QueuedStep[]
  active?: ActiveStep
}

interface AgentDomRefs {
  cursor?: HTMLDivElement | null
  action?: HTMLSpanElement | null
  wireGroup?: SVGGElement | null
  wireGlow?: SVGPathElement | null
  wireLine?: SVGPathElement | null
  wireStart?: SVGCircleElement | null
  wireTip?: SVGCircleElement | null
}

interface Props {
  wrapperRef: RefObject<HTMLDivElement | null>
  nodes: Node[]
  edges: Edge[]
  lastUserMoveRef: MutableRefObject<number>
}

const PIN_TTL_MS = 9000
const IDLE_FADE_MS = 3200
const IDLE_REMOVE_MS = 3800
const MAX_QUEUE_STEPS = 16
const SVG_NS = 'http://www.w3.org/2000/svg'
const FOCUS_COMMANDS = new Set(['canvas_add', 'canvas_notes', 'canvas_workflow', 'canvas_select', 'canvas_import', 'canvas_upload'])

function isMcpCursorEnabled() {
  return useCanvasPrefs.getState().mcpCursor !== false
}

function escapeAttr(value: string) {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') return CSS.escape(value)
  return value.replace(/["\\]/g, '\\$&')
}

function queryNodeEl(root: HTMLElement | null, id: string): HTMLElement | null {
  if (!root) return null
  return root.querySelector<HTMLElement>(`.react-flow__node[data-id="${escapeAttr(id)}"]`)
}

function queryEdgeEl(root: HTMLElement | null, id: string): SVGElement | null {
  if (!root) return null
  return root.querySelector<SVGElement>(`.react-flow__edge[data-id="${escapeAttr(id)}"]`)
}

function stepEntryPoint(step: ChoreographyStep): Point {
  if (step.kind === 'spawn') {
    const first = step.items[0]
    return { x: first.x + first.w / 2, y: first.y + Math.min(28, first.h / 2) }
  }
  if (step.kind === 'drag') {
    return { x: step.item.fromX + step.item.w / 2, y: step.item.fromY + Math.min(22, step.item.h / 2) }
  }
  if (step.kind === 'arrange') {
    const cx = step.items.reduce((s, i) => s + i.fromX + i.w / 2, 0) / step.items.length
    const cy = step.items.reduce((s, i) => s + i.fromY + i.h / 2, 0) / step.items.length
    return { x: cx, y: cy }
  }
  if (step.kind === 'wire') return step.wire.from
  return step.target
}

function playNodePopIn(el: HTMLElement) {
  if (typeof el.animate !== 'function') return
  try {
    el.animate(
      [
        { opacity: 0, translate: '0px 16px' },
        { opacity: 1, translate: '0px 0px' },
      ],
      { duration: 280, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' },
    )
  } catch { /* ignore unsupported WAAPI */ }
}

function playEdgeReveal(el: SVGElement) {
  if (typeof el.animate !== 'function') return
  try {
    el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 160, easing: 'ease-out' })
  } catch { /* ignore */ }
}

function nodeSize(node: Node | undefined): { w: number; h: number } {
  if (!node) return { w: 300, h: 240 }
  const w = Number(node.measured?.width ?? node.width ?? (node.style as { width?: number } | undefined)?.width ?? 300)
  const h = Number(node.measured?.height ?? node.height ?? (node.style as { height?: number } | undefined)?.height ?? 240)
  return { w: Number.isFinite(w) && w > 0 ? w : 300, h: Number.isFinite(h) && h > 0 ? h : 240 }
}

/**
 * Zero-re-render MCP live canvas choreography layer.
 * Keeps Zustand/React Flow mutations synchronous while animating AI cursors,
 * curved FLIP node drags with live elastic wires, and Bezier connections on the compositor.
 */
export function AgentChoreographyLayer({ wrapperRef, nodes, edges, lastUserMoveRef }: Props) {
  const rf = useReactFlow()
  const [shells, setShells] = useState<AgentShell[]>([])

  const lanesRef = useRef<Map<string, AgentLane>>(new Map())
  const domRef = useRef<Map<string, AgentDomRefs>>(new Map())
  const rippleHostRef = useRef<HTMLDivElement>(null)
  const dragWiresRef = useRef<SVGGElement>(null)
  const rafRef = useRef<number>(0)

  // Latest committed React Flow geometry so FLIP deltas always align with actual DOM transforms.
  const nodesMapRef = useRef<Map<string, Node>>(new Map())
  const edgesListRef = useRef<Edge[]>([])

  // Pre-paint pins and temporary masks with hard failsafe expirations so no element can stay stuck.
  const movePinsRef = useRef<Map<string, MovePin>>(new Map())
  const hiddenNodesRef = useRef<Map<string, number>>(new Map())
  const hiddenEdgesRef = useRef<Map<string, number>>(new Map())
  const dragHiddenEdgesRef = useRef<Set<string>>(new Set())
  const touchedNodesRef = useRef<Set<string>>(new Set())
  const touchedEdgesRef = useRef<Set<string>>(new Set())
  const activeTimersRef = useRef<Map<string, number>>(new Map())

  const syncShells = useCallback(() => {
    const next: AgentShell[] = []
    for (const lane of lanesRef.current.values()) {
      next.push({ id: lane.id, label: lane.label, mark: lane.mark, color: lane.color })
    }
    setShells(prev => {
      if (prev.length === next.length && prev.every((p, i) =>
        p.id === next[i].id && p.label === next[i].label && p.mark === next[i].mark && p.color === next[i].color)) {
        return prev
      }
      return next
    })
  }, [])

  const restoreDragHiddenEdges = useCallback((keep?: Set<string>) => {
    const root = wrapperRef.current
    for (const id of [...dragHiddenEdgesRef.current]) {
      if (keep?.has(id)) continue
      dragHiddenEdgesRef.current.delete(id)
      if (hiddenEdgesRef.current.has(id)) continue
      const el = queryEdgeEl(root, id)
      if (el) el.style.opacity = ''
    }
    if (!keep?.size) dragWiresRef.current?.replaceChildren()
  }, [wrapperRef])

  const clearNodeVisual = useCallback((id: string) => {
    movePinsRef.current.delete(id)
    hiddenNodesRef.current.delete(id)
    touchedNodesRef.current.delete(id)
    const timer = activeTimersRef.current.get(id)
    if (timer) {
      window.clearTimeout(timer)
      activeTimersRef.current.delete(id)
    }
    const el = queryNodeEl(wrapperRef.current, id)
    if (el) {
      el.style.translate = ''
      el.style.opacity = ''
      el.removeAttribute('data-mcp-active')
      el.style.removeProperty('--mcp-accent')
    }
  }, [wrapperRef])

  const clearEdgeVisual = useCallback((id: string, animate = false) => {
    hiddenEdgesRef.current.delete(id)
    dragHiddenEdgesRef.current.delete(id)
    touchedEdgesRef.current.delete(id)
    const el = queryEdgeEl(wrapperRef.current, id)
    if (el) {
      el.style.opacity = ''
      if (animate) playEdgeReveal(el)
    }
  }, [wrapperRef])

  const markNodeActive = useCallback((id: string, mode: string, color: string, autoClearMs?: number) => {
    const el = queryNodeEl(wrapperRef.current, id)
    if (!el) return
    touchedNodesRef.current.add(id)
    el.dataset.mcpActive = mode
    el.style.setProperty('--mcp-accent', color)
    const prev = activeTimersRef.current.get(id)
    if (prev) window.clearTimeout(prev)
    if (autoClearMs) {
      activeTimersRef.current.set(id, window.setTimeout(() => {
        activeTimersRef.current.delete(id)
        const cur = queryNodeEl(wrapperRef.current, id)
        if (cur && cur.dataset.mcpActive === mode) {
          cur.removeAttribute('data-mcp-active')
          cur.style.removeProperty('--mcp-accent')
        }
      }, autoClearMs))
    } else {
      activeTimersRef.current.delete(id)
    }
  }, [wrapperRef])

  const spawnRipple = useCallback((at: Point, color: string, variant: 'pop' | 'snap' | 'run' | 'vanish' = 'pop') => {
    const host = rippleHostRef.current
    if (!host) return
    const dot = document.createElement('span')
    dot.className = `mcp-ripple mcp-ripple-${variant}`
    dot.style.left = `${at.x.toFixed(1)}px`
    dot.style.top = `${at.y.toFixed(1)}px`
    dot.style.setProperty('--mcp-accent', color)
    host.append(dot)
    window.setTimeout(() => dot.remove(), variant === 'run' ? 560 : 420)
  }, [])

  const resolveHandlePoint = useCallback((nodeId: string, handleId: string, fallback: Point): Point => {
    const root = wrapperRef.current
    if (!root) return fallback
    const handle = root.querySelector<HTMLElement>(
      `.react-flow__handle[data-nodeid="${escapeAttr(nodeId)}"][data-handleid="${escapeAttr(handleId)}"]`,
    )
    if (!handle) return fallback
    const rect = handle.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return fallback
    return rf.screenToFlowPosition({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 })
  }, [rf, wrapperRef])

  const hideWireFor = useCallback((agentId: string) => {
    const refs = domRef.current.get(agentId)
    if (!refs?.wireGroup) return
    refs.wireGroup.style.opacity = '0'
    refs.wireGlow?.setAttribute('d', '')
    refs.wireLine?.setAttribute('d', '')
  }, [])

  const hasPendingMoveFor = useCallback((nodeId: string, excludeLane?: AgentLane) => {
    for (const lane of lanesRef.current.values()) {
      if (lane !== excludeLane && lane.active) {
        const s = lane.active.step
        if (s.kind === 'drag' && s.item.id === nodeId) return true
        if (s.kind === 'arrange' && s.items.some(i => i.id === nodeId)) return true
      }
      for (const { step: s } of lane.queue) {
        if (s.kind === 'drag' && s.item.id === nodeId) return true
        if (s.kind === 'arrange' && s.items.some(i => i.id === nodeId)) return true
      }
    }
    return false
  }, [])

  const applyPendingPins = useCallback(() => {
    const root = wrapperRef.current
    if (!root) return
    for (const [id, pin] of movePinsRef.current) {
      const node = nodesMapRef.current.get(id)
      const el = queryNodeEl(root, id)
      if (!el || !node) continue
      // Compute offset against React Flow's actual committed position so pre-commit renders never flash backward.
      const dx = pin.visualX - node.position.x
      const dy = pin.visualY - node.position.y
      el.style.translate = Math.abs(dx) < 0.05 && Math.abs(dy) < 0.05 ? '' : `${dx.toFixed(1)}px ${dy.toFixed(1)}px`
      touchedNodesRef.current.add(id)
    }
    for (const id of hiddenNodesRef.current.keys()) {
      const el = queryNodeEl(root, id)
      if (!el) continue
      el.style.opacity = '0'
      touchedNodesRef.current.add(id)
    }
    for (const id of hiddenEdgesRef.current.keys()) {
      const el = queryEdgeEl(root, id)
      if (!el) continue
      el.style.opacity = '0'
      touchedEdgesRef.current.add(id)
    }
  }, [wrapperRef])

  // Render live elastic Bezier wires attached to any currently FLIP-dragged nodes so edges never detach mid-drag.
  const syncDragWires = useCallback(() => {
    const host = dragWiresRef.current
    const root = wrapperRef.current
    if (!host || !root) return
    if (!movePinsRef.current.size) {
      restoreDragHiddenEdges()
      return
    }
    const activeIds = new Set<string>()
    const nextPaths: Array<{ d: string; color: string }> = []
    for (const edge of edgesListRef.current) {
      if (hiddenEdgesRef.current.has(edge.id)) continue
      const srcPin = movePinsRef.current.get(edge.source)
      const tgtPin = movePinsRef.current.get(edge.target)
      if (!srcPin && !tgtPin) continue
      const srcNode = nodesMapRef.current.get(edge.source)
      const tgtNode = nodesMapRef.current.get(edge.target)
      if (!srcNode || !tgtNode) continue
      activeIds.add(edge.id)
      if (!dragHiddenEdgesRef.current.has(edge.id)) {
        dragHiddenEdgesRef.current.add(edge.id)
        const el = queryEdgeEl(root, edge.id)
        if (el) el.style.opacity = '0'
      }
      const srcSize = nodeSize(srcNode)
      const tgtSize = nodeSize(tgtNode)
      const srcX = srcPin ? srcPin.visualX : srcNode.position.x
      const srcY = srcPin ? srcPin.visualY : srcNode.position.y
      const tgtX = tgtPin ? tgtPin.visualX : tgtNode.position.x
      const tgtY = tgtPin ? tgtPin.visualY : tgtNode.position.y
      const board = useBoardStore.getState()
      const srcEl = board.get(edge.source)
      const tgtEl = board.get(edge.target)
      const fromPt = srcEl
        ? portPointForElement({ ...srcEl, x: srcX, y: srcY, w: srcSize.w, h: srcSize.h }, edge.sourceHandle || 'out')
        : { x: srcX + srcSize.w, y: srcY + srcSize.h / 2 }
      const toPt = tgtEl
        ? portPointForElement({ ...tgtEl, x: tgtX, y: tgtY, w: tgtSize.w, h: tgtSize.h }, edge.targetHandle || 'in')
        : { x: tgtX, y: tgtY + tgtSize.h / 2 }
      const stroke = (edge.style as { stroke?: string } | undefined)?.stroke || WIRE_COLORS.image
      nextPaths.push({ d: smoothWirePath(fromPt, toPt), color: stroke })
    }
    restoreDragHiddenEdges(activeIds)
    while (host.childNodes.length > nextPaths.length) host.lastChild?.remove()
    for (let i = 0; i < nextPaths.length; i++) {
      let path = host.childNodes[i] as SVGPathElement | undefined
      if (!path) {
        path = document.createElementNS(SVG_NS, 'path')
        path.setAttribute('class', 'mcp-drag-wire')
        host.appendChild(path)
      }
      path.setAttribute('d', nextPaths[i].d)
      path.style.stroke = nextPaths[i].color
    }
  }, [restoreDragHiddenEdges, wrapperRef])

  // Track latest committed React Flow nodes/edges synchronously before paint and apply FLIP pins.
  useLayoutEffect(() => {
    const map = new Map<string, Node>()
    for (const n of nodes) map.set(n.id, n)
    nodesMapRef.current = map
    edgesListRef.current = edges
    if (!movePinsRef.current.size && !hiddenNodesRef.current.size && !hiddenEdgesRef.current.size) return
    applyPendingPins()
    syncDragWires()
  }, [nodes, edges, applyPendingPins, syncDragWires])

  const flushAll = useCallback(() => {
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current)
      rafRef.current = 0
    }
    for (const id of [...touchedNodesRef.current, ...movePinsRef.current.keys(), ...hiddenNodesRef.current.keys()]) {
      clearNodeVisual(id)
    }
    for (const id of [...touchedEdgesRef.current, ...hiddenEdgesRef.current.keys()]) {
      clearEdgeVisual(id)
    }
    restoreDragHiddenEdges()
    movePinsRef.current.clear()
    hiddenNodesRef.current.clear()
    hiddenEdgesRef.current.clear()
    lanesRef.current.clear()
    rippleHostRef.current?.replaceChildren()
    syncShells()
  }, [clearEdgeVisual, clearNodeVisual, restoreDragHiddenEdges, syncShells])

  const isBoundsVisible = useCallback((bounds: { x: number; y: number; w: number; h: number } | undefined): boolean => {
    const wrap = wrapperRef.current
    if (!bounds || !wrap) return true
    const { x: tx, y: ty, zoom } = rf.getViewport()
    const W = wrap.clientWidth
    const H = wrap.clientHeight
    const sx = bounds.x * zoom + tx
    const sy = bounds.y * zoom + ty
    return sx >= 48 && sy >= 48 && sx + bounds.w * zoom <= W - 48 && sy + bounds.h * zoom <= H - 48
  }, [rf, wrapperRef])

  const maybeFollowCamera = useCallback((event: ChoreographyEvent): boolean => {
    const bounds = event.focusBounds
    const wrap = wrapperRef.current
    if (!bounds || !wrap) return false
    // Commands that already invoke board.focus() handle their own framing.
    if (FOCUS_COMMANDS.has(event.command)) return false
    // Never fight a user who recently panned or zoomed the board.
    if (Date.now() - lastUserMoveRef.current < 2200) return false
    if (isBoundsVisible(bounds)) return false
    const { zoom } = rf.getViewport()
    const W = wrap.clientWidth
    const H = wrap.clientHeight
    const dur = motionMs(420)
    const fits = bounds.w * zoom < W * 0.85 && bounds.h * zoom < H * 0.85
    if (fits) void rf.setCenter(bounds.x + bounds.w / 2, bounds.y + bounds.h / 2, { zoom, duration: dur })
    else void rf.fitBounds({ x: bounds.x, y: bounds.y, width: bounds.w, height: bounds.h }, { padding: 0.22, duration: dur })
    return true
  }, [isBoundsVisible, lastUserMoveRef, rf, wrapperRef])

  const finishStep = useCallback((lane: AgentLane, active: ActiveStep) => {
    const { step } = active
    if (step.kind === 'spawn') {
      for (const item of step.items) {
        if (!active.revealed.has(item.id)) {
          active.revealed.add(item.id)
          const el = queryNodeEl(wrapperRef.current, item.id)
          hiddenNodesRef.current.delete(item.id)
          if (el) {
            el.style.opacity = ''
            playNodePopIn(el)
          }
        }
      }
    } else if (step.kind === 'drag') {
      const id = step.item.id
      if (hasPendingMoveFor(id, lane)) {
        const pin = movePinsRef.current.get(id)
        if (pin) {
          pin.visualX = step.item.toX
          pin.visualY = step.item.toY
        }
      } else {
        clearNodeVisual(id)
      }
      spawnRipple({ x: step.item.toX + step.item.w / 2, y: step.item.toY + Math.min(22, step.item.h / 2) }, lane.color, 'pop')
    } else if (step.kind === 'arrange') {
      for (const item of step.items) {
        if (hasPendingMoveFor(item.id, lane)) {
          const pin = movePinsRef.current.get(item.id)
          if (pin) {
            pin.visualX = item.toX
            pin.visualY = item.toY
          }
        } else {
          clearNodeVisual(item.id)
        }
      }
      const cx = step.items.reduce((s, i) => s + i.toX + i.w / 2, 0) / step.items.length
      const cy = step.items.reduce((s, i) => s + i.toY + i.h / 2, 0) / step.items.length
      spawnRipple({ x: cx, y: cy }, lane.color, 'pop')
    } else if (step.kind === 'wire') {
      hideWireFor(lane.id)
      clearEdgeVisual(step.wire.edgeId, true)
      const wireColor = WIRE_COLORS[step.wire.wireKind] || lane.color
      spawnRipple(active.wireTo ?? step.wire.to, wireColor, 'snap')
      markNodeActive(step.wire.targetId, 'wire', wireColor, 360)
    } else if (step.kind === 'touch') {
      const variant = step.mode === 'run' ? 'run' : 'pop'
      spawnRipple(step.target, lane.color, variant)
      for (const id of step.ids) markNodeActive(id, step.mode, lane.color, step.mode === 'run' ? 520 : 340)
    } else if (step.kind === 'delete') {
      spawnRipple(step.target, lane.color, 'vanish')
    }
    const refs = domRef.current.get(lane.id)
    if (refs?.cursor) refs.cursor.dataset.state = 'idle'
    if (refs?.action) refs.action.textContent = ''
  }, [clearEdgeVisual, clearNodeVisual, hasPendingMoveFor, hideWireFor, markNodeActive, spawnRipple, wrapperRef])

  const tickRef = useRef<(now: number) => void>(() => {})

  const ensureLoop = useCallback(() => {
    if (rafRef.current) return
    rafRef.current = requestAnimationFrame(now => tickRef.current(now))
  }, [])

  tickRef.current = (now: number) => {
    rafRef.current = 0
    if (document.hidden || reducedMotion() || !isMcpCursorEnabled()) {
      flushAll()
      return
    }

    // Sweep any expired failsafe pins so nothing can ever remain stuck hidden or displaced.
    for (const [id, pin] of movePinsRef.current) {
      if (now >= pin.expiresAt) clearNodeVisual(id)
    }
    for (const [id, exp] of hiddenNodesRef.current) {
      if (now >= exp) clearNodeVisual(id)
    }
    for (const [id, exp] of hiddenEdgesRef.current) {
      if (now >= exp) clearEdgeVisual(id)
    }

    // Re-apply pending pins/masks every frame so nodes newly mounted by onlyRenderVisibleElements during a pan stay pinned.
    if (movePinsRef.current.size || hiddenNodesRef.current.size || hiddenEdgesRef.current.size) {
      applyPendingPins()
    }

    let removedAny = false
    for (const [agentId, lane] of lanesRef.current) {
      const refs = domRef.current.get(agentId)

      // Promote next queued step once the cursor shell DOM is mounted and any offscreen camera pan has brought it in view.
      if (!lane.active && lane.queue.length > 0) {
        if (!refs?.cursor && lane.waitFrames < 6) {
          lane.waitFrames++
          continue
        }
        const head = lane.queue[0]
        if (head.waitUntil && now < head.waitUntil) {
          lane.idleSince = 0
          continue
        }
        lane.waitFrames = 0
        const { step: nextStep } = lane.queue.shift()!
        const speed = burstSpeedMultiplier(lane.queue.length)
        const duration = Math.max(160, Math.round(nextStep.duration / speed))
        const entry = stepEntryPoint(nextStep)
        if (!lane.hasPos) {
          lane.pos = { x: entry.x - 130, y: entry.y - 84 }
          lane.hasPos = true
        } else {
          // If jumping across a distant offscreen pan, bring the cursor to the near edge along the incoming vector so the sweep stays in view.
          const dx = lane.pos.x - entry.x
          const dy = lane.pos.y - entry.y
          const dist = Math.hypot(dx, dy)
          if (dist > 900) {
            const scale = 520 / dist
            lane.pos = { x: entry.x + dx * scale, y: entry.y + dy * scale }
          }
        }
        const active: ActiveStep = {
          step: nextStep,
          startedAt: now,
          duration,
          fromPos: { ...lane.pos },
          revealed: new Set(),
        }
        if (nextStep.kind === 'wire') {
          active.wireFrom = resolveHandlePoint(nextStep.wire.sourceId, nextStep.wire.sourceHandle, nextStep.wire.from)
          active.wireTo = resolveHandlePoint(nextStep.wire.targetId, nextStep.wire.targetHandle, nextStep.wire.to)
        }
        lane.active = active
        lane.idleSince = 0
        lane.fading = false
      }

      if (lane.active) {
        const active = lane.active
        const { step } = active
        const u = Math.min(1, (now - active.startedAt) / active.duration)

        if (refs?.action) refs.action.textContent = t(step.action)

        if (step.kind === 'spawn') {
          if (step.items.length === 1) {
            const item = step.items[0]
            const target = { x: item.x + item.w / 2, y: item.y + Math.min(28, item.h / 2) }
            lane.pos = curvedCursorPoint(active.fromPos, target, easeOutCubic(u), 0.75)
            if (refs?.cursor) refs.cursor.dataset.state = 'add'
            if (u >= 0.45 && !active.revealed.has(item.id)) {
              active.revealed.add(item.id)
              hiddenNodesRef.current.delete(item.id)
              const el = queryNodeEl(wrapperRef.current, item.id)
              if (el) {
                el.style.opacity = ''
                playNodePopIn(el)
              }
              spawnRipple(target, lane.color, 'pop')
              markNodeActive(item.id, 'add', lane.color, 400)
            }
          } else {
            const first = step.items[0]
            const last = step.items[step.items.length - 1]
            const startPt = { x: first.x + first.w / 2, y: first.y + first.h / 2 }
            const endPt = { x: last.x + last.w / 2, y: last.y + last.h / 2 }
            lane.pos = u < 0.2
              ? curvedCursorPoint(active.fromPos, startPt, easeOutCubic(u / 0.2), 0.6)
              : curvedCursorPoint(startPt, endPt, easeInOutCubic((u - 0.2) / 0.8), 0.5)
            if (refs?.cursor) refs.cursor.dataset.state = 'add'
            step.items.forEach((item, idx) => {
              const gate = 0.14 + (idx / Math.max(1, step.items.length - 1)) * 0.68
              if (u >= gate && !active.revealed.has(item.id)) {
                active.revealed.add(item.id)
                hiddenNodesRef.current.delete(item.id)
                const el = queryNodeEl(wrapperRef.current, item.id)
                if (el) {
                  el.style.opacity = ''
                  playNodePopIn(el)
                }
              }
            })
          }
        } else if (step.kind === 'drag') {
          const item = step.item
          const grabOffsetX = item.w / 2
          const grabOffsetY = Math.min(24, item.h / 2)
          const grabStart = { x: item.fromX + grabOffsetX, y: item.fromY + grabOffsetY }
          const approachEnd = 0.28
          const grabEnd = 0.34
          const pin = movePinsRef.current.get(item.id)
          const node = nodesMapRef.current.get(item.id)
          const el = pin && node ? queryNodeEl(wrapperRef.current, item.id) : null
          if (u < approachEnd) {
            lane.pos = curvedCursorPoint(active.fromPos, grabStart, easeOutCubic(u / approachEnd), 0.75)
            if (refs?.cursor) refs.cursor.dataset.state = 'move'
            if (pin && el && node) {
              pin.visualX = item.fromX
              pin.visualY = item.fromY
              el.style.translate = `${(pin.visualX - node.position.x).toFixed(1)}px ${(pin.visualY - node.position.y).toFixed(1)}px`
              touchedNodesRef.current.add(item.id)
            }
          } else if (u < grabEnd) {
            lane.pos = grabStart
            if (refs?.cursor) refs.cursor.dataset.state = 'drag'
            if (pin && el && node) {
              pin.visualX = item.fromX
              pin.visualY = item.fromY
              el.style.translate = `${(pin.visualX - node.position.x).toFixed(1)}px ${(pin.visualY - node.position.y).toFixed(1)}px`
              el.dataset.mcpActive = 'drag'
              el.style.setProperty('--mcp-accent', lane.color)
              touchedNodesRef.current.add(item.id)
            }
          } else {
            const d = easeInOutCubic((u - grabEnd) / (1 - grabEnd))
            const cur = curvedCursorPoint({ x: item.fromX, y: item.fromY }, { x: item.toX, y: item.toY }, d, 0.45)
            lane.pos = { x: cur.x + grabOffsetX, y: cur.y + grabOffsetY }
            if (refs?.cursor) refs.cursor.dataset.state = 'drag'
            if (pin && el && node) {
              pin.visualX = cur.x
              pin.visualY = cur.y
              el.style.translate = `${(cur.x - node.position.x).toFixed(1)}px ${(cur.y - node.position.y).toFixed(1)}px`
              el.dataset.mcpActive = 'drag'
              el.style.setProperty('--mcp-accent', lane.color)
              touchedNodesRef.current.add(item.id)
            }
          }
        } else if (step.kind === 'arrange') {
          const n = step.items.length
          const fromCenter = {
            x: step.items.reduce((s, i) => s + i.fromX + i.w / 2, 0) / n,
            y: step.items.reduce((s, i) => s + i.fromY + i.h / 2, 0) / n,
          }
          const toCenter = {
            x: step.items.reduce((s, i) => s + i.toX + i.w / 2, 0) / n,
            y: step.items.reduce((s, i) => s + i.toY + i.h / 2, 0) / n,
          }
          const split = 0.22
          if (u < split) {
            lane.pos = curvedCursorPoint(active.fromPos, fromCenter, easeOutCubic(u / split), 0.65)
            if (refs?.cursor) refs.cursor.dataset.state = 'move'
          } else {
            const p = (u - split) / (1 - split)
            lane.pos = curvedCursorPoint(fromCenter, toCenter, easeInOutCubic(p), 0.65)
            if (refs?.cursor) refs.cursor.dataset.state = 'drag'
            step.items.forEach((item, idx) => {
              const stagger = (idx / Math.max(1, n - 1)) * 0.24
              const local = Math.max(0, Math.min(1, (p - stagger) / (1 - stagger)))
              const e = easeOutCubic(local)
              const curX = item.fromX + (item.toX - item.fromX) * e
              const curY = item.fromY + (item.toY - item.fromY) * e
              const pin = movePinsRef.current.get(item.id)
              const node = nodesMapRef.current.get(item.id)
              const el = pin && node ? queryNodeEl(wrapperRef.current, item.id) : null
              if (pin && el && node) {
                pin.visualX = curX
                pin.visualY = curY
                el.style.translate = `${(curX - node.position.x).toFixed(1)}px ${(curY - node.position.y).toFixed(1)}px`
                el.dataset.mcpActive = 'drag'
                el.style.setProperty('--mcp-accent', lane.color)
                touchedNodesRef.current.add(item.id)
              }
            })
          }
        } else if (step.kind === 'wire') {
          const fromPt = active.wireFrom ?? step.wire.from
          const toPt = active.wireTo ?? step.wire.to
          const split = 0.28
          if (u < split) {
            lane.pos = curvedCursorPoint(active.fromPos, fromPt, easeOutCubic(u / split), 0.65)
            if (refs?.cursor) refs.cursor.dataset.state = 'move'
            if (u >= split * 0.82 && !active.sourcePinged) {
              active.sourcePinged = true
              spawnRipple(fromPt, WIRE_COLORS[step.wire.wireKind] || lane.color, 'snap')
            }
          } else {
            const d = easeInOutCubic((u - split) / (1 - split))
            const tip = curvedCursorPoint(fromPt, toPt, d, 0.5)
            lane.pos = tip
            if (refs?.cursor) refs.cursor.dataset.state = 'wire'
            if (refs?.wireGroup) {
              const pathD = smoothWirePath(fromPt, tip)
              refs.wireGroup.dataset.portKind = step.wire.wireKind
              refs.wireGroup.style.opacity = '1'
              refs.wireGlow?.setAttribute('d', pathD)
              refs.wireLine?.setAttribute('d', pathD)
              refs.wireStart?.setAttribute('cx', fromPt.x.toFixed(1))
              refs.wireStart?.setAttribute('cy', fromPt.y.toFixed(1))
              refs.wireTip?.setAttribute('cx', tip.x.toFixed(1))
              refs.wireTip?.setAttribute('cy', tip.y.toFixed(1))
            }
          }
        } else if (step.kind === 'touch' || step.kind === 'delete') {
          lane.pos = curvedCursorPoint(active.fromPos, step.target, easeOutCubic(u), 0.65)
          if (refs?.cursor) refs.cursor.dataset.state = step.kind === 'delete' ? 'delete' : step.mode
        }

        if (u >= 1) {
          finishStep(lane, active)
          lane.active = undefined
          if (!lane.queue.length) lane.idleSince = now
        }
      } else {
        if (!lane.idleSince) lane.idleSince = now
        const idleMs = now - lane.idleSince
        if (idleMs >= IDLE_REMOVE_MS) {
          hideWireFor(agentId)
          lanesRef.current.delete(agentId)
          domRef.current.delete(agentId)
          removedAny = true
          continue
        }
        if (idleMs >= IDLE_FADE_MS && !lane.fading) {
          lane.fading = true
          if (refs?.cursor) refs.cursor.dataset.fading = 'true'
        }
      }

      if (refs?.cursor) {
        refs.cursor.style.transform = `translate3d(${lane.pos.x.toFixed(1)}px, ${lane.pos.y.toFixed(1)}px, 0)`
        if (!lane.fading && refs.cursor.dataset.fading) delete refs.cursor.dataset.fading
      }
    }

    syncDragWires()
    if (removedAny) syncShells()

    if (lanesRef.current.size > 0 || movePinsRef.current.size > 0 || hiddenNodesRef.current.size > 0 || hiddenEdgesRef.current.size > 0) {
      rafRef.current = requestAnimationFrame(next => tickRef.current(next))
    }
  }

  useEffect(() => {
    const unsub = subscribeChoreography(event => {
      if (document.hidden || reducedMotion() || !isMcpCursorEnabled()) return
      const now = performance.now()
      const expiresAt = now + PIN_TTL_MS

      // Register FLIP move pins anchored to each step's start coordinates; chained moves keep their live visual position.
      for (const step of event.steps) {
        if (step.kind === 'drag') {
          const item = step.item
          const existing = movePinsRef.current.get(item.id)
          if (existing) {
            existing.targetX = item.toX
            existing.targetY = item.toY
            existing.expiresAt = expiresAt
          } else {
            movePinsRef.current.set(item.id, {
              visualX: item.fromX,
              visualY: item.fromY,
              targetX: item.toX,
              targetY: item.toY,
              expiresAt,
            })
          }
        } else if (step.kind === 'arrange') {
          for (const item of step.items) {
            const existing = movePinsRef.current.get(item.id)
            if (existing) {
              existing.targetX = item.toX
              existing.targetY = item.toY
              existing.expiresAt = expiresAt
            } else {
              movePinsRef.current.set(item.id, {
                visualX: item.fromX,
                visualY: item.fromY,
                targetX: item.toX,
                targetY: item.toY,
                expiresAt,
              })
            }
          }
        }
      }
      for (const id of event.pins.hideNodes) {
        hiddenNodesRef.current.set(id, expiresAt)
      }
      for (const id of event.pins.hideEdges) {
        hiddenEdgesRef.current.set(id, expiresAt)
      }
      applyPendingPins()

      let lane = lanesRef.current.get(event.agent.id)
      const isNew = !lane
      if (!lane) {
        const firstEntry = event.steps.length ? stepEntryPoint(event.steps[0]) : { x: 0, y: 0 }
        lane = {
          id: event.agent.id,
          label: event.agent.label,
          mark: event.agent.mark,
          color: event.agent.color,
          pos: { x: firstEntry.x - 130, y: firstEntry.y - 84 },
          hasPos: event.steps.length > 0,
          idleSince: 0,
          fading: false,
          waitFrames: 0,
          queue: [],
        }
        lanesRef.current.set(event.agent.id, lane)
      } else {
        lane.label = event.agent.label
        lane.mark = event.agent.mark
        lane.color = event.agent.color
        lane.idleSince = 0
        lane.fading = false
      }

      const offscreen = Boolean(event.focusBounds && !isBoundsVisible(event.focusBounds))
      const panned = maybeFollowCamera(event)
      const waitUntil = (panned || (offscreen && FOCUS_COMMANDS.has(event.command)))
        ? now + motionMs(260)
        : undefined

      // Cap queue length to keep burst latency crisp and bounded.
      event.steps.forEach((step, idx) => {
        if (lane.queue.length >= MAX_QUEUE_STEPS) {
          const dropIdx = lane.queue.findIndex(q => q.step.kind === 'touch')
          if (dropIdx >= 0) lane.queue.splice(dropIdx, 1)
          else return
        }
        lane.queue.push({ step, waitUntil: idx === 0 ? waitUntil : undefined })
      })

      if (isNew) syncShells()
      ensureLoop()
    })

    const unsubCancel = subscribeChoreographyCancel(nodeIds => {
      if (!nodeIds) {
        flushAll()
        return
      }
      for (const id of nodeIds) clearNodeVisual(id)
      syncDragWires()
    })

    const onVisibility = () => {
      if (document.hidden) flushAll()
    }
    document.addEventListener('visibilitychange', onVisibility)

    return () => {
      unsub()
      unsubCancel()
      document.removeEventListener('visibilitychange', onVisibility)
      flushAll()
    }
  }, [applyPendingPins, clearNodeVisual, ensureLoop, flushAll, isBoundsVisible, maybeFollowCamera, syncDragWires, syncShells])

  const bindDom = useCallback((agentId: string, patch: Partial<AgentDomRefs>) => {
    const lane = lanesRef.current.get(agentId)
    if (!lane) {
      domRef.current.delete(agentId)
      return
    }
    const cur = domRef.current.get(agentId) ?? {}
    domRef.current.set(agentId, { ...cur, ...patch })
    // Position newly mounted cursor shell immediately before next rAF.
    if (patch.cursor && lane.hasPos) {
      patch.cursor.style.transform = `translate3d(${lane.pos.x.toFixed(1)}px, ${lane.pos.y.toFixed(1)}px, 0)`
    }
  }, [])

  return (
    <ViewportPortal>
      <div className="mcp-choreo-layer" aria-hidden="true" data-i18n-skip="">
        <div ref={rippleHostRef} className="mcp-ripple-host" />
        <svg className="mcp-choreo-wires" width="1" height="1" viewBox="0 0 1 1">
          <g ref={dragWiresRef} className="mcp-drag-wires" />
          {shells.map(agent => (
            <g
              key={agent.id}
              ref={el => bindDom(agent.id, { wireGroup: el })}
              className="mcp-wire-group"
              style={{ opacity: 0, ['--mcp-accent' as string]: agent.color }}
            >
              <path ref={el => bindDom(agent.id, { wireGlow: el })} className="mcp-wire-glow" />
              <path ref={el => bindDom(agent.id, { wireLine: el })} className="mcp-wire-line" />
              <circle ref={el => bindDom(agent.id, { wireStart: el })} className="mcp-wire-dot" r="4.5" />
              <circle ref={el => bindDom(agent.id, { wireTip: el })} className="mcp-wire-dot mcp-wire-tip" r="5" />
            </g>
          ))}
        </svg>
        {shells.map(agent => (
          <div
            key={agent.id}
            ref={el => bindDom(agent.id, { cursor: el })}
            className="mcp-agent-cursor"
            style={{ ['--mcp-accent' as string]: agent.color }}
          >
            <div className="mcp-cursor-scale">
              <svg className="mcp-cursor-pointer" width="22" height="22" viewBox="0 0 22 22" fill="none">
                <path
                  d="M3.2 2.4L18.4 9.6L11.6 12.1L9.1 18.9L3.2 2.4Z"
                  fill="var(--mcp-accent)"
                  stroke="#ffffff"
                  strokeWidth="1.7"
                  strokeLinejoin="round"
                />
              </svg>
              <div className="mcp-cursor-pill">
                {agent.mark && (
                  <span className="mcp-cursor-mark">
                    <img
                      alt=""
                      src={`/model-brands/${agent.mark}.svg`}
                      onError={e => { (e.currentTarget.parentElement as HTMLElement).style.display = 'none' }}
                    />
                  </span>
                )}
                <span className="mcp-cursor-name">{agent.label}</span>
                <span ref={el => bindDom(agent.id, { action: el })} className="mcp-cursor-action" />
              </div>
            </div>
          </div>
        ))}
      </div>
    </ViewportPortal>
  )
}
