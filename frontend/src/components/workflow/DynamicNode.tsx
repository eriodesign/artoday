import { ScrubField } from '@/components/ui/ScrubField'
import { GenerationImage, GenerationLoading } from '@/components/ui/GenerationLoading'
import { RatioCards, RatioPicker } from '@/components/ui/RatioPicker'
import { DraftInput, DraftTextarea } from '@/components/ui/DraftField'
import { imageSrc } from '@/lib/imageUrl'
import {
  memo, useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent, type ReactNode, type SyntheticEvent,
} from 'react'
import { Handle, Position, type NodeProps } from '@xyflow/react'
import {
  Copy, Expand, FlipHorizontal, FlipVertical, Image as ImageIcon, Link2, Loader2, MoreHorizontal, Play, RotateCcw, Ungroup,
} from 'lucide-react'
import { toast } from '@/lib/toast'
import { useShallow } from 'zustand/react/shallow'
import { useNodeCatalogStore } from '@/stores/nodeCatalog'
import { useWorkflowRunStore } from '@/stores/workflowRun'
import { useWorkflowStore } from '@/stores/workflow'
import { useWorkflowSelectionStore } from '@/stores/workflowSelection'
import { useLightboxStore } from '@/stores/lightbox'
import { useAgentStore } from '@/stores/agent'
import {
  firstCompatibleFileField, fileRecordsPreviewPayload, isUsableLocalFileUrl, localFileRecordsAsync, normalizeFileUrl,
} from '@/lib/localFiles'
import { effectiveNodeOutputs } from '@/lib/workflowPorts'
import {
  boxesClose,
  aspectRatioValue,
  defaultCropBoxForAspect,
  enforceCropAspect,
  moveCropBox,
  resizeCropBox,
  sanitizeCropBox,
  type CropBox,
} from '@/lib/workflowCrop'
import {
  PORT_COLORS, PORT_LABELS, STATUS_COLORS, STATUS_LABELS,
  WORKFLOW_STATUS_COLORS, WORKFLOW_STATUS_LABELS, portAccepts, portsCompatible,
  type ConfigField, type NodeSpec, type PortSpec, type PortType, type WorkflowGroupDefinition,
} from '@/types/workflow'
import { cn } from '@/lib/utils'
import {
  ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuShortcut, ContextMenuTrigger,
} from '@/components/ui/context-menu'
import { NodeIcon } from './icon'
import { FileDropzone } from './FileDropzone'
import { useNodeActions } from './NodeActionsContext'
import { publicModelText } from '@/lib/models'

export interface DynamicNodeData {
  nodeKey: string
  type: string
  connectPortType?: PortType | null
  connectDirection?: 'source' | 'target' | null
}

// Automatically run local processing nodes when an upstream output or local setting changes.
// Limit this behavior to local image processing. Exclude generation, model calls and uploads.
const AUTO_RUN_TYPES: ReadonlySet<string> = new Set([
  'crop', 'resize', 'rotate_flip', 'blur', 'color_adjust', 'levels', 'invert',
  'add_text', 'upscale', 'outpaint', 'remove_bg', 'face_restore',
  'mask_extractor', 'channels', 'matte_grow_shrink', 'extract_video_frame',
  'prompt_concatenator', 'router', 'preview',
])
// Reuse a stable empty reference so a new object on each render cannot retrigger downstream effects.
const EMPTY_CONFIG: Record<string, any> = Object.freeze({})

function numberFieldBounds(field: ConfigField | undefined, fallback: { min: number; max: number; step: number }) {
  if (!field || (field.kind !== 'number' && field.kind !== 'slider')) return fallback
  return {
    min: field.min ?? fallback.min,
    max: field.max ?? fallback.max,
    step: field.step ?? fallback.step,
  }
}

function pickPreview(output: any) {
  const images: string[] = []
  const files: string[] = []
  if (output) {
    // Worker envelopes use snake_case (url, video_url, file_url, images[])
    // — store-derived WorkflowNodeResult uses camelCase (imageUrl, videoUrl,
    // fileUrl). Tolerate both so previews work whether the data came from a
    // live node.result or a raw node_runs.output_json.
    if (typeof output.imageUrl === 'string' && isUsableLocalFileUrl(output.imageUrl)) images.push(normalizeFileUrl(output.imageUrl))
    if (Array.isArray(output.images)) for (const x of output.images) if (x?.url && isUsableLocalFileUrl(x.url)) images.push(normalizeFileUrl(x.url))
    if (Array.isArray(output.image_urls)) for (const u of output.image_urls) if (typeof u === 'string' && isUsableLocalFileUrl(u)) images.push(normalizeFileUrl(u))
    // `url` is image-shaped only when type=image (or no type info). Don't
    // promote a video's `url` to the image list.
    const t = (output.type ?? '').toString()
    const urlLooksImage = !t || t === 'image' || t === 'image[]'
    if (urlLooksImage && typeof output.url === 'string' && isUsableLocalFileUrl(output.url)) images.push(normalizeFileUrl(output.url))
    if (typeof output.fileUrl === 'string' && isUsableLocalFileUrl(output.fileUrl)) files.push(normalizeFileUrl(output.fileUrl))
    if (typeof output.file_url === 'string' && isUsableLocalFileUrl(output.file_url)) files.push(normalizeFileUrl(output.file_url))
  }
  const text: string | null = typeof output?.text === 'string' ? output.text : null
  const videoCandidate = output?.videoUrl ?? output?.video_url ?? (output?.type === 'video' ? output?.url : null)
  const video: string | null = typeof videoCandidate === 'string' && isUsableLocalFileUrl(videoCandidate) ? normalizeFileUrl(videoCandidate) : null
  const colors: string[] = Array.isArray(output?.colors) ? output.colors : []
  const json = output?.json ?? null
  return { images: images.slice(0, 4), text, video, colors, json, files }
}

function configFilePreview(config: any, fields: ConfigField[]) {
  for (const field of fields) {
    if (field.kind !== 'file_list') continue
    const payload = fileRecordsPreviewPayload(config?.[field.key])
    if (payload) return payload
  }
  for (const field of fields) {
    if (field.kind !== 'text' && field.kind !== 'textarea') continue
    const value = config?.[field.key]
    if (typeof value === 'string' && value.trim()) return { text: value }
  }
  for (const field of fields) {
    if (field.kind !== 'color_list') continue
    const value = config?.[field.key]
    if (Array.isArray(value) && value.length > 0) return { colors: value }
  }
  return null
}

function hasPickedPreview(preview: ReturnType<typeof pickPreview>) {
  return (
    preview.images.length > 0 ||
    !!preview.video ||
    !!preview.text ||
    preview.colors.length > 0 ||
    preview.json != null ||
    preview.files.length > 0
  )
}

function previewFromWorkflowNode(node: any, spec?: NodeSpec) {
  const resultPreview = pickPreview(node?.result)
  if (hasPickedPreview(resultPreview)) return resultPreview
  return pickPreview(configFilePreview(node?.config_json ?? {}, spec?.config ?? []))
}

function localizePortLabel(label: string) {
  const map: Record<string, string> = {
    Prompt: '提示词',
    Image: '图像',
    Reference: '参考图',
    Product: '产品图',
    Character: '角色图',
    Style: '风格',
    Brand: '品牌',
    Palette: '色板',
    Canvas: '画布',
    File: '文件',
    Video: '视频',
    Audio: '音频',
    Mask: '蒙版',
    Motion: '动作',
    Scene: '场景',
    Brief: '需求',
    Logo: '标志',
    Hero: '主图',
    Poster: '海报',
    Record: '记录',
    PDF: 'PDF',
    JSON: 'JSON',
  }
  return map[label] ?? label
}

function SidePorts({
  ports, side, connectPortType, connectDirection,
}: {
  ports: PortSpec[]
  side: 'left' | 'right'
  connectPortType?: PortType | null
  connectDirection?: 'source' | 'target' | null
}) {
  if (ports.length === 0) return null
  return (
    <div className={cn('absolute top-[74px] z-20 flex flex-col gap-8', side === 'left' ? 'left-0' : 'right-0')}>
      {ports.map((port) => {
        const color = PORT_COLORS[port.type]
        const label = localizePortLabel(port.label || PORT_LABELS[port.type])
        const isCandidate =
          connectPortType &&
          ((connectDirection === 'source' && side === 'left') || (connectDirection === 'target' && side === 'right'))
        const compatible = isCandidate
          ? side === 'left'
            ? portAccepts(connectPortType, port)
            : portsCompatible(port.type, connectPortType)
          : null
        return (
          <div key={port.key} className="relative h-5 w-0">
            <span
              className={cn(
                'pointer-events-none absolute top-1/2 w-36 -translate-y-1/2 truncate text-xs font-medium',
                side === 'left' ? 'right-5 text-right' : 'left-5 text-left',
                compatible === false ? 'text-coral/80' : compatible === true ? 'text-editor-text' : 'text-editor-muted',
              )}
              style={{ color: compatible == null ? color : undefined }}
            >
              {label}{port.required && <span className="ml-0.5">*</span>}
            </span>
            <Handle
              id={port.key}
              type={side === 'left' ? 'target' : 'source'}
              position={side === 'left' ? Position.Left : Position.Right}
              isConnectable
              className={cn('pointer-events-auto', compatible === false && 'opacity-50')}
              style={{
                background: compatible === false ? '#ff7759' : color,
                borderColor: '#0e0e13',
                borderWidth: 3,
                width: compatible === true ? 17 : 15,
                height: compatible === true ? 17 : 15,
                top: '50%',
                left: side === 'left' ? -8 : undefined,
                right: side === 'right' ? -8 : undefined,
                transform: 'translateY(-50%)',
                boxShadow: compatible === true ? `0 0 0 4px ${color}33` : `0 0 0 1px ${color}`,
              }}
            />
          </div>
        )
      })}
    </div>
  )
}

