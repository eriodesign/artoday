import { useCallback, useEffect, useRef, useState, type CSSProperties, type MouseEvent, type RefObject } from 'react'
import { useReactFlow, type Connection, type Edge, type OnConnectEnd, type OnConnectStart, type XYPosition } from '@xyflow/react'
import { useBoardStore } from '@/stores/board'
import { OP_WIDTH } from '@/stores/studio'
import { addFilesToBoard } from '@/lib/boardUpload'
import { fileMediaKind } from '@/lib/media'
import { acceptsOutput, isMaskSource, opSpecFor, outputKind, pickPort, wouldCycle, type PortKind, type PortSpec } from '@/lib/opNodes'
import { studioActions } from '@/lib/studioActions'
import { toast } from '@/lib/toast'
import { NodeImagePicker } from '../NodeImageInput'
import type { OpElement } from '@/types/board'
import { OpPalette } from '../OpPalette'

type Origin = { source: string; kind: PortKind; mask: boolean } | { target: string; port: PortSpec }
type Menu = { origin?: Origin; flow: XYPosition; left: number; top: number }
type Upload = { flow: XYPosition; kind: 'video' | 'image'; target?: string; port?: string }
type Drop = { source: string; target: string; port: string; highlight?: Element | null }

function cableOrigin(id: string, type: string, handle: string | null): Origin | undefined {
  const el = useBoardStore.getState().get(id)
  if (!el || el.hidden) return
  if (type === 'source') {
    const kind = outputKind(el)
    if (kind) return { source: id, kind, mask: isMaskSource(el) }
  } else if (el.kind === 'op' && !el.locked) {
    const port = opSpecFor(el)?.inputs.find((p) => 'in-' + p.key === handle)
    if (port) return { target: id, port }
  }
}

function isValidConnection(c: Connection | Edge) {
  const st = useBoardStore.getState()
  const target = st.get(c.target)
  const source = st.get(c.source)
  if (!source || source.hidden || target?.kind !== 'op' || target.hidden || target.locked || c.source === c.target) return false
  const kind = outputKind(source)
  const port = opSpecFor(target)?.inputs.find((p) => 'in-' + p.key === c.targetHandle)
  return !!kind && !!port && acceptsOutput(port, kind, source.kind === 'op' ? source.tool : undefined) && !wouldCycle(target.id, c.source, st.elements)
}

// React Flow normalizes both drag directions when the pointer hits a handle. Apply
// identical validation to the larger drop zones on a card or a specific input row.
function cardDrop(origin: Origin, hit: Element | null): Drop | undefined {
  const card = hit?.closest<HTMLElement>('.react-flow__node')
  const id = card?.dataset.id
  if (!card || !id) return
  const source = 'source' in origin ? origin.source : id
  const target = 'target' in origin ? origin.target : id
  const op = useBoardStore.getState().get(target)
  if (op?.kind !== 'op') return
  const row = hit?.closest<HTMLElement>('[data-port-row]')
  const port = 'target' in origin ? origin.port.key : row?.dataset.port ?? pickPort(op, origin.kind, origin.mask)?.key
  if (!port || !isValidConnection({ source, target, sourceHandle: 'out', targetHandle: 'in-' + port })) return
  const highlight = 'target' in origin ? card.querySelector('.react-flow__handle-right')
    : card.querySelector('[data-port="' + CSS.escape(port) + '"]')
  return { source, target, port, highlight }
}

function onConnect(c: Connection) {
  if (isValidConnection(c)) studioActions.connect(c.target, c.source, c.targetHandle?.slice(3))
}

