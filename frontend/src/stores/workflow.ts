import { create } from 'zustand'
import { nanoid } from 'nanoid'
import * as api from '@/api/workflow'
import { NODE_BY_TYPE } from '@/data/nodeCatalog'
import { effectiveNodeOutputs, mediaKindFromRecord } from '@/lib/workflowPorts'
import { cropBoxToPixels, sanitizeCropBox } from '@/lib/workflowCrop'
import { normalizeFileUrl } from '@/lib/localFiles'
import { outputToResult } from '@/lib/workflowRunPoll'
import { registerNodeRunSyncListener, useWorkflowRunStore } from '@/stores/workflowRun'
import { translateRunError } from '@/lib/runError'
import { refreshCredits } from '@/components/workflow/CreditsBadge'
import type {
  AppConfig, ConfigField, PortSpec, WorkflowEdgeDTO, WorkflowGroupDefinition,
  WorkflowJSON, WorkflowJSONEdge, WorkflowJSONNode, WorkflowNodeDTO,
  WorkflowNodeResult, WorkflowNodeStatus, WorkflowViewport,
} from '@/types/workflow'

interface Snapshot {
  nodes: WorkflowNodeDTO[]
  edges: WorkflowEdgeDTO[]
  groups: WorkflowGroupDefinition[]
}

const HISTORY_LIMIT = 80
const LOCAL_IMAGE_NODE_TYPES = new Set([
  'crop',
  'resize',
  'rotate_flip',
  'blur',
  'color_adjust',
  'levels',
  'invert',
  'add_text',
  'upscale',
  'outpaint',
  'remove_bg',
  'face_restore',
  'mask_extractor',
  'channels',
  'matte_grow_shrink',
])

const LOCAL_VIDEO_NODE_TYPES = new Set([
  'extract_video_frame',
])

const LOCAL_FILE_EXPIRED_MESSAGE = '本地素材链接已失效，请在导入素材节点重新上传文件'
const IMAGE_LOAD_FAILED_MESSAGE = '图像加载失败，请检查上游素材链接是否仍然可访问'
const VIDEO_LOAD_FAILED_MESSAGE = '视频加载失败，请检查上游素材链接是否仍然可访问'
const CANVAS_EXPORT_FAILED_MESSAGE = '跨域素材无法在浏览器本地处理，请重新上传为本地素材'

interface WorkflowState {
  workflowId: string | null
  projectId: string | null
  name: string
  isApp: boolean
  appConfig: AppConfig | null
  nodes: WorkflowNodeDTO[]
  edges: WorkflowEdgeDTO[]
  groups: WorkflowGroupDefinition[]
  viewport: WorkflowViewport
  logs: string[]
  loading: boolean
  saving: boolean
  dirty: boolean

  // Undo/redo
  past: Snapshot[]
  future: Snapshot[]
  _inTransaction: boolean
  canUndo: () => boolean
  canRedo: () => boolean
  undo: () => void
  redo: () => void
  beginTransaction: () => void
  endTransaction: () => void

  load: (projectId: string) => Promise<void>
  save: () => Promise<void>
  setGraph: (nodes: WorkflowNodeDTO[], edges: WorkflowEdgeDTO[]) => void
  setNodes: (nodes: WorkflowNodeDTO[]) => void
  setEdges: (edges: WorkflowEdgeDTO[]) => void
  setViewport: (viewport: WorkflowViewport) => void
  toWorkflowJSON: () => WorkflowJSON
  createGroupFromSelection: (nodeKeys: string[]) => string | null
  ungroupNode: (nodeKey: string) => void
  updateNodeConfig: (nodeKey: string, patch: Record<string, any>) => void
  updateNodeStatus: (nodeKey: string, status: WorkflowNodeStatus, patch?: Partial<WorkflowNodeDTO>) => void
  runNode: (nodeKey: string) => Promise<void>
  runSelected: (nodeKeys: string[]) => Promise<void>
  runWorkflow: () => Promise<void>
  setAppMode: (on: boolean, config?: AppConfig | null) => Promise<void>
  reset: () => void
}

function snap(s: { nodes: WorkflowNodeDTO[]; edges: WorkflowEdgeDTO[]; groups: WorkflowGroupDefinition[] }): Snapshot {
  return {
    nodes: structuredClone(s.nodes),
    edges: structuredClone(s.edges),
    groups: structuredClone(s.groups),
  }
}

function specInputs(node: WorkflowNodeDTO): PortSpec[] {
  return node.inputs ?? NODE_BY_TYPE[node.type]?.inputs ?? []
}

function specOutputs(node: WorkflowNodeDTO): PortSpec[] {
  return effectiveNodeOutputs(node, NODE_BY_TYPE[node.type])
}

function nodeToJson(node: WorkflowNodeDTO): WorkflowJSONNode {
  return {
    id: node.node_key,
    type: node.type,
    position: { x: node.position_x, y: node.position_y },
    data: node.config_json ?? {},
    inputs: specInputs(node),
    outputs: specOutputs(node),
    status: node.status ?? 'idle',
    result: node.result ?? null,
  }
}

function edgeToJson(edge: WorkflowEdgeDTO): WorkflowJSONEdge {
  return {
    id: edge.id != null
      ? String(edge.id)
      : `${edge.source_node_key}:${edge.source_handle ?? ''}->${edge.target_node_key}:${edge.target_handle ?? ''}`,
    source: edge.source_node_key,
    sourceHandle: edge.source_handle ?? null,
    target: edge.target_node_key,
    targetHandle: edge.target_handle ?? null,
  }
}

function jsonNodeToDto(node: WorkflowJSONNode, dx = 0, dy = 0): WorkflowNodeDTO {
  return {
    node_key: node.id,
    type: node.type,
    position_x: node.position.x + dx,
    position_y: node.position.y + dy,
    config_json: node.data ?? {},
    inputs: node.inputs,
    outputs: node.outputs,
    status: node.status,
    result: node.result,
  }
}

function jsonEdgeToDto(edge: WorkflowJSONEdge): WorkflowEdgeDTO {
  return {
    source_node_key: edge.source,
    source_handle: edge.sourceHandle,
    target_node_key: edge.target,
    target_handle: edge.targetHandle,
  }
}

function groupPortKey(prefix: 'in' | 'out', nodeKey: string, handle: string) {
  return `${prefix}__${nodeKey.replaceAll('-', '_')}__${handle.replaceAll('-', '_')}`
}

function groupConfigKey(nodeKey: string, fieldKey: string) {
  return `cfg__${nodeKey.replaceAll('-', '_')}__${fieldKey.replaceAll('-', '_')}`
}

function uniqPorts(ports: PortSpec[]): PortSpec[] {
  const seen = new Set<string>()
  return ports.filter((port) => {
    if (seen.has(port.key)) return false
    seen.add(port.key)
    return true
  })
}

function executionOrder(nodes: WorkflowNodeDTO[], edges: WorkflowEdgeDTO[]): WorkflowNodeDTO[] {
  const byKey = new Map(nodes.map((node) => [node.node_key, node]))
  const originalIndex = new Map(nodes.map((node, index) => [node.node_key, index]))
  const indegree = new Map(nodes.map((node) => [node.node_key, 0]))
  const outgoing = new Map(nodes.map((node) => [node.node_key, [] as string[]]))

  for (const edge of edges) {
    if (!byKey.has(edge.source_node_key) || !byKey.has(edge.target_node_key)) continue
    indegree.set(edge.target_node_key, (indegree.get(edge.target_node_key) ?? 0) + 1)
    outgoing.get(edge.source_node_key)?.push(edge.target_node_key)
  }

  const queue = nodes
    .filter((node) => (indegree.get(node.node_key) ?? 0) === 0)
    .sort((a, b) => (originalIndex.get(a.node_key) ?? 0) - (originalIndex.get(b.node_key) ?? 0))
  const ordered: WorkflowNodeDTO[] = []
  const seen = new Set<string>()

  while (queue.length) {
    const node = queue.shift()!
    if (seen.has(node.node_key)) continue
    seen.add(node.node_key)
    ordered.push(node)
    for (const targetKey of outgoing.get(node.node_key) ?? []) {
      indegree.set(targetKey, (indegree.get(targetKey) ?? 1) - 1)
      if ((indegree.get(targetKey) ?? 0) === 0) {
        const target = byKey.get(targetKey)
        if (target) queue.push(target)
      }
    }
    queue.sort((a, b) => (originalIndex.get(a.node_key) ?? 0) - (originalIndex.get(b.node_key) ?? 0))
  }

  return [
    ...ordered,
    ...nodes.filter((node) => !seen.has(node.node_key)),
  ]
}