function DynamicNodeImpl({ data, selected }: NodeProps) {
  const { nodeKey, type, connectPortType, connectDirection } = data as unknown as DynamicNodeData
  const spec = useNodeCatalogStore((s) => s.byType[type]) as NodeSpec | undefined
  const node = useWorkflowStore((s) => s.nodes.find((n) => n.node_key === nodeKey))
  const runNode = useWorkflowStore((s) => s.runNode)
  const updateNodeConfig = useWorkflowStore((s) => s.updateNodeConfig)
  const ungroupNode = useWorkflowStore((s) => s.ungroupNode)
  const selectMany = useWorkflowSelectionStore((s) => s.selectMany)
  const nodeActions = useNodeActions()
  const upstreamSource = useWorkflowStore(useShallow((s) => {
    const incoming = s.edges.find((edge) => edge.target_node_key === nodeKey)
    const source = incoming ? s.nodes.find((item) => item.node_key === incoming.source_node_key) : null
    return {
      sourceKey: source?.node_key ?? null,
      sourceType: source?.type ?? null,
      sourceConfig: source?.config_json ?? null,
      sourceResult: source?.result ?? null,
    }
  }))
  const nodeRun = useWorkflowRunStore((s) => s.nodeRunsMap[nodeKey])
  const [fileDragActive, setFileDragActive] = useState(false)
  const fileDragActiveRef = useRef(false)

  const localStatus = node?.status ?? 'idle'
  const status = nodeRun?.status ?? localStatus
  const statusColor = nodeRun ? STATUS_COLORS[nodeRun.status] : WORKFLOW_STATUS_COLORS[localStatus]
  const statusLabel = nodeRun ? STATUS_LABELS[nodeRun.status] : WORKFLOW_STATUS_LABELS[localStatus]
  const running = status === 'running'

  const inputs = node?.inputs ?? spec?.inputs ?? []
  const outputs = node ? effectiveNodeOutputs(node, spec) : spec?.outputs ?? []
  const group = node?.type === 'group_node'
    ? node.config_json?.group as WorkflowGroupDefinition | undefined
    : undefined
  const configFields = group?.config?.length ? group.config : (spec?.config ?? [])
  const configValues = group ? (node?.config_json?.groupValues ?? EMPTY_CONFIG) : (node?.config_json ?? EMPTY_CONFIG)
  const firstConfiguredFileName = Array.isArray(configValues?.files) ? configValues.files[0]?.name : null
  const displayLabel = firstConfiguredFileName && ['upload_file', 'upload_image', 'upload_video'].includes(node?.type ?? '')
    ? firstConfiguredFileName
    : node?.type === 'group_node'
    ? (node.config_json?.group?.name ?? spec?.label ?? '节点组')
    : spec?.label
  const ownPreview = useMemo(() => {
    // Streaming LLM: while partial_text is arriving, show it as the preview's
    // text. Once final output_json lands, fall through to the regular preview.
    if (nodeRun?.partial_text && !nodeRun.output_json) {
      return pickPreview({ text: nodeRun.partial_text })
    }
    const resultPreview = pickPreview(nodeRun?.output_json ?? node?.result)
    if (hasPickedPreview(resultPreview)) return resultPreview
    return pickPreview(configFilePreview(configValues, configFields))
  }, [configFields, configValues, node?.result, nodeRun?.output_json, nodeRun?.partial_text])
  const upstreamPreview = useMemo(() => {
    if (!upstreamSource.sourceKey || !upstreamSource.sourceType) return pickPreview(null)
    return previewFromWorkflowNode(
      {
        type: upstreamSource.sourceType,
        config_json: upstreamSource.sourceConfig,
        result: upstreamSource.sourceResult,
      },
      useNodeCatalogStore.getState().byType[upstreamSource.sourceType],
    )
  }, [upstreamSource])
  const preview = hasPickedPreview(ownPreview) ? ownPreview : upstreamPreview
  const configPreview = type === 'crop' && hasPickedPreview(upstreamPreview)
    ? upstreamPreview
    : preview
  const passiveInputNode = spec?.category === 'input' && node?.type !== 'group_node'
  const wideNode = [
    'upload_file', 'upload_image', 'upload_video',
    'levels', 'resize', 'crop', 'blur', 'rotate_flip',
    'text_to_image', 'image_to_image', 'image_variation', 'text_to_video', 'image_to_video',
  ].includes(type) || type.startsWith('model_') || type.startsWith('rust_ai_')
  const nodeWidthClass = wideNode ? 'w-[560px]' : 'w-[420px]'
  const groupNodeLabels = useMemo(() => {
    if (!group) return []
    return group.nodes
      .map((item) => useNodeCatalogStore.getState().byType[item.type]?.label ?? item.type)
      .slice(0, 6)
  }, [group])

  // Run local operations such as crop, resize or blur from AUTO_RUN_TYPES on upstream output
  // or configuration changes. Debounce consecutive edits for 250 ms.
  // Wait for a real change after mount. Replaying every saved node at load time
  // can block the main thread and freeze the canvas.
  // Track previously observed values in a ref to handle repeated StrictMode effects reliably.
  const lastAutoRunRef = useRef<{ sr: any; sc: any; cv: any } | undefined>(undefined)
  useEffect(() => {
    if (!AUTO_RUN_TYPES.has(type)) return
    const sr = upstreamSource.sourceResult
    const sc = upstreamSource.sourceConfig
    const last = lastAutoRunRef.current
    if (last === undefined) {
      // Record the first dependency set without executing, including repeated StrictMode mounts.
      lastAutoRunRef.current = { sr, sc, cv: configValues }
      return
    }
    if (!sr && !sc) {
      lastAutoRunRef.current = { sr, sc, cv: configValues }
      return
    }
    if (last.sr === sr && last.sc === sc && last.cv === configValues) return
    lastAutoRunRef.current = { sr, sc, cv: configValues }
    const handle = setTimeout(() => runNode(nodeKey), 250)
    return () => clearTimeout(handle)
  }, [type, nodeKey, upstreamSource.sourceResult, upstreamSource.sourceConfig, configValues, runNode])

  if (!spec) {
    return (
      <div className="rounded-lg border border-dashed border-coral bg-white p-3 text-xs text-coral shadow-xs">
        未知节点：{type}
      </div>
    )
  }

  function updateField(field: ConfigField, nextValue: any) {
    if (group) {
      const groupValues = node?.config_json?.groupValues ?? {}
      updateNodeConfig(nodeKey, {
        groupValues: { ...groupValues, [field.key]: nextValue },
      })
    } else {
      updateNodeConfig(nodeKey, { [field.key]: nextValue })
    }
  }

  const specializedConfig = renderSpecializedConfig({
    type: spec.type,
    fields: configFields,
    values: configValues,
    preview: configPreview,
    onChange: updateField,
  })
  const processConfigPreviewNode =
    !specializedConfig &&
    spec.category === 'process' &&
    configFields.length > 0 &&
    inputs.some((port) => ['image', 'mask', 'video'].includes(port.type))
  const defaultConfigFields = configFields.map((field) => {
    const groupValues = node?.config_json?.groupValues ?? {}
    const value = group
      ? groupValues[field.key] ?? (field as any).default ?? defaultFieldValue(field)
      : node?.config_json?.[field.key] ?? (field as any).default ?? defaultFieldValue(field)
    if (field.kind === 'model_picker' && spec) {
      return (
        <InlineModelPicker
          key={field.key}
          field={field}
          spec={spec}
          value={value}
          onChange={(nextValue) => updateField(field, nextValue)}
        />
      )
    }
    return (
      <InlineConfigField
        key={field.key}
        field={field}
        value={value}
        onChange={(nextValue) => updateField(field, nextValue)}
      />
    )
  })
  const showPreview = !passiveInputNode && !specializedConfig && !processConfigPreviewNode

  return (
   <ContextMenu>
    <ContextMenuTrigger asChild>
    <div
      className={cn(
        'workflow-node group relative overflow-visible rounded-xl border bg-[#242429] text-editor-text transition-colors',
        nodeWidthClass,
        selected
          ? 'border-[#b9b9c2] shadow-[0_0_0_1px_rgba(255,255,255,0.18),0_18px_38px_-22px_rgba(0,0,0,0.9)]'
          : 'border-[#34343c] shadow-[0_12px_28px_-24px_rgba(0,0,0,0.86)]',
        running && 'wf-pulse',
        fileDragActive && 'border-[#f5ff8f] shadow-[0_0_0_2px_rgba(245,255,143,0.28),0_16px_36px_-16px_rgba(0,0,0,0.9)]',
      )}
      data-node-key={nodeKey}
      onDragEnter={(e) => {
        if (!Array.from(e.dataTransfer.types).includes('Files')) return
        if (!configFields.some((field) => field.kind === 'file_list')) return
        if (fileDragActiveRef.current) return
        fileDragActiveRef.current = true
        setFileDragActive(true)
      }}
      onDragOver={(e) => {
        const files = Array.from(e.dataTransfer.files ?? [])
        if (!files.length || !firstCompatibleFileField(configFields, files)) return
        e.preventDefault()
        e.stopPropagation()
        e.dataTransfer.dropEffect = 'copy'
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          fileDragActiveRef.current = false
          setFileDragActive(false)
        }
      }}
      onDrop={async (e) => {
        const files = Array.from(e.dataTransfer.files ?? [])
        const field = firstCompatibleFileField(configFields, files)
        if (!files.length || !field) return
        e.preventDefault()
        e.stopPropagation()
        fileDragActiveRef.current = false
        setFileDragActive(false)
        const selectedFiles = field.kind === 'file_list' && field.multiple ? files : files.slice(0, 1)
        const records = await localFileRecordsAsync(selectedFiles)
        if (group) {
          const groupValues = node?.config_json?.groupValues ?? {}
          updateNodeConfig(nodeKey, { groupValues: { ...groupValues, [field.key]: records } })
        } else {
          updateNodeConfig(nodeKey, { [field.key]: records })
        }
      }}
    >
      <SidePorts ports={inputs} side="left" connectPortType={connectPortType} connectDirection={connectDirection} />
      <SidePorts ports={outputs} side="right" connectPortType={connectPortType} connectDirection={connectDirection} />

      {/* Header */}
      <header className="flex h-12 items-center gap-2 rounded-t-xl px-4">
        <NodeIcon name={spec.icon} className="size-5 text-editor-text" />
        <div className="min-w-0 flex-1">
          <div className="truncate text-[15px] font-medium leading-tight text-editor-text">{displayLabel}</div>
        </div>
        {!passiveInputNode && status !== 'pending' && (
          <span
            className="rounded px-1.5 py-0.5 text-[10px] font-medium leading-none"
            style={{ background: `${statusColor}1f`, color: statusColor }}
            title={statusLabel}
          >
            {statusLabel}
          </span>
        )}
        <button className="nodrag text-editor-muted transition-opacity hover:text-editor-text" title="更多">
          <MoreHorizontal className="size-4" />
        </button>
      </header>

      {configFields.length ? (
        <div className="nodrag border-t border-white/6 px-4 py-3" onPointerDown={(e) => e.stopPropagation()}>
          {specializedConfig ?? (
            processConfigPreviewNode
              ? <div className="space-y-3"><ProcessPreview preview={preview} />{defaultConfigFields}</div>
              : defaultConfigFields
          )}
        </div>
      ) : null}

      {group && (
        <div className="border-t border-white/6 bg-black/10 px-4 py-3">
          <div className="grid grid-cols-3 gap-1 text-center text-[10px] text-editor-muted">
            <span className="rounded bg-white/5 px-1.5 py-1">{group.nodes.length} 节点</span>
            <span className="rounded bg-white/5 px-1.5 py-1">{inputs.length} 输入</span>
            <span className="rounded bg-white/5 px-1.5 py-1">{outputs.length} 输出</span>
          </div>
          <div className="mt-2 flex flex-wrap gap-1">
            {groupNodeLabels.map((label, index) => (
              <span key={`${label}-${index}`} className="rounded border border-white/10 px-1.5 py-0.5 text-[10px] text-editor-muted">
                {label}
              </span>
            ))}
          </div>
          <button
            type="button"
            className="nodrag mt-2 flex w-full items-center justify-center gap-1.5 rounded border border-white/20 bg-white/5 px-2 py-1.5 text-[11px] text-editor-text hover:bg-white/10"
            onClick={(e) => {
              e.stopPropagation()
              ungroupNode(nodeKey)
              selectMany([])
            }}
          >
            <Ungroup className="size-3" />
            拆解节点组
          </button>
        </div>
      )}

      {showPreview && (
        <NodeResultPreview
          preview={preview}
          running={running}
          nodeKey={nodeKey}
          label={spec.label}
          prompt={typeof configValues?.prompt === 'string' ? configValues.prompt : undefined}
          model={typeof configValues?.model === 'string' ? configValues.model : undefined}
        />
      )}

      {!passiveInputNode && (
        <footer className="flex items-center justify-between px-4 pb-4 text-[11px] text-editor-muted">
          <span>
            {nodeRun?.duration_ms != null
              ? `${nodeRun.duration_ms} ms${nodeRun.credits_used != null ? ` · ${nodeRun.credits_used} 积分` : ''}`
              : `${spec.credits.min}${spec.credits.max ? `-${spec.credits.max}` : ''} 积分`}
          </span>
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); runNode(nodeKey) }}
            className="nodrag flex items-center gap-1.5 rounded-md border border-white/28 px-3 py-2 text-[12px] text-editor-text hover:bg-white/10"
            disabled={running}
          >
            {running ? <Loader2 className="size-3 animate-spin" /> : <Play className="size-3" />}
            运行模型
          </button>
        </footer>
      )}
      {node?.error && (
        <footer className="border-t border-card-border bg-coral/10 px-3 py-1 text-[11px] text-coral">
          {node.error}
        </footer>
      )}
      {nodeRun?.error_text && (
        <footer className="border-t border-card-border bg-coral/10 px-3 py-1 text-[11px] text-coral">
          {nodeRun.error_text}
        </footer>
      )}
    </div>
    </ContextMenuTrigger>
    <ContextMenuContent className="w-[260px] rounded-xl border-card-border bg-editor-surface/95 p-1 backdrop-blur-sm">
      <ContextMenuItem
        onSelect={() => nodeActions.duplicate(nodeKey)}
        className="h-10 rounded-md px-3 text-sm focus:bg-white/8"
      >
        <span className="flex-1">复制</span>
        <ContextMenuShortcut>⌘D</ContextMenuShortcut>
      </ContextMenuItem>
      <ContextMenuItem disabled className="h-10 rounded-md px-3 text-sm">重命名</ContextMenuItem>
      <ContextMenuItem disabled className="h-10 rounded-md px-3 text-sm">锁定</ContextMenuItem>
      <ContextMenuSeparator className="my-1 bg-white/8" />
      <ContextMenuItem
        onSelect={() => nodeActions.delete(nodeKey)}
        className="h-10 rounded-md px-3 text-sm focus:bg-white/8"
      >
        <span className="flex-1">删除</span>
        <ContextMenuShortcut className="italic">delete / backspace</ContextMenuShortcut>
      </ContextMenuItem>
    </ContextMenuContent>
   </ContextMenu>
  )
}

