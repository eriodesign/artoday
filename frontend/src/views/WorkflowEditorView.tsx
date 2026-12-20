import { useEffect, useRef } from 'react'
import { useParams } from 'react-router-dom'
import { Loader2 } from 'lucide-react'
import { toast } from '@/lib/toast'
import { useWorkflowStore } from '@/stores/workflow'
import { useWorkflowRunStore } from '@/stores/workflowRun'
import { useNodeCatalogStore } from '@/stores/nodeCatalog'
import { useWorkflowSelectionStore } from '@/stores/workflowSelection'
import { useAgentStore } from '@/stores/agent'
import { TopBar } from '@/components/workflow/TopBar'
import { LeftRail } from '@/components/workflow/LeftRail'
import { WorkflowCanvas } from '@/components/workflow/WorkflowCanvas'
import { MediaLightbox } from '@/components/agent/MediaLightbox'

const AUTOSAVE_MS = 2000
const RUN_POLL_MS = 1500

export default function WorkflowEditorView() {
  const { projectId } = useParams<{ projectId: string }>()
  const pid = projectId ?? ''

  const load = useWorkflowStore((s) => s.load)
  const save = useWorkflowStore((s) => s.save)
  const reset = useWorkflowStore((s) => s.reset)
  const dirty = useWorkflowStore((s) => s.dirty)
  const loading = useWorkflowStore((s) => s.loading)
  const workflowId = useWorkflowStore((s) => s.workflowId)

  const ensureCatalog = useNodeCatalogStore((s) => s.load)
  const refreshRun = useWorkflowRunStore((s) => s.refresh)
  const isRunning = useWorkflowRunStore((s) => s.isRunning())
  const currentRunId = useWorkflowRunStore((s) => s.currentRunId)
  const wsConnected = useWorkflowRunStore((s) => s.wsConnected)
  const selectNone = useWorkflowSelectionStore((s) => s.select)

  const consumeLaunchPrompt = useAgentStore((s) => s.consumeLaunchPrompt)
  const sendAgentMessage = useAgentStore((s) => s.sendMessage)
  const clearAgentThread = useAgentStore((s) => s.clearThread)

  useEffect(() => {
    if (!pid) return
    ensureCatalog()
    selectNone(null)
    clearAgentThread()
    load(pid)
      .then(() => {
        const launch = consumeLaunchPrompt()
        if (launch?.prompt) {
          void sendAgentMessage(launch.prompt, { modeHint: launch.modeHint })
        }
      })
      .catch((err) => toast.error(err?.message || '加载项目失败'))
    return () => { reset(); selectNone(null) }
  }, [pid, load, reset, ensureCatalog, selectNone, clearAgentThread, consumeLaunchPrompt, sendAgentMessage])

  const saveTimer = useRef<number | null>(null)
  useEffect(() => {
    if (!dirty || workflowId == null) return
    if (saveTimer.current) window.clearTimeout(saveTimer.current)
    saveTimer.current = window.setTimeout(() => {
      save().catch((err) => toast.error(err?.message || '自动保存失败'))
    }, AUTOSAVE_MS)
    return () => {
      if (saveTimer.current) window.clearTimeout(saveTimer.current)
    }
  }, [dirty, workflowId, save])

  useEffect(() => {
    if (currentRunId == null) return
    let cancelled = false
    let timer: number | null = null

    refreshRun().catch(() => {})

    async function tick() {
      if (cancelled) return
      if (!wsConnected) {
        try { await refreshRun() } catch {}
        if (cancelled) return
      }
      if (useWorkflowRunStore.getState().isTerminal()) return
      timer = window.setTimeout(tick, RUN_POLL_MS)
    }
    timer = window.setTimeout(tick, RUN_POLL_MS)
    return () => {
      cancelled = true
      if (timer) window.clearTimeout(timer)
    }
  }, [currentRunId, refreshRun, wsConnected])

  return (
    <div className="flex h-screen flex-col bg-editor-bg">
      <TopBar />
      <div className="flex min-h-0 flex-1">
        <LeftRail />
        <main className="relative min-w-0 flex-1">
          {loading ? (
            <div className="flex h-full items-center justify-center text-editor-muted">
              <Loader2 className="mr-2 size-4 animate-spin text-[#f5ff8f]" />
              <span aria-busy="true">正在加载创作台…</span>
            </div>
          ) : (
            <WorkflowCanvas />
          )}

          {isRunning && (
            <div className="pointer-events-none absolute left-4 top-3 z-30 flex items-center gap-1.5 rounded-full border border-[#f5ff8f]/35 bg-[#15151d]/92 px-3 py-1 text-xs font-medium text-[#f5ff8f] shadow-lg backdrop-blur-sm">
              <span className="size-1.5 rounded-full bg-[#f5ff8f] wf-pulse" />
              工作流运行中{wsConnected ? ' · 实时' : ' · 轮询'}
            </div>
          )}
        </main>
      </div>
      <MediaLightbox />
    </div>
  )
}
