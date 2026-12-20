import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Background, BackgroundVariant, MiniMap, ReactFlow, ReactFlowProvider,
  addEdge, applyEdgeChanges, applyNodeChanges, useReactFlow,
  type Connection, type Edge, type EdgeChange, type Node, type NodeChange,
  type OnConnect, type OnConnectStart, type OnConnectEnd, type OnSelectionChangeParams,
} from '@xyflow/react'
import { toast } from '@/lib/toast'
import { nanoid } from 'nanoid'
import { Copy } from 'lucide-react'
import { useWorkflowStore } from '@/stores/workflow'
import { useNodeCatalogStore } from '@/stores/nodeCatalog'
import { useWorkflowSelectionStore } from '@/stores/workflowSelection'
import { instantiateSpecNode } from '@/lib/groupNode'
import { fileMediaKind, firstCompatibleFileField, localFileRecordsAsync } from '@/lib/localFiles'
import type { LocalFileRecord } from '@/lib/localFiles'
import { effectiveNodeOutputs, filterUploadOutputs, mediaKindFromRecord } from '@/lib/workflowPorts'
import { useCanvasToolStore } from '@/stores/canvasTool'
import { useAgentStore } from '@/stores/agent'
import {
  PORT_COLORS, portAccepts, type PortType, type WorkflowEdgeDTO, type WorkflowNodeDTO,
} from '@/types/workflow'
import { DynamicNode } from './DynamicNode'
import { NodeQuickCreate, type QuickCreateContext, type QuickCreatePayload } from './NodeQuickCreate'
import { GlobalNodeSearch } from './GlobalNodeSearch'
import { CanvasToolbar } from './CanvasToolbar'
import { NodeActionsContext, type NodeActions } from './NodeActionsContext'

const NODE_TYPES = { dynamic: DynamicNode } as const

interface ConnectOrigin {
  nodeKey: string
  handleId: string
  /** 'source' = grabbed an OUTPUT handle; 'target' = grabbed an INPUT handle */
  direction: 'source' | 'target'
  portType: PortType
}

function dtoToRfEdge(e: WorkflowEdgeDTO): Edge {
  const id = e.id != null
    ? `e${e.id}`
    : `${e.source_node_key}:${e.source_handle ?? ''}->${e.target_node_key}:${e.target_handle ?? ''}`
  return {
    id,
    source: e.source_node_key,
    target: e.target_node_key,
    sourceHandle: e.source_handle ?? undefined,
    targetHandle: e.target_handle ?? undefined,
  }
}

function rfEdgesToDto(rfEdges: Edge[]): WorkflowEdgeDTO[] {
  return rfEdges.map((e) => ({
    source_node_key: e.source,
    target_node_key: e.target,
    source_handle: e.sourceHandle ?? null,
    target_handle: e.targetHandle ?? null,
  }))
}

function largestConnectedCluster(nodes: WorkflowNodeDTO[], edges: WorkflowEdgeDTO[]): WorkflowNodeDTO[] {
  const byKey = new Map(nodes.map((node) => [node.node_key, node]))
  const graph = new Map(nodes.map((node) => [node.node_key, new Set<string>()]))
  for (const edge of edges) {
    if (!graph.has(edge.source_node_key) || !graph.has(edge.target_node_key)) continue
    graph.get(edge.source_node_key)!.add(edge.target_node_key)
    graph.get(edge.target_node_key)!.add(edge.source_node_key)
  }
  const seen = new Set<string>()
  let best: WorkflowNodeDTO[] = []
  for (const node of nodes) {
    if (seen.has(node.node_key)) continue
    const stack = [node.node_key]
    const component: WorkflowNodeDTO[] = []
    seen.add(node.node_key)
    while (stack.length) {
      const key = stack.pop()!
      const item = byKey.get(key)
      if (item) component.push(item)
      for (const next of graph.get(key) ?? new Set<string>()) {
        if (seen.has(next)) continue
        seen.add(next)
        stack.push(next)
      }
    }
    if (component.length > best.length) best = component
  }
  return best.length ? best : nodes.slice(0, 1)
}

function rfNodesToWorkflowNodes(rfNodes: Node[], storeNodes: WorkflowNodeDTO[]): WorkflowNodeDTO[] {
  const byKey = new Map(storeNodes.map((node) => [node.node_key, node]))
  return rfNodes.map((n) => {
    const data = n.data as { nodeKey: string; type: string }
    const prev = byKey.get(data.nodeKey)
    if (
      prev &&
      prev.type === data.type &&
      prev.position_x === n.position.x &&
      prev.position_y === n.position.y
    ) {
      return prev
    }
    return {
      ...(prev ?? {}),
      node_key: data.nodeKey,
      type: data.type,
      position_x: n.position.x,
      position_y: n.position.y,
    } as WorkflowNodeDTO
  })
}

function sameNodePositions(a: WorkflowNodeDTO[], b: WorkflowNodeDTO[]): boolean {
  return a.length === b.length && a.every((node, index) => (
    node.node_key === b[index]?.node_key &&
    node.type === b[index]?.type &&
    node.position_x === b[index]?.position_x &&
    node.position_y === b[index]?.position_y
  ))
}

function uploadNodeTypeForFile(file: File): 'upload_file' | 'upload_image' | 'upload_video' {
  const kind = fileMediaKind(file)
  if (kind === 'image') return 'upload_image'
  if (kind === 'video') return 'upload_video'
  return 'upload_file'
}

function uploadNodeTypeForRecord(record: LocalFileRecord): 'upload_file' | 'upload_image' | 'upload_video' {
  const kind = mediaKindFromRecord(record)
  if (kind === 'image') return 'upload_image'
  if (kind === 'video') return 'upload_video'
  return 'upload_file'
}

