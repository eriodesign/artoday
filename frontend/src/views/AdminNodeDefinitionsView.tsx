import { wholeCredits } from '@/lib/credits'
import { Fragment, useEffect, useMemo, useState } from 'react'
import {
  Boxes, Check, Circle, Copy, Download, ImageIcon, Layers, MoreHorizontal, Play, Plus, RefreshCw, SlidersHorizontal, Sparkle, Trash2, Type, X,
} from 'lucide-react'
import { toast } from '@/lib/toast'
import { AppShell } from '@/components/AppShell'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Segmented } from '@/components/ui/segmented'
import { SearchInput } from '@/components/ui/search-field'
import { useConfirm } from '@/components/ui/confirm'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {
  CoverHead, CoverPanel, CoverWrap, Crumb, DocNote, FieldLabel, FormBlock, FormCollapse, PanelHead, SwitchFields,
} from '@/components/ui/cover'
import { cn } from '@/lib/utils'
import {
  deleteAdminNodeDefinition,
  fetchAdminNodeDefinitions,
  saveAdminNodeDefinition,
} from '@/api/nodeCatalog'
import { NODE_CATALOG } from '@/data/nodeCatalog'
import { indexByType } from '@/stores/nodeCatalog'
import { useNodeCatalogStore } from '@/stores/nodeCatalog'
import type { ConfigField, NodeSpec, PortSpec, PortType } from '@/types/workflow'

const PORT_TYPES: PortType[] = [
  'text', 'prompt', 'image', 'mask', 'video', 'audio', 'model', 'lora', 'style',
  'brand', 'color_palette', 'json', 'canvas', 'file',
]

const CONFIG_KINDS: ConfigField['kind'][] = [
  'text', 'textarea', 'number', 'slider', 'checkbox', 'seed', 'dimension_pair',
  'crop_box', 'aspect_ratio_select', 'select', 'color', 'color_list', 'asset_picker',
  'brand_kit_picker', 'file_list',
]

function pretty(node: NodeSpec): string {
  return JSON.stringify({
    ...node,
    admin: {
      ...(node.admin ?? {}),
      managed: true,
      editable: true,
    },
    enabled: node.enabled ?? true,
    sort_order: node.sort_order ?? 0,
  }, null, 2)
}

function parseJson(value: string): NodeSpec {
  const parsed = JSON.parse(value) as NodeSpec
  if (!parsed.type || !parsed.label || !parsed.category) {
    throw new Error('必须包含 type、label、category')
  }
  if (!Array.isArray(parsed.inputs) || !Array.isArray(parsed.outputs)) {
    throw new Error('inputs 和 outputs 必须是数组')
  }
  return parsed
}

function tryParseJson(value: string): NodeSpec | null {
  try {
    return parseJson(value)
  } catch {
    return null
  }
}

const CATEGORY_LABEL: Record<NodeSpec['category'], string> = { input: '输入', generate: '生成', process: '处理', output: '输出', group: '节点组' }
const CATEGORY_ICON: Record<NodeSpec['category'], typeof Sparkle> = { input: ImageIcon, generate: Sparkle, process: SlidersHorizontal, output: Download, group: Boxes }
const EXECUTOR_LABEL: Record<NodeSpec['executor'], string> = { in_process: '本地处理', worker: '引擎队列' }

function portIcon(type: PortType) {
  if (type === 'image') return ImageIcon
  if (type === 'text' || type === 'prompt') return Type
  if (type === 'video') return Play
  if (type === 'mask' || type === 'canvas') return Layers
  return Circle
}

function makePort(): PortSpec {
  return { key: 'input', type: 'image', label: '输入' }
}