export const DynamicNode = memo(DynamicNodeImpl)

function defaultFieldValue(field: ConfigField): any {
  switch (field.kind) {
    case 'number':
    case 'slider':
      return field.default ?? field.min ?? 0
    case 'checkbox':
      return field.default ?? false
    case 'seed':
      return { random: field.randomDefault ?? true, value: field.default ?? 42 }
    case 'dimension_pair':
      return { width: 1024, height: 1024, ...(field.default ?? {}), lockAspect: field.lockAspectDefault ?? true }
    case 'crop_box':
      return { x: 9, y: 9, width: 82, height: 82, ...(field.default ?? {}) }
    case 'aspect_ratio_select':
      return field.default ?? field.options[0]?.value ?? '1:1'
    case 'color_list':
      return field.default ?? []
    case 'asset_picker':
    case 'brand_kit_picker':
    case 'file_list':
      return null
    case 'color':
      return field.default ?? '#ffffff'
    default:
      return (field as any).default ?? ''
  }
}

function renderSpecializedConfig({
  type,
  fields,
  values,
  preview,
  onChange,
}: {
  type: string
  fields: ConfigField[]
  values: Record<string, any>
  preview: ReturnType<typeof pickPreview>
  onChange: (field: ConfigField, value: any) => void
}) {
  const modelLike = type.startsWith('model_') || type.startsWith('llm_') || [
    'text_to_image', 'image_to_image', 'image_variation', 'text_to_video', 'image_to_video',
  ].includes(type)
  if (!['levels', 'resize', 'crop', 'blur', 'rotate_flip', 'color_adjust', 'invert', 'channels'].includes(type) && !modelLike) return null
  const byKey = Object.fromEntries(fields.map((field) => [field.key, field])) as Record<string, ConfigField | undefined>
  const valueOf = (key: string) => {
    const field = byKey[key]
    return field ? values?.[key] ?? (field as any).default ?? defaultFieldValue(field) : undefined
  }
  const setValue = (key: string, value: any) => {
    const field = byKey[key]
    if (field) onChange(field, value)
  }

  if (modelLike) {
    const aspect = valueOf('aspect')
    const controls = fields.filter((field) => field.key !== 'model' && field.key !== 'aspect')
    return (
      <div className="space-y-4">
        {!type.startsWith('llm_') && (
          <ProcessPreview preview={preview} aspect={typeof aspect === 'string' ? aspect : undefined} />
        )}
        {type.startsWith('llm_') && (
          <div className="rounded-lg border border-card-border bg-black/20 px-3 py-8 text-center text-xs text-editor-muted">
            文本结果预览
          </div>
        )}
        {byKey.aspect?.kind === 'aspect_ratio_select' && (
          <RatioCards
            value={typeof aspect === 'string' ? aspect : '1:1'}
            label={byKey.aspect.label}
            options={byKey.aspect.options}
            onChange={(next) => setValue('aspect', next)}
          />
        )}
        <div className="space-y-3">
          {controls.map((field) => (
            <ModelConfigField
              key={field.key}
              field={field}
              value={valueOf(field.key)}
              onChange={(next) => setValue(field.key, next)}
            />
          ))}
        </div>
      </div>
    )
  }

  if (type === 'levels') {
    const linked = !!valueOf('linked')
    const levelStyle = levelsPreviewStyle({
      rBlack: Number(valueOf('r_black') ?? 0),
      rGamma: Number(valueOf('r_gamma') ?? 1),
      rWhite: Number(valueOf('r_white') ?? 255),
      gBlack: Number(valueOf('g_black') ?? 0),
      gGamma: Number(valueOf('g_gamma') ?? 1),
      gWhite: Number(valueOf('g_white') ?? 255),
      bBlack: Number(valueOf('b_black') ?? 0),
      bGamma: Number(valueOf('b_gamma') ?? 1),
      bWhite: Number(valueOf('b_white') ?? 255),
    })
    const setLevelValue = (channel: 'r' | 'g' | 'b', suffix: 'black' | 'gamma' | 'white', value: any) => {
      if (linked) {
        ;(['r', 'g', 'b'] as const).forEach((item) => setValue(`${item}_${suffix}`, value))
      } else {
        setValue(`${channel}_${suffix}`, value)
      }
    }
    return (
      <div className="mx-auto max-w-[520px] space-y-4">
        <ProcessPreview preview={preview} mediaStyle={levelStyle} mediaFit="contain" frameAspect={1.16} />
        <div className="mx-auto w-[78%]">
          <Histogram />
        </div>
        <div className="grid grid-cols-[44px_1fr] gap-3 px-2">
          <button
            type="button"
            className={cn(
              'relative mt-2 flex h-[140px] w-9 items-center justify-center rounded-md text-editor-muted',
              linked
                ? 'bg-white/8 text-editor-text'
                : 'hover:bg-white/5 hover:text-editor-text',
            )}
            title="联动 RGB"
            onClick={() => setValue('linked', !linked)}
          >
            <span className="absolute left-1 top-2 h-14 w-3 rounded-l-md border-l-2 border-t-2 border-[#666672]" />
            <span className="absolute left-1 bottom-2 h-14 w-3 rounded-l-md border-b-2 border-l-2 border-[#666672]" />
            <Link2 className="size-4" />
          </button>
          <div className="space-y-3">
            <LevelsRow channel="r" label="R" fields={byKey} read={valueOf} setValue={setLevelValue} />
            <LevelsRow channel="g" label="G" fields={byKey} read={valueOf} setValue={setLevelValue} />
            <LevelsRow channel="b" label="B" fields={byKey} read={valueOf} setValue={setLevelValue} />
          </div>
        </div>
        <div className="flex justify-end px-2">
          <ResetButton onReset={() => resetFields(fields, setValue)} label="Reset" variant="inline" />
        </div>
      </div>
    )
  }

  if (type === 'crop') {
    const dimensions = valueOf('dimensions') ?? { width: 1080, height: 1080, lockAspect: true }
    const cropBoxField = byKey.crop_box
    const currentAspect = valueOf('aspect') ?? '4:3'
    return (
      <CropConfig
        preview={preview}
        aspectField={byKey.aspect}
        cropBoxField={cropBoxField}
        aspect={currentAspect}
        cropBox={valueOf('crop_box')}
        dimensions={dimensions}
        onAspectChange={(next) => {
          setValue('aspect', next)
          const nextBox = enforceCropAspect(
            valueOf('crop_box') ?? defaultCropBoxForAspect(next),
            next,
          )
          setValue('crop_box', nextBox)
        }}
        onCropBoxChange={(next) => setValue('crop_box', next)}
        onDimensionsChange={(next) => setValue('dimensions', next)}
        onReset={() => resetFields(fields, setValue)}
      />
    )
  }

  if (type === 'resize') {
    const dimensions = valueOf('dimensions') ?? { width: 1080, height: 1080, lockAspect: true }
    return (
      <ResizeConfig
        preview={preview}
        dimensions={dimensions}
        fitField={byKey.fit}
        fit={valueOf('fit') ?? 'contain'}
        onDimensionsChange={(next) => setValue('dimensions', next)}
        onFitChange={(next) => setValue('fit', next)}
        onReset={() => resetFields(fields, setValue)}
      />
    )
  }

  if (type === 'rotate_flip') {
    const rotation = Number(valueOf('rotation') ?? 0)
    const flipX = !!valueOf('flip_x')
    const flipY = !!valueOf('flip_y')
    const rotateStyle: CSSProperties = {
      transform: `rotate(${rotation}deg) scaleX(${flipX ? -1 : 1}) scaleY(${flipY ? -1 : 1})`,
      transition: 'transform 140ms ease',
    }
    return (
      <div className="space-y-3">
        <ProcessPreview preview={preview} mediaStyle={rotateStyle} />
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <IconToggle
              active={rotation !== 0}
              title="旋转 90°"
              onClick={() => setValue('rotation', String((rotation + 90) % 360))}
            >
              <RotateCcw className="size-4" />
            </IconToggle>
            <IconToggle
              active={flipX}
              title="水平翻转"
              onClick={() => setValue('flip_x', !flipX)}
            >
              <FlipHorizontal className="size-4" />
            </IconToggle>
            <IconToggle
              active={flipY}
              title="垂直翻转"
              onClick={() => setValue('flip_y', !flipY)}
            >
              <FlipVertical className="size-4" />
            </IconToggle>
          </div>
          <ResetButton onReset={() => resetFields(fields, setValue)} />
        </div>
      </div>
    )
  }

  if (type === 'blur') {
    const radius = Number(valueOf('radius') ?? 0)
    const blurStyle: CSSProperties = {
      filter: `blur(${Math.min(18, Math.max(0, radius) * 0.16)}px)`,
      transform: radius > 0 ? 'scale(1.03)' : undefined,
    }
    return (
      <div className="space-y-4">
        <ProcessPreview preview={preview} mediaStyle={blurStyle} />
        {byKey.mode && (
          <SegmentedControl
            value={valueOf('mode') ?? 'gaussian'}
            options={(byKey.mode.kind === 'select' ? byKey.mode.options : []).map((item) => [item.value, item.label])}
            onChange={(next) => setValue('mode', next)}
          />
        )}
        {byKey.radius && (
          <ControlSlider field={byKey.radius} value={valueOf('radius')} onChange={(next) => setValue('radius', next)} />
        )}
      </div>
    )
  }

  if (type === 'color_adjust') {
    const brightness = Number(valueOf('brightness') ?? 0)
    const colorStyle: CSSProperties = {
      filter: `brightness(${Math.max(0.2, 1 + brightness / 100)})`,
    }
    return (
      <div className="space-y-4">
        <ProcessPreview preview={preview} mediaStyle={colorStyle} />
        {fields.map((field) => (
          <ControlSlider
            key={field.key}
            field={field}
            value={valueOf(field.key)}
            onChange={(next) => setValue(field.key, next)}
          />
        ))}
      </div>
    )
  }

  if (type === 'invert') {
    const amount = Number(valueOf('amount') ?? 100)
    const target = String(valueOf('target') ?? 'rgb')
    const previewStyle: CSSProperties = {
      filter: target === 'rgb' ? `invert(${clamp(amount, 0, 100) / 100})` : 'grayscale(1)',
    }
    return (
      <div className="space-y-4">
        <ProcessPreview preview={preview} mediaStyle={previewStyle} />
        {byKey.target && byKey.target.kind === 'select' && (
          <ConfigRow label="目标">
            <SegmentedControl
              value={target}
              options={byKey.target.options.map((item) => [item.value, item.label])}
              onChange={(next) => setValue('target', next)}
            />
          </ConfigRow>
        )}
        {byKey.amount && (
          <ControlSlider field={byKey.amount} value={amount} onChange={(next) => setValue('amount', next)} />
        )}
      </div>
    )
  }

  if (type === 'channels') {
    const channel = String(valueOf('channel') ?? 'luma')
    const inverted = !!valueOf('invert')
    const channelStyle: CSSProperties = {
      filter: `${inverted ? 'invert(1) ' : ''}grayscale(1)`,
    }
    return (
      <div className="space-y-4">
        <ProcessPreview preview={preview} mediaStyle={channelStyle} />
        {byKey.channel && byKey.channel.kind === 'select' && (
          <ConfigRow label="通道">
            <SegmentedControl
              value={channel}
              options={byKey.channel.options.map((item) => [item.value, item.label])}
              onChange={(next) => setValue('channel', next)}
            />
          </ConfigRow>
        )}
        {byKey.invert && (
          <label className="flex items-center gap-2 text-xs text-editor-text">
            <input type="checkbox" checked={inverted} onChange={(event) => setValue('invert', event.target.checked)} />
            反相输出
          </label>
        )}
      </div>
    )
  }

  return null
}

