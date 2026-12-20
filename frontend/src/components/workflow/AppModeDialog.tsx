import { useEffect, useMemo, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { ExternalLink, Loader2 } from 'lucide-react'
import { toast } from '@/lib/toast'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Separator } from '@/components/ui/separator'
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger,
} from '@/components/ui/dialog'
import { useWorkflowStore } from '@/stores/workflow'
import { useNodeCatalogStore } from '@/stores/nodeCatalog'
import type { AppConfig, AppExposedInput, ConfigField } from '@/types/workflow'

const KIND_LABELS: Record<NonNullable<AppExposedInput['kind']>, string> = {
  text: '单行文本',
  textarea: '多行文本',
  number: '数字',
  select: '下拉',
  asset_picker: '素材',
  brand_kit_picker: '品牌',
}

function inferKind(field: ConfigField): AppExposedInput['kind'] {
  if (field.kind === 'textarea') return 'textarea'
  if (field.kind === 'number') return 'number'
  if (field.kind === 'select') return 'select'
  if (field.kind === 'asset_picker') return 'asset_picker'
  if (field.kind === 'brand_kit_picker') return 'brand_kit_picker'
  return 'text'
}

export function AppModeDialog() {
  const navigate = useNavigate()
  const { projectId } = useParams<{ projectId: string }>()
  const [open, setOpen] = useState(false)

  const isApp = useWorkflowStore((s) => s.isApp)
  const appConfig = useWorkflowStore((s) => s.appConfig)
  const setAppMode = useWorkflowStore((s) => s.setAppMode)
  const wfName = useWorkflowStore((s) => s.name)
  const nodes = useWorkflowStore((s) => s.nodes)
  const byType = useNodeCatalogStore((s) => s.byType)

  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [exposed, setExposed] = useState<Set<string>>(new Set()) // `${node_key}.${field_key}`
  const [outputs, setOutputs] = useState<Set<string>>(new Set())
  const [labels, setLabels] = useState<Record<string, string>>({})
  const [saving, setSaving] = useState(false)

  // Seed dialog state from current AppConfig each time it opens
  useEffect(() => {
    if (!open) return
    setTitle(appConfig?.title ?? wfName ?? '')
    setDescription(appConfig?.description ?? '')
    const e = new Set<string>()
    const l: Record<string, string> = {}
    for (const ein of appConfig?.exposed_inputs ?? []) {
      const key = `${ein.node_key}.${ein.field_key}`
      e.add(key)
      l[key] = ein.label
    }
    setExposed(e)
    setLabels(l)
    setOutputs(new Set(appConfig?.output_node_keys ?? []))
  }, [open, appConfig, wfName])

  // All node-field combinations available to expose
  const exposable = useMemo(() => {
    const items: Array<{ nodeKey: string; nodeLabel: string; field: ConfigField }> = []
    for (const n of nodes) {
      const spec = byType[n.type]
      if (!spec || !spec.config) continue
      for (const f of spec.config) {
        items.push({ nodeKey: n.node_key, nodeLabel: spec.label, field: f })
      }
    }
    return items
  }, [nodes, byType])

  // All nodes are candidates for output (we usually want generate/output category)
  const outputCandidates = useMemo(() => {
    return nodes
      .map((n) => ({ nodeKey: n.node_key, spec: byType[n.type] }))
      .filter((x) => !!x.spec && x.spec.outputs.length > 0)
  }, [nodes, byType])

  async function onSave() {
    setSaving(true)
    try {
      const exposedList: AppExposedInput[] = []
      for (const key of exposed) {
        const [nodeKey, fieldKey] = key.split('.', 2)
        const ex = exposable.find((x) => x.nodeKey === nodeKey && x.field.key === fieldKey)
        if (!ex) continue
        exposedList.push({
          node_key: nodeKey,
          field_key: fieldKey,
          label: (labels[key] || ex.field.label).trim() || ex.field.label,
          kind: inferKind(ex.field),
        })
      }
      const config: AppConfig = {
        title: title.trim() || undefined,
        description: description.trim() || undefined,
        exposed_inputs: exposedList,
        output_node_keys: [...outputs],
      }
      await setAppMode(true, config)
      toast.success('App 模式已发布')
      setOpen(false)
    } catch (err: any) {
      toast.error(err?.message || '保存失败')
    } finally {
      setSaving(false)
    }
  }

  async function onUnpublish() {
    setSaving(true)
    try {
      await setAppMode(false, null)
      toast.success('已下线 App 模式')
      setOpen(false)
    } catch (err: any) {
      toast.error(err?.message || '下线失败')
    } finally {
      setSaving(false)
    }
  }

  function toggle(set: Set<string>, k: string, v: boolean): Set<string> {
    const next = new Set(set)
    if (v) next.add(k); else next.delete(k)
    return next
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="ghost" size="sm">
          App 模式{isApp ? '（已发布）' : ''}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[85vh] max-w-2xl overflow-hidden">
        <DialogHeader>
          <DialogTitle>App 模式</DialogTitle>
          <DialogDescription>
            把当前工作流发布成一个表单页，供运营 / 客户端使用。选择哪些输入字段对外暴露，以及哪些节点的输出展示给用户。
          </DialogDescription>
        </DialogHeader>

        <div className="max-h-[60vh] space-y-4 overflow-y-auto pr-1">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="app-title">标题</Label>
              <Input id="app-title" value={title} onChange={(e) => setTitle(e.target.value)} />
            </div>
            <div className="space-y-1.5 sm:row-span-2 sm:col-span-1">
              <Label htmlFor="app-desc">说明</Label>
              <Textarea id="app-desc" value={description} onChange={(e) => setDescription(e.target.value)} rows={3} />
            </div>
          </div>

          <Separator />

          <div className="space-y-2">
            <Label className="font-mono text-[10px] uppercase tracking-wider text-editor-muted">
              暴露的输入字段
            </Label>
            {exposable.length === 0 ? (
              <p className="text-xs text-editor-muted">还没有任何节点的可配置字段。先去画布添加节点。</p>
            ) : (
              <ul className="space-y-1.5">
                {exposable.map(({ nodeKey, nodeLabel, field }) => {
                  const key = `${nodeKey}.${field.key}`
                  const on = exposed.has(key)
                  return (
                    <li key={key} className="flex items-center gap-2 rounded-sm border border-card-border p-2">
                      <input
                        type="checkbox"
                        checked={on}
                        onChange={(e) => setExposed((s) => toggle(s, key, e.target.checked))}
                      />
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-xs text-ink">
                          {nodeLabel} · <span className="text-editor-muted">{field.label}</span>
                        </div>
                        <div className="truncate font-mono text-[10px] text-editor-muted">
                          {nodeKey}.{field.key} · {KIND_LABELS[inferKind(field) ?? 'text']}
                        </div>
                      </div>
                      {on && (
                        <Input
                          className="h-7 w-40 text-xs"
                          placeholder="显示标签"
                          value={labels[key] ?? field.label}
                          onChange={(e) => setLabels((p) => ({ ...p, [key]: e.target.value }))}
                        />
                      )}
                    </li>
                  )
                })}
              </ul>
            )}
          </div>

          <Separator />

          <div className="space-y-2">
            <Label className="font-mono text-[10px] uppercase tracking-wider text-editor-muted">
              输出节点
            </Label>
            {outputCandidates.length === 0 ? (
              <p className="text-xs text-editor-muted">还没有任何节点带输出端口。</p>
            ) : (
              <ul className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                {outputCandidates.map(({ nodeKey, spec }) => {
                  const on = outputs.has(nodeKey)
                  return (
                    <li key={nodeKey} className="flex items-center gap-2 rounded-sm border border-card-border p-2">
                      <input
                        type="checkbox"
                        checked={on}
                        onChange={(e) => setOutputs((s) => toggle(s, nodeKey, e.target.checked))}
                      />
                      <div className="min-w-0">
                        <div className="truncate text-xs text-ink">{spec!.label}</div>
                        <div className="truncate font-mono text-[10px] text-editor-muted">{nodeKey}</div>
                      </div>
                    </li>
                  )
                })}
              </ul>
            )}
          </div>
        </div>

        <DialogFooter className="flex w-full items-center justify-between sm:justify-between">
          <div className="flex items-center gap-2">
            {isApp && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => navigate(`/projects/${projectId}/app`)}
              >
                <ExternalLink className="size-4" />
                打开 App
              </Button>
            )}
            {isApp && (
              <Button variant="outline" size="sm" onClick={onUnpublish} disabled={saving}>
                下线
              </Button>
            )}
          </div>
          <Button variant="pill" size="sm" onClick={onSave} disabled={saving}>
            {saving ? <Loader2 className="size-4 animate-spin" /> : null}
            {isApp ? '保存' : '发布为 App'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
