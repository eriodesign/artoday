import { setStudioBusy } from './studioActivity'
import { t } from '@/stores/locale'
import { toolProgress } from '@/lib/turnProgress'
import { timelineSources } from '@/lib/timeline'
import { cancelNodeJob, followNodeJob, type NodeJob } from '@/lib/nodeJobs'
import { beginWorking } from '@/lib/working'
import { confirmModels } from './runCheck'
import { editFieldIssue, formSpecs } from '@/lib/marketKit'
import { modelIssues, plannedOps, type RunOverrides } from '@/lib/runModels'
import { modelPreferences } from '@/lib/creationDefaults'
import { useAuthStore } from '@/stores/auth'
import { useWorkspacePrefs } from './workspacePrefs'
import { create } from 'zustand'
import { nanoid } from 'nanoid'
import { toast } from '@/lib/toast'
import { streamAGUI, type AGUIEvent } from '@/lib/aguiClient'
import { useBoardStore } from '@/stores/board'
import { useEngineStore } from '@/stores/engine'
import { findModel, modelDisplay, quoteModel } from '@/lib/models'
import { normalizeMediaUrl, uploadFile } from '@/lib/media'
import { concatVideos } from '@/lib/videoConcat'
import { boundsOf, parseRatio, placeRow, sizeForRatio, type Rect } from '@/lib/boardLayout'
import { useStudioUi } from '@/stores/studioUi'
import { useBillingStore } from '@/stores/billing'
import { useSkillsStore } from '@/stores/skills'
import type { ActivatedSkill } from '@/api/skills'
import {
  OP_BY_TOOL, SECONDARY_TEXT, buildOpRuns, opSpecFor, resolveInput, downstreamOpIds, needsRun, opSignature, opTitle, splitToolArgs, unmetNeeds, upstreamOpIds, type OpRun,
} from '@/lib/opNodes'
import type {
  BoardElement, FrameElement, GenerationMeta, GenerationOp, ImageElement, OpElement, OpInput, PendingElement, TextElement, TextFont, VideoElement,
  TextStyle,
} from '@/types/board'

export type StudioMode = 'agent' | 'image' | 'video' | 'text'
/** Reference roles include first frame, last frame, annotations, identity, product, scene and style. */
export type RefRole = '' | 'first_frame' | 'last_frame' | 'mark' | 'style' | 'character' | 'product' | 'scene'

export interface ChatRef {
  id: string
  label: string
  kind: 'image' | 'video' | 'text'
  thumb?: string
  role?: RefRole
}

export interface PlanStep {
  id: string
  title: string
  status: 'pending' | 'running' | 'done' | 'error'
}

export interface PlanState {
  title?: string
  steps: PlanStep[]
}

export type StudioPart =
  | { type: 'status'; id: string; text: string; done: boolean }
  | { type: 'text'; id: string; text: string; done: boolean }
  | {
      type: 'tool'
      id: string
      toolName: string
      title: string
      args: Record<string, any>
      status: 'running' | 'success' | 'error'
      progress: number
      statusText?: string
      result?: Record<string, any> | null
      error?: string
      errorCode?: string
      elementIds: string[]
      savedMedia?: Array<ImageElement | VideoElement>
      opId?: string
    }
  | {
      type: 'confirm'
      continuation?: string
      id: string
      toolName: string
      title: string
      description: string
      args: Record<string, any>
      decision: 'pending' | 'approved' | 'rejected'
    }

export interface StudioMessage {
  id: string
  role: 'user' | 'assistant'
  /** Display canvas actions and reruns as compact activity entries in chat. */
  kind?: 'action'
  createdAt: number
  text?: string
  refs?: ChatRef[]
  skills?: ActivatedSkill[]
  mode?: StudioMode
  parts: StudioPart[]
  plan?: PlanState
}

export interface StudioPrefs {
  agentModel: string
  textModel: string
  visionModel: string
  imageModels: string[]
  videoModels: string[]
  aspectRatio: string
  resolution: '1K' | '2K' | '4K' | '8K'
  count: number
  videoAspect: string
  videoResolution: '480p' | '720p' | '768p' | '1080p'
  duration: number
  generateAudio: boolean
  enhancePrompt: boolean
  /** Default camera or movement intensity. auto delegates to the model. */
  videoCamera: string
  videoMotion: string
}

function prefsKey() {
  return 'creator.studio.prefs.v2.' + (useAuthStore.getState().user?.id ?? 'guest')
}

const DEFAULT_PREFS: StudioPrefs = {
  agentModel: '',
  textModel: '',
  visionModel: '',
  imageModels: [],
  videoModels: [],
  aspectRatio: '3:4',
  resolution: '2K',
  count: 1,
  videoAspect: '16:9',
  videoResolution: '720p',
  duration: 5,
  videoCamera: 'auto',
  videoMotion: 'auto',
  generateAudio: true,
  enhancePrompt: false,
}

function loadPrefs(): StudioPrefs {
  try {
    const raw = localStorage.getItem(prefsKey())
    if (raw) return { ...DEFAULT_PREFS, ...JSON.parse(raw) }
  } catch {
    /* ignore */
  }
  return DEFAULT_PREFS
}

/** Tools that create canvas elements. */
const PIXEL_TOOLS = new Set(['slice_image', 'key_mask', 'mask_adjust', 'mask_combine', 'shape_mask', 'place_on_screen', 'composite', 'stitch_images', 'fit_canvas'])
const MEDIA_TOOLS = new Set(['generate_image', 'edit_image', 'reference_transfer', 'transform_image', 'generate_video', 'generate_text', 'analyze_image', 'analyze_video', 'split_layers', 'storyboard', 'detail_page', 'compose_document', 'talent_pack', ...PIXEL_TOOLS])
/** Tools that update only the interface and need no card. */
const SILENT_TOOLS = new Set(['update_plan', 'activate_skill'])

export const TOOL_TITLES: Record<string, string> = {
  generate_image: '生成图像',
  edit_image: '编辑图像',
  reference_transfer: '参考迁移',
  transform_image: '图像处理',
  generate_video: '生成视频',
  generate_text: '撰写文案',
  analyze_image: '图像解析',
  analyze_video: '爆款视频拆解',
  enhance_prompt: '优化提示词',
  split_layers: '拆分图层',
  storyboard: '分镜短片',
  concat_video: '视频剪辑',
  key_mask: '幕布转遮罩',
  mask_adjust: '遮罩调整',
  mask_combine: '遮罩运算',
  shape_mask: '区域遮罩',
  place_on_screen: '放到幕布',
  composite: '遮罩合成',
  prompt_template: '提示词模板',
  talent_pack: '模特',
  qa_check: '质量检测',
}

export const OP_LABELS: Partial<Record<GenerationOp, string>> = {
  detail_page: '详情页',
  compose_document: '图文策划',
  slice_image: '切图',
  replace_product: '换商品',
  replace_clothing: '换服装',
  replace_person: '换人物',
  replace_background: '换背景',
  remove_object: '消除物体',
  watermark: '去水印',
  cutout: '抠图',
  add_object: '添加物体',
  copy_layout: '克隆版式',
  generate: '生成',
  edit: '改图',
  inpaint: '局部重绘',
  remove_bg: '去背景',
  upscale: '高清放大',
  outpaint: '扩图',
  style_transfer: '风格迁移',
  variation: '变体',
  transfer: '参考迁移',
  transform: '图像处理',
  video: '视频',
  transition: '首尾帧视频',
  extend: '视频延长',
  text: '文案',
  analyze: '解析',
  upload: '上传',
  mark: '圈选标注',
  frame: '截帧',
  split: '拆分图层',
  retext: '改文字',
  camera: '镜头光影',
  storyboard: '分镜',
  concat: '拼接',
  flatten: '合并图层',
  model_swap: '换模特',
  mask: '遮罩',
  composite: '合成',
}

function editTaskTitle(args: Record<string, any>) {
  if (args.market_app === 'remove_watermark') return '去水印'
  if (args.market_app === 'batch_cutout') return '批量抠图'
  if (args.market_app === 'batch_upscale') return '高清增强'
  return OP_LABELS[(args.media_tool || args.mode || 'edit') as GenerationOp]
}

interface Task {
  toolCallId: string
  msgId: string
  toolName: string
  args: Record<string, any>
  pendingIds: string[]
  createdIds: string[]
  sourceIds: string[]
  anchorId?: string
  /** The canvas AI node for this call. */
  opId?: string
  /** A result has arrived, either success or failure. */
  done?: boolean
}

const tasks = new Map<string, Task>()
/** Register the toolCallId to node ID mapping before manual execution. */
const opRuns = new Map<string, string>()
/** Append outputs as batch results arrive and set the final status after all items finish. */
const opBatches = new Map<string, { total: number; done: number; failed: number; errors: string[] }>()
/** Share one active upstream run among multiple dependent nodes. */
const opInflight = new Map<string, Promise<boolean>>()

/**
 * Combine selected, downstream and prerequisite executions into one chat history record per workflow run.
 */
export interface RunGroup {
  overrides?: RunOverrides
  project?: string | null
  userMsgId?: string
  aMsgId?: string
  steps: string[]
  refIds: Set<string>
}
const newRunGroup = (): RunGroup => ({ steps: [], refIds: new Set() })
const nodeControllers = new Map<string, AbortController>()
const TRANSFER_CACHE_KEYS = ['attribute_spec', 'preserve_spec', 'ignore', 'reference_crop_url', 'cache_ref', 'cache_target']

export const OP_WIDTH = 300
const OP_HEIGHT_ESTIMATE = 330
const controllers = new Map<AbortController, string>()
const activeTurnIds = () => Array.from(new Set(controllers.values()))
const submitting = new Set<AbortController>()
export const hasPageBoundWork = () => controllers.size > 0 || submitting.size > 0
let mainController: AbortController | null = null

// ───────────────────────── board helpers ─────────────────────────

function board() {
  return useBoardStore.getState()
}

/**
 * Focus all placeholders and results from one turn together to prevent late results from moving the
 * viewport.
 */
function focusRun(msgId: string) {
  const ids: string[] = []
  for (const t of tasks.values()) {
    if (t.msgId !== msgId) continue
    for (const id of [...t.sourceIds, ...(t.opId ? [t.opId] : []), ...t.pendingIds, ...t.createdIds]) if (board().get(id) && !ids.includes(id)) ids.push(id)
  }
  if (ids.length) board().focus(ids, true)
}

/** Resolve numbered image mentions, bare image labels, element IDs and URLs in tool parameters. */
export function elementByRef(v: unknown): BoardElement | undefined {
  if (typeof v !== 'string' || !v.trim()) return undefined
  const s = v.trim().replace(/^@/, '')
  const els = board().elements
  return (
    els.find((e) => e.id === s)
    ?? els.find((e) => e.label === s)
    ?? els.find((e) => (e.kind === 'image' || e.kind === 'video') && (e.url === s || e.remoteUrl === s || normalizeMediaUrl(s) === e.url))
  )
}

function refValues(args: Record<string, any>): unknown[] {
  const list: unknown[] = [args.target, args.image, args.image_url, args.video, args.base, args.overlay, args.mask, args.mask_a, args.mask_b, args.reference, args.first_frame, args.last_frame, args.reference_image, args.mark_image, args.style_image]
  if (Array.isArray(args.reference_images)) list.push(...args.reference_images)
  if (Array.isArray(args.reference_videos)) list.push(...args.reference_videos)
  if (Array.isArray(args.targets)) list.push(...args.targets)
  return list.filter(Boolean)
}

function sourceElementIds(args: Record<string, any>): string[] {
  const ids: string[] = []
  for (const v of refValues(args)) {
    const el = elementByRef(v)
    if (el && !ids.includes(el.id)) ids.push(el.id)
  }
  return ids
}

function elementRatio(el: BoardElement | undefined): number | null {
  if (!el) return null
  if ((el.kind === 'image' || el.kind === 'video') && el.naturalW && el.naturalH) return el.naturalW / el.naturalH
  return el.w > 0 && el.h > 0 ? el.w / el.h : null
}

function rectOf(el: BoardElement | undefined): Rect | null {
  return el ? { x: el.x, y: el.y, w: el.w, h: el.h } : null
}

function modelLabel(code: string | undefined): string | undefined {
  if (!code) return undefined
  const m = findModel(useEngineStore.getState().models, code)
  return m ? modelDisplay(m) : undefined
}

/** Translate asset references in tool arguments into node port connections. */
function inputsFromArgs(tool: string, args: Record<string, any>): OpInput[] {
  const spec = OP_BY_TOOL[tool]
  if (!spec) return []
  const out: OpInput[] = []
  for (const port of spec.inputs) {
    if (port.argKey === 'prompt_in' || port.argKey === 'source_text') {
      const text = board().get(args[port.argKey])
      if (text?.kind === 'text') out.push({ port: port.key, elementId: text.id })
      continue
    }
    let raw = args[port.argKey]
    // Merge batch transfer targets into the target image port.
    if (port.argKey === 'target' && Array.isArray(args.targets)) raw = [raw, ...args.targets].filter(Boolean)
    if (raw == null && port.argKey === 'image') raw = args.image_url
    if (raw == null && port.argKey === 'reference_images') raw = [args.reference_image, args.style_image].filter(Boolean)
    const vals = Array.isArray(raw) ? raw : raw ? [raw] : []
    for (const v of vals) {
      const el = elementByRef(v)
      if (referable(el) && !out.some((o) => o.port === port.key && o.elementId === el.id)) out.push({ port: port.key, elementId: el.id })
    }
  }
  return out
}

