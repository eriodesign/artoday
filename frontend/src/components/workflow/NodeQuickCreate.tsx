import { useEffect, useMemo, useRef } from 'react'
import {
  Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList,
} from '@/components/ui/command'
import { useNodeCatalogStore } from '@/stores/nodeCatalog'
import { useWorkflowStore } from '@/stores/workflow'
import { NODE_CATEGORIES } from '@/data/nodeCatalog'
import {
  PORT_COLORS, PORT_LABELS, portAccepts, portsCompatible, type NodeSpec, type PortType, type WorkflowGroupDefinition,
} from '@/types/workflow'
import { NodeIcon } from './icon'

const HIDDEN_NEW_NODE_TYPES = new Set(['upload_image', 'upload_video'])

const DOWNSTREAM_RECOMMENDATIONS: Partial<Record<PortType, string[]>> = {
  prompt: [
    'text_to_image',
    'prompt_optimize',
    'image_to_video',
    'text_to_video',
    'translate_prompt',
    'save_prompt',
    'run_any_llm',
  ],
  text: [
    'prompt_concatenator',
    'text_to_image',
    'prompt_optimize',
    'translate_prompt',
    'save_prompt',
  ],
  image: [
    'remove_bg',
    'local_repaint',
    'image_variation',
    'outpaint',
    'upscale',
    'face_restore',
    'color_adjust',
    'levels',
    'channels',
    'image_to_video',
    'export_image',
    'resize',
    'crop',
    'blur',
    'invert',
  ],
  mask: ['local_repaint', 'smart_fill', 'matte_grow_shrink'],
  video: ['export_video', 'extract_video_frame', 'video_to_gif'],
  brand: ['text_to_image', 'poster_generate', 'product_hero'],
  color_palette: ['text_to_image', 'logo_generate', 'poster_generate'],
  json: ['export_json', 'router'],
  file: ['preview', 'export_json'],
}

const UPSTREAM_RECOMMENDATIONS: Partial<Record<PortType, string[]>> = {
  prompt: ['prompt', 'prompt_optimize', 'translate_prompt', 'image_describer', 'llm_prompt_enhancer'],
  text: ['prompt', 'run_any_llm', 'image_describer'],
  image: ['upload_file', 'reference_image', 'product_image', 'style_reference', 'text_to_image', 'image_to_image'],
  mask: ['mask_by_text', 'mask_extractor', 'painter'],
  video: ['upload_file', 'text_to_video', 'image_to_video'],
  brand: ['brand'],
  color_palette: ['color_palette'],
  file: ['upload_file', 'export_image', 'export_video', 'export_pdf', 'export_json'],
  model: ['import_model'],
  lora: ['import_lora', 'import_multiple_loras'],
}

export interface QuickCreatePayload {
  /** Picked node spec */
  spec: NodeSpec
  /** Which port on the new node should bind to the drag origin */
  bindPortKey: string
  group?: WorkflowGroupDefinition
}

export interface QuickCreateContext {
  /** Screen-space coords where the popover anchors (relative to wrapper) */
  x: number
  y: number
  /** Canvas wrapper size used to clamp the menu inside the visible canvas */
  canvasWidth?: number
  canvasHeight?: number
  /** Flow-space coords for the new node's position */
  flowX: number
  flowY: number
  /**
   * Direction of the in-flight connection. `null` = free create (right-click
   * context menu), no port binding required, all nodes shown.
   *   'source' = user dragged from an OUTPUT handle → new node needs a matching INPUT
   *   'target' = user dragged from an INPUT handle → new node needs a matching OUTPUT
   */
  direction: 'source' | 'target' | null
  /** The port type the new node must accept on the bind side; ignored when direction is null. */
  portType?: PortType
  /** Original (drag source) node + handle that started this connection; absent for free create. */
  originNodeKey?: string
  originHandleId?: string
}

interface Props {
  ctx: QuickCreateContext | null
  onPick: (payload: QuickCreatePayload) => void
  onClose: () => void
}

type Candidate = { spec: NodeSpec; bindPortKey: string; group?: WorkflowGroupDefinition }

function candidateKey(candidate: Candidate) {
  return candidate.group ? `group:${candidate.group.id}` : `node:${candidate.spec.type}`
}

function recommendedTypesFor(ctx: QuickCreateContext) {
  if (!ctx.portType || !ctx.direction) return []
  return (ctx.direction === 'source'
    ? DOWNSTREAM_RECOMMENDATIONS[ctx.portType]
    : UPSTREAM_RECOMMENDATIONS[ctx.portType]) ?? []
}