function fileConfigResult(node: WorkflowNodeDTO): WorkflowNodeResult | null {
  const files = Array.isArray(node.config_json?.files) ? node.config_json.files : []
  const firstImage = files.find((file: any) => file?.url && mediaKindFromRecord(file) === 'image')
  const firstVideo = files.find((file: any) => file?.url && mediaKindFromRecord(file) === 'video')
  const firstFile = files.find((file: any) => file?.url)
  const outputTypes = new Set(specOutputs(node).map((port) => port.type))
  if (outputTypes.has('image') && firstImage) return { imageUrl: normalizeFileUrl(firstImage.url), fileUrl: normalizeFileUrl(firstImage.url), text: firstImage.name }
  if (outputTypes.has('video') && firstVideo) return { videoUrl: normalizeFileUrl(firstVideo.url), fileUrl: normalizeFileUrl(firstVideo.url), text: firstVideo.name }
  if (outputTypes.has('file') && firstFile) return { fileUrl: normalizeFileUrl(firstFile.url), text: firstFile.name }
  if (firstImage) return { imageUrl: normalizeFileUrl(firstImage.url), fileUrl: normalizeFileUrl(firstImage.url), text: firstImage.name }
  if (firstVideo) return { videoUrl: normalizeFileUrl(firstVideo.url), fileUrl: normalizeFileUrl(firstVideo.url), text: firstVideo.name }
  if (firstFile) return { fileUrl: normalizeFileUrl(firstFile.url), text: firstFile.name }

  const outputs = [...outputTypes]
  if (outputs.includes('prompt') || outputs.includes('text')) {
    const text = node.config_json?.text ?? node.config_json?.prompt
    if (typeof text === 'string' && text.trim()) return { text }
  }
  if (outputs.includes('color_palette')) {
    const colors = node.config_json?.colors
    if (Array.isArray(colors) && colors.length > 0) return { colors }
  }
  if (outputs.includes('brand') || outputs.includes('style')) {
    const payload = node.config_json ?? {}
    if (Object.keys(payload).length > 0) {
      return {
        text: [payload.name, payload.tone].filter(Boolean).join(' · ') || undefined,
        json: payload,
      }
    }
  }
  return null
}

function nodePayload(node: WorkflowNodeDTO): WorkflowNodeResult | null {
  const direct = fileConfigResult(node)
  if (direct && NODE_BY_TYPE[node.type]?.category === 'input') return direct
  return node.result ?? direct
}

function edgeSourcePayload(edge: WorkflowEdgeDTO, source: WorkflowNodeDTO | undefined): WorkflowNodeResult | null {
  if (!source) return null
  const payload = nodePayload(source)
  const mappedOutputs = (
    payload?.json &&
    typeof payload.json === 'object' &&
    'outputs' in payload.json
      ? (payload.json as { outputs?: Record<string, WorkflowNodeResult | null> }).outputs
      : null
  )
  if (
    edge.source_handle &&
    mappedOutputs &&
    typeof mappedOutputs === 'object' &&
    mappedOutputs[edge.source_handle]
  ) {
    return mappedOutputs[edge.source_handle] as WorkflowNodeResult
  }
  return payload
}

function firstIncomingPayload(
  node: WorkflowNodeDTO,
  nodes: WorkflowNodeDTO[],
  edges: WorkflowEdgeDTO[],
  preferredTypes: PortSpec['type'][] = [],
): WorkflowNodeResult | null {
  if (preferredTypes.length > 0) {
    const inputByKey = new Map(specInputs(node).map((port) => [port.key, port]))
    for (const edge of edges) {
      if (edge.target_node_key !== node.node_key) continue
      const target = edge.target_handle ? inputByKey.get(edge.target_handle) : null
      if (!target || !preferredTypes.includes(target.type)) continue
      const source = nodes.find((item) => item.node_key === edge.source_node_key)
      const payload = edgeSourcePayload(edge, source)
      if (payloadMatchesPortType(payload, target.type)) return payload
    }
  }

  for (const edge of edges) {
    if (edge.target_node_key !== node.node_key) continue
    const source = nodes.find((item) => item.node_key === edge.source_node_key)
    const payload = edgeSourcePayload(edge, source)
    if (payload?.imageUrl || payload?.videoUrl || payload?.text || payload?.fileUrl || payload?.json) return payload
  }
  return null
}

function incomingPayloads(
  node: WorkflowNodeDTO,
  nodes: WorkflowNodeDTO[],
  edges: WorkflowEdgeDTO[],
  preferredTypes: PortSpec['type'][] = [],
): WorkflowNodeResult[] {
  const inputByKey = new Map(specInputs(node).map((port) => [port.key, port]))
  const payloads: WorkflowNodeResult[] = []
  for (const edge of edges) {
    if (edge.target_node_key !== node.node_key) continue
    const target = edge.target_handle ? inputByKey.get(edge.target_handle) : null
    if (preferredTypes.length > 0 && (!target || !preferredTypes.includes(target.type))) continue
    const source = nodes.find((item) => item.node_key === edge.source_node_key)
    const payload = edgeSourcePayload(edge, source)
    if (!payload) continue
    if (target && !payloadMatchesPortType(payload, target.type)) continue
    payloads.push(payload)
  }
  return payloads
}

function payloadMatchesPortType(payload: WorkflowNodeResult | null, type: PortSpec['type']) {
  if (!payload) return false
  if (type === 'image' || type === 'mask' || type === 'style') return !!payload.imageUrl || !!payload.fileUrl
  if (type === 'video') return !!payload.videoUrl || !!payload.fileUrl
  if (type === 'audio' || type === 'file' || type === 'model' || type === 'lora') return !!payload.fileUrl
  if (type === 'text' || type === 'prompt') return !!payload.text
  if (type === 'json' || type === 'brand' || type === 'canvas') return !!payload.json
  if (type === 'color_palette') return !!payload.colors?.length
  return !!payload.imageUrl || !!payload.videoUrl || !!payload.text || !!payload.fileUrl || !!payload.json
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const src = normalizeFileUrl(url)
    const img = new Image()
    if (!src.startsWith('blob:') && !src.startsWith('data:')) {
      img.crossOrigin = 'anonymous'
    }
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error(src.startsWith('blob:') ? LOCAL_FILE_EXPIRED_MESSAGE : IMAGE_LOAD_FAILED_MESSAGE))
    img.src = src
  })
}

function loadVideoFrame(url: string, time: number): Promise<{ canvas: HTMLCanvasElement; duration: number }> {
  return new Promise((resolve, reject) => {
    const src = normalizeFileUrl(url)
    const video = document.createElement('video')
    if (!src.startsWith('blob:') && !src.startsWith('data:')) {
      video.crossOrigin = 'anonymous'
    }
    video.muted = true
    video.playsInline = true
    video.preload = 'auto'
    let settled = false
    const fail = (message: string) => {
      if (settled) return
      settled = true
      reject(new Error(message))
    }
    const capture = () => {
      if (settled) return
      const width = video.videoWidth || 1280
      const height = video.videoHeight || 720
      const { canvas, ctx } = makeCanvas(width, height)
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height)
      settled = true
      resolve({ canvas, duration: Number.isFinite(video.duration) ? video.duration : 0 })
    }
    video.onerror = () => fail(src.startsWith('blob:') ? LOCAL_FILE_EXPIRED_MESSAGE : VIDEO_LOAD_FAILED_MESSAGE)
    video.onloadedmetadata = () => {
      const duration = Number.isFinite(video.duration) ? video.duration : 0
      const target = Math.max(0, Math.min(Math.max(0, duration - 0.05), time))
      if (Math.abs(video.currentTime - target) < 0.02) capture()
      else video.currentTime = target
    }
    video.onseeked = capture
    video.src = src
    window.setTimeout(() => fail('视频帧读取超时'), 8000)
  })
}

