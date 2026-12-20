import { getWorkflowRun, runWorkflowNode } from '@/api/workflowRun'
import type { NodeRunDTO, WorkflowNodeResult } from '@/types/workflow'

export interface RunOptions {
  /** Polling cadence in ms. Default 1500 — short enough to feel live, long
   * enough that t2v jobs don't hammer the backend over the 1-3 min they
   * typically take. */
  pollIntervalMs?: number
  /** Hard cap. Default 5 minutes. Video providers may exceed this; callers
   * doing video should override. */
  timeoutMs?: number
  /** Called every time a fresh node_run row is fetched. Lets the store wire
   * intermediate progress to the UI (e.g. show queued vs running). */
  onTick?: (nodeRun: NodeRunDTO) => void
}

/**
 * Trigger a single-node re-run on the backend and resolve when it terminates.
 * The backend's WorkflowExecutor enqueues a `workflow_node` task to Redis; the
 * Python worker pops it, calls the provider, and HTTP-callbacks back into PHP
 * which writes the node_run row we poll here.
 */
export async function runNodeAndWait(
  workflowId: string,
  nodeKey: string,
  options: RunOptions = {},
): Promise<WorkflowNodeResult> {
  const submission = await runWorkflowNode(workflowId, nodeKey)
  const runId = submission.run_id
  if (!runId) {
    throw new Error('运行未创建：后端未返回 run_id')
  }

  const interval = Math.max(500, options.pollIntervalMs ?? 1500)
  const deadline = Date.now() + Math.max(10_000, options.timeoutMs ?? 5 * 60_000)

  while (Date.now() < deadline) {
    await delay(interval)
    const run = await getWorkflowRun(runId)
    const nodeRun = run.node_runs?.find((r) => r.node_key === nodeKey)
    if (!nodeRun) continue
    options.onTick?.(nodeRun)
    if (nodeRun.status === 'success') {
      return outputToResult(nodeRun.output_json ?? {})
    }
    if (nodeRun.status === 'failed') {
      throw new Error(nodeRun.error_text || '节点运行失败')
    }
    if (nodeRun.status === 'skipped') {
      throw new Error('节点已跳过')
    }
  }
  throw new Error('节点运行超时')
}

/**
 * Convert the worker's output_json envelope (see worker/tasks/workflow_node.py
 * `_result_to_output`) into the WorkflowNodeResult the store + node UI expect.
 *
 * The worker's envelope is broader than WorkflowNodeResult — we preserve the
 * full payload under `json` so node configuration screens (model picker,
 * provider badge, etc.) can read fields we don't promote.
 */
export function outputToResult(output: Record<string, any>): WorkflowNodeResult {
  if (!output || typeof output !== 'object') return { json: output }

  const result: WorkflowNodeResult = { json: output }
  const type = String(output.type ?? '')

  if (type === 'image' || type === 'image[]') {
    const first = Array.isArray(output.images) ? output.images[0] : null
    const url = output.url || first?.url || ''
    if (url) {
      result.imageUrl = url
      result.fileUrl = url
    }
    if (output.text) result.text = String(output.text)
  } else if (type === 'video') {
    const url = output.video_url || output.url || ''
    if (url) {
      result.videoUrl = url
      result.fileUrl = url
    }
    if (output.text) result.text = String(output.text)
  } else if (type === 'text') {
    if (output.text) result.text = String(output.text)
  } else if (type === 'color_palette') {
    if (Array.isArray(output.colors)) result.colors = output.colors as string[]
  } else {
    // Unknown envelope — try opportunistic promotion of common fields so
    // downstream nodes still get a usable payload.
    if (output.imageUrl || output.url) result.imageUrl = output.imageUrl ?? output.url
    if (output.videoUrl) result.videoUrl = output.videoUrl
    if (output.fileUrl) result.fileUrl = output.fileUrl
    if (output.text) result.text = String(output.text)
  }
  return result
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}