function makeConfigField(kind: ConfigField['kind'] = 'text'): ConfigField {
  switch (kind) {
    case 'textarea':
      return { key: 'prompt', kind, label: '提示词', rows: 4 }
    case 'number':
      return { key: 'value', kind, label: '数值', min: 0, max: 100, step: 1, default: 0 }
    case 'slider':
      return { key: 'strength', kind, label: '强度', min: 0, max: 100, step: 1, default: 50 }
    case 'checkbox':
      return { key: 'enabled', kind, label: '启用', default: true }
    case 'seed':
      return { key: 'seed', kind, label: '种子', randomDefault: true, default: 42 }
    case 'dimension_pair':
      return { key: 'dimensions', kind, label: '尺寸', default: { width: 1024, height: 1024 }, lockAspectDefault: true }
    case 'crop_box':
      return { key: 'crop_box', kind, label: '裁剪区域', default: { x: 9, y: 9, width: 82, height: 82 } }
    case 'aspect_ratio_select':
      return {
        key: 'aspectRatio',
        kind,
        label: '画幅比例',
        default: '1:1',
        options: [
          { value: '1:1', label: '1:1' },
          { value: '16:9', label: '16:9' },
          { value: '9:16', label: '9:16' },
        ],
      }
    case 'select':
      return { key: 'mode', kind, label: '模式', default: 'standard', options: [{ value: 'standard', label: '标准' }] }
    case 'color':
      return { key: 'color', kind, label: '颜色', default: '#ffffff' }
    case 'color_list':
      return { key: 'colors', kind, label: '色板', default: ['#ffffff', '#111111'] }
    case 'asset_picker':
      return { key: 'asset_id', kind, label: '素材', accept: 'image' }
    case 'brand_kit_picker':
      return { key: 'brand_id', kind, label: '品牌资料' }
    case 'file_list':
      return { key: 'files', kind, label: '文件', accept: 'image', multiple: true }
    default:
      return { key: 'text', kind: 'text', label: '文本' }
  }
}

function parseOptions(text: string): Array<{ value: string; label: string }> {
  return text.split('\n').map((line) => {
    const [value, label] = line.split(':')
    return { value: (value ?? '').trim(), label: (label ?? value ?? '').trim() }
  }).filter((opt) => opt.value)
}

function formatOptions(options?: Array<{ value: string; label: string }>): string {
  return (options ?? []).map((opt) => `${opt.value}:${opt.label}`).join('\n')
}

function makeNodeTemplate(): NodeSpec {
  const suffix = Date.now().toString(36)
  return {
    type: `custom_node_${suffix}`,
    category: 'process',
    shortcut: 'toolbox',
    section: '自定义',
    label: '自定义节点',
    icon: 'Sparkles',
    description: '通过管理后台创建的自定义节点。',
    inputs: [{ key: 'image', type: 'image', label: '图像' }],
    outputs: [{ key: 'image', type: 'image', label: '图像' }],
    config: [{ key: 'prompt', kind: 'textarea', label: '提示词', rows: 4 }],
    executor: 'worker',
    credits: { min: 1 },
    enabled: true,
    sort_order: 0,
    admin: { managed: true, editable: true },
  }
}

