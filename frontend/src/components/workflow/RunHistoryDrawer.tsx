import { useEffect, useState } from 'react'
import { Loader2 } from 'lucide-react'
import { toast } from '@/lib/toast'
import {
  Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle,
} from '@/components/ui/sheet'
import { Button } from '@/components/ui/button'
import * as runApi from '@/api/workflowRun'
import type { WorkflowRunDTO } from '@/types/workflow'
import { useWorkflowStore } from '@/stores/workflow'
import { useWorkflowRunStore } from '@/stores/workflowRun'
import { intlLocaleFor } from '@/i18n'
import { currentLocale } from '@/stores/locale'

const RUN_LABELS: Record<string, string> = {
  queued: '排队', running: '运行中', success: '完成',
  failed: '失败', partial_failed: '部分失败', canceled: '已取消',
}
const RUN_COLORS: Record<string, string> = {
  queued: '#1863dc', running: '#1863dc', success: '#12824a',
  failed: '#ff7759', partial_failed: '#ff7759', canceled: '#93939f',
}

function fmtTime(s?: string | null): string {
  if (!s) return ''
  const d = new Date(s.replace(' ', 'T'))
  if (Number.isNaN(d.getTime())) return s
  return d.toLocaleString(intlLocaleFor(currentLocale()), { hour12: false })
}

function fmtDuration(start?: string | null, end?: string | null): string {
  if (!start) return ''
  const s = new Date(start.replace(' ', 'T')).getTime()
  const e = end ? new Date(end.replace(' ', 'T')).getTime() : Date.now()
  if (!Number.isFinite(s) || !Number.isFinite(e)) return ''
  const ms = e - s
  if (ms < 1000) return `${ms} ms`
  if (ms < 60000) return `${(ms / 1000).toFixed(1)} 秒`
  return `${Math.floor(ms / 60000)} 分 ${Math.floor((ms % 60000) / 1000)} 秒`
}

interface Props {
  open: boolean
  onOpenChange: (v: boolean) => void
}

