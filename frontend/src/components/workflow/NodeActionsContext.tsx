import { createContext, useContext } from 'react'

export interface NodeActions {
  duplicate: (nodeKey: string) => void
  delete: (nodeKey: string) => void
}

export const NodeActionsContext = createContext<NodeActions | null>(null)

export function useNodeActions(): NodeActions {
  const ctx = useContext(NodeActionsContext)
  if (!ctx) throw new Error('useNodeActions 必须在 WorkflowCanvas 内使用')
  return ctx
}
