import type { StoryShot } from '@/types/board'
import type { FlowItem } from '@/api/flows'
import { mediaKey } from './resultLocation'

export function shotDuration(shot: StoryShot) {
  return Math.min(15, Math.max(4, Math.trunc(shot.duration || 5)))
}

export function shotVersion(url: string, shot: StoryShot) {
  return JSON.stringify([mediaKey(url), shot.motion.trim(), shotDuration(shot)])
}

export function shotState(url: string, shot: StoryShot, item?: FlowItem) {
  const version = shotVersion(url, shot)
  const stale = !!shot.versionKey && shot.versionKey !== version
  const confirmed = !!shot.motion.trim() && shot.confirmedKey === version
  const clip = item?.final?.find((x) => x.kind === 'video')?.url
  const complete = item?.status === 'done' || item?.status === 'needs_review'
  const rejected = item?.review_status === 'rejected'
  const reusable = !!clip && complete && !stale && !rejected
  return { clip, stale, confirmed, reusable, rejected, retryable: item?.status === 'failed' || item?.status === 'cancelled' }
}

type ShotRun = NonNullable<StoryShot['previous']>[number]

export function switchShotRun(shot: StoryShot, next: ShotRun): StoryShot {
  const previous = (shot.previous ?? []).filter((v) => v.runId !== next.runId || v.item !== next.item)
  if (shot.runId && shot.item != null) previous.push({ runId: shot.runId, item: shot.item, versionKey: shot.versionKey })
  return { ...shot, ...next, previous, confirmedKey: undefined }
}

// Older runs restore only the script, duration and job reference. Keep history accessible when a new first frame invalidates the old output.
export function restoreShotRun(url: string, shot: StoryShot, next: ShotRun) {
  if (!next.versionKey) return
  try {
    const [src, motion, duration] = JSON.parse(next.versionKey)
    if (src !== mediaKey(url) || typeof motion !== 'string' || !Number.isInteger(duration)) return
    const restored = { ...switchShotRun(shot, next), motion, duration }
    if (shotVersion(url, restored) === next.versionKey) return restored
  } catch { return }
}