function ProcessPreview({
  preview,
  aspect,
  crop,
  mediaStyle,
  mediaFit = 'cover',
  frameAspect,
}: {
  preview: ReturnType<typeof pickPreview>
  aspect?: string
  crop?: boolean
  mediaStyle?: CSSProperties
  mediaFit?: CSSProperties['objectFit']
  frameAspect?: number | null
}) {
  const ratioClass =
    aspect === '16:9' ? 'aspect-video'
      : aspect === '9:16' ? 'aspect-9/16'
        : aspect === '4:5' ? 'aspect-4/5'
          : 'aspect-4/3'
  const image = preview.images[0]
  return (
    <div
      className={cn('wf-checkerboard relative flex w-full overflow-hidden rounded-md border border-transparent', !frameAspect && ratioClass)}
      style={frameAspect ? { aspectRatio: `${frameAspect}` } : undefined}
    >
      {image ? (
        <img
          src={imageSrc(image, 480)}
          alt=""
          className="h-full w-full"
          style={{ objectFit: mediaFit, ...mediaStyle }}
          draggable={false}
        />
      ) : preview.video ? (
        <video src={preview.video} className="h-full w-full" style={{ objectFit: mediaFit, ...mediaStyle }} muted playsInline />
      ) : (
        <div className="flex h-full w-full items-center justify-center text-xs text-editor-muted">输入预览</div>
      )}
      {crop && image && (
        <div className="pointer-events-none absolute inset-0 border-2 border-[#f5ff8f]/90">
          <span className="absolute -left-0.5 -top-0.5 size-3 border-l-2 border-t-2 border-[#f5ff8f]" />
          <span className="absolute -right-0.5 -top-0.5 size-3 border-r-2 border-t-2 border-[#f5ff8f]" />
          <span className="absolute -bottom-0.5 -left-0.5 size-3 border-b-2 border-l-2 border-[#f5ff8f]" />
          <span className="absolute -bottom-0.5 -right-0.5 size-3 border-b-2 border-r-2 border-[#f5ff8f]" />
        </div>
      )}
    </div>
  )
}

function CropConfig({
  preview,
  aspectField,
  cropBoxField,
  aspect,
  cropBox,
  dimensions,
  onAspectChange,
  onCropBoxChange,
  onDimensionsChange,
  onReset,
}: {
  preview: ReturnType<typeof pickPreview>
  aspectField?: ConfigField
  cropBoxField?: ConfigField
  aspect: string
  cropBox?: CropBox | null
  dimensions: { width?: number | null; height?: number | null; lockAspect?: boolean }
  onAspectChange: (value: string) => void
  onCropBoxChange: (value: CropBox) => void
  onDimensionsChange: (value: { width?: number | null; height?: number | null; lockAspect?: boolean }) => void
  onReset: () => void
}) {
  const selectedRatio = aspectRatioValue(aspect)

  function handleAspectChange(next: string) {
    onAspectChange(next)
    const ratio = aspectRatioValue(next)
    if (!ratio || !dimensions.lockAspect) return
    const width = Number(dimensions.width ?? 0)
    const height = Number(dimensions.height ?? 0)
    if (width > 0) {
      onDimensionsChange({ ...dimensions, width, height: Math.max(1, Math.round(width / ratio)) })
    } else if (height > 0) {
      onDimensionsChange({ ...dimensions, width: Math.max(1, Math.round(height * ratio)), height })
    }
  }

  return (
    <div className="mx-auto max-w-[560px] space-y-4">
      <CropPreview
        preview={preview}
        aspect={aspect}
        cropBox={cropBox}
        onCropBoxChange={cropBoxField ? onCropBoxChange : undefined}
      />
      <ConfigRow label="宽高比" trailing={<ResetButton onReset={onReset} variant="inline" />}>
        {aspectField
          ? <AspectDropdown value={aspect} field={aspectField} onChange={handleAspectChange} />
          : <div />}
      </ConfigRow>
      <ConfigRow label="尺寸">
        <DimensionPairInput value={dimensions} lockedRatio={selectedRatio} onChange={onDimensionsChange} />
      </ConfigRow>
    </div>
  )
}

