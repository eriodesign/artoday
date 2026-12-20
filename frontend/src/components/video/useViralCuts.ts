import type { ImportEvent } from '@/lib/videoImportProgress'
import { useEffect, useMemo, useState } from 'react'
import { analyzeVideo, type RevealCue, type ShotReport } from '@/api/videoAnalysis'
import { measuredViralShots } from '@/lib/viralDirection'
import { useAuthStore } from '@/stores/auth'
import { useWorkspace } from '@/stores/workspacePrefs'
import type { ViralVideoRef } from '@/lib/viralVideo'

type Cut = ShotReport & { camera_hint?: string }
const noCuts: Cut[] = []
type Measured = { key: string; cuts: Cut[]; seconds?: number; fps?: number; reveal?: RevealCue }
const reports = new Map<string, { measured: Measured; expires: number }>()
useAuthStore.subscribe((state, prev) => {
  if (state.user?.id !== prev.user?.id || !state.token) reports.clear()
})

// Keep measured timestamps independent of the output model and the editor.
// A late response for an earlier upload/trim cannot populate the current clip.
export function useViralCuts(clip: ViralVideoRef | null, duration: number, includeMotion = true, preferSource = false, openingLimit?: number) {
  const url = clip?.url
  const assetId = clip?.assetId
  const [attempt, setAttempt] = useState(0)
  const [progress, setProgress] = useState<{ key: string; event: ImportEvent }>()
  const [result, setResult] = useState<Measured>()
  const user = useAuthStore(state => state.user?.id)
  const workspace = useWorkspace()?.id
  const key = JSON.stringify([user, workspace, url, assetId, includeMotion])

  useEffect(() => {
    if (!url) {
      setResult(undefined)
      return
    }
    const cached = reports.get(key)
    if (user && cached && cached.expires > Date.now()) {
      setResult(cached.measured)
      return
    }
    reports.delete(key)
    setProgress(undefined)
    const controller = new AbortController()
    const { signal } = controller
    const run = async () => {
      try {
        const analysis = await analyzeVideo({
          ...(assetId ? { asset_id: assetId } : { video_url: url }),
          include_motion: includeMotion, max_motion_shots: 10, include_palette: false, include_performance: includeMotion,
        }, signal, event => {
          if (!signal.aborted) setProgress({ key, event })
        })
        if (signal.aborted) return
        const cuts = analysis.shots.map((shot, i) => ({
          ...shot, camera_hint: analysis.remake_blueprint?.shots?.[i]?.camera_hint,
        })).filter(s => Number.isFinite(s.start) && s.start >= 0 && Number.isFinite(s.end) && s.end > s.start)
        const end = cuts.reduce((last, shot) => Math.max(last, shot.end), 0)
        // A truncated decode (including the frame limit) must not stretch
        // just the opening part of the reference over the entire output.
        const seconds = analysis.video?.duration || end
        const measured: Measured = { key, seconds, fps: analysis.video?.fps, cuts: end + 0.5 < seconds ? [] : cuts, reveal: analysis.reveal }
        if (user && measured.cuts.length && user === useAuthStore.getState().user?.id) {
          if (reports.size >= 12) reports.delete(reports.keys().next().value!)
          reports.set(key, { measured, expires: Date.now() + 600_000 })
        }
        setResult(measured)
      } catch {
        if (!signal.aborted) setResult({ key, cuts: [] })
      }
    }
    void run()
    return () => controller.abort()
  }, [key, url, assetId, includeMotion, user, attempt])

  const current = result?.key === key ? result : undefined
  const followSource = preferSource && (current?.seconds || clip?.duration || 0) <= 120
  const cuts = useMemo(() => {
    if (!current) return noCuts
    if (followSource || !openingLimit || (current.seconds ?? 0) <= openingLimit) return current.cuts
    return current.cuts.filter(c => c.start < openingLimit).map(c => c.end > openingLimit ? { ...c, end: openingLimit } : c)
  }, [current, followSource, openingLimit])
  const shots = useMemo(() => measuredViralShots(cuts,
    followSource ? current?.seconds ?? 0 : duration, followSource), [current, cuts, duration, followSource])
  return {
    followSource,
    loading: !!url && !current,
    progress: !current && progress?.key === key ? progress.event : undefined,
    seconds: current?.seconds,
    fps: current?.fps,
    reveal: current?.reveal,
    cuts,
    shots,
    retry: () => {
      reports.delete(key)
      setResult(undefined)
      setAttempt(n => n + 1)
    },
  }
}

export type ViralCutPlan = ReturnType<typeof useViralCuts>
