// The playback clock maps time between the two edits. This transport only
// manages readiness. Keep the user's play intent while either decoder waits.
export type MediaSide = 'source' | 'output'
export type MediaPhase = 'loading' | 'seeking' | 'waiting' | 'ready' | 'error'
export type PairState = { source: MediaPhase; output: MediaPhase; playing: boolean }

// A range seek may buffer disjoint intervals. The end of the last range
// alone would report 100% even when only the last few frames are present.
export function bufferedPercent(video: HTMLVideoElement) {
  const { duration, buffered } = video
  if (!Number.isFinite(duration) || duration <= 0 || !buffered.length) return null
  let seconds = 0
  for (let i = 0; i < buffered.length; i++) {
    seconds += Math.max(0, Math.min(buffered.end(i), duration) - buffered.start(i))
  }
  return Math.min(100, Math.floor(seconds * 100 / duration))
}

export type PreviewStage = 'loading' | 'retrying' | 'ready' | 'error' | 'timeout'
type Recover = (signal: AbortSignal, progress: (percent: number) => void) => Promise<Blob>

// A pending media request can stall without firing "error". Watch time since
// the last bytes, not time since navigation. Keep the original request alive
// while the server checks for a local copy, so a late first frame can win.
export function watchFirstFrame(video: HTMLVideoElement,
  report: (stage: PreviewStage, percent?: number) => void, recover?: Recover) {
  let retried = false
  let shown = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let pending: AbortController | undefined
  let objectUrl: string | undefined
  let stage: PreviewStage = 'loading'

  function setStage(next: PreviewStage, percent?: number) {
    stage = next
    report(stage, percent)
  }
  function clear() {
    clearTimeout(timer)
    pending?.abort()
    pending = undefined
  }
  function arm() {
    clearTimeout(timer)
    timer = setTimeout(() => {
      if (video.readyState >= 2 && !video.error && !video.seeking) return ready()
      if (retried) return setStage('timeout')
      retry()
    }, retried ? 10000 : recover ? 3000 : 5000)
  }
  function start() {
    clear()
    shown = false
    setStage('loading')
    arm()
  }
  function ready() {
    if (video.readyState < 2 || video.error || video.seeking || (shown && stage === 'ready')) return
    clear()
    shown = true
    setStage('ready')
  }
  function progress() {
    if (stage === 'loading') arm()
  }
  function waiting() {
    if (!shown || stage !== 'ready' || video.seeking) return
    // A seek or a short buffer pause must not invalidate the timeline.
    clearTimeout(timer)
    timer = setTimeout(() => {
      if (video.readyState >= 3 || video.seeking || video.error) return
      if (!retried && recover) retry()
      else setStage('timeout')
    }, 5000)
  }
  function retry(delay = 0) {
    clear()
    retried = true
    setStage('retrying')
    timer = setTimeout(async () => {
      if (recover) {
        const controller = new AbortController()
        pending = controller
        const { signal } = controller
        try {
          const blob = await recover(signal, pct => {
            if (!signal.aborted) setStage('retrying', pct)
          })
          if (signal.aborted) return
          objectUrl = URL.createObjectURL(blob)
          video.src = objectUrl
          return
        } catch {
          if (signal.aborted) return
          // Cache expired or unavailable. Do not discard a partially played clip.
          if (shown) return setStage('timeout')
        }
      }
      video.load()
    }, delay)
  }
  function fail() {
    if (stage === 'retrying' && !objectUrl) return
    clear()
    const code = video.error?.code
    if (!shown && !retried && (code === 2 || code === 4)) retry(1800)
    else setStage('error')
  }
  const listeners = { loadstart: start, error: fail, loadeddata: ready, canplay: ready,
    seeked: ready, playing: ready, waiting, progress, loadedmetadata: progress }
  for (const [name, fn] of Object.entries(listeners)) video.addEventListener(name, fn)
  if (video.error) fail()
  else if (video.readyState >= 2 && !video.seeking) ready()
  else start()
  return () => {
    clear()
    for (const [name, fn] of Object.entries(listeners)) video.removeEventListener(name, fn)
    if (objectUrl) URL.revokeObjectURL(objectUrl)
  }
}

export function watchMediaPair(source: HTMLVideoElement | null, output: HTMLVideoElement | null,
  update: (state: PairState) => void) {
  const media = { source, output }
  const sides: MediaSide[] = ['source', 'output']
  const players = sides.filter(side => media[side])
  const events = ['loadstart', 'emptied', 'loadedmetadata', 'loadeddata', 'seeking', 'seeked', 'waiting', 'canplay', 'playing', 'pause', 'error']
  const state: PairState = { source: 'ready', output: 'ready', playing: false }
  const held = new Set<HTMLVideoElement>()
  let generation = 0

  function pauseAll(hold = false) {
    generation++
    for (const side of players) {
      const video = media[side]!
      if (video.paused) continue
      if (hold) held.add(video)
      video.pause()
    }
  }

  function pause() {
    pauseAll()
    if (state.playing) {
      state.playing = false
      update({ ...state })
    }
  }

  function resume() {
    if (!state.playing) return
    const usable = players.filter(side => state[side] !== 'error')
    if (!usable.length) return pause()
    if (usable.some(side => state[side] !== 'ready' || media[side]!.seeking)) {
      // Keeping the other side playing here would skip the buffered scene
      // and play audio against the wrong frame. preload=auto continues loading.
      pauseAll(true)
      return
    }
    const attempt = generation
    for (const side of usable) {
      const video = media[side]!
      if (!video.paused) continue
      void video.play().catch(() => {
        // pause(), a different clip or a seek invalidates an old play promise.
        if (attempt !== generation) return
        state[side] = 'error'
        pause()
      })
    }
  }

  function read(side: MediaSide, event?: string): MediaPhase {
    const video = media[side]!
    if (video.error || event === 'error') return 'error'
    if (event === 'emptied' || event === 'loadstart') return 'loading'
    if (video.seeking || event === 'seeking') return 'seeking'
    if (event === 'waiting') return 'waiting'
    if (video.readyState < 2) return video.readyState ? 'waiting' : 'loading'
    return 'ready'
  }

  function change(event: Event) {
    const video = event.currentTarget as HTMLVideoElement
    if (event.type === 'pause') {
      if (!held.delete(video) && video.paused && state.playing) pause()
      return
    }
    const side = video === source ? 'source' : 'output'
    const next = read(side, event.type)
    if (state[side] === next) return
    state[side] = next
    if (next === 'error' && state.playing) return pause()
    update({ ...state })
    resume()
  }

  for (const side of players) {
    state[side] = read(side)
    for (const name of events) media[side]!.addEventListener(name, change)
  }
  update({ ...state })

  return {
    play() {
      state.playing = true
      update({ ...state })
      resume()
    },
    pause,
    timeout(side: MediaSide) {
      // No media error fires on a silent connection. Do not hold the playable
      // film indefinitely for its reference. A late frame can still rejoin.
      if (!media[side] || state[side] === 'ready' || state[side] === 'error') return
      state[side] = 'error'
      if (side === 'output' && state.playing) return pause()
      update({ ...state })
      resume()
    },
    reload(side: MediaSide) {
      pause()
      const video = media[side]
      if (!video) return
      state[side] = 'loading'
      update({ ...state })
      video.load()
    },
    dispose() {
      generation++
      for (const side of players) {
        for (const name of events) media[side]!.removeEventListener(name, change)
      }
    },
  }
}
