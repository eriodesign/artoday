import { useSearchParams } from 'react-router-dom'

export function useMarketQuery() {
  const [params, setParams] = useSearchParams()
  const change = (patch: Record<string, string>) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev)
        for (const [key, value] of Object.entries(patch)) {
          if (value) next.set(key, value)
          else next.delete(key)
        }
        return next
      },
      { replace: true },
    )
  return { params, change, q: params.get('q') ?? '' }
}
