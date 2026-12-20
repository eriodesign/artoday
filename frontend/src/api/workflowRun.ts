import http from '@/lib/http'
import type { WorkflowRunDTO, NodeRunDTO } from '@/types/workflow'

export const runWorkflow = (workflowId: string) =>
  http.post<{ run_id: string; status: string }, { run_id: string; status: string }>(
    `/workflow/${workflowId}/run`,
  )

export const runWorkflowNode = (workflowId: string, nodeKey: string) =>
  http.post<{ run_id: string; status: string }, { run_id: string; status: string }>(
    `/workflow/${workflowId}/node/${encodeURIComponent(nodeKey)}/run`,
  )

export const getWorkflowRun = (runId: string) =>
  http.get<WorkflowRunDTO, WorkflowRunDTO>(`/workflow/runs/${runId}`)

export const cancelWorkflowRun = (runId: string) =>
  http.post<{ canceled: boolean }, { canceled: boolean }>(`/workflow/runs/${runId}/cancel`)

export const listWorkflowRuns = (params: {
  projectId: string; workflowId?: string; status?: string; limit?: number; offset?: number;
}) =>
  http.get<WorkflowRunDTO[], WorkflowRunDTO[]>('/workflow/runs', {
    params: {
      project_id: params.projectId,
      workflow_id: params.workflowId,
      status: params.status,
      limit: params.limit,
      offset: params.offset,
    },
  } as any)

export type { WorkflowRunDTO, NodeRunDTO }
