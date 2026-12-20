import type { CreateFlowRun, FlowRun, FlowValue } from '@/api/flows'
import type { BoardElement, OpElement } from '@/types/board'
import { boardEdges } from './boardEdges'
import { boardInputs } from './runToBoard'
import { activeSteps, itemArgs } from './flowItem'
import { cameraFromArgs, type CameraView } from './panorama'
import { validCurve } from './toneCurve'
import { imageRatio, marketFrames } from './marketFrames'
import { opSpecFor } from './opNodes'
import { frameValue } from './marketSession'
import { marketTemplate } from './marketBoard'
import { batch, editAction, replacement, outfitPreset, type MarketFormSpec, type Fields, type Assets } from './marketKit'

export type CanvasSource = Pick<CreateFlowRun, 'graph' | 'bindings' | 'meta'> & {
  run?: FlowRun
  submitting?: boolean
}

// Slot numbers belong to their own form field, not to the position in the graph.
export function canvasInputTarget(key: string, fields: Fields) {
  const match = /^((?:primary|aux|model)\d*|reference|place[2-4]?|lookPose[1-4][1-6]|wig(?:Setting|Pose|Outfit)[a-z]+[2-5]?|variant(\d+))_([1-9]\d*)$/.exec(key)
  if (!match) return
  const field: string | undefined = match[2] ? fields.skuVariants?.[Number(match[2])]?.id : match[1]
  if (field) return { field, index: Number(match[3]) - 1 }
}

export function previewRequest(spec: MarketFormSpec, f: Fields, assets: Assets) {
  // Incomplete forms still show required connections. Never estimate or submit
  // this draft. Pad both sides of an unfinished paired batch for the preview.
  const values = { ...assets }
  if (spec.renderer === 'editor' && batch(f) && !outfitPreset(spec, f) && f.singleBatchPairedMode &&
    (replacement(f) || (editAction(f) === 'custom' && f.singleBatchUseRefs && assets.aux?.length))) {
    const count = Math.max(assets.primary?.length || 0, assets.aux?.length || 0, 1)
    for (const key of ['primary', 'aux']) {
      values[key] = Array.from({ length: count }, (_, i) => assets[key]?.[i] ?? { kind: 'image' })
    }
  }
  try {
    return marketTemplate(spec.id, f, values).request
  } catch {
    // Some settings (e.g. no selected placements) cannot yet produce a graph.
    return undefined
  }
}

type Card = {
  element: BoardElement
  role: 'input' | 'operation' | 'output'
  label: string
  key: string
  file?: FlowValue
  status?: string
  pending?: boolean
  progress?: number
  index?: number
  sources?: Card[]
  compareLayout?: boolean
  previewCurve?: number[]
  camera?: { view: CameraView; ratio: string }
}

const clamp = (value: number, lo: number, hi: number) => Math.round(Math.max(lo, Math.min(hi, value)))
const box = (id: string, w: number, h: number) => ({ id, w, h, x: 0, y: 0, createdAt: 0 })

