import http from '@/lib/http'
import { originalImageSrc } from '@/lib/imageUrl'
import { bindWorkRun } from '@/lib/workBinding'
import { teamRequest } from './work'
import type { ServerGraph } from '@/lib/flowGraph'

/** App and talent runs continue on the server after the tab closes. The client polls for progress. */

export interface FlowValue {
  kind: 'image' | 'video' | 'text'
  url?: string
  remote_url?: string
  poster_url?: string
  text?: string
  width?: number
  height?: number
  label?: string
  role?: string
  group?: string
  view?: string
  talent_id?: string
}

export interface FlowStep {
  ref: string
  tool: string
  name?: string
  status: 'done' | 'failed'
  attempt: number
  args?: Record<string, any>
  outputs?: FlowValue[] | null
  text?: string
  result?: Record<string, any> | null
  cost_usd: number
  error?: string
  started_at: string
  finished_at: string
}

export type FlowItemStatus = 'queued' | 'running' | 'done' | 'needs_review' | 'failed' | 'cancelled'

export type FlowProgress = {
  ref: string
  text: string
  /** Zero means no percentage is available yet. */
  pct: number
  pct_source?: 'provider' | 'stage'
  draft_script?: string
  attempt?: number
  started_at?: string
  updated_at?: string
}

export interface FlowItem {
  index: number
  status: FlowItemStatus
  started_at?: string | null
  finished_at?: string | null
  review_status: 'pending' | 'approved' | 'rejected'
  inputs: Record<string, FlowValue[]>
  overrides?: Record<string, Record<string, any>> | null
  final: FlowValue[] | null
  qa: Record<string, any> | null
  error: string | null
  attempts: number
  cost_usd: number
  steps: FlowStep[] | null
  progress?: FlowProgress
  active_steps?: FlowProgress[]
  progress_events?: FlowProgress[]
}

export type FlowRunStatus = 'awaiting_confirmation' | 'queued' | 'running' | 'done' | 'failed' | 'cancelled' | 'interrupted' | 'budget'

export interface FlowRunSummary {
  viral_review_state?: 'first_take' | 'attention'
  project_id?: string
  input_cover?: string
  work_id?: string
  instance_id?: string
  work_version_id?: string
  parent_run_id?: string
  target_output_id?: string
  own_run?: boolean
  can_confirm?: boolean
  proposal?: boolean
  user_id?: string
  id: string
  app_id: string
  title: string
  status: FlowRunStatus
  total: number
  done_count: number
  failed_count: number
  cost_usd: number
  estimate_usd: number
  /** Queue position. One means next to start, zero means outside the queue. */
  queue_position?: number
  /**
   * Reserve the estimated credits when creating the run, settle each step and return any excess on
   * completion.
   */
  credits?: { reserved: number; charged: number; refunded: number; held: number }
  max_cost_usd: number
  meta: Record<string, any> | null
  created_at: string
  finished_at: string | null
  preview?: string[] | null
  /** Include the failure reason in list responses for the task center. */
  error?: string | null
}

export interface FlowRun extends FlowRunSummary {
  started_at: string | null
  nodes: Array<{ ref: string; tool: string; name?: string; args?: Record<string, any>; estimated_seconds?: number }>
  graph: ServerGraph
  items: FlowItem[]
}

export interface FlowEstimate {
  viral_preview_first?: boolean
  viral_director?: boolean
  viral_retake_once?: boolean
  items: number
  per_item_usd: number
  item_usd?: number[]
  total_usd: number
  max_cost_usd: number
  minutes: number
  credits?: number
}

export interface CreateFlowRun {
  work_id?: string
  instance_id?: string
  parent_run_id?: string
  target_output_id?: string
  target_version_id?: string
  draft_revision?: number
  proposal?: boolean
  client_request_id?: string
  app_id: string
  title: string
  graph: ServerGraph
  bindings: Record<string, FlowValue[]>
  meta?: Record<string, any>
  max_cost_usd?: number
  max_credits?: number
  project_id?: string
  /**
   * Per-item node overrides keyed by ref follow expanded item order. Spreadsheet rows can use different
   * titles and destinations.
   */
  item_overrides?: Array<Record<string, Record<string, any>>>
}

export const estimateFlowRun = async (body: CreateFlowRun, signal?: AbortSignal) =>
  http.post<any, { estimate: FlowEstimate }>('/flow-runs', { ...await bindWorkRun(body, true), dry_run: true }, { ...teamRequest(), signal, working: false })

export const createFlowRun = async (body: CreateFlowRun) => {
  const request = await bindWorkRun(body, false)
  const res = await http.post<any, { id: string; estimate: FlowEstimate; queue_position?: number }>('/flow-runs', request, teamRequest())
  window.dispatchEvent(new Event('creator:run-created')) // Refresh the task center immediately via stores/tasks.ts.
  return res
}

export const listFlowRuns = (params: { app_id?: string; limit?: number; before?: string } = {}) =>
  http.get<any, FlowRunSummary[]>('/flow-runs', { ...teamRequest(), params })