export function RunHistoryDrawer({ open, onOpenChange }: Props) {
  const projectId = useWorkflowStore((s) => s.projectId)
  const workflowId = useWorkflowStore((s) => s.workflowId)
  const applySnapshot = useWorkflowRunStore((s) => s.applySnapshot)

  const [rows, setRows] = useState<WorkflowRunDTO[]>([])
  const [loading, setLoading] = useState(false)

  useEffect(() => {
    if (!open || projectId == null) return
    let cancelled = false
    setLoading(true)
    runApi
      .listWorkflowRuns({ projectId, workflowId: workflowId ?? undefined, limit: 50 })
      .then((rows) => { if (!cancelled) setRows(rows) })
      .catch((err) => toast.error(err?.message || '加载历史失败'))
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [open, projectId, workflowId])

  async function onPickRun(r: WorkflowRunDTO) {
    try {
      const full = await runApi.getWorkflowRun(r.id)
      applySnapshot(full)
      onOpenChange(false)
    } catch (err: any) {
      toast.error(err?.message || '加载 run 详情失败')
    }
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="flex w-[400px] flex-col sm:max-w-[400px]">
        <SheetHeader>
          <SheetTitle>运行历史</SheetTitle>
          <SheetDescription>近 50 次运行。点击一次以在画布中预览那次输出。</SheetDescription>
        </SheetHeader>
        <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
          {loading ? (
            <div className="flex items-center justify-center py-12 text-editor-muted">
              <Loader2 className="mr-2 size-4 animate-spin" />
              加载中…
            </div>
          ) : rows.length === 0 ? (
            <div className="p-8 text-center text-xs text-editor-muted">还没有运行记录</div>
          ) : (
            <ul className="space-y-1">
              {rows.map((r) => (
                <li key={r.id}>
                  <button
                    onClick={() => onPickRun(r)}
                    className="flex w-full items-center justify-between gap-2 rounded-sm px-2 py-2 text-left hover:bg-accent"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span
                          className="rounded-full px-1.5 py-0.5 text-[10px] font-medium"
                          style={{ background: `${RUN_COLORS[r.status] ?? '#75758a'}22`, color: RUN_COLORS[r.status] ?? '#75758a' }}
                        >
                          {RUN_LABELS[r.status] ?? r.status}
                        </span>
                        <span className="truncate text-xs text-editor-text">
                          {r.scope === 'single' ? '单节点' : r.scope === 'partial' ? '部分' : '全图'} · run #{r.id}
                        </span>
                      </div>
                      <div className="mt-0.5 truncate text-[11px] text-editor-muted">
                        {fmtTime(r.started_at)} · {fmtDuration(r.started_at, r.finished_at)}
                        {r.total_credits_used != null && ` · ${r.total_credits_used} 积分`}
                      </div>
                      {r.error_text && (
                        <div className="mt-0.5 truncate text-[11px] text-coral">{r.error_text}</div>
                      )}
                    </div>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </SheetContent>
    </Sheet>
  )
}

export function RunHistoryButton() {
  const [open, setOpen] = useState(false)
  return (
    <>
      <Button variant="ghost" size="sm" onClick={() => setOpen(true)}>
        历史
      </Button>
      <RunHistoryDrawer open={open} onOpenChange={setOpen} />
    </>
  )
}

/**
 * Same list as the drawer body, but plain (no Sheet wrapper) so the left-rail
 * panel can embed it directly.
 */
export function RunHistoryListInline() {
  const projectId = useWorkflowStore((s) => s.projectId)
  const workflowId = useWorkflowStore((s) => s.workflowId)
  const applySnapshot = useWorkflowRunStore((s) => s.applySnapshot)
  const [rows, setRows] = useState<WorkflowRunDTO[]>([])
  const [loading, setLoading] = useState(false)

  useEffect(() => {
    if (projectId == null) return
    let cancelled = false
    setLoading(true)
    runApi
      .listWorkflowRuns({ projectId, workflowId: workflowId ?? undefined, limit: 50 })
      .then((rows) => { if (!cancelled) setRows(rows) })
      .catch((err) => toast.error(err?.message || '加载历史失败'))
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [projectId, workflowId])

  async function onPickRun(r: WorkflowRunDTO) {
    try {
      const full = await runApi.getWorkflowRun(r.id)
      applySnapshot(full)
    } catch (err: any) {
      toast.error(err?.message || '加载 run 详情失败')
    }
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center py-12 text-editor-muted">
        <Loader2 className="mr-2 size-4 animate-spin" />
        加载中…
      </div>
    )
  }
  if (rows.length === 0) {
    return <div className="p-8 text-center text-xs text-editor-muted">还没有运行记录</div>
  }
  return (
    <ul className="space-y-1 p-2">
      {rows.map((r) => (
        <li key={r.id}>
          <button
            onClick={() => onPickRun(r)}
            className="flex w-full items-center justify-between gap-2 rounded-sm px-2 py-2 text-left hover:bg-editor-surface-2"
          >
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <span
                  className="rounded-full px-1.5 py-0.5 text-[10px] font-medium"
                  style={{ background: `${RUN_COLORS[r.status] ?? '#75758a'}22`, color: RUN_COLORS[r.status] ?? '#75758a' }}
                >
                  {RUN_LABELS[r.status] ?? r.status}
                </span>
                <span className="truncate text-xs text-editor-text">
                  {r.scope === 'single' ? '单节点' : r.scope === 'partial' ? '部分' : '全图'} · #{r.id}
                </span>
              </div>
              <div className="mt-0.5 truncate text-[11px] text-editor-muted">
                {fmtTime(r.started_at)} · {fmtDuration(r.started_at, r.finished_at)}
                {r.total_credits_used != null && ` · ${r.total_credits_used} 积分`}
              </div>
            </div>
          </button>
        </li>
      ))}
    </ul>
  )
}
