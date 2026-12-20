import { create } from 'zustand'

interface SelectionState {
  selectedNodeKey: string | null
  selectedNodeKeys: string[]
  select: (nodeKey: string | null) => void
  selectMany: (nodeKeys: string[]) => void
}

function sameSelection(a: string[], b: string[]) {
  return a.length === b.length && a.every((id, i) => id === b[i])
}

export const useWorkflowSelectionStore = create<SelectionState>((set) => ({
  selectedNodeKey: null,
  selectedNodeKeys: [],
  select(nodeKey) {
    set((s) => {
      const next = nodeKey ? [nodeKey] : []
      if (s.selectedNodeKey === nodeKey && sameSelection(s.selectedNodeKeys, next)) return s
      return { selectedNodeKey: nodeKey, selectedNodeKeys: next }
    })
  },
  selectMany(nodeKeys) {
    set((s) => {
      const selectedNodeKey = nodeKeys.length === 1 ? nodeKeys[0] : null
      if (s.selectedNodeKey === selectedNodeKey && sameSelection(s.selectedNodeKeys, nodeKeys)) return s
      return { selectedNodeKey, selectedNodeKeys: nodeKeys }
    })
  },
}))
