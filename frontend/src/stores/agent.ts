import { create } from 'zustand'
import { nanoid } from 'nanoid'
import { toast } from '@/lib/toast'
import { streamAGUI, type AGUIEvent } from '@/lib/aguiClient'
import { useWorkflowStore } from '@/stores/workflow'
import { useWorkflowSelectionStore } from '@/stores/workflowSelection'
import { useNodeCatalogStore } from '@/stores/nodeCatalog'
import type { WorkflowEdgeDTO, WorkflowNodeDTO, WorkflowNodeResult } from '@/types/workflow'

export interface AgentAttachment {
  id: string
  kind: 'image' | 'video' | 'text'
  name: string
  url: string
}

export type AgentMessagePart =
  | {
      type: 'reasoning'
      id: string
      text: string
      done: boolean
      startedAt: number
      finishedAt?: number
    }
  | {
      type: 'text'
      id: string
      text: string
      done: boolean
    }
  | {
      type: 'tool_call'
      toolCallId: string
      toolName: string
      title: string
      args: Record<string, any>
      status: 'running' | 'success' | 'error'
      progressText?: string
      percent?: number
      result?: Record<string, any> | null
      error?: string
    }
  | {
      type: 'confirmation'
      toolCallId: string
      toolName: string
      title: string
      description: string
      args: Record<string, any>
      decision: 'pending' | 'approved' | 'rejected'
    }

export interface AgentMessage {
  id: string
  role: 'user' | 'assistant'
  createdAt: number
  text?: string
  attachments?: AgentAttachment[]
  parts: AgentMessagePart[]
}

export interface AgentPreferences {
  textModel: string
  imageModel: string
  videoModel: string
  aspectRatio: string
  resolution: string
  count: number
  duration: number
  generateAudio: boolean
}

export type AgentControlMode = 'auto' | 'confirm'
export type AgentModeHint = 'auto' | 'text' | 'image' | 'video' | 'workflow'
export type WorkspaceMode = 'studio' | 'canvas'

interface PendingHomeLaunch {
  prompt: string
  modeHint: AgentModeHint
}

interface AgentState {
  threadId: string
  messages: AgentMessage[]
  status: 'idle' | 'streaming'
  controlMode: AgentControlMode
  modeHint: AgentModeHint
  workspaceMode: WorkspaceMode
  showMinimap: boolean
  pendingLaunch: PendingHomeLaunch | null
  panelTab: 'agent' | 'tasks'
  panelCollapsed: boolean
  preferences: AgentPreferences
  draftPrompt: string
  activeReference: AgentAttachment | null

  setWorkspaceMode: (mode: WorkspaceMode) => void
  toggleMinimap: () => void
  queueLaunchPrompt: (prompt: string, modeHint?: AgentModeHint) => void
  consumeLaunchPrompt: () => PendingHomeLaunch | null
  setPanelTab: (tab: 'agent' | 'tasks') => void
  setPanelCollapsed: (collapsed: boolean) => void
  setControlMode: (mode: AgentControlMode) => void
  setModeHint: (hint: AgentModeHint) => void
  setPreferences: (patch: Partial<AgentPreferences>) => void
  setDraftPrompt: (text: string) => void
  setActiveReference: (att: AgentAttachment | null) => void

  sendMessage: (
    text: string,
    opts?: { attachments?: AgentAttachment[]; modeHint?: AgentModeHint },
  ) => Promise<void>
  runQuickTool: (
    toolName: string,
    args: Record<string, any>,
    userSummary: string,
  ) => Promise<void>
  approveConfirmation: (
    msgId: string,
    toolCallId: string,
    editedArgs: Record<string, any>,
  ) => Promise<void>
  rejectConfirmation: (msgId: string, toolCallId: string) => void
  stop: () => void
  clearThread: () => void
}

let activeAbort: AbortController | null = null

