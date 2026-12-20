/**
 * 设计画布（Board）文档契约。
 *
 * 保存在 `ai_canvases.canvas_json`，后端从不解析内部结构（见 CLAUDE.md §8）。
 * 这里是唯一的 schema 真相；新增字段保持可选，删除字段需要升 `version`。
 * 文档必须能被 JSON.stringify 完整序列化：不要放 DOM 引用、函数或 blob: 地址。
 */

export type MediaKind = 'image' | 'video'

/** 生成操作类型，与后端工具结果的 `op` 字段一致。 */
export type GenerationOp =
  | 'generate'
  | 'detail_page'
  | 'compose_document'
  | 'slice_image'
  | 'replace_product'
  | 'replace_clothing'
  | 'replace_person'
  | 'replace_background'
  | 'remove_object'
  | 'watermark'
  | 'cutout'
  | 'add_object'
  | 'copy_layout'
  | 'edit'
  | 'inpaint'
  | 'remove_bg'
  | 'upscale'
  | 'outpaint'
  | 'style_transfer'
  | 'variation'
  | 'transfer'
  | 'transform'
  | 'video'
  | 'transition'
  | 'extend'
  | 'text'
  | 'analyze'
  | 'enhance'
  | 'upload'
  | 'mark'
  | 'frame'
  | 'split'
  | 'retext'
  | 'camera'
  | 'storyboard'
  | 'concat'
  | 'flatten'
  | 'model_swap'
  | 'mask'
  | 'composite'
  | 'talent'
  | 'qa'

export interface GenerationMeta {
  op: GenerationOp
  toolName?: string
  /** 原始工具参数，用于「重新生成 / 复用参数」 */
  args?: Record<string, any>
  prompt?: string
  userPrompt?: string
  /** 实际发给模型的完整提示词（含自动补充的部分），用来核对 */
  enginePrompt?: string
  model?: string
  aspectRatio?: string
  resolution?: string
  duration?: number
  costUsd?: number
  /** 作为参考输入的画布元素 id */
  sourceIds?: string[]
  /** 参考迁移的质检结果（视觉模型打分，0-10） */
  qa?: QaScore
  /** 带透明通道（抠图、拆出的主体图层） */
  transparent?: boolean
  /** 分镜关键帧：镜头名与运镜描述，转视频时拼进提示词 */
  shot?: StoryShot
  /** 来自模特库的视图：作为参考时带上模特 id / 视图，后端合并成一个身份包并加载身份描述 */
  talent?: { id: string; view?: string; group?: string }
  createdAt: number
}

export interface StoryShot {
  confirmedKey?: string
  joinRuns?: string[]
  versionKey?: string
  previous?: Array<{ runId: string; item: number; versionKey?: string }>
  comments?: Array<{ runId: string; item: number; clip: string; seconds: number; text: string }>
  runId?: string
  item?: number
  index?: number
  title: string
  motion: string
  duration?: number
}

export interface QaScore {
  overall: number
  fidelity: number
  identity: number
  realism: number
  issues: string[]
  round: number
  best: boolean
}

interface ElementBase {
  id: string
  x: number
  y: number
  w: number
  h: number
  /** 用户可见的引用名：图1 / 视频2 / 文本3 */
  label?: string
  /** 图层名（图层面板里可改），没有时显示 label */
  name?: string
  /** 锁定：画布上不能选中和拖动，只能在图层面板里解锁 */
  locked?: boolean
  /** 隐藏：不在画布上显示，也不参与合并导出 */
  hidden?: boolean
  /** 不透明度 0-1 */
  opacity?: number
  /** 旋转角度（度），围绕元素中心 */
  rotation?: number
  flipX?: boolean
  flipY?: boolean
  createdAt: number
}

export interface ImageElement extends ElementBase {
  kind: 'image'
  adjustments?: Partial<Record<'brightness' | 'contrast' | 'saturation', number>>
  url: string
  /** 引擎侧的公网 CDN 地址；作为参考图回传时优先使用，避免重复上传 */
  remoteUrl?: string
  naturalW?: number
  naturalH?: number
  meta?: GenerationMeta
}

export interface VideoElement extends ElementBase {
  kind: 'video'
  url: string
  remoteUrl?: string
  posterUrl?: string
  naturalW?: number
  naturalH?: number
  duration?: number
  meta?: GenerationMeta
}

export type TextFont = 'sans' | 'serif' | 'kai' | 'rounded' | 'display' | 'mono'

/** 设计文字（tone = plain）的排版：尺寸是画布坐标里的像素 */
export interface TextStyle {
  font: TextFont
  fontSize: number
  fontWeight: number
  color: string
  align: 'left' | 'center' | 'right'
  lineHeight: number
  letterSpacing: number
  italic?: boolean
  /** 描边颜色（空 = 无） */
  stroke?: string
  shadow?: boolean
  /** 文字底色（空 = 透明） */
  background?: string
}

export interface TextElement extends ElementBase {
  kind: 'text'
  text: string
  title?: string
  /** card = 文案卡片，note = 便签，plain = 设计文字图层（直接排在画面上） */
  tone?: 'card' | 'note' | 'plain'
  style?: TextStyle
  meta?: GenerationMeta
}

