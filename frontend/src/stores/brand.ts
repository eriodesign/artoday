import { create } from 'zustand'
import { createBrandKit, deleteBrandKit, listBrandKits, updateBrandKit, type BrandKit, type BrandPresetValues } from '@/api/brandKits'
import { toast } from '@/lib/toast'
import { useAuthStore } from './auth'

/**
 * Store brand preferences in ai_brand_kits.metadata_json. Prefill destination, language, typography,
 * resolution and talent in forms and use the selected tone for planning. Users can override or disable
 * the default preset.
 */
interface BrandState {
  presets: BrandKit[]
  loaded: boolean
  load: (force?: boolean) => Promise<void>
  save: (id: string | null, name: string, values: BrandPresetValues) => Promise<BrandKit | null>
  remove: (id: string) => Promise<void>
}

let brandPending: Promise<void> | undefined

export const useBrandStore = create<BrandState>((set, get) => ({
  presets: [],
  loaded: false,

  async load(force = false) {
    if (!force && get().loaded) return
    if (brandPending && !force) return brandPending
    const token = useAuthStore.getState().token
    let task: Promise<void> | undefined
    task = (async () => {
      try {
        const list = await listBrandKits()
        if (token !== useAuthStore.getState().token) return
        set({ presets: (list ?? []).map((k) => ({ ...k, metadata_json: k.metadata_json ?? {} })), loaded: true })
      } catch {
        if (token === useAuthStore.getState().token) set({ loaded: true })
      } finally {
        if (brandPending === task) brandPending = undefined
      }
    })()
    brandPending = task
    return task
  },

  async save(id, name, values) {
    try {
      // Only one default is allowed.
      if (values.is_default) {
        for (const p of get().presets) {
          if (p.id !== id && p.metadata_json?.is_default) await updateBrandKit(p.id, p.name, { ...p.metadata_json, is_default: false })
        }
      }
      const res = id ? await updateBrandKit(id, name, values) : await createBrandKit(name, values)
      await get().load(true)
      toast.success(id ? '品牌预设已保存' : `已新建品牌预设「${name}」`)
      return res
    } catch {
      toast.error('保存品牌预设失败')
      return null
    }
  },

  async remove(id) {
    try {
      await deleteBrandKit(id)
      set({ presets: get().presets.filter((p) => p.id !== id) })
    } catch {
      toast.error('删除失败')
    }
  },
}))

useAuthStore.subscribe(({ token }, previous) => {
  if (token !== previous.token) {
    brandPending = undefined
    useBrandStore.setState({ presets: [], loaded: false })
  }
})

/** Use the marked default or the only available preset. */
export const defaultPreset = (presets: BrandKit[]) =>
  presets.find((p) => p.metadata_json?.is_default) ?? (presets.length === 1 ? presets[0] : undefined)
