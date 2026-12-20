import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { reviewBase, type ReviewClip } from './modelReviewData'

export type Pair = [ReviewClip, ReviewClip]

// A and B share one timeline. Changing a take preserves the playhead, speed and audible side.
export function useReviewPlayback(pair: Pair, duration: number, fps: number, cuts: number[]) {
  const left = useRef<HTMLVideoElement>(null)
  const right = useRef<HTMLVideoElement>(null)
  const position = useRef(0)
  const [time, setTime] = useState(0)
  const [sound, setSound] = useState(1)
  const [speed, setSpeed] = useState(1)
  const [playing, setPlaying] = useState(false)
  const [loop, setLoop] = useState(false)
  const [loading, setLoading] = useState(true)
  const [slow, setSlow] = useState(false)
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const shotAt = useCallback((seconds: number) =>
    cuts.findLastIndex(start => start <= seconds + 0.001), [cuts])

  const seek = useCallback((target: number) => {
    const seconds = Math.max(0, Math.min(duration, target))
    position.current = seconds
    setTime(seconds)
    for (const video of [left.current, right.current]) {
      if (video && video.readyState >= 1) video.currentTime = seconds
    }
  }, [duration])

  const toggle = useCallback(() => {
    if (failed) return
    if (position.current >= duration - 0.005) seek(0)
    setPlaying(on => !on)
  }, [duration, failed, seek])

  const step = useCallback((dir: number) => {
    setPlaying(false)
    seek(Math.min(Math.round(position.current * fps) + dir, Math.round(duration * fps) - 1) / fps)
  }, [fps, duration, seek])

  useLayoutEffect(() => {
    const videos = [left.current!, right.current!]
    setFailed(false)
    setSlow(false)
    const fail = () => {
      setPlaying(false)
      setFailed(true)
      setLoading(false)
    }
    const check = () => {
      if (videos.some(v => v.error)) return fail()
      setLoading(videos.some(v => v.readyState < 3))
    }
    const restore = (event: Event) => {
      const video = event.currentTarget as HTMLVideoElement
      if (position.current > 0) video.currentTime = position.current
      check()
    }
    videos.forEach((v, i) => {
      v.addEventListener('loadedmetadata', restore)
      v.addEventListener('canplay', check)
      v.addEventListener('seeked', check)
      v.addEventListener('waiting', check)
      v.addEventListener('error', check)
      const url = reviewBase + pair[i].file
      if (v.src !== url) v.src = url
      else if (v.error || (attempt && v.readyState < 3)) v.load()
    })
    check()
    return () => {
      for (const v of videos) {
        v.removeEventListener('loadedmetadata', restore)
        v.removeEventListener('canplay', check)
        v.removeEventListener('seeked', check)
        v.removeEventListener('waiting', check)
        v.removeEventListener('error', check)
        v.pause()
      }
    }
  }, [pair, attempt])

  useEffect(() => {
    if (!loading || failed) return
    // A slow range request can still complete. Never leave a recovered player disabled.
    setSlow(false)
    const timer = window.setTimeout(() => setSlow(true), 8000)
    return () => clearTimeout(timer)
  }, [loading, failed, pair, attempt])

  useLayoutEffect(() => {
    const videos = [left.current!, right.current!]
    videos[1 - sound].muted = true
    videos[sound].muted = false
    for (const v of videos) v.playbackRate = speed
  }, [sound, speed, pair, loading])

  useEffect(() => {
    // Hold both tracks during a network stall so a slower stream cannot miss a line.
    if (!playing || loading || failed) return
    const videos = [left.current!, right.current!]
    let active = true
    let frame = 0
    const tick = () => {
      if (!active) return
      const master = videos[0].muted ? videos[1] : videos[0]
      const follower = videos[0].muted ? videos[0] : videos[1]
      const end = videos.some(v => v.ended)
      if (!master.seeking && !follower.seeking) {
        const shot = shotAt(position.current)
        if (loop && (end || master.currentTime >= (cuts[shot + 1] ?? duration) - 0.004)) {
          seek(cuts[shot])
          if (end) start()
        } else if (end || master.currentTime >= duration) {
          setPlaying(false)
          seek(duration)
          return
        } else {
          const now = master.currentTime
          if (Math.abs(follower.currentTime - now) > 0.055) follower.currentTime = now
          if (Math.abs(position.current - now) >= 1 / 60) {
            position.current = now
            setTime(now)
          }
        }
      }
      frame = requestAnimationFrame(tick)
    }
    const start = () => {
      void Promise.all(videos.map(v => v.play())).catch(() => {
        if (active) { setPlaying(false); setFailed(true) }
      })
    }
    start()
    frame = requestAnimationFrame(tick)
    return () => {
      active = false
      cancelAnimationFrame(frame)
      videos.forEach(v => v.pause())
    }
  }, [playing, loading, failed, pair, loop, seek, cuts, duration, shotAt])

  useEffect(() => {
    const hide = () => { if (document.hidden) setPlaying(false) }
    const shortcut = (e: KeyboardEvent) => {
      if (e.altKey || e.ctrlKey || e.metaKey || e.defaultPrevented || e.isComposing) return
      if ((e.target as HTMLElement).closest('input,textarea,select,[contenteditable],[role=dialog]')) return
      if (document.querySelector('[role=dialog]')) return
      switch (e.key.toLowerCase()) {
        case ' ': if ((e.target as HTMLElement).closest('a,button,summary')) return
          toggle()
          break
        case 'arrowleft': step(-1); break
        case 'arrowright': step(1); break
        case 'a': setSound(0); break
        case 'b': setSound(1); break
        default: return
      }
      e.preventDefault()
    }
    document.addEventListener('visibilitychange', hide)
    document.addEventListener('keydown', shortcut)
    return () => {
      document.removeEventListener('visibilitychange', hide)
      document.removeEventListener('keydown', shortcut)
    }
  }, [toggle, step])

  const toggleLoop = () => {
    if (!loop) {
      seek(cuts[shotAt(position.current)])
      setPlaying(true)
    }
    setLoop(!loop)
  }
  return {
    refs: [left, right], time, seek, step, playing, toggle, loop, toggleLoop, shot: shotAt(time),
    sound, setSound, speed, setSpeed, failed, loading, slow, retry: () => setAttempt(n => n + 1),
  }
}
