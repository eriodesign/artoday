import { create } from 'zustand'
import type { LinkImport } from '@/lib/boardUpload'
import type { FlowValue } from '@/api/flows'
import type { ViralVideoRef } from '@/lib/viralVideo'

/** Prefill template inputs by slot and parameters by node from the home composer. */
export interface PendingForm {
  recipeId: string
  canvasProjectId?: string
  values: Record<string, FlowValue[]>
  overrides: Record<string, Record<string, any>>
  talentId?: string
  /** The first reference carries timing and provenance beyond FlowValue. */
  viralVideo?: ViralVideoRef
  /** Indicate whether the form came from home, an example or the previous run. */
  from?: string
}

export type BoardTool = 'select' | 'hand'

interface StudioUiState {
  tool: BoardTool
  showMinimap: boolean
  /** Use Command-K or slash to locate canvas elements by name or number. */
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
  /** A canvas element is being dragged over the composer. */
  chatDropHover: boolean
  setChatDropHover: (v: boolean) => void
  /** Toggle connections without changing layer visibility or the viewport. */
  showRelations: boolean
  setShowRelations: (v: boolean) => void
  /** Right sidebar for chat and parameter inspection. */
  panelTab: 'chat' | 'inspect'
  setPanelTab: (tab: 'chat' | 'inspect') => void
  /** Inspect the AI node for a particular step. */
  inspect: (opId: string) => void
  inspectOpId: string | null
  /** Left sidebar with layers and selected element properties. */
  showLayers: boolean
  toggleLayers: () => void
  /** Element being edited as text directly on the canvas. */
  editingTextId: string | null
  setEditingText: (id: string | null) => void
  /** Keep the node being renamed in the store so editing survives rerenders and remounts. */
  renamingOp: string | null
  /** Recipe ID to apply automatically when a new project opens from home. */
  marketDialog: { id: string; inputs: string[] } | null
  pendingRecipe: string | null
  setPendingRecipe: (id: string | null) => void
  /** After a bookmarklet import, wait for the destination canvas to load before placing the images. */
  pendingImport: LinkImport | null
  setPendingImport: (res: LinkImport | null) => void
  /**
   * Place the selected or recognized person's key views on the canvas and reference them in the initial
   * instruction.
   */
  pendingTalentIds: string[]
  setPendingTalentIds: (ids: string[]) => void
  /** Node associated with the model comparison dialog. */
  modelCompareOp: string | null
  setModelCompareOp: (id: string | null) => void
  /** Template form prefill from the home composer. */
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