export function useBoardWiring(wrapper: RefObject<HTMLDivElement | null>, openLibrary: (at: XYPosition) => void) {
  const rf = useReactFlow()
  const [menu, setMenu] = useState<Menu | null>(null)
  const popup = useRef<HTMLDivElement>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const [image, setImage] = useState<{ op: OpElement; port: string; at: XYPosition } | null>(null)
  const pending = useRef<Upload | null>(null)
  const stopTracking = useRef<() => void>(() => {})
  const origin = useRef<Origin | undefined>(undefined)

  useEffect(() => () => stopTracking.current(), [])
  useEffect(() => {
    if (!menu) return
    const outside = (e: PointerEvent) => {
      if (!popup.current?.contains(e.target as Node)) setMenu(null)
    }
    window.addEventListener('pointerdown', outside, true)
    return () => window.removeEventListener('pointerdown', outside, true)
  }, [menu])

  const onConnectStart = useCallback<OnConnectStart>((_, params) => {
    stopTracking.current()
    setMenu(null)
    const start = params.nodeId && params.handleType ? cableOrigin(params.nodeId, params.handleType, params.handleId) : undefined
    const root = wrapper.current
    origin.current = start
    if (!start || !root) return
    root.classList.add('is-connecting')
    let last: Element | null | undefined
    let lastHit: Element | null = null
    const move = (e: PointerEvent) => {
      const hit = document.elementFromPoint(e.clientX, e.clientY)
      if (lastHit === hit) return
      lastHit = hit
      const next = cardDrop(start, hit)?.highlight
      if (last !== next) {
        last?.classList.remove('port-row-hot')
        next?.classList.add('port-row-hot')
        last = next
      }
    }
    const stop = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointercancel', stop)
      window.removeEventListener('blur', stop)
      root.classList.remove('is-connecting')
      last?.classList.remove('port-row-hot')
      origin.current = undefined
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointercancel', stop)
    window.addEventListener('blur', stop)
    stopTracking.current = stop
  }, [wrapper])

  const openPalette = useCallback((clientX: number, clientY: number, start?: Origin) => {
    const rect = wrapper.current?.getBoundingClientRect()
    if (!rect) return
    const flow = rf.screenToFlowPosition({ x: clientX, y: clientY })
    const left = Math.max(8, Math.min(rect.width - 308, clientX - rect.left - (start && 'target' in start ? 300 : 0)))
    const top = Math.max(8, Math.min(rect.height - 446, clientY - rect.top - 18))
    setMenu({ origin: start, flow, left, top })
  }, [rf, wrapper])

  const onConnectEnd = useCallback<OnConnectEnd>((event, state) => {
    const start = origin.current
    const pt = 'changedTouches' in event ? event.changedTouches[0] : event
    const hit = pt && document.elementFromPoint(pt.clientX, pt.clientY)
    const drop = start && !state.isValid ? cardDrop(start, hit) : undefined
    stopTracking.current()
    if (!start || state.isValid || !pt || !hit || !wrapper.current?.contains(hit)) return
    if (drop) {
      studioActions.connect(drop.target, drop.source, drop.port)
      return
    }
    if (state.toNode || !hit.classList.contains('react-flow__pane')) return
    openPalette(pt.clientX, pt.clientY, start)
  }, [openPalette, wrapper])

  const selectFiles = (upload: Upload) => {
    const file = fileInput.current
    if (!file) return
    pending.current = upload
    file.accept = upload.kind + '/*'
    file.setAttribute('aria-label', upload.kind === 'image' ? '上传图片' : '上传视频')
    file.multiple = !upload.target
    file.click()
  }
  const uploadFiles = async (files: File[]) => {
    const upload = pending.current
    pending.current = null
    if (!upload || !files.length) return
    const valid = files.filter((f) => fileMediaKind(f) === upload.kind)
    if (!valid.length) {
      toast.error(upload.kind === 'image' ? '请选择图片文件' : '请选择视频文件')
      return
    }
    const before = useBoardStore.getState()
    const oldTarget = upload.target ? before.get(upload.target) : undefined
    const ids = await addFilesToBoard(valid, upload.flow)
    const board = useBoardStore.getState()
    if (board.session !== before.session || !ids.length) return
    if (upload.target) {
      const current = board.get(upload.target)
      if (current?.kind !== 'op' || oldTarget?.kind !== 'op' || current.inputs !== oldTarget.inputs ||
          !studioActions.connect(upload.target, ids[0], upload.port)) {
        toast.message('输入已变化，素材已保留在画布上，请手动连接')
      }
    }
    board.setSelection(ids)
    board.focus(ids, true)
  }

  const onDoubleClick = (e: MouseEvent) => {
    if (e.target instanceof Element && e.target.classList.contains('react-flow__pane')) {
      openPalette(e.clientX, e.clientY)
    }
  }

  const start = menu?.origin
  const overlays = (
    <>
      {image && <NodeImagePicker {...image} close={() => setImage(null)} />}
      <input ref={fileInput} type="file" hidden aria-label="上传视频" accept="video/*" onChange={(e) => {
        const files = Array.from(e.currentTarget.files ?? [])
        e.currentTarget.value = ''
        void uploadFiles(files)
      }} />
      {menu && (
        <div ref={popup} role="dialog" aria-label={!start ? '节点库' : 'target' in start ? '选择上游节点' : '选择下游节点'}
          className="studio-float absolute z-50 max-w-[calc(100%-16px)] overflow-hidden rounded-xl"
          style={{ left: menu.left, top: menu.top, '--palette-height': 'min(436px, calc(100cqh - 16px))' } as CSSProperties}>
          <OpPalette
            kinds={!start ? undefined : 'target' in start ? start.port.accepts : [start.kind]}
            upstream={start && 'target' in start ? start.port.label : undefined}
            mask={!start ? undefined : 'target' in start ? start.port.mask : start.mask}
            onClose={() => setMenu(null)}
            onPick={(tool, port) => {
              setMenu(null)
              if (!start) {
                studioActions.createOp(tool, { at: menu.flow })
              } else if ('source' in start) {
                if (outputKind(useBoardStore.getState().get(start.source)) === start.kind) {
                  studioActions.createOp(tool, { inputIds: [start.source], at: menu.flow, port })
                }
              } else {
                if (!cableOrigin(start.target, 'target', 'in-' + start.port.key)) return
                const id = studioActions.createOp(tool, { at: { x: menu.flow.x - OP_WIDTH, y: menu.flow.y } })
                if (id && studioActions.connect(start.target, id, start.port.key, false)) {
                  useBoardStore.getState().focus([id, start.target], true)
                }
              }
            }}
            onSource={(kind) => {
              setMenu(null)
              if (!start) {
                if (kind === 'library') openLibrary(menu.flow)
                else if (kind === 'text') studioActions.addText('', '输入文本', menu.flow)
                else selectFiles({ flow: menu.flow, kind })
                return
              }
              if (!('target' in start)) return
              const at = { x: menu.flow.x - 168, y: menu.flow.y }
              if (kind === 'text') {
                const id = studioActions.addText('', '输入文本', at)
                studioActions.connect(start.target, id, start.port.key, false)
              } else if (kind === 'library') {
                const op = useBoardStore.getState().get(start.target)
                if (op?.kind === 'op') setImage({ op, port: start.port.key, at })
              } else selectFiles({ flow: at, kind, target: start.target, port: start.port.key })
            }}
          />
        </div>
      )}
    </>
  )
  return { onDoubleClick, overlays, connections: { onConnect, onConnectStart, onConnectEnd, isValidConnection } }
}