function sectionLabelFor(spec: NodeSpec) {
  if (spec.shortcut === 'text_model') return '文字模型'
  if (spec.shortcut === 'image_model') return '图片模型'
  if (spec.shortcut === 'video_model') return '视频模型'
  if (spec.shortcut === 'three_d_model') return '3D 模型'
  if (spec.shortcut === 'toolbox') return spec.section ?? '工具箱'
  if (spec.shortcut === 'quick') return '快速入口'
  return NODE_CATEGORIES.find((item) => item.key === spec.category)?.label ?? spec.category
}

function sortCandidates(items: Candidate[], recommendedTypes: string[]) {
  const rank = new Map(recommendedTypes.map((type, index) => [type, index]))
  return [...items].sort((a, b) => {
    const ar = rank.get(a.spec.type) ?? 999
    const br = rank.get(b.spec.type) ?? 999
    if (ar !== br) return ar - br
    const categoryDelta = categoryRank(a.spec) - categoryRank(b.spec)
    if (categoryDelta !== 0) return categoryDelta
    return a.spec.label.localeCompare(b.spec.label, 'zh-CN')
  })
}

function categoryRank(spec: NodeSpec) {
  if (spec.shortcut === 'quick') return 0
  if (spec.category === 'generate') return 1
  if (spec.category === 'process') return 2
  if (spec.category === 'output') return 3
  if (spec.category === 'input') return 4
  if (spec.category === 'group') return 5
  return 9
}

function bindPortFor(candidate: Candidate, direction: QuickCreateContext['direction']) {
  if (!direction || !candidate.bindPortKey) return null
  const ports = direction === 'source' ? candidate.spec.inputs : candidate.spec.outputs
  return ports.find((port) => port.key === candidate.bindPortKey) ?? null
}