function extractNodeMedia(node: WorkflowNodeDTO): { imageUrl?: string; videoUrl?: string; text?: string } {
  const res = node.result as WorkflowNodeResult | null | undefined
  const cfg = node.config_json ?? {}
  let imageUrl: string | undefined = res?.imageUrl
  let videoUrl: string | undefined = res?.videoUrl
  let text: string | undefined = res?.text

  if (res?.json && typeof res.json === 'object') {
    const raw = res.json as Record<string, any>
    if (!imageUrl && typeof raw.image_url === 'string') imageUrl = raw.image_url
    if (!videoUrl && typeof raw.video_url === 'string') videoUrl = raw.video_url
    if (!text && typeof raw.text === 'string') text = raw.text
  }
  if (!imageUrl && Array.isArray(cfg.files) && cfg.files[0]?.url) {
    const u = String(cfg.files[0].url)
    if (u.startsWith('data:video/') || u.endsWith('.mp4')) videoUrl = u
    else imageUrl = u
  }
  if (!text) {
    const cand = cfg.text ?? cfg.prompt ?? ''
    if (typeof cand === 'string' && cand.trim()) text = cand.trim()
  }
  return { imageUrl, videoUrl, text }
}

export function buildCanvasContextPayload() {
  const wf = useWorkflowStore.getState()
  const sel = useWorkflowSelectionStore.getState().selectedNodeKeys
  const byType = useNodeCatalogStore.getState().byType

  return {
    workflow_id: wf.workflowId ?? 0,
    selected_node_keys: sel,
    nodes: wf.nodes.map((n) => {
      const media = extractNodeMedia(n)
      return {
        node_key: n.node_key,
        type: n.type,
        label: byType[n.type]?.label ?? n.type,
        status: n.status ?? 'idle',
        text: media.text,
        image_url: media.imageUrl,
        video_url: media.videoUrl,
        config: n.config_json,
      }
    }),
  }
}

function nextNodePosition(nodes: WorkflowNodeDTO[], sourceNodeKey?: string): { x: number; y: number } {
  if (sourceNodeKey) {
    const src = nodes.find((n) => n.node_key === sourceNodeKey)
    if (src) {
      return { x: Math.round(src.position_x + 620), y: Math.round(src.position_y) }
    }
  }
  if (nodes.length === 0) return { x: 100, y: 120 }
  let maxX = 0
  let avgY = 120
  for (const n of nodes) {
    if (n.position_x > maxX) maxX = n.position_x
    avgY = n.position_y
  }
  return { x: Math.round(maxX + 620), y: Math.round(avgY) }
}