function groupDroppedFiles(files: File[]): Array<{ type: 'upload_file' | 'upload_image' | 'upload_video'; files: File[] }> {
  const images: File[] = []
  const videos: File[] = []
  const generic: File[] = []

  for (const file of files) {
    const kind = fileMediaKind(file)
    if (kind === 'image') images.push(file)
    else if (kind === 'video') videos.push(file)
    else generic.push(file)
  }

  return [
    ...(images.length ? [{ type: 'upload_image' as const, files: images }] : []),
    ...videos.map((file) => ({ type: 'upload_video' as const, files: [file] })),
    ...(generic.length ? [{ type: 'upload_file' as const, files: generic }] : []),
  ]
}

function groupDroppedRecords(records: LocalFileRecord[]): Array<{ type: 'upload_file' | 'upload_image' | 'upload_video'; records: LocalFileRecord[] }> {
  const images: LocalFileRecord[] = []
  const videos: LocalFileRecord[] = []
  const generic: LocalFileRecord[] = []

  for (const record of records) {
    const kind = mediaKindFromRecord(record)
    if (kind === 'image') images.push(record)
    else if (kind === 'video') videos.push(record)
    else generic.push(record)
  }

  return [
    ...(images.length ? [{ type: 'upload_image' as const, records: images }] : []),
    ...videos.map((record) => ({ type: 'upload_video' as const, records: [record] })),
    ...(generic.length ? [{ type: 'upload_file' as const, records: generic }] : []),
  ]
}

function recordMatchesAccept(record: LocalFileRecord, accept?: 'image' | 'video' | 'any'): boolean {
  if (!accept || accept === 'any') return true
  return mediaKindFromRecord(record) === accept
}

function firstCompatibleRecordField(fields: any[], records: LocalFileRecord[]) {
  return fields.find((field) => {
    if (field.kind !== 'file_list') return false
    const selected = field.multiple ? records : records.slice(0, 1)
    return selected.length > 0 && selected.every((record) => recordMatchesAccept(record, field.accept))
  }) ?? null
}

function uploadOutputHandleForFile(file: File): 'image' | 'video' | 'file' {
  const kind = fileMediaKind(file)
  if (kind === 'image') return 'image'
  if (kind === 'video') return 'video'
  return 'file'
}

function uploadOutputHandleForRecord(record: LocalFileRecord): 'image' | 'video' | 'file' {
  const kind = mediaKindFromRecord(record)
  if (kind === 'image') return 'image'
  if (kind === 'video') return 'video'
  return 'file'
}

function uploadResultForRecord(record: LocalFileRecord | undefined) {
  if (!record) return null
  if (record.kind === 'image' || record.type.startsWith('image/')) return { imageUrl: record.url, fileUrl: record.url, text: record.name }
  if (record.kind === 'video' || record.type.startsWith('video/')) return { videoUrl: record.url, fileUrl: record.url, text: record.name }
  return { fileUrl: record.url, text: record.name }
}

