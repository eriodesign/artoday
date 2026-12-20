import { create } from 'zustand'

export type LeftPanel = 'search' | 'text_models' | 'image_models' | 'video_models' | 'history' | 'assets' | 'brand' | 'settings'

interface LeftPanelState {
  panel: LeftPanel | null
  toggle: (p: LeftPanel) => void
  open: (p: LeftPanel) => void
  close: () => void
}

export const useLeftPanelStore = create<LeftPanelState>((set, get) => ({
  panel: 'search',
  toggle(p) {
    set({ panel: get().panel === p ? null : p })
  },
  open(p) { set({ panel: p }) },
  close() { set({ panel: null }) },
}))
