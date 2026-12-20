import { create } from 'zustand'
import * as talentsApi from '@/api/talents'
import type { Talent } from '@/api/talents'
import { useAuthStore } from './auth'

/** Cache the talent list for app forms, canvas nodes and inline mentions. */
interface TalentsState {
  list: Talent[]
  loaded: boolean
  loading: boolean
  load: (force?: boolean) => Promise<Talent[]>
  upsert: (t: Talent) => void
  remove: (id: string) => void
}

let pendingList: Promise<Talent[]> | undefined
let pendingToken: string | null = null

export const useTalentStore = create<TalentsState>((set, get) => ({
  list: [],
  loaded: false,
  loading: false,
  async load(force) {
    const token = useAuthStore.getState().token
    if (pendingList && !force && pendingToken === token) return pendingList
    if (get().loaded && !force) return get().list
    pendingToken = token
    const task = talentsApi.listTalents()
    pendingList = task
    set({ loading: true })
    try {
      const list = await task
      if (token !== useAuthStore.getState().token) return []
      set({ list, loaded: true })
      return list
    } finally {
      if (pendingList === task) pendingList = undefined
      set({ loading: false })
    }
  },
  upsert(t) {
    set((s) => ({ list: s.list.some((x) => x.id === t.id) ? s.list.map((x) => (x.id === t.id ? { ...x, ...t } : x)) : [t, ...s.list] }))
  },
  remove(id) {
    set((s) => ({ list: s.list.filter((x) => x.id !== id) }))
  },
}))

useAuthStore.subscribe(({ token }, previous) => {
  if (token !== previous.token) {
    pendingList = undefined
    pendingToken = null
    useTalentStore.setState({ list: [], loaded: false, loading: false })
  }
})

/** Generation requires active, unarchived talent with valid consent. */
export const isUsableTalent = (t: Talent) => (t.status === 'active' || t.status === 'draft') && t.consent_state !== 'expired'

/** Number of approved standard views in the identity pack. */
export function viewCount(t: Talent): number {
  return talentsApi.PACK_VIEWS.filter((v) => t.views?.[v]).length
}