function canvasToImageUrl(canvas: HTMLCanvasElement) {
  try {
    return canvas.toDataURL('image/png')
  } catch {
    throw new Error(CANVAS_EXPORT_FAILED_MESSAGE)
  }
}

async function cropImagePayload(node: WorkflowNodeDTO, upstream: WorkflowNodeResult | null): Promise<WorkflowNodeResult | null> {
  const sourceUrl = upstream?.imageUrl ?? upstream?.fileUrl
  if (!sourceUrl) return null
  const image = await loadImage(sourceUrl)
  const box = sanitizeCropBox(
    node.config_json?.crop_box,
    typeof node.config_json?.aspect === 'string' ? node.config_json.aspect : '4:3',
    image.naturalWidth / image.naturalHeight,
  )
  const crop = cropBoxToPixels(box, image.naturalWidth, image.naturalHeight)
  const dimensions = node.config_json?.dimensions ?? {}
  const targetWidth = Number(dimensions.width ?? 0) > 0 ? Number(dimensions.width) : crop.width
  const targetHeight = Number(dimensions.height ?? 0) > 0 ? Number(dimensions.height) : crop.height
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.min(8192, Math.round(targetWidth)))
  canvas.height = Math.max(1, Math.min(8192, Math.round(targetHeight)))
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(image, crop.x, crop.y, crop.width, crop.height, 0, 0, canvas.width, canvas.height)
  const imageUrl = canvasToImageUrl(canvas)
  return {
    imageUrl,
    fileUrl: imageUrl,
    text: `Cropped image ${canvas.width}x${canvas.height}`,
    json: {
      operation: 'crop',
      crop_box: box,
      crop_pixels: crop,
      source: { width: image.naturalWidth, height: image.naturalHeight },
      output: { width: canvas.width, height: canvas.height },
    },
  }
}

async function processLocalVideoPayload(
  node: WorkflowNodeDTO,
  upstream: WorkflowNodeResult | null,
): Promise<WorkflowNodeResult | null | undefined> {
  if (!LOCAL_VIDEO_NODE_TYPES.has(node.type)) return undefined
  if (!upstream?.videoUrl && !upstream?.fileUrl) return null

  if (node.type === 'extract_video_frame') {
    const requestedTime = Math.max(0, Number(node.config_json?.time ?? 0))
    const { canvas, duration } = await loadVideoFrame(upstream.videoUrl ?? upstream.fileUrl!, requestedTime)
    return canvasResult(canvas, 'extract_video_frame', node, {
      time: Math.min(requestedTime, duration || requestedTime),
      duration,
    })
  }

  return undefined
}

function canvasResult(
  canvas: HTMLCanvasElement,
  operation: string,
  node: WorkflowNodeDTO,
  extra: Record<string, unknown> = {},
): WorkflowNodeResult {
  const imageUrl = canvasToImageUrl(canvas)
  return {
    imageUrl,
    fileUrl: imageUrl,
    text: `${operation} ${canvas.width}x${canvas.height}`,
    json: {
      operation,
      node: node.node_key,
      config: node.config_json ?? {},
      output: { width: canvas.width, height: canvas.height },
      ...extra,
    },
  }
}

function makeCanvas(width: number, height: number) {
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.min(8192, Math.round(width)))
  canvas.height = Math.max(1, Math.min(8192, Math.round(height)))
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Canvas context unavailable')
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  return { canvas, ctx }
}

async function processLocalImagePayload(
  node: WorkflowNodeDTO,
  upstream: WorkflowNodeResult | null,
): Promise<WorkflowNodeResult | null | undefined> {
  if (!LOCAL_IMAGE_NODE_TYPES.has(node.type) || node.type === 'crop') return undefined
  const sourceUrl = upstream?.imageUrl ?? upstream?.fileUrl
  if (!sourceUrl) return null

  const image = await loadImage(sourceUrl)
  const cfg = node.config_json ?? {}

  if (node.type === 'upscale') {
    const scale = Math.max(1, Math.min(4, Number(cfg.scale ?? 2)))
    const maxSide = 8192
    const fitScale = Math.min(scale, maxSide / Math.max(image.naturalWidth, image.naturalHeight))
    const { canvas, ctx } = makeCanvas(image.naturalWidth * fitScale, image.naturalHeight * fitScale)
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
    return canvasResult(canvas, 'upscale', node, {
      scale: fitScale,
      requestedScale: scale,
      source: { width: image.naturalWidth, height: image.naturalHeight },
    })
  }

  if (node.type === 'outpaint') {
    const paddingRatio = Math.max(0.05, Math.min(0.6, Number(cfg.padding ?? 0.18)))
    const padX = Math.round(image.naturalWidth * paddingRatio)
    const padY = Math.round(image.naturalHeight * paddingRatio)
    const { canvas, ctx } = makeCanvas(image.naturalWidth + padX * 2, image.naturalHeight + padY * 2)
    ctx.filter = 'blur(28px) saturate(1.15)'
    drawFitted(ctx, image, canvas.width, canvas.height, 'cover')
    ctx.filter = 'none'
    ctx.fillStyle = 'rgba(0,0,0,0.12)'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.drawImage(image, padX, padY, image.naturalWidth, image.naturalHeight)
    return canvasResult(canvas, 'outpaint', node, {
      padding: { x: padX, y: padY },
      source: { width: image.naturalWidth, height: image.naturalHeight },
    })
  }

  if (node.type === 'remove_bg') {
    const { canvas, ctx } = makeCanvas(image.naturalWidth, image.naturalHeight)
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
    removeBackgroundByCorners(ctx, canvas.width, canvas.height)
    return canvasResult(canvas, 'remove_bg', node, {
      source: { width: image.naturalWidth, height: image.naturalHeight },
      mock: 'corner-color alpha matte',
    })
  }

  if (node.type === 'face_restore') {
    const { canvas, ctx } = makeCanvas(image.naturalWidth, image.naturalHeight)
    ctx.filter = 'contrast(1.08) saturate(1.08)'
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
    ctx.filter = 'none'
    sharpen(ctx, canvas.width, canvas.height, 0.28)
    return canvasResult(canvas, 'face_restore', node)
  }

  if (node.type === 'mask_extractor') {
    const { canvas, ctx } = makeCanvas(image.naturalWidth, image.naturalHeight)
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
    extractAlphaOrLumaMask(ctx, canvas.width, canvas.height)
    return canvasResult(canvas, 'mask_extractor', node, { outputType: 'mask' })
  }

  if (node.type === 'channels') {
    const channel = String(cfg.channel ?? 'luma')
    const { canvas, ctx } = makeCanvas(image.naturalWidth, image.naturalHeight)
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
    isolateChannel(ctx, canvas.width, canvas.height, channel, !!cfg.invert)
    return canvasResult(canvas, 'channels', node, { channel, invert: !!cfg.invert })
  }

  if (node.type === 'matte_grow_shrink') {
    const amount = Math.max(-48, Math.min(48, Number(cfg.amount ?? 8)))
    const softness = Math.max(0, Math.min(24, Number(cfg.softness ?? 2)))
    const { canvas, ctx } = makeCanvas(image.naturalWidth, image.naturalHeight)
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
    applyMaskGrowShrink(ctx, canvas.width, canvas.height, amount, softness)
    return canvasResult(canvas, 'matte_grow_shrink', node, { amount, softness, outputType: 'mask' })
  }

  if (node.type === 'resize') {
    const dimensions = cfg.dimensions ?? {}
    const targetW = Number(dimensions.width ?? image.naturalWidth) || image.naturalWidth
    const targetH = Number(dimensions.height ?? image.naturalHeight) || image.naturalHeight
    const fit = cfg.fit ?? 'contain'
    const { canvas, ctx } = makeCanvas(targetW, targetH)
    drawFitted(ctx, image, canvas.width, canvas.height, fit)
    return canvasResult(canvas, 'resize', node, {
      source: { width: image.naturalWidth, height: image.naturalHeight },
      fit,
    })
  }

  if (node.type === 'rotate_flip') {
    const rotation = normalizeRotation(Number(cfg.rotation ?? 0))
    const swap = rotation === 90 || rotation === 270
    const { canvas, ctx } = makeCanvas(
      swap ? image.naturalHeight : image.naturalWidth,
      swap ? image.naturalWidth : image.naturalHeight,
    )
    ctx.translate(canvas.width / 2, canvas.height / 2)
    ctx.rotate((rotation * Math.PI) / 180)
    ctx.scale(cfg.flip_x ? -1 : 1, cfg.flip_y ? -1 : 1)
    ctx.drawImage(image, -image.naturalWidth / 2, -image.naturalHeight / 2)
    return canvasResult(canvas, 'rotate_flip', node, { rotation, flip_x: !!cfg.flip_x, flip_y: !!cfg.flip_y })
  }

  if (node.type === 'blur') {
    const radius = Math.max(0, Math.min(100, Number(cfg.radius ?? 12)))
    const { canvas, ctx } = makeCanvas(image.naturalWidth, image.naturalHeight)
    ctx.filter = `blur(${Math.min(18, radius * 0.16)}px)`
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
    ctx.filter = 'none'
    return canvasResult(canvas, 'blur', node, { radius, mode: cfg.mode ?? 'gaussian' })
  }

  if (node.type === 'color_adjust') {
    const brightness = Math.max(-100, Math.min(100, Number(cfg.brightness ?? 0)))
    const { canvas, ctx } = makeCanvas(image.naturalWidth, image.naturalHeight)
    ctx.filter = `brightness(${Math.max(0.2, 1 + brightness / 100)})`
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
    ctx.filter = 'none'
    return canvasResult(canvas, 'color_adjust', node, { brightness })
  }

  if (node.type === 'levels') {
    const { canvas, ctx } = makeCanvas(image.naturalWidth, image.naturalHeight)
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
    const levels = normalizeLevelsConfig(cfg)
    applyLevels(ctx, canvas.width, canvas.height, levels)
    return canvasResult(canvas, 'levels', node, { levels })
  }

  if (node.type === 'invert') {
    const amount = Math.max(0, Math.min(100, Number(cfg.amount ?? 100))) / 100
    const target = String(cfg.target ?? 'rgb')
    const { canvas, ctx } = makeCanvas(image.naturalWidth, image.naturalHeight)
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
    applyInvert(ctx, canvas.width, canvas.height, amount, target)
    return canvasResult(canvas, 'invert', node, { amount, target })
  }

  if (node.type === 'add_text') {
    const { canvas, ctx } = makeCanvas(image.naturalWidth, image.naturalHeight)
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
    const text = String(cfg.text ?? '').trim()
    if (text) {
      const fontSize = Math.max(24, Math.round(canvas.width * 0.045))
      ctx.font = `600 ${fontSize}px sans-serif`
      ctx.textBaseline = 'bottom'
      ctx.fillStyle = String(cfg.color ?? '#ffffff')
      ctx.shadowColor = 'rgba(0,0,0,0.55)'
      ctx.shadowBlur = Math.max(4, Math.round(fontSize * 0.2))
      ctx.fillText(text, Math.round(fontSize * 0.8), canvas.height - Math.round(fontSize * 0.8))
      ctx.shadowBlur = 0
    }
    return canvasResult(canvas, 'add_text', node, { text })
  }

  return undefined
}

