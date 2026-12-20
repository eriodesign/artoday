import { AnimatedEmpty } from '@/components/AnimatedEmpty'
import { imageSrc } from '@/lib/imageUrl'
import { useMemo, useState, type DragEvent } from 'react'
import { nanoid } from 'nanoid'
import { useNavigate } from 'react-router-dom'
import { toast } from '@/lib/toast'
import {
  Bot, Boxes, File, Film, History, Image as ImageIcon, LogOut, Palette, Search, Settings, Trash2, UploadCloud, Video,
} from 'lucide-react'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { useAuthStore } from '@/stores/auth'
import { useNodeCatalogStore } from '@/stores/nodeCatalog'
import { useWorkflowStore } from '@/stores/workflow'
import { useLeftPanelStore, type LeftPanel } from '@/stores/leftPanel'
import { useWorkflowSelectionStore } from '@/stores/workflowSelection'
import { useAssetStore } from '@/stores/assets'
import { NODE_CATEGORIES } from '@/data/nodeCatalog'
import {
  PORT_COLORS, PORT_LABELS, portAccepts, portsCompatible,
  type NodeSpec, type PortType, type WorkflowGroupDefinition, type WorkflowNodeDTO,
} from '@/types/workflow'
import { instantiateSpecNode } from '@/lib/groupNode'
import { visibleCanvasCenterPosition } from '@/lib/workflowViewport'
import { cn } from '@/lib/utils'
import { mediaKindFromRecord } from '@/lib/workflowPorts'
import { isUsableFileRecord, type LocalFileRecord } from '@/lib/localFiles'
import { NodeIcon } from './icon'
import { RunHistoryListInline } from './RunHistoryDrawer'
import { FileDropzone } from './FileDropzone'
import { ProviderCredentialsDialog } from './ProviderCredentialsDialog'

const HIDDEN_NEW_NODE_TYPES = new Set(['upload_image', 'upload_video'])
const FILTER_PORT_TYPES: PortType[] = [
  'prompt', 'text', 'image', 'mask', 'video', 'audio', 'model', 'lora',
  'style', 'brand', 'color_palette', 'json', 'canvas', 'file',
]

function modelPanelSubtitle(shortcut: NonNullable<NodeSpec['shortcut']>) {
  if (shortcut === 'text_model') return '文本 / 推理 / 提示词'
  if (shortcut === 'image_model') return '从文本或图像生成'
  if (shortcut === 'video_model') return '从文本、图像或视频生成'
  if (shortcut === 'three_d_model') return '从文本或参考图生成 3D'
  return undefined
}

function setCompactDragImage(event: DragEvent, label: string) {
  const ghost = document.createElement('div')
  ghost.textContent = label
  ghost.style.position = 'fixed'
  ghost.style.top = '-1000px'
  ghost.style.left = '-1000px'
  ghost.style.maxWidth = '180px'
  ghost.style.padding = '8px 10px'
  ghost.style.border = '1px solid rgba(255,255,255,0.22)'
  ghost.style.borderRadius = '6px'
  ghost.style.background = '#222228'
  ghost.style.color = '#f2f2f4'
  ghost.style.font = '12px Inter, sans-serif'
  ghost.style.boxShadow = '0 10px 26px rgba(0,0,0,0.28)'
  ghost.style.pointerEvents = 'none'
  document.body.appendChild(ghost)
  event.dataTransfer.setDragImage(ghost, 12, 12)
  window.setTimeout(() => ghost.remove(), 0)
}

/**
 * Lovart-style left rail: narrow icon strip on the leftmost edge + a panel
 * that swaps content based on the active icon. Click the same icon again to
 * collapse the panel and free up canvas real estate.
 */
