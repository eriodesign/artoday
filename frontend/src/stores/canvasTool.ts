import { create } from 'zustand'

export type CanvasTool = 'select' | 'pan'

interface CanvasToolState {
  tool: CanvasTool
  setTool: (t: CanvasTool) => void
}

export const useCanvasToolStore = create<CanvasToolState>((set) => ({
  tool: 'select',
  setTool(tool) { set({ tool }) },
}))