/**
 * Represent every tool call as a canvas node between its inputs and outputs. Reuse the existing node on
 * manual reruns.
 */
function ensureOp(task: Task): OpElement | undefined {
  if (task.opId) {
    const existing = board().get(task.opId)
    return existing?.kind === 'op' ? existing : undefined
  }
  if (!OP_BY_TOOL[task.toolName]) return undefined
  const inputs = inputsFromArgs(task.toolName, task.args)
  const srcEls = inputs.map((i) => board().get(i.elementId)).filter(Boolean) as BoardElement[]
  const fallback = board().get(task.anchorId)
  const anchor = boundsOf(srcEls.length ? srcEls : fallback ? [fallback] : [])
  const size = { w: OP_WIDTH, h: OP_HEIGHT_ESTIMATE }
  const pos = placeRow(board().elements, [size], { anchor, origin: board().viewCenter })[0]
  const op: OpElement = {
    id: board().newId(),
    kind: 'op',
    tool: task.toolName,
    args: splitToolArgs(task.toolName, task.args),
    inputs,
    outputIds: [],
    status: 'running',
    progress: 0,
    statusText: '准备中…',
    x: pos.x,
    y: pos.y,
    w: size.w,
    h: size.h,
    createdAt: Date.now(),
  }
  board().addElements([op], { history: false })
  task.opId = op.id
  return op
}

function patchOp(task: Task | undefined, patch: Partial<OpElement>) {
  if (!task?.opId) return
  const op = board().get(task.opId)
  if (op?.kind === 'op') board().updateElement(op.id, patch as Partial<BoardElement>)
}

function createPending(task: Task) {
  const { toolName, args } = task
  const prefs = useStudioStore.getState().prefs
  const srcIds = sourceElementIds(args)
  const src = board().get(srcIds[0]) ?? board().get(task.anchorId)
  const srcEls = srcIds.map((id) => board().get(id)).filter(Boolean) as BoardElement[]
  // Place outputs to the right of their node or, if absent, to the right of all references.
  const opEl = task.opId ? board().get(task.opId) : undefined
  const srcRect = boundsOf(srcEls.length ? srcEls : src ? [src] : [])
  const anchorRect = opEl ? rectOf(opEl) : srcRect

  let kind: PendingElement['mediaKind'] = 'image'
  let count = 1
  let ratio = 1
  let title = TOOL_TITLES[toolName] ?? toolName

  switch (toolName) {
    case 'generate_image':
      count = Math.min(4, Math.max(1, Number(args.count) || prefs.count || 1))
      ratio = parseRatio(args.aspect_ratio) ?? (args.aspect_ratio === 'auto'
        ? args.canvas_target === 'cover' && src && !useStudioStore.getState().roles[src.id] ? 3 / 4 : elementRatio(src)
        : null) ?? parseRatio(prefs.aspectRatio) ?? 1
      break
    case 'edit_image': {
      const mode = String(args.mode || 'edit') as GenerationOp
      title = editTaskTitle(args) ?? title
      const layout = mode === 'copy_layout' && args.layout_source !== 'image'
        ? elementByRef(args.reference_images?.[0] ?? args.reference_image) : undefined
      ratio = parseRatio(args.aspect_ratio) ?? elementRatio(layout) ?? elementRatio(src) ?? 1
      break
    }
    case 'reference_transfer': {
      const models = Array.isArray(args.models) && args.models.length ? args.models.length : 1
      const targets = Array.isArray(args.targets) ? new Set([args.target, ...args.targets].filter(Boolean)).size : 1
      count = Math.min(8, Math.max(1, targets) * models * Math.min(4, Math.max(1, Number(args.candidates) || 1)))
      ratio = parseRatio(args.aspect_ratio) ?? elementRatio(elementByRef(args.target) ?? src) ?? 1
      break
    }
    case 'transform_image':
      ratio = args.operation === 'resize' && args.width && args.height ? Number(args.width) / Number(args.height) : elementRatio(src) ?? 1
      break
    case 'key_mask':
    case 'mask_adjust':
    case 'mask_combine':
    case 'shape_mask':
    case 'place_on_screen':
    case 'composite':
      ratio = elementRatio(src) ?? 1
      break
    case 'talent_pack':
      count = Math.min(6, Math.max(1, Number(args.max_views) || 3))
      ratio = 3 / 4
      break
    case 'generate_video': {
      kind = 'video'
      const first = elementByRef(args.first_frame)
      ratio = parseRatio(args.aspect_ratio) ?? elementRatio(first) ?? parseRatio(prefs.videoAspect) ?? 16 / 9
      if (args.op === 'extend') title = '视频延长'
      else if (args.last_frame) title = '首尾帧视频'
      break
    }
    case 'generate_text':
    case 'analyze_image':
      kind = 'text'
      break
    case 'split_layers':
      title = '拆分图层'
      ratio = elementRatio(src) ?? 1
      break
    case 'storyboard':
      title = '分镜关键帧'
      count = Math.min(6, Math.max(2, Number(args.shots) || 4))
      ratio = parseRatio(args.aspect_ratio) ?? parseRatio(prefs.videoAspect) ?? 16 / 9
      break
    case 'detail_page':
      if (args.plan_only) return
      title = '详情页'
      count = Math.min(8, Math.max(3, Number(args.screens) || 5))
      ratio = parseRatio(args.aspect_ratio) ?? 3 / 4
      break
    case 'compose_document':
      if (args.plan_only) return
      // Use one placeholder for a document's artboards and remove it when materializeDocument finishes.
      title = args.format === 'doc' ? '图文文档' : '演示文稿'
      ratio = args.format === 'doc' ? 3 / 4 : 16 / 9
      break
    default:
      return
  }

  const size = kind === 'text' ? sizeForRatio(1, 'text') : sizeForRatio(ratio, kind)
  const sizes = Array.from({ length: count }, () => size)
  const positions = placeRow(board().elements, sizes, { anchor: anchorRect, origin: board().viewCenter })
  const now = Date.now()
  const els: PendingElement[] = positions.map((p, i) => ({
    id: board().newId(),
    kind: 'pending',
    mediaKind: kind,
    taskId: task.toolCallId,
    opId: task.opId,
    status: 'running',
    title: count > 1 ? `${title} ${i + 1}/${count}` : title,
    progress: 0,
    statusText: '准备中…',
    modelLabel: modelLabel(args.model),
    x: p.x,
    y: p.y,
    w: sizes[i].w,
    h: sizes[i].h,
    createdAt: now,
  }))
  board().addElements(els)
  task.pendingIds = els.map((e) => e.id)
  task.sourceIds = srcEls.map((e) => e.id)
  focusRun(task.msgId)
}

function buildMeta(task: Task, result: Record<string, any>, op: GenerationOp, count: number): GenerationMeta {
  const sourceIds: string[] = Array.isArray(result.source_ids)
    ? result.source_ids.filter((id: unknown) => typeof id === 'string' && board().get(id as string))
    : []
  return {
    op,
    toolName: task.toolName,
    args: task.args,
    prompt: result.prompt ?? task.args.prompt ?? task.args.instruction,
    userPrompt: result.user_prompt ?? task.args.instruction ?? task.args.prompt,
    enginePrompt: typeof result.engine_prompt === 'string' && result.engine_prompt ? result.engine_prompt : undefined,
    model: result.model ?? task.args.model,
    aspectRatio: result.aspect_ratio ?? task.args.aspect_ratio,
    resolution: result.resolution ?? task.args.resolution,
    duration: result.duration ?? task.args.duration,
    costUsd: typeof result.cost_usd === 'number' ? result.cost_usd / Math.max(1, count) : undefined,
    sourceIds: sourceIds.length ? sourceIds : sourceElementIds(task.args),
    createdAt: Date.now(),
  }
}

const stopHooks = new Set<(opIds?: string[]) => void>()
export function onStudioStop(fn: (opIds?: string[]) => void) {
  stopHooks.add(fn)
  return () => { stopHooks.delete(fn) }
}
export function notifyStudioStop(opIds?: string[]) {
  for (const fn of stopHooks) fn(opIds)
}

// Transient UI state only. A reopened project or an uploaded image should never replay a reveal.
export const newGenerationResults = new WeakSet<ImageElement>()

