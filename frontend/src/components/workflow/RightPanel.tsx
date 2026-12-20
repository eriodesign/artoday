import { useConfirm } from '@/components/ui/confirm'
import { AnimatedEmpty } from '@/components/AnimatedEmpty'
import { useMemo } from 'react'
import { Activity, Boxes, Loader2, Play, Square, UploadCloud, Ungroup, Workflow } from 'lucide-react'
import { toast } from '@/lib/toast'
import { useShallow } from 'zustand/react/shallow'
import { Button } from '@/components/ui/button'
import { useWorkflowSelectionStore } from '@/stores/workflowSelection'
import { useWorkflowStore } from '@/stores/workflow'
import { useWorkflowRunStore } from '@/stores/workflowRun'
import { indexByType, useNodeCatalogStore } from '@/stores/nodeCatalog'
import {
  WORKFLOW_STATUS_COLORS, WORKFLOW_STATUS_LABELS,
  type NodeSpec, type WorkflowGroupDefinition, type WorkflowNodeDTO,
} from '@/types/workflow'
import { saveAdminNodeDefinition } from '@/api/nodeCatalog'
import { groupToNodeSpec } from '@/lib/groupNode'
import { NodeIcon } from './icon'

export function RightPanel({ embedded = false }: { embedded?: boolean }) {
  const [ask, publishDialog] = useConfirm()
  const selectedKeys = useWorkflowSelectionStore((s) => s.selectedNodeKeys)
  const {
    nodes,
    logs,
    runSelected,
    runWorkflow,
    createGroupFromSelection,
    ungroupNode,
  } = useWorkflowStore(useShallow((s) => ({
    nodes: s.nodes,
    logs: s.logs,
    runSelected: s.runSelected,
    runWorkflow: s.runWorkflow,
    createGroupFromSelection: s.createGroupFromSelection,
    ungroupNode: s.ungroupNode,
  })))
  const selectMany = useWorkflowSelectionStore((s) => s.selectMany)
  const catalogNodes = useNodeCatalogStore((s) => s.nodes)
  const byType = useNodeCatalogStore((s) => s.byType)
  const setCatalog = useNodeCatalogStore.setState

  const serverRunning = useWorkflowRunStore((s) => s.isRunning())
  const cancelRun = useWorkflowRunStore((s) => s.cancel)
  const nodeByKey = useMemo(() => new Map(nodes.map((node) => [node.node_key, node])), [nodes])
  const running = useMemo(
    () => serverRunning || nodes.some((n) => n.status === 'running' || n.status === 'waiting'),
    [serverRunning, nodes],
  )
  const selectedSpecs = useMemo(() => selectedKeys
    .map((key) => nodeByKey.get(key))
    .filter(Boolean)
    .map((node) => useNodeCatalogStore.getState().byType[node!.type])
    .filter(Boolean), [nodeByKey, selectedKeys])
  const totalCost = selectedSpecs.reduce((sum, item) => sum + item.credits.min, 0)
  const selectedNode = selectedKeys.length === 1 ? nodeByKey.get(selectedKeys[0]) : null
  const selectedSpec = selectedNode ? byType[selectedNode.type] : undefined
  const selectedGroup = selectedNode?.config_json?.group as WorkflowGroupDefinition | undefined

  async function publishSelectedGroup() {
    if (!selectedGroup) return
    let label = selectedGroup.name
    if (!await ask({ title: '发布为节点', confirm: '发布', description: (
      <label className="grid gap-2">节点名称
        <input defaultValue={label} onChange={event => { label = event.target.value }}
          className="w-full rounded-lg border border-line bg-panel p-3 text-editor-text" />
      </label>
    ) })) return
    if (!label?.trim()) return
    const spec = groupToNodeSpec({ ...selectedGroup, name: label.trim() }, label.trim())
    try {
      const saved = await saveAdminNodeDefinition(spec.type, spec)
      const next = [...catalogNodes.filter((node) => node.type !== saved.type), saved]
      setCatalog({ nodes: next, byType: indexByType(next), loaded: true })
      toast.success(`已发布节点组：${saved.label}`)
    } catch (err) {
      toast.error(`发布失败：${(err as Error).message}`)
    }
  }

  return (
    <aside
      className={
        embedded
          ? 'pointer-events-auto flex max-h-[calc(100vh-120px)] w-full flex-col overflow-hidden rounded-lg border border-[#34343b] bg-[#202025]/96 shadow-[0_18px_46px_-20px_rgba(0,0,0,0.85)] backdrop-blur-sm contain-[layout_paint]'
          : 'pointer-events-auto absolute right-3 top-3 z-40 hidden max-h-[calc(100%-24px)] w-[280px] flex-col overflow-hidden rounded-lg border border-[#34343b] bg-[#202025]/96 shadow-[0_18px_46px_-20px_rgba(0,0,0,0.85)] backdrop-blur-sm lg:flex contain-[layout_paint]'
      }
    >
      {publishDialog}
      <header className="flex h-12 shrink-0 items-center justify-between border-b border-[#34343b] px-4">
        <div>
          <div className="text-xs font-semibold tracking-wide text-editor-muted">任务</div>
          <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-editor-muted">
            <Activity className="size-3" />
            {running ? '运行中' : '无运行'}
          </div>
        </div>
      </header>

      <section className="border-b border-[#34343b] p-3">
        <div className="mb-2 text-xs font-medium text-editor-text">
          {selectedKeys.length > 0 ? '运行选中节点' : '运行任务'}
        </div>
        <div className="mb-3 grid grid-cols-2 gap-2 text-[11px] text-editor-muted">
          <div>运行数</div>
          <div className="text-right">{selectedKeys.length}</div>
          <div>预计消耗</div>
          <div className="text-right">{totalCost} 积分</div>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <Button
            size="sm"
            disabled={selectedKeys.length === 0 || running}
            onClick={() => runSelected(selectedKeys)}
          >
            {running ? <Loader2 className="mr-1.5 size-3 animate-spin" /> : <Play className="mr-1.5 size-3" />}
            运行选中
          </Button>
          {serverRunning ? (
            <Button size="sm" variant="destructive" onClick={cancelRun}>
              <Square className="mr-1.5 size-3" />
              停止运行
            </Button>
          ) : (
            <Button size="sm" variant="outline" disabled={!nodes.length || running} onClick={runWorkflow}>
              <Workflow className="mr-1.5 size-3" />
              运行工作流
            </Button>
          )}
        </div>
        {selectedKeys.length > 0 && (
          <div className="mt-2 grid grid-cols-2 gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={selectedKeys.length < 2 || running}
              onClick={() => {
                const groupKey = createGroupFromSelection(selectedKeys)
                if (groupKey) selectMany([groupKey])
              }}
            >
              <Boxes className="mr-1.5 size-3" />
              创建节点组
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={selectedNode?.type !== 'group_node' || running}
              onClick={() => {
                if (!selectedNode) return
                ungroupNode(selectedNode.node_key)
                selectMany([])
              }}
            >
              <Ungroup className="mr-1.5 size-3" />
              拆解节点组
            </Button>
          </div>
        )}
        {selectedGroup && (
          <Button
            size="sm"
            variant="outline"
            className="mt-2 w-full"
            disabled={running}
            onClick={publishSelectedGroup}
          >
            <UploadCloud className="mr-1.5 size-3" />
            发布为可管理节点
          </Button>
        )}
      </section>

      {selectedKeys.length > 0 ? (
        <section className="min-h-0 flex-1 overflow-y-auto p-3">
          <div className="mb-2 text-xs font-medium text-editor-text">
            {selectedKeys.length > 1 ? `已选择 ${selectedKeys.length} 个节点` : '当前节点'}
          </div>
          {selectedNode && selectedSpec && (
            <SelectedNodeSummary node={selectedNode} spec={selectedSpec} group={selectedGroup} />
          )}
          {selectedKeys.length > 1 && (
            <ul className="space-y-1">
              {selectedKeys.map((key) => {
                const node = nodeByKey.get(key)
                const item = node ? useNodeCatalogStore.getState().byType[node.type] : null
                if (!node || !item) return null
                const label = node.type === 'group_node' ? (node.config_json?.group?.name ?? item.label) : item.label
                return (
                  <li key={key} className="rounded-md border border-card-border bg-editor-bg px-2 py-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-xs text-editor-text">{label}</span>
                      <span
                        className="rounded px-1.5 py-0.5 text-[10px]"
                        style={{
                          color: WORKFLOW_STATUS_COLORS[node.status ?? 'idle'],
                          background: `${WORKFLOW_STATUS_COLORS[node.status ?? 'idle']}1f`,
                        }}
                      >
                        {WORKFLOW_STATUS_LABELS[node.status ?? 'idle']}
                      </span>
                    </div>
                    <div className="mt-1 truncate text-[10px] text-editor-muted">{key}</div>
                  </li>
                )
              })}
            </ul>
          )}
        </section>
      ) : (
        <div className="border-b border-[#34343b] px-3 py-2 text-center text-[11px] text-editor-muted">
          选择节点后可在这里运行任务
        </div>
      )}

      <section className="max-h-44 shrink-0 border-t border-[#34343b]">
        <div className="border-b border-[#34343b] px-3 py-2 text-xs font-medium text-editor-text">运行日志</div>
        <div className="max-h-32 overflow-y-auto p-3">
          {logs.length === 0 ? (
            <div className="text-[11px] text-editor-muted"><AnimatedEmpty width={94} scene="history" />暂无日志</div>
          ) : (
            <ul className="space-y-1">
              {logs.map((line, i) => (
                <li key={`${line}-${i}`} className="truncate font-mono text-[10px] text-editor-muted">{line}</li>
              ))}
            </ul>
          )}
        </div>
      </section>
    </aside>
  )
}