export default function AdminNodeDefinitionsView({ embedded = false }: { embedded?: boolean }) {
  const Shell = embedded ? Fragment : AppShell
  const catalogNodes = useNodeCatalogStore((s) => s.nodes)
  const setCatalog = useNodeCatalogStore.setState
  const [managed, setManaged] = useState<NodeSpec[]>([])
  const [selectedType, setSelectedType] = useState<string>(catalogNodes[0]?.type ?? '')
  const [query, setQuery] = useState('')
  const [jsonText, setJsonText] = useState('')
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [mode, setMode] = useState<'form' | 'json'>('form')
  const [ask, confirmDialog] = useConfirm()

  const nodes = useMemo(() => {
    const map = new Map(catalogNodes.map((node) => [node.type, node]))
    for (const node of managed) {
      if (node.enabled === false) map.delete(node.type)
      else map.set(node.type, { ...map.get(node.type), ...node })
    }
    return [...map.values()].sort((a, b) => {
      const order = (a.sort_order ?? 0) - (b.sort_order ?? 0)
      return order || a.label.localeCompare(b.label, 'zh-Hans-CN')
    })
  }, [catalogNodes, managed])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return nodes
    return nodes.filter((node) => `${node.label} ${node.type} ${node.category} ${node.section ?? ''}`.toLowerCase().includes(q))
  }, [nodes, query])

  const draft = useMemo(() => tryParseJson(jsonText), [jsonText])
  // New or duplicated nodes may be absent from the list. Sync JSON only for a persisted selection so the default node cannot overwrite a draft.
  const persistedSelected = nodes.find((node) => node.type === selectedType)
  const selected = persistedSelected ?? (draft?.type === selectedType ? draft : nodes[0])

  useEffect(() => {
    void loadManaged()
  }, [])

  useEffect(() => {
    if (persistedSelected) setJsonText(pretty(persistedSelected))
  }, [persistedSelected?.type])

  async function loadManaged() {
    setLoading(true)
    try {
      const resp = await fetchAdminNodeDefinitions()
      setManaged(resp.nodes)
    } catch (err) {
      toast.error(`读取节点配置失败：${(err as Error).message}`)
    } finally {
      setLoading(false)
    }
  }

  async function onSave() {
    let spec: NodeSpec
    try {
      spec = parseJson(jsonText)
    } catch (err) {
      toast.error(`JSON 不合法：${(err as Error).message}`)
      return
    }

    setSaving(true)
    try {
      const saved = await saveAdminNodeDefinition(spec.type, spec)
      const nextManaged = [...managed.filter((node) => node.type !== saved.type), saved]
      setManaged(nextManaged)

      const nextCatalog = new Map(NODE_CATALOG.map((node) => [node.type, node]))
      for (const node of nextManaged) {
        if (node.enabled === false) nextCatalog.delete(node.type)
        else nextCatalog.set(node.type, { ...nextCatalog.get(node.type), ...node })
      }
      const nextNodes = [...nextCatalog.values()]
      setCatalog({ nodes: nextNodes, byType: indexByType(nextNodes), loaded: true })
      setSelectedType(saved.type)
      setJsonText(pretty(saved))
      toast.success('节点定义已保存')
    } catch (err) {
      toast.error(`保存失败：${(err as Error).message}`)
    } finally {
      setSaving(false)
    }
  }

  async function onDelete() {
    if (!persistedSelected?.admin?.managed) {
      toast.info('内置节点不能删除；保存同 type 配置可以覆盖它')
      return
    }
    const target = persistedSelected
    const yes = await ask({
      title: `删除可管理节点「${target.label}」？`,
      description: '如果它覆盖了内置节点，会恢复内置配置。',
      confirm: '删除覆盖',
      danger: true,
    })
    if (!yes) return
    setSaving(true)
    try {
      await deleteAdminNodeDefinition(target.type)
      const nextManaged = managed.filter((node) => node.type !== target.type)
      setManaged(nextManaged)
      const nextNodes = NODE_CATALOG.map((node) => nextManaged.find((m) => m.type === node.type && m.enabled !== false) ?? node)
      setCatalog({ nodes: nextNodes, byType: indexByType(nextNodes), loaded: true })
      const fallback = nextNodes.find((node) => node.type === target.type) ?? nextNodes[0]
      setSelectedType(fallback?.type ?? '')
      toast.success('已删除管理配置')
    } catch (err) {
      toast.error(`删除失败：${(err as Error).message}`)
    } finally {
      setSaving(false)
    }
  }

  function onDuplicate() {
    if (!selected) return
    const type = `${selected.type}_copy`
    const copy = {
      ...selected,
      type,
      label: `${selected.label} 副本`,
      admin: { managed: true, editable: true },
    }
    setSelectedType(type)
    setJsonText(pretty(copy))
  }

  function onNew() {
    const template = makeNodeTemplate()
    setSelectedType(template.type)
    setJsonText(pretty(template))
  }

  function patchDraft(patch: Partial<NodeSpec>) {
    const base = draft ?? selected
    if (!base) return
    setJsonText(pretty({ ...base, ...patch }))
  }

  function patchAdmin(patch: Partial<NodeSpec['admin']>) {
    patchDraft({ admin: { ...(draft?.admin ?? selected?.admin ?? {}), ...patch } })
  }

  function patchCredits(patch: Partial<NodeSpec['credits']>) {
    patchDraft({ credits: { ...(draft?.credits ?? selected?.credits ?? { min: 0 }), ...patch } })
  }

  function updatePort(side: 'inputs' | 'outputs', index: number, patch: Partial<PortSpec>) {
    const base = draft ?? selected
    if (!base) return
    const ports = [...base[side]]
    ports[index] = { ...ports[index], ...patch }
    patchDraft({ [side]: ports } as Partial<NodeSpec>)
  }

  function addPort(side: 'inputs' | 'outputs') {
    const base = draft ?? selected
    if (!base) return
    patchDraft({ [side]: [...base[side], makePort()] } as Partial<NodeSpec>)
  }

  function removePort(side: 'inputs' | 'outputs', index: number) {
    const base = draft ?? selected
    if (!base) return
    patchDraft({ [side]: base[side].filter((_, i) => i !== index) } as Partial<NodeSpec>)
  }

  function updateConfig(index: number, patch: Partial<ConfigField>) {
    const base = draft ?? selected
    if (!base) return
    const fields = [...(base.config ?? [])]
    fields[index] = { ...fields[index], ...patch } as ConfigField
    patchDraft({ config: fields })
  }

  function changeConfigKind(index: number, kind: ConfigField['kind']) {
    const base = draft ?? selected
    if (!base) return
    const current = base.config?.[index]
    const next = { ...makeConfigField(kind), key: current?.key ?? makeConfigField(kind).key, label: current?.label ?? makeConfigField(kind).label }
    updateConfig(index, next)
  }

  function addConfig(kind: ConfigField['kind'] = 'text') {
    const base = draft ?? selected
    if (!base) return
    patchDraft({ config: [...(base.config ?? []), makeConfigField(kind)] })
  }

  function removeConfig(index: number) {
    const base = draft ?? selected
    if (!base) return
    patchDraft({ config: (base.config ?? []).filter((_, i) => i !== index) })
  }

  const listStatus = (node: NodeSpec) => (node.enabled === false ? '已停用' : node.admin?.managed ? '已启用' : '内置')

  return (
    <Shell>
      <CoverWrap>
        <Crumb items={[{ label: '管理' }, { label: '节点定义管理' }]} />
        <CoverHead
          title="节点定义管理"
          desc="数据库里的定义覆盖内置节点；画布、节点库、连线规则都读这份定义。"
          actions={<>
            <DropdownMenu modal={false}>
              <DropdownMenuTrigger asChild><Button variant="outline" size="icon" aria-label="更多操作" className="size-[35px]"><MoreHorizontal /></Button></DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onClick={() => void loadManaged()} disabled={loading}><RefreshCw />重新读取</DropdownMenuItem>
                <DropdownMenuItem onClick={onDuplicate} disabled={!selected}><Copy />复制为新节点</DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem className="text-hot focus:text-hot" onClick={() => void onDelete()} disabled={saving || !persistedSelected?.admin?.managed}><Trash2 />删除覆盖</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            <Button onClick={() => void onSave()} disabled={saving}><Check />{saving ? '保存中…' : '保存定义'}</Button>
          </>}
        />

        <div className="grid grid-cols-1 items-start gap-[15px] min-[59.375rem]:grid-cols-[340px_minmax(0,1fr)]">
          <CoverPanel data-name="节点列表">
            <PanelHead title="节点列表" right={<Button variant="outline" onClick={onNew}><Plus />新建</Button>} />
            <div className="px-[13px] pt-2.5">
              <SearchInput value={query} onChange={setQuery} placeholder="搜索 type / 名称 / 分类" />
            </div>
            <div className="max-h-[calc(100vh-290px)] min-h-[200px] overflow-y-auto px-[13px] py-2">
              {filtered.map((node) => {
                const Icon = CATEGORY_ICON[node.category] ?? Sparkle
                const on = node.type === selected?.type
                return (
                  <button
                    key={node.type}
                    type="button"
                    onClick={() => setSelectedType(node.type)}
                    className={cn(
                      '-mx-1.5 flex min-h-[30px] w-[calc(100%+12px)] items-center gap-2 rounded-sm border-b border-line px-1.5 py-1 text-left text-xs last:border-b-0',
                      on ? 'bg-panel' : 'hover:bg-panel/60',
                    )}
                  >
                    <Icon className={cn('size-[14px] shrink-0', on ? 'text-mark' : 'text-mute')} />
                    <b className="min-w-0 truncate font-[650]">{node.label}</b>
                    <span className="mono min-w-0 truncate text-mute">{node.type}</span>
                    <span className={cn('ml-auto shrink-0', node.enabled === false ? 'text-hot' : 'text-mute')}>{listStatus(node)}</span>
                  </button>
                )
              })}
              {filtered.length === 0 && <p className="py-6 text-center text-xs text-mute">没有匹配的节点</p>}
            </div>
          </CoverPanel>

          <CoverPanel data-name="节点定义">
            <PanelHead
              title={draft?.label ?? selected?.label ?? '未选择节点'}
              right={<Segmented<'form' | 'json'> aria-label="编辑方式" size="sm" value={mode} onChange={setMode} options={[{ value: 'form', label: '表单' }, { value: 'json', label: 'JSON' }]} />}
            />
            {mode === 'json' ? (
              <div className="p-[13px]">
                <Textarea
                  value={jsonText}
                  onChange={(e) => setJsonText(e.target.value)}
                  spellCheck={false}
                  className="min-h-[520px] resize-y font-mono text-xs leading-relaxed"
                  aria-label="节点定义 JSON"
                />
                {!draft && <p className="mt-2 text-xs text-hot">JSON 当前无法解析：必须包含 type、label、category，inputs / outputs 是数组。</p>}
              </div>
            ) : !draft ? (
              <div className="p-[13px]">
                <DocNote className="mt-0 border-hot text-hot">JSON 当前无法解析，切到「JSON」修复后可继续表单编辑。</DocNote>
              </div>
            ) : (
              <>
                <FormBlock title="基础配置">
                  <SwitchFields>
                    <FieldLabel label="节点类型"><Input value={draft.type} onChange={(e) => patchDraft({ type: e.target.value })} className="font-mono" /></FieldLabel>
                    <FieldLabel label="显示名称"><Input value={draft.label} onChange={(e) => patchDraft({ label: e.target.value })} /></FieldLabel>
                    <FieldLabel label="分类">
                      <Select value={draft.category} onValueChange={(v) => patchDraft({ category: v as NodeSpec['category'] })}>
                        <SelectTrigger><SelectValue /></SelectTrigger>
                        <SelectContent>{(Object.keys(CATEGORY_LABEL) as NodeSpec['category'][]).map((c) => <SelectItem key={c} value={c}>{CATEGORY_LABEL[c]}</SelectItem>)}</SelectContent>
                      </Select>
                    </FieldLabel>
                    <FieldLabel label="执行器">
                      <Select value={draft.executor} onValueChange={(v) => patchDraft({ executor: v as NodeSpec['executor'] })}>
                        <SelectTrigger><SelectValue /></SelectTrigger>
                        <SelectContent>{(Object.keys(EXECUTOR_LABEL) as NodeSpec['executor'][]).map((x) => <SelectItem key={x} value={x}>{EXECUTOR_LABEL[x]}</SelectItem>)}</SelectContent>
                      </Select>
                    </FieldLabel>
                    <FieldLabel label="图标"><Input value={draft.icon} onChange={(e) => patchDraft({ icon: e.target.value })} className="font-mono" /></FieldLabel>
                    <FieldLabel label="排序"><Input type="number" value={draft.sort_order ?? 0} onChange={(e) => patchDraft({ sort_order: Number(e.target.value) })} /></FieldLabel>
                  </SwitchFields>
                  <FormCollapse summary="更多 · 分组、快捷分类、说明、启用">
                    <div className="grid gap-2.5">
                      <SwitchFields>
                        <FieldLabel label="左侧快捷分类"><Input value={draft.shortcut ?? ''} onChange={(e) => patchDraft({ shortcut: e.target.value as NodeSpec['shortcut'] || undefined })} className="font-mono" /></FieldLabel>
                        <FieldLabel label="分组"><Input value={draft.section ?? ''} onChange={(e) => patchDraft({ section: e.target.value || undefined })} /></FieldLabel>
                      </SwitchFields>
                      <FieldLabel label="说明" full><Textarea value={draft.description} onChange={(e) => patchDraft({ description: e.target.value })} rows={3} /></FieldLabel>
                      <div className="flex flex-wrap items-center gap-4 text-[13px] font-normal">
                        <label className="flex items-center gap-2"><input type="checkbox" checked={draft.enabled !== false} onChange={(e) => patchDraft({ enabled: e.target.checked })} />启用</label>
                        <label className="flex items-center gap-2"><input type="checkbox" checked={draft.admin?.managed ?? false} onChange={(e) => patchAdmin({ managed: e.target.checked, editable: true })} />数据库管理</label>
                      </div>
                    </div>
                  </FormCollapse>
                </FormBlock>

                <PortList title="输入端口" ports={draft.inputs} onAdd={() => addPort('inputs')} onPatch={(i, p) => updatePort('inputs', i, p)} onRemove={(i) => removePort('inputs', i)} />
                <PortList title="输出端口" ports={draft.outputs} onAdd={() => addPort('outputs')} onPatch={(i, p) => updatePort('outputs', i, p)} onRemove={(i) => removePort('outputs', i)} />

                <FormBlock title="参数与积分">
                  <SwitchFields>
                    <FieldLabel label="默认参数">
                      <div className="flex h-[39px] items-center overflow-hidden rounded-md border border-field-line bg-field px-2.5 text-[13px] font-medium">
                        <span className="truncate">{(draft.config ?? []).map((f) => f.label).join('、') || '没有参数'}</span>
                      </div>
                    </FieldLabel>
                    <FieldLabel label="积分类型">
                      <Select value={draft.credits?.formula ? 'model' : 'fixed'} onValueChange={(v) => patchCredits({ formula: v === 'model' ? (draft.credits?.formula || 'model') : undefined })}>
                        <SelectTrigger><SelectValue /></SelectTrigger>
                        <SelectContent><SelectItem value="fixed">固定积分</SelectItem><SelectItem value="model">按模型结算</SelectItem></SelectContent>
                      </Select>
                    </FieldLabel>
                    <FieldLabel label="最低积分"><Input type="number" min={0} step={1} value={wholeCredits(draft.credits?.min ?? 0)} onChange={(e) => patchCredits({ min: wholeCredits(Number(e.target.value)) })} /></FieldLabel>
                    <FieldLabel label="最高积分"><Input type="number" min={0} step={1} value={draft.credits?.max == null ? '' : wholeCredits(draft.credits.max)} placeholder="不限" onChange={(e) => patchCredits({ max: e.target.value === '' ? undefined : wholeCredits(Number(e.target.value)) })} /></FieldLabel>
                  </SwitchFields>
                  <FormCollapse summary={`参数表单 · ${(draft.config ?? []).length} 项`}>
                    <div className="grid gap-2">
                      {(draft.config ?? []).map((field, index) => (
                        <ConfigFieldEditor
                          key={`${field.key}-${index}`}
                          field={field}
                          onPatch={(patch) => updateConfig(index, patch)}
                          onKindChange={(kind) => changeConfigKind(index, kind)}
                          onRemove={() => removeConfig(index)}
                        />
                      ))}
                      {(draft.config ?? []).length === 0 && <p className="rounded-md border border-dashed border-line py-5 text-center text-xs font-normal text-mute">暂无参数，节点只通过端口传值。</p>}
                      <Button variant="outline" size="sm" className="self-start" onClick={() => addConfig('text')}><Plus />添加参数</Button>
                    </div>
                  </FormCollapse>
                  <DocNote>保存相同 type 会覆盖内置节点；保存新 type 会新增节点。生产环境需设置 NODE_ADMIN_USER_IDS，否则只在本地 / 测试环境开放。</DocNote>
                </FormBlock>
              </>
            )}
          </CoverPanel>
        </div>
      </CoverWrap>
      {confirmDialog}
    </Shell>
  )
}

