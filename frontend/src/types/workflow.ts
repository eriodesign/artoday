// ---------------- Persistence DTOs ----------------

export interface WorkflowNodeDTO {
  id?: string
  node_key: string
  type: string
  position_x: number
  position_y: number
  config_json?: any
  group_id?: string | null
  inputs?: PortSpec[]
  outputs?: PortSpec[]
  status?: WorkflowNodeStatus
  result?: WorkflowNodeResult | null
  error?: string | null
}

export interface WorkflowEdgeDTO {
  id?: string
  source_node_key: string
  target_node_key: string
  source_handle?: string | null
  target_handle?: string | null
}

export interface WorkflowViewport {
  x: number
  y: number
  zoom: number
}

export interface WorkflowMetadata {
  name?: string
  version?: number
  updatedAt?: string
}

export interface WorkflowJSONNode {
  id: string
  type: string
  position: { x: number; y: number }
  data: Record<string, any>
  inputs: PortSpec[]
  outputs: PortSpec[]
  status: WorkflowNodeStatus
  result: WorkflowNodeResult | null
}

export interface GroupPortMapping {
  groupPortKey: string
  nodeKey: string
  nodeHandle: string
}

export interface GroupConfigMapping {
  groupFieldKey: string
  nodeKey: string
  fieldKey: string
}

export interface WorkflowGroupDefinition {
  id: string
  name: string
  nodes: WorkflowJSONNode[]
  edges: WorkflowJSONEdge[]
  inputs: PortSpec[]
  outputs: PortSpec[]
  config?: ConfigField[]
  inputMap: GroupPortMapping[]
  outputMap: GroupPortMapping[]
  configMap?: GroupConfigMapping[]
  bounds: { x: number; y: number; width: number; height: number }
  metadata?: WorkflowMetadata
}

export interface WorkflowJSONEdge {
  id: string
  source: string
  sourceHandle: string | null
  target: string
  targetHandle: string | null
}

export interface WorkflowJSON {
  nodes: WorkflowJSONNode[]
  edges: WorkflowJSONEdge[]
  groups: WorkflowGroupDefinition[]
  viewport: WorkflowViewport
  metadata: WorkflowMetadata
}

export interface AppExposedInput {
  node_key: string
  field_key: string
  label: string
  kind?: 'text' | 'textarea' | 'number' | 'select' | 'asset_picker' | 'brand_kit_picker'
}

export interface AppConfig {
  title?: string
  description?: string
  exposed_inputs?: AppExposedInput[]
  output_node_keys?: string[]
}

export interface WorkflowPayload {
  workflow: {
    id: string
    project_id: string
    name: string
    is_app?: number
    app_config_json?: AppConfig | null
  }
  nodes: WorkflowNodeDTO[]
  edges: WorkflowEdgeDTO[]
}

// ---------------- Ports ----------------
// Mirror backend/app/workflow/PortType.php — keep in sync.

export type PortType =
  | 'text'
  | 'prompt'
  | 'image'
  | 'mask'
  | 'video'
  | 'audio'
  | 'model'
  | 'lora'
  | 'style'
  | 'brand'
  | 'color_palette'
  | 'json'
  | 'canvas'
  | 'file'

export interface PortSpec {
  key: string
  type: PortType
  label: string
  required?: boolean
  accepts?: PortType[]
}

/** Port handle stroke color encodes the port type. Figma-style accents. */
export const PORT_COLORS: Record<PortType, string> = {
  text: '#71717a',
  prompt: '#14b8a6',
  image: '#16e89c',
  mask: '#64748b',
  video: '#f97316',
  audio: '#06b6d4',
  model: '#22c55e',
  lora: '#84cc16',
  style: '#eab308',
  brand: '#d97706',
  color_palette: '#14b8a6',
  json: '#94a3b8',
  canvas: '#0d99ff',
  file: '#f59e0b',
}

/** Chinese labels for ports, used in node cards + popovers. */
export const PORT_LABELS: Record<PortType, string> = {
  text: '文本',
  prompt: '提示词',
  image: '图像',
  mask: '蒙版',
  video: '视频',
  audio: '音频',
  model: '模型',
  lora: 'LoRA',
  style: '风格',
  brand: '品牌',
  color_palette: '色板',
  json: 'JSON',
  canvas: '画布',
  file: '文件',
}

// ---------------- Node config form schema ----------------