function ResizeConfig({
  preview,
  dimensions,
  fitField,
  fit,
  onDimensionsChange,
  onFitChange,
  onReset,
}: {
  preview: ReturnType<typeof pickPreview>
  dimensions: { width?: number | null; height?: number | null; lockAspect?: boolean }
  fitField?: ConfigField
  fit: string
  onDimensionsChange: (value: { width?: number | null; height?: number | null; lockAspect?: boolean }) => void
  onFitChange: (value: string) => void
  onReset: () => void
}) {
  const width = Number(dimensions.width ?? 0)
  const height = Number(dimensions.height ?? 0)
  const previewAspect = width > 0 && height > 0 ? clamp(width / height, 0.55, 2.2) : null
  const mediaFit: CSSProperties['objectFit'] =
    fit === 'stretch' ? 'fill' : fit === 'contain' ? 'contain' : 'cover'

  return (
    <div className="mx-auto max-w-[560px] space-y-4">
      <ProcessPreview preview={preview} frameAspect={previewAspect} mediaFit={mediaFit} />
      {width > 0 && height > 0 && (
        <div className="-mt-2 flex items-center justify-between px-1 text-[11px] text-editor-muted">
          <span>{width} x {height}</span>
          <span>{formatAspect(width, height)}</span>
        </div>
      )}
      <ConfigRow
        label="尺寸"
        trailing={!fitField ? <ResetButton onReset={onReset} variant="inline" /> : undefined}
      >
        <DimensionPairInput value={dimensions} onChange={onDimensionsChange} />
      </ConfigRow>
      {fitField && fitField.kind === 'select' && (
        <ConfigRow label="填充" trailing={<ResetButton onReset={onReset} variant="inline" />}>
          <SegmentedControl
            value={fit}
            options={fitField.options.map((item) => [item.value, item.label])}
            onChange={onFitChange}
          />
        </ConfigRow>
      )}
    </div>
  )
}

function CropPreview({
  preview,
  aspect,
  cropBox,
  onCropBoxChange,
}: {
  preview: ReturnType<typeof pickPreview>
  aspect: string
  cropBox?: CropBox | null
  onCropBoxChange?: (value: CropBox) => void
}) {
  const image = preview.images[0]
  const frameRef = useRef<HTMLDivElement | null>(null)
  const [imageSize, setImageSize] = useState<{ width: number; height: number } | null>(null)
  const imageRatio = imageSize?.width && imageSize?.height ? imageSize.width / imageSize.height : 4 / 3
  const box = sanitizeCropBox(cropBox, aspect, imageRatio)
  const [liveBox, setLiveBox] = useState<CropBox>(box)
  const liveBoxRef = useRef<CropBox>(box)
  const previousAspectRef = useRef(aspect)
  const interactionRef = useRef<{
    mode: 'move' | 'resize'
    corner?: 'nw' | 'ne' | 'sw' | 'se'
    startX: number
    startY: number
    startBox: CropBox
    rect: DOMRect
  } | null>(null)

  useEffect(() => {
    if (interactionRef.current) return
    setLiveBox(box)
    liveBoxRef.current = box
  }, [box.x, box.y, box.width, box.height])

  useEffect(() => {
    setImageSize(null)
  }, [image])

  useEffect(() => {
    if (!image) return
    const aspectChanged = previousAspectRef.current !== aspect
    previousAspectRef.current = aspect
    const legacyDefault = defaultCropBoxForAspect(aspect, 4 / 3)
    const accurateDefault = defaultCropBoxForAspect(aspect, imageRatio)
    const next = aspectChanged
      ? enforceCropAspect(liveBoxRef.current, aspect, imageRatio)
      : imageSize && boxesClose(liveBoxRef.current, legacyDefault) && !boxesClose(legacyDefault, accurateDefault)
        ? accurateDefault
        : null
    if (!next) return
    setLiveBox(next)
    liveBoxRef.current = next
    onCropBoxChange?.(next)
  }, [aspect, image, imageRatio, imageSize, onCropBoxChange])

  function commit(next: CropBox) {
    const sanitized = sanitizeCropBox(next, aspect, imageRatio)
    setLiveBox(sanitized)
    liveBoxRef.current = sanitized
    onCropBoxChange?.(sanitized)
  }

  function beginInteraction(
    event: PointerEvent<HTMLDivElement | HTMLSpanElement>,
    mode: 'move' | 'resize',
    corner?: 'nw' | 'ne' | 'sw' | 'se',
  ) {
    if (!onCropBoxChange || !image) return
    const frameEl = frameRef.current
    if (!frameEl) return
    event.preventDefault()
    event.stopPropagation()
    ;(event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId)
    interactionRef.current = {
      mode,
      corner,
      startX: event.clientX,
      startY: event.clientY,
      startBox: liveBox,
      rect: frameEl.getBoundingClientRect(),
    }
  }

  function moveInteraction(event: PointerEvent<HTMLDivElement | HTMLSpanElement>) {
    const interaction = interactionRef.current
    if (!interaction) return
    event.preventDefault()
    event.stopPropagation()
    const dx = ((event.clientX - interaction.startX) / interaction.rect.width) * 100
    const dy = ((event.clientY - interaction.startY) / interaction.rect.height) * 100
    const next = interaction.mode === 'move'
      ? moveCropBox(interaction.startBox, dx, dy)
      : resizeCropBox(interaction.startBox, interaction.corner!, dx, dy, aspect, imageRatio)
    setLiveBox(next)
    liveBoxRef.current = next
  }

  function endInteraction(event: PointerEvent<HTMLDivElement | HTMLSpanElement>) {
    if (!interactionRef.current) return
    event.preventDefault()
    event.stopPropagation()
    interactionRef.current = null
    commit(liveBoxRef.current)
  }

  return (
    <div data-crop-preview className="w-full">
      {image ? (
        <div ref={frameRef} className="relative w-full overflow-hidden rounded-md bg-[#111116]">
          <img
            src={imageSrc(image, 800)}
            alt=""
            className="block h-auto w-full"
            draggable={false}
            onLoad={(event) => setImageSize({
              width: event.currentTarget.naturalWidth,
              height: event.currentTarget.naturalHeight,
            })}
          />
          {/* Four translucent masks cover the area outside the crop box. */}
          <div
            className="pointer-events-none absolute inset-x-0 top-0 bg-black/55"
            style={{ height: `${liveBox.y}%` }}
          />
          <div
            className="pointer-events-none absolute inset-x-0 bg-black/55"
            style={{ top: `${liveBox.y + liveBox.height}%`, bottom: 0 }}
          />
          <div
            className="pointer-events-none absolute bg-black/55"
            style={{ left: 0, top: `${liveBox.y}%`, width: `${liveBox.x}%`, height: `${liveBox.height}%` }}
          />
          <div
            className="pointer-events-none absolute bg-black/55"
            style={{ right: 0, top: `${liveBox.y}%`, width: `${100 - liveBox.x - liveBox.width}%`, height: `${liveBox.height}%` }}
          />
          <div
            data-crop-box
            className="absolute border border-[#f5ff8f]"
            style={{
              left: `${liveBox.x}%`,
              top: `${liveBox.y}%`,
              width: `${liveBox.width}%`,
              height: `${liveBox.height}%`,
            }}
          >
            <div className="pointer-events-none absolute inset-0 grid grid-cols-3 grid-rows-3">
              {Array.from({ length: 9 }).map((_, index) => (
                <span
                  key={index}
                  className={cn(
                    'border-[#f5ff8f]/70',
                    index % 3 !== 2 && 'border-r border-dashed',
                    index < 6 && 'border-b border-dashed',
                  )}
                />
              ))}
            </div>
            <div
              className="absolute inset-0 cursor-move"
              onPointerDown={(event) => beginInteraction(event, 'move')}
              onPointerMove={moveInteraction}
              onPointerUp={endInteraction}
              onPointerCancel={endInteraction}
            />
            <CropCorner
              className="-left-0.5 -top-0.5 cursor-nwse-resize border-l-[3px] border-t-[3px]"
              onPointerDown={(event) => beginInteraction(event, 'resize', 'nw')}
              onPointerMove={moveInteraction}
              onPointerUp={endInteraction}
              onPointerCancel={endInteraction}
            />
            <CropCorner
              className="-right-0.5 -top-0.5 cursor-nesw-resize border-r-[3px] border-t-[3px]"
              onPointerDown={(event) => beginInteraction(event, 'resize', 'ne')}
              onPointerMove={moveInteraction}
              onPointerUp={endInteraction}
              onPointerCancel={endInteraction}
            />
            <CropCorner
              className="-bottom-0.5 -left-0.5 cursor-nesw-resize border-b-[3px] border-l-[3px]"
              onPointerDown={(event) => beginInteraction(event, 'resize', 'sw')}
              onPointerMove={moveInteraction}
              onPointerUp={endInteraction}
              onPointerCancel={endInteraction}
            />
            <CropCorner
              className="-bottom-0.5 -right-0.5 cursor-nwse-resize border-b-[3px] border-r-[3px]"
              onPointerDown={(event) => beginInteraction(event, 'resize', 'se')}
              onPointerMove={moveInteraction}
              onPointerUp={endInteraction}
              onPointerCancel={endInteraction}
            />
          </div>
        </div>
      ) : (
        <div
          className="wf-checkerboard relative flex w-full items-center justify-center overflow-hidden rounded-md bg-[#111116] text-xs text-editor-muted"
          style={{ aspectRatio: '4 / 3' }}
        >
          输入预览
        </div>
      )}
    </div>
  )
}

function CropCorner({
  className,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onPointerCancel,
}: {
  className: string
  onPointerDown: (event: PointerEvent<HTMLSpanElement>) => void
  onPointerMove: (event: PointerEvent<HTMLSpanElement>) => void
  onPointerUp: (event: PointerEvent<HTMLSpanElement>) => void
  onPointerCancel: (event: PointerEvent<HTMLSpanElement>) => void
}) {
  return (
    <span
      className={cn('absolute z-10 size-6 border-[#f5ff8f]', className)}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
    />
  )
}