function WorkflowCanvasInner() {
  const wrapperRef = useRef<HTMLDivElement>(null)
  // Persisted across drag → quick-create handoff
  const connectOriginRef = useRef<ConnectOrigin | null>(null)

  const storeNodes = useWorkflowStore((s) => s.nodes)
  const storeEdges = useWorkflowStore((s) => s.edges)
  const setGraph = useWorkflowStore((s) => s.setGraph)
  const setNodes = useWorkflowStore((s) => s.setNodes)
  const setEdges = useWorkflowStore((s) => s.setEdges)
  const groups = useWorkflowStore((s) => s.groups)
  const setViewport = useWorkflowStore((s) => s.setViewport)
  const beginTransaction = useWorkflowStore((s) => s.beginTransaction)
  const endTransaction = useWorkflowStore((s) => s.endTransaction)
  const undo = useWorkflowStore((s) => s.undo)
  const redo = useWorkflowStore((s) => s.redo)
  const updateNodeConfig = useWorkflowStore((s) => s.updateNodeConfig)
  const byType = useNodeCatalogStore((s) => s.byType)
  const select = useWorkflowSelectionStore((s) => s.select)
  const selectMany = useWorkflowSelectionStore((s) => s.selectMany)
  const selectedStoreIds = useWorkflowSelectionStore((s) => s.selectedNodeKeys)
  const tool = useCanvasToolStore((s) => s.tool)
  const rf = useReactFlow()
  const { screenToFlowPosition } = rf
  const nodeByKey = useMemo(
    () => new Map(storeNodes.map((node) => [node.node_key, node])),
    [storeNodes],
  )

  // Expose RF instance globally so the left rail (rendered outside
  // ReactFlowProvider) can read the viewport when placing new nodes.
  useEffect(() => {
    ;(window as any).__rfInstance = rf
    return () => { delete (window as any).__rfInstance }
  }, [rf])

  const didInitialFocusRef = useRef(false)

  useEffect(() => {
    if (!storeNodes.length) {
      didInitialFocusRef.current = false
      return
    }
    if (didInitialFocusRef.current || storeNodes.length < 2) return
    const focusNodes = largestConnectedCluster(storeNodes, storeEdges)
    const minX = Math.min(...focusNodes.map((node) => node.position_x))
    const minY = Math.min(...focusNodes.map((node) => node.position_y))
    const maxX = Math.max(...focusNodes.map((node) => node.position_x + 420))
    const maxY = Math.max(...focusNodes.map((node) => node.position_y + 440))
    const t = setTimeout(() => {
      didInitialFocusRef.current = true
      const pane = wrapperRef.current?.getBoundingClientRect()
      const fitZoom = pane
        ? Math.min(
            0.9,
            Math.max(
              0.58,
              Math.min(
                (pane.width - 120) / Math.max(420, maxX - minX),
                (pane.height - 160) / Math.max(440, maxY - minY),
              ),
            ),
          )
        : 0.9
      try {
        rf.setCenter((minX + maxX) / 2, (minY + maxY) / 2, { zoom: fitZoom, duration: 260 })
      } catch { /* React Flow not ready yet */ }
    }, 220)
    return () => clearTimeout(t)
  }, [rf, storeEdges, storeNodes])

  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [connectPreview, setConnectPreview] = useState<Pick<ConnectOrigin, 'direction' | 'portType'> | null>(null)
  const [rfNodes, setRfNodes] = useState<Node[]>([])
  const [quickCreate, setQuickCreate] = useState<QuickCreateContext | null>(null)
  const clipboardRef = useRef<{ nodes: WorkflowNodeDTO[]; edges: WorkflowEdgeDTO[] } | null>(null)
  const dragTransactionRef = useRef(false)
  const nodeDragActiveRef = useRef(false)
  const rfNodesRef = useRef<Node[]>([])
  const fileDragDepthRef = useRef(0)
  const [canvasFileDragActive, setCanvasFileDragActive] = useState(false)

  useEffect(() => {
    setSelectedIds((prev) => (
      prev.length === selectedStoreIds.length && prev.every((id, i) => id === selectedStoreIds[i])
        ? prev
        : selectedStoreIds
    ))
  }, [selectedStoreIds])

  useEffect(() => {
    // Preserve measured React Flow node identities and patch only changed fields.
    // Avoid writing positions during drag. The store still has the previous coordinates.
    const prev = rfNodesRef.current
    const prevByKey = new Map(prev.map((node) => [node.id, node]))
    const selected = new Set(selectedIds)
    const portType = connectPreview?.portType ?? null
    const direction = connectPreview?.direction ?? null
    const inDrag = dragTransactionRef.current

    const next: Node[] = storeNodes.map((sn) => {
      const existing = prevByKey.get(sn.node_key)
      const data = {
        nodeKey: sn.node_key,
        type: sn.type,
        connectPortType: portType,
        connectDirection: direction,
      }
      if (!existing) {
        return {
          id: sn.node_key,
          type: 'dynamic',
          position: { x: sn.position_x, y: sn.position_y },
          selected: selected.has(sn.node_key),
          data,
        }
      }
      const prevData = existing.data as { type?: string; connectPortType?: string | null; connectDirection?: string | null }
      const sameData =
        prevData.type === data.type &&
        prevData.connectPortType === data.connectPortType &&
        prevData.connectDirection === data.connectDirection
      const isSelected = selected.has(sn.node_key)
      const sameSelection = existing.selected === isSelected
      const targetPos = inDrag ? existing.position : { x: sn.position_x, y: sn.position_y }
      const samePosition = existing.position.x === targetPos.x && existing.position.y === targetPos.y
      if (sameData && sameSelection && samePosition) return existing
      return {
        ...existing,
        position: samePosition ? existing.position : targetPos,
        selected: isSelected,
        data: sameData ? existing.data : data,
      }
    })

    // Skip setRfNodes when all identities and the length match.
    // Otherwise every status heartbeat from auto-run or runNode would pass React Flow
    // a fresh nodes array, causing it to mark unchanged nodes as uninitialized.
    const allUnchanged = next.length === prev.length && next.every((node, index) => node === prev[index])
    if (allUnchanged) return

    rfNodesRef.current = next
    setRfNodes(next)
  }, [storeNodes, selectedIds, connectPreview])

  const rfEdges = useMemo(
    () =>
      storeEdges.map((e) => {
        const rfe = dtoToRfEdge(e)
        // Tint edges by their source-port type so connector color matches the
        // handle dot. Fall back to slate if either side is unknown.
        const src = nodeByKey.get(e.source_node_key)
        const port = (src ? effectiveNodeOutputs(src, byType[src.type]) : undefined)
          ?.find((p) => p.key === (e.source_handle ?? undefined))
        const color = port ? PORT_COLORS[port.type] : 'rgb(var(--c-slate))'
        // Default React Flow edge is bezier — closest to Figma Weave's smooth curves
        return { ...rfe, type: 'default', style: { stroke: color, strokeWidth: 2 }, animated: false }
      }),
    [storeEdges, nodeByKey, byType],
  )

  const lookupPortType = useCallback(
    (nodeKey: string, handleId: string | null | undefined, direction: 'source' | 'target'): PortType | null => {
      if (!handleId) return null
      const n = nodeByKey.get(nodeKey)
      if (!n) return null
      const spec = byType[n.type]
      const list = direction === 'source'
        ? effectiveNodeOutputs(n, spec)
        : (n.inputs ?? spec?.inputs ?? [])
      return list.find((p) => p.key === handleId)?.type ?? null
    },
    [nodeByKey, byType],
  )

  const onNodesChange = useCallback(
    (changes: NodeChange[]) => {
      if (changes.length === 0) return
      const graphChanges = changes.filter((ch) =>
        ch.type === 'position' || ch.type === 'remove' || ch.type === 'add' || ch.type === 'replace',
      )

      const startsDrag = graphChanges.some((ch) => ch.type === 'position' && (ch as any).dragging === true)
      const endsDrag = graphChanges.some((ch) => ch.type === 'position' && (ch as any).dragging === false)
      const shouldCommit = graphChanges.some((ch) => ch.type !== 'position' || (ch as any).dragging === false)
      if (startsDrag && !dragTransactionRef.current) {
        dragTransactionRef.current = true
        nodeDragActiveRef.current = true
        beginTransaction()
      }

      // React Flow controlled mode requires every node change, especially
      // `dimensions`, to be applied locally. Dropping those initialization
      // changes makes RF warn that dragged nodes are "not initialized".
      const next = applyNodeChanges(changes, rfNodesRef.current)
      rfNodesRef.current = next
      setRfNodes(next)
      if (graphChanges.length === 0) return
      if (!shouldCommit) return

      const merged = rfNodesToWorkflowNodes(next, storeNodes)
      if (sameNodePositions(merged, storeNodes)) {
        if (endsDrag) {
          dragTransactionRef.current = false
          nodeDragActiveRef.current = false
          endTransaction()
        }
        return
      }

      const removedIds = new Set(
        graphChanges
          .filter((ch) => ch.type === 'remove')
          .map((ch) => (ch as Extract<NodeChange, { type: 'remove' }>).id),
      )
      if (removedIds.size > 0) {
        setGraph(
          merged,
          storeEdges.filter((edge) => !removedIds.has(edge.source_node_key) && !removedIds.has(edge.target_node_key)),
        )
      } else {
        setNodes(merged)
      }
      if (endsDrag) {
        dragTransactionRef.current = false
        nodeDragActiveRef.current = false
        endTransaction()
      }
    },
    [storeNodes, storeEdges, setGraph, setNodes, beginTransaction, endTransaction],
  )

  const onEdgesChange = useCallback(
    (changes: EdgeChange[]) => {
      const next = applyEdgeChanges(changes, rfEdges)
      setEdges(rfEdgesToDto(next))
    },
    [rfEdges, setEdges],
  )

  const onConnect: OnConnect = useCallback(
    (conn: Connection) => {
      const srcType = lookupPortType(conn.source!, conn.sourceHandle, 'source')
      const targetNode = nodeByKey.get(conn.target!)
      const targetSpec = targetNode ? byType[targetNode.type] : undefined
      const target = (targetNode?.inputs ?? targetSpec?.inputs ?? []).find((p) => p.key === conn.targetHandle)
      if (!srcType || !target) {
        toast.error('端口信息缺失，无法连接')
        return
      }
      if (!portAccepts(srcType, target)) {
        toast.error('端口类型不兼容')
        return
      }
      const next = addEdge(conn, rfEdges)
      setEdges(rfEdgesToDto(next))
    },
    [lookupPortType, rfEdges, setEdges, nodeByKey, byType],
  )

  const isValidConnection = useCallback(
    (conn: Connection | Edge) => {
      const srcType = lookupPortType(conn.source!, conn.sourceHandle, 'source')
      const target = (() => {
        const targetNode = nodeByKey.get(conn.target!)
        const targetSpec = targetNode ? byType[targetNode.type] : undefined
        return (targetNode?.inputs ?? targetSpec?.inputs ?? []).find((p) => p.key === conn.targetHandle)
      })()
      return !!srcType && !!target && portAccepts(srcType, target)
    },
    [lookupPortType, nodeByKey, byType],
  )

  const onConnectStart: OnConnectStart = useCallback(
    (_evt, params) => {
      if (!params.nodeId || !params.handleId) {
        connectOriginRef.current = null
        setConnectPreview(null)
        return
      }
      const direction: 'source' | 'target' = params.handleType === 'source' ? 'source' : 'target'
      const portType = lookupPortType(params.nodeId, params.handleId, direction)
      if (!portType) {
        connectOriginRef.current = null
        setConnectPreview(null)
        return
      }
      connectOriginRef.current = { nodeKey: params.nodeId, handleId: params.handleId, direction, portType }
      setConnectPreview({ direction, portType })
    },
    [lookupPortType],
  )

  /** Drop-on-empty → open the quick-create popover at the cursor. */
  const onConnectEnd: OnConnectEnd = useCallback(
    (event, connectionState) => {
      const origin = connectOriginRef.current
      connectOriginRef.current = null
      setConnectPreview(null)
      if (!origin) return
      if (connectionState.isValid) return // landed on a real handle — onConnect already fired

      const evt = event as MouseEvent
      const wrapper = wrapperRef.current
      if (!wrapper) return
      const r = wrapper.getBoundingClientRect()
      const flowPos = screenToFlowPosition({ x: evt.clientX, y: evt.clientY })

      setQuickCreate({
        x: evt.clientX - r.left,
        y: evt.clientY - r.top,
        canvasWidth: r.width,
        canvasHeight: r.height,
        flowX: flowPos.x,
        flowY: flowPos.y,
        direction: origin.direction,
        portType: origin.portType,
        originNodeKey: origin.nodeKey,
        originHandleId: origin.handleId,
      })
    },
    [screenToFlowPosition],
  )

  const onQuickCreatePick = useCallback(
    ({ spec, bindPortKey, group }: QuickCreatePayload) => {
      const ctx = quickCreate
      if (!ctx) return
      const nodeKey = `${spec.type}_${nanoid(8)}`
      const newNode: WorkflowNodeDTO = group
        ? {
            node_key: nodeKey,
            type: 'group_node',
            position_x: ctx.flowX - 210,
            position_y: ctx.flowY - 180,
            config_json: { groupId: group.id, group },
            inputs: group.inputs,
            outputs: group.outputs,
            status: 'idle',
            result: null,
          }
        : instantiateSpecNode(spec, nodeKey, { x: ctx.flowX - 210, y: ctx.flowY - 180 })
      // Free create (right-click) — no auto-wire, just drop the node
      if (ctx.direction == null || !ctx.originNodeKey || !ctx.originHandleId) {
        setNodes([...storeNodes, newNode])
        select(nodeKey)
        setQuickCreate(null)
        toast.success(`已添加：${spec.label}`)
        return
      }
      const edge: WorkflowEdgeDTO =
        ctx.direction === 'source'
          ? {
              source_node_key: ctx.originNodeKey,
              source_handle: ctx.originHandleId,
              target_node_key: nodeKey,
              target_handle: bindPortKey,
            }
          : {
              source_node_key: nodeKey,
              source_handle: bindPortKey,
              target_node_key: ctx.originNodeKey,
              target_handle: ctx.originHandleId,
            }
      setGraph([...storeNodes, newNode], [...storeEdges, edge])
      select(nodeKey)
      setQuickCreate(null)
      toast.success(`已添加：${spec.label}`)
    },
    [quickCreate, storeNodes, storeEdges, setGraph, setNodes, select],
  )

  const openFreeCreateAtClientPoint = useCallback(
    (clientX: number, clientY: number) => {
      const wrapper = wrapperRef.current
      if (!wrapper) return
      const r = wrapper.getBoundingClientRect()
      const flowPos = screenToFlowPosition({ x: clientX, y: clientY })
      setQuickCreate({
        x: clientX - r.left,
        y: clientY - r.top,
        canvasWidth: r.width,
        canvasHeight: r.height,
        flowX: flowPos.x,
        flowY: flowPos.y,
        direction: null,
      })
    },
    [screenToFlowPosition],
  )

  /** Right-click empty canvas → free-create node menu at cursor. */
  const onPaneContextMenu = useCallback(
    (event: React.MouseEvent | MouseEvent) => {
      event.preventDefault()
      const evt = event as MouseEvent
      openFreeCreateAtClientPoint(evt.clientX, evt.clientY)
    },
    [openFreeCreateAtClientPoint],
  )

  const onCanvasMouseDown = useCallback(
    (event: React.MouseEvent) => {
      if (event.button !== 2) return
      const target = event.target as Element | null
      if (target?.closest?.('.wf-node-quick-create, .react-flow__node, .react-flow__edge, .react-flow__handle')) return
      event.preventDefault()
      openFreeCreateAtClientPoint(event.clientX, event.clientY)
    },
    [openFreeCreateAtClientPoint],
  )

  const onReactFlowError = useCallback((code: string, message: string) => {
    if (code === '002') return
    console.warn(`[React Flow ${code}] ${message}`)
  }, [])

  // Drop from LeftRail — dataTransfer carries a NodeSpec.type string
  const onDrop = useCallback(
    async (event: React.DragEvent) => {
      event.preventDefault()
      event.stopPropagation()
      const files = Array.from(event.dataTransfer.files ?? [])
      if (files.length > 0) {
        const target = event.target as HTMLElement | null
        const nodeElement = target?.closest?.('.react-flow__node') as HTMLElement | null
        const targetNodeKey = nodeElement?.dataset.id
        if (targetNodeKey) {
          const targetNode = storeNodes.find((node) => node.node_key === targetNodeKey)
          const targetSpec = targetNode ? byType[targetNode.type] : undefined
          const targetGroup = targetNode?.type === 'group_node' ? targetNode.config_json?.group : undefined
          const fields = targetGroup?.config?.length ? targetGroup.config : (targetSpec?.config ?? [])
          const field = firstCompatibleFileField(fields, files)
          if (!targetNode || !field) {
            const file = files[0]
            const uploadType = file ? uploadNodeTypeForFile(file) : null
            const uploadSpec = uploadType ? byType[uploadType] : undefined
            const sourcePort = file
              ? uploadSpec?.outputs.find((port) => port.key === uploadOutputHandleForFile(file)) ?? uploadSpec?.outputs[0]
              : undefined
            const targetInputs = targetNode
              ? (targetNode.inputs ?? targetSpec?.inputs ?? [])
              : []
            const targetInput = sourcePort
              ? targetInputs.find((port) => portAccepts(sourcePort.type, port))
              : undefined
            if (!targetNode || !uploadSpec || !sourcePort || !targetInput) {
              toast.error('该节点不支持此文件类型')
              return
            }
            const records = await localFileRecordsAsync([file])
            const nodeKey = `${uploadSpec.type}_${nanoid(8)}`
            const uploadNode = instantiateSpecNode(uploadSpec, nodeKey, {
              x: targetNode.position_x - 480,
              y: targetNode.position_y,
            })
            uploadNode.config_json = { ...(uploadNode.config_json ?? {}), files: records }
            if (uploadNode.type === 'upload_file') {
              const outputKinds = new Set([mediaKindFromRecord(records[0])].filter(Boolean) as Array<'image' | 'video' | 'file'>)
              uploadNode.outputs = filterUploadOutputs(uploadSpec.outputs, outputKinds)
            }
            uploadNode.result = uploadResultForRecord(records[0])
            const edge: WorkflowEdgeDTO = {
              source_node_key: nodeKey,
              source_handle: sourcePort.key,
              target_node_key: targetNodeKey,
              target_handle: targetInput.key,
            }
            setGraph([...storeNodes, uploadNode], [...storeEdges, edge])
            select(nodeKey)
            toast.success(`已创建并连接：${uploadSpec.label} → ${targetSpec?.label ?? '节点'}`)
            return
          }
          const selectedFiles = field.kind === 'file_list' && field.multiple ? files : files.slice(0, 1)
          const records = await localFileRecordsAsync(selectedFiles)
          if (targetGroup) {
            const groupValues = targetNode.config_json?.groupValues ?? {}
            updateNodeConfig(targetNodeKey, { groupValues: { ...groupValues, [field.key]: records } })
          } else {
            updateNodeConfig(targetNodeKey, { [field.key]: records })
          }
          select(targetNodeKey)
          toast.success(`已填充：${targetGroup?.name ?? targetSpec?.label ?? '节点'}`)
          return
        }

        const flowPos = screenToFlowPosition({ x: event.clientX, y: event.clientY })
        const newNodes: WorkflowNodeDTO[] = []
        const droppedGroups = groupDroppedFiles(files)
        for (const [index, group] of droppedGroups.entries()) {
          const type = group.type
          const spec = byType[type]
          if (!spec) continue
          const records = await localFileRecordsAsync(group.files)
          const nodeKey = `${type}_${nanoid(8)}`
          const node = instantiateSpecNode(spec, nodeKey, {
            x: flowPos.x - 210 + index * 460,
            y: flowPos.y - 180,
          })
          node.config_json = { ...(node.config_json ?? {}), files: records }
          if (node.type === 'upload_file') {
            const outputKinds = new Set(records.map(mediaKindFromRecord).filter(Boolean) as Array<'image' | 'video' | 'file'>)
            node.outputs = filterUploadOutputs(spec.outputs, outputKinds)
          }
          node.result = uploadResultForRecord(records[0])
          newNodes.push(node)
        }
        if (newNodes.length === 0) {
          toast.error('无法创建文件节点')
          return
        }
        setNodes([...storeNodes, ...newNodes])
        const last = newNodes[newNodes.length - 1]
        select(last.node_key)
        toast.success(`已导入 ${newNodes.length} 个文件`)
        return
      }
      const transferredRecordsText = event.dataTransfer.getData('application/x-creator-file-records')
      if (transferredRecordsText) {
        let records: LocalFileRecord[] = []
        try {
          const parsed = JSON.parse(transferredRecordsText)
          records = Array.isArray(parsed) ? parsed : []
        } catch {
          records = []
        }
        if (!records.length) {
          toast.error('素材数据无效')
          return
        }

        const target = event.target as HTMLElement | null
        const nodeElement = target?.closest?.('.react-flow__node') as HTMLElement | null
        const targetNodeKey = nodeElement?.dataset.id
        if (targetNodeKey) {
          const targetNode = storeNodes.find((node) => node.node_key === targetNodeKey)
          const targetSpec = targetNode ? byType[targetNode.type] : undefined
          const targetGroup = targetNode?.type === 'group_node' ? targetNode.config_json?.group : undefined
          const fields = targetGroup?.config?.length ? targetGroup.config : (targetSpec?.config ?? [])
          const field = firstCompatibleRecordField(fields, records)
          if (!targetNode || !field) {
            const record = records[0]
            const uploadType = record ? uploadNodeTypeForRecord(record) : null
            const uploadSpec = uploadType ? byType[uploadType] : undefined
            const sourcePort = record
              ? uploadSpec?.outputs.find((port) => port.key === uploadOutputHandleForRecord(record)) ?? uploadSpec?.outputs[0]
              : undefined
            const targetInputs = targetNode
              ? (targetNode.inputs ?? targetSpec?.inputs ?? [])
              : []
            const targetInput = sourcePort
              ? targetInputs.find((port) => portAccepts(sourcePort.type, port))
              : undefined
            if (!targetNode || !uploadSpec || !sourcePort || !targetInput) {
              toast.error('该节点不支持此素材类型')
              return
            }
            const nodeKey = `${uploadSpec.type}_${nanoid(8)}`
            const uploadNode = instantiateSpecNode(uploadSpec, nodeKey, {
              x: targetNode.position_x - 480,
              y: targetNode.position_y,
            })
            uploadNode.config_json = { ...(uploadNode.config_json ?? {}), files: [record] }
            if (uploadNode.type === 'upload_file') {
              const outputKinds = new Set([mediaKindFromRecord(record)].filter(Boolean) as Array<'image' | 'video' | 'file'>)
              uploadNode.outputs = filterUploadOutputs(uploadSpec.outputs, outputKinds)
            }
            uploadNode.result = uploadResultForRecord(record)
            setGraph([...storeNodes, uploadNode], [...storeEdges, {
              source_node_key: nodeKey,
              source_handle: sourcePort.key,
              target_node_key: targetNodeKey,
              target_handle: targetInput.key,
            }])
            select(nodeKey)
            toast.success(`已创建并连接：${uploadSpec.label} → ${targetSpec?.label ?? '节点'}`)
            return
          }

          const selectedRecords = field.multiple ? records : records.slice(0, 1)
          if (targetGroup) {
            const groupValues = targetNode.config_json?.groupValues ?? {}
            updateNodeConfig(targetNodeKey, { groupValues: { ...groupValues, [field.key]: selectedRecords } })
          } else {
            updateNodeConfig(targetNodeKey, { [field.key]: selectedRecords })
          }
          select(targetNodeKey)
          toast.success(`已填充：${targetGroup?.name ?? targetSpec?.label ?? '节点'}`)
          return
        }

        const flowPos = screenToFlowPosition({ x: event.clientX, y: event.clientY })
        const newNodes: WorkflowNodeDTO[] = []
        groupDroppedRecords(records).forEach((group, index) => {
          const spec = byType[group.type]
          if (!spec) return
          const nodeKey = `${group.type}_${nanoid(8)}`
          const node = instantiateSpecNode(spec, nodeKey, {
            x: flowPos.x - 210 + index * 460,
            y: flowPos.y - 180,
          })
          node.config_json = { ...(node.config_json ?? {}), files: group.records }
          if (node.type === 'upload_file') {
            const outputKinds = new Set(group.records.map(mediaKindFromRecord).filter(Boolean) as Array<'image' | 'video' | 'file'>)
            node.outputs = filterUploadOutputs(spec.outputs, outputKinds)
          }
          node.result = uploadResultForRecord(group.records[0])
          newNodes.push(node)
        })
        if (!newNodes.length) {
          toast.error('无法创建素材节点')
          return
        }
        setNodes([...storeNodes, ...newNodes])
        const last = newNodes[newNodes.length - 1]
        select(last.node_key)
        toast.success(`已导入 ${newNodes.length} 个素材`)
        return
      }
      const groupId = event.dataTransfer.getData('application/x-creator-group-id')
      if (groupId) {
        const group = groups.find((item) => item.id === groupId)
        if (!group) return
        const flowPos = screenToFlowPosition({ x: event.clientX, y: event.clientY })
        const nodeKey = `group_node_${nanoid(8)}`
        const newNode: WorkflowNodeDTO = {
          node_key: nodeKey,
          type: 'group_node',
          position_x: flowPos.x - 210,
          position_y: flowPos.y - 180,
          config_json: { groupId: group.id, group },
          inputs: group.inputs,
          outputs: group.outputs,
          status: 'idle',
          result: null,
        }
        setNodes([...storeNodes, newNode])
        select(nodeKey)
        toast.success(`已添加：${group.name}`)
        return
      }
      const type = event.dataTransfer.getData('application/x-creator-node-type')
      if (!type) return
      const spec = byType[type]
      if (!spec) return
      const flowPos = screenToFlowPosition({ x: event.clientX, y: event.clientY })
      const nodeKey = `${type}_${nanoid(8)}`
      const newNode: WorkflowNodeDTO = instantiateSpecNode(spec, nodeKey, { x: flowPos.x - 210, y: flowPos.y - 180 })
      setNodes([...storeNodes, newNode])
      select(nodeKey)
      toast.success(`已添加：${spec.label}`)
    },
    [byType, screenToFlowPosition, storeNodes, storeEdges, setGraph, setNodes, select, groups, updateNodeConfig],
  )

  const onDragOver = useCallback((event: React.DragEvent) => {
    const target = event.target as HTMLElement | null
    if (target?.closest?.('.wf-file-dropzone')) return
    event.preventDefault()
    event.stopPropagation()
    event.dataTransfer.dropEffect = 'copy'
  }, [])

  const onSelectionChange = useCallback(
    ({ nodes }: OnSelectionChangeParams) => {
      // React Flow emits selection changes while a node is being dragged.
      // Keep those local to the canvas; writing them to the global selection
      // store makes the right task panel re-render during every pointer move.
      if (nodeDragActiveRef.current) return
      const ids = nodes.map((n) => n.id)
      setSelectedIds((prev) => (
        prev.length === ids.length && prev.every((id, i) => id === ids[i]) ? prev : ids
      ))
      selectMany(ids)
    },
    [selectMany],
  )

  const pasteSnapshot = useCallback((snapshot: { nodes: WorkflowNodeDTO[]; edges: WorkflowEdgeDTO[] }, offset = 48) => {
    if (snapshot.nodes.length === 0) return
    const idMap = new Map<string, string>()
    const copies = snapshot.nodes.map((n) => {
      const nextKey = `${n.type}_${nanoid(8)}`
      idMap.set(n.node_key, nextKey)
      return {
        ...n,
        id: undefined,
        node_key: nextKey,
        position_x: n.position_x + offset,
        position_y: n.position_y + offset,
        status: 'idle' as const,
        result: null,
        error: null,
      }
    })
    const copiedEdges = snapshot.edges
      .map((e) => ({
        source_node_key: idMap.get(e.source_node_key)!,
        target_node_key: idMap.get(e.target_node_key)!,
        source_handle: e.source_handle,
        target_handle: e.target_handle,
      }))
      .filter((e) => e.source_node_key && e.target_node_key)
    setGraph([...storeNodes, ...copies], [...storeEdges, ...copiedEdges])
    setSelectedIds(copies.map((n) => n.node_key))
    selectMany(copies.map((n) => n.node_key))
  }, [storeNodes, storeEdges, setGraph, selectMany])

  const copySelected = useCallback(() => {
    if (selectedIds.length === 0) return
    const selectedSet = new Set(selectedIds)
    const selectedNodes = storeNodes.filter((n) => selectedSet.has(n.node_key))
    if (selectedNodes.length === 0) return
    clipboardRef.current = {
      nodes: structuredClone(selectedNodes),
      edges: structuredClone(storeEdges.filter((e) =>
        selectedSet.has(e.source_node_key) && selectedSet.has(e.target_node_key),
      )),
    }
  }, [selectedIds, storeNodes, storeEdges])

  const duplicateSelected = useCallback(() => {
    if (selectedIds.length === 0) return
    const selectedSet = new Set(selectedIds)
    pasteSnapshot({
      nodes: storeNodes.filter((n) => selectedSet.has(n.node_key)),
      edges: storeEdges.filter((e) => selectedSet.has(e.source_node_key) && selectedSet.has(e.target_node_key)),
    }, 48)
  }, [selectedIds, storeNodes, storeEdges, pasteSnapshot])

  const pasteCopied = useCallback(() => {
    if (!clipboardRef.current) return
    pasteSnapshot(clipboardRef.current, 72)
  }, [pasteSnapshot])

  const deleteSelected = useCallback(() => {
    if (selectedIds.length === 0) return
    const selectedSet = new Set(selectedIds)
    setGraph(
      storeNodes.filter((node) => !selectedSet.has(node.node_key)),
      storeEdges.filter((edge) => !selectedSet.has(edge.source_node_key) && !selectedSet.has(edge.target_node_key)),
    )
    setSelectedIds([])
    selectMany([])
  }, [selectedIds, storeNodes, storeEdges, setGraph, selectMany])

  const nodeActions = useMemo<NodeActions>(() => ({
    duplicate(nodeKey) {
      const node = storeNodes.find((n) => n.node_key === nodeKey)
      if (!node) return
      pasteSnapshot({ nodes: [node], edges: [] }, 48)
    },
    delete(nodeKey) {
      setGraph(
        storeNodes.filter((n) => n.node_key !== nodeKey),
        storeEdges.filter((e) => e.source_node_key !== nodeKey && e.target_node_key !== nodeKey),
      )
    },
  }), [storeNodes, storeEdges, setGraph, pasteSnapshot])

  useEffect(() => {
    function isTyping(el: EventTarget | null) {
      const n = el as HTMLElement | null
      return !!n && (n.tagName === 'INPUT' || n.tagName === 'TEXTAREA' || n.isContentEditable)
    }
    function onKeyDown(e: KeyboardEvent) {
      if (isTyping(e.target)) return
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'd') {
        e.preventDefault()
        duplicateSelected()
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'c') {
        e.preventDefault()
        copySelected()
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'v') {
        e.preventDefault()
        pasteCopied()
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault()
        if (e.shiftKey) redo()
        else undo()
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault()
        deleteSelected()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [copySelected, deleteSelected, duplicateSelected, pasteCopied, redo, undo])

  return (
   <NodeActionsContext.Provider value={nodeActions}>
    <div
      ref={wrapperRef}
      className="workflow-canvas-root relative h-full w-full"
      onDragEnterCapture={(event) => {
        const target = event.target as HTMLElement | null
        if (target?.closest?.('.wf-file-dropzone')) return
        if (!Array.from(event.dataTransfer.types).includes('Files')) return
        fileDragDepthRef.current += 1
        setCanvasFileDragActive(true)
      }}
      onDragLeaveCapture={(event) => {
        const target = event.target as HTMLElement | null
        if (target?.closest?.('.wf-file-dropzone')) return
        if (!Array.from(event.dataTransfer.types).includes('Files')) return
        fileDragDepthRef.current = Math.max(0, fileDragDepthRef.current - 1)
        if (fileDragDepthRef.current === 0) setCanvasFileDragActive(false)
      }}
      onDropCapture={(event) => {
        fileDragDepthRef.current = 0
        setCanvasFileDragActive(false)
        const target = event.target as HTMLElement | null
        if (target?.closest?.('.wf-file-dropzone')) return
        onDrop(event)
      }}
      onDragOverCapture={onDragOver}
      onMouseDownCapture={onCanvasMouseDown}
    >
      <ReactFlow
        nodes={rfNodes}
        edges={rfEdges}
        nodeTypes={NODE_TYPES}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        onConnect={onConnect}
        isValidConnection={isValidConnection}
        onConnectStart={onConnectStart}
        onConnectEnd={onConnectEnd}
        onNodeClick={(_, n) => {
          if (tool === 'pan') return
          setSelectedIds([n.id])
          select(n.id)
        }}
        onSelectionChange={onSelectionChange}
        onPaneClick={() => {
          setSelectedIds([])
          select(null)
        }}
        onNodeDragStart={(_, node) => {
          nodeDragActiveRef.current = true
          if (!selectedIds.includes(node.id)) {
            setSelectedIds([node.id])
            select(node.id)
          }
        }}
        onNodeDragStop={() => {
          nodeDragActiveRef.current = false
        }}
        onPaneContextMenu={onPaneContextMenu}
        onMoveEnd={(_, viewport) => setViewport(viewport)}
        onError={onReactFlowError}
        proOptions={{ hideAttribution: true }}
        defaultViewport={{ x: 220, y: 120, zoom: 0.9 }}
        minZoom={0.15}
        maxZoom={2.5}
        nodesDraggable={tool === 'select'}
        // Select tool: marquee-select on drag (Figma-style); Pan tool: drag pans the canvas.
        panOnDrag={tool === 'pan' ? [0, 1, 2] : [1, 2]}
        selectionOnDrag={tool === 'select'}
        panOnScroll
        zoomOnScroll={false}
        zoomOnPinch
        deleteKeyCode={null}
        multiSelectionKeyCode={['Meta', 'Shift']}
        onlyRenderVisibleElements
        className={tool === 'pan' ? 'cursor-grab' : ''}
      >
        <Background variant={BackgroundVariant.Dots} gap={22} size={1.1} color="rgb(var(--c-canvas-dot))" />
        <CanvasMinimap />
      </ReactFlow>

      {storeNodes.length === 0 && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <div className="rounded-2xl border border-dashed border-card-border/80 bg-editor-surface/65 px-7 py-6 text-center shadow-2xl backdrop-blur-xl">
            <div className="text-sm font-semibold text-editor-text">无限 AI 创作画布已就绪</div>
            <div className="mt-1.5 text-xs leading-relaxed text-editor-muted">
              在底部 <kbd className="rounded bg-editor-surface-2 px-1.5 py-0.5 font-mono text-[10px] text-[#f5ff8f]">⌘K</kbd> 输入想法、与右侧 AI Agent 对话，或从左侧拖入任意节点
            </div>
          </div>
        </div>
      )}

      {canvasFileDragActive && (
        <div className="pointer-events-none absolute inset-0 z-50 flex items-center justify-center bg-black/24 backdrop-blur-[1px]">
          <div className="wf-checkerboard flex h-[280px] w-[420px] max-w-[calc(100%-48px)] flex-col items-center justify-center rounded-xl border border-[#f5ff8f]/70 bg-editor-surface-2/95 text-center shadow-[0_24px_70px_-24px_rgba(0,0,0,0.85)]">
            <div className="mb-3 flex size-12 items-center justify-center rounded-full border border-white/18 bg-black/30 text-editor-text">
              <Copy className="size-5" />
            </div>
            <div className="text-sm font-medium text-editor-text">释放后创建导入素材节点</div>
            <div className="mt-1 text-xs text-editor-muted">图片、视频和普通文件会自动识别输出端口</div>
          </div>
        </div>
      )}

      <CanvasToolbar />

      <NodeQuickCreate
        ctx={quickCreate}
        onPick={onQuickCreatePick}
        onClose={() => setQuickCreate(null)}
      />
      <GlobalNodeSearch />
    </div>
   </NodeActionsContext.Provider>
  )
}

function CanvasMinimap() {
  const showMinimap = useAgentStore((s) => s.showMinimap)
  if (!showMinimap) return null
  return (
    <MiniMap
      pannable
      zoomable
      position="bottom-left"
      style={{ marginBottom: 56, marginLeft: 12, width: 180, height: 112 }}
      maskColor="rgba(9, 9, 13, 0.72)"
      nodeColor={(n) => {
        const t = String((n.data as any)?.type ?? '')
        if (t.startsWith('rust_ai_image') || t.includes('image')) return '#d97706'
        if (t.startsWith('rust_ai_video') || t.includes('video')) return '#f59e0b'
        if (t.startsWith('rust_ai_')) return '#0ea5e9'
        return '#94a3b8'
      }}
    />
  )
}

export function WorkflowCanvas() {
  return (
    <ReactFlowProvider>
      <WorkflowCanvasInner />
    </ReactFlowProvider>
  )
}