function applyStateDeltaToCanvas(ops: Array<Record<string, any>>) {
  const wf = useWorkflowStore.getState()
  const byType = useNodeCatalogStore.getState().byType
  let nodes = [...wf.nodes]
  let edges = [...wf.edges]
  let lastAddedKey: string | null = null
  let changed = false

  for (const op of ops) {
    if (op.op === 'add_node' && op.node) {
      const raw = op.node as Record<string, any>
      const nodeKey = String(raw.node_key || `node_${nanoid(6)}`)
      const type = String(raw.type || 'rust_ai_llm')
      const spec = byType[type]
      const selFirst = useWorkflowSelectionStore.getState().selectedNodeKeys[0]
      const pos = typeof raw.position_x === 'number' && typeof raw.position_y === 'number'
        ? { x: raw.position_x, y: raw.position_y }
        : nextNodePosition(nodes, selFirst)

      const dto: WorkflowNodeDTO = {
        node_key: nodeKey,
        type,
        position_x: pos.x,
        position_y: pos.y,
        config_json: (raw.config_json as Record<string, any>) ?? {},
        inputs: spec?.inputs,
        outputs: spec?.outputs,
        status: (raw.status as any) ?? 'idle',
        result: (raw.result as WorkflowNodeResult) ?? null,
        error: null,
      }
      const existingIdx = nodes.findIndex((n) => n.node_key === nodeKey)
      if (existingIdx >= 0) {
        nodes[existingIdx] = { ...nodes[existingIdx], ...dto }
      } else {
        nodes.push(dto)
      }
      lastAddedKey = nodeKey
      changed = true
    } else if (op.op === 'add_edge' && op.edge) {
      const e = op.edge as Record<string, any>
      const src = String(e.source_node_key || '')
      const tgt = String(e.target_node_key || '')
      if (src && tgt && nodes.some((n) => n.node_key === src) && nodes.some((n) => n.node_key === tgt)) {
        const exists = edges.some((x) => x.source_node_key === src && x.target_node_key === tgt)
        if (!exists) {
          edges.push({
            source_node_key: src,
            target_node_key: tgt,
            source_handle: e.source_handle ?? null,
            target_handle: e.target_handle ?? null,
          } satisfies WorkflowEdgeDTO)
          changed = true
        }
      }
    } else if (op.op === 'update_node' && op.node_key && op.patch) {
      const nk = String(op.node_key)
      wf.updateNodeConfig(nk, op.patch as Record<string, any>)
      lastAddedKey = nk
      toast.success(`已更新节点 ${nk} 参数`)
    } else if ((op.op === 'append_graph' || op.op === 'replace_graph') && Array.isArray(op.nodes)) {
      const isReplace = op.op === 'replace_graph'
      const baseNodes = isReplace ? [] : [...nodes]
      const baseEdges = isReplace ? [] : [...edges]
      const offsetX = isReplace || baseNodes.length === 0
        ? 0
        : Math.max(...baseNodes.map((n) => n.position_x)) + 640

      const keyMap = new Map<string, string>()
      for (const raw of op.nodes as Array<Record<string, any>>) {
        const origKey = String(raw.node_key || raw.key || `n_${nanoid(5)}`)
        const finalKey = baseNodes.some((n) => n.node_key === origKey)
          ? `${origKey}_${nanoid(4)}`
          : origKey
        keyMap.set(origKey, finalKey)
        const type = String(raw.type || 'rust_ai_llm')
        const spec = byType[type]
        baseNodes.push({
          node_key: finalKey,
          type,
          position_x: Number(raw.position_x ?? 80) + offsetX,
          position_y: Number(raw.position_y ?? 140),
          config_json: (raw.config_json as Record<string, any>) ?? {},
          inputs: spec?.inputs,
          outputs: spec?.outputs,
          status: 'idle',
          result: null,
          error: null,
        })
        lastAddedKey = finalKey
      }
      for (const rawE of (op.edges as Array<Record<string, any>>) ?? []) {
        const src = keyMap.get(String(rawE.source_node_key || rawE.source || '')) ?? ''
        const tgt = keyMap.get(String(rawE.target_node_key || rawE.target || '')) ?? ''
        if (src && tgt) {
          baseEdges.push({
            source_node_key: src,
            target_node_key: tgt,
            source_handle: rawE.source_handle ?? null,
            target_handle: rawE.target_handle ?? null,
          })
        }
      }
      nodes = baseNodes
      edges = baseEdges
      changed = true
    }
  }

  if (changed) {
    wf.setGraph(nodes, edges)
    if (lastAddedKey) {
      useWorkflowSelectionStore.getState().select(lastAddedKey)
    }
  }
}

