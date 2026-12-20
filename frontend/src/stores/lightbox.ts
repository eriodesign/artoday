import { create } from 'zustand'

export interface LightboxMedia {
  kind: 'image' | 'video'
  url: string
  sourceUrl?: string // Enables interactive Before/After comparison slider!
  nodeKey?: string
  title?: string
  prompt?: string
  model?: string
  aspectRatio?: string
  resolution?: string
}

interface LightboxState {
  media: LightboxMedia | null
  open: (media: LightboxMedia) => void
  close: () => void
}

export const useLightboxStore = create<LightboxState>((set) => ({
  media: null,
  open: (media) => set({ media }),
  close: () => set({ media: null }),
}))
