import { useEffect } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import {
  ArrowLeft, Cpu, Loader2, Moon, Play, Save, Sparkles, Square, Sun, Workflow,
} from 'lucide-react'
import { toast } from '@/lib/toast'
import { Button } from '@/components/ui/button'
import { useWorkflowStore } from '@/stores/workflow'
import { useWorkflowRunStore } from '@/stores/workflowRun'
import { useNodeCatalogStore } from '@/stores/nodeCatalog'
import { useThemeStore } from '@/stores/theme'
import { ProviderCredentialsDialog } from './ProviderCredentialsDialog'
import { cn } from '@/lib/utils'
import { ENGINE_NAME } from '@/lib/brand'

function isTypingTarget(el: EventTarget | null): boolean {
  const node = el as HTMLElement | null
  if (!node) return false
  const tag = node.tagName
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true
  if (node.isContentEditable) return true
  return false
}


export function TopBar() {
  const navigate = useNavigate()
  const name = useWorkflowStore((s) => s.name)
  const saving = useWorkflowStore((s) => s.saving)
  const dirty = useWorkflowStore((s) => s.dirty)
  const save = useWorkflowStore((s) => s.save)
  const undo = useWorkflowStore((s) => s.undo)
  const redo = useWorkflowStore((s) => s.redo)
  const runWorkflow = useWorkflowStore((s) => s.runWorkflow)
  const workflowId = useWorkflowStore((s) => s.workflowId)
  const nodeCount = useWorkflowStore((s) => s.nodes.length)
  const cancel = useWorkflowRunStore((s) => s.cancel)
  const isRunning = useWorkflowRunStore((s) => s.isRunning())
  const rustStatus = useNodeCatalogStore((s) => s.rustStatus)
  const { projectId } = useParams<{ projectId: string }>()

  async function onRun() {
    if (workflowId == null) return
    try {
      await runWorkflow()
    } catch (err: any) {
      toast.error(err?.message || '运行失败')
    }
  }

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (isTypingTarget(e.target)) return
      const mod = e.metaKey || e.ctrlKey
      if (!mod) return
      const k = e.key.toLowerCase()
      if (k === 'z' && !e.shiftKey) {
        e.preventDefault(); undo()
      } else if ((k === 'z' && e.shiftKey) || k === 'y') {
        e.preventDefault(); redo()
      } else if (k === 's') {
        e.preventDefault(); save()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [undo, redo, save])

  const theme = useThemeStore((s) => s.resolved)
  const toggleTheme = useThemeStore((s) => s.toggle)
  const displayName = name === 'Default Workflow' ? '默认工作流' : (name || '未命名项目')

  return (
    <header className="flex h-12 shrink-0 items-center justify-between gap-3 border-b border-card-border/80 bg-editor-surface px-3">
      {/* Left: Back + Title + Save state */}
      <div className="flex min-w-0 items-center gap-2">
        <Button variant="ghost" size="icon" onClick={() => navigate('/')} title="返回首页">
          <ArrowLeft className="size-4" />
        </Button>
        <div className="truncate text-sm font-semibold tracking-tight text-editor-text">{displayName}</div>
        {saving && <Loader2 className="size-3.5 shrink-0 animate-spin text-editor-muted" />}
        {!saving && !dirty && (
          <span className="size-1.5 shrink-0 rounded-full bg-emerald-400" title="已自动保存" />
        )}
      </div>

      {/* Center controls switch between design canvas and workflow. */}
      <div className="flex items-center gap-0.5 rounded-full border border-card-border/80 bg-editor-bg p-0.5">
        <button
          type="button"
          onClick={() => projectId && navigate(`/projects/${projectId}`)}
          className="inline-flex h-7 items-center gap-1.5 rounded-full px-3.5 text-xs font-medium text-editor-muted transition-all hover:text-editor-text"
        >
          <Sparkles className="size-3.5" />
          <span>设计画布</span>
        </button>
        <span className="inline-flex h-7 items-center gap-1.5 rounded-full bg-brand px-3.5 text-xs font-medium text-brand-foreground shadow-xs">
          <Workflow className="size-3.5" />
          <span>工作流</span>
        </span>
      </div>

      {/* Right controls show service status, theme and execution. */}
      <div className="flex shrink-0 items-center gap-2">
        <ProviderCredentialsDialog>
          <button
            type="button"
            className="inline-flex h-7 items-center gap-1.5 rounded-full border border-sky-500/30 bg-sky-500/10 px-2.5 text-[11px] font-medium text-sky-300 transition-colors hover:bg-sky-500/20"
            title={`${ENGINE_NAME}平台服务状态`}
          >
            <Cpu className="size-3.5" />
            <span className="hidden sm:inline">{ENGINE_NAME}</span>
            <span className={cn('size-1.5 rounded-full', rustStatus?.online ? 'bg-emerald-400' : 'bg-amber-400')} />
            {rustStatus?.has_api_key === false && (
              <span className="rounded bg-amber-500/20 px-1 text-[10px] text-amber-300">暂不可用</span>
            )}
          </button>
        </ProviderCredentialsDialog>

        <Button variant="ghost" size="icon" onClick={toggleTheme} title={theme === 'dark' ? '切到亮色' : '切到暗色'}>
          {theme === 'dark' ? <Sun className="size-4" /> : <Moon className="size-4" />}
        </Button>

        {(
          <>
            <Button variant="outline" size="sm" onClick={save} disabled={saving || !dirty}>
              <Save className="mr-1 size-3.5" />
              保存
            </Button>
            {isRunning ? (
              <Button variant="destructive" size="sm" onClick={cancel}>
                <Square className="mr-1 size-3.5" />
                停止
              </Button>
            ) : (
              <Button variant="pill" size="sm" onClick={onRun} disabled={workflowId == null || nodeCount === 0}>
                <Play className="mr-1 size-3.5" />
                运行画布
              </Button>
            )}
          </>
        )}
      </div>
    </header>
  )
}
