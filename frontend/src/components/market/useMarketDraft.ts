import { useLayoutEffect, useRef, useState } from 'react'
import { writeMarketDraft, type MarketState } from '@/lib/marketSession'

// Use a short debounce for typing, but flush the last edit on navigation or refresh.
export function useMarketDraft(key: string, start: MarketState, seed: MarketState, state: MarketState, restored: boolean, imported = false) {
  const [status, change] = useState(restored ? '已恢复草稿' : '')
  const pending = useRef<MarketState | null>(null)
  const { f, assets } = state
  useLayoutEffect(() => {
    if (key && imported) change(writeMarketDraft(key, seed) ? '本页签已暂存' : '草稿未暂存')
    const flush = () => {
      if (pending.current) writeMarketDraft(key, pending.current)
      pending.current = null
    }
    window.addEventListener('pagehide', flush)
    return () => {
      window.removeEventListener('pagehide', flush)
      flush()
    }
  }, [key, imported, seed])
  useLayoutEffect(() => {
    if (!key || f.confirmed || (seed.f === f && seed.assets === assets) || (start.f === f && start.assets === assets)) return
    pending.current = { f, assets }
    const timer = window.setTimeout(() => {
      if (!pending.current) return
      change(writeMarketDraft(key, pending.current) ? '本页签已暂存' : '草稿未暂存')
      pending.current = null
    }, 350)
    return () => window.clearTimeout(timer)
  }, [key, start, seed, f, assets])
  const clear = () => {
    pending.current = null
    writeMarketDraft(key, null)
    change('')
  }
  return { status, clear }
}
