import { create } from 'zustand'
import { persist } from 'zustand/middleware'

export interface CanvasPrefs {
  background: 'dots' | 'plain' | 'grid'
  snap: boolean
  zoomOnScroll: boolean
  zoomAtCursor: boolean
  showLabels: boolean
  assistant: boolean
  mcpCursor: boolean
  opening: 'resume' | 'fit' | 'actual'
}

export const canvasDefaults: CanvasPrefs = {
  background: 'dots',
  snap: true,
  zoomOnScroll: false,
  zoomAtCursor: true,
  showLabels: true,
  assistant: true,
  mcpCursor: true,
  opening: 'fit',
}

export const useCanvasPrefs = create<CanvasPrefs>()(persist(() => canvasDefaults, { name: 'artoday.canvas.prefs' }))
