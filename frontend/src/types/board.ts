/**
 * This schema defines the board document stored in ai_canvases.canvas_json. The server treats it as
 * opaque. Add optional fields and bump version for removals. Keep all fields JSON-serializable and
 * exclude DOM references, functions and blob URLs.
 */

export type MediaKind = 'image' | 'video'

/** Generation operation matching the backend tool result's op field. */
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
  /** Original tool parameters for regeneration or reuse. */
  args?: Record<string, any>
  prompt?: string
  userPrompt?: string
  /** Full submitted prompt including automatically added text for review. */
  enginePrompt?: string
  model?: string
  aspectRatio?: string
  resolution?: string
  duration?: number
  costUsd?: number
  /** Canvas element IDs used as references. */
  sourceIds?: string[]
  /** Reference transfer quality score from a vision model, on a 0–10 scale. */
  qa?: QaScore
  /** Has an alpha channel, as in cutouts and separated foregrounds. */
  transparent?: boolean
  /** Include the storyboard shot name and camera directions when generating video from a keyframe. */
  shot?: StoryShot
  /**
   * Send the talent ID and view so the server can group references by person and load their identity
   * description.
   */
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
  /** Visible reference name such as Image 1, Video 2 or Text 3. */
  label?: string
  /** Editable layer name, falling back to label. */
  name?: string
  /** Prevent selection and dragging until unlocked in Layers. */
  locked?: boolean
  /** Exclude hidden layers from the canvas and merged exports. */
  hidden?: boolean
  /** Opacity from 0 to 1. */
  opacity?: number
  /** Degrees of rotation about the element center. */
  rotation?: number
  flipX?: boolean
  flipY?: boolean
  createdAt: number
}

export interface ImageElement extends ElementBase {
  kind: 'image'
  adjustments?: Partial<Record<'brightness' | 'contrast' | 'saturation', number>>
  url: string
  /** Prefer the public CDN URL when reusing a reference to avoid uploading it again. */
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

/** Layout of plain text layers in canvas pixels. */
export interface TextStyle {
  font: TextFont
  fontSize: number
  fontWeight: number
  color: string
  align: 'left' | 'center' | 'right'
  lineHeight: number
  letterSpacing: number
  italic?: boolean
  /** Empty stroke color disables the outline. */
  stroke?: string
  shadow?: boolean
  /** An empty text background is transparent. */
  background?: string
}

export interface TextElement extends ElementBase {
  kind: 'text'
  text: string
  title?: string
  /** card displays copy, note creates a sticky note and plain positions text directly on the design. */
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
  /** Explicit groups include only selected layers. Ordinary artboards contain layers by position. */
  memberIds?: string[]
  /** Ordered native layers saved by the editor so a child layer can reopen the design. */
  layerStack?: boolean
  pixelSize?: { w: number; h: number }
  title: string
  /** Use the artboard color as the export background. An empty value means transparent. */
  fill?: string
}

/** Editable AI step between canvas inputs and results. Each step can rerun independently. */
export interface OpInput {
  edit?: import('@/lib/timeline').ClipEdit
  /** Local caption bound to a clip connection, independent of the chosen take. */
  subtitle?: string
  /** Shared input of a draft application. Different slots can use the same port. */
  slot?: string
  /** Port key defined in lib/opNodes.ts. */
  port: string
  /** Fixed asset reference or the last resolved upstream output. Empty until the first upstream run. */
  elementId: string
  /**
   * Follow the selected upstream output at run time. Multi-value ports such as candidate scoring can take
   * all outputs.
   */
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
  /**
   * Backend tool name, such as generate_image, edit_image, reference_transfer, generate_video,
   * analyze_image, generate_text or rank_candidates.
   */
  tool: string
  /** Parameters other than asset references, including prompt, model and ratio. */
  args: Record<string, any>
  /**
   * Append the pinned skill version restored from the app or chosen on the node once after inserting
   * upstream text.
   */
  skill?: { slug: string; version: number; instructions: string }
  inputs: OpInput[]
  outputIds: string[]
  /**
   * Extra text outputs for downstream ports, including identity descriptions, scripts, plans and camera
   * notes.
   */
  outputText?: string
  status: 'idle' | 'running' | 'success' | 'error'
  /** Wait for the user to approve args.plan before rendering images or running dependent steps. */
  awaiting?: boolean
  progress?: number
  statusText?: string
  error?: string
  costUsd?: number
  /** Text conclusion from a scoring node or similar tool. */
  summary?: string
  collapsed?: boolean
  /** Manual output choice for downstream nodes. Empty means latest. Rerunning clears it. */
  pick?: string
  /** The latest output batch used by downstream batch ports for per-item execution. */
  lastRun?: string[]
  /** Results and elapsed time for each model run with the same inputs and parameters. */
  compare?: { startedAt: number; models: string[]; outputs: Record<string, string[]>; ms: Record<string, number>; done?: boolean }
  /** Signature of inputs and parameters at the last successful run for detecting stale results. */
  runSig?: string
  /**
   * A required template slot needs an input from outside the template. Show a waiting state and block
   * execution until the required asset is connected to avoid relying on unrelated references.
   */
  needs?: Array<{ port: string; label: string; internal: string[]; slot?: string; index?: number }>
  /** Display-only Chinese explanation for the built-in app's English prompt. */
  note?: string
}

/** Runtime generation placeholder. Omit it from saved documents. */
export interface PendingElement extends ElementBase {
  kind: 'pending'
  mediaKind: MediaKind | 'text'
  taskId: string
  /** Temporary link to the producing node. Ordinary uploads have no producer. */
  opId?: string
  /** Temporary blob URL for immediate local preview. Omit the entire transient node when saving. */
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
  /** Never reuse reference sequence numbers after deletion so earlier chat mentions remain valid. */
  seq?: Partial<Record<'image' | 'video' | 'text', number>>
  updatedAt: number
}

export function isMediaElement(el: BoardElement): el is ImageElement | VideoElement {
  return el.kind === 'image' || el.kind === 'video'
}