/**
 * Show an icon, name, monospaced key and requirement per port. Expand Edit to change the key, label and
 * type.
 */
function PortList({ title, ports, onAdd, onPatch, onRemove }: {
  title: string
  ports: PortSpec[]
  onAdd: () => void
  onPatch: (index: number, patch: Partial<PortSpec>) => void
  onRemove: (index: number) => void
}) {
  const [open, setOpen] = useState<number | null>(null)
  return (
    <FormBlock title={title} right={<button type="button" onClick={onAdd} className="inline-flex items-center gap-1 font-[650] text-editor-text hover:text-mark"><Plus className="size-3" />添加端口</button>}>
      <div>
        {ports.map((port, index) => {
          const Icon = portIcon(port.type)
          return (
            <div key={`${port.key}-${index}`} className="border-b border-line last:border-b-0">
              <div className="flex min-h-[30px] items-center gap-2 py-1 text-xs">
                <Icon className="size-[14px] shrink-0 text-mute" />
                <b className="min-w-0 truncate font-[650]">{port.label}</b>
                <span className="mono min-w-0 truncate text-mute">{port.key}</span>
                <span className="ml-auto shrink-0 text-mute">{port.required ? '必填' : (port.accepts?.length ?? 0) > 1 ? `可接 ${port.accepts!.length} 种` : '选填'}</span>
                <button type="button" className="shrink-0 font-[650] hover:text-mark" onClick={() => setOpen(open === index ? null : index)}>{open === index ? '收起' : '编辑'}</button>
              </div>
              {open === index && (
                <div className="mb-2 grid grid-cols-1 gap-2 rounded-md border border-field-line bg-recess p-2 sm:grid-cols-[1fr_1fr_1fr_auto]">
                  <Input value={port.key} onChange={(e) => onPatch(index, { key: e.target.value })} placeholder="key" className="font-mono" />
                  <Input value={port.label} onChange={(e) => onPatch(index, { label: e.target.value })} placeholder="显示名" />
                  <Select value={port.type} onValueChange={(v) => onPatch(index, { type: v as PortType })}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>{PORT_TYPES.map((type) => <SelectItem key={type} value={type}>{type}</SelectItem>)}</SelectContent>
                  </Select>
                  <Button variant="ghost" size="icon" onClick={() => onRemove(index)} title="删除端口" aria-label="删除端口"><X /></Button>
                  <label className="col-span-full flex items-center gap-2 text-xs font-normal text-mute">
                    <input type="checkbox" checked={!!port.required} onChange={(e) => onPatch(index, { required: e.target.checked || undefined })} />必填端口
                  </label>
                </div>
              )}
            </div>
          )
        })}
        {ports.length === 0 && <p className="py-4 text-center text-xs text-mute">暂无端口</p>}
      </div>
    </FormBlock>
  )
}