/**
 * Decide how a node executes:
 *   - group_node           → recursively run the inner subgraph locally
 *   - executor='worker'    → enqueue to backend, poll workflowRun store until
 *                            terminal. Polling routes through useWorkflowRunStore
 *                            so DynamicNode reactively shows duration / credits
 *                            from the real node_runs row.
 *   - everything else      → handled by `executeWorkflowNodeMock` (local
 *                            canvas / pure-data passthrough nodes)
 */
async function runNodeBy(
  node: WorkflowNodeDTO,
  get: () => WorkflowState,
): Promise<WorkflowNodeResult> {
  if (node.type === 'group_node') {
    return executeGroupNodeMock(node, get().nodes, get().edges)
  }
  const spec = NODE_BY_TYPE[node.type]
  if (spec?.executor === 'worker') {
    const state = get()
    if (!state.workflowId) {
      throw new Error('工作流尚未保存，无法运行需要后端的节点')
    }
    // The backend can only run a node that's been persisted to ai_workflow_nodes.
    // If the user just dragged this node in (or edited config) and hasn't saved
    // yet, flush to disk first so runNode doesn't 404 with node_not_found.
    if (state.dirty) {
      await state.save()
    }
    return runWorkerNodeViaStore(state.workflowId, node.node_key, spec)
  }
  return executeWorkflowNodeMock(node, get().nodes, get().edges)
}

async function runWorkerNodeViaStore(
  workflowId: string,
  nodeKey: string,
  spec: { capability?: { modality?: string } },
): Promise<WorkflowNodeResult> {
  const runStore = useWorkflowRunStore.getState()
  await runStore.startNodeRun(workflowId, nodeKey)

  const isVideo = spec.capability?.modality === 'video'
  const interval = 1500
  const deadline = Date.now() + (isVideo ? 15 * 60_000 : 5 * 60_000)

  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, interval))
    const snap = await useWorkflowRunStore.getState().refresh()
    const nr = snap?.node_runs?.find((r) => r.node_key === nodeKey)
    if (!nr) continue
    if (nr.status === 'success') {
      return outputToResult((nr.output_json ?? {}) as Record<string, any>)
    }
    if (nr.status === 'failed') {
      throw new Error(nr.error_text || '节点运行失败')
    }
    if (nr.status === 'skipped') {
      throw new Error('节点已跳过')
    }
  }
  throw new Error('节点运行超时')
}

