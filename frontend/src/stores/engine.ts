import { fetchMediaTools, type Tool } from '@/api/mediaTools'
import { useAuthStore } from './auth'
import { create } from 'zustand'
import { fetchEngineModels, fetchEngineStatus, type EngineStatus } from '@/api/engine'
import { normalizeModels, type Modality, type ModelOption } from '@/lib/models'

interface EngineState {
  media: Tool[]
  defaults: Record<string, string>
  status: EngineStatus | null
  models: ModelOption[]
  loaded: boolean
  loading: boolean
  load: (force?: boolean) => Promise<void>
  byModality: (m: Modality | Modality[]) => ModelOption[]
}

let inflightLoad: Promise<void> | undefined

export const useEngineStore = create<EngineState>((set, get) => ({
  media: [],
  defaults: {},
  status: null,
  models: [],
  loaded: false,
  loading: false,

  async load(force = false) {
    if (!force && get().loaded) return
    if (inflightLoad && !force) return inflightLoad
    const token = useAuthStore.getState().token
    set({ loading: true })
    let task: Promise<void> | undefined
    task = (async () => {
      try {
        const [statusRes, modelsRes, mediaRes] = await Promise.allSettled([
          fetchEngineStatus(),
          fetchEngineModels(force),
          token ? fetchMediaTools(force) : Promise.resolve({ items: [] }),
        ])
        if (token !== useAuthStore.getState().token) return
        set((s) => ({
          media: mediaRes.status === 'fulfilled' ? mediaRes.value.items ?? [] : [],
          status: statusRes.status === 'fulfilled' ? statusRes.value : s.status,
          defaults: modelsRes.status === 'fulfilled' ? modelsRes.value.defaults ?? {} : s.defaults,
          models: modelsRes.status === 'fulfilled' ? normalizeModels(modelsRes.value.models ?? []) : s.models,
          loaded: modelsRes.status === 'fulfilled',
          loading: false,
        }))
      } finally {
        if (inflightLoad === task) inflightLoad = undefined
      }
    })()
    inflightLoad = task
    return task
  },

  byModality(m) {
    const list = Array.isArray(m) ? m : [m]
    return get().models.filter((x) => list.includes(x.modality))
  },
}))

useAuthStore.subscribe(({ token }, previous) => {
  if (token !== previous.token) {
    inflightLoad = undefined
    useEngineStore.setState({ media: [], defaults: {}, models: [], status: null, loaded: false, loading: false })
  }
})