function materialize(task: Task, result: Record<string, any>): string[] {
  const b = board()
  const created: string[] = []
  const pendings = task.pendingIds.map((id) => b.get(id)).filter(Boolean) as BoardElement[]
  const now = Date.now()

  const slotFor = (i: number, kind: 'image' | 'video' | 'text', ratio: number) => {
    const p = pendings[i]
    if (p) return { x: p.x, y: p.y, w: p.w, h: p.h, replaceId: p.id }
    const size = kind === 'text' ? sizeForRatio(1, 'text') : sizeForRatio(ratio, kind)
    const last = b.get(created[created.length - 1]) ?? pendings[pendings.length - 1]
    const [pos] = placeRow(board().elements, [size], { anchor: rectOf(last), origin: b.viewCenter })
    return { ...pos, ...size, replaceId: undefined as string | undefined }
  }

  const put = (el: BoardElement, replaceId?: string) => {
    if (replaceId) board().replaceElement(replaceId, [el])
    else board().addElements([el])
    created.push(el.id)
  }

  if (result.kind === 'layers' && Array.isArray(result.layers)) {
    return materializeLayers(task, result, slotFor, now)
  }
  if (result.kind === 'document' && Array.isArray(result.items)) {
    return materializeDocument(task, result, now)
  }
  if (result.kind === 'plan') {
    // Copy planning alone creates no canvas elements before approval.
    const leftovers = task.pendingIds.filter((id) => b.get(id)?.kind === 'pending')
    if (leftovers.length) b.removeElements(leftovers)
    return []
  }

  if (result.kind === 'image') {
    const urls: string[] = (Array.isArray(result.images) && result.images.length ? result.images : [result.url]).filter(Boolean)
    const remotes: string[] = Array.isArray(result.remote_urls) ? result.remote_urls : []
    const op = (result.op ?? (task.toolName === 'edit_image' ? task.args.mode || 'edit' : 'generate')) as GenerationOp
    const meta = buildMeta(task, result, op, urls.length)
    if (result.transparent) meta.transparent = true
    const ratio = parseRatio(result.aspect_ratio) ?? 1
    const cands: any[] = Array.isArray(result.candidates) ? result.candidates : []
    // Storyboard shots and product screens share index and title fields for naming results.
    const shots: any[] = Array.isArray(result.shots) ? result.shots : Array.isArray(result.screens) ? result.screens : []
    const views: string[] = Array.isArray(result.views) ? result.views : []
    // Attach the talent ID to every view so the backend can group one person's references and load their identity description.
    if (result.op === 'talent' && result.talent_id) meta.op = 'talent'
    urls.forEach((u, i) => {
      const slot = slotFor(i, 'image', ratio)
      const c = cands[i]
      const shot = shots[i]
      const elMeta: GenerationMeta = c
        ? {
            ...meta,
            model: c.model || meta.model,
            qa: c.scored
              ? {
                  overall: Number(c.overall) || 0,
                  fidelity: Number(c.attribute_fidelity) || 0,
                  identity: Number(c.identity_preservation) || 0,
                  realism: Number(c.realism) || 0,
                  issues: Array.isArray(c.issues) ? c.issues : [],
                  round: Number(c.round) || 1,
                  best: i === (result.best_index ?? 0),
                }
              : undefined,
          }
        : meta
      const el: ImageElement = {
        id: b.newId(),
        kind: 'image',
        url: normalizeMediaUrl(u),
        remoteUrl: remotes[i] || (/^https:\/\//.test(u) ? u : undefined),
        x: slot.x,
        y: slot.y,
        w: slot.w,
        h: slot.h,
        label: board().nextLabel('image'),
        name: shot?.title ? `${shot.index ?? i + 1}. ${shot.title}` : undefined,
        meta: shot?.motion
          ? { ...elMeta, shot: { index: Number(shot.index) || i + 1, title: String(shot.title ?? ''), motion: String(shot.motion), duration: Number(shot.duration) || undefined } }
          : result.op === 'talent' && result.talent_id
            ? { ...elMeta, talent: { id: String(result.talent_id), view: views[i], group: String(result.group ?? `talent:${result.talent_id}`) } }
            : elMeta,
        createdAt: now,
      }
      newGenerationResults.add(el)
      put(el, slot.replaceId)
    })
    if (urls[0] && result.op !== 'talent') board().setCover(normalizeMediaUrl(urls[0]))
  } else if (result.kind === 'video' && result.url) {
    const op = (result.op ?? task.args.op ?? 'video') as GenerationOp
    const slot = slotFor(0, 'video', parseRatio(result.aspect_ratio) ?? 16 / 9)
    const el: VideoElement = {
      id: b.newId(),
      kind: 'video',
      url: normalizeMediaUrl(result.url),
      remoteUrl: result.remote_url || undefined,
      posterUrl: result.poster_url ? normalizeMediaUrl(result.poster_url) : undefined,
      duration: result.duration,
      x: slot.x,
      y: slot.y,
      w: slot.w,
      h: slot.h,
      label: board().nextLabel('video'),
      meta: buildMeta(task, result, op, 1),
      createdAt: now,
    }
    put(el, slot.replaceId)
  } else if (result.kind === 'text' && typeof result.text === 'string' && result.op !== 'enhance') {
    const slot = slotFor(0, 'text', 1)
    const el: TextElement = {
      id: b.newId(),
      kind: 'text',
      text: result.text,
      title: result.title || (result.op === 'analyze' ? '图像解析' : '文案'),
      tone: 'card',
      x: slot.x,
      y: slot.y,
      w: slot.w,
      h: Math.max(slot.h, 220),
      label: board().nextLabel('text'),
      meta: buildMeta(task, result, (result.op ?? 'text') as GenerationOp, 1),
      createdAt: now,
    }
    put(el, slot.replaceId)
  }

  // Remove extra placeholders when fewer results arrive than expected.
  const leftovers = task.pendingIds.filter((id) => board().get(id)?.kind === 'pending')
  if (leftovers.length) board().removeElements(leftovers)
  task.createdIds.push(...created)
  if (created.length) {
    focusRun(task.msgId)
    board().saveSoon()
  }
  return created
}

const LAYER_FONTS: Record<string, TextFont> = { sans: 'sans', serif: 'serif', script: 'kai', display: 'display', mono: 'mono' }

/**
 * Create a matching artboard next to the source. Position background, transparent subject and editable
 * text from their relative coordinates. Keep only image layers in the node outputs so the uppermost
 * subject feeds downstream steps.
 */
/**
 * Map compose_document to one 16:9 artboard per slide or one portrait artboard per document section. Use
 * editable text, place illustrations by layout and allow direct PPTX or Word export.
 */
function materializeDocument(task: Task, result: Record<string, any>, now: number): string[] {
  const b = board()
  const slides = result.format !== 'doc'
  const items: any[] = result.items
  const palette: string[] = Array.isArray(result.theme?.palette) ? result.theme.palette.filter((c: any) => /^#[0-9a-f]{6}$/i.test(c)) : []
  const lightest = palette.slice().sort((a, c) => lum(c) - lum(a))[0]
  const darkest = palette.slice().sort((a, c) => lum(a) - lum(c))[0]
  const bg = lightest && lum(lightest) > 0.82 ? lightest : '#FFFFFF'
  const ink = darkest && lum(darkest) < 0.25 ? darkest : '#121212'
  const accent = palette.find((c) => lum(c) > 0.25 && lum(c) < 0.75) ?? ink
  const W = slides ? 1280 : 900
  const meta = buildMeta(task, result, 'text', items.length)
  const leftovers = task.pendingIds.filter((id) => b.get(id)?.kind === 'pending')
  if (leftovers.length) b.removeElements(leftovers)
  const anchor = b.get(task.anchorId ?? '')
  const origin = anchor ? { x: anchor.x + anchor.w + 160, y: anchor.y } : b.viewCenter
  const cols = slides ? 2 : 3
  const gap = 120
  const all: BoardElement[] = []
  const frames: FrameElement[] = []
  const style = (p: Partial<TextStyle>): TextStyle => ({ font: 'sans', fontSize: 28, fontWeight: 400, color: ink, align: 'left', lineHeight: 1.35, letterSpacing: 0, ...p })
  const text = (t: string, x: number, y: number, w: number, h: number, st: Partial<TextStyle>, name: string): TextElement => ({
    id: b.newId(), kind: 'text', tone: 'plain', text: t, style: style(st), x, y, w, h, label: b.nextLabel('text'), name, meta: { ...meta }, createdAt: now,
  })
  const image = (it: any, x: number, y: number, w: number, h: number): ImageElement => ({
    id: b.newId(), kind: 'image', url: normalizeMediaUrl(it.image_url), naturalW: Number(it.image_width) || undefined, naturalH: Number(it.image_height) || undefined,
    x, y, w, h, label: b.nextLabel('image'), name: '配图', meta: { ...meta, op: 'generate' }, createdAt: now,
  })
  let rowY = origin.y
  let rowH = 0
  items.forEach((it, i) => {
    const col = i % cols
    if (col === 0 && i > 0) { rowY += rowH + gap; rowH = 0 }
    const x0 = Math.round(origin.x + col * (W + gap))
    const bullets: string[] = Array.isArray(it.bullets) ? it.bullets.filter(Boolean) : []
    const els: BoardElement[] = []
    let H = 720
    if (slides) {
      const layout = String(it.layout || 'title_bullets')
      const hasImg = !!it.image_url
      const pad = 80
      const bulletText = bullets.map((t) => `• ${t}`).join('\n')
      if (layout === 'cover' || layout === 'closing' || layout === 'quote') {
        if (hasImg) els.push(image(it, x0 + W / 2, rowY, W / 2, H))
        const tw = hasImg ? W / 2 - pad * 1.5 : W - pad * 2
        els.push(text(it.title || '', x0 + pad, rowY + (layout === 'cover' ? 220 : 260), tw, 160, { fontSize: layout === 'quote' ? 48 : 64, fontWeight: 700, align: hasImg ? 'left' : 'center' }, '标题'))
        if (it.subtitle) els.push(text(it.subtitle, x0 + pad, rowY + 400, tw, 90, { fontSize: 28, color: accent, align: hasImg ? 'left' : 'center' }, '副标题'))
      } else if (layout === 'full_image' && hasImg) {
        els.push(image(it, x0, rowY, W, H))
        els.push(text(it.title || '', x0 + pad, rowY + H - 200, W - pad * 2, 120, { fontSize: 52, fontWeight: 700, color: '#FFFFFF', shadow: true }, '标题'))
      } else if ((layout === 'image_left' || layout === 'image_right') && hasImg) {
        const left = layout === 'image_left'
        els.push(image(it, left ? x0 : x0 + W / 2, rowY, W / 2, H))
        const tx = left ? x0 + W / 2 + pad / 1.5 : x0 + pad
        els.push(text(it.title || '', tx, rowY + 110, W / 2 - pad * 1.6, 110, { fontSize: 44, fontWeight: 700 }, '标题'))
        if (bulletText) els.push(text(bulletText, tx, rowY + 250, W / 2 - pad * 1.6, 380, { fontSize: 26, lineHeight: 1.6 }, '要点'))
      } else {
        els.push(text(it.title || '', x0 + pad, rowY + 90, W - pad * 2, 100, { fontSize: 48, fontWeight: 700 }, '标题'))
        if (bulletText) els.push(text(bulletText, x0 + pad, rowY + 230, hasImg ? W * 0.55 - pad : W - pad * 2, 400, { fontSize: 28, lineHeight: 1.6 }, '要点'))
        if (hasImg) els.push(image(it, x0 + W * 0.58, rowY + 200, W * 0.42 - pad, (W * 0.42 - pad) * 0.75))
      }
    } else {
      // Place the section heading, illustration, paragraphs and bullets in order and estimate height from text length.
      let y = rowY + 70
      const pad = 70
      const tw = W - pad * 2
      els.push(text(it.heading || it.title || '', x0 + pad, y, tw, 70, { fontSize: 40, fontWeight: 700 }, '标题'))
      y += 100
      if (it.image_url) {
        const ih = Math.round(tw * ((Number(it.image_height) || 9) / (Number(it.image_width) || 16)))
        els.push(image(it, x0 + pad, y, tw, ih))
        y += ih + 40
      }
      const paras: string[] = Array.isArray(it.paragraphs) ? it.paragraphs.filter(Boolean) : []
      for (const para of paras) {
        const h = Math.max(36, Math.ceil(para.length / 34) * 36)
        els.push(text(para, x0 + pad, y, tw, h, { fontSize: 22, lineHeight: 1.6 }, '正文'))
        y += h + 24
      }
      if (bullets.length) {
        const h = bullets.length * 40
        els.push(text(bullets.map((t) => `• ${t}`).join('\n'), x0 + pad, y, tw, h, { fontSize: 22, lineHeight: 1.7 }, '要点'))
        y += h + 24
      }
      H = Math.max(600, y - rowY + 50)
    }
    const frame: FrameElement = {
      id: b.newId(), kind: 'frame', title: slides ? `第 ${i + 1} 页 · ${it.title || ''}`.trim() : `${i + 1}. ${it.heading || it.title || ''}`,
      x: x0, y: rowY, w: W, h: H, fill: bg, createdAt: now,
    }
    rowH = Math.max(rowH, H)
    frames.push(frame)
    all.push(...els)
  })
  b.addElements(frames)
  b.addElements(all, { history: false })
  task.createdIds.push(...frames.map((f) => f.id), ...all.map((e) => e.id))
  focusRun(task.msgId)
  b.saveSoon()
  return all.filter((e) => e.kind === 'image').map((e) => e.id)
}

function lum(hex: string) {
  const v = parseInt(hex.slice(1), 16)
  return (0.2126 * ((v >> 16) & 255) + 0.7152 * ((v >> 8) & 255) + 0.0722 * (v & 255)) / 255
}

function materializeLayers(
  task: Task,
  result: Record<string, any>,
  slotFor: (i: number, kind: 'image' | 'video' | 'text', ratio: number) => { x: number; y: number; w: number; h: number; replaceId?: string },
  now: number,
): string[] {
  const b = board()
  const srcEl = b.get(result.source_id) ?? elementByRef(task.args.image)
  const ratio = result.source_w > 0 && result.source_h > 0 ? result.source_w / result.source_h : elementRatio(srcEl) ?? 1
  const slot = slotFor(0, 'image', ratio)
  const W = slot.w
  const H = Math.round(W / ratio)
  const meta = buildMeta(task, result, 'split', 1)
  const frame: FrameElement = {
    id: b.newId(),
    kind: 'frame',
    title: `${srcEl?.label ?? '图片'} · 分层`,
    x: slot.x,
    y: slot.y,
    w: W,
    h: H,
    createdAt: now,
  }
  const rect = (box: number[]) => ({
    x: Math.round(slot.x + box[0] * W),
    y: Math.round(slot.y + box[1] * H),
    w: Math.max(8, Math.round((box[2] - box[0]) * W)),
    h: Math.max(8, Math.round((box[3] - box[1]) * H)),
  })
  const images: ImageElement[] = []
  const texts: TextElement[] = []
  for (const layer of result.layers as any[]) {
    const box = Array.isArray(layer.box) && layer.box.length === 4 ? layer.box.map(Number) : [0, 0, 1, 1]
    const r = rect(box)
    if (layer.kind === 'image' && layer.url) {
      const subject = layer.role === 'subject'
      images.push({
        id: b.newId(),
        kind: 'image',
        url: normalizeMediaUrl(layer.url),
        naturalW: Number(layer.w) || undefined,
        naturalH: Number(layer.h) || undefined,
        ...r,
        label: b.nextLabel('image'),
        name: subject ? '主体' : '背景',
        meta: { ...meta, transparent: subject },
        createdAt: now,
      })
    } else if (layer.kind === 'text' && typeof layer.text === 'string') {
      const lines = Math.max(1, layer.text.split('\n').length)
      const lineHeight = 1.15
      const fontSize = Math.max(8, Math.round(r.h / lines / lineHeight))
      // Allow extra width around tightly detected glyphs to avoid unintended wrapping with the editor font.
      const extra = Math.round(r.w * 0.12) + 8
      const align = layer.align === 'center' || layer.align === 'right' ? layer.align : 'left'
      // Keep the widened box inside the artboard even for titles close to the edge.
      const tw = Math.min(W, r.w + extra)
      const tx = Math.min(Math.max(slot.x, align === 'center' ? r.x - (tw - r.w) / 2 : align === 'right' ? r.x - (tw - r.w) : r.x), slot.x + W - tw)
      texts.push({
        id: b.newId(),
        kind: 'text',
        tone: 'plain',
        text: layer.text,
        style: {
          font: LAYER_FONTS[layer.font] ?? 'sans',
          fontSize,
          fontWeight: layer.weight === 'bold' ? 700 : 400,
          color: /^#[0-9a-f]{6}$/i.test(layer.color) ? layer.color : '#FFFFFF',
          align,
          lineHeight,
          letterSpacing: 0,
        },
        x: Math.round(tx),
        y: r.y,
        w: Math.round(tw),
        h: r.h,
        label: b.nextLabel('text'),
        meta: { ...meta },
        createdAt: now,
      })
    }
  }
  const ordered = [...images.filter(i => i.name === '背景'), ...images.filter(i => i.name !== '背景'), ...texts]
  frame.memberIds = ordered.map(el => el.id)
  frame.layerStack = true
  frame.pixelSize = { w: Number(result.source_w), h: Number(result.source_h) }
  // The frame and its members are a single undo/redo operation.
  if (slot.replaceId) b.replaceElement(slot.replaceId, [frame, ...ordered])
  else b.addElements([frame, ...ordered])
  const leftovers = task.pendingIds.filter((id) => b.get(id)?.kind === 'pending')
  if (leftovers.length) b.removeElements(leftovers)
  task.createdIds.push(frame.id, ...ordered.map((e) => e.id))
  focusRun(task.msgId)
  b.saveSoon()
  return images.map((i) => i.id)
}

/** Write scores to candidate images, display them at the top right and highlight the best candidate. */
function applyScores(result: Record<string, any>) {
  // Attach a single-image quality score to the inspected image.
  if (result.op === 'qa' && Array.isArray(result.source_ids)) {
    const el = board().get(result.source_ids[0])
    if (el?.kind === 'image') {
      board().updateElement(el.id, {
        meta: {
          ...(el.meta ?? { op: 'upload', createdAt: el.createdAt }),
          qa: {
            overall: Number(result.overall) || 0,
            fidelity: Number(result.product) || 0,
            identity: Number(result.identity) || 0,
            realism: Number(result.realism) || 0,
            issues: Array.isArray(result.issues) ? result.issues : [],
            round: 1,
            best: !!result.pass,
          },
        },
      } as Partial<BoardElement>)
    }
    return
  }
  const scores: any[] = Array.isArray(result.scores) ? result.scores : []
  const patches: Record<string, Partial<BoardElement>> = {}
  for (const sc of scores) {
    const el = board().get(sc.id)
    if (el?.kind !== 'image') continue
    patches[el.id] = {
      meta: {
        ...(el.meta ?? { op: 'upload', createdAt: el.createdAt }),
        qa: {
          overall: Number(sc.overall) || 0,
          fidelity: Number(sc.fidelity) || 0,
          identity: Number(sc.identity) || 0,
          realism: Number(sc.realism) || 0,
          issues: Array.isArray(sc.issues) ? sc.issues : [],
          round: 1,
          best: sc.id === result.best_id,
        },
      },
    } as Partial<BoardElement>
  }
  // If all candidates came from one node, select its highest-scoring output for downstream use.
  if (scores.length > 1 && typeof result.best_id === 'string') {
    for (const el of board().elements) {
      if (el.kind === 'op' && el.outputIds.includes(result.best_id) && !patches[el.id]) patches[el.id] = { pick: result.best_id } as Partial<BoardElement>
    }
  }
  if (Object.keys(patches).length) {
    board().updateMany(patches)
    board().saveSoon()
  }
}

/**
 * Refresh transfer caches in batches and chains. Discard everything for a new reference or only the
 * preservation notes for a new target.
 */
function transferRunArgs(args: Record<string, any>): Record<string, any> {
  const a = { ...args }
  if (a.cache_ref && a.cache_ref !== a.reference) {
    for (const k of TRANSFER_CACHE_KEYS) delete a[k]
  } else if (a.cache_target && a.cache_target !== a.target) {
    delete a.preserve_spec
  }
  delete a.cache_ref
  delete a.cache_target
  return a
}

/** Group nodes by dependency level so peers can run concurrently. */
function opLevels(ids: string[]): string[][] {
  const set = new Set(ids)
  const deps = new Map(ids.map((id) => {
    const op = board().get(id)
    return [id, op?.kind === 'op' ? upstreamOpIds(op, (x) => board().get(x)).filter((u) => set.has(u)) : []]
  }))
  const levels: string[][] = []
  const done = new Set<string>()
  while (done.size < ids.length) {
    const level = ids.filter((id) => !done.has(id) && deps.get(id)!.every((d) => done.has(d)))
    if (!level.length) {
      levels.push(ids.filter((id) => !done.has(id)))
      break
    }
    level.forEach((id) => done.add(id))
    levels.push(level)
  }
  return levels
}

function failPending(task: Task, error: string) {
  for (const id of task.pendingIds) {
    const el = board().get(id)
    if (el?.kind === 'pending') board().updateElement(id, { status: 'error', error, progress: 0, statusText: undefined } as Partial<PendingElement>)
  }
}

// ───────────────────────── request payloads ─────────────────────────

function refPayload(id: string) {
  const el = board().get(id)
  if (!el || el.kind === 'film' || el.kind === 'pending' || el.kind === 'frame' || el.kind === 'op') return null
  const role = useStudioStore.getState().roles[id] ?? ''
  if (el.kind === 'text') {
    return { id: el.id, label: el.label ?? '', kind: 'text', url: '', text: el.text.slice(0, 4000), role }
  }
  return {
    id: el.id,
    label: el.label ?? '',
    kind: el.kind,
    url: el.url,
    remote_url: el.remoteUrl ?? '',
    role: role || (el.meta?.talent ? 'character' : ''),
    text: el.meta?.prompt?.slice(0, 600) ?? '',
    width: el.naturalW ?? Math.round(el.w),
    height: el.naturalH ?? Math.round(el.h),
    ...(el.meta?.talent ? { talent_id: el.meta.talent.id, group: el.meta.talent.group, view: el.meta.talent.view } : {}),
  }
}

/** Embed references as inline mentions in the composer. */
export const REF_TOKEN_RE = /@((?:图|视频|文本)\d+)/g

function referable(el: BoardElement | undefined): el is ImageElement | VideoElement | TextElement {
  return !!el && (el.kind === 'image' || el.kind === 'video' || el.kind === 'text')
}

/** Referenced element IDs in order of appearance. */
export function draftRefIds(draft: string): string[] {
  const els = board().elements
  const out: string[] = []
  for (const m of draft.matchAll(REF_TOKEN_RE)) {
    const el = els.find((e) => e.label === m[1])
    if (referable(el) && !out.includes(el.id)) out.push(el.id)
  }
  return out
}

/** Build context from inline mentions followed by selected media and text, preserving mention order. */
export function contextElementIds(draft = useStudioStore.getState().draft): string[] {
  const { selectedIds } = board()
  const out = draftRefIds(draft)
  for (const id of selectedIds) if (referable(board().get(id)) && !out.includes(id)) out.push(id)
  return out
}

function toChatRef(id: string): ChatRef | null {
  const el = board().get(id)
  if (!el || (el.kind !== 'image' && el.kind !== 'video' && el.kind !== 'text')) return null
  return {
    id,
    label: el.label ?? '',
    kind: el.kind,
    thumb: el.kind === 'image' ? el.url : el.kind === 'video' ? el.posterUrl : undefined,
    role: useStudioStore.getState().roles[id] || undefined,
  }
}

function prefsPayload(mode: StudioMode) {
  const p = useStudioStore.getState().prefs
  const isVideo = mode === 'video'
  return {
    agent_model: p.agentModel,
    text_model: p.textModel,
    vision_model: p.visionModel,
    image_model: p.imageModels[0] ?? '',
    video_model: p.videoModels[0] ?? '',
    models: mode === 'image' ? p.imageModels : isVideo ? p.videoModels : [],
    aspect_ratio: isVideo ? p.videoAspect : p.aspectRatio,
    resolution: isVideo ? p.videoResolution : p.resolution,
    count: p.count,
    duration: p.duration,
    generate_audio: p.generateAudio,
    enhance_prompt: p.enhancePrompt,
    video_aspect_ratio: p.videoAspect,
    video_resolution: p.videoResolution,
    video_camera: p.videoCamera === 'auto' ? '' : p.videoCamera,
    video_motion: p.videoMotion === 'auto' ? '' : p.videoMotion,
  }
}

function historyPayload(messages: StudioMessage[]) {
  return messages.slice(-12).map((m) => {
    if (m.role === 'user') {
      const extra = (m.refs ?? []).filter((r) => !(m.text ?? '').includes(`@${r.label}`))
      const refs = extra.length ? `[附带参考 ${extra.map((r) => `@${r.label}`).join(' ')}] ` : ''
      return { role: 'user', content: `${refs}${m.text ?? ''}`.trim() || '（继续）' }
    }
    const lines: string[] = []
    for (const p of m.parts) {
      if (p.type === 'text' && p.text.trim()) lines.push(p.text.trim())
      if (p.type === 'tool') {
        if (p.status === 'success') {
          const labels = p.elementIds.map((id) => board().get(id)?.label).filter(Boolean)
          lines.push(`（${p.title}完成${labels.length ? `，画布新增 ${labels.map((l) => `@${l}`).join(' ')}` : ''}）`)
        } else if (p.status === 'error') {
          lines.push(`（${p.title}失败：${p.error ?? ''}）`)
        }
      }
    }
    return { role: 'assistant', content: lines.join('\n') || '已完成。' }
  })
}

function serializeMessages(messages: StudioMessage[]): unknown[] {
  return messages.slice(-60).map((m) => ({
    ...m,
    parts: m.parts
      .filter((p) => p.type !== 'status')
      .map((p) => {
        if (p.type !== 'tool') return p
        const r = p.result
        const op = board().get(p.opId)
        const interrupted = p.status === 'running' && !(op?.kind === 'op' && op.nodeJob?.calls.some(c => c.id === p.id))
        return {
          ...p,
          status: interrupted ? 'error' : p.status,
          error: interrupted ? '对话已中断' : p.error,
          result: r
            ? {
                kind: r.kind,
                labels: r.labels,
                text_label: r.text_label,
                op: r.op,
                model: r.model,
                cost_usd: r.cost_usd,
                summary: typeof r.summary === 'string' ? r.summary : undefined,
                text: typeof r.text === 'string' ? r.text.slice(0, 4000) : undefined,
                // Keep transfer analysis and per-image scores available after reopening the canvas.
                ...(r.op === 'transfer'
                  ? {
                      candidates: r.candidates,
                      best_index: r.best_index,
                      rounds: r.rounds,
                      batch: r.batch,
                      qa: r.qa,
                      reference_crop_url: r.reference_crop_url,
                      analysis: r.analysis ? { summary_zh: r.analysis.summary_zh } : undefined,
                    }
                  : {}),
              }
            : r,
        }
      }),
  }))
}

// ───────────────────────── store ─────────────────────────

interface LaunchRequest {
  home?: { imported?: import('@/lib/boardUpload').LinkImport; talentIds: string[] }
  draftOnly?: boolean
  projectId?: string
  prompt: string
  mode: StudioMode
  skillIds?: string[]
  prefsPatch?: Partial<StudioPrefs>
}

interface StudioState {
  mode: StudioMode
  controlMode: 'auto' | 'confirm'
  prefs: StudioPrefs
  messages: StudioMessage[]
  liveTurns: string[]
  streaming: boolean
  runningTools: number
  draft: string
  roles: Record<string, RefRole>
  launch: LaunchRequest | null

  setMode: (m: StudioMode) => void
  setControlMode: (m: 'auto' | 'confirm') => void
  setPrefs: (patch: Partial<StudioPrefs>) => void
  setDraft: (t: string) => void
  /** Insert an element into the composer as a mention. */
  pin: (ids: string[]) => void
  /** Remove a reference from the composer. */
  unpin: (id: string) => void
  setRole: (id: string, role: RefRole) => void
  queueLaunch: (req: LaunchRequest) => void
  consumeLaunch: () => LaunchRequest | null
  hydrate: (chat: unknown[] | null) => void
  clear: () => void

  send: (text?: string) => Promise<void>
  runTool: (toolName: string, args: Record<string, any>, opts: { summary: string; anchorId?: string; refIds?: string[]; onCreated?: (ids: string[]) => void }) => Promise<void>
  replanSkill: (msgId: string) => Promise<void>
  retry: (msgId: string, partId: string, textModel?: string) => Promise<void>
  /** Rerun this step with the current node parameters and connections. */
  /** Run prerequisites if necessary, then run the node once per batch input and report success. */
  startCanvasRun: (id: string, check: () => void) => Promise<{ finished: Promise<boolean> }>
  runOp: (opId: string, opts?: { visiting?: Set<string>; group?: RunGroup }) => Promise<boolean>
  /** Compare two to four models on one node. Place outputs to its right and let the user choose a result. */
  compareModels: (opId: string, models: string[]) => Promise<boolean>
  /** Continue through all downstream nodes in dependency order. */
  runDownstream: (opId: string) => Promise<void>
  /** Execute a recipe or selected nodes in dependency order. */
  runOps: (ids: string[]) => Promise<void>
  approve: (msgId: string, partId: string, args: Record<string, any>) => Promise<void>
  reject: (msgId: string, partId: string) => void
  detach: () => void
  stop: () => void
}

export const useStudioStore = create<StudioState>((set, get) => {
  function patchMessage(msgId: string, fn: (m: StudioMessage) => StudioMessage) {
    set((s) => ({ messages: s.messages.map((m) => (m.id === msgId ? fn(m) : m)) }))
  }

  function patchPart(msgId: string, partId: string, fn: (p: StudioPart) => StudioPart) {
    patchMessage(msgId, (m) => ({ ...m, parts: m.parts.map((p) => (p.id === partId ? fn(p) : p)) }))
  }

  function persistChat() {
    board().setChat(serializeMessages(get().messages))
    board().saveSoon()
  }

  function onEvent(msgId: string, ev: AGUIEvent, anchorId?: string) {
    switch (ev.type) {
      case 'REASONING_START':
        patchMessage(msgId, (m) => ({ ...m, parts: [...m.parts, { type: 'status', id: ev.messageId + '_r', text: '', done: false }] }))
        break
      case 'REASONING_CONTENT':
        patchMessage(msgId, (m) => {
          const id = ev.messageId + '_r'
          const has = m.parts.some((p) => p.id === id)
          const parts: StudioPart[] = has
            ? m.parts.map((p) => (p.id === id && p.type === 'status' ? { ...p, text: p.text + ev.delta } : p))
            : [...m.parts, { type: 'status', id, text: ev.delta, done: false }]
          return { ...m, parts }
        })
        break
      case 'REASONING_END':
        patchPart(msgId, ev.messageId + '_r', (p) => (p.type === 'status' ? { ...p, done: true } : p))
        break
      case 'TEXT_MESSAGE_START':
        patchMessage(msgId, (m) => (m.parts.some((p) => p.id === ev.messageId && p.type === 'text')
          ? m
          : { ...m, parts: [...m.parts, { type: 'text', id: ev.messageId, text: '', done: false }] }))
        break
      case 'TEXT_MESSAGE_CONTENT':
        patchMessage(msgId, (m) => {
          const has = m.parts.some((p) => p.id === ev.messageId && p.type === 'text')
          const parts: StudioPart[] = has
            ? m.parts.map((p) => (p.id === ev.messageId && p.type === 'text' ? { ...p, text: p.text + ev.delta } : p))
            : [...m.parts, { type: 'text', id: ev.messageId, text: ev.delta, done: false }]
          return { ...m, parts }
        })
        break
      case 'TEXT_MESSAGE_END':
        patchPart(msgId, ev.messageId, (p) => (p.type === 'text' ? { ...p, done: true } : p))
        break
      case 'TOOL_CALL_START': {
        if (SILENT_TOOLS.has(ev.toolName)) break
        const runOpId = opRuns.get(ev.toolCallId)
        const runOpEl = runOpId ? board().get(runOpId) : undefined
        tasks.set(ev.toolCallId, { toolCallId: ev.toolCallId, msgId, toolName: ev.toolName, args: {}, pendingIds: [], createdIds: [], sourceIds: [], anchorId, opId: runOpId })
        opRuns.delete(ev.toolCallId)
        patchMessage(msgId, (m) => (m.parts.some((p) => p.id === ev.toolCallId)
          ? m
          : {
              ...m,
              parts: [...m.parts, {
                type: 'tool',
                id: ev.toolCallId,
                toolName: ev.toolName,
                // Prefer custom node names to distinguish result cards within a workflow.
                title: (runOpEl?.kind === 'op' && runOpEl.name) || (TOOL_TITLES[ev.toolName] ?? ev.title ?? ev.toolName),
                args: {},
                status: 'running',
                progress: 0,
                statusText: '准备中…',
                elementIds: [],
              }],
            }))
        break
      }
      case 'TOOL_CALL_ARGS': {
        const task = tasks.get(ev.toolCallId)
        if (!task) break
        let args: Record<string, any> = {}
        try {
          args = JSON.parse(ev.delta)
        } catch {
          break
        }
        // Generated references are scoped to this assistant turn, not the whole board.
        const aliases = new Map<string, string>()
        for (const part of get().messages.find(m => m.id === msgId)?.parts ?? []) {
          if (part.type !== 'tool' || !part.result) continue
          const labels = part.result.labels
          if (Array.isArray(labels)) labels.forEach((label, i) => {
            if (part.elementIds[i]) aliases.set(label, part.elementIds[i])
          })
        }
        const resolve = (v: unknown) => typeof v === 'string' ? aliases.get(v.replace(/^@/, '')) ?? v : v
        for (const port of OP_BY_TOOL[task.toolName]?.inputs ?? []) {
          const value = args[port.argKey]
          if (value != null) args[port.argKey] = Array.isArray(value) ? value.map(resolve) : resolve(value)
        }
        if (typeof args.prompt === 'string' && aliases.has(args.prompt.replace(/^@/, '')) &&
          board().get(String(resolve(args.prompt)))?.kind === 'text') {
          args.prompt_in = resolve(args.prompt)
          args.prompt = ''
        }
        task.args = args
        let title: string | undefined
        if (task.toolName === 'edit_image') title = editTaskTitle(args)
        if (task.toolName === 'generate_video' && args.op === 'extend') title = '视频延长'
        if (OP_BY_TOOL[task.toolName]) ensureOp(task)
        patchPart(msgId, ev.toolCallId, (p) => (p.type === 'tool' ? { ...p, args, opId: task.opId, title: title ?? p.title } : p))
        if (MEDIA_TOOLS.has(task.toolName) && task.pendingIds.length === 0) createPending(task)
        break
      }
      case 'TOOL_CALL_PROGRESS': {
        const task = tasks.get(ev.toolCallId)
        if (task?.done) break
        const { text: statusText, percent: pct = 0 } = toolProgress(ev.statusText, ev.percent)
        patchPart(msgId, ev.toolCallId, (p) => (p.type === 'tool'
          ? { ...p, statusText, progress: pct }
          : p))
        if (task) {
          if (task.opId) board().updateElement(task.opId, { statusText, progress: pct, status: 'running' }, { derived: true })
          for (const id of task.pendingIds) {
            const el = board().get(id)
            if (el?.kind === 'pending') {
              board().updateElement(id, { statusText, progress: pct } as Partial<PendingElement>)
            }
          }
        }
        break
      }
      case 'TOOL_CALL_RESULT': {
        const task = tasks.get(ev.toolCallId)
        if (!task) break
        task.done = true
        const batch = task.opId ? opBatches.get(task.opId) : undefined
        if (ev.error) {
          failPending(task, ev.error)
          if (batch) {
            batch.done++
            batch.failed++
            batch.errors.push(ev.error)
            patchOp(task, { statusText: `批量 ${batch.done}/${batch.total}`, progress: Math.round((batch.done / batch.total) * 100) })
          } else {
            patchOp(task, { status: 'error', error: ev.error, progress: 0, statusText: undefined })
          }
          patchPart(msgId, ev.toolCallId, (p) => (p.type === 'tool' ? { ...p, status: 'error', error: ev.error, errorCode: ev.errorCode, progress: 0, statusText: undefined } : p))
        } else {
          const result = ev.result ?? {}
          useBillingStore.getState().applyNote(result.credits)
          const ids = MEDIA_TOOLS.has(task.toolName) ? materialize(task, result) : []
          if (result.kind === 'qa') applyScores(result)
          const op = task.opId ? board().get(task.opId) : undefined
          if (op?.kind === 'op') {
            const cost = typeof result.cost_usd === 'number' ? result.cost_usd : 0
            // Save fresh transfer analysis and reference crops in the node for editing and reuse.
            const fresh = op.tool === 'reference_transfer' && result.analysis && !task.args.attribute_spec
            // Cache reusable tool outputs such as product descriptions and lock masks in the node to avoid repeated calls.
            const cache = result.cache && typeof result.cache === 'object'
              ? Object.fromEntries(Object.entries(result.cache as Record<string, any>).filter(([, v]) => v))
              : null
            // Parse the JSON copy plan into an editable object for per-section changes. The backend accepts both representations.
            if (cache && typeof cache.plan === 'string') {
              try { cache.plan = result.kind === 'plan' && result.plan && typeof result.plan === 'object' ? result.plan : JSON.parse(cache.plan) } catch { /* Keep the original string. */ }
            }
            const patch: Partial<OpElement> = {
              ...(cache && Object.keys(cache).length ? { args: { ...op.args, ...cache } } : {}),
              outputIds: [...op.outputIds.filter((id) => board().get(id)), ...ids],
              lastRun: [...(op.lastRun ?? []), ...ids],
              ...(SECONDARY_TEXT.has(op.tool) ? { outputText: typeof result.text === 'string' ? result.text : undefined } : {}),
              ...(op.tool === 'analyze_video' ? { outputText: typeof result.video_prompt === 'string' ? result.video_prompt : undefined } : {}),
              summary: typeof result.summary === 'string' ? result.summary : result.analysis?.summary_zh,
              ...(fresh
                ? {
                    args: {
                      ...op.args,
                      attribute_spec: result.analysis.attribute_spec || op.args.attribute_spec || '',
                      preserve_spec: result.analysis.preserve_spec || '',
                      ignore: result.analysis.ignore || '',
                      reference_crop_url: result.reference_crop_url || '',
                      cache_ref: elementByRef(task.args.reference)?.id ?? '',
                      cache_target: elementByRef(task.args.target ?? task.args.image)?.id ?? '',
                    },
                  }
                : {}),
            }
            if (result.kind === 'plan') {
              // The plan is now in args.plan. Wait for edits and approval before rendering images.
              Object.assign(patch, { status: 'idle', awaiting: true, error: undefined, progress: 0, statusText: '文案已生成，确认后出图', costUsd: cost || undefined })
              board().updateElement(op.id, patch as Partial<BoardElement>)
            } else if (batch) {
              batch.done++
              Object.assign(patch, {
                statusText: `批量 ${batch.done}/${batch.total}`,
                progress: Math.round((batch.done / batch.total) * 100),
                costUsd: (op.costUsd ?? 0) + cost,
              })
            } else {
              Object.assign(patch, { status: 'success', awaiting: undefined, error: undefined, statusText: undefined, progress: 100, costUsd: cost || undefined })
            }
            if (result.kind !== 'plan') {
              board().updateElement(op.id, patch as Partial<BoardElement>)
              const next = board().get(op.id)
              if (!batch && next?.kind === 'op') board().updateElement(op.id, { runSig: opSignature(next, (x) => board().get(x)) } as Partial<BoardElement>)
            }
          }
          patchPart(msgId, ev.toolCallId, (p) => (p.type === 'tool'
            ? { ...p, status: 'success', result, progress: 100, elementIds: ids, statusText: undefined,
                savedMedia: ids.map((id) => board().get(id)).filter((el): el is ImageElement | VideoElement =>
                  !!el && (el.kind === 'image' || el.kind === 'video') && !/^(blob|data):/.test(el.url)),
               }
            : p))
        }
        break
      }
      case 'CUSTOM':
        // On insufficient credits in enforce mode, refresh the header balance. The card already reports the error.
        if (ev.name === 'credits') void useBillingStore.getState().loadSummary().catch(() => {})
        if (ev.name === 'skills' && ev.value && Array.isArray(ev.value.items)) {
          const skills: ActivatedSkill[] = ev.value.items
            .filter((x: any) => x && typeof x.name === 'string')
            .map((x: any) => ({
              id: String(x.id ?? ''),
              slug: String(x.slug ?? ''),
              name: String(x.name ?? ''),
              scope: x.scope === 'system' ? 'system' : 'user',
              reason: x.reason,
            }))
          patchMessage(msgId, (m) => ({ ...m, skills }))
        }
        if (ev.name === 'plan' && ev.value && Array.isArray(ev.value.steps)) {
          const steps: PlanStep[] = ev.value.steps.map((s: any, i: number) => ({
            id: String(s.id ?? `s${i + 1}`),
            title: String(s.title ?? ''),
            status: (['pending', 'running', 'done', 'error'].includes(s.status) ? s.status : 'pending') as PlanStep['status'],
          }))
          patchMessage(msgId, (m) => ({ ...m, plan: { title: ev.value.title, steps } }))
        }
        break
      case 'CONFIRMATION_REQUIRED':
        if (useWorkspacePrefs.getState().notices.confirmation) toast.message('有生成方案等待确认')
        patchMessage(msgId, (m) => ({
          ...m,
          parts: [...m.parts, {
            type: 'confirm',
            continuation: ev.continuation,
            id: ev.toolCallId,
            toolName: ev.toolName,
            title: TOOL_TITLES[ev.toolName] ?? ev.title,
            description: ev.description,
            args: ev.args ?? {},
            decision: 'pending',
          }],
        }))
        break
      case 'RUN_ERROR':
        patchMessage(msgId, (m) => ({
          ...m,
          parts: [...m.parts, { type: 'text', id: `err_${nanoid(5)}`, text: `⚠️ ${ev.message}`, done: true }],
        }))
        break
      default:
        break
    }
  }

  async function runStream(
    endpoint: '/agent/stream' | '/agent/tool/execute',
    body: Record<string, any>,
    msgId: string,
    opts: { main: boolean; anchorId?: string },
  ) {
    const session = board().session
    const ac = new AbortController()
    controllers.set(ac, msgId)
    set({ liveTurns: activeTurnIds() })
    if (opts.main) {
      mainController = ac
      set({ streaming: true })
    } else {
      set((s) => ({ runningTools: s.runningTools + 1 }))
    }
    // A batch message can have parallel streams. Finalize only the calls started by this stream.
    const calls = new Set<string>()
    try {
      await streamAGUI(endpoint, body, (ev) => {
        if (session !== board().session) return
        if (ev.type === 'TOOL_CALL_START') calls.add(ev.toolCallId)
        onEvent(msgId, ev, opts.anchorId)
      }, ac.signal)
    } catch (err: any) {
      if (session === board().session && err?.name !== 'AbortError') {
        onEvent(msgId, { type: 'RUN_ERROR', message: err?.message || '请求失败' })
      }
    } finally {
      const tracked = controllers.delete(ac)
      if (session !== board().session) return
      // Mark unfinished calls as failed at stream end so placeholders cannot spin indefinitely.
      for (const id of calls) {
        const task = tasks.get(id)
        if (!task || task.done) continue
        const stillPending = task.pendingIds.some((pid) => board().get(pid)?.kind === 'pending' && (board().get(pid) as PendingElement).status === 'running')
        const opStuck = task.opId && (board().get(task.opId) as OpElement | undefined)?.status === 'running'
        if (stillPending || opStuck) {
          const reason = ac.signal.aborted ? '已停止' : '连接中断，任务未返回结果'
          failPending(task, reason)
          // runOp sets the final status for the entire batch.
          if (!(task.opId && opBatches.has(task.opId))) patchOp(task, { status: 'error', error: reason, progress: 0, statusText: undefined })
          patchPart(msgId, id, (p) => (p.type === 'tool' && p.status === 'running' ? { ...p, status: 'error', error: reason, progress: 0, statusText: undefined } : p))
        }
      }
      // A stopped stream can settle after a new one has already started.
      if (tracked) {
        if (mainController === ac) mainController = null
        set(s => ({
          liveTurns: activeTurnIds(),
          streaming: mainController !== null,
          runningTools: opts.main ? s.runningTools : Math.max(0, s.runningTools - 1),
        }))
      }
      patchMessage(msgId, (m) => ({
        ...m,
        parts: m.parts.map((p) => (p.type === 'status' && !p.done ? { ...p, done: true } : p)),
      }))
      persistChat()
    }
  }

  const getEl = (id: string) => board().get(id)

  async function prepareRun(ids: string[], downstream = false, compareId?: string, initial?: RunOverrides) {
    const project = board().projectId
    const engine = useEngineStore.getState()
    if (!engine.loaded && !engine.loading) await engine.load()
    if (useEngineStore.getState().loading) {
      await new Promise<void>((done) => {
        const unsubscribe = useEngineStore.subscribe((s) => {
          if (!s.loading) { unsubscribe(); done() }
        })
      })
    }
    if (board().projectId !== project) return
    const { models, loaded } = useEngineStore.getState()
    const prefs = get().prefs
    const ops = plannedOps(board().elements, ids, downstream).map((op) => ({
      ...op, args: { ...op.args, ...initial?.get(op.id) },
    }))
    const defaults = { image: prefs.imageModels[0], text: prefs.textModel, vision: prefs.visionModel, video: prefs.videoModels[0] }
    const issues = modelIssues(ops, models, defaults, compareId)
    const overrides = new Map(initial)
    if (issues.length) {
      if (!loaded) {
        toast.error('无法核对模型目录，请检查连接后重试')
        return
      }
      const patch = await confirmModels(ops, issues)
      if (!patch || project !== board().projectId) return
      for (const [id, fields] of patch) overrides.set(id, { ...overrides.get(id), ...fields })
    }
    return { ...newRunGroup(), project, overrides }
  }

  async function runOpOnce(opId: string, visiting: Set<string>, group?: RunGroup, models?: string[]): Promise<boolean> {
    const session = board().session
    if (!group) group = await prepareRun([opId], false, models?.length ? opId : undefined)
    if (session !== board().session || !group || group.project !== board().projectId || visiting.has(opId)) return false
    visiting.add(opId)
    let op = board().get(opId)
    if (op?.kind !== 'op') return false
    const spec = opSpecFor(op)
    const fail = (error: string) => {
      board().updateElement(opId, { status: 'error', error, statusText: undefined, progress: 0 } as Partial<BoardElement>)
      return false
    }

    // 0. Stop if a required template asset is missing. For example, a try-on needs a garment in addition to other references.
    const app = formSpecs.get(op.args.market_app)
    if (app?.imageEdit && op.args.market_fields) {
      const issue = editFieldIssue(app, op.args.market_fields)
      if (issue) return fail(issue.message)
    }
    const unmet = unmetNeeds(op)
    if (unmet.length) return fail(`还没连接「${unmet.map((m) => m.label).join('、')}」：从画布上的图片右侧圆点拖线到这个节点标着“待连接”的端口`)

    // 1. Run missing, changed or empty prerequisites first. Share each upstream run across dependents.
    const ups = upstreamOpIds(op, getEl).filter((id) => {
      const u = board().get(id)
      return u?.kind === 'op' && (opInflight.has(id) || (u.status !== 'running' && needsRun(u, getEl)))
    })
    if (ups.length) {
      board().updateElement(opId, { status: 'running', error: undefined, statusText: `等待上游 ${ups.length} 个节点…`, progress: 3 } as Partial<BoardElement>)
      const res = await Promise.all(ups.map((id) => get().runOp(id, { visiting: new Set(visiting), group })))
      if (session !== board().session) return false
      const waiting = ups.map((id) => board().get(id)).find((u) => u?.kind === 'op' && u.awaiting) as OpElement | undefined
      if (waiting) {
        board().updateElement(opId, { status: 'idle', error: undefined, progress: 0, statusText: `等待「${opTitle(waiting)}」确认文案` } as Partial<BoardElement>)
        return false
      }
      if (res.some((ok) => !ok)) return fail('上游节点运行失败，修好上游后再运行')
      op = board().get(opId)
      if (op?.kind !== 'op') return false
    }

    // 2. Assemble and validate arguments, expanding batch ports into separate runs.
    if (group.project !== board().projectId) return false
    const replacement = group.overrides?.get(opId)
    let runs = buildOpRuns(replacement ? { ...op, args: { ...op.args, ...replacement } } : op, getEl)
    const first = runs[0]
    const invalid = runs.find(run => run.error)
    if (invalid?.error) return fail(invalid.error)
    // Use batch execution for model comparison to handle concurrency, counts and output order for one asset across all models.
    if (models?.length) {
      if (runs.length > 1) {
        toast.message('多模型对比只用一张素材：先把批量端口上的素材减到一张')
        return false
      }
      runs = models.map((m) => ({ ...first, args: { ...first.args, model: m }, batchId: `cmp:${m}` }))
    }
    const need: Record<string, string[]> = {
      edit_image: ['image'],
      reference_transfer: ['target', 'reference'],
      analyze_image: ['image'],
      analyze_video: ['video'],
      rank_candidates: ['candidates'],
      split_layers: ['image'],
      concat_video: ['clips'],
      transform_image: ['image'],
      key_mask: ['image'],
      mask_adjust: ['image'],
      mask_combine: ['mask_a', 'mask_b'],
      place_on_screen: ['image', 'mask'],
      shape_mask: ['image'],
      composite: ['base', 'overlay'],
      prompt_template: [],
      qa_check: ['image'],
      talent_pack: [],
      detail_page: [],
      compose_document: [],
      stitch_images: ['images'],
      fit_canvas: ['image'],
      slice_image: ['image'],
    }
    const missing = (need[op.tool] ?? []).filter((k) => first.args[k] == null || (Array.isArray(first.args[k]) && !first.args[k].length))
    if (missing.length) {
      const labels = spec?.inputs.filter((p) => missing.includes(p.argKey)).map((p) => p.label).join('、')
      toast.message(`请先把素材连到「${labels}」`)
      return fail(`缺少输入：${labels}`)
    }
    if (op.tool === 'generate_text' && ![first.args.instruction, first.args.prompt, first.args.source_text].some(v => String(v ?? '').trim())) {
      toast.message('请填写写作要求或连接素材文本')
      return fail('请填写写作要求或连接素材文本')
    }
    if ((op.tool === 'generate_image' || op.tool === 'generate_video') && !String(first.args.prompt ?? '').trim() && !first.refIds.length) {
      toast.message('请先填写描述或连接参考素材')
      return fail('请先填写描述或连接参考素材')
    }
    if (op.tool === 'talent_pack' && !first.args.talent_id) {
      toast.message('请先在节点里选择模特')
      return fail('请先选择模特')
    }
    if (op.tool === 'storyboard' && !String(first.args.brief ?? '').trim()) {
      toast.message('请先写一句短片创意')
      return fail('请先填写短片创意')
    }
    // Record the resolved asset on each upstream connection so it survives removal of the upstream node.
    const resolvedInputs = op.inputs.map((i) => {
      if (!i.fromOp) return i
      const port = spec?.inputs.find((p) => p.key === i.port)
      const up = board().get(i.fromOp)
      const id = up?.kind === 'op' && port && !port.allOutputs ? runs.flatMap((r) => r.refIds).find((x) => up.outputIds.includes(x)) : undefined
      return id ? { ...i, elementId: id } : i
    })

    if (op.tool === 'prompt_template') return runTemplateOp(opId, first, resolvedInputs, fail)
    if (spec?.local) return runLocalOp(opId, first, resolvedInputs, fail)

    const isTransfer = op.tool === 'reference_transfer'
    // Until the user approves a copy plan, make only the planning text call and skip image rendering.
    const planFirst = !!op.args.confirm_plan && !op.args.plan && !!spec?.params.some((p) => p.key === 'confirm_plan')
    const prepare = (r: OpRun): OpRun => (isTransfer ? { ...r, args: transferRunArgs(r.args) } : planFirst ? { ...r, args: { ...r.args, plan_only: true } } : r)
    const total = runs.length
    // Clear manual output selection on rerun so downstream nodes follow the new results.
    board().updateElement(opId, {
      inputs: resolvedInputs,
      pick: undefined,
      lastRun: [],
      ...(models?.length ? { compare: { startedAt: Date.now(), models, outputs: {}, ms: {} } } : {}),
      status: 'running',
      awaiting: undefined,
      error: undefined,
      progress: 0,
      ...(total > 1 ? { costUsd: 0 } : {}),
      statusText: models?.length ? `对比 0/${total}` : total > 1 ? `批量 0/${total}` : '准备中…',
    } as Partial<BoardElement>)

    const refIdsAll = Array.from(new Set(runs.flatMap((r) => r.refIds)))
    const msgId = opRunMessage(`${opTitle(op)}${models?.length ? `（对比 ${total} 个模型）` : total > 1 ? `（批量 ${total} 张）` : ''}`, models?.length ? '多模型对比' : op.status === 'idle' ? '运行' : '重新生成', refIdsAll, group)
    const mode: StudioMode = op.tool === 'generate_video' ? 'video' : op.tool === 'generate_text' ? 'text' : 'image'

    const job: NodeJob = {
      id: nanoid(), opId, msgId, owner: useAuthStore.getState().user?.id,
      calls: runs.map((r) => ({ id: 'tc_' + nanoid(), model: r.batchId?.startsWith('cmp:') ? r.batchId.slice(4) : undefined })),
    }
    const calls = runs.map((r, i) => ({
      ...baseBody(), tool_call_id: job.calls[i].id, tool_name: op!.tool, args: prepare(r).args,
      references: r.refIds.map(refPayload).filter(Boolean), preferences: prefsPayload(mode), source: 'node',
    }))
    board().updateElement(opId, { nodeJob: job, statusText: '正在保存并提交…' })
    persistChat()
    return watchNode(opId, job, calls)
  }

  async function watchNode(opId: string, job: NodeJob, calls?: unknown[]): Promise<boolean> {
    const { session, projectId } = board()
    if (!projectId) return false
    const current = () => {
      const op = board().get(opId)
      return session === board().session && op?.kind === 'op' && op.nodeJob?.id === job.id ? op : undefined
    }
    const ac = new AbortController()
    nodeControllers.set(job.id, ac)
    if (calls) submitting.add(ac)
    const finish = beginWorking()
    set(s => ({ runningTools: s.runningTools + 1 }))
    const complete = job.calls.filter(c => c.outputs)
    const errors = complete.flatMap(c => c.error ? [c.error] : [])
    const batch = { total: job.calls.length, done: complete.length, failed: errors.length, errors }
    if (batch.total > 1) opBatches.set(opId, batch)
    const started = new Map<string, number>()
    const receive = (ev: AGUIEvent) => {
      const op = current()
      if (!op || ac.signal.aborted) return
      if (!('toolCallId' in ev)) { onEvent(job.msgId, ev, opId); return }
      const call = job.calls.find(c => c.id === ev.toolCallId)
      if (!call || call.outputs) return
      if (ev.type === 'TOOL_CALL_START') {
        opRuns.set(call.id, opId)
        started.set(call.id, ev.timestamp ?? Date.now())
      } else if (!started.has(call.id)) {
        receive({ type: 'TOOL_CALL_START', toolCallId: call.id, toolName: op.tool })
      }
      onEvent(job.msgId, ev, opId)
      if (ev.type !== 'TOOL_CALL_RESULT') return
      const outputs = tasks.get(call.id)?.createdIds ?? []
      job = { ...job, calls: job.calls.map(c => c === call ? { ...c, outputs, error: ev.error } : c) }
      const next = current()
      if (!next) return
      const compare = next.compare
      board().updateElement(opId, {
        nodeJob: job,
        ...(call.model && compare ? { compare: { ...compare,
          outputs: { ...compare.outputs, [call.model]: outputs },
          ms: { ...compare.ms, [call.model]: Math.max(0, (ev.timestamp ?? Date.now()) - started.get(call.id)!) },
        } } : {}),
      })
      persistChat()
    }
    try {
      if (calls) await board().save()
      if (!current() || ac.signal.aborted) return false
      let failure = '后台任务未返回结果'
      try {
        await followNodeJob(projectId, job.id, calls, ac.signal, receive, (statusText) => {
          if (current()) board().updateElement(opId, { statusText }, { derived: true })
          else ac.abort()
        }, () => submitting.delete(ac))
      } catch (e: any) {
        failure = e.message || failure
      }
      if (!current() || ac.signal.aborted) return false
      for (const c of job.calls) {
        if (!c.outputs) receive({ type: 'TOOL_CALL_RESULT', toolCallId: c.id, toolName: current()!.tool, error: failure })
      }
      const after = current()
      if (!after) return false
      if (batch.total > 1) {
        const ok = batch.total - batch.failed
        const ordered = job.calls.flatMap(c => c.outputs ?? []).filter(id => after.lastRun?.includes(id))
        board().updateElement(opId, ok ? {
          status: 'success', error: undefined, statusText: undefined, progress: 100,
          lastRun: ordered.length === after.lastRun?.length ? ordered : after.lastRun,
          summary: batch.failed ? `批量完成 ${ok}/${batch.total}，失败：${batch.errors[0]}` : `批量完成 ${batch.total} 个`,
        } : { status: 'error', error: batch.errors[0] || '批量运行失败', statusText: undefined, progress: 0 })
        if (ok) board().updateElement(opId, { runSig: opSignature(current()!, getEl) })
      }
      const done = current()!
      board().updateElement(opId, { nodeJob: undefined, ...(done.compare ? { compare: { ...done.compare, done: true } } : {}) })
      persistChat()
      return done.status === 'success'
    } catch (e: any) {
      if (current()) board().updateElement(opId, { nodeJob: undefined, status: 'error', error: e.message || '保存画布失败', statusText: undefined })
      return false
    } finally {
      finish()
      submitting.delete(ac)
      if (nodeControllers.get(job.id) === ac) nodeControllers.delete(job.id)
      if (opBatches.get(opId) === batch) opBatches.delete(opId)
      if (session === board().session) set(s => ({ runningTools: Math.max(0, s.runningTools - 1) }))
    }
  }

  /**
   * Log a single node or group workflow steps into one chat entry. Put all result cards in one reply and
   * return its message ID.
   */
  function opRunMessage(step: string, verb: string, refIds: string[], group?: RunGroup): string {
    const refs = (ids: Iterable<string>) => Array.from(ids).map(toChatRef).filter(Boolean) as ChatRef[]
    if (group) {
      group.steps.push(step)
      refIds.forEach((id) => group.refIds.add(id))
    }
    const text = group && group.steps.length > 1 ? `运行流程（${group.steps.length} 步）：${group.steps.join(' → ')}` : `${verb}：${step}`
    if (group?.aMsgId) {
      set((st) => ({ messages: st.messages.map((m) => (m.id === group.userMsgId ? { ...m, text, refs: refs(group.refIds) } : m)) }))
      return group.aMsgId
    }
    const userMsg: StudioMessage = { id: `u_${nanoid(8)}`, role: 'user', kind: 'action', createdAt: Date.now(), text, refs: refs(refIds), parts: [] }
    const aMsg: StudioMessage = { id: `a_${nanoid(8)}`, role: 'assistant', createdAt: Date.now(), parts: [] }
    if (group) {
      group.userMsgId = userMsg.id
      group.aMsgId = aMsg.id
    }
    set((st) => ({ messages: [...st.messages, userMsg, aMsg] }))
    return aMsg.id
  }

  /** Expand connected text in a prompt template and emit a text card without calling a model. */
  function runTemplateOp(opId: string, run: OpRun, inputs: OpInput[], fail: (error: string) => boolean): boolean {
    const op = board().get(opId)
    if (op?.kind !== 'op') return false
    if (run.error) return fail(run.error)
    const text = String(run.args.template ?? '').trim()
    if (!text) return fail('模板是空的：填写模板，或连入文本')
    const unfilled = !run.args.text_mode || run.args.text_mode === 'template' ? text.match(/\{\d+\}/g) : null
    if (unfilled) return fail(`模板里的 ${unfilled.join(' ')} 没有对应的文本输入`)
    // Reuse the previous card for identical text.
    const prev = op.outputIds.map((id) => board().get(id)).find((e) => e?.kind === 'text' && e.text === text)
    let outId = prev?.id
    if (!outId) {
      const size = sizeForRatio(1, 'text')
      const [pos] = placeRow(board().elements, [size], { anchor: rectOf(op), origin: board().viewCenter })
      const now = Date.now()
      const el: TextElement = {
        id: board().newId(),
        kind: 'text',
        text,
        title: '提示词',
        tone: 'card',
        x: pos.x,
        y: pos.y,
        w: size.w,
        h: Math.max(size.h, 160),
        label: board().nextLabel('text'),
        meta: { op: 'text', toolName: 'prompt_template', prompt: text, sourceIds: run.refIds, createdAt: now },
        createdAt: now,
      }
      board().addElements([el])
      outId = el.id
    }
    board().updateElement(opId, {
      inputs,
      outputIds: [...op.outputIds.filter((id) => board().get(id) && id !== outId), outId],
      lastRun: [outId],
      pick: undefined,
      status: 'success',
      error: undefined,
      statusText: undefined,
      progress: 100,
      summary: undefined,
    } as Partial<BoardElement>)
    const fin = board().get(opId)
    if (fin?.kind === 'op') board().updateElement(opId, { runSig: opSignature(fin, getEl) } as Partial<BoardElement>)
    board().saveSoon()
    return true
  }

  /** Assemble video in the browser and upload the result as a local node output. */
  async function runLocalOp(opId: string, run: OpRun, inputs: OpInput[], fail: (error: string) => boolean): Promise<boolean> {
    const op = board().get(opId)
    if (op?.kind !== 'op') return false
    const { session, projectId } = board()
    const signature = opSignature(op, getEl)
    board().updateElement(opId, { inputs, pick: undefined, lastRun: [], status: 'running', error: undefined, progress: 3, statusText: '准备拼接…' } as Partial<BoardElement>)
    try {
      const spec = opSpecFor(op)
      const tracks = timelineSources(inputs, link => resolveInput(link, spec.inputs.find(p => p.key === link.port), getEl))
      const src = ({ id, edit }: typeof tracks.main[number]) => {
        const el = getEl(id)
        if (el?.kind !== 'video' || !el.url) throw new Error('视频素材已失效，请重新连接')
        return { url: el.url, edit }
      }
      const res = await concatVideos(tracks.main.map(c => src(c).url), {
        precise: !!op.args.delivery_edit,
        subtitles: op.args.hide_captions ? [] : tracks.main.map(c => c.subtitle),
        captionStyle: (op.args.caption_style as import('@/lib/film/layers').CaptionStyle) || 'clean',
        edits: tracks.main.map(c => c.edit),
        inserts: tracks.inserts.map(src),
        soundtrack: tracks.sound && src(tracks.sound),
        requireAudioContext: !!(tracks.sound || op.ugc?.audio || op.drama?.audio),
        muteAudio: op.args.mute_audio ?? (op.ugc?.audio === false),
        fps: Number(op.args.fps) || 30,
        onProgress: (done, total) => session === board().session && board().updateElement(opId, {
          progress: Math.round(5 + (85 * done) / Math.max(total, 0.1)),
          statusText: `合成中 ${Math.round(done)} / ${Math.round(total)} 秒`,
        } as Partial<BoardElement>),
        onPause: (paused) => session === board().session && board().updateElement(opId, {
          statusText: paused ? '已暂停：切回这个页面继续拼接' : '继续拼接…',
        } as Partial<BoardElement>),
      })
      if (session !== board().session || !board().get(opId)) return false
      board().updateElement(opId, { statusText: '正在保存成片…', progress: 94 } as Partial<BoardElement>)
      const asset = await uploadFile(res.blob, projectId, `${op.label ?? 'concat'}.${res.ext}`)
      const cur = board().get(opId)
      if (session !== board().session || cur?.kind !== 'op') return false
      const size = sizeForRatio(res.w / res.h, 'video')
      const anchor = rectOf(cur)
      const [pos] = placeRow(board().elements, [size], { anchor, origin: board().viewCenter })
      const now = Date.now()
      const el: VideoElement = {
        id: board().newId(),
        kind: 'video',
        url: asset.url,
        duration: res.duration,
        naturalW: res.w,
        naturalH: res.h,
        x: pos.x,
        y: pos.y,
        w: size.w,
        h: size.h,
        label: board().nextLabel('video'),
        name: op.drama || op.ugc ? op.name : '成片',
        meta: { op: 'concat', sourceIds: run.refIds, duration: res.duration, createdAt: now },
        createdAt: now,
      }
      board().addElements([el])
      board().updateElement(opId, {
        outputIds: [...cur.outputIds.filter((id) => board().get(id)), el.id],
        lastRun: [el.id],
        status: 'success',
        statusText: undefined,
        progress: 100,
        costUsd: undefined,
        runSig: signature,
        summary: `拼接 ${tracks.main.length} 段，共 ${Math.round(res.duration)} 秒`,
      } as Partial<BoardElement>)
      board().focus([el.id], true)
      board().saveSoon()
      return true
    } catch (err: any) {
      if (session !== board().session) return false
      toast.error(err?.message || '拼接失败')
      return fail(err?.message || '拼接失败')
    }
  }

  function trackNode(id: string, run: Promise<boolean>) {
    const pending = run.finally(() => {
      if (opInflight.get(id) === pending) opInflight.delete(id)
    })
    opInflight.set(id, pending)
    return pending
  }

  function baseBody() {
    const s = get()
    return {
      thread_id: `board_${board().projectId ?? 0}`,
      project_id: board().projectId ?? 0,
      surface: 'board',
      control_mode: s.controlMode,
    }
  }

  return {
    mode: 'agent',
    // Default to confirming model settings and estimated cost before each agent call. Remember the user's preference.
    controlMode: (() => { try { return localStorage.getItem('creator.studio.control') === 'auto' ? 'auto' : 'confirm' } catch { return 'confirm' } })(),
    prefs: { ...loadPrefs(), ...modelPreferences(useAuthStore.getState().user?.creation_defaults, useEngineStore.getState().models) },
    messages: [],
    liveTurns: [],
    streaming: false,
    runningTools: 0,
    draft: '',
    roles: {},
    launch: null,

    setMode(mode) {
      set({ mode })
    },
    setControlMode(controlMode) {
      try { localStorage.setItem('creator.studio.control', controlMode) } catch { /* Private browsing. */ }
      set({ controlMode })
    },
    setPrefs(patch) {
      const prefs = { ...get().prefs, ...patch }
      set({ prefs })
      try {
        localStorage.setItem(prefsKey(), JSON.stringify({ ...prefs, ...modelPreferences() }))
      } catch {
        /* ignore */
      }
    },
    setDraft(draft) {
      set({ draft })
    },
    pin(ids) {
      const draft = get().draft
      const present = new Set(draftRefIds(draft))
      const tokens = ids
        .map((id) => board().get(id))
        .filter((el): el is ImageElement | VideoElement | TextElement => referable(el) && !!el.label && !present.has(el.id))
        .map((el) => `@${el.label}`)
      if (!tokens.length) return
      const sep = draft && !/\s$/.test(draft) ? ' ' : ''
      set({ draft: `${draft}${sep}${tokens.join(' ')} ` })
    },
    unpin(id) {
      const label = board().get(id)?.label
      if (!label) return
      const re = new RegExp(`@${label}(?!\\d)\\s?`, 'g')
      set((s) => ({ draft: s.draft.replace(re, '') }))
    },
    setRole(id, role) {
      set((s) => {
        const roles = { ...s.roles }
        // Keep a single first frame, last frame and annotation in context.
        if (role === 'first_frame' || role === 'last_frame' || role === 'mark') {
          for (const k of Object.keys(roles)) if (roles[k] === role) roles[k] = ''
        }
        roles[id] = role
        return { roles }
      })
    },
    queueLaunch(req) {
      set({ launch: req, mode: req.mode })
    },
    consumeLaunch() {
      const l = get().launch
      if (l) set({ launch: null })
      return l
    },
    hydrate(chat) {
      const messages = Array.isArray(chat) ? (chat as StudioMessage[]).filter((m) => m && m.id && Array.isArray(m.parts)) : []
      set({ messages, roles: {}, draft: '' })
      for (const op of board().elements) {
        if (op.kind !== 'op' || !op.nodeJob || opInflight.has(op.id)) continue
        if (op.nodeJob.owner && op.nodeJob.owner !== useAuthStore.getState().user?.id) {
          board().updateElement(op.id, { statusText: '由其他成员在后台运行' }, { derived: true })
          continue
        }
        trackNode(op.id, watchNode(op.id, op.nodeJob))
      }
    },
    clear() {
      get().stop()
      set({ messages: [], roles: {} })
      persistChat()
    },

    async send(textArg) {
      const s = get()
      const text = (textArg ?? s.draft).trim()
      const ctxIds = contextElementIds(textArg ?? s.draft)
      if (!text && ctxIds.length === 0) return
      if (s.streaming) {
        toast.message('上一条指令仍在执行，可点击停止后再发送')
        return
      }
      const mode = s.mode
      const refs = ctxIds.map(toChatRef).filter(Boolean) as ChatRef[]
      // Include recent outputs in agent mode to resolve references such as the previous image.
      const refIds = [...ctxIds]
      if (mode === 'agent') {
        const recent = board().elements
          .filter((e) => (e.kind === 'image' || e.kind === 'video') && !refIds.includes(e.id))
          .slice(-6)
        refIds.push(...recent.map((e) => e.id))
      }

      const skillState = useSkillsStore.getState()
      const selectedSkillIds = skillState.selectedIds
      const attachedSkills: ActivatedSkill[] = selectedSkillIds
        .map((id) => skillState.items.find((x) => x.id === id))
        .filter((x): x is NonNullable<typeof x> => !!x)
        .map((x) => ({ id: x.id, slug: x.slug, name: x.name, scope: x.scope, reason: 'selected' }))

      const userMsg: StudioMessage = {
        id: `u_${nanoid(8)}`,
        role: 'user',
        createdAt: Date.now(),
        text,
        refs,
        skills: attachedSkills.length ? attachedSkills : undefined,
        mode,
        parts: [],
      }
      const aMsg: StudioMessage = { id: `a_${nanoid(8)}`, role: 'assistant', createdAt: Date.now(), mode, parts: [] }
      set((st) => ({ messages: [...st.messages, userMsg, aMsg], draft: textArg == null ? '' : st.draft }))

      await runStream('/agent/stream', {
        ...baseBody(),
        messages: historyPayload([...get().messages.filter((m) => m.id !== aMsg.id)]),
        references: refIds.map(refPayload).filter(Boolean),
        skill_ids: selectedSkillIds.length ? selectedSkillIds : undefined,
        mode_hint: mode === 'agent' ? 'auto' : mode,
        preferences: prefsPayload(mode),
      }, aMsg.id, { main: true, anchorId: ctxIds[0] })
    },

    async runTool(toolName, args, opts) {
      const refIds = Array.from(new Set([...(opts.refIds ?? []), ...sourceElementIds(args)]))
      const userMsg: StudioMessage = {
        id: `u_${nanoid(8)}`,
        role: 'user',
        kind: 'action',
        createdAt: Date.now(),
        text: opts.summary,
        refs: refIds.map(toChatRef).filter(Boolean) as ChatRef[],
        parts: [],
      }
      const aMsg: StudioMessage = { id: `a_${nanoid(8)}`, role: 'assistant', createdAt: Date.now(), parts: [] }
      set((st) => ({ messages: [...st.messages, userMsg, aMsg] }))
      const mode: StudioMode = toolName === 'generate_video' ? 'video' : toolName === 'generate_text' ? 'text' : 'image'
      const callId = `tc_${nanoid(10)}`
      await runStream('/agent/tool/execute', {
        ...baseBody(),
        tool_call_id: callId,
        tool_name: toolName,
        args,
        references: refIds.map(refPayload).filter(Boolean),
        preferences: prefsPayload(mode),
      }, aMsg.id, { main: false, anchorId: opts.anchorId ?? refIds[0] })
      opts.onCreated?.(tasks.get(callId)?.createdIds ?? [])
    },

    async startCanvasRun(id, check) {
      const op = board().get(id)
      if (op?.kind !== 'op') throw new Error('请指定可运行的节点')
      if (op.status === 'running' || opInflight.has(id)) throw new Error('节点已在运行')
      const group = await prepareRun([id])
      check()
      if (!group || board().get(id) !== op || opInflight.has(id)) throw new Error('节点已变化或模型不可用，请重新检查')
      const session = board().session
      const finished = get().runOp(id, { group }).catch(() => {
        if (board().session === session) board().updateElement(id, { status: 'error', error: '运行失败，请查看任务详情' })
        return false
      })
      return { finished }
    },
    runOp(opId, opts = {}) {
      const inflight = opInflight.get(opId)
      if (inflight) return inflight
      return trackNode(opId, runOpOnce(opId, opts.visiting ?? new Set(), opts.group))
    },

    compareModels(opId, models) {
      if (opInflight.has(opId)) return Promise.resolve(false)
      return trackNode(opId, runOpOnce(opId, new Set(), undefined, models.slice(0, 4)))
    },

    async runDownstream(opId) {
      const group = await prepareRun([opId], true)
      if (!group || !(await get().runOp(opId, { group }))) return
      const done = new Set([opId])
      let frontier = downstreamOpIds(opId, board().elements)
      while (frontier.length) {
        const res = await Promise.all(frontier.map((id) => get().runOp(id, { group })))
        frontier.forEach((id) => done.add(id))
        frontier = Array.from(new Set(frontier.filter((_, i) => res[i]).flatMap((id) => downstreamOpIds(id, board().elements))))
          .filter((id) => !done.has(id))
      }
    },

    async runOps(ids) {
      const ops = ids.filter((id) => board().get(id)?.kind === 'op')
      const group = await prepareRun(ops)
      if (!group) return
      const levels = opLevels(ops)
      for (let li = 0; li < levels.length; li++) {
        const res = await Promise.all(levels[li].map((id) => get().runOp(id, { group })))
        if (res.some((ok) => !ok)) {
          // While waiting for copy approval, show subsequent steps as pending.
          const waiting = levels[li].map((id) => board().get(id)).find((o) => o?.kind === 'op' && o.awaiting) as OpElement | undefined
          if (waiting) {
            for (const id of levels.slice(li + 1).flat()) {
              board().updateElement(id, { status: 'idle', error: undefined, progress: 0, statusText: `等待「${opTitle(waiting)}」确认文案` } as Partial<BoardElement>)
            }
          }
          return
        }
      }
    },

    async replanSkill(msgId) {
      const { messages, streaming, runningTools } = get()
      if (streaming || runningTools) return
      const index = messages.findIndex(m => m.id === msgId)
      const source = messages[index - 1]
      const turn = messages[index]
      if (source?.role !== 'user' || turn?.mode !== 'agent' || !turn.parts.some(p => p.type === 'tool' && p.status === 'error')) return
      const skills = source.skills?.filter(s => s.reason === 'selected') ?? []
      if (!skills.length) return
      const session = board().session
      try {
        await useSkillsStore.getState().load()
      } catch { toast.error(t('无法读取技能，请稍后重试')); return }
      if (session !== board().session || get().streaming || get().runningTools) return
      if (skills.some(sk => !useSkillsStore.getState().items.some(s => s.id === sk.id && s.enabled && s.global_enabled))) {
        toast.error(t('原技能已停用或不可用，请重新选择'))
        return
      }
      const refs = source.refs ?? []
      const references = refs.map(ref => {
        const item = refPayload(ref.id)
        if (!item || item.kind !== ref.kind || item.label !== ref.label) return null
        if (ref.kind === 'image' && ref.thumb && ref.thumb !== item.url) return null
        return { ...item, role: ref.role ?? (item.role === 'character' && 'talent_id' in item ? item.role : '') }
      })
      if (references.includes(null)) {
        toast.error(t('原参考素材已变化，请重新选择'))
        return
      }
      const user: StudioMessage = { ...source, id: `u_${nanoid(8)}`, createdAt: Date.now() }
      const assistant: StudioMessage = { role: 'assistant', id: `a_${nanoid(8)}`, mode: 'agent', createdAt: Date.now(), parts: [] }
      set(st => ({ messages: [...st.messages, user, assistant] }))
      await runStream('/agent/stream', {
        ...baseBody(), control_mode: 'confirm', mode_hint: 'auto', preferences: prefsPayload('agent'),
        messages: historyPayload([...messages.slice(0, index - 1), user]), references,
        skill_ids: skills.map(sk => sk.id),
      }, assistant.id, { main: true, anchorId: refs[0]?.id })
    },

    async retry(msgId, partId, textModel) {
      const msg = get().messages.find((m) => m.id === msgId)
      const part = msg?.parts.find((p) => p.id === partId)
      if (!part || part.type !== 'tool') return
      const task = tasks.get(partId)
      const opId = task?.opId ?? part.opId
      const op = board().get(opId)
      if (opId && op?.kind === 'op' && op.tool === part.toolName) {
        if (opInflight.has(opId)) return
        const group = await prepareRun([opId], false, undefined, textModel ? new Map([[opId, { text_model: textModel }]]) : undefined)
        if (!group) return
        if (task?.pendingIds.length) board().removeElements(task.pendingIds)
        await get().runOp(opId, { group })
        return
      }
      if (task?.pendingIds.length) board().removeElements(task.pendingIds)
      await get().runTool(part.toolName, textModel ? { ...part.args, text_model: textModel } : part.args, { summary: `重试：${part.title}`, anchorId: task?.anchorId })
    },

    async approve(msgId, partId, args) {
      const part = get().messages.find((m) => m.id === msgId)?.parts.find((p) => p.id === partId)
      if (!part || part.type !== 'confirm' || part.decision !== 'pending') return
      patchPart(msgId, partId, (p) => (p.type === 'confirm' ? { ...p, args, decision: 'approved' } : p))
      const refIds = sourceElementIds(args)
      const mode: StudioMode = part.toolName === 'generate_video' ? 'video' : 'image'
      await runStream('/agent/tool/execute', {
        ...baseBody(),
        continuation: part.continuation,
        tool_call_id: `x_${partId}`,
        tool_name: part.toolName,
        args,
        references: [...new Set([...refIds, ...contextElementIds()])].map(refPayload).filter(Boolean),
        preferences: prefsPayload(mode),
      }, msgId, { main: false, anchorId: refIds[0] })
    },

    reject(msgId, partId) {
      patchPart(msgId, partId, (p) => (p.type === 'confirm' ? { ...p, decision: 'rejected' } : p))
      persistChat()
    },

    detach() {
      for (const controller of nodeControllers.values()) controller.abort()
      nodeControllers.clear()
      submitting.clear()
      opInflight.clear()
      opBatches.clear()
      get().stop()
    },
    stop() {
      const project = board().projectId
      if (project) for (const id of nodeControllers.keys()) {
        void cancelNodeJob(project, id).catch(() => toast.error('停止请求失败，请检查后台进度'))
      }
      notifyStudioStop()
      for (const c of controllers.keys()) c.abort()
      controllers.clear()
      mainController = null
      set({ liveTurns: [], streaming: false, runningTools: nodeControllers.size })
    },
  }
})

/** Estimate the USD cost next to the composer. Return null if automatic selection has no known price. */
export function estimateCost(mode: StudioMode, prefs: StudioPrefs, references = 0): number | null {
  // Estimate direct generation from the default model if none is selected. Count each model in a comparison.
  const models = useEngineStore.getState().models
  const price = (modality: 'image' | 'video' | 'text', code?: string) => {
    const m = findModel(models.filter(x=>x.modality===modality), code) ?? models.find((x) => x.modality === modality && x.isDefault)
    const sec=Math.max(4,Number(prefs.duration)||5)
    const quote=m?quoteModel(m,modality==='video'?prefs.videoResolution:prefs.resolution,sec,references):0
    return quote>0?quote:modality === 'image' ? 0.045 : modality === 'video' ? 0.98*sec/5 : 0.01
  }
  if (mode === 'image') {
    const codes = prefs.imageModels.length ? prefs.imageModels : ['']
    return codes.reduce((n, c) => n + price('image', c), 0) * Math.max(1, prefs.count) + (prefs.enhancePrompt ? price('text') : 0)
  }
  if (mode === 'video') {
    const codes = prefs.videoModels.length ? prefs.videoModels : ['']
    return codes.reduce((n, c) => n + price('video', c), 0) + (prefs.enhancePrompt ? price('text') : 0)
  }
  if (mode === 'text') return price('text', prefs.textModel)
  return null
}

// Model choices made in the composer are session overrides. Only the settings
// pages persist a default. Rebind local output preferences on account changes.
useAuthStore.subscribe(({ user }, previous) => {
  if (user?.id !== previous.user?.id || user?.creation_defaults !== previous.user?.creation_defaults) {
    const prefs = user?.id !== previous.user?.id ? loadPrefs() : useStudioStore.getState().prefs
    useStudioStore.setState({ prefs: { ...prefs, ...modelPreferences(user?.creation_defaults, useEngineStore.getState().models) } })
  }
})

// Recheck persisted defaults when a different engine catalog arrives. Keep
// any explicit composer overrides made while the catalog was loading.
useEngineStore.subscribe(({ models }, previous) => {
  if (models === previous.models || !models.length) return
  const settings = useAuthStore.getState().user?.creation_defaults
  if (!settings) return
  const before = modelPreferences(settings, previous.models)
  const after = modelPreferences(settings, models)
  const prefs = useStudioStore.getState().prefs
  const patch = Object.fromEntries(Object.entries(after).filter(([key, value]) => {
    const k = key as keyof StudioPrefs
    return String(prefs[k]) === String(before[k]) && String(prefs[k]) !== String(value)
  }))
  if (Object.keys(patch).length) useStudioStore.setState({ prefs: { ...prefs, ...patch } })
})

useStudioStore.subscribe((s) => {
  setStudioBusy(s.streaming || s.runningTools > 0)
})