export function LeftRail() {
  const panel = useLeftPanelStore((s) => s.panel)
  const toggle = useLeftPanelStore((s) => s.toggle)
  const navigate = useNavigate()
  const logout = useAuthStore((s) => s.logout)

  const items: Array<{ key: LeftPanel; icon: React.JSX.Element; label: string }> = [
    { key: 'search',   icon: <Search className="size-4" />,    label: '搜索节点' },
    { key: 'text_models', icon: <Bot className="size-4" />, label: '文字模型' },
    { key: 'image_models', icon: <ImageIcon className="size-4" />, label: '图片模型' },
    { key: 'video_models', icon: <Film className="size-4" />, label: '视频模型' },
    { key: 'history',  icon: <History className="size-4" />,   label: '运行历史' },
    { key: 'assets',   icon: <ImageIcon className="size-4" />, label: '素材库' },
    { key: 'brand',    icon: <Palette className="size-4" />,   label: '品牌套件' },
    { key: 'settings', icon: <Settings className="size-4" />,  label: '设置' },
  ]

  async function onLogout() {
    await logout()
    navigate('/login', { replace: true })
  }

  return (
    <>
      <aside className="flex h-full w-12 shrink-0 flex-col items-center justify-between border-r border-card-border bg-[#19191f] py-3">
        <div className="flex flex-col items-center gap-1">
          {items.map((it) => (
            <button
              key={it.key}
              title={it.label}
              onClick={() => toggle(it.key)}
              className={cn(
                'flex size-8 items-center justify-center rounded-xs text-editor-muted transition-colors',
                panel === it.key
                  ? 'bg-[#f5ff8f] text-black'
                  : 'hover:bg-white/8 hover:text-editor-text',
              )}
            >
              {it.icon}
            </button>
          ))}
        </div>
        <button
          title="退出登录"
          onClick={onLogout}
          className="flex size-8 items-center justify-center rounded-xs text-editor-muted hover:bg-white/8 hover:text-editor-text"
        >
          <LogOut className="size-4" />
        </button>
      </aside>

      {panel && (
        <aside className="flex h-full w-[272px] shrink-0 flex-col border-r border-card-border bg-[#202027]">
          {panel === 'search'   && <SearchPanel />}
          {panel === 'text_models' && <ModelPanel title="文字模型" shortcut="text_model" />}
          {panel === 'image_models' && <ModelPanel title="图片模型" shortcut="image_model" />}
          {panel === 'video_models' && <ModelPanel title="视频模型" shortcut="video_model" />}
          {panel === 'history'  && <HistoryPanel />}
          {panel === 'assets'   && <AssetsPanel />}
          {panel === 'brand'    && <PlaceholderPanel label="品牌套件" hint="二期接入：浏览 / 创建品牌套件。" />}
          {panel === 'settings' && <SettingsPanel />}
        </aside>
      )}
    </>
  )
}

function PanelHeader({ title, subtitle }: { title: string; subtitle?: string }) {
  return (
    <header className="border-b border-card-border px-4 py-4">
      <h2 className="text-sm font-semibold text-editor-text">{title}</h2>
      {subtitle && <p className="mt-0.5 text-[11px] text-editor-muted">{subtitle}</p>}
    </header>
  )
}

function PlaceholderPanel({ label, hint }: { label: string; hint: string }) {
  return (
    <>
      <PanelHeader title={label} />
      <div className="flex flex-1 items-center justify-center p-6 text-center text-xs text-editor-muted">
        {hint}
      </div>
    </>
  )
}

function assetIcon(record: LocalFileRecord) {
  const kind = mediaKindFromRecord(record)
  if (kind === 'image') return <ImageIcon className="size-4" />
  if (kind === 'video') return <Video className="size-4" />
  return <File className="size-4" />
}

function assetKindLabel(record: LocalFileRecord) {
  const kind = mediaKindFromRecord(record)
  if (kind === 'image') return '图片'
  if (kind === 'video') return '视频'
  return '文件'
}

