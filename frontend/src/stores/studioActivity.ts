import { create } from 'zustand'

interface StudioActivityState {
  busy: boolean
}

/**
 * Lightweight mirror of Studio streaming / tool-running activity so root-level
 * chrome (GlobalBot) never statically pulls in `stores/studio.ts` or board schemas.
 */
export const useStudioActivity = create<StudioActivityState>(() => ({ busy: false }))

export function setStudioBusy(busy: boolean) {
  if (useStudioActivity.getState().busy !== busy) {
    useStudioActivity.setState({ busy })
  }
}