async function executeWorkflowNodeMock(
  node: WorkflowNodeDTO,
  nodes: WorkflowNodeDTO[],
  edges: WorkflowEdgeDTO[],
): Promise<WorkflowNodeResult> {
  if (node.result && node.type.startsWith('__group_input')) return node.result

  const direct = fileConfigResult(node)
  if (direct && NODE_BY_TYPE[node.type]?.category === 'input') return direct

  const seed = encodeURIComponent(`${node.type}-${node.node_key}`)
  const outputs = specOutputs(node)
  const outputTypes = new Set(outputs.map((port) => port.type))
  const upstream = firstIncomingPayload(node, nodes, edges)
  const imageUpstream = firstIncomingPayload(node, nodes, edges, ['image'])
  const maskUpstream = firstIncomingPayload(node, nodes, edges, ['mask', 'image'])
  const videoUpstream = firstIncomingPayload(node, nodes, edges, ['video'])

  if (node.type === 'preview') {
    if (upstream) return { ...upstream, json: { ...(typeof upstream.json === 'object' && upstream.json ? upstream.json : {}), preview: true } }
    return { text: '暂无预览输入' }
  }

  if (node.type === 'prompt_concatenator') {
    const parts = incomingPayloads(node, nodes, edges, ['text', 'prompt'])
      .map((payload) => payload.text)
      .filter((text): text is string => !!text?.trim())
    const fallback = [node.config_json?.text, node.config_json?.prompt].filter(Boolean)
    const text = [...parts, ...fallback].join('\n').trim()
    return { text: text || '空提示词', json: { parts: parts.length, node: node.node_key } }
  }

  if (node.type === 'router') {
    const payload = upstream ?? { json: node.config_json ?? {} }
    return {
      ...payload,
      json: {
        input: payload.json ?? payload,
        outputs: {
          a: payload,
          b: payload,
        },
      },
    }
  }

  if (node.type === 'save_prompt') {
    const prompt = firstIncomingPayload(node, nodes, edges, ['prompt', 'text'])?.text ?? node.config_json?.text ?? ''
    return {
      text: prompt,
      json: {
        id: `prompt_${nanoid(8)}`,
        prompt,
        savedAt: new Date().toISOString(),
      },
    }
  }

  if (['import_model', 'import_lora', 'import_multiple_loras'].includes(node.type)) {
    const file = firstIncomingPayload(node, nodes, edges, ['file']) ?? fileConfigResult(node)
    if (!file?.fileUrl) throw new Error('缺少模型文件')
    return {
      fileUrl: file.fileUrl,
      text: file.text ?? NODE_BY_TYPE[node.type]?.label ?? node.type,
      json: {
        kind: node.type === 'import_lora' ? 'lora' : node.type === 'import_multiple_loras' ? 'lora_list' : 'model',
        fileUrl: file.fileUrl,
        name: file.text ?? node.config_json?.name ?? node.type,
      },
    }
  }

  if (node.type === 'export_image') {
    const payload = imageUpstream ?? upstream
    if (!payload?.imageUrl) throw new Error('缺少输入图像')
    const format = node.config_json?.format ?? 'png'
    return {
      fileUrl: payload.imageUrl,
      imageUrl: payload.imageUrl,
      text: `导出图像.${format}`,
      json: { format, source: payload.imageUrl, exported: true },
    }
  }

  if (node.type === 'export_video') {
    const payload = videoUpstream ?? upstream
    if (!payload?.videoUrl && !payload?.fileUrl) throw new Error('缺少输入视频')
    return {
      fileUrl: payload.videoUrl ?? payload.fileUrl,
      videoUrl: payload.videoUrl,
      text: '导出视频',
      json: { source: payload.videoUrl ?? payload.fileUrl, exported: true },
    }
  }

  if (node.type === 'export_json') {
    return {
      fileUrl: `data:application/json;charset=utf-8,${encodeURIComponent(JSON.stringify(upstream?.json ?? upstream ?? {}, null, 2))}`,
      text: '导出 JSON',
      json: upstream?.json ?? upstream ?? {},
    }
  }

  if (node.type === 'export_pdf') {
    const payload = imageUpstream ?? upstream
    return {
      fileUrl: payload?.fileUrl ?? payload?.imageUrl ?? `mock://${seed}.pdf`,
      imageUrl: payload?.imageUrl,
      text: '导出 PDF',
      json: { source: payload?.imageUrl ?? payload?.fileUrl ?? null, exported: true },
    }
  }

  const videoProcessed = await processLocalVideoPayload(node, videoUpstream)
  if (videoProcessed !== undefined) {
    if (videoProcessed) return videoProcessed
    throw new Error('缺少输入视频')
  }

  const processed = await processLocalImagePayload(node, node.type === 'matte_grow_shrink' ? maskUpstream : imageUpstream)
  if (processed !== undefined) {
    if (processed) return processed
    throw new Error('缺少输入图像')
  }

  if (node.type === 'crop') {
    const cropped = await cropImagePayload(node, imageUpstream)
    if (cropped) return cropped
    throw new Error('缺少输入图像')
  }

  // Local passthrough for nodes whose category=output simply forwards upstream.
  if (outputTypes.has('json') || node.type.includes('json')) {
    return { json: { node: node.node_key, type: node.type, status: 'success', config: node.config_json ?? {} } }
  }
  if (outputTypes.has('text') || outputTypes.has('prompt')) {
    if (node.config_json?.text) return { text: String(node.config_json.text) }
    if (upstream?.text) return { text: upstream.text }
  }
  if (outputTypes.has('color_palette') && Array.isArray(node.config_json?.colors)) {
    return { colors: node.config_json.colors as string[] }
  }
  // Anything else reaching here is a worker-bound node that the store should
  // have routed to the real backend already. Surface that as a clear error
  // rather than fabricating a picsum/mock:// placeholder.
  throw new Error(`节点 ${node.type} 需要通过后端运行，请检查工作流配置`)
}

async function executeGroupNodeMock(
  groupNode: WorkflowNodeDTO,
  outerNodes: WorkflowNodeDTO[],
  outerEdges: WorkflowEdgeDTO[],
): Promise<WorkflowNodeResult> {
  const group = groupNode.config_json?.group as WorkflowGroupDefinition | undefined
  if (!group) {
    return {
      text: '节点组运行完成',
      json: { groupId: groupNode.config_json?.groupId, nodes: 0, outputs: {} },
    }
  }

  let localNodes = group.nodes.map((item) => jsonNodeToDto(item))
  let localEdges = group.edges.map(jsonEdgeToDto)
  const groupValues = groupNode.config_json?.groupValues ?? {}

  if (group.configMap?.length) {
    localNodes = localNodes.map((node) => {
      const patches = group.configMap!
        .filter((item) => item.nodeKey === node.node_key && item.groupFieldKey in groupValues)
        .map((item) => [item.fieldKey, groupValues[item.groupFieldKey]] as const)
      if (patches.length === 0) return node
      return {
        ...node,
        config_json: {
          ...(node.config_json ?? {}),
          ...Object.fromEntries(patches),
        },
      }
    })
  }

  const groupInputByKey = new Map(group.inputs.map((port) => [port.key, port]))
  const outerIncoming = outerEdges.filter((edge) => edge.target_node_key === groupNode.node_key)
  for (const edge of outerIncoming) {
    const mapped = group.inputMap.find((item) => item.groupPortKey === (edge.target_handle ?? ''))
    const target = mapped ? localNodes.find((node) => node.node_key === mapped.nodeKey) : null
    const source = outerNodes.find((node) => node.node_key === edge.source_node_key)
    const payload = edgeSourcePayload(edge, source)
    if (!mapped || !target || !payload) continue
    const groupPort = groupInputByKey.get(mapped.groupPortKey)
    const pseudoKey = `__group_input_${mapped.groupPortKey}`
    localNodes.push({
      node_key: pseudoKey,
      type: '__group_input',
      position_x: target.position_x - 360,
      position_y: target.position_y,
      config_json: {},
      outputs: [{
        key: 'value',
        type: groupPort?.type ?? 'file',
        label: groupPort?.label ?? '输入',
      }],
      status: 'success',
      result: payload,
    })
    localEdges.push({
      source_node_key: pseudoKey,
      source_handle: 'value',
      target_node_key: mapped.nodeKey,
      target_handle: mapped.nodeHandle,
    })
  }

  const ordered = executionOrder(localNodes, localEdges)
  for (const item of ordered) {
    if (item.type.startsWith('__group_input')) continue
    const result = await executeWorkflowNodeMock(item, localNodes, localEdges)
    localNodes = localNodes.map((node) => (
      node.node_key === item.node_key ? { ...node, status: 'success' as const, result, error: null } : node
    ))
  }

  const outputs: Record<string, WorkflowNodeResult | null> = {}
  for (const map of group.outputMap) {
    const source = localNodes.find((node) => node.node_key === map.nodeKey)
    outputs[map.groupPortKey] = source ? nodePayload(source) : null
  }
  const primary = Object.values(outputs).find((payload) =>
    payload?.imageUrl || payload?.videoUrl || payload?.fileUrl || payload?.text || payload?.colors?.length || payload?.json,
  ) ?? null

  return {
    ...(primary ?? { text: `${group.name} 运行完成` }),
    json: {
      groupId: group.id,
      name: group.name,
      nodes: group.nodes.length,
      outputs,
      primary: primary?.json ?? null,
    },
  }
}

function drawFitted(
  ctx: CanvasRenderingContext2D,
  image: HTMLImageElement,
  width: number,
  height: number,
  fit: string,
) {
  if (fit === 'stretch') {
    ctx.drawImage(image, 0, 0, width, height)
    return
  }
  const scale = fit === 'cover'
    ? Math.max(width / image.naturalWidth, height / image.naturalHeight)
    : Math.min(width / image.naturalWidth, height / image.naturalHeight)
  const drawW = image.naturalWidth * scale
  const drawH = image.naturalHeight * scale
  ctx.drawImage(image, (width - drawW) / 2, (height - drawH) / 2, drawW, drawH)
}

function normalizeRotation(value: number) {
  const normalized = ((Math.round(value / 90) * 90) % 360 + 360) % 360
  return normalized as 0 | 90 | 180 | 270
}

type LevelChannelConfig = {
  black: number
  gamma: number
  white: number
}

type LevelsConfig = {
  r: LevelChannelConfig
  g: LevelChannelConfig
  b: LevelChannelConfig
}

