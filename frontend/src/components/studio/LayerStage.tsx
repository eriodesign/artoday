import { useEffect, useRef, useState, type PointerEvent } from 'react'
import { Maximize, Minus, Plus } from 'lucide-react'
import type { Rect } from '@/lib/boardLayout'
import { displayWidth, imageSrc, retryLocalPreview } from '@/lib/imageUrl'
import { layerFilter, layerName, rotatedRect, textCss, textStyleOf, transformCss } from '@/lib/layers'
import { layerRegion, resizeLayer, type ArtLayer, type LayerPoint as Point, type LayerSelection, type SelectionMode } from '@/lib/layerStack'
import { useT } from '@/stores/locale'

type Gesture = { pointer: number; start: Point; layer: ArtLayer; mode: 'move' | 'size' | SelectionMode; path: Point[] }

export function LayerStage({ box, layers, active, setActive, commit, cutting, onCut, background }: {
  box: Rect; layers: ArtLayer[]; active: ArtLayer; setActive: (id: string) => void
  commit: (layer: ArtLayer) => void; cutting: SelectionMode | null; onCut: (region: LayerSelection) => void; background?: string
}) {
  const t = useT()
  const container = useRef<HTMLDivElement>(null)
  const art = useRef<HTMLDivElement>(null)
  const gesture = useRef<Gesture | undefined>(undefined)
  const [draft, setDraft] = useState<ArtLayer>()
  const [region, setRegion] = useState<LayerSelection>()
  const [fit, setFit] = useState(1)
  const [zoom, setZoom] = useState(1)
  const scale = fit * zoom
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect
      setFit(Math.max(.01, Math.min((width - 72) / box.w, (height - 88) / box.h)))
    })
    observer.observe(container.current!)
    return () => observer.disconnect()
  }, [box.w, box.h])

  function point(event: PointerEvent) {
    const bounds = art.current!.getBoundingClientRect()
    return { x: box.x + (event.clientX - bounds.left) * box.w / bounds.width,
      y: box.y + (event.clientY - bounds.top) * box.h / bounds.height }
  }
  function start(event: PointerEvent, layer: ArtLayer, mode: Gesture['mode']) {
    if (event.button !== 0 || gesture.current) return
    event.stopPropagation()
    if (layer.locked || layer.hidden) return
    if (layer.id !== active.id) setActive(layer.id)
    const start = point(event)
    gesture.current = { pointer: event.pointerId, start, layer, mode, path: [start] }
    art.current!.setPointerCapture(event.pointerId)
  }
  function move(event: PointerEvent, end = false) {
    const g = gesture.current
    if (!g || g.pointer !== event.pointerId) return
    const pos = point(event)
    const el = g.layer
    if (end) cancel()
    if (g.mode === 'lasso') {
      const last = g.path[g.path.length - 1]
      if (!end && Math.hypot(pos.x - last.x, pos.y - last.y) * scale < 1) return
      g.path.push(pos)
      if (!end) setRegion({ ...box, path: [...g.path] })
      else if (g.path.length > 3) {
        const lo = { ...g.start }, hi = { ...g.start }
        for (const { x, y } of g.path) {
          lo.x = Math.min(lo.x, x)
          lo.y = Math.min(lo.y, y)
          hi.x = Math.max(hi.x, x)
          hi.y = Math.max(hi.y, y)
        }
        const area = layerRegion(rotatedRect(el), lo, hi)
        if (area.w * scale > 2 && area.h * scale > 2) onCut({ ...area, path: g.path })
      }
      return
    }
    if (g.mode === 'rect') {
      const area = layerRegion(rotatedRect(el), g.start, pos)
      if (!end) setRegion(area)
      else if (area.w * scale > 2 && area.h * scale > 2) onCut(area)
      return
    }
    const dx = pos.x - g.start.x
    const dy = pos.y - g.start.y
    const distance = (p: Point) => Math.hypot(p.x - el.x - el.w / 2, p.y - el.y - el.h / 2)
    const next = g.mode === 'size'
      ? resizeLayer(el, Math.min(box.w * 3, el.w * distance(pos) / Math.max(.001, distance(g.start))))
      : { ...el, x: Math.max(box.x - el.w + 1, Math.min(box.x + box.w - 1, el.x + dx)),
        y: Math.max(box.y - el.h + 1, Math.min(box.y + box.h - 1, el.y + dy)) }
    if (!end) setDraft(next)
    else if (Math.hypot(dx, dy) * scale > 1) commit(next)
  }
  function cancel() {
    gesture.current = undefined
    setDraft(undefined)
    setRegion(undefined)
  }
  const placement = (r: Rect) => ({ left: r.x - box.x, top: r.y - box.y, width: r.w, height: r.h })
  const selected = draft ?? active
  return <div className="relative min-h-0 min-w-0 overflow-hidden bg-panel" ref={container}>
    <div className="absolute inset-0 flex overflow-auto p-7 pb-12">
      <div className="relative m-auto shrink-0 shadow-lg" style={{ width: box.w * scale, height: box.h * scale }}>
        <div ref={art} data-layer-art="" className="absolute left-0 top-0 origin-top-left touch-none overflow-hidden select-none"
          style={{ width: box.w, height: box.h, transform: 'scale(' + scale + ')', background: background || 'repeating-conic-gradient(#eee 0% 25%, white 0% 50%) 0 0 / ' + (20 / scale) + 'px ' + (20 / scale) + 'px',
            cursor: cutting ? 'crosshair' : undefined }}
          onPointerDown={e => cutting && start(e, active, cutting)}
          onPointerMove={e => move(e)} onPointerUp={e => move(e, true)} onPointerCancel={cancel} onLostPointerCapture={cancel}>
          {layers.map(item => {
            const layer = draft?.id === item.id ? draft : item
            if (layer.hidden) return null
            const size = displayWidth(layer.w * scale)
            return <div key={layer.id} data-art-layer={layer.id} className="absolute cursor-move"
              onPointerDown={e => start(e, layer, 'move')} style={{ ...placement(layer), opacity: layer.opacity,
                pointerEvents: cutting || layer.locked ? 'none' : undefined, transform: transformCss(layer), filter: layerFilter(layer) }}>
              {layer.kind === 'image'
                ? <img className="size-full object-cover" draggable={false} alt={layerName(layer)}
                    src={imageSrc(layer.url, size, layer.remoteUrl)} onError={e => retryLocalPreview(e.currentTarget, layer.url, size)} />
                : <div className="size-full overflow-hidden" translate="no" style={textCss(textStyleOf(layer))}>{layer.text}</div>}
            </div>
          })}
          {!selected.hidden && !cutting && <div className="pointer-events-none absolute"
            style={{ ...placement(selected), transform: transformCss(selected), boxShadow: 'inset 0 0 0 ' + 1.5 / scale + 'px #07816d' }}>
            {!selected.locked && <div className="pointer-events-auto absolute right-0 bottom-0 cursor-nwse-resize rounded-sm border border-teal-700 bg-white"
              style={{ width: 12 / scale, height: 12 / scale }} onPointerDown={e => start(e, selected, 'size')} />}
          </div>}
          {region?.path && <svg className="pointer-events-none absolute inset-0" style={{ width: box.w, height: box.h }}>
            <polygon points={region.path.map(p => [p.x - box.x, p.y - box.y].join(',')).join(' ')} fill="#00b99733"
              fillRule="evenodd" stroke="#007660" strokeDasharray={5 / scale} strokeWidth={1.5 / scale} />
          </svg>}
          {region && !region.path && <div className="pointer-events-none absolute bg-teal-400/20" style={{ ...placement(region), border: 1.5 / scale + 'px dashed #007660', boxShadow: '0 0 0 10000px #0003' }} />}
        </div>
      </div>
    </div>
    <div className="absolute bottom-2 left-3 flex items-center gap-1 rounded-lg border border-line bg-sheet p-1 text-xs shadow-sm">
      <button aria-label={t('缩小')} disabled={zoom <= .4} onClick={() => setZoom(Math.max(.4, zoom / 1.25))}><Minus /></button>
      <span className="min-w-12 text-center tabular-nums">{Math.round(scale * 100)}%</span>
      <button aria-label={t('放大')} disabled={zoom >= 6} onClick={() => setZoom(Math.min(6, zoom * 1.25))}><Plus /></button>
      <button title={t('适应画布')} onClick={() => setZoom(1)}><Maximize /></button>
    </div>
  </div>
}