function AssetsPanel() {
  const records = useAssetStore((s) => s.records)
  const addRecords = useAssetStore((s) => s.addRecords)
  const removeRecord = useAssetStore((s) => s.removeRecord)
  const clear = useAssetStore((s) => s.clear)
  const [dropValue, setDropValue] = useState<LocalFileRecord[]>([])

  function ingest(next: LocalFileRecord[]) {
    setDropValue(next)
    addRecords(next)
    window.setTimeout(() => setDropValue([]), 80)
  }

  return (
    <>
      <PanelHeader title="素材库" subtitle="拖入画布会自动生成导入节点" />
      <div className="border-b border-card-border p-3">
        <FileDropzone value={dropValue} accept="any" multiple compact onChange={ingest} />
      </div>
      <div className="flex items-center justify-between border-b border-card-border px-3 py-2">
        <span className="text-xs font-medium text-editor-text">本地素材 {records.length}</span>
        <button
          type="button"
          disabled={records.length === 0}
          onClick={clear}
          className="flex items-center gap-1 rounded px-1.5 py-1 text-[11px] text-editor-muted hover:bg-white/8 hover:text-editor-text disabled:pointer-events-none disabled:opacity-40"
        >
          <Trash2 className="size-3" />
          清空
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        {records.length === 0 ? (
          <div className="flex h-full items-center justify-center px-5 text-center text-xs leading-relaxed text-editor-muted">
            上传图片、视频或文件后，可以从这里拖到画布创建节点。
          </div>
        ) : (
          <ul className="grid grid-cols-2 gap-2">
            {records.map((record) => {
              const kind = mediaKindFromRecord(record)
              const usable = isUsableFileRecord(record)
              return (
                <li key={record.url}>
                  <div
                    draggable={usable}
                    onDragStart={(event) => {
                      if (!usable) {
                        event.preventDefault()
                        toast.error('该素材链接已失效，请重新上传')
                        return
                      }
                      event.dataTransfer.setData('application/x-creator-file-records', JSON.stringify([record]))
                      event.dataTransfer.effectAllowed = 'copy'
                      setCompactDragImage(event, record.name)
                    }}
                    className={cn(
                      'group relative overflow-hidden rounded-xs border bg-[#222228]',
                      usable
                        ? 'cursor-grab border-[#464650] active:cursor-grabbing'
                        : 'cursor-default border-coral/40 opacity-70',
                    )}
                    title={record.name}
                  >
                    <div className="wf-checkerboard flex aspect-square items-center justify-center overflow-hidden">
                      {kind === 'image' ? (
                        <img src={imageSrc(record.url, 128)} alt="" className="h-full w-full object-cover" draggable={false} />
                      ) : kind === 'video' ? (
                        <video src={record.url} className="h-full w-full object-cover" muted playsInline />
                      ) : (
                        <div className="flex flex-col items-center gap-2 text-editor-muted">
                          <File className="size-7" />
                          <span className="max-w-[88px] truncate text-[10px]">{record.name}</span>
                        </div>
                      )}
                    </div>
                    <div className="space-y-1 px-2 py-2">
                      <div className="flex items-center gap-1.5 text-[11px] text-editor-text">
                        <span className="shrink-0 text-editor-muted">{assetIcon(record)}</span>
                        <span className="min-w-0 truncate">{record.name}</span>
                      </div>
                      <div className="font-mono text-[10px] text-editor-muted">{assetKindLabel(record)}</div>
                      {!usable && <div className="text-[10px] text-coral">已失效</div>}
                    </div>
                    <button
                      type="button"
                      className="absolute right-1.5 top-1.5 hidden rounded bg-black/55 p-1 text-white/80 hover:text-white group-hover:block"
                      onClick={(event) => {
                        event.stopPropagation()
                        removeRecord(record.url)
                      }}
                      title="移除素材"
                    >
                      <Trash2 className="size-3" />
                    </button>
                  </div>
                </li>
              )
            })}
          </ul>
        )}
      </div>
    </>
  )
}

function SearchPanel() {
  return <CatalogPanel mode="all" title="搜索节点" />
}

function ModelPanel({
  title, shortcut,
}: {
  title: string
  shortcut: NonNullable<NodeSpec['shortcut']>
}) {
  return <CatalogPanel mode={shortcut} title={title} subtitle={modelPanelSubtitle(shortcut)} />
}