export interface FrameElement extends ElementBase {
  reviewOrder?: number
  reviews?: Array<{
    url: string
    created: number
    signature: string
    approved?: boolean
    notes: Array<{ x: number; y: number; text: string }>
  }>
  kind: 'frame'
  /** 显式编组只包含所选图层。普通画板仍按位置包含图层。 */
  memberIds?: string[]
  /** 编辑器保存的有序原生图层，支持从子图层重新进入。 */
  layerStack?: boolean
  pixelSize?: { w: number; h: number }
  title: string
  /** 画板底色（导出时作为背景）；空 = 透明 */
  fill?: string
}

/** AI 节点（画布即工作流）：输入素材 → 节点 → 结果。参数可改，可单独重跑。 */
export interface OpInput {
  edit?: import('@/lib/timeline').ClipEdit
  /** Local caption bound to a clip connection, independent of the chosen take. */
  subtitle?: string
  /** Shared input of a draft application. Different slots can use the same port. */
  slot?: string
  /** 端口 key，见 lib/opNodes.ts */
  port: string
  /** 固定连接的素材；来自上游节点时是上次解析到的产出（上游还没跑时为空串） */
  elementId: string
  /** 连自上游节点：运行时跟随该节点「选用」的产出（多值端口如候选评分取它的全部产出） */
  fromOp?: string
}

export interface OpElement extends ElementBase {
  kind: 'op'
  drama?: import('@/lib/drama').DramaDraft
  ugc?: import('@/lib/ugcVideo').UgcDraft
  ugcRole?: import('@/lib/ugcVideo').UgcRole
  /** Approval only applies to this exact first-frame output, never to a saved recipe. */
  reviewedFrameId?: string
  nodeJob?: import('@/lib/nodeJobs').NodeJob
  /** 对应后端工具名：generate_image / edit_image / reference_transfer / generate_video / analyze_image / generate_text / rank_candidates */
  tool: string
  /** 非引用类参数（提示词、模型、比例…） */
  args: Record<string, any>
  /** 从应用还原或在节点选定的固定技能版本，在填入上游文本后追加一次 */
  skill?: { slug: string; version: number; instructions: string }
  inputs: OpInput[]
  outputIds: string[]
  /** 附加文字输出（身份描述、脚本、规划或首帧之外的运镜提示），供下游端口读取 */
  outputText?: string
  status: 'idle' | 'running' | 'success' | 'error'
  /** 生成前确认文案：规划好的文案等用户确认（args.plan），确认后才出图；下游节点在此之前不运行 */
  awaiting?: boolean
  progress?: number
  statusText?: string
  error?: string
  costUsd?: number
  /** 评分节点等的文字结论 */
  summary?: string
  collapsed?: boolean
  /** 选用的产出：下游节点从这个节点取图时用它；为空 = 最新一张（重新运行会清空） */
  pick?: string
  /** 最近一次运行的产出（批量运行有多张）：下游批量端口据此逐张处理 */
  lastRun?: string[]
  /** 多模型对比（CLAUDE.md §35 T5）：同一组输入和参数分别用几个模型各跑一次；每个模型的产出、耗时 */
  compare?: { startedAt: number; models: string[]; outputs: Record<string, string[]>; ms: Record<string, number>; done?: boolean }
  /** 上次成功运行时的输入 + 参数签名，用来提示「已改动，需要重跑」 */
  runSig?: string
  /**
   * 套用模板时这个节点该接、但还没接上的素材（模板的输入插槽，如「服装图」）。端口上有一条不是模板内部连线的输入就算接上了；
   * 没接上时节点上显示「待连接」占位，运行会被拦下（否则模型只拿到别的参考图，结果和原图毫无关系）。
   */
  needs?: Array<{ port: string; label: string; internal: string[]; slot?: string; index?: number }>
  /** 来自内置应用：英文专业提示词的中文说明（只显示，不发给模型） */
  note?: string
}

/** 生成中的占位元素，只存在于运行时，保存时会被剔除。 */
export interface PendingElement extends ElementBase {
  kind: 'pending'
  mediaKind: MediaKind | 'text'
  taskId: string
  /** 生成节点的临时连线，普通文件上传没有来源节点。 */
  opId?: string
  /** 本地乐观预览用的临时 blob: URL（仅运行时有效，保存画布时整节点会被剔除）。 */
  previewUrl?: string
  status: 'running' | 'error'
  title: string
  progress: number
  statusText?: string
  error?: string
  modelLabel?: string
}

export interface FilmElement extends ElementBase {
  kind: 'film'
  plan: import('@/lib/episode').Episode
  chapters?: import('@/lib/episode').Episode[]
}

export type BoardElement = FilmElement | ImageElement | VideoElement | TextElement | FrameElement | OpElement | PendingElement

export type PersistedElement = Exclude<BoardElement, PendingElement>

export interface BoardViewport {
  x: number
  y: number
  zoom: number
}

export interface BoardDoc {
  schema: 'creator.board'
  version: 1
  elements: PersistedElement[]
  viewport?: BoardViewport
  /** Legacy singleton, promoted to a film element on load. */
  episode?: import('@/lib/episode').Episode
  chat?: unknown[]
  /** 引用名序号（图N / 视频N / 文本N），删除元素后也不回收，避免对话里的引用错位 */
  seq?: Partial<Record<'image' | 'video' | 'text', number>>
  updatedAt: number
}

export function isMediaElement(el: BoardElement): el is ImageElement | VideoElement {
  return el.kind === 'image' || el.kind === 'video'
}
