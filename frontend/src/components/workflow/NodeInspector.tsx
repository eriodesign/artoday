import { publicModelText } from '@/lib/models'
import { ScrubField } from '@/components/ui/ScrubField'
import { RatioCards } from '@/components/ui/RatioPicker'
import { useConfirm } from '@/components/ui/confirm'
import { DraftInput, DraftTextarea } from '@/components/ui/DraftField'
import { Trash2, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select'
import { useWorkflowStore } from '@/stores/workflow'
import { useWorkflowSelectionStore } from '@/stores/workflowSelection'
import { useNodeCatalogStore } from '@/stores/nodeCatalog'
import type { ConfigField } from '@/types/workflow'
import { NodeIcon } from './icon'
import { FileDropzone } from './FileDropzone'

/**
 * Inspector for the currently-selected node. Renders the node's editable
 * config fields (the actual work the user does on this node — e.g. typing
 * prompts) plus a delete action. Run-related state shows up inline only when
 * relevant; we don't show "rerun" buttons for nodes that have never run.
 */
export function NodeInspector({ embedded = false }: { embedded?: boolean }) {
  const [ask, confirmDialog] = useConfirm()
  const selectedKey = useWorkflowSelectionStore((s) => s.selectedNodeKey)
  const select = useWorkflowSelectionStore((s) => s.select)

  const node = useWorkflowStore((s) =>
    selectedKey ? s.nodes.find((n) => n.node_key === selectedKey) : null,
  )
  const setNodes = useWorkflowStore((s) => s.setNodes)
  const nodes = useWorkflowStore((s) => s.nodes)
  const edges = useWorkflowStore((s) => s.edges)
  const setEdges = useWorkflowStore((s) => s.setEdges)
  const updateNodeConfig = useWorkflowStore((s) => s.updateNodeConfig)

  const spec = useNodeCatalogStore((s) => (node ? s.byType[node.type] : undefined))

  if (!selectedKey || !node || !spec) {
    return (
      <div className="flex h-full flex-col">
        <header className="flex h-12 items-center border-b border-card-border px-4">
          <span className="text-sm font-semibold text-editor-text">检查器</span>
        </header>
        <div className="flex flex-1 items-center justify-center px-6 text-center text-xs text-editor-muted">
          点击节点查看参数
        </div>
      </div>
    )
  }

  async function onDelete() {
    if (!await ask({ title: '删除节点？', description: `「${spec!.label}」及其相关连线将被删除。`, confirm: '删除节点', danger: true })) return
    setNodes(nodes.filter((n) => n.node_key !== selectedKey))
    setEdges(edges.filter((e) => e.source_node_key !== selectedKey && e.target_node_key !== selectedKey))
    select(null)
  }

  return (
    <div className="flex h-full flex-col">
      {confirmDialog}
      {!embedded && (
        <header className="flex h-12 shrink-0 items-center justify-between border-b border-card-border px-4">
          <div className="flex min-w-0 items-center gap-2">
            <NodeIcon name={spec.icon} className="size-4 text-editor-text" />
            <span className="truncate text-sm font-semibold text-editor-text">{spec.label}</span>
          </div>
          <div className="flex items-center gap-1">
            <Button variant="ghost" size="icon" onClick={onDelete} title="删除节点">
              <Trash2 className="size-4 text-editor-muted hover:text-coral" />
            </Button>
            <Button variant="ghost" size="icon" onClick={() => select(null)} title="收起">
              <X className="size-4" />
            </Button>
          </div>
        </header>
      )}
      {embedded && (
        <div className="flex items-center justify-end border-b border-card-border px-4 py-2">
          <Button variant="ghost" size="sm" onClick={onDelete} title="删除节点">
            <Trash2 className="mr-1.5 size-3.5 text-editor-muted" />
            删除
          </Button>
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        {spec.description && (
          <p className="mb-4 text-xs leading-relaxed text-editor-muted">{spec.description}</p>
        )}

        {!spec.config || spec.config.length === 0 ? (
          <p className="text-xs text-editor-muted">此节点无可配置参数</p>
        ) : (
          <div className="space-y-4">
            {spec.config.map((field) => (
              <ConfigInput
                key={selectedKey + field.key}
                field={field}
                value={node.config_json?.[field.key] ?? (field as any).default ?? defaultForKind(field)}
                onChange={(v) => updateNodeConfig(selectedKey!, { [field.key]: v })}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

function defaultForKind(field: ConfigField): any {
  switch (field.kind) {
    case 'text':
    case 'textarea':
    case 'select':
    case 'color':
    case 'model_picker':
      return ''
    case 'number':
    case 'slider':
      return field.min ?? 0
    case 'checkbox':
      return false
    case 'seed':
      return { random: field.randomDefault ?? true, value: field.default ?? 42 }
    case 'dimension_pair':
      return { width: 1024, height: 1024, ...(field.default ?? {}), lockAspect: field.lockAspectDefault ?? true }
    case 'crop_box':
      return { x: 9, y: 9, width: 82, height: 82, ...(field.default ?? {}) }
    case 'aspect_ratio_select':
      return field.default ?? field.options[0]?.value ?? '1:1'
    case 'color_list':
      return []
    case 'asset_picker':
    case 'brand_kit_picker':
    case 'file_list':
      return null
  }
}

function ConfigInput({
  field, value, onChange,
}: { field: ConfigField; value: any; onChange: (v: any) => void }) {
  const id = `cfg-${field.key}`
  const rustModels = useNodeCatalogStore((s) => s.rustModels)
  switch (field.kind) {
    case 'model_picker': {
      const current = value ?? field.default ?? 'auto'
      const options = new Map([
        ['auto', '智能路由 (auto)'], ['vision/default', '默认视觉 (vision/default)'],
        ['image/default', '默认图像 (image/default)'], ['video/default', '默认视频 (video/default)'],
      ])
      for (const m of rustModels) options.set(m.code || m.id, m.display_name)
      if (!options.has(current)) options.set(current, publicModelText(current))
      return (
        <div className="space-y-1.5">
          <Label htmlFor={id}>{field.label}</Label>
          <select id={id} value={current} onChange={e => onChange(e.target.value)}
            className="w-full rounded-md border border-card-border bg-panel p-2 text-xs">
            {[...options].map(([code, name]) => <option key={code} value={code}>{name}</option>)}
          </select>
          <details className="text-xs text-editor-muted">
            <summary className="cursor-pointer">自定义模型代码…</summary>
            <DraftInput type="password" autoComplete="off" aria-label="自定义模型代码…" delay={350}
              value={current} onCommit={onChange} onFocus={e => e.currentTarget.select()}
              className="mt-1.5 w-full rounded-md border border-card-border bg-panel p-2" />
          </details>
        </div>
      )
    }
    case 'text':
      return (
        <div className="space-y-1.5">
          <Label htmlFor={id}>{field.label}</Label>
          <Input
            id={id}
            value={value ?? ''}
            onChange={(e) => onChange(e.target.value)}
            placeholder={field.placeholder}
          />
        </div>
      )
    case 'textarea':
      return (
        <div className="space-y-1.5">
          <Label htmlFor={id}>{field.label}</Label>
          <Textarea
            id={id}
            value={value ?? ''}
            onChange={(e) => onChange(e.target.value)}
            placeholder={field.placeholder}
            rows={field.rows ?? 5}
            className="min-h-[120px] resize-y"
          />
        </div>
      )
    case 'slider':
      return <ScrubField label={field.label} min={field.min} max={field.max} step={field.step}
        value={Number(value ?? field.default ?? field.min)} onChange={onChange} />
    case 'number':
      return (
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-3">
            <Label htmlFor={id}>{field.label}</Label>
            <span className="text-xs text-editor-muted">{value ?? ''}</span>
          </div>
          <Input
            id={id}
            type="number"
            value={value ?? ''}
            min={field.min}
            max={field.max}
            step={field.step}
            onChange={(e) => onChange(e.target.value === '' ? null : Number(e.target.value))}
          />
        </div>
      )
    case 'aspect_ratio_select':
      return (
        <div className="space-y-1.5">
          <Label>{field.label}</Label>
          <RatioCards label={field.label} value={value ?? ''} options={field.options} onChange={onChange} />
        </div>
      )
    case 'select':
      return (
        <div className="space-y-1.5">
          <Label>{field.label}</Label>
          <Select value={value ?? ''} onValueChange={onChange}>
            <SelectTrigger><SelectValue placeholder="选择…" /></SelectTrigger>
            <SelectContent>
              {field.options.map((opt) => (
                <SelectItem key={opt.value} value={opt.value}>{opt.label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )
    case 'checkbox':
      return (
        <label className="flex items-center gap-2 rounded-md border border-card-border px-3 py-2 text-sm text-editor-text">
          <input
            id={id}
            type="checkbox"
            checked={!!value}
            onChange={(e) => onChange(e.target.checked)}
            className="size-4"
          />
          {field.label}
        </label>
      )
    case 'seed': {
      const current = typeof value === 'object' && value !== null ? value : { random: true, value: value ?? field.default ?? 42 }
      return (
        <div className="space-y-1.5">
          <Label>{field.label}</Label>
          <label className="flex items-center gap-2 text-sm text-editor-text">
            <input
              type="checkbox"
              checked={!!current.random}
              onChange={(e) => onChange({ ...current, random: e.target.checked })}
            />
            随机
          </label>
          <Input
            type="number"
            value={current.value ?? ''}
            disabled={!!current.random}
            onChange={(e) => onChange({ ...current, value: e.target.value === '' ? null : Number(e.target.value) })}
          />
        </div>
      )
    }
    case 'dimension_pair': {
      const current = typeof value === 'object' && value !== null ? value : defaultForKind(field)
      return (
        <div className="space-y-1.5">
          <Label>{field.label}</Label>
          <div className="grid grid-cols-[1fr_1fr_auto] gap-2">
            <Input
              type="number"
              value={current.width ?? ''}
              onChange={(e) => onChange({ ...current, width: e.target.value === '' ? null : Number(e.target.value) })}
              placeholder="W"
            />
            <Input
              type="number"
              value={current.height ?? ''}
              onChange={(e) => onChange({ ...current, height: e.target.value === '' ? null : Number(e.target.value) })}
              placeholder="H"
            />
            <label className="flex items-center gap-1 text-xs text-editor-muted">
              <input
                type="checkbox"
                checked={!!current.lockAspect}
                onChange={(e) => onChange({ ...current, lockAspect: e.target.checked })}
              />
              锁定
            </label>
          </div>
        </div>
      )
    }
    case 'crop_box':
      return null
    case 'color':
      return (
        <div className="space-y-1.5">
          <Label htmlFor={id}>{field.label}</Label>
          <div className="flex items-center gap-2">
            <input
              id={id}
              type="color"
              value={value || '#000000'}
              onChange={(e) => onChange(e.target.value)}
              className="h-8 w-12 cursor-pointer rounded-sm border border-hairline bg-transparent"
            />
            <Input value={value ?? ''} onChange={(e) => onChange(e.target.value)} className="flex-1" />
          </div>
        </div>
      )
    case 'color_list': {
      const list: string[] = Array.isArray(value) ? value : []
      return (
        <div className="space-y-1.5">
          <Label>{field.label}</Label>
          <div className="flex flex-wrap items-center gap-1.5">
            {list.map((c, i) => (
              <div key={i} className="flex items-center gap-1">
                <input
                  type="color"
                  value={c}
                  onChange={(e) => {
                    const next = [...list]; next[i] = e.target.value; onChange(next)
                  }}
                  className="h-6 w-6 cursor-pointer rounded-sm border border-hairline"
                />
                <button
                  type="button"
                  className="text-[10px] text-editor-muted hover:text-coral"
                  onClick={() => onChange(list.filter((_, j) => j !== i))}
                >
                  ×
                </button>
              </div>
            ))}
            <button
              type="button"
              onClick={() => onChange([...list, '#888888'])}
              className="rounded-sm border border-dashed border-hairline px-2 py-0.5 text-[11px] text-editor-muted hover:border-editor-text hover:text-editor-text"
            >
              + 加色
            </button>
          </div>
        </div>
      )
    }
    case 'asset_picker':
    case 'file_list':
      if (field.kind === 'file_list') {
        return (
          <div className="space-y-1.5">
            <Label>{field.label}</Label>
            <FileDropzone
              value={value}
              accept={field.accept}
              multiple={field.multiple}
              onChange={onChange}
            />
          </div>
        )
      }
      return (
        <div className="space-y-1.5">
          <Label htmlFor={id}>{field.label}</Label>
          <Input
            id={id}
            type="number"
            placeholder="素材 ID（占位，资源库待接）"
            value={value ?? ''}
            onChange={(e) => onChange(e.target.value === '' ? null : Number(e.target.value))}
          />
        </div>
      )
    case 'brand_kit_picker':
      return (
        <div className="space-y-1.5">
          <Label htmlFor={id}>{field.label}</Label>
          <Input
            id={id}
            type="number"
            placeholder="品牌套件 ID（占位）"
            value={value ?? ''}
            onChange={(e) => onChange(e.target.value === '' ? null : Number(e.target.value))}
          />
        </div>
      )
  }
}
