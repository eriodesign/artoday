import { create } from 'zustand'

export const useWorkingCount = create<number>(() => 0)

export function beginWorking() {
  useWorkingCount.setState((n) => n + 1)
  let pending = true
  return () => {
    if (!pending) return
    pending = false
    useWorkingCount.setState((n) => n - 1)
  }
}

export async function withWorking<T>(run: () => Promise<T>): Promise<T> {
  const finish = beginWorking()
  try {
    return await run()
  } finally {
    finish()
  }
}