function formatAspect(width: number, height: number) {
  const divisor = gcd(Math.round(width), Math.round(height))
  return `${Math.round(width / divisor)}:${Math.round(height / divisor)}`
}

function gcd(a: number, b: number): number {
  let x = Math.abs(a)
  let y = Math.abs(b)
  while (y) {
    const next = x % y
    x = y
    y = next
  }
  return x || 1
}

function AspectDropdown({
  value,
  field,
  onChange,
}: {
  value: string
  field: ConfigField
  onChange: (value: string) => void
}) {
  const options = useMemo(() => {
    const base = field.kind === 'aspect_ratio_select' ? field.options : []
    const desired = [
      { value: '21:9', label: '21:9' },
      { value: '16:9', label: '16:9' },
      { value: '4:3', label: '4:3' },
      { value: '3:2', label: '3:2' },
      { value: '1:1', label: '1:1' },
      { value: '2:3', label: '2:3' },
      { value: '3:4', label: '3:4' },
      { value: '9:16', label: '9:16' },
      { value: '9:21', label: '9:21' },
    ]
    const merged = [...desired, ...base].filter((item, index, arr) => (
      arr.findIndex((other) => other.value === item.value) === index
    ))
    return merged
  }, [field])
  return <RatioPicker label={field.label} options={options} value={value} onChange={onChange} className="h-10 w-full" />
}

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value))
}

function levelsPreviewStyle(values: {
  rBlack: number
  rGamma: number
  rWhite: number
  gBlack: number
  gGamma: number
  gWhite: number
  bBlack: number
  bGamma: number
  bWhite: number
}): CSSProperties {
  const black = (values.rBlack + values.gBlack + values.bBlack) / 3
  const gamma = clamp((values.rGamma + values.gGamma + values.bGamma) / 3, 0.1, 4)
  const white = (values.rWhite + values.gWhite + values.bWhite) / 3
  const range = Math.max(1, white - black)
  const contrast = clamp(255 / range, 0.5, 3.2)
  const brightness = clamp(1 - black / 210 + (1 - gamma) * 0.22, 0.35, 1.9)
  const channelSpread = Math.max(
    Math.abs(values.rGamma - values.gGamma),
    Math.abs(values.gGamma - values.bGamma),
    Math.abs(values.rGamma - values.bGamma),
  )
  const saturate = clamp(1 + channelSpread * 0.22, 0.7, 1.8)

  return {
    filter: `contrast(${contrast}) brightness(${brightness}) saturate(${saturate})`,
    transition: 'filter 120ms ease',
  }
}

function LevelsRow({
  channel,
  label,
  fields,
  read,
  setValue,
}: {
  channel: 'r' | 'g' | 'b'
  label: string
  fields: Record<string, ConfigField | undefined>
  read: (key: string) => any
  setValue: (channel: 'r' | 'g' | 'b', suffix: 'black' | 'gamma' | 'white', value: any) => void
}) {
  const black = fields[`${channel}_black`]
  const gamma = fields[`${channel}_gamma`]
  const white = fields[`${channel}_white`]
  if (!black || !gamma || !white) return null
  const blackBounds = numberFieldBounds(black, { min: 0, max: 255, step: 1 })
  const gammaBounds = numberFieldBounds(gamma, { min: 0.1, max: 3, step: 0.01 })
  const whiteBounds = numberFieldBounds(white, { min: 0, max: 255, step: 1 })
  const blackValue = Number(read(`${channel}_black`) ?? (black as any).default ?? blackBounds.min)
  const gammaValue = Number(read(`${channel}_gamma`) ?? (gamma as any).default ?? gammaBounds.min)
  const whiteValue = Number(read(`${channel}_white`) ?? (white as any).default ?? whiteBounds.max)
  const safeBlackMax = Math.max(blackBounds.min, Math.min(blackBounds.max, whiteValue - 1))
  const safeWhiteMin = Math.min(whiteBounds.max, Math.max(whiteBounds.min, blackValue + 1))
  const setBlack = (next: number | null) => {
    setValue(channel, 'black', next == null ? next : clamp(next, blackBounds.min, safeBlackMax))
  }
  const setGamma = (next: number | null) => {
    setValue(channel, 'gamma', next == null ? next : clamp(next, gammaBounds.min, gammaBounds.max))
  }
  const setWhite = (next: number | null) => {
    setValue(channel, 'white', next == null ? next : clamp(next, safeWhiteMin, whiteBounds.max))
  }
  return (
    <div className="grid grid-cols-[24px_1fr] items-center gap-3">
      <div className="text-base leading-none text-editor-text">{label}</div>
      <div className="grid gap-1">
        <ScrubField compact label={localizePortLabel(black.label)} {...blackBounds} max={safeBlackMax} value={blackValue} onChange={setBlack} />
        <ScrubField compact label={localizePortLabel(gamma.label)} {...gammaBounds} value={gammaValue} onChange={setGamma} />
        <ScrubField compact label={localizePortLabel(white.label)} {...whiteBounds} min={safeWhiteMin} value={whiteValue} onChange={setWhite} />
      </div>
    </div>
  )
}

function IconToggle({
  active,
  title,
  onClick,
  children,
}: {
  active?: boolean
  title: string
  onClick: () => void
  children: ReactNode
}) {
  return (
    <button
      type="button"
      title={title}
      className={cn(
        'flex size-8 items-center justify-center rounded-md text-editor-muted hover:bg-white/8 hover:text-editor-text',
        active && 'bg-white/10 text-editor-text',
      )}
      onClick={onClick}
    >
      {children}
    </button>
  )
}

function Histogram() {
  return (
    <div className="relative h-[86px] overflow-hidden bg-[#303036]">
      <div className="absolute inset-x-4 bottom-3 h-px bg-white/12" />
      {Array.from({ length: 72 }).map((_, index) => {
        const leftCluster = Math.exp(-index / 11) * 56
        const midCluster = Math.exp(-Math.pow((index - 27) / 14, 2)) * 26
        const tailCluster = Math.exp(-Math.pow((index - 50) / 12, 2)) * 18
        const noise = Math.abs(Math.sin(index * 1.91)) * 8
        const h = Math.round(8 + leftCluster + midCluster + tailCluster + noise)
        return (
          <span
            key={index}
            className="absolute bottom-3 w-[3px] bg-white/45"
            style={{ left: `${2 + index * 1.33}%`, height: h }}
          />
        )
      })}
    </div>
  )
}

function SegmentedControl({
  value,
  options,
  onChange,
}: {
  value: string
  options: Array<[string, string]>
  onChange: (value: string) => void
}) {
  return (
    <div className="grid grid-cols-[repeat(auto-fit,minmax(0,1fr))] gap-1 rounded-md bg-black/25 p-1">
      {options.map(([key, label]) => (
        <button
          key={key}
          type="button"
          className={cn(
            'rounded px-2 py-1.5 text-xs',
            key === value ? 'bg-white/14 text-editor-text' : 'text-editor-muted hover:text-editor-text',
          )}
          onClick={() => onChange(key)}
        >
          {label}
        </button>
      ))}
    </div>
  )
}

function ControlSlider({
  field,
  value,
  onChange,
}: {
  field: ConfigField
  value: any
  onChange: (value: number | null) => void
}) {
  if (field.kind !== 'slider' && field.kind !== 'number') return null
  const bounds = numberFieldBounds(field, { min: 0, max: 100, step: 1 })
  return <ScrubField compact label={localizePortLabel(field.label)} {...bounds}
    value={Number(value ?? field.default ?? bounds.min)} onChange={onChange} />
}

function ModelConfigField({
  field,
  value,
  onChange,
}: {
  field: ConfigField
  value: any
  onChange: (value: any) => void
}) {
  if (field.kind === 'aspect_ratio_select') {
    return <RatioCards label={field.label} options={field.options} value={value ?? field.default ?? ''} onChange={onChange} />
  }

  if (field.kind === 'slider' || field.kind === 'number') {
    return <ControlSlider field={field} value={value} onChange={onChange} />
  }

  if (field.kind === 'seed') {
    const current = typeof value === 'object' && value !== null
      ? value
      : { random: field.randomDefault ?? true, value: value ?? field.default ?? 42 }
    return (
      <div className="grid grid-cols-[64px_1fr_72px] items-center gap-2">
        <label className="flex items-center gap-2 text-xs text-editor-text">
          <input
            type="checkbox"
            checked={!!current.random}
            onChange={(event) => onChange({ ...current, random: event.target.checked })}
          />
          随机
        </label>
        <div className="h-px bg-card-border" />
        <NodeNumberInput
          value={current.value ?? ''}
          disabled={!!current.random}
          onChange={(next) => onChange({ ...current, value: next })}
        />
      </div>
    )
  }

  if (field.kind === 'select') {
    return (
      <SegmentedControl
        value={value ?? (field as any).default ?? field.options[0]?.value ?? ''}
        options={field.options.map((item) => [item.value, item.label])}
        onChange={onChange}
      />
    )
  }

  if (field.kind === 'checkbox') {
    return (
      <label className="flex items-center gap-2 text-xs text-editor-text">
        <input type="checkbox" checked={!!value} onChange={(event) => onChange(event.target.checked)} />
        {field.label}
      </label>
    )
  }

  if (field.kind === 'text' || field.kind === 'textarea') {
    return null
  }

  return null
}

function NodeNumberInput({
  value,
  min,
  max,
  step,
  placeholder,
  disabled,
  prefix,
  onChange,
}: {
  value: any
  min?: number
  max?: number
  step?: number
  placeholder?: string
  disabled?: boolean
  prefix?: string
  onChange: (value: number | null) => void
}) {
  if (prefix) {
    return (
      <label className="flex h-9 min-w-0 items-center gap-2 rounded-md border border-card-border bg-[#17171d] px-2.5 text-xs text-editor-text focus-within:border-editor-muted">
        <span className="text-editor-muted">{prefix}</span>
        <input
          type="number"
          value={value ?? ''}
          min={min}
          max={max}
          step={step}
          placeholder={placeholder}
          disabled={disabled}
          onChange={(event) => onChange(event.target.value === '' ? null : Number(event.target.value))}
          className="min-w-0 flex-1 bg-transparent text-editor-text outline-hidden disabled:opacity-50"
        />
      </label>
    )
  }
  return (
    <input
      type="number"
      value={value ?? ''}
      min={min}
      max={max}
      step={step}
      placeholder={placeholder}
      disabled={disabled}
      onChange={(event) => onChange(event.target.value === '' ? null : Number(event.target.value))}
      className="h-9 min-w-0 rounded-md border border-card-border bg-[#17171d] px-2.5 text-xs text-editor-text focus:border-editor-muted disabled:opacity-50"
    />
  )
}