function CatalogPanel({
  mode, title, subtitle,
}: {
  mode: 'all' | NonNullable<NodeSpec['shortcut']>
  title: string
  subtitle?: string
}) {
  const nodes = useNodeCatalogStore((s) => s.nodes)
  const storeNodes = useWorkflowStore((s) => s.nodes)
  const groups = useWorkflowStore((s) => s.groups)
  const setNodes = useWorkflowStore((s) => s.setNodes)
  const name = useWorkflowStore((s) => s.name)
  const select = useWorkflowSelectionStore((s) => s.select)
  const [q, setQ] = useState('')
  const [fromPort, setFromPort] = useState<PortType | ''>('')
  const [toPort, setToPort] = useState<PortType | ''>('')

  const grouped = useMemo(() => {
    const term = q.trim().toLowerCase()
    const filter = (s: NodeSpec) =>
      !term ||
      s.label.toLowerCase().includes(term) ||
      s.type.toLowerCase().includes(term) ||
      s.description.toLowerCase().includes(term)
    const matchPorts = (s: NodeSpec) => {
      const fromOk = !fromPort ||
        s.inputs.some((port) => portAccepts(fromPort, port)) ||
        (s.inputs.length === 0 && s.outputs.some((port) => portsCompatible(port.type, fromPort)))
      const toOk = !toPort || s.outputs.some((port) => portsCompatible(port.type, toPort))
      return fromOk && toOk
    }
    const sectionKey = (s: NodeSpec) => {
      if (mode === 'all') {
        if (s.shortcut === 'quick') return '快速入口'
        if (s.shortcut === 'toolbox') return s.section ?? '工具箱'
        if (s.shortcut === 'text_model') return '文字模型'
        if (s.shortcut === 'image_model') return '图片模型'
        if (s.shortcut === 'video_model') return '视频模型'
        if (s.shortcut === 'three_d_model') return '3D 模型'
        return s.category
      }
      return s.section ?? title
    }
    const map: Record<string, NodeSpec[]> = {}
    for (const n of nodes) {
      if (n.type === 'group_node') continue
      if (HIDDEN_NEW_NODE_TYPES.has(n.type)) continue
      if (mode !== 'all' && n.shortcut !== mode) continue
      if (mode === 'all' && !term && n.shortcut && !['quick', 'toolbox'].includes(n.shortcut)) continue
      if (filter(n) && matchPorts(n)) (map[sectionKey(n)] ||= []).push(n)
    }
    if (mode === 'all') {
      const ordered = ['快速入口', '节点组', '编辑', '视频工具', '蒙版', '文本工具', '辅助', '文字模型', '图片模型', '视频模型', '3D 模型', ...NODE_CATEGORIES.map((c) => c.key)]
      return ordered
        .filter((key, index, arr) => arr.indexOf(key) === index)
        .map((key) => ({
          key,
          label: NODE_CATEGORIES.find((c) => c.key === key)?.label ?? key,
          color: NODE_CATEGORIES.find((c) => c.key === key)?.color ?? '#a1a1aa',
          items: map[key] ?? [],
        }))
        .filter((g) => g.items.length > 0)
    }
    return Object.entries(map).map(([key, items]) => ({ key, label: key, color: '#f7ffa8', items }))
  }, [nodes, q, mode, title, fromPort, toPort])

  const filteredGroups = useMemo(() => {
    if (mode !== 'all') return []
    const term = q.trim().toLowerCase()
    return groups.filter((group) => {
      const queryOk = !term ||
        group.name.toLowerCase().includes(term) ||
        group.id.toLowerCase().includes(term)
      const fromOk = !fromPort ||
        group.inputs.some((port) => portAccepts(fromPort, port)) ||
        (group.inputs.length === 0 && group.outputs.some((port) => portsCompatible(port.type, fromPort)))
      const toOk = !toPort || group.outputs.some((port) => portsCompatible(port.type, toPort))
      return queryOk && fromOk && toOk
    })
  }, [groups, mode, q, fromPort, toPort])

  function addNode(spec: NodeSpec) {
    const { x, y } = visibleCanvasCenterPosition()
    const node: WorkflowNodeDTO = instantiateSpecNode(spec, `${spec.type}_${nanoid(8)}`, { x, y })
    setNodes([...storeNodes, node])
    select(node.node_key)
    toast.success(`已添加：${spec.label}`)
  }

  function viewportCenter() {
    return visibleCanvasCenterPosition()
  }

  function addGroupNode(group: WorkflowGroupDefinition) {
    const { x, y } = viewportCenter()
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
    setNodes([...useWorkflowStore.getState().nodes, node])
    select(node.node_key)
    toast.success(`已添加：${group.name}`)
  }

  return (
    <>
      <header className="border-b border-card-border px-4 py-4">
        <div className="mb-3 flex h-7 items-center text-sm font-semibold text-editor-text">
          {mode === 'all' ? (name === 'Default Workflow' ? '默认工作流' : (name || '未命名')) : title}
        </div>
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-editor-muted" />
          <Input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="搜索"
            className="h-8 rounded-xs border-[#5b5b66] bg-[#1b1b21] pl-7 text-sm"
          />
        </div>
        <div className="mt-2 flex items-center gap-1.5 text-[11px] text-editor-muted">
          <span>从</span>
          <PortFilterSelect value={fromPort} placeholder="输入" onChange={setFromPort} />
          <span>到</span>
          <PortFilterSelect value={toPort} placeholder="输出" onChange={setToPort} />
        </div>
        {subtitle && <div className="mt-4 font-mono text-[11px] text-editor-muted">{subtitle}</div>}
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {grouped.length === 0 && filteredGroups.length === 0 && (
          <div className="p-6 text-center text-xs text-editor-muted"><AnimatedEmpty width={94} scene="search" />没有匹配的节点</div>
        )}
        {mode === 'all' && filteredGroups.length > 0 && (
          <section className="px-3 py-3">
            <div className="px-1 pb-2 text-sm font-semibold text-amber-300">
              节点组
              <span className="ml-1 text-editor-muted/60">{filteredGroups.length}</span>
            </div>
            <ul className="grid grid-cols-2 gap-2">
              {filteredGroups.map((group) => (
                <li key={group.id}>
                  <button
                    onClick={() => addGroupNode(group)}
                    draggable
                    onDragStart={(e) => {
                      e.dataTransfer.setData('application/x-creator-group-id', group.id)
                      e.dataTransfer.effectAllowed = 'copy'
                      setCompactDragImage(e, group.name)
                    }}
                    className="flex h-[104px] w-full cursor-grab flex-col items-center justify-center gap-2 rounded-xs border border-[#464650] bg-[#222228] p-2 text-center text-xs text-editor-text hover:border-[#6b6b76] hover:bg-[#282830] active:cursor-grabbing"
                    title={`${group.nodes.length} nodes`}
                  >
                    <Boxes className="size-4 shrink-0 text-editor-muted" />
                    <span className="line-clamp-2 min-w-0">{group.name}</span>
                    <span className="font-mono text-[10px] text-editor-muted">{group.inputs.length}/{group.outputs.length}</span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
        {grouped.map((g) => (
          <section key={g.key} className="px-3 py-3">
            <div
              className={cn(
                'px-1 pb-2 text-sm font-semibold',
                mode !== 'all' && 'text-editor-text',
              )}
              style={{ color: g.color }}
            >
              {g.label}
              <span className="ml-1 text-xs font-normal text-editor-muted/60">{g.items.length}</span>
            </div>
            <ul className={mode !== 'all' || (g.key === '快速入口' || g.key === '节点组' || g.key === '编辑' || g.key === '视频工具' || g.key === '蒙版' || g.key === '文本工具' || g.key === '辅助')
              ? 'grid grid-cols-2 gap-2'
              : 'space-y-1'}
            >
              {g.items.map((spec) => (
                <li key={spec.type}>
                  <button
                    onClick={() => addNode(spec)}
                    draggable
                    onDragStart={(e) => {
                      // Encode the NodeSpec.type — canvas's onDrop reads this back
                      e.dataTransfer.setData('application/x-creator-node-type', spec.type)
                      e.dataTransfer.effectAllowed = 'copy'
                      setCompactDragImage(e, spec.label)
                    }}
                    className={cn(
                      'w-full cursor-grab text-editor-text transition-colors hover:bg-editor-surface-2 active:cursor-grabbing',
                      mode !== 'all' || (g.key === '快速入口' || g.key === '节点组' || g.key === '编辑' || g.key === '视频工具' || g.key === '蒙版' || g.key === '文本工具' || g.key === '辅助')
                        ? 'flex h-[104px] flex-col items-center justify-center gap-2 rounded-xs border border-[#464650] bg-[#222228] p-2 text-center text-xs hover:border-[#6b6b76] hover:bg-[#282830]'
                        : 'flex items-center gap-2 rounded-xs px-2 py-2 text-left text-sm hover:bg-[#282830]',
                    )}
                    title={spec.description}
                  >
                    <div className="relative">
                      <NodeIcon name={spec.icon} className="size-5 shrink-0 text-editor-muted" />
                      {mode !== 'all' && spec.type.includes('chatgpt') && (
                        <span className="absolute -right-8 -top-4 rounded-[2px] bg-[#cfff2f] px-1 text-[9px] font-semibold text-black">
                          新
                        </span>
                      )}
                    </div>
                    <span className={cn('min-w-0', mode !== 'all' ? 'line-clamp-2' : 'line-clamp-2')}>{spec.label}</span>
                    {mode !== 'all' && (
                      <span className="shrink-0 font-mono text-[10px] text-editor-muted">
                        {spec.credits.min}{spec.credits.max ? `-${spec.credits.max}` : ''} 积分
                      </span>
                    )}
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </>
  )
}

function PortFilterSelect({
  value,
  placeholder,
  onChange,
}: {
  value: PortType | ''
  placeholder: string
  onChange: (value: PortType | '') => void
}) {
  return (
    <label className="relative inline-flex items-center">
      {value && (
        <span
          className="pointer-events-none absolute left-1.5 size-1.5 rounded-full"
          style={{ background: PORT_COLORS[value] }}
        />
      )}
      <select
        value={value}
        onChange={(event) => onChange(event.target.value as PortType | '')}
        className={cn(
          'h-5 max-w-[82px] appearance-none rounded-[3px] border border-transparent bg-[#303039] py-0 pl-1.5 pr-4 text-[11px] text-editor-text outline-hidden hover:border-[#565662] focus:border-[#f5ff8f]/70',
          value && 'pl-3.5',
        )}
        title={placeholder}
      >
        <option value="">{placeholder}</option>
        {FILTER_PORT_TYPES.map((type) => (
          <option key={type} value={type}>{PORT_LABELS[type]}</option>
        ))}
      </select>
      <span className="pointer-events-none absolute right-1.5 text-[9px] text-editor-muted">⌄</span>
    </label>
  )
}

function HistoryPanel() {
  return (
    <>
      <PanelHeader title="运行历史" subtitle="点击一行以在画布上重放该次结果" />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <RunHistoryListInline />
      </div>
    </>
  )
}

function SettingsPanel() {
  const isAdmin = useAuthStore((s) => s.user?.is_admin)
  const navigate = useNavigate()
  return (
    <>
      <PanelHeader title="设置" />
      <div className="space-y-2 p-3">
        <Button variant="outline" size="sm" className="w-full justify-start" onClick={() => navigate('/')}>
          返回项目列表
        </Button>
        {isAdmin && <Button variant="outline" size="sm" className="w-full justify-start" onClick={() => navigate('/admin/nodes')}>
          节点配置管理
        </Button>}
        <ProviderCredentialsDialog>
          <Button variant="outline" size="sm" className="w-full justify-start">
            积分与引擎
          </Button>
        </ProviderCredentialsDialog>
      </div>
    </>
  )
}