export const useAgentStore = create<AgentState>((set, get) => {
  function applyEvent(assistantMsgId: string, ev: AGUIEvent) {
    if (ev.type === 'STATE_DELTA') {
      applyStateDeltaToCanvas(ev.delta)
      return
    }
    if (ev.type === 'RUN_ERROR') {
      toast.error(ev.message || 'Agent 执行出错')
      set((s) => ({
        messages: s.messages.map((m) =>
          m.id !== assistantMsgId
            ? m
            : {
                ...m,
                parts: [
                  ...m.parts,
                  { type: 'text', id: nanoid(6), text: `\n\n⚠️ ${ev.message}`, done: true },
                ],
              },
        ),
      }))
      return
    }

    set((s) => ({
      messages: s.messages.map((m) => {
        if (m.id !== assistantMsgId) return m
        const parts = [...m.parts]

        switch (ev.type) {
          case 'REASONING_START':
            parts.push({
              type: 'reasoning',
              id: ev.messageId,
              text: '',
              done: false,
              startedAt: Date.now(),
            })
            break
          case 'REASONING_CONTENT': {
            const idx = parts.findIndex((p) => p.type === 'reasoning' && p.id === ev.messageId)
            if (idx >= 0 && parts[idx].type === 'reasoning') {
              const prev = parts[idx]
              parts[idx] = { ...prev, text: prev.text + ev.delta }
            } else {
              parts.push({
                type: 'reasoning',
                id: ev.messageId,
                text: ev.delta,
                done: false,
                startedAt: Date.now(),
              })
            }
            break
          }
          case 'REASONING_END': {
            const idx = parts.findIndex((p) => p.type === 'reasoning' && p.id === ev.messageId)
            if (idx >= 0 && parts[idx].type === 'reasoning') {
              parts[idx] = { ...parts[idx], done: true, finishedAt: Date.now() }
            }
            break
          }
          case 'TEXT_MESSAGE_START':
            parts.push({ type: 'text', id: ev.messageId, text: '', done: false })
            break
          case 'TEXT_MESSAGE_CONTENT': {
            const idx = parts.findIndex((p) => p.type === 'text' && p.id === ev.messageId)
            if (idx >= 0 && parts[idx].type === 'text') {
              const prev = parts[idx]
              parts[idx] = { ...prev, text: prev.text + ev.delta }
            } else {
              parts.push({ type: 'text', id: ev.messageId, text: ev.delta, done: false })
            }
            break
          }
          case 'TEXT_MESSAGE_END': {
            const idx = parts.findIndex((p) => p.type === 'text' && p.id === ev.messageId)
            if (idx >= 0 && parts[idx].type === 'text') {
              parts[idx] = { ...parts[idx], done: true }
            }
            break
          }
          case 'TOOL_CALL_START': {
            const exists = parts.some((p) => p.type === 'tool_call' && p.toolCallId === ev.toolCallId)
            if (!exists) {
              parts.push({
                type: 'tool_call',
                toolCallId: ev.toolCallId,
                toolName: ev.toolName,
                title: ev.title || ev.toolName,
                args: {},
                status: 'running',
                progressText: '正在准备参数…',
                percent: 10,
              })
            }
            break
          }
          case 'TOOL_CALL_ARGS': {
            const idx = parts.findIndex((p) => p.type === 'tool_call' && p.toolCallId === ev.toolCallId)
            if (idx >= 0 && parts[idx].type === 'tool_call') {
              try {
                parts[idx] = { ...parts[idx], args: JSON.parse(ev.delta) }
              } catch { /* partial json */ }
            }
            break
          }
          case 'TOOL_CALL_PROGRESS': {
            const idx = parts.findIndex((p) => p.type === 'tool_call' && p.toolCallId === ev.toolCallId)
            if (idx >= 0 && parts[idx].type === 'tool_call') {
              parts[idx] = {
                ...parts[idx],
                progressText: ev.statusText,
                percent: ev.percent ?? parts[idx].percent,
              }
            }
            break
          }
          case 'TOOL_CALL_RESULT': {
            const idx = parts.findIndex((p) => p.type === 'tool_call' && p.toolCallId === ev.toolCallId)
            if (idx >= 0 && parts[idx].type === 'tool_call') {
              parts[idx] = {
                ...parts[idx],
                status: ev.error ? 'error' : 'success',
                result: ev.result ?? null,
                error: ev.error || undefined,
                percent: 100,
              }
            }
            break
          }
          case 'CONFIRMATION_REQUIRED':
            parts.push({
              type: 'confirmation',
              toolCallId: ev.toolCallId,
              toolName: ev.toolName,
              title: ev.title,
              description: ev.description,
              args: ev.args ?? {},
              decision: 'pending',
            })
            break
        }
        return { ...m, parts }
      }),
    }))
  }

  return {
    threadId: `thread_${nanoid(8)}`,
    messages: [],
    status: 'idle',
    controlMode: 'auto',
    modeHint: 'image',
    workspaceMode: 'studio',
    showMinimap: false,
    pendingLaunch: null,
    panelTab: 'agent',
    panelCollapsed: true,
    preferences: {
      textModel: 'auto',
      imageModel: 'image/default',
      videoModel: 'video/default',
      aspectRatio: '3:4',
      resolution: '2K',
      count: 1,
      duration: 5,
      generateAudio: true,
    },
    draftPrompt: '',
    activeReference: null,

    setWorkspaceMode(mode) {
      set({ workspaceMode: mode })
    },
    toggleMinimap() {
      set((s) => ({ showMinimap: !s.showMinimap }))
    },
    queueLaunchPrompt(prompt, modeHint = 'image') {
      set({ pendingLaunch: { prompt, modeHint }, workspaceMode: 'studio', modeHint })
    },
    consumeLaunchPrompt() {
      const p = get().pendingLaunch
      if (p) set({ pendingLaunch: null })
      return p
    },
    setPanelTab(tab) {
      set({ panelTab: tab, panelCollapsed: false })
    },
    setPanelCollapsed(collapsed) {
      set({ panelCollapsed: collapsed })
    },
    setControlMode(mode) {
      set({ controlMode: mode })
    },
    setModeHint(hint) {
      set({ modeHint: hint })
    },
    setPreferences(patch) {
      set((s) => ({ preferences: { ...s.preferences, ...patch } }))
    },
    setDraftPrompt(text) {
      set({ draftPrompt: text })
    },
    setActiveReference(att) {
      set({ activeReference: att })
    },

    async sendMessage(text, opts = {}) {
      const trimmed = text.trim()
      if (!trimmed && (!opts.attachments || opts.attachments.length === 0)) return
      if (get().status === 'streaming') {
        get().stop()
      }

      const userMsg: AgentMessage = {
        id: `u_${nanoid(8)}`,
        role: 'user',
        createdAt: Date.now(),
        text: trimmed,
        attachments: opts.attachments,
        parts: [],
      }
      const assistantMsgId = `a_${nanoid(8)}`
      const assistantMsg: AgentMessage = {
        id: assistantMsgId,
        role: 'assistant',
        createdAt: Date.now(),
        parts: [],
      }

      set((s) => ({
        panelTab: 'agent',
        panelCollapsed: false,
        status: 'streaming',
        messages: [...s.messages, userMsg, assistantMsg],
      }))

      const state = get()
      const history = state.messages
        .filter((m) => m.id !== assistantMsgId)
        .slice(-14)
        .map((m) => ({
          role: m.role,
          content: m.role === 'user'
            ? (m.text ?? '')
            : m.parts
                .filter((p) => p.type === 'text')
                .map((p) => (p.type === 'text' ? p.text : ''))
                .join('\n') || '已完成工具调用。',
        }))

      const ac = new AbortController()
      activeAbort = ac

      try {
        const wf = useWorkflowStore.getState()
        await streamAGUI(
          '/agent/stream',
          {
            thread_id: state.threadId,
            project_id: wf.projectId ?? 0,
            messages: history,
            attachments: (opts.attachments ?? []).map((a) => ({
              kind: a.kind,
              name: a.name,
              url: a.url,
            })),
            canvas_context: buildCanvasContextPayload(),
            control_mode: state.controlMode,
            mode_hint: opts.modeHint ?? state.modeHint,
            preferences: {
              text_model: state.preferences.textModel,
              image_model: state.preferences.imageModel,
              video_model: state.preferences.videoModel,
              aspect_ratio: state.preferences.aspectRatio,
              resolution: state.preferences.resolution,
              count: state.preferences.count,
              duration: state.preferences.duration,
              generate_audio: state.preferences.generateAudio,
            },
          },
          (ev) => applyEvent(assistantMsgId, ev),
          ac.signal,
        )
      } catch (err: any) {
        if (err?.name !== 'AbortError') {
          toast.error(err?.message || 'Agent 流式请求失败')
          applyEvent(assistantMsgId, { type: 'RUN_ERROR', message: err?.message || '请求失败' })
        }
      } finally {
        if (activeAbort === ac) activeAbort = null
        set({ status: 'idle' })
      }
    },

    async runQuickTool(toolName, args, userSummary) {
      if (get().status === 'streaming') {
        get().stop()
      }
      const userMsg: AgentMessage = {
        id: `u_${nanoid(8)}`,
        role: 'user',
        createdAt: Date.now(),
        text: userSummary,
        parts: [],
      }
      const assistantMsgId = `a_${nanoid(8)}`
      const assistantMsg: AgentMessage = {
        id: assistantMsgId,
        role: 'assistant',
        createdAt: Date.now(),
        parts: [],
      }

      set((s) => ({
        panelTab: 'agent',
        panelCollapsed: false,
        status: 'streaming',
        messages: [...s.messages, userMsg, assistantMsg],
      }))

      const state = get()
      const ac = new AbortController()
      activeAbort = ac

      try {
        const wf = useWorkflowStore.getState()
        await streamAGUI(
          '/agent/tool/execute',
          {
            thread_id: state.threadId,
            project_id: wf.projectId ?? 0,
            tool_name: toolName,
            args,
            canvas_context: buildCanvasContextPayload(),
            preferences: {
              text_model: state.preferences.textModel,
              image_model: state.preferences.imageModel,
              video_model: state.preferences.videoModel,
              aspect_ratio: state.preferences.aspectRatio,
              resolution: state.preferences.resolution,
              count: state.preferences.count,
              duration: state.preferences.duration,
              generate_audio: state.preferences.generateAudio,
            },
          },
          (ev) => applyEvent(assistantMsgId, ev),
          ac.signal,
        )
      } catch (err: any) {
        if (err?.name !== 'AbortError') {
          toast.error(err?.message || '工具执行失败')
          applyEvent(assistantMsgId, { type: 'RUN_ERROR', message: err?.message || '工具执行失败' })
        }
      } finally {
        if (activeAbort === ac) activeAbort = null
        set({ status: 'idle' })
      }
    },

    async approveConfirmation(msgId, toolCallId, editedArgs) {
      let targetTool = ''
      set((s) => ({
        messages: s.messages.map((m) => {
          if (m.id !== msgId) return m
          return {
            ...m,
            parts: m.parts.map((p) => {
              if (p.type === 'confirmation' && p.toolCallId === toolCallId) {
                targetTool = p.toolName
                return { ...p, args: editedArgs, decision: 'approved' as const }
              }
              return p
            }),
          }
        }),
        status: 'streaming',
      }))
      if (!targetTool) {
        set({ status: 'idle' })
        return
      }

      const ac = new AbortController()
      activeAbort = ac
      try {
        const state = get()
        const wf = useWorkflowStore.getState()
        await streamAGUI(
          '/agent/tool/execute',
          {
            thread_id: state.threadId,
            project_id: wf.projectId ?? 0,
            tool_call_id: `exec_${toolCallId}`,
            tool_name: targetTool,
            args: editedArgs,
            canvas_context: buildCanvasContextPayload(),
            preferences: {
              text_model: state.preferences.textModel,
              image_model: state.preferences.imageModel,
              video_model: state.preferences.videoModel,
              aspect_ratio: state.preferences.aspectRatio,
              resolution: state.preferences.resolution,
              count: state.preferences.count,
              duration: state.preferences.duration,
              generate_audio: state.preferences.generateAudio,
            },
          },
          (ev) => applyEvent(msgId, ev),
          ac.signal,
        )
      } catch (err: any) {
        if (err?.name !== 'AbortError') {
          toast.error(err?.message || '执行失败')
        }
      } finally {
        if (activeAbort === ac) activeAbort = null
        set({ status: 'idle' })
      }
    },

    rejectConfirmation(msgId, toolCallId) {
      set((s) => ({
        messages: s.messages.map((m) =>
          m.id !== msgId
            ? m
            : {
                ...m,
                parts: m.parts.map((p) =>
                  p.type === 'confirmation' && p.toolCallId === toolCallId
                    ? { ...p, decision: 'rejected' as const }
                    : p,
                ),
              },
        ),
      }))
    },

    stop() {
      if (activeAbort) {
        activeAbort.abort()
        activeAbort = null
      }
      set({ status: 'idle' })
    },

    clearThread() {
      get().stop()
      set({ threadId: `thread_${nanoid(8)}`, messages: [] })
    },
  }
})
