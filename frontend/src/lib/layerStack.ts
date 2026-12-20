import type { BoardElement, FrameElement, ImageElement, TextElement } from '@/types/board'
import { boundsOf, placeRow, type Rect } from './boardLayout'
import { defaultTextStyle, elementsInFrame, frameOwnerMap, layerPixels, rotatedRect, textStyleOf } from './layers'

export type SelectionMode = 'rect' | 'lasso'
export type LayerPoint = { x: number; y: number }
export type LayerSelection = Rect & { path?: LayerPoint[] }
export type ArtLayer = ImageElement | TextElement
export const isArtLayer = (el: BoardElement): el is ArtLayer => el.kind === 'image' || (el.kind === 'text' && el.tone === 'plain')

export function editableStack(frame: FrameElement, all: BoardElement[]) {
  const members = elementsInFrame(frame, all)
  const owners = frameOwnerMap(all)
  return !frame.locked && members.length > 0 && members.every(el => isArtLayer(el) && owners.get(el.id)?.id === frame.id) &&
    (!frame.memberIds || frame.memberIds.length === members.length)
}

export interface LayerDocument {
  // Use board units throughout. Only the preview is scaled to the viewport.
  frame: FrameElement
  before: BoardElement[]
  layers: ArtLayer[]
  source?: ImageElement
}

export function openLayerDocument(ids: string[], all: BoardElement[], newId: () => string): LayerDocument | null {
  const selected = all.filter(el => ids.includes(el.id))
  const first = selected[0]
  if (!first || selected.length !== ids.length) return null
  const owner = selected.length === 1 ? frameOwnerMap(all).get(first.id) : undefined
  const frame = first.kind === 'frame' ? first : owner?.layerStack ? owner : undefined
  if (frame) {
    if (!editableStack(frame, all)) return null
    const layers = elementsInFrame(frame, all).filter(isArtLayer)
    return { frame, before: [frame, ...layers], layers }
  }
  if (!selected.every(isArtLayer)) return null
  const bounds = boundsOf(selected.map(rotatedRect))!
  const source = first.kind === 'image' && selected.length === 1 ? first : undefined
  return {
    frame: { ...bounds, kind: 'frame', id: newId(), pixelSize: source && layerPixels(source), title: first.name || first.label || '图层', createdAt: Date.now() },
    before: [], source,
    layers: selected.map(el => ({ ...el, id: newId(), locked: false, label: undefined, createdAt: Date.now() })),
  }
}

export function materializeStack(doc: LayerDocument, layers: ArtLayer[], all: BoardElement[]) {
  const frame = doc.frame
  const pos = doc.before.length ? frame : placeRow(all, [frame], { anchor: frame })[0]
  const stack: FrameElement = { ...frame, x: pos.x, y: pos.y, layerStack: true, memberIds: layers.map(el => el.id) }
  const members = layers.map(el => ({ ...el, x: el.x + (pos.x - frame.x), y: el.y + (pos.y - frame.y) }))
  return { stack, members }
}

export function textLayer(box: Rect, id: string, text: string): TextElement {
  const fontSize = Math.max(8, Math.round(Math.min(box.w / 9, box.h / 7)))
  return {
    id, kind: 'text', text, tone: 'plain', createdAt: Date.now(),
    style: defaultTextStyle(false, { fontSize, align: 'center', shadow: true, color: '#FFFFFF' }),
    x: box.x + box.w * .1, y: box.y + box.h * .5 - fontSize * .6, w: box.w * .8, h: fontSize * 1.3,
  }
}

export function resizeLayer(el: ArtLayer, width: number): ArtLayer {
  const w = Math.max(4, width)
  const h = el.h * w / el.w
  const size = { x: el.x + (el.w - w) / 2, y: el.y + (el.h - h) / 2, w, h }
  if (el.kind === 'image') return { ...el, ...size }
  const style = textStyleOf(el)
  return { ...el, ...size, style: { ...style, fontSize: Math.max(1, style.fontSize * w / el.w) } }
}

export function layerRegion(box: Rect, start: LayerPoint, end: LayerPoint): Rect {
  const x = Math.max(box.x, Math.min(start.x, end.x))
  const y = Math.max(box.y, Math.min(start.y, end.y))
  return { x, y, w: Math.max(0, Math.min(box.x + box.w, Math.max(start.x, end.x)) - x),
    h: Math.max(0, Math.min(box.y + box.h, Math.max(start.y, end.y)) - y) }
}