// A market graph has one item and each node produces one frame or text.
// Use stable slot/ref IDs so polling never replaces the viewport or image DOM.
export function marketCanvas({ graph, bindings, meta, run, submitting }: CanvasSource, width: number, height: number) {
  const item = run?.items[0]
  const live = new Map(activeSteps(item).map(p => [p.ref, p]))
  const active = run?.status === 'running' || run?.status === 'queued'
  const steps = new Map(item?.steps?.map(step => [step.ref, step]))
  const frames = marketFrames(graph, bindings, meta?.input)
  const finalRefs = graph.outputs?.final?.split(',').map(s => s.trim().replace(/^node:/, '')) ?? []
  const slotIds: Record<string, string[]> = {}
  const opIds = Object.fromEntries(graph.nodes.map(n => [n.ref, 'op-' + n.ref]))
  const resultIds = Object.fromEntries(graph.nodes.map(n => [n.ref, ['result-' + n.ref]]))
  const cards: Card[] = []
  const inputCards: Card[] = []
  const gap = clamp(width * .064, 40, 96)
  const inputW = clamp(width * .205, 142, 264)
  const opW = clamp(width * .26, 210, 300)
  const outW = clamp(width * .31, 186, 360)
  const narrow = width <= 484
  const toolbarOffset = narrow ? 4 : 22
  const available = Math.max(200, height - (narrow ? 134 : 104))
  const slots = graph.slots ?? []
  // Size the cards themselves for a readable first screen at 1:1. Additional
  // rows stay on the board and are reachable by panning or the navigator.
  const visibleSlots = Math.max(1, Math.min(slots.length, available >= 460 ? 3 : 2))
  const slotHeight = Math.max(134, Math.floor((available + 18) / visibleSlots) - 18)
  const visibleRows = Math.max(1, Math.min(frames.length, available >= 750 ? 3 : available >= 380 ? 2 : 1))
  const outputHeight = Math.floor(available / visibleRows) - 38
  let inputHeight = 0
  for (const slot of slots) {
    const file = bindings[slot.key]?.[0]
    const id = 'slot-' + slot.key
    slotIds[slot.key] = [id]
    const ratio = imageRatio(file) ?? 1
    const h = clamp(inputW / ratio, 80, Math.min(slotHeight - 34, inputW * 1.5))
    const el = { ...box(id, clamp(h * ratio, Math.min(inputW, 152), inputW), h + 34), kind: 'image' as const, url: file?.url || '' }
    el.x = inputW - el.w
    el.y = inputHeight
    inputHeight += el.h + 18
    let label = slot.label || file?.label || slot.key
    if (meta?.input?.editPreset === 'outfit') {
      const [, index] = slot.key.split('_')
      if (slot.key.startsWith('primary_')) label = '试穿人物' + (bindings.primary_2 ? ' ' + index : '')
      if (slot.key.startsWith('aux_')) label = meta.input.outfitMode === 'compare' ? '第 ' + index + ' 套'
        : !bindings.aux_2 ? '整套或单品' : index === '1' ? '上装' : '下装'
    }
    if (meta?.input?.editPreset !== 'outfit' && slot.label && slot.key.endsWith('_1') && !bindings[slot.key.slice(0, -1) + '2']) {
      label = label.replace(/([^0-9])1$/, '$1')
    }
    const card: Card = { element: el, role: 'input', key: slot.key, file, label }
    inputCards.push(card)
    cards.push(card)
  }

  const levels = new Map<string, number>()
  const rows = new Map<number, number>()
  const firstX = slots.length ? inputW + gap : 0
  for (const node of graph.nodes) {
    const inputs = boardInputs(node, slotIds, opIds, resultIds)
    const level = Math.max(0, ...inputs.map(link => link.fromOp ? (levels.get(link.fromOp) ?? 0) + 1 : 0))
    const id = opIds[node.ref]
    levels.set(id, level)
    const progress = live.get(node.ref)
    const running = active && !!progress
    const step = running ? undefined : steps.get(node.ref)
    const index = finalRefs.indexOf(node.ref)
    const file = !running && run ? frameValue(run, node.ref) : undefined
    const failed = step?.status === 'failed' || (!file && run?.status === 'failed' && graph.nodes.length === 1)
    const sources = inputs.flatMap(link => cards.filter(c => c.element.id === link.elementId))
    const spec = opSpecFor(node)
    const curve = spec?.inspector === 'curves'
    const previewCurve = curve && !run && !submitting &&
      sources[0]?.file?.url && validCurve(meta?.input?.curve) ? meta.input.curve : undefined
    const panorama = spec?.inspector === 'panorama'
    const camera = panorama && !run && !submitting && sources[0]?.file?.url
      ? { view: cameraFromArgs(node.args), ratio: node.args.aspect_ratio || '16:9' } : undefined
    const status = failed ? 'error' : previewCurve || camera || file || step?.status === 'done' ? 'success' : running ? 'running' : 'idle'
    const state = previewCurve || camera ? '实时预览' : status === 'error' ? '生成失败' : status === 'success' ? '完成' : running ? '生成中'
      : submitting ? '提交中' : active ? (run.status === 'queued' ? '排队中' : '等待执行')
      : run?.status === 'cancelled' ? '已停止' : run ? '未执行' : curve || panorama ? '待添加图片' : '待生成'
    const isText = spec?.output === 'text' || file?.kind === 'text'
    const name = node.name || spec?.title || '处理步骤'
    const op: OpElement = {
      ...box(id, opW, Math.max(75, (spec?.inputs.length ?? 1) * 29 + 2)), kind: 'op', name, tool: node.tool,
      args: itemArgs(node, item || {}), inputs, outputIds: resultIds[node.ref], status, error: step?.error,
      progress: running ? progress.pct : undefined,
    }
    const frame = frames.find(frame => frame.ref === node.ref)
    const ratio = frame?.label ? frame.ratio : imageRatio(file) ?? frame?.ratio ?? .75
    const h = isText ? Math.min(250, available - 34) : clamp(outW / ratio, 100, Math.min(outputHeight - 34, 485))
    const w = isText ? outW : clamp(h * ratio, 155, outW)
    const rect = box(resultIds[node.ref][0], w, h + 34)
    op.x = firstX + level * (opW + outW + 2 * gap)
    rect.x = op.x + opW + gap
    const top = rows.get(level) || 0
    const rowH = Math.max(op.h, rect.h)
    rect.y = top + (rowH - rect.h) / 2
    op.y = top + (rowH - op.h) / 2
    rows.set(level, top + rowH + 38)
    const result: BoardElement = isText ? { ...rect, kind: 'text', text: file?.text || '' }
      : { ...rect, kind: 'image', url: file?.url || '', remoteUrl: file?.remote_url }
    cards.push({ element: op, role: 'operation', key: node.ref, label: name, status: state },
      { element: result, role: 'output', key: node.ref, label: name + (isText ? ' · 文案' : previewCurve ? ' · 调色预览' : camera ? ' · 取景预览' : ' · 成图'), file, sources, previewCurve, camera, status: state, index,
        compareLayout: node.args?.market_app === 'clone_detail' && !!sources[0]?.file?.url && sources[0].key.startsWith('aux_'),
        progress: op.progress,
        pending: !failed && !file && (active || !!submitting) })
  }
  const outputs = cards.filter(c => c.role === 'output')
  const elements = cards.map(c => c.element)
  const origins = Math.min(available, inputHeight - 18)
  const contentHeight = Math.min(available, Math.max(origins, ...rows.values()))
  for (const c of inputCards) c.element.y += (contentHeight - origins) / 2
  for (const c of cards) {
    if (c.role === 'input') continue
    const column = levels.get(opIds[c.key])!
    c.element.y += Math.max(0, (contentHeight - rows.get(column)!) / 2)
  }
  // When the full diagram fits, center both columns, including portrait crops.
  const start = elements.length ? Math.min(...elements.map(el => el.x)) : 0
  const byId = new Map(elements.map(el => [el.id, el]))
  // Offset the bends of parallel image wires so a shared portrait and
  // separate outfits can be followed without merging into one long line.
  const lanes = new Map(inputCards.map((c, i) => [c.element.id, (i + 1) / (inputCards.length + 1)]))
  const edges = boardEdges(elements).map(edge => {
    const lane = lanes.get(edge.source)
    if (lane == null || edge.type !== 'smoothstep') return edge
    return { ...edge, pathOptions: { borderRadius: 12, offset: 10, stepPosition: lane } }
  })
  const end = Math.max(0, ...elements.map(el => el.x + el.w))
  const shown = outputs.find(c => live.has(c.key)) ?? outputs.find(c => c.index === 0) ?? outputs[0]
  const center = {
    x: end - start < width - 28 ? (end + start) / 2 : start + width / 2 - 22,
    y: contentHeight / 2 + toolbarOffset,
  }
  if (shown && (run || submitting) && end - start > width - 28) {
    center.x = Math.max(width / 2 - 22, shown.element.x + shown.element.w - width / 2 + 22)
    if (shown.element.y + shown.element.h > available) center.y = shown.element.y + shown.element.h / 2 + toolbarOffset
  }
  return { cards, byId, edges, center }
}