function normalizeLevelChannel(blackRaw: unknown, gammaRaw: unknown, whiteRaw: unknown): LevelChannelConfig {
  const black = Math.max(0, Math.min(254, Number(blackRaw ?? 10)))
  const white = Math.max(black + 1, Math.min(255, Number(whiteRaw ?? 255)))
  const gamma = Math.max(0.1, Math.min(4, Number(gammaRaw ?? 1)))
  return { black, gamma, white }
}

function normalizeLevelsConfig(cfg: Record<string, any>): LevelsConfig {
  return {
    r: normalizeLevelChannel(cfg.r_black, cfg.r_gamma, cfg.r_white),
    g: normalizeLevelChannel(cfg.g_black, cfg.g_gamma, cfg.g_white),
    b: normalizeLevelChannel(cfg.b_black, cfg.b_gamma, cfg.b_white),
  }
}

function applyLevels(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  levels: LevelsConfig,
) {
  const imageData = ctx.getImageData(0, 0, width, height)
  const data = imageData.data
  const channels = [
    [0, levels.r],
    [1, levels.g],
    [2, levels.b],
  ] as const

  for (let i = 0; i < data.length; i += 4) {
    for (const [offset, { black, gamma, white }] of channels) {
      const normalized = Math.max(0, Math.min(1, (data[i + offset] - black) / (white - black)))
      data[i + offset] = Math.round(Math.pow(normalized, 1 / gamma) * 255)
    }
  }

  ctx.putImageData(imageData, 0, 0)
}

function removeBackgroundByCorners(ctx: CanvasRenderingContext2D, width: number, height: number) {
  const imageData = ctx.getImageData(0, 0, width, height)
  const data = imageData.data
  const samples = [
    [0, 0],
    [width - 1, 0],
    [0, height - 1],
    [width - 1, height - 1],
  ]
  const avg = [0, 0, 0]
  for (const [x, y] of samples) {
    const i = (y * width + x) * 4
    avg[0] += data[i]
    avg[1] += data[i + 1]
    avg[2] += data[i + 2]
  }
  avg[0] /= samples.length
  avg[1] /= samples.length
  avg[2] /= samples.length

  for (let i = 0; i < data.length; i += 4) {
    const dist = Math.hypot(data[i] - avg[0], data[i + 1] - avg[1], data[i + 2] - avg[2])
    if (dist < 48) data[i + 3] = 0
    else if (dist < 90) data[i + 3] = Math.round(((dist - 48) / 42) * 255)
  }
  ctx.putImageData(imageData, 0, 0)
}

function sharpen(ctx: CanvasRenderingContext2D, width: number, height: number, amount: number) {
  const source = ctx.getImageData(0, 0, width, height)
  const output = ctx.createImageData(width, height)
  const src = source.data
  const dst = output.data
  const kernel = [0, -amount, 0, -amount, 1 + amount * 4, -amount, 0, -amount, 0]

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const out = (y * width + x) * 4
      for (let c = 0; c < 3; c += 1) {
        let value = 0
        for (let ky = -1; ky <= 1; ky += 1) {
          for (let kx = -1; kx <= 1; kx += 1) {
            const sx = Math.max(0, Math.min(width - 1, x + kx))
            const sy = Math.max(0, Math.min(height - 1, y + ky))
            const si = (sy * width + sx) * 4 + c
            value += src[si] * kernel[(ky + 1) * 3 + (kx + 1)]
          }
        }
        dst[out + c] = Math.max(0, Math.min(255, Math.round(value)))
      }
      dst[out + 3] = src[out + 3]
    }
  }

  ctx.putImageData(output, 0, 0)
}

function extractAlphaOrLumaMask(ctx: CanvasRenderingContext2D, width: number, height: number) {
  const imageData = ctx.getImageData(0, 0, width, height)
  const data = imageData.data
  for (let i = 0; i < data.length; i += 4) {
    const alpha = data[i + 3]
    const luma = Math.round(data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114)
    const value = alpha < 255 ? alpha : luma
    data[i] = value
    data[i + 1] = value
    data[i + 2] = value
    data[i + 3] = 255
  }
  ctx.putImageData(imageData, 0, 0)
}

function applyInvert(ctx: CanvasRenderingContext2D, width: number, height: number, amount: number, target: string) {
  const imageData = ctx.getImageData(0, 0, width, height)
  const data = imageData.data
  for (let i = 0; i < data.length; i += 4) {
    if (target === 'alpha' || target === 'mask') {
      data[i + 3] = Math.round(data[i + 3] + (255 - data[i + 3] * 2) * amount)
      continue
    }
    data[i] = Math.round(data[i] + (255 - data[i] * 2) * amount)
    data[i + 1] = Math.round(data[i + 1] + (255 - data[i + 1] * 2) * amount)
    data[i + 2] = Math.round(data[i + 2] + (255 - data[i + 2] * 2) * amount)
  }
  ctx.putImageData(imageData, 0, 0)
}

function isolateChannel(ctx: CanvasRenderingContext2D, width: number, height: number, channel: string, invert = false) {
  const imageData = ctx.getImageData(0, 0, width, height)
  const data = imageData.data
  const channelIndex = channel === 'r' ? 0 : channel === 'g' ? 1 : channel === 'b' ? 2 : -1
  for (let i = 0; i < data.length; i += 4) {
    const raw = channel === 'a'
      ? data[i + 3]
      : channelIndex >= 0
        ? data[i + channelIndex]
        : Math.round(data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114)
    const value = invert ? 255 - raw : raw
    data[i] = value
    data[i + 1] = value
    data[i + 2] = value
  }
  ctx.putImageData(imageData, 0, 0)
}

function applyMaskGrowShrink(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  amount: number,
  softness: number,
) {
  const source = ctx.getImageData(0, 0, width, height)
  const temp = document.createElement('canvas')
  temp.width = width
  temp.height = height
  const tempCtx = temp.getContext('2d')
  if (!tempCtx) return

  const sourceCanvas = document.createElement('canvas')
  sourceCanvas.width = width
  sourceCanvas.height = height
  const sourceCtx = sourceCanvas.getContext('2d')
  if (!sourceCtx) return

  sourceCtx.putImageData(source, 0, 0)
  tempCtx.filter = `blur(${Math.abs(amount) + softness}px)`
  tempCtx.drawImage(sourceCanvas, 0, 0)
  tempCtx.filter = softness > 0 ? `blur(${softness}px)` : 'none'
  const blurred = tempCtx.getImageData(0, 0, width, height)
  const data = blurred.data
  const threshold = amount >= 0 ? 18 : 220

  for (let i = 0; i < data.length; i += 4) {
    const luma = Math.round(data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114)
    const value = amount === 0
      ? luma
      : amount > 0
        ? (luma > threshold ? 255 : 0)
        : (luma > threshold ? 255 : 0)
    data[i] = value
    data[i + 1] = value
    data[i + 2] = value
    data[i + 3] = 255
  }
  ctx.putImageData(blurred, 0, 0)
}

