import { useWorkflowStore } from '@/stores/workflow'
import { useWorkflowRunStore } from '@/stores/workflowRun'

const RUN_LABELS: Record<string, string> = {
  queued: '排队',
  running: '运行中',
  success: '完成',
  failed: '失败',
  partial_failed: '部分失败',
  canceled: '已取消',
}

const RUN_COLORS: Record<string, string> = {
  queued: '#1863dc',
  running: '#1863dc',
  success: '#12824a',
  failed: '#ff7759',
  partial_failed: '#ff7759',
  canceled: '#93939f',
}

/**
 * Bottom strip showing graph stats + live run summary.
 */
export function BottomToolbar() {
  const nodeCount = useWorkflowStore((s) => s.nodes.length)
  const edgeCount = useWorkflowStore((s) => s.edges.length)
  const runStatus = useWorkflowRunStore((s) => s.runStatus)
  const nodeRunsMap = useWorkflowRunStore((s) => s.nodeRunsMap)

  const counts = { success: 0, failed: 0, running: 0, pending: 0, queued: 0, skipped: 0 }
  for (const nr of Object.values(nodeRunsMap)) {
    counts[nr.status as keyof typeof counts] = (counts[nr.status as keyof typeof counts] ?? 0) + 1
  }

  return (
    <footer className="flex h-8 shrink-0 items-center justify-between gap-3 border-t border-card-border bg-popover px-3 text-[11px] text-editor-muted">
      <div className="flex items-center gap-3">
        <span>节点 {nodeCount}</span>
        <span>连线 {edgeCount}</span>
      </div>
      <div className="flex items-center gap-3">
        {runStatus && (
          <span
            className="rounded-full px-1.5 py-0.5"
            style={{ background: `${RUN_COLORS[runStatus] ?? '#75758a'}22`, color: RUN_COLORS[runStatus] ?? '#75758a' }}
          >
            {RUN_LABELS[runStatus] ?? runStatus}
          </span>
        )}
        {counts.running > 0 && <span>运行中 {counts.running}</span>}
        {counts.success > 0 && <span className="text-success-green">完成 {counts.success}</span>}
        {counts.failed > 0 && <span className="text-coral">失败 {counts.failed}</span>}
      </div>
    </footer>
  )
}