export type ConfigField =
  | { key: string; label: string; kind: 'text'; placeholder?: string; default?: string }
  | { key: string; label: string; kind: 'textarea'; placeholder?: string; rows?: number; default?: string }
  // model_picker: dropdown of curated models from NODE_CATALOG that share the
  // node's capability.kind + modality. Value is `provider/api-id` (or any
  // custom string for a custom selection). The spec defines the default.
  | { key: string; label: string; kind: 'model_picker'; default?: string }
  | { key: string; label: string; kind: 'number'; min?: number; max?: number; step?: number; default?: number }
  | { key: string; label: string; kind: 'slider'; min: number; max: number; step?: number; default?: number }
  | { key: string; label: string; kind: 'checkbox'; default?: boolean }
  | { key: string; label: string; kind: 'seed'; default?: number; randomDefault?: boolean }
  | { key: string; label: string; kind: 'dimension_pair'; default?: { width: number; height: number }; lockAspectDefault?: boolean }
  | { key: string; label: string; kind: 'crop_box'; default?: { x: number; y: number; width: number; height: number } }
  | { key: string; label: string; kind: 'aspect_ratio_select'; options: Array<{ value: string; label: string }>; default?: string }
  | { key: string; label: string; kind: 'file_list'; accept?: 'image' | 'video' | 'any'; multiple?: boolean }
  | { key: string; label: string; kind: 'select'; options: Array<{ value: string; label: string }>; default?: string }
  | { key: string; label: string; kind: 'color'; default?: string }
  | { key: string; label: string; kind: 'color_list'; default?: string[] }
  | { key: string; label: string; kind: 'asset_picker'; accept?: 'image' | 'video' | 'any' }
  | { key: string; label: string; kind: 'brand_kit_picker' }

// ---------------- NodeSpec ----------------

export interface NodeSpec {
  type: string
  category: 'input' | 'generate' | 'process' | 'output' | 'group'
  shortcut?: 'quick' | 'toolbox' | 'text_model' | 'image_model' | 'video_model' | 'three_d_model' | 'community_model'
  section?: string
  label: string
  icon: string
  description: string
  inputs: PortSpec[]
  outputs: PortSpec[]
  config?: ConfigField[]
  executor: 'in_process' | 'worker'
  capability?: { kind: string; modality: 'image' | 'video' | 'llm' }
  credits: { min: number; max?: number; formula?: string }
  retry?: { max: number; backoffMs: number }
  enabled?: boolean
  sort_order?: number
  admin?: {
    managed?: boolean
    editable?: boolean
    version?: number
    updated_at?: string
    group?: WorkflowGroupDefinition
  }
}

export type WorkflowNodeStatus = 'idle' | 'waiting' | 'running' | 'success' | 'failed' | 'cancelled'

export interface WorkflowNodeResult {
  text?: string
  imageUrl?: string
  videoUrl?: string
  fileUrl?: string
  colors?: string[]
  json?: unknown
}

export const WORKFLOW_STATUS_COLORS: Record<WorkflowNodeStatus, string> = {
  idle: '#75758a',
  waiting: '#a3a3a3',
  running: '#5690f6',
  success: '#22c55e',
  failed: '#ff7759',
  cancelled: '#f59e0b',
}

export const WORKFLOW_STATUS_LABELS: Record<WorkflowNodeStatus, string> = {
  idle: '空闲',
  waiting: '等待中',
  running: '运行中',
  success: '成功',
  failed: '失败',
  cancelled: '已取消',
}

// ---------------- Run-time DTOs ----------------

export type NodeRunStatus = 'pending' | 'queued' | 'running' | 'success' | 'failed' | 'skipped'

export const STATUS_COLORS: Record<NodeRunStatus, string> = {
  pending: '#75758a',
  queued: '#1863dc',
  running: '#1863dc',
  success: '#12824a',
  failed: '#ff7759',
  skipped: '#93939f',
}

export const STATUS_LABELS: Record<NodeRunStatus, string> = {
  pending: '待运行',
  queued: '排队',
  running: '运行中',
  success: '完成',
  failed: '失败',
  skipped: '跳过',
}

export interface NodeRunDTO {
  id: string
  run_id: string
  node_key: string
  node_type: string
  status: NodeRunStatus
  input_json?: any
  output_json?: any
  started_at?: string | null
  finished_at?: string | null
  duration_ms?: number | null
  credits_used?: number | null
  retry_count?: number | null
  error_text?: string | null
  // Frontend-only: running text built up from streaming LLM chunks. Cleared
  // when the run terminates and output_json is written. Backend never reads it.
  partial_text?: string
}

export interface WorkflowRunDTO {
  id: string
  workflow_id: string
  project_id: string
  triggered_by: number | null
  scope: 'full' | 'partial' | 'single'
  status: 'queued' | 'running' | 'success' | 'partial_failed' | 'failed' | 'canceled'
  started_at?: string | null
  finished_at?: string | null
  total_credits_used?: number | null
  error_text?: string | null
  created_at?: string
  node_runs?: NodeRunDTO[]
}

// ---------------- Port compatibility ----------------

/**
 * Source → target port type compatibility. Exact match always works; a few
 * widening conversions are allowed (single image into image[] list).
 */
export function portsCompatible(sourceType: PortType, targetType: PortType): boolean {
  if (sourceType === targetType) return true
  if (sourceType === 'text' && targetType === 'prompt') return true
  if (sourceType === 'prompt' && targetType === 'text') return true
  if (sourceType === 'image' && ['image', 'mask'].includes(targetType)) return true
  if (sourceType === 'brand' && ['brand', 'style'].includes(targetType)) return true
  if (sourceType === 'color_palette' && ['style', 'color_palette'].includes(targetType)) return true
  return false
}

export function portAccepts(sourceType: PortType, target: PortSpec): boolean {
  return portsCompatible(sourceType, target.type) || !!target.accepts?.includes(sourceType)
}