function resetFields(fields: ConfigField[], setValue: (key: string, value: any) => void) {
  fields.forEach((field) => setValue(field.key, (field as any).default ?? defaultFieldValue(field)))
}

function ResetButton({
  onReset,
  variant = 'block',
  label = '重置',
}: {
  onReset: () => void
  variant?: 'block' | 'inline'
  label?: string
}) {
  const className = variant === 'inline'
    ? 'text-[13px] text-editor-text hover:text-white'
    : 'rounded-md px-2 py-1 text-xs text-editor-muted hover:bg-white/5 hover:text-editor-text'
  const button = (
    <button type="button" className={className} onClick={onReset}>{label}</button>
  )
  return variant === 'inline' ? button : <div className="flex justify-end">{button}</div>
}

function ConfigRow({
  label,
  trailing,
  children,
}: {
  label: ReactNode
  trailing?: ReactNode
  children: ReactNode
}) {
  return (
    <div className="grid grid-cols-[128px_1fr_auto] items-center gap-3">
      <span className="text-[13px] text-editor-muted">{label}</span>
      <div className="min-w-0">{children}</div>
      <div className="justify-self-end">{trailing}</div>
    </div>
  )
}

function DimensionPairInput({
  value,
  lockedRatio,
  onChange,
}: {
  value: { width?: number | null; height?: number | null; lockAspect?: boolean }
  lockedRatio?: number | null
  onChange: (value: { width?: number | null; height?: number | null; lockAspect?: boolean }) => void
}) {
  function setAxis(axis: 'width' | 'height', next: number | null) {
    if (next == null || !value.lockAspect) {
      onChange({ ...value, [axis]: next })
      return
    }
    const width = Number(value.width ?? 0)
    const height = Number(value.height ?? 0)
    if (lockedRatio && Number.isFinite(lockedRatio) && lockedRatio > 0) {
      onChange(axis === 'width'
        ? { ...value, width: next, height: Math.max(1, Math.round(next / lockedRatio)) }
        : { ...value, height: next, width: Math.max(1, Math.round(next * lockedRatio)) })
      return
    }
    if (!width || !height) {
      onChange({ ...value, [axis]: next })
      return
    }
    onChange(axis === 'width'
      ? { ...value, width: next, height: Math.round((next * height) / width) }
      : { ...value, height: next, width: Math.round((next * width) / height) })
  }
  return (
    <div className="flex items-center gap-3">
      <div className="grid flex-1 grid-cols-2 gap-2">
        <NodeNumberInput value={value.width} prefix="W" onChange={(next) => setAxis('width', next)} />
        <NodeNumberInput value={value.height} prefix="H" onChange={(next) => setAxis('height', next)} />
      </div>
      <button
        type="button"
        title="锁定比例"
        className={cn(
          'flex size-9 items-center justify-center rounded-md border text-xs',
          value.lockAspect
            ? 'border-editor-muted bg-white/10 text-editor-text'
            : 'border-card-border bg-[#17171d] text-editor-muted hover:text-editor-text',
        )}
        onClick={() => onChange({ ...value, lockAspect: !value.lockAspect })}
      >
        <Link2 className="size-4" />
      </button>
    </div>
  )
}

function NodeResultPreview({
  preview,
  running,
  nodeKey,
  label,
  prompt,
  model,
}: {
  preview: ReturnType<typeof pickPreview>
  running: boolean
  nodeKey: string
  label: string
  prompt?: string
  model?: string
}) {
  const openLightbox = useLightboxStore((s) => s.open)
  const runQuickTool = useAgentStore((s) => s.runQuickTool)

  const [wasGenerating, setWasGenerating] = useState(false)
  useEffect(() => setWasGenerating(running && !preview.images.length), [running, preview.images.length])

  if (preview.images.length > 0) {
    return (
      <div className="border-t border-white/5 p-4">
        <div className={cn('grid gap-1.5', preview.images.length > 1 ? 'grid-cols-2' : 'grid-cols-1')}>
          {preview.images.map((u, i) => (
            <div
              key={i}
              onClick={(e) => {
                e.stopPropagation()
                openLightbox({
                  kind: 'image',
                  url: u,
                  nodeKey,
                  title: label,
                  prompt,
                  model,
                })
              }}
              className="nodrag group/img relative cursor-pointer overflow-hidden rounded-lg border border-white/10 bg-[#111116]"
            >
              <GenerationImage
                generating={wasGenerating}
                src={imageSrc(u, 480)}
                className="aspect-4/3 w-full object-cover transition-transform duration-300 group-hover/img:scale-[1.03]"
                alt=""
                draggable={false}
              />
              <span className="pointer-events-none absolute bottom-2 right-2 inline-flex items-center gap-1 rounded-full bg-black/75 px-2 py-0.5 text-[10px] font-medium text-white opacity-0 backdrop-blur-sm transition-opacity group-hover/img:opacity-100">
                <Expand className="size-3" /> 全屏 / 编辑
              </span>
            </div>
          ))}
        </div>
      </div>
    )
  }
  if (preview.video) {
    return (
      <div className="border-t border-white/5 p-4">
        <div className="nodrag group/vid relative overflow-hidden rounded-lg border border-white/10 bg-black">
          <video
            src={preview.video}
            controls
            playsInline
            loop
            className="max-h-[280px] w-full object-contain"
            onPointerDown={(e) => e.stopPropagation()}
          />
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation()
              openLightbox({
                kind: 'video',
                url: preview.video!,
                nodeKey,
                title: label,
                prompt,
                model,
              })
            }}
            className="absolute right-2 top-2 inline-flex items-center gap-1 rounded-full bg-black/75 px-2 py-1 text-[10px] font-medium text-white opacity-0 backdrop-blur-sm transition-opacity hover:bg-black group-hover/vid:opacity-100"
          >
            <Expand className="size-3" /> 全屏
          </button>
        </div>
      </div>
    )
  }
  if (preview.text) {
    return (
      <div className="border-t border-white/5 px-4 py-3">
        <p className="max-h-40 overflow-y-auto whitespace-pre-wrap text-xs leading-relaxed text-editor-text">
          {preview.text}
        </p>
        <div className="nodrag mt-2 flex items-center gap-1.5">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation()
              navigator.clipboard.writeText(preview.text!)
              toast.success('已复制节点文本')
            }}
            className="inline-flex items-center gap-1 rounded-md border border-white/12 bg-white/5 px-2 py-0.5 text-[10.5px] text-editor-muted hover:text-editor-text"
          >
            <Copy className="size-3" /> 复制
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation()
              void runQuickTool('generate_image', { prompt: preview.text, source_node_key: nodeKey }, `🎨 根据 @${nodeKey} 一键生图`)
            }}
            className="inline-flex items-center gap-1 rounded-md border border-[#f5ff8f]/35 bg-[#f5ff8f]/10 px-2 py-0.5 text-[10.5px] font-medium text-[#f5ff8f] hover:bg-[#f5ff8f]/20"
          >
            <ImageIcon className="size-3" /> 一键生图
          </button>
        </div>
      </div>
    )
  }
  if (preview.colors.length > 0) {
    return (
      <div className="border-t border-white/5 p-4">
        <div className="flex h-6 overflow-hidden rounded">
          {preview.colors.slice(0, 8).map((c, i) => (
            <div key={i} className="flex-1" style={{ background: c }} />
          ))}
        </div>
      </div>
    )
  }
  if (preview.json != null) {
    return (
      <div className="border-t border-white/5 p-4">
        <pre className="max-h-[220px] overflow-auto rounded-md bg-black/25 p-3 text-[10px] leading-relaxed text-editor-muted">
          {JSON.stringify(preview.json, null, 2)}
        </pre>
      </div>
    )
  }
  if (preview.files.length > 0) {
    return (
      <div className="border-t border-white/5 px-4 py-3">
        <div className="rounded-md border border-white/10 bg-black/20 px-3 py-2 font-mono text-[10px] text-editor-muted">
          {preview.files[0]}
        </div>
      </div>
    )
  }
  return (
    <div className="border-t border-white/5 p-4">
      <div className={cn('flex h-[320px] items-center justify-center overflow-hidden rounded-md text-xs text-editor-muted', !running && 'wf-checkerboard')}>
        {running ? <GenerationLoading label="运行中" /> : '结果预览'}
      </div>
    </div>
  )
}

