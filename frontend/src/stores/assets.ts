import { create } from 'zustand'
import type { LocalFileRecord } from '@/lib/localFiles'
import { useAuthStore } from './auth'

interface AssetState {
  records: LocalFileRecord[]
  addRecords: (records: LocalFileRecord[]) => void
  removeRecord: (url: string) => void
  clear: () => void
}

function sameAsset(a: LocalFileRecord, b: LocalFileRecord) {
  return a.url === b.url || (
    a.name === b.name &&
    a.size === b.size &&
    a.lastModified === b.lastModified
  )
}

export const useAssetStore = create<AssetState>((set) => ({
  records: [],
  addRecords(records) {
    if (!records.length) return
    set((state) => {
      const next = [...state.records]
      for (const record of records) {
        if (!next.some((item) => sameAsset(item, record))) next.unshift(record)
      }
      return { records: next }
    })
  },
  removeRecord(url) {
    set((state) => ({ records: state.records.filter((record) => record.url !== url) }))
  },
  clear() {
    set({ records: [] })
  },
}))

useAuthStore.subscribe(({ token }, previous) => {
  if (token !== previous.token) useAssetStore.setState({ records: [] })
})
