import { AnimatedEmpty } from '@/components/AnimatedEmpty'
import { useEffect, useState } from 'react'
import { nanoid } from 'nanoid'
import {
  CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList,
} from '@/components/ui/command'
import { useNodeCatalogStore } from '@/stores/nodeCatalog'
import { useWorkflowStore } from '@/stores/workflow'
import { useWorkflowSelectionStore } from '@/stores/workflowSelection'
import { NODE_CATEGORIES } from '@/data/nodeCatalog'
import type { NodeSpec, WorkflowGroupDefinition, WorkflowNodeDTO } from '@/types/workflow'
import { instantiateSpecNode } from '@/lib/groupNode'
import { visibleCanvasCenterPosition } from '@/lib/workflowViewport'
import { NodeIcon } from './icon'

const HIDDEN_NEW_NODE_TYPES = new Set(['upload_image', 'upload_video'])

function creditLabel(spec: NodeSpec) {
  return `${spec.credits.min}${spec.credits.max ? `-${spec.credits.max}` : ''} 积分`
}

/**
 * Global Cmd/Ctrl+K node search. Inserts the picked node at the current
 * viewport center. Must be rendered inside ReactFlowProvider so it can read
 * the viewport.
 */
export function GlobalNodeSearch() {
  const [open, setOpen] = useState(false)
  const nodes = useNodeCatalogStore((s) => s.nodes)
  const storeNodes = useWorkflowStore((s) => s.nodes)
  const groups = useWorkflowStore((s) => s.groups)
  const setNodes = useWorkflowStore((s) => s.setNodes)
  const select = useWorkflowSelectionStore((s) => s.select)
  useEffect(() => {
    function isTyping(el: EventTarget | null) {
      const n = el as HTMLElement | null
      if (!n) return false
      return n.tagName === 'INPUT' || n.tagName === 'TEXTAREA' || n.isContentEditable
    }
    function onKey(e: KeyboardEvent) {
      const mod = e.metaKey || e.ctrlKey
      if (mod && e.key.toLowerCase() === 'k') {
        if (isTyping(e.target) && !open) {
          // Allow Cmd+K from anywhere; only re-stop when already-open dialog handles its own keys
        }
        e.preventDefault()
        setOpen((v) => !v)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])

  function onPick(spec: NodeSpec) {
    const { x, y } = visibleCanvasCenterPosition()
    const node = instantiateSpecNode(spec, `${spec.type}_${nanoid(8)}`, { x, y })
    setNodes([...storeNodes, node])
    select(node.node_key)
    setOpen(false)
  }

  function onPickGroup(group: WorkflowGroupDefinition) {
    const { x, y } = visibleCanvasCenterPosition()
    const node: WorkflowNodeDTO = {
      node_key: `group_node_${nanoid(8)}`,
      type: 'group_node',
      position_x: x,
      position_y: y,
      config_json: { groupId: group.id, group },
      inputs: group.inputs,
      outputs: group.outputs,
      status: 'idle',
      result: null,
    }
    setNodes([...storeNodes, node])
    select(node.node_key)
    setOpen(false)
  }

  const grouped = [
    ...NODE_CATEGORIES.map((c) => ({
      ...c,
      items: nodes.filter((n) => (
        n.type !== 'group_node' &&
        !HIDDEN_NEW_NODE_TYPES.has(n.type) &&
        !n.shortcut?.includes('model') &&
        n.category === c.key
      )),
    })),
    { key: 'text_model', label: '文字模型', color: '#f7ffa8', items: nodes.filter((n) => n.shortcut === 'text_model') },
    { key: 'image_model', label: '图片模型', color: '#f7ffa8', items: nodes.filter((n) => n.shortcut === 'image_model') },
    { key: 'video_model', label: '视频模型', color: '#f7ffa8', items: nodes.filter((n) => n.shortcut === 'video_model') },
    { key: 'three_d_model', label: '3D 模型', color: '#f7ffa8', items: nodes.filter((n) => n.shortcut === 'three_d_model') },
  ].filter((g) => g.items.length > 0)

  const groupItems = groups.map((group) => ({
    key: group.id,
    label: group.name,
    description: `${group.nodes.length} 个节点 · ${group.inputs.length} 输入 · ${group.outputs.length} 输出`,
    group,
  }))

  return (
    <CommandDialog open={open} onOpenChange={setOpen}>
      <CommandInput placeholder="搜索节点… (Cmd+K)" />
      <CommandList>
        <CommandEmpty><AnimatedEmpty width={94} scene="search" />没有匹配的节点</CommandEmpty>
        {groupItems.length > 0 && (
          <CommandGroup heading="节点组">
            {groupItems.map((item) => (
              <CommandItem
                key={item.key}
                value={`${item.label} ${item.description}`}
                onSelect={() => onPickGroup(item.group)}
                className="flex items-center gap-2"
              >
                <NodeIcon name="Boxes" className="size-4 shrink-0 text-editor-muted" />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-xs font-medium text-ink">{item.label}</div>
                  <div className="truncate text-[11px] text-editor-muted">{item.description}</div>
                </div>
                <span className="shrink-0 font-mono text-[10px] text-editor-muted">0 积分</span>
              </CommandItem>
            ))}
          </CommandGroup>
        )}
        {grouped.map((g) => (
          <CommandGroup key={g.key} heading={g.label}>
            {g.items.map((spec) => (
              <CommandItem
                key={spec.type}
                value={`${spec.label} ${spec.type} ${spec.description}`}
                onSelect={() => onPick(spec)}
                className="flex items-center gap-2"
              >
                <NodeIcon name={spec.icon} className="size-4 shrink-0 text-editor-muted" />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-xs font-medium text-ink">{spec.label}</div>
                  <div className="truncate text-[11px] text-editor-muted">{spec.description}</div>
                </div>
                <span className="shrink-0 font-mono text-[10px] text-editor-muted">
                  {creditLabel(spec)}
                </span>
              </CommandItem>
            ))}
          </CommandGroup>
        ))}
      </CommandList>
    </CommandDialog>
  )
}
