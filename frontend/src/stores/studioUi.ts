import { create } from 'zustand'
import type { LinkImport } from '@/lib/boardUpload'
import type { FlowValue } from '@/api/flows'
import type { ViralVideoRef } from '@/lib/viralVideo'

/** 首页「智能开始」带到模板表单的预填：素材按插槽、参数按节点 */
export interface PendingForm {
  recipeId: string
  canvasProjectId?: string
  values: Record<string, FlowValue[]>
  overrides: Record<string, Record<string, any>>
  talentId?: string
  /** The first reference carries timing and provenance beyond FlowValue. */
  viralVideo?: ViralVideoRef
  /** 从哪来：首页 / 示例 / 上一次运行（表单顶部的提示用） */
  from?: string
}

export type BoardTool = 'select' | 'hand'

interface StudioUiState {
  tool: BoardTool
  showMinimap: boolean
  /** ⌘K / 「/」：按名字或编号跳到画布元素 */
  jumpOpen: boolean
  setJumpOpen: (open: boolean) => void
  panelOpen: boolean
  previewId: string | null
  layerIds: string[] | null
  markId: string | null
  adjustId: string | null
  compareId: string | null
  engineDialogOpen: boolean
  composerFocusNonce: number
  dragging: boolean
  setDragging: (v: boolean) => void
  /** 画布元素正被拖到对话输入框上方 */
  chatDropHover: boolean
  setChatDropHover: (v: boolean) => void
  /** 只切换连线，不改变图层可见性或视口。 */
  showRelations: boolean
  setShowRelations: (v: boolean) => void
  /** 右侧面板：对话 / 参数（检查器） */
  panelTab: 'chat' | 'inspect'
  setPanelTab: (tab: 'chat' | 'inspect') => void
  /** 打开某一步的参数（检查器里显示这个 AI 节点） */
  inspect: (opId: string) => void
  inspectOpId: string | null
  /** 左侧图层面板（图层列表 + 选中元素属性） */
  showLayers: boolean
  toggleLayers: () => void
  /** 正在画布上直接编辑文字的元素 */
  editingTextId: string | null
  setEditingText: (id: string | null) => void
  /** 正在改名的节点（放在 store 里：节点重渲染 / 重新挂载时不丢编辑状态） */
  renamingOp: string | null
  /** 首页「从模板开始」：新项目打开后自动套用的模板 id */
  marketDialog: { id: string; inputs: string[] } | null
  pendingRecipe: string | null
  setPendingRecipe: (id: string | null) => void
  /** 收藏夹导入：/import 页导入完成后跳到画布，画布加载好再把图放上去 */
  pendingImport: LinkImport | null
  setPendingImport: (res: LinkImport | null) => void
  /** 首页「智能开始」选中 / 识别到的模特：画布打开后放上关键视图并在指令里引用 */
  pendingTalentIds: string[]
  setPendingTalentIds: (ids: string[]) => void
  /** 多模型对比弹窗对应的节点（CLAUDE.md §35 T5） */
  modelCompareOp: string | null
  setModelCompareOp: (id: string | null) => void
  /** 首页「智能开始」→ 模板表单的预填 */
  pendingForm: PendingForm | null
  setPendingForm: (f: PendingForm | null) => void
  setRenamingOp: (id: string | null) => void
  setTool: (t: BoardTool) => void
  toggleMinimap: () => void
  setPanelOpen: (open: boolean) => void
  openPreview: (id: string | null) => void
  openMark: (id: string | null) => void
  openCompare: (id: string | null) => void
  setEngineDialogOpen: (open: boolean) => void
  focusComposer: () => void
}

export const useStudioUi = create<StudioUiState>((set) => ({
  tool: 'select',
  showMinimap: true,
  jumpOpen: false,
  setJumpOpen: (jumpOpen) => set({ jumpOpen }),
  panelOpen: true,
  previewId: null,
  layerIds: null,
  markId: null,
  adjustId: null,
  compareId: null,
  engineDialogOpen: false,
  composerFocusNonce: 0,
  dragging: false,
  setDragging: (dragging) => set({ dragging }),
  chatDropHover: false,
  showRelations: true,
  setShowRelations: (showRelations) => set({ showRelations }),
  panelTab: 'chat',
  setPanelTab: (panelTab) => set({ panelTab, panelOpen: true }),
  inspectOpId: null,
  inspect: (inspectOpId) => set({ inspectOpId, panelTab: 'inspect', panelOpen: true }),
  showLayers: false,
  toggleLayers: () => set((s) => ({ showLayers: !s.showLayers })),
  editingTextId: null,
  setEditingText: (editingTextId) => set({ editingTextId }),
  renamingOp: null,
  marketDialog: null,
  pendingRecipe: null,
  setPendingRecipe: (pendingRecipe) => set({ pendingRecipe }),
  pendingImport: null,
  setPendingImport: (pendingImport) => set({ pendingImport }),
  pendingTalentIds: [],
  setPendingTalentIds: (pendingTalentIds) => set({ pendingTalentIds }),
  pendingForm: null,
  modelCompareOp: null,
  setModelCompareOp: (modelCompareOp) => set({ modelCompareOp }),
  setPendingForm: (pendingForm) => set({ pendingForm }),
  setRenamingOp: (renamingOp) => set({ renamingOp }),
  setChatDropHover: (chatDropHover) => set((s) => (s.chatDropHover === chatDropHover ? s : { chatDropHover })),
  setTool: (tool) => set({ tool }),
  toggleMinimap: () => set((s) => ({ showMinimap: !s.showMinimap })),
  setPanelOpen: (panelOpen) => set({ panelOpen }),
  openPreview: (previewId) => set({ previewId }),
  openMark: (markId) => set({ markId }),
  openCompare: (compareId) => set({ compareId }),
  setEngineDialogOpen: (engineDialogOpen) => set({ engineDialogOpen }),
  focusComposer: () => set((s) => ({ composerFocusNonce: s.composerFocusNonce + 1, panelOpen: true })),
}))