function InlineConfigField({
  field, value, onChange,
}: {
  field: ConfigField
  value: any
  onChange: (value: any) => void
}) {
  const baseInput =
    'w-full rounded-md border border-card-border bg-[#17171d] px-2.5 py-2 text-xs text-editor-text focus:border-editor-muted'
  const label = <div className="mb-1.5 text-[11px] text-editor-muted">{localizePortLabel(field.label)}</div>
  const stop = (e: SyntheticEvent) => e.stopPropagation()

  if (field.kind === 'textarea') {
    return (
      <label className="mb-2 block last:mb-0">
        {label}
        <DraftTextarea delay={350}
          value={value ?? ''}
          rows={field.rows ?? 4}
          placeholder={field.placeholder}
          onCommit={onChange}
          onPointerDown={stop}
          className={`${baseInput} min-h-[116px] resize-none leading-relaxed`}
        />
      </label>
    )
  }

  if (field.kind === 'aspect_ratio_select') {
    return (
      <div className="mb-2 last:mb-0" onPointerDown={stop}>
        {label}
        <RatioPicker className="w-full" label={field.label} value={value ?? ''} onChange={onChange}
          options={[{ value: '', label: '选择...' }, ...field.options]} />
      </div>
    )
  }

  if (field.kind === 'select') {
    return (
      <label className="mb-2 block last:mb-0">
        {label}
        <select
          value={value ?? ''}
          onChange={(e) => onChange(e.target.value)}
          onPointerDown={stop}
          className={baseInput}
        >
          <option value="">选择...</option>
          {field.options.map((opt) => (
            <option key={opt.value} value={opt.value}>{opt.label}</option>
          ))}
        </select>
      </label>
    )
  }

  if (field.kind === 'number') {
    return (
      <label className="mb-2 block last:mb-0">
        {label}
        <input
          type="number"
          value={value ?? ''}
          min={field.min}
          max={field.max}
          step={field.step}
          onChange={(e) => onChange(e.target.value === '' ? null : Number(e.target.value))}
          onPointerDown={stop}
          className={baseInput}
        />
      </label>
    )
  }

  if (field.kind === 'slider') {
    return <div className="mb-2 last:mb-0"><ControlSlider field={field} value={value} onChange={onChange} /></div>
  }

  if (field.kind === 'checkbox') {
    return (
      <label className="mb-2 flex items-center gap-2 text-xs text-editor-text last:mb-0">
        <input
          type="checkbox"
          checked={!!value}
          onChange={(e) => onChange(e.target.checked)}
          onPointerDown={stop}
        />
        {localizePortLabel(field.label)}
      </label>
    )
  }

  if (field.kind === 'seed') {
    const current = typeof value === 'object' && value !== null ? value : { random: true, value: value ?? field.default ?? 42 }
    return (
      <div className="mb-2 last:mb-0">
        {label}
        <label className="mb-1.5 flex items-center gap-2 text-xs text-editor-text">
          <input
            type="checkbox"
            checked={!!current.random}
            onChange={(e) => onChange({ ...current, random: e.target.checked })}
            onPointerDown={stop}
          />
          随机
        </label>
        <input
          type="number"
          value={current.value ?? ''}
          disabled={!!current.random}
          onChange={(e) => onChange({ ...current, value: e.target.value === '' ? null : Number(e.target.value) })}
          onPointerDown={stop}
          className={baseInput}
        />
      </div>
    )
  }

  if (field.kind === 'dimension_pair') {
    const current = typeof value === 'object' && value !== null ? value : defaultFieldValue(field)
    return (
      <div className="mb-2 last:mb-0">
        {label}
        <div className="grid grid-cols-2 gap-2">
          <input
            type="number"
            value={current.width ?? ''}
            placeholder="W"
            onChange={(e) => onChange({ ...current, width: e.target.value === '' ? null : Number(e.target.value) })}
            onPointerDown={stop}
            className={baseInput}
          />
          <input
            type="number"
            value={current.height ?? ''}
            placeholder="H"
            onChange={(e) => onChange({ ...current, height: e.target.value === '' ? null : Number(e.target.value) })}
            onPointerDown={stop}
            className={baseInput}
          />
        </div>
      </div>
    )
  }

  if (field.kind === 'crop_box') {
    return null
  }

  if (field.kind === 'color') {
    return (
      <label className="mb-2 block last:mb-0">
        {label}
        <div className="flex items-center gap-2">
          <input
            type="color"
            value={value || '#ffffff'}
            onChange={(e) => onChange(e.target.value)}
            onPointerDown={stop}
            className="h-8 w-9 shrink-0 cursor-pointer rounded border border-card-border bg-transparent"
          />
          <input
            value={value ?? ''}
            onChange={(e) => onChange(e.target.value)}
            onPointerDown={stop}
            className={baseInput}
          />
        </div>
      </label>
    )
  }

  if (field.kind === 'color_list') {
    const colors = Array.isArray(value) ? value : []
    return (
      <div className="mb-2 last:mb-0">
        {label}
        <div className="flex flex-wrap gap-1.5">
          {colors.slice(0, 6).map((color, index) => (
            <input
              key={`${color}-${index}`}
              type="color"
              value={color}
              onChange={(e) => {
                const next = [...colors]
                next[index] = e.target.value
                onChange(next)
              }}
              onPointerDown={stop}
              className="h-7 w-7 cursor-pointer rounded border border-card-border bg-transparent"
            />
          ))}
          <button
            type="button"
            onClick={() => onChange([...colors, '#888888'])}
            onPointerDown={stop}
            className="h-7 rounded border border-dashed border-card-border px-2 text-[11px] text-editor-muted hover:text-editor-text"
          >
            +
          </button>
        </div>
      </div>
    )
  }

  if (field.kind === 'file_list') {
    return (
      <div className="mb-2 block last:mb-0">
        <FileDropzone
          value={value}
          accept={field.accept}
          multiple={field.multiple}
          onChange={onChange}
        />
      </div>
    )
  }

  if (field.kind === 'asset_picker' || field.kind === 'brand_kit_picker') {
    return (
      <label className="mb-2 block last:mb-0">
        {label}
        <input
          type="number"
          value={value ?? ''}
          placeholder={field.kind === 'asset_picker' ? 'Asset ID' : field.kind === 'brand_kit_picker' ? 'Brand ID' : undefined}
          onChange={(e) => onChange(e.target.value === '' ? null : Number(e.target.value))}
          onPointerDown={stop}
          className={baseInput}
        />
      </label>
    )
  }

  return (
    <label className="mb-2 block last:mb-0">
      {label}
      <DraftInput delay={350}
        value={value ?? ''}
        placeholder={(field as any).placeholder}
        onCommit={onChange}
        onPointerDown={stop}
        className={baseInput}
      />
    </label>
  )
}

/**
 * Filter the model catalog by capability.kind and capability.modality. Custom selection accepts free
 * text. Store the routing value in model_hint for the next run.
 */
function InlineModelPicker({
  field, spec, value, onChange,
}: {
  field: Extract<ConfigField, { kind: 'model_picker' }>
  spec: NodeSpec
  value: any
  onChange: (value: any) => void
}) {
  const byType = useNodeCatalogStore((s) => s.byType)
  const rustModels = useNodeCatalogStore((s) => s.rustModels)
  const options = useMemo(
    () => collectCompatibleModels(spec, byType, rustModels),
    [spec, byType, rustModels],
  )
  const baseInput = 'w-full rounded-md border border-card-border bg-[#17171d] px-2.5 py-2 text-xs text-editor-text focus:border-editor-muted'
  const label = <div className="mb-1.5 text-[11px] text-editor-muted">{localizePortLabel(field.label)}</div>
  const stop = (e: SyntheticEvent) => e.stopPropagation()

  const current = (value ?? field.default ?? '').toString()
  const knownValues = new Set(options.map((opt) => opt.value))
  const isCustom = current !== '' && !knownValues.has(current)
  const [showCustom, setShowCustom] = useState(false)

  return (
    <div className="mb-2 block last:mb-0">
      {label}
      <select
        value={isCustom || showCustom ? '__custom__' : current}
        onChange={(e) => {
          const v = e.target.value
          if (v === '__custom__') {
            setShowCustom(true)
            return
          }
          setShowCustom(false)
          onChange(v)
        }}
        onPointerDown={stop}
        className={baseInput}
      >
        {groupBy(options, (o) => o.providerLabel).map(([providerLabel, opts]) => (
          <optgroup key={providerLabel} label={providerLabel}>
            {opts.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </optgroup>
        ))}
        <option value="__custom__">自定义模型代码…</option>
      </select>
      {(isCustom || showCustom) && (
        <DraftInput delay={350} type="password" autoComplete="off" aria-label="自定义模型代码…"
          value={current}
          onFocus={e => e.currentTarget.select()}
          onCommit={onChange}
          onPointerDown={stop}
          className={`${baseInput} mt-1.5 font-mono`}
        />
      )}
    </div>
  )
}

interface ModelOption { value: string; label: string; providerLabel: string }

function collectCompatibleModels(
  spec: NodeSpec,
  byType: Record<string, NodeSpec>,
  rustModels: Array<{ id: string; code: string; display_name: string; modality: string; estimated_usd: number }> = [],
): ModelOption[] {
  const cap = spec.capability
  if (!cap) return []
  const out: ModelOption[] = []
  const seen = new Set<string>()

  // 1. Prefer configured routing aliases.
  const aliasByModality: Record<string, ModelOption[]> = {
    llm: [
      { value: 'auto', label: '智能路由 (auto)', providerLabel: '推荐' },
      { value: 'vision/default', label: '默认视觉模型 (vision/default)', providerLabel: '推荐' },
    ],
    image: [
      { value: 'image/default', label: '默认图像引擎 (image/default)', providerLabel: '推荐' },
    ],
    video: [
      { value: 'video/default', label: '默认视频引擎 (video/default)', providerLabel: '推荐' },
    ],
  }
  for (const opt of aliasByModality[cap.modality] ?? []) {
    seen.add(opt.value)
    out.push(opt)
  }

  // 2. Filter the live model catalog by modality.
  const allowedRustModalities = cap.modality === 'llm'
    ? (cap.kind === 'vision' ? new Set(['vision', 'text']) : new Set(['text', 'vision']))
    : cap.modality === 'video'
      ? new Set(['video'])
      : new Set(['image'])

  for (const rm of rustModels) {
    if (!allowedRustModalities.has(rm.modality)) continue
    const val = rm.code || rm.id
    if (!val || seen.has(val)) continue
    seen.add(val)
    const priceTag = rm.estimated_usd > 0 ? ` · ~$${rm.estimated_usd.toFixed(3)}` : ''
    out.push({
      value: val,
      label: `${rm.display_name}${priceTag}`,
      providerLabel: rm.modality,
    })
  }

  // 3. Fallback / built-in node models of the same modality
  for (const other of Object.values(byType)) {
    if (!other.capability) continue
    if (other.capability.modality !== cap.modality) continue
    const modelField = other.config?.find(
      (f) => (f.kind === 'model_picker' || (f.kind === 'text' && f.key === 'model')),
    ) as { default?: string } | undefined
    const defaultModel = modelField?.default
    if (!defaultModel || seen.has(defaultModel)) continue
    seen.add(defaultModel)
    out.push({
      value: defaultModel,
      label: publicModelText(other.label),
      providerLabel: '其他',
    })
  }
  return out
}

function groupBy<T, K>(items: T[], key: (item: T) => K): [K, T[]][] {
  const map = new Map<K, T[]>()
  for (const item of items) {
    const k = key(item)
    const list = map.get(k) ?? []
    list.push(item)
    map.set(k, list)
  }
  return Array.from(map.entries())
}
