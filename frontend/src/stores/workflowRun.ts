import { create } from 'zustand'
import * as api from '@/api/workflowRun'
import { subscribeRun } from '@/lib/workflowRunWs'
import { refreshCredits } from '@/components/workflow/CreditsBadge'
import type { NodeRunDTO, NodeRunStatus, WorkflowRunDTO } from '@/types/workflow'

// Module-level so each beginRun cleanly tears down the previous run's WS
// without us having to thread the handle through every callsite.
let activeWsUnsub: (() => void) | null = null

// Registered by stores/workflow.ts to avoid circular ESM imports.
type NodeRunSyncListener = (nodeKey: string, nr: NodeRunDTO) => void
let nodeRunSyncListener: NodeRunSyncListener | null = null

export function registerNodeRunSyncListener(fn: NodeRunSyncListener | null) {
  nodeRunSyncListener = fn
}

interface WorkflowRunState {
  currentRunId: string | null
  runStatus: WorkflowRunDTO['status'] | null
  runError: string | null
  wsConnected: boolean
  nodeRunsMap: Record<string, NodeRunDTO>
  startedAt: string | null
  finishedAt: string | null

  isRunning: () => boolean
  isTerminal: () => boolean

  setWsConnected: (connected: boolean) => void
  reset: () => void
  beginRun: (runId: string) => void
  applySnapshot: (snap: WorkflowRunDTO) => void
  patchNode: (nodeKey: string, patch: Partial<NodeRunDTO>) => void
  patchRun: (
    patch: Partial<Pick<WorkflowRunDTO, 'status' | 'error_text' | 'started_at' | 'finished_at'>>,
  ) => void

  startRun: (workflowId: string) => Promise<string>
  startNodeRun: (workflowId: string, nodeKey: string) => Promise<string>
  refresh: () => Promise<WorkflowRunDTO | null>
  cancel: () => Promise<void>
}

const TERMINAL = new Set(['success', 'failed', 'partial_failed', 'canceled'])

export const useWorkflowRunStore = create<WorkflowRunState>((set, get) => ({
  currentRunId: null,
  runStatus: null,
  runError: null,
  wsConnected: false,
  nodeRunsMap: {},
  startedAt: null,
  finishedAt: null,

  isRunning() {
    const s = get().runStatus
    return s === 'queued' || s === 'running'
  },
  isTerminal() {
    const s = get().runStatus
    return s != null && TERMINAL.has(s)
  },

  setWsConnected(connected) {
    set({ wsConnected: connected })
  },

  reset() {
    if (activeWsUnsub) { activeWsUnsub(); activeWsUnsub = null }
    set({
      currentRunId: null, runStatus: null, runError: null, wsConnected: false,
      nodeRunsMap: {}, startedAt: null, finishedAt: null,
    })
  },

  beginRun(runId) {
    if (activeWsUnsub) activeWsUnsub()
    activeWsUnsub = subscribeRun(runId)
    set({
      currentRunId: runId, runStatus: 'queued', runError: null,
      nodeRunsMap: {}, startedAt: null, finishedAt: null,
    })
  },

  applySnapshot(snap) {
    const id = get().currentRunId
    if (id != null && snap.id !== id) return
    const map: Record<string, NodeRunDTO> = {}
    for (const nr of snap.node_runs ?? []) {
      map[nr.node_key] = nr
      nodeRunSyncListener?.(nr.node_key, nr)
    }
    set({
      currentRunId: snap.id,
      runStatus: snap.status,
      runError: snap.error_text ?? null,
      startedAt: snap.started_at ?? null,
      finishedAt: snap.finished_at ?? null,
      nodeRunsMap: map,
    })
    if (TERMINAL.has(snap.status)) {
      if (activeWsUnsub) { activeWsUnsub(); activeWsUnsub = null }
      refreshCredits()
    }
  },

  patchNode(nodeKey, patch) {
    let nextNodeRun: NodeRunDTO | null = null
    set((s) => {
      const prev: NodeRunDTO = s.nodeRunsMap[nodeKey] ?? {
        id: 0,
        run_id: s.currentRunId ?? 0,
        node_key: nodeKey,
        node_type: '',
        status: 'pending' as NodeRunStatus,
      }
      nextNodeRun = { ...prev, ...patch }
      return { nodeRunsMap: { ...s.nodeRunsMap, [nodeKey]: nextNodeRun } }
    })
    if (nextNodeRun) {
      nodeRunSyncListener?.(nodeKey, nextNodeRun)
    }
  },

  patchRun(patch) {
    set((s) => ({
      runStatus: patch.status !== undefined ? patch.status : s.runStatus,
      runError: patch.error_text !== undefined ? patch.error_text : s.runError,
      startedAt: patch.started_at !== undefined ? patch.started_at : s.startedAt,
      finishedAt: patch.finished_at !== undefined ? patch.finished_at : s.finishedAt,
    }))
    if (patch.status && TERMINAL.has(patch.status)) {
      if (activeWsUnsub) {
        activeWsUnsub()
        activeWsUnsub = null
      }
      refreshCredits()
    }
  },

  async startRun(workflowId) {
    const resp = await api.runWorkflow(workflowId)
    get().beginRun(resp.run_id)
    return resp.run_id
  },

  async startNodeRun(workflowId, nodeKey) {
    const resp = await api.runWorkflowNode(workflowId, nodeKey)
    get().beginRun(resp.run_id)
    return resp.run_id
  },

  async refresh() {
    const id = get().currentRunId
    if (id == null) return null
    const snap = await api.getWorkflowRun(id)
    get().applySnapshot(snap)
    return snap
  },

  async cancel() {
    const id = get().currentRunId
    if (id == null) return
    await api.cancelWorkflowRun(id)
    if (activeWsUnsub) { activeWsUnsub(); activeWsUnsub = null }
    set({ runStatus: 'canceled', wsConnected: false })
  },
}))