function Field({
  label,
  children,
  className = '',
}: {
  label: string
  children: React.ReactNode
  className?: string
}) {
  return (
    <label className={`block space-y-1 ${className}`}>
      <Label className="text-[11px] font-[610] text-mute">{label}</Label>
      {children}
    </label>
  )
}

function ConfigFieldEditor({
  field,
  onPatch,
  onKindChange,
  onRemove,
}: {
  field: ConfigField
  onPatch: (patch: Partial<ConfigField>) => void
  onKindChange: (kind: ConfigField['kind']) => void
  onRemove: () => void
}) {
  const anyField = field as any
  const optionsText = 'options' in field ? formatOptions(field.options) : ''
  const supportsRange = ['number', 'slider'].includes(field.kind)
  const supportsDefaultText = ['text', 'textarea', 'select', 'aspect_ratio_select', 'color'].includes(field.kind)

  return (
    <div className="rounded-md border border-field-line bg-recess p-2.5 font-normal">
      <div className="mb-2.5 grid grid-cols-1 gap-2 sm:grid-cols-[1fr_1fr_150px_auto]">
        <Input value={field.key} onChange={(e) => onPatch({ key: e.target.value } as Partial<ConfigField>)} placeholder="key" />
        <Input value={field.label} onChange={(e) => onPatch({ label: e.target.value } as Partial<ConfigField>)} placeholder="显示名" />
        <Select value={field.kind} onValueChange={(v) => onKindChange(v as ConfigField['kind'])}>
          <SelectTrigger><SelectValue /></SelectTrigger>
          <SelectContent>{CONFIG_KINDS.map((kind) => <SelectItem key={kind} value={kind}>{kind}</SelectItem>)}</SelectContent>
        </Select>
        <Button variant="ghost" size="icon" onClick={onRemove} title="删除参数" aria-label="删除参数"><X /></Button>
      </div>

      {supportsRange && (
        <div className="mb-3 grid grid-cols-4 gap-2">
          <Field label="min">
            <Input type="number" value={anyField.min ?? ''} onChange={(e) => onPatch({ min: e.target.value === '' ? undefined : Number(e.target.value) } as Partial<ConfigField>)} />
          </Field>
          <Field label="max">
            <Input type="number" value={anyField.max ?? ''} onChange={(e) => onPatch({ max: e.target.value === '' ? undefined : Number(e.target.value) } as Partial<ConfigField>)} />
          </Field>
          <Field label="step">
            <Input type="number" value={anyField.step ?? ''} onChange={(e) => onPatch({ step: e.target.value === '' ? undefined : Number(e.target.value) } as Partial<ConfigField>)} />
          </Field>
          <Field label="default">
            <Input type="number" value={anyField.default ?? ''} onChange={(e) => onPatch({ default: e.target.value === '' ? undefined : Number(e.target.value) } as Partial<ConfigField>)} />
          </Field>
        </div>
      )}

      {field.kind === 'textarea' && (
        <div className="mb-3 grid grid-cols-2 gap-2">
          <Field label="行数">
            <Input type="number" value={field.rows ?? ''} onChange={(e) => onPatch({ rows: e.target.value === '' ? undefined : Number(e.target.value) } as Partial<ConfigField>)} />
          </Field>
          <Field label="占位文本">
            <Input value={field.placeholder ?? ''} onChange={(e) => onPatch({ placeholder: e.target.value } as Partial<ConfigField>)} />
          </Field>
        </div>
      )}

      {(field.kind === 'select' || field.kind === 'aspect_ratio_select') && (
        <Field label="选项（每行 value:label）" className="mb-3">
          <Textarea
            value={optionsText}
            onChange={(e) => onPatch({ options: parseOptions(e.target.value) } as Partial<ConfigField>)}
            rows={4}
            className="font-mono text-xs"
          />
        </Field>
      )}

      {supportsDefaultText && (
        <Field label="默认值">
          <Input value={anyField.default ?? ''} onChange={(e) => onPatch({ default: e.target.value } as Partial<ConfigField>)} />
        </Field>
      )}

      {field.kind === 'checkbox' && (
        <label className="flex items-center gap-2 text-xs text-mute">
          <input
            type="checkbox"
            checked={!!field.default}
            onChange={(e) => onPatch({ default: e.target.checked } as Partial<ConfigField>)}
          />
          默认开启
        </label>
      )}

      {field.kind === 'seed' && (
        <div className="grid grid-cols-2 gap-2">
          <label className="flex items-center gap-2 text-xs text-mute">
            <input
              type="checkbox"
              checked={field.randomDefault ?? true}
              onChange={(e) => onPatch({ randomDefault: e.target.checked } as Partial<ConfigField>)}
            />
            默认随机
          </label>
          <Field label="默认种子">
            <Input type="number" value={field.default ?? 42} onChange={(e) => onPatch({ default: Number(e.target.value) } as Partial<ConfigField>)} />
          </Field>
        </div>
      )}

      {field.kind === 'crop_box' && (
        <div className="grid grid-cols-4 gap-2">
          {(['x', 'y', 'width', 'height'] as const).map((key) => (
            <Field key={key} label={key}>
              <Input
                type="number"
                value={field.default?.[key] ?? ''}
                onChange={(e) => onPatch({
                  default: {
                    ...(field.default ?? { x: 9, y: 9, width: 82, height: 82 }),
                    [key]: e.target.value === '' ? 0 : Number(e.target.value),
                  },
                } as Partial<ConfigField>)}
              />
            </Field>
          ))}
        </div>
      )}

      {field.kind === 'file_list' && (
        <div className="grid grid-cols-2 gap-2">
          <Field label="文件类型">
            <Select value={field.accept ?? 'any'} onValueChange={(v) => onPatch({ accept: v as 'image' | 'video' | 'any' } as Partial<ConfigField>)}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="image">image</SelectItem><SelectItem value="video">video</SelectItem><SelectItem value="any">any</SelectItem></SelectContent>
            </Select>
          </Field>
          <label className="flex items-end gap-2 pb-2 text-xs text-mute">
            <input
              type="checkbox"
              checked={!!field.multiple}
              onChange={(e) => onPatch({ multiple: e.target.checked } as Partial<ConfigField>)}
            />
            允许多选
          </label>
        </div>
      )}
    </div>
  )
}
