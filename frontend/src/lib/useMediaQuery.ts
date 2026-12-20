import { useMemo, useSyncExternalStore } from 'react'

export function useMediaQuery(query: string) {
  const media = useMemo(() => {
    const list = window.matchMedia(query)
    return {
      subscribe(listener: () => void) {
        list.addEventListener('change', listener)
        return () => list.removeEventListener('change', listener)
      },
      matches: () => list.matches,
    }
  }, [query])
  return useSyncExternalStore(media.subscribe, media.matches)
}
