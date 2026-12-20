import http from '@/lib/http'
import type {
  AppConfig, WorkflowEdgeDTO, WorkflowJSONEdge, WorkflowJSONNode,
  WorkflowGroupDefinition, WorkflowMetadata, WorkflowNodeDTO, WorkflowPayload, WorkflowViewport,
} from '@/types/workflow'

export const getProjectWorkflow = (projectId: string) =>
  http.get<WorkflowPayload, WorkflowPayload>(`/projects/${projectId}/workflow`)

export const saveProjectWorkflow = (
  projectId: string,
  data: {
    name?: string
    nodes: Array<WorkflowNodeDTO | WorkflowJSONNode>
    edges: Array<WorkflowEdgeDTO | WorkflowJSONEdge>
    viewport?: WorkflowViewport
    metadata?: WorkflowMetadata
    groups?: WorkflowGroupDefinition[]
  },
) =>
  http.post<{ workflow_id: string }, { workflow_id: string }>(
    `/projects/${projectId}/workflow/save`,
    {
      ...data,
      nodes: data.nodes.map((node) => {
        const anyNode = node as any
        return {
          ...anyNode,
          id: anyNode.id ?? anyNode.node_key,
          node_key: anyNode.node_key ?? anyNode.id,
          type: anyNode.type,
          position: anyNode.position ?? { x: anyNode.position_x, y: anyNode.position_y },
          position_x: anyNode.position_x ?? anyNode.position?.x ?? 0,
          position_y: anyNode.position_y ?? anyNode.position?.y ?? 0,
          data: anyNode.data ?? anyNode.config_json ?? {},
          config: anyNode.config ?? anyNode.config_json ?? anyNode.data ?? {},
        }
      }),
      edges: data.edges.map((edge) => {
        const anyEdge = edge as any
        const source = anyEdge.source ?? anyEdge.source_node_key
        const target = anyEdge.target ?? anyEdge.target_node_key
        const sourceHandle = anyEdge.sourceHandle ?? anyEdge.source_handle ?? null
        const targetHandle = anyEdge.targetHandle ?? anyEdge.target_handle ?? null
        return {
          ...anyEdge,
          id: anyEdge.id ?? `${source}:${sourceHandle ?? ''}->${target}:${targetHandle ?? ''}`,
          source,
          source_node_key: source,
          sourceHandle,
          source_handle: sourceHandle,
          target,
          target_node_key: target,
          targetHandle,
          target_handle: targetHandle,
        }
      }),
    },
  )

export const updateWorkflowApp = (
  workflowId: string,
  patch: { is_app?: 0 | 1; app_config_json?: AppConfig | null },
) =>
  http.post<{ id: string }, { id: string }>(`/workflows/${workflowId}/app`, patch)