export const useWorkflowStore = create<WorkflowState>((set, get) => {
  /**
   * Push current graph onto past stack before mutating. Drops the future
   * stack — typical undo/redo semantics: a fresh edit branches off the
   * timeline and forgets any previously-redoable states. Inside a
   * transaction (drag, multi-step compound edit) only the first call sticks;
   * subsequent setNodes/setEdges within the same transaction skip pushing.
   */
  function pushHistory() {
    const s = get()
    if (s._inTransaction) return
    const past = [...s.past, snap(s)]
    if (past.length > HISTORY_LIMIT) past.shift()
    set({ past, future: [] })
  }

  return {
    workflowId: null,
    projectId: null,
    name: '',
    isApp: false,
    appConfig: null,
    nodes: [],
    edges: [],
    groups: [],
    viewport: { x: 0, y: 0, zoom: 1 },
    logs: [],
    loading: false,
    saving: false,
    dirty: false,
    past: [],
    future: [],
    _inTransaction: false,

    canUndo: () => get().past.length > 0,
    canRedo: () => get().future.length > 0,

    beginTransaction() {
      const s = get()
      if (s._inTransaction) return
      // Snapshot the *current* state so undo returns here
      const past = [...s.past, snap(s)]
      if (past.length > HISTORY_LIMIT) past.shift()
      set({ past, future: [], _inTransaction: true })
    },
    endTransaction() {
      if (!get()._inTransaction) return
      set({ _inTransaction: false })
    },

    undo() {
      const s = get()
      if (s.past.length === 0) return
      const prev = s.past[s.past.length - 1]
      const past = s.past.slice(0, -1)
      const future = [snap(s), ...s.future]
      set({ nodes: prev.nodes, edges: prev.edges, groups: prev.groups, past, future, dirty: true })
    },

    redo() {
      const s = get()
      if (s.future.length === 0) return
      const next = s.future[0]
      const future = s.future.slice(1)
      const past = [...s.past, snap(s)]
      set({ nodes: next.nodes, edges: next.edges, groups: next.groups, past, future, dirty: true })
    },

    async load(pid) {
      set({ loading: true })
      try {
        const resp = await api.getProjectWorkflow(pid)
        set({
          workflowId: resp.workflow.id,
          projectId: resp.workflow.project_id,
          name: resp.workflow.name,
          isApp: !!resp.workflow.is_app,
          appConfig: resp.workflow.app_config_json ?? null,
          nodes: resp.nodes,
          edges: resp.edges,
          groups: resp.nodes
            .map((n) => n.config_json?.group)
            .filter(Boolean) as WorkflowGroupDefinition[],
          viewport: { x: 0, y: 0, zoom: 1 },
          logs: [],
          dirty: false,
          past: [],
          future: [],
          _inTransaction: false,
        })
      } finally {
        set({ loading: false })
      }
    },

    async save() {
      const { projectId, nodes, edges } = get()
      if (projectId == null) return
      set({ saving: true })
      try {
        const snapshot = get().toWorkflowJSON()
        const resp = await api.saveProjectWorkflow(projectId, {
          nodes: snapshot.nodes,
          edges: snapshot.edges,
          groups: snapshot.groups,
          viewport: snapshot.viewport,
          metadata: snapshot.metadata,
        })
        set({ workflowId: resp.workflow_id, dirty: false })
      } finally {
        set({ saving: false })
      }
    },

    setGraph(nodes, edges) { pushHistory(); set({ nodes, edges, dirty: true }) },
    setNodes(nodes) { pushHistory(); set({ nodes, dirty: true }) },
    setEdges(edges) { pushHistory(); set({ edges, dirty: true }) },
    setViewport(viewport) { set({ viewport }) },

    toWorkflowJSON() {
      const s = get()
      return {
        nodes: s.nodes.map((node) => {
          return nodeToJson(node)
        }),
        edges: s.edges.map(edgeToJson),
        groups: s.groups,
        viewport: s.viewport,
        metadata: {
          name: s.name || 'Default Workflow',
          version: 1,
          updatedAt: new Date().toISOString(),
        },
      }
    },

    createGroupFromSelection(nodeKeys) {
      const keys = [...new Set(nodeKeys)]
      if (keys.length < 2) return null
      const s = get()
      const selected = s.nodes.filter((node) => keys.includes(node.node_key))
      if (selected.length < 2) return null

      const keySet = new Set(selected.map((node) => node.node_key))
      const minX = Math.min(...selected.map((node) => node.position_x))
      const minY = Math.min(...selected.map((node) => node.position_y))
      const maxX = Math.max(...selected.map((node) => node.position_x + 300))
      const maxY = Math.max(...selected.map((node) => node.position_y + 220))
      const groupId = `group_${Date.now().toString(36)}`
      const groupNodeKey = `${groupId}_node`

      const internalEdges = s.edges.filter((edge) =>
        keySet.has(edge.source_node_key) && keySet.has(edge.target_node_key),
      )
      const incoming = s.edges.filter((edge) =>
        !keySet.has(edge.source_node_key) && keySet.has(edge.target_node_key),
      )
      const outgoing = s.edges.filter((edge) =>
        keySet.has(edge.source_node_key) && !keySet.has(edge.target_node_key),
      )

      const inputPorts: PortSpec[] = []
      const inputMap: WorkflowGroupDefinition['inputMap'] = []
      for (const node of selected) {
        const internalInputHandles = new Set(
          internalEdges
            .filter((edge) => edge.target_node_key === node.node_key)
            .map((edge) => edge.target_handle ?? ''),
        )
        for (const port of specInputs(node)) {
          const hasIncomingBoundary = incoming.some((edge) =>
            edge.target_node_key === node.node_key && (edge.target_handle ?? '') === port.key,
          )
          if (internalInputHandles.has(port.key) && !hasIncomingBoundary) continue
          const key = groupPortKey('in', node.node_key, port.key)
          inputPorts.push({ ...port, key, label: `${NODE_BY_TYPE[node.type]?.label ?? node.type} · ${port.label}` })
          inputMap.push({ groupPortKey: key, nodeKey: node.node_key, nodeHandle: port.key })
        }
      }

      const outputPorts: PortSpec[] = []
      const outputMap: WorkflowGroupDefinition['outputMap'] = []
      for (const node of selected) {
        const internalOutputHandles = new Set(
          internalEdges
            .filter((edge) => edge.source_node_key === node.node_key)
            .map((edge) => edge.source_handle ?? ''),
        )
        for (const port of specOutputs(node)) {
          const hasOutgoingBoundary = outgoing.some((edge) =>
            edge.source_node_key === node.node_key && (edge.source_handle ?? '') === port.key,
          )
          if (internalOutputHandles.has(port.key) && !hasOutgoingBoundary) continue
          const key = groupPortKey('out', node.node_key, port.key)
          outputPorts.push({ ...port, key, label: `${NODE_BY_TYPE[node.type]?.label ?? node.type} · ${port.label}` })
          outputMap.push({ groupPortKey: key, nodeKey: node.node_key, nodeHandle: port.key })
        }
      }

      const configFields: ConfigField[] = []
      const configMap: WorkflowGroupDefinition['configMap'] = []
      for (const node of selected) {
        const spec = NODE_BY_TYPE[node.type]
        if (!spec?.config?.length) continue
        const nodeLabel = spec.label ?? node.type
        for (const field of spec.config) {
          const key = groupConfigKey(node.node_key, field.key)
          configFields.push({
            ...field,
            key,
            label: `${nodeLabel} · ${field.label}`,
            default: node.config_json?.[field.key] ?? (field as any).default,
          } as ConfigField)
          configMap?.push({ groupFieldKey: key, nodeKey: node.node_key, fieldKey: field.key })
        }
      }

      const group: WorkflowGroupDefinition = {
        id: groupId,
        name: `节点组 ${s.groups.length + 1}`,
        nodes: selected.map(nodeToJson),
        edges: internalEdges.map(edgeToJson),
        inputs: uniqPorts(inputPorts),
        outputs: uniqPorts(outputPorts),
        config: configFields,
        inputMap,
        outputMap,
        configMap,
        bounds: { x: minX, y: minY, width: maxX - minX, height: maxY - minY },
        metadata: { version: 1, updatedAt: new Date().toISOString() },
      }

      const groupNode: WorkflowNodeDTO = {
        node_key: groupNodeKey,
        type: 'group_node',
        position_x: minX,
        position_y: minY,
        config_json: { groupId, group },
        inputs: group.inputs,
        outputs: group.outputs,
        status: 'idle',
        result: null,
      }

      const boundaryEdges: WorkflowEdgeDTO[] = [
        ...incoming.map((edge) => ({
          source_node_key: edge.source_node_key,
          source_handle: edge.source_handle ?? null,
          target_node_key: groupNodeKey,
          target_handle: groupPortKey('in', edge.target_node_key, edge.target_handle ?? ''),
        })),
        ...outgoing.map((edge) => ({
          source_node_key: groupNodeKey,
          source_handle: groupPortKey('out', edge.source_node_key, edge.source_handle ?? ''),
          target_node_key: edge.target_node_key,
          target_handle: edge.target_handle ?? null,
        })),
      ]

      pushHistory()
      set({
        nodes: [...s.nodes.filter((node) => !keySet.has(node.node_key)), groupNode],
        edges: [
          ...s.edges.filter((edge) => !keySet.has(edge.source_node_key) && !keySet.has(edge.target_node_key)),
          ...boundaryEdges,
        ],
        groups: [...s.groups.filter((item) => item.id !== groupId), group],
        future: [],
        dirty: true,
      })
      return groupNodeKey
    },

    ungroupNode(nodeKey) {
      const s = get()
      const node = s.nodes.find((item) => item.node_key === nodeKey)
      const group = node?.config_json?.group as WorkflowGroupDefinition | undefined
      if (!node || node.type !== 'group_node' || !group) return
      const dx = node.position_x - group.bounds.x
      const dy = node.position_y - group.bounds.y
      const idMap = new Map(group.nodes.map((item) => [item.id, `${item.type}_${nanoid(8)}`]))
      const incoming = s.edges.filter((edge) => edge.target_node_key === nodeKey)
      const outgoing = s.edges.filter((edge) => edge.source_node_key === nodeKey)
      const restoredNodes = group.nodes.map((item) => {
        const next = jsonNodeToDto(item, dx, dy)
        next.node_key = idMap.get(item.id) ?? `${item.type}_${nanoid(8)}`
        return next
      })
      const restoredInternalEdges = group.edges.map((edge) => ({
        ...jsonEdgeToDto(edge),
        source_node_key: idMap.get(edge.source) ?? edge.source,
        target_node_key: idMap.get(edge.target) ?? edge.target,
      }))
      const restoredIncoming = incoming
        .map((edge) => {
          const mapped = group.inputMap.find((item) => item.groupPortKey === (edge.target_handle ?? ''))
          const targetKey = mapped ? idMap.get(mapped.nodeKey) : null
          if (!mapped || !targetKey) return null
          return {
            source_node_key: edge.source_node_key,
            source_handle: edge.source_handle ?? null,
            target_node_key: targetKey,
            target_handle: mapped.nodeHandle,
          } satisfies WorkflowEdgeDTO
        })
        .filter(Boolean) as WorkflowEdgeDTO[]
      const restoredOutgoing = outgoing
        .map((edge) => {
          const mapped = group.outputMap.find((item) => item.groupPortKey === (edge.source_handle ?? ''))
          const sourceKey = mapped ? idMap.get(mapped.nodeKey) : null
          if (!mapped || !sourceKey) return null
          return {
            source_node_key: sourceKey,
            source_handle: mapped.nodeHandle,
            target_node_key: edge.target_node_key,
            target_handle: edge.target_handle ?? null,
          } satisfies WorkflowEdgeDTO
        })
        .filter(Boolean) as WorkflowEdgeDTO[]
      pushHistory()
      set({
        nodes: [
          ...s.nodes.filter((item) => item.node_key !== nodeKey),
          ...restoredNodes,
        ],
        edges: [
          ...s.edges.filter((edge) => edge.source_node_key !== nodeKey && edge.target_node_key !== nodeKey),
          ...restoredInternalEdges,
          ...restoredIncoming,
          ...restoredOutgoing,
        ],
        dirty: true,
      })
    },

    updateNodeConfig(nodeKey, patch) {
      pushHistory()
      set((s) => ({
        nodes: s.nodes.map((n) => {
          if (n.node_key !== nodeKey) return n
          const next = {
            ...n,
            config_json: { ...(n.config_json ?? {}), ...patch },
            result: null,
            error: null,
            status: 'idle' as WorkflowNodeStatus,
          }
          if (next.type === 'upload_file' && 'files' in patch) {
            next.outputs = effectiveNodeOutputs(next, NODE_BY_TYPE[next.type])
          }
          return next
        }),
        edges: (() => {
          const nextNode = s.nodes.find((n) => n.node_key === nodeKey)
          if (!nextNode || nextNode.type !== 'upload_file' || !('files' in patch)) return s.edges
          const next = { ...nextNode, config_json: { ...(nextNode.config_json ?? {}), ...patch } }
          const validHandles = new Set(effectiveNodeOutputs(next, NODE_BY_TYPE[next.type]).map((port) => port.key))
          return s.edges.filter((edge) => edge.source_node_key !== nodeKey || validHandles.has(edge.source_handle ?? ''))
        })(),
        dirty: true,
      }))
    },

    updateNodeStatus(nodeKey, status, patch = {}) {
      set((s) => ({
        nodes: s.nodes.map((n) => (n.node_key === nodeKey ? { ...n, ...patch, status } : n)),
        logs: [`${new Date().toLocaleTimeString()} ${nodeKey} -> ${status}`, ...s.logs].slice(0, 80),
        dirty: true,
      }))
    },

    async runNode(nodeKey) {
      const node = get().nodes.find((n) => n.node_key === nodeKey)
      if (!node) return
      get().updateNodeStatus(nodeKey, 'running', { error: null })
      try {
        const result = await runNodeBy(node, get)
        get().updateNodeStatus(nodeKey, 'success', { result })
      } catch (err) {
        const friendly = translateRunError((err as Error).message)
        get().updateNodeStatus(nodeKey, 'failed', { error: friendly })
      } finally {
        // Worker-backed nodes pre-deduct credits server-side; refresh the
        // badge so the user sees the updated balance immediately.
        const spec = NODE_BY_TYPE[node.type]
        if (spec?.executor === 'worker') refreshCredits()
      }
    },

    async runSelected(nodeKeys) {
      for (const key of nodeKeys) await get().runNode(key)
    },

    async runWorkflow() {
      const s = get()
      // Unify full-workflow execution through the concurrent Go DAG engine so
      // RightPanel and TopBar share the same server run, live WS stream, and cancel handle.
      if (s.workflowId != null) {
        if (s.dirty) await s.save()
        set((curr) => ({
          nodes: curr.nodes.map((n) => ({ ...n, status: 'waiting' as WorkflowNodeStatus, error: null })),
          logs: [`${new Date().toLocaleTimeString()} 启动 Go DAG 并行执行 (workflow #${s.workflowId})`, ...curr.logs].slice(0, 80),
        }))
        await useWorkflowRunStore.getState().startRun(s.workflowId)
        return
      }
      const nodes = executionOrder(s.nodes, s.edges)
      for (const node of nodes) {
        get().updateNodeStatus(node.node_key, 'waiting')
      }
      for (const node of nodes) await get().runNode(node.node_key)
    },

    async setAppMode(on, config) {
      const id = get().workflowId
      if (id == null) return
      if (config !== undefined) set({ appConfig: config })
      set({ isApp: on })
      await api.updateWorkflowApp(id, {
        is_app: on ? 1 : 0,
        app_config_json: get().appConfig,
      })
    },

    reset() {
      set({
        workflowId: null, projectId: null, name: '',
        isApp: false, appConfig: null,
        nodes: [], edges: [], groups: [], viewport: { x: 0, y: 0, zoom: 1 }, logs: [], dirty: false,
        past: [], future: [], _inTransaction: false,
      })
    },
  }
})

