import { wholeCredits } from '@/lib/credits'
import { normalizeModels, modelDisplay } from '@/lib/models'
import { useAuthStore } from './auth'
import { create } from 'zustand'
import { fetchNodeCatalog, type NodeCategoryDTO } from '@/api/nodeCatalog'
import {
  fetchRustAIModels, fetchRustAIStatus,
  type RustAIModel, type RustAIStatus,
} from '@/api/providers'
import { NODE_CATALOG, NODE_CATEGORIES } from '@/data/nodeCatalog'
import type { NodeSpec } from '@/types/workflow'

function withPublicLabels(raw: RustAIModel[]) {
  const labels = new Map(normalizeModels(raw.map(m => ({ ...m, code: m.code || m.id })))
    .map(m => [m.code, modelDisplay(m)]))
  return raw.map(m => ({ ...m, display_name: labels.get(m.code || m.id) ?? '' }))
}

interface NodeCatalogState {
  categories: NodeCategoryDTO[]
  nodes: NodeSpec[]
  byType: Record<string, NodeSpec>
  rustModels: RustAIModel[]
  rustStatus: RustAIStatus | null
  loaded: boolean
  loading: boolean
  load: () => Promise<void>
  refreshRustAI: (force?: boolean) => Promise<void>
  spec: (type: string) => NodeSpec | undefined
}

function indexByType(nodes: NodeSpec[]): Record<string, NodeSpec> {
  const out: Record<string, NodeSpec> = {}
  for (const n of nodes) out[n.type] = n
  return out
}

const fallbackCategories: NodeCategoryDTO[] = NODE_CATEGORIES.map((c) => ({ ...c }))

function mergeManagedNodes(base: NodeSpec[], remote: NodeSpec[] = []): NodeSpec[] {
  const merged = new Map(base.map((node) => [node.type, node]))
  for (const node of remote) {
    if ((node as any).enabled === false) {
      merged.delete(node.type)
      continue
    }
    if (!(node as any).admin?.managed) continue
    merged.set(node.type, { ...merged.get(node.type), ...node })
  }
  return [...merged.values()].map(node => ({
    ...node,
    credits: {
      ...node.credits,
      min: wholeCredits(node.credits?.min ?? 0),
      max: node.credits?.max == null ? undefined : wholeCredits(node.credits.max),
    },
  }))
}

export const useNodeCatalogStore = create<NodeCatalogState>((set, get) => ({
  categories: fallbackCategories,
  nodes: NODE_CATALOG,
  byType: indexByType(NODE_CATALOG),
  rustModels: [],
  rustStatus: null,
  loaded: false,
  loading: false,

  async load() {
    if (get().loaded || get().loading) return
    set({ loading: true })
    try {
      const [remote, rustModelsResp, rustStatusResp] = await Promise.allSettled([
        fetchNodeCatalog(),
        fetchRustAIModels(),
        fetchRustAIStatus(),
      ])
      const nodes = remote.status === 'fulfilled'
        ? mergeManagedNodes(NODE_CATALOG, remote.value.nodes)
        : NODE_CATALOG
      const rawModels = rustModelsResp.status === 'fulfilled'
        ? (rustModelsResp.value.models ?? [])
        : []
      const rustModels = withPublicLabels(rawModels)
      const rustStatus = rustStatusResp.status === 'fulfilled'
        ? rustStatusResp.value
        : null
      set({
        categories: fallbackCategories,
        nodes,
        byType: indexByType(nodes),
        rustModels,
        rustStatus,
        loaded: true,
      })
    } catch {
      set({ loaded: true })
    } finally {
      set({ loading: false })
    }
  },

  async refreshRustAI(force = false) {
    const [modelsRes, statusRes] = await Promise.allSettled([
      fetchRustAIModels(undefined, force),
      fetchRustAIStatus(),
    ])
    set((s) => ({
      rustModels: modelsRes.status === 'fulfilled' ? withPublicLabels(modelsRes.value.models ?? []) : s.rustModels,
      rustStatus: statusRes.status === 'fulfilled' ? statusRes.value : s.rustStatus,
    }))
  },

  spec(type) {
    return get().byType[type]
  },
}))

useAuthStore.subscribe(({ token }, previous) => {
  if (token !== previous.token) {
    useNodeCatalogStore.setState({
      categories: fallbackCategories,
      nodes: NODE_CATALOG,
      byType: indexByType(NODE_CATALOG),
      rustModels: [],
      rustStatus: null,
      loaded: false,
      loading: false,
    })
  }
})

export { mergeManagedNodes, indexByType }
