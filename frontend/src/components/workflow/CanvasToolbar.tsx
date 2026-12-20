import { useConfirm } from '@/components/ui/confirm'
import { useEffect, useRef, useState } from 'react'
import { useReactFlow, useStore as useReactFlowStore } from '@xyflow/react'
import {
  Hand, LayoutGrid, Map as MapIcon, Maximize2, Minimize2, MousePointer2, Redo2, RotateCcw, Trash2, Undo2, ZoomIn, ZoomOut,
} from 'lucide-react'
import { toast } from '@/lib/toast'
import { cn } from '@/lib/utils'
import { useCanvasToolStore } from '@/stores/canvasTool'
import { useWorkflowStore } from '@/stores/workflow'
import { useWorkflowSelectionStore } from '@/stores/workflowSelection'
import { useAgentStore } from '@/stores/agent'
import { autoLayoutWorkflow } from '@/lib/autoLayout'

/**
 * Floating bottom pill toolbar — Lovart-style. Read viewport zoom from React
 * Flow's internal store; the displayed percentage updates as the user
 * pinches/scrolls.
 */
export function CanvasToolbar() {
  const [ask, confirmDialog] = useConfirm()
  const tool = useCanvasToolStore((s) => s.tool)
  const setTool = useCanvasToolStore((s) => s.setTool)
  const undo = useWorkflowStore((s) => s.undo)
  const redo = useWorkflowStore((s) => s.redo)
  const setGraph = useWorkflowStore((s) => s.setGraph)
  const nodes = useWorkflowStore((s) => s.nodes)
  const edges = useWorkflowStore((s) => s.edges)
  const nodeCount = nodes.length
  const pastLen = useWorkflowStore((s) => s.past.length)
  const futureLen = useWorkflowStore((s) => s.future.length)
  const selectMany = useWorkflowSelectionStore((s) => s.selectMany)
  const showMinimap = useAgentStore((s) => s.showMinimap)
  const toggleMinimap = useAgentStore((s) => s.toggleMinimap)

  function onAutoLayout() {
    if (nodes.length < 2) return
    const laidOut = autoLayoutWorkflow(nodes, edges)
    setGraph(laidOut, edges)
    window.setTimeout(() => {
      void fitView({ padding: 0.25, duration: 260, minZoom: 0.45, maxZoom: 1 })
    }, 30)
    toast.success('已完成拓扑智能排版')
  }

  const { fitView, getZoom, zoomTo } = useReactFlow()
  const zoom = useReactFlowStore((s) => s.transform[2])
  const priorToolRef = useRef<typeof tool | null>(null)

  const [isFs, setIsFs] = useState<boolean>(
    typeof document !== 'undefined' && !!document.fullscreenElement,
  )
  useEffect(() => {
    function onChange() { setIsFs(!!document.fullscreenElement) }
    document.addEventListener('fullscreenchange', onChange)
    return () => document.removeEventListener('fullscreenchange', onChange)
  }, [])

  async function toggleFs() {
    try {
      if (!document.fullscreenElement) {
        await document.documentElement.requestFullscreen()
      } else {
        await document.exitFullscreen()
      }
    } catch { /* user denied or unsupported */ }
  }

  function stepZoom(direction: -1 | 1) {
    const current = getZoom()
    const next = Math.min(2.5, Math.max(0.15, Math.round((current + direction * 0.05) * 20) / 20))
    void zoomTo(next, { duration: 120 })
  }

  // V / H toggle between select / pan (Figma-style)
  // Hold Space → temporary pan; release → back to previous tool
  useEffect(() => {
    function isTyping(el: EventTarget | null) {
      const n = el as HTMLElement | null
      if (!n) return false
      return n.tagName === 'INPUT' || n.tagName === 'TEXTAREA' || n.isContentEditable
    }
    function onKeyDown(e: KeyboardEvent) {
      if (e.metaKey || e.ctrlKey || e.altKey) return
      if (isTyping(e.target)) return
      if (e.key === 'v' || e.key === 'V') setTool('select')
      else if (e.key === 'h' || e.key === 'H') setTool('pan')
      else if (e.code === 'Space' && !e.repeat) {
        priorToolRef.current = useCanvasToolStore.getState().tool
        if (priorToolRef.current !== 'pan') setTool('pan')
        e.preventDefault()
      }
    }
    function onKeyUp(e: KeyboardEvent) {
      if (e.code === 'Space' && priorToolRef.current != null) {
        setTool(priorToolRef.current)
        priorToolRef.current = null
      }
    }
    function onBlur() {
      if (priorToolRef.current == null) return
      setTool(priorToolRef.current)
      priorToolRef.current = null
    }
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('blur', onBlur)
    }
  }, [setTool])

  return (
    <div className="pointer-events-none absolute bottom-3 left-3 z-20">
      {confirmDialog}
      <div className="pointer-events-auto flex items-center gap-0.5 rounded-lg border border-card-border bg-editor-surface/95 px-1.5 py-1 shadow-[0_8px_24px_-8px_rgba(0,0,0,0.18),0_2px_4px_-1px_rgba(0,0,0,0.08)] backdrop-blur-sm">
        <Tool
          active={tool === 'select'}
          onClick={() => setTool('select')}
          icon={<MousePointer2 className="size-4" />}
          title="选择 (V)"
        />
        <Tool
          active={tool === 'pan'}
          onClick={() => setTool('pan')}
          icon={<Hand className="size-4" />}
          title="平移 (H)"
        />
        <Divider />
        <Tool
          onClick={undo}
          disabled={pastLen === 0}
          icon={<Undo2 className="size-4" />}
          title="撤销 (Cmd+Z)"
        />
        <Tool
          onClick={redo}
          disabled={futureLen === 0}
          icon={<Redo2 className="size-4" />}
          title="重做 (Shift+Cmd+Z)"
        />
        <Divider />
        <Tool onClick={() => stepZoom(-1)} icon={<ZoomOut className="size-4" />} title="缩小 5%" />
        <button
          className="min-w-[44px] rounded-md px-2 py-1 text-center text-xs text-editor-text hover:bg-editor-surface-2"
          onClick={() => fitView({ padding: 0.28, duration: 200, minZoom: 0.62, maxZoom: 1 })}
          onDoubleClick={(event) => {
            event.preventDefault()
            event.stopPropagation()
            void zoomTo(1, { duration: 140 })
          }}
          title="点击适应视图，双击回到 100%"
        >
          {Math.round((zoom ?? 1) * 100)}%
        </button>
        <Tool onClick={() => stepZoom(1)} icon={<ZoomIn className="size-4" />} title="放大 5%" />
        <Tool
          onClick={() => fitView({ padding: 0.28, duration: 200, minZoom: 0.62, maxZoom: 1 })}
          icon={<RotateCcw className="size-4" />}
          title="适应视图"
        />
        <Tool
          onClick={onAutoLayout}
          disabled={nodeCount < 2}
          icon={<LayoutGrid className="size-4" />}
          title="一键智能整理排版"
        />
        <Tool
          active={showMinimap}
          onClick={toggleMinimap}
          icon={<MapIcon className="size-4" />}
          title="切换小地图"
        />
        <Divider />
        <Tool
          onClick={toggleFs}
          icon={isFs ? <Minimize2 className="size-4" /> : <Maximize2 className="size-4" />}
          title={isFs ? '退出全屏' : '全屏'}
        />
        <Divider />
        <Tool
          onClick={async () => {
            if (!nodeCount) return
            if (!await ask({ title: '清空画布？', description: '画布上的所有节点和连线都会被移除。', confirm: '清空画布', danger: true })) return
            setGraph([], [])
            selectMany([])
          }}
          disabled={nodeCount === 0}
          danger
          icon={<Trash2 className="size-4" />}
          title="一键清空画布"
        />
      </div>
    </div>
  )
}

function Tool({
  icon, onClick, active, disabled, title, danger,
}: {
  icon: React.ReactNode
  onClick?: () => void
  active?: boolean
  disabled?: boolean
  title?: string
  danger?: boolean
}) {
  return (
    <button
      type="button"
      title={title}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        'flex size-8 items-center justify-center rounded-md transition-colors',
        active
          ? 'bg-[#f5ff8f] text-[#0d0d10]'
          : danger
            ? 'text-coral hover:bg-coral/10'
            : 'text-editor-text hover:bg-editor-surface-2',
        disabled && 'opacity-40 cursor-not-allowed hover:bg-transparent',
      )}
    >
      {icon}
    </button>
  )
}

function Divider() {
  return <span className="mx-0.5 h-5 w-px bg-card-border" />
}
