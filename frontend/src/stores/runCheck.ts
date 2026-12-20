import { create } from 'zustand'
import type { ModelIssue, RunOverrides } from '@/lib/runModels'
import type { OpElement } from '@/types/board'

interface Check {
  ops: OpElement[]
  issues: ModelIssue[]
  finish: (overrides?: RunOverrides) => void
}
export const useRunCheck = create<{ check: Check | null }>(() => ({ check: null }))

export function confirmModels(ops: OpElement[], issues: ModelIssue[]) {
  return new Promise<RunOverrides | undefined>((resolve) => {
    // One open confirmation belongs to exactly one run.
    if (useRunCheck.getState().check) return resolve(undefined)
    const finish = (patch?: RunOverrides) => {
      if (useRunCheck.getState().check?.finish !== finish) return
      useRunCheck.setState({ check: null })
      resolve(patch)
    }
    useRunCheck.setState({ check: { ops, issues, finish } })
  })
}
