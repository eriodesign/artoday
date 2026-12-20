import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { checkViralRun, type FlowRun } from '@/api/flows'
import { useTeam } from '@/api/work'
import { normalizeMediaUrl } from '@/lib/media'
import { viralMeasurements, viralOutputCheck } from '@/lib/viralHistory'

export function useViralOutputCheck(run: FlowRun | null) {
  const { uid, team } = useTeam()
  const recorded = useMemo(() => run && viralOutputCheck(run), [run])
  const url = run?.items?.[0]?.final?.find(v => v.kind === 'video' && v.url)?.url
  // No background checks, automatic retries or changes to a saved task.
  // The run, owner and actual file all have to match, including after a rejoin.
  const request = useQuery({
    queryKey: ['viral-output-check', uid, team, run?.id, url],
    enabled: false, retry: false, gcTime: 0,
    queryFn: async ({ signal }) => {
      if (!run || !uid || !recorded?.canCheck || !url) throw new Error('Unavailable')
      const response = await checkViralRun(run.id, signal)
      const report = viralMeasurements(response?.viral_review)
      if (!report || !response.url || normalizeMediaUrl(response.url) !== normalizeMediaUrl(url)) {
        throw new Error('Unmatched review')
      }
      return report
    },
  })
  if (!recorded) return
  const available = recorded.canCheck && !!uid
  return {
    ...recorded,
    ...(available && request.data),
    request: available && !request.data ? () => { void request.refetch() } : undefined,
    loading: request.isFetching,
    failed: request.isError,
  }
}