// Authenticated, read-only fallback for a stalled MP4. The header binds
// this request to the exact edit still visible in the browser.
export async function cachedViralPreview(id: string, source: string, signal: AbortSignal, progress?: (pct: number) => void,
  side: 'source' | 'output' = 'output', timeout = 15000) {
  const bytes = await http.get<unknown, ArrayBuffer>(`/flow-runs/${encodeURIComponent(id)}/viral-preview`, {
    headers: { ...teamRequest().headers, 'X-Preview-Source': source },
    params: side === 'source' ? { clip: side } : undefined,
    signal, responseType: 'arraybuffer', timeout, working: false, inlineErrors: true,
    onDownloadProgress: ({ loaded, total }) => {
      if (total) progress?.(Math.min(100, Math.floor(loaded * 100 / total)))
    },
  })
  // A proxy or older installation can reply with an HTML fallback page.
  if (bytes.byteLength < 12 || new DataView(bytes).getUint32(4) !== 0x66747970) throw new Error('Invalid MP4')
  return new Blob([bytes], { type: 'video/mp4' })
}

export const getFlowRun = (id: string, signal?: AbortSignal) => http.get<any, FlowRun>(`/flow-runs/${id}`, { ...teamRequest(), signal })

export const checkViralRun = (id: string, signal: AbortSignal) =>
  http.post<any, { url: string; viral_review: Record<string, unknown> }>(`/flow-runs/${encodeURIComponent(id)}/viral-review`,
    undefined, { ...teamRequest(), signal, timeout: 90_000, working: false, inlineErrors: true })

// Refresh the shared queue immediately, including actions from the result page.
export async function waitForRun(id: string, signal: AbortSignal, progress?: (run: FlowRun) => void) {
  for (;;) {
    signal.throwIfAborted()
    const run = await getFlowRun(id, signal)
    progress?.(run)
    if (run.status === 'done' || run.status === 'awaiting_confirmation') return run
    if (!['queued', 'running'].includes(run.status)) throw new Error(run.items.find((item) => item.error)?.error || run.error || '任务未完成，请查看任务详情')
    await new Promise((resolve) => setTimeout(resolve, 1800))
  }
}

async function updateRun(url: string, body?: unknown) {
  const result = await http.post(url, body, teamRequest())
  window.dispatchEvent(new Event('creator:run-created'))
  return result
}

export const cancelFlowRun = (id: string) => updateRun(`/flow-runs/${id}/cancel`)

export const resumeFlowRun = (id: string, maxCost?: number) =>
  updateRun(`/flow-runs/${id}/resume`, maxCost ? { max_cost_usd: maxCost } : {})

type RerunChanges = { from?: string; overrides?: Record<string, Record<string, any>> }

// Keep estimates on a separate path. Older servers must never enqueue work for a quote.
export const estimateFlowRerun = (id: string, index: number, body: RerunChanges, signal?: AbortSignal) =>
  http.post<unknown, { credits: number }>(`/flow-runs/${id}/items/${index}/rerun-estimate`, body,
    { ...teamRequest(), signal, inlineErrors: true, working: false })

export const rerunFlowItem = (id: string, index: number, body: RerunChanges & { max_credits?: number } = {}) =>
  updateRun(`/flow-runs/${id}/items/${index}/rerun`, body)

export const reviewFlowItem = (id: string, index: number, status: 'approved' | 'rejected' | 'pending') =>
  http.post(`/flow-runs/${id}/items/${index}/review`, { status }, teamRequest())

/** Fetch the results ZIP as a blob so the request includes login credentials. */
export async function downloadFlowRun(id: string, onlyApproved = false, seriesCover?: string) {
  let blob = await http.get<any, Blob>(`/flow-runs/${id}/download`, { ...teamRequest(), params: onlyApproved ? { only: 'approved' } : {}, responseType: 'blob', timeout: 120_000 })
  // Keep the server's authenticated, review-filtered ZIP. A separately
  // approved studio portrait is an input to the second run, never a final.
  if (seriesCover && !onlyApproved) {
    const source = originalImageSrc(seriesCover)
    if (!source) throw new Error('无法读取棚拍原图')
    const response = await fetch(source)
    const cover = await response.blob()
    if (!response.ok || !/^image\/(webp|png|jpeg|avif)$/.test(cover.type)) throw new Error('无法读取棚拍原图')
    const { default: JSZip } = await import('jszip')
    const zip = await JSZip.loadAsync(blob)
    zip.file('00-studio.' + cover.type.split('/')[1], cover)
    blob = await zip.generateAsync({ type: 'blob' })
  }
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `run-${id}.zip`
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 5000)
}

export interface ViralShare {
  token: string
  ttl: number
}

export async function manageViralShare(id: string, method: 'GET' | 'POST' | 'DELETE', signal?: AbortSignal) {
  return http.request<unknown, ViralShare | null>({
    url: `/flow-runs/${encodeURIComponent(id)}/video-share`, method, ...teamRequest(), signal,
    working: false, inlineErrors: true,
  })
}
