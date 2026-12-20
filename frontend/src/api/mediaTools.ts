import { useQuery } from '@tanstack/react-query'
import { useAuthStore } from '@/stores/auth'
import http from '@/lib/http'

type UnitPrice = { resolution: string; garments: number; credits: number; usd: number }
export type Tool = { unit_prices: UnitPrice[]; id: string; name: string; available: boolean; resolution: string; options: string[] | null }
type MediaToolsPayload = { items: Tool[] | null }

const MEDIA_TOOLS_TTL_MS = 60_000
let cachedToken: string | null = null
let cachedAt = 0
let cachedData: MediaToolsPayload | undefined
let pendingReq: Promise<MediaToolsPayload> | undefined

useAuthStore.subscribe(({ token }, prev) => {
  if (token !== prev.token) {
    cachedToken = null
    cachedAt = 0
    cachedData = undefined
    pendingReq = undefined
  }
})

/** Shared in-flight + 60s TTL fetch so HomeView / useEngineStore / MediaTools never double-fetch `/api/media-tools`. */
export function fetchMediaTools(force = false): Promise<MediaToolsPayload> {
  const token = useAuthStore.getState().token
  if (!token) return Promise.resolve({ items: [] })
  if (!force && cachedToken === token && cachedData && Date.now() - cachedAt < MEDIA_TOOLS_TTL_MS) {
    return Promise.resolve(cachedData)
  }
  if (!force && pendingReq && cachedToken === token) return pendingReq
  cachedToken = token
  const task = http.get<never, MediaToolsPayload>('/media-tools').then((res) => {
    if (token === useAuthStore.getState().token) {
      cachedData = res
      cachedAt = Date.now()
    }
    return res
  }).finally(() => {
    if (pendingReq === task) pendingReq = undefined
  })
  pendingReq = task
  return task
}

export function useMediaTools() {
  const userId = useAuthStore((s) => s.user?.id)
  return useQuery({
    queryKey: ['media-tools', userId],
    queryFn: () => fetchMediaTools(),
    staleTime: MEDIA_TOOLS_TTL_MS,
    refetchOnWindowFocus: false,
  })
}