export function NodeQuickCreate({ ctx, onPick, onClose }: Props) {
  const nodes = useNodeCatalogStore((s) => s.nodes)
  const groups = useWorkflowStore((s) => s.groups)
  const inputRef = useRef<HTMLInputElement>(null)
  const popoverRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (ctx) {
      const t = setTimeout(() => inputRef.current?.focus(), 0)
      return () => clearTimeout(t)
    }
  }, [ctx])

  useEffect(() => {
    if (!ctx) return
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [ctx, onClose])

  useEffect(() => {
    if (!ctx) return
    function onDown(e: MouseEvent) {
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) onClose()
    }
    const t = setTimeout(() => window.addEventListener('mousedown', onDown), 0)
    return () => {
      clearTimeout(t)
      window.removeEventListener('mousedown', onDown)
    }
  }, [ctx, onClose])

  const grouped = useMemo(() => {
    if (!ctx) return [] as Array<{ key: string; label: string; items: Candidate[] }>
    const candidates: Candidate[] = []
    const reusableGroups: Candidate[] = groups.map((group) => ({
      spec: {
        type: 'group_node',
        category: 'group',
        label: group.name,
        icon: 'Boxes',
        description: `${group.nodes.length} 个节点 · ${group.inputs.length} 输入 · ${group.outputs.length} 输出`,
        inputs: group.inputs,
        outputs: group.outputs,
        executor: 'in_process',
        credits: { min: 0 },
      },
      bindPortKey: '',
      group,
    }))
    const baseNodes: Candidate[] = nodes
      .filter((spec) => spec.type !== 'group_node' && !HIDDEN_NEW_NODE_TYPES.has(spec.type))
      .map((spec) => ({ spec, bindPortKey: '' }))
    for (const candidate of [...baseNodes, ...reusableGroups]) {
      const { spec, group } = candidate
      if (ctx.direction == null) {
        // Free create — no port filtering; bindPortKey unused downstream
        candidates.push({ spec, bindPortKey: '', group })
        continue
      }
      const ports = ctx.direction === 'source' ? spec.inputs : spec.outputs
      const portType = ctx.portType!
      const port =
        ctx.direction === 'source'
          ? ports.find((p, index) => {
              if (!portAccepts(portType, p)) return false
              return !ports.slice(0, index).some((prior) => prior.required && !portAccepts(portType, prior))
            })
          : ports.find((p) => portsCompatible(p.type, portType))
      if (!port) continue
      candidates.push({ spec, bindPortKey: port.key, group })
    }
    const recommendedTypes = recommendedTypesFor(ctx)
    const recommended = recommendedTypes.length
      ? sortCandidates(candidates.filter((item) => recommendedTypes.includes(item.spec.type)), recommendedTypes)
      : []
    const seen = new Set(recommended.map(candidateKey))
    const sectionMap: Record<string, Candidate[]> = {}
    for (const item of candidates) {
      if (seen.has(candidateKey(item))) continue
      ;(sectionMap[sectionLabelFor(item.spec)] ||= []).push(item)
    }
    const sectionOrder = [
      '快速入口', 'AI 生成', '图像处理', '编辑', '视频工具', '蒙版', '文本工具', '导出',
      '文字模型', '图片模型', '视频模型', '3D 模型', '输入', '节点组',
    ]
    const rest = Object.entries(sectionMap)
      .sort(([a], [b]) => {
        const ai = sectionOrder.indexOf(a)
        const bi = sectionOrder.indexOf(b)
        if (ai !== -1 || bi !== -1) return (ai === -1 ? 999 : ai) - (bi === -1 ? 999 : bi)
        return a.localeCompare(b, 'zh-CN')
      })
      .map(([key, items]) => ({
        key,
        label: key,
        items: sortCandidates(items, recommendedTypes),
      }))
    return [
      ...(recommended.length ? [{ key: 'recommended', label: '推荐', items: recommended }] : []),
      ...rest,
    ]
  }, [ctx, nodes, groups])

  if (!ctx) return null
  const menuWidth = 328
  const menuHeight = 420
  const canvasWidth = ctx.canvasWidth ?? window.innerWidth
  const canvasHeight = ctx.canvasHeight ?? window.innerHeight

  return (
    <div
      ref={popoverRef}
      className="wf-node-quick-create absolute z-50 w-[328px] overflow-hidden rounded-md border border-[#4a4a54] bg-[#25252b] shadow-[0_18px_40px_-20px_rgba(0,0,0,0.85)]"
      style={{
        left: Math.max(12, Math.min(ctx.x, canvasWidth - menuWidth - 12)),
        top: Math.max(12, Math.min(ctx.y, canvasHeight - menuHeight - 12)),
      }}
      onMouseDown={(e) => e.stopPropagation()}
    >
      <div className="border-b border-card-border px-3 py-2">
        <div className="text-xs font-medium text-editor-text">
          {ctx.direction == null ? '新增节点' : ctx.direction === 'source' ? '连接到下游节点' : '连接到上游节点'}
        </div>
        {ctx.portType && (
          <div className="mt-1 flex items-center gap-1.5 text-[11px] text-editor-muted">
            <span>当前端口</span>
            <span
              className="rounded border px-1.5 py-0.5 font-mono"
              style={{ borderColor: `${PORT_COLORS[ctx.portType]}66`, color: PORT_COLORS[ctx.portType] }}
            >
              {PORT_LABELS[ctx.portType]}
            </span>
            <span>{ctx.direction === 'source' ? '→ 输入' : '← 输出'}</span>
          </div>
        )}
      </div>
      <Command shouldFilter className="bg-transparent">
        <CommandInput ref={inputRef} className="h-8 border-b border-card-border text-xs" placeholder="搜索节点…" />
        <CommandList className="max-h-80 px-1 py-1">
          <CommandEmpty>没有匹配的节点</CommandEmpty>
          {grouped.map((g) => (
            <CommandGroup key={g.key} heading={g.label}>
              {g.items.map(({ spec, bindPortKey, group }) => {
                const bindPort = bindPortFor({ spec, bindPortKey, group }, ctx.direction)
                return (
                <CommandItem
                  key={group ? group.id : spec.type}
                  value={`${spec.label} ${spec.type} ${spec.description}`}
                  onSelect={() => onPick({ spec, bindPortKey, group })}
                  className="flex items-center gap-2 rounded-xs px-2 py-2"
                >
                  <NodeIcon name={spec.icon} className="size-4 shrink-0 text-editor-text" />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-xs font-semibold text-editor-text">{spec.label}</div>
                    <div className="truncate text-[11px] text-editor-muted">{spec.description}</div>
                  </div>
                  <div className="flex shrink-0 flex-col items-end gap-1">
                    {bindPort && (
                      <span
                        className="max-w-[88px] truncate rounded border px-1.5 py-0.5 font-mono text-[10px]"
                        style={{ borderColor: `${PORT_COLORS[bindPort.type]}66`, color: PORT_COLORS[bindPort.type] }}
                        title={`${ctx.direction === 'source' ? '输入' : '输出'}：${bindPort.label}`}
                      >
                        {bindPort.label || PORT_LABELS[bindPort.type]}
                      </span>
                    )}
                    <span className="font-mono text-[10px] text-editor-muted">
                      {spec.credits.min}{spec.credits.max ? `-${spec.credits.max}` : ''} 积分
                    </span>
                  </div>
                </CommandItem>
                )
              })}
            </CommandGroup>
          ))}
        </CommandList>
      </Command>
    </div>
  )
}