function SelectedNodeSummary({
  node,
  spec,
  group,
}: {
  node: WorkflowNodeDTO
  spec: NodeSpec
  group?: WorkflowGroupDefinition
}) {
  const status = node.status ?? 'idle'
  const label = group?.name ?? spec.label

  return (
    <div className="mb-3 rounded-md border border-card-border bg-editor-bg">
      <div className="flex items-start gap-2 px-3 py-2.5">
        <NodeIcon name={spec.icon} className="mt-0.5 size-4 shrink-0 text-editor-text" />
        <div className="min-w-0 flex-1">
          <div className="truncate text-xs font-medium text-editor-text">{label}</div>
          <div className="mt-0.5 truncate font-mono text-[10px] text-editor-muted">{node.node_key}</div>
        </div>
        <span
          className="rounded px-1.5 py-0.5 text-[10px]"
          style={{
            color: WORKFLOW_STATUS_COLORS[status],
            background: `${WORKFLOW_STATUS_COLORS[status]}1f`,
          }}
        >
          {WORKFLOW_STATUS_LABELS[status]}
        </span>
      </div>
      <div className="border-t border-card-border px-3 py-2 text-[11px] leading-relaxed text-editor-muted">
        参数和结果直接在画布节点上编辑与查看。
      </div>
    </div>
  )
}