// Sync live server DAG updates (from WebSocket or polling) back into canvas node
// state without marking the graph dirty.
registerNodeRunSyncListener((nodeKey, nr) => {
  const mappedStatus: WorkflowNodeStatus =
    nr.status === 'queued' || nr.status === 'pending'
      ? 'waiting'
      : nr.status === 'skipped'
        ? 'idle'
        : nr.status

  useWorkflowStore.setState((s) => {
    const idx = s.nodes.findIndex((n) => n.node_key === nodeKey)
    if (idx === -1) return s
    const prev = s.nodes[idx]
    const nextResult = nr.output_json ? outputToResult(nr.output_json) : prev.result
    const nextError = nr.status === 'failed'
      ? translateRunError(nr.error_text || '运行失败')
      : nr.status === 'running' || nr.status === 'success'
        ? null
        : prev.error

    const changed = prev.status !== mappedStatus || prev.result !== nextResult || prev.error !== nextError
    if (!changed) return s

    const nextNodes = [...s.nodes]
    nextNodes[idx] = { ...prev, status: mappedStatus, result: nextResult, error: nextError }
    const logLine = nr.status === 'failed'
      ? `${new Date().toLocaleTimeString()} ${nodeKey} 失败: ${nextError}`
      : `${new Date().toLocaleTimeString()} ${nodeKey} -> ${mappedStatus}`
    return {
      nodes: nextNodes,
      logs: prev.status !== mappedStatus ? [logLine, ...s.logs].slice(0, 80) : s.logs,
    }
  })
})
