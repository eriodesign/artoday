import http from '@/lib/http'
import type { NodeSpec } from '@/types/workflow'

export interface NodeCategoryDTO {
  key: string
  label: string
  color: string
}

export interface NodeCatalogResponse {
  categories: NodeCategoryDTO[]
  nodes: NodeSpec[]
}

export const fetchNodeCatalog = () =>
  http.get<NodeCatalogResponse, NodeCatalogResponse>('/node-catalog')

export interface AdminNodeDefinitionsResponse {
  nodes: NodeSpec[]
}

export const fetchAdminNodeDefinitions = () =>
  http.get<AdminNodeDefinitionsResponse, AdminNodeDefinitionsResponse>('/admin/node-definitions')

export const saveAdminNodeDefinition = (type: string, spec: NodeSpec & { enabled?: boolean; sort_order?: number }) =>
  http.put<NodeSpec, NodeSpec>(`/admin/node-definitions/${encodeURIComponent(type)}`, { spec })

export const deleteAdminNodeDefinition = (type: string) =>
  http.delete<{ deleted: boolean }, { deleted: boolean }>(`/admin/node-definitions/${encodeURIComponent(type)}`)
