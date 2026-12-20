/**
 * Browser-side composition uses a frame clock for supported MP4 edits.
 * Long projects and legacy browsers use real-time capture.
 */

import { createFilmPainter } from './filmFrame'
import { arrangeTimeline, fadeAt, type ClipEdit, type Range } from './timeline'

export interface ConcatResult {
  blob: Blob
  w: number
  h: number
  duration: number
  ext: 'mp4' | 'webm'
}

const sleep = (ms: number) => new Promise<void>((r) => window.setTimeout(r, ms))

function pickMime(): { mime: string; ext: 'mp4' | 'webm' } {
  const candidates: Array<[string, 'mp4' | 'webm']> = [
    ['video/mp4;codecs=avc1.42E01E,mp4a.40.2', 'mp4'],
    ['video/mp4', 'mp4'],
    ['video/webm;codecs=vp9,opus', 'webm'],
    ['video/webm;codecs=vp8,opus', 'webm'],
    ['video/webm', 'webm'],
  ]
  for (const [mime, ext] of candidates) if (typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(mime)) return { mime, ext }
  throw new Error('当前浏览器不支持本地视频录制，请使用新版 Chrome / Edge')
}

/** The container this browser will record locally. Null when MediaRecorder cannot encode video. */
export function localVideoFormat(): 'mp4' | 'webm' | null {
  try { return pickMime().ext } catch { return null }
}

// A clip generated a moment ago may not be on the CDN yet, and a failed request can be
// cached at the edge. Retry with a fresh URL before reporting the clip as unavailable.
async function loadClip(url: string, loaded: HTMLVideoElement[], signal: AbortSignal): Promise<HTMLVideoElement> {
  for (let attempt = 0; ; attempt++) {
    if (signal.aborted) throw new Error('视频片段加载失败')
    try {
      return await loadClipOnce(attempt && /^https?:/.test(url) ? url + (url.includes('?') ? '&' : '?') + '_retry=' + attempt : url, loaded, signal)
    } catch (err) {
      if (attempt >= 2 || signal.aborted) throw err
      await new Promise(resolve => window.setTimeout(resolve, 2000 * (attempt + 1)))
    }
  }
}

function loadClipOnce(url: string, loaded: HTMLVideoElement[], signal: AbortSignal): Promise<HTMLVideoElement> {
  return new Promise((resolve, reject) => {
    const v = document.createElement('video')
    loaded.push(v)
    v.crossOrigin = 'anonymous'
    v.preload = 'auto'
    v.playsInline = true
    const finish = (ok: boolean) => {
      window.clearTimeout(timeout)
      signal.removeEventListener('abort', fail)
      v.onloadeddata = v.onerror = null
      if (ok) resolve(v)
      else {
        v.removeAttribute('src')
        v.load()
        reject(new Error('视频片段加载失败'))
      }
    }
    const fail = () => finish(false)
    const timeout = window.setTimeout(fail, 45000)
    signal.addEventListener('abort', fail)
    v.onloadeddata = () => finish(true)
    v.onerror = fail
    v.src = url
  })
}

export async function concatVideos(
  urls: string[],
  opts: {
    cutaway?: { url: string; index: number }
    edits?: (ClipEdit | undefined)[]
    inserts?: { url: string; edit?: ClipEdit }[]
    soundtrack?: { url: string; edit?: ClipEdit }
    precise?: boolean
    onShot?: (index: number, reused: boolean) => void
    subtitles?: string[]
    captionStyle?: import('./film/layers').CaptionStyle
    requireAudioContext?: boolean
    muteAudio?: boolean
    fps?: number
    maxSide?: number
    onProgress?: (done: number, total: number) => void
    /** True pauses recording in a background tab. False resumes it in the foreground. */
    onPause?: (paused: boolean) => void
  } = {},
): Promise<ConcatResult> {
  if (!urls.length) throw new Error('请添加视频片段')
  // Progress triggers a board-store update. Limit it to one change per
  // percentage point and at most ten per second, even on high-fps exports.
  const { onProgress } = opts
  if (onProgress) {
    let last = -Infinity
    let pct = -1
    opts = { ...opts, onProgress(done, total) {
      const now = performance.now()
      const next = Math.floor(100 * Math.min(done / total, 1))
      if (next === pct || (next < 100 && now - last < 100)) return
      pct = next
      last = now
      onProgress(Math.min(done, total), total)
    } }
  }
  if (opts.precise || opts.inserts?.length || opts.edits?.length || opts.soundtrack) {
    const { renderFilm } = await import('./shotRenderer')
    const film = await renderFilm(urls, opts)
    if (film) return film
  }
  const { mime, ext } = pickMime()
  const loaded: HTMLVideoElement[] = []
  const fallback = new Map<string, Promise<string>>()
  const abort = new AbortController()
  const release = () => {
    abort.abort()
    loaded.forEach(c => { c.pause(); c.removeAttribute('src'); c.load() })
    fallback.forEach(p => void p.then(url => URL.revokeObjectURL(url), () => {}))
  }
  // Some sources return 200 to Range requests. Chromium then emits seeked but stays at zero.
  // Only those sources that actually need seeking get a temporary, seekable local URL.
  function seekable(url: string) {
    let promise = fallback.get(url)
    if (!promise) {
      promise = (async () => {
        const timeout = window.setTimeout(() => abort.abort(), 45000)
        try {
          const response = await fetch(url, { signal: abort.signal })
          if (!response.ok) throw new Error()
          return URL.createObjectURL(await response.blob())
        } catch { throw new Error('视频片段加载失败') }
        finally { window.clearTimeout(timeout) }
      })()
      fallback.set(url, promise)
    }
    return promise
  }
  const inserts = opts.inserts ?? (opts.cutaway ? [{ url: opts.cutaway.url, edit: undefined }] : [])
  const soundtrack = opts.soundtrack
  let clips: HTMLVideoElement[]
  let overlays: HTMLVideoElement[]
  let music: HTMLVideoElement | undefined
  let plan: ReturnType<typeof arrangeTimeline>
  try {
    const sources = [...urls, ...inserts.map(c => c.url), ...(soundtrack ? [soundtrack.url] : [])]
    const all = await Promise.all(sources.map(url => loadClip(url, loaded, abort.signal)))
    clips = all.slice(0, urls.length)
    overlays = all.slice(urls.length, urls.length + inserts.length)
    music = soundtrack ? all.at(-1) : undefined
    plan = arrangeTimeline(
      clips.map((v, i) => ({ duration: v.duration, edit: opts.edits?.[i] })),
      overlays.map((v, i) => ({ duration: v.duration, edit: inserts[i].edit })),
      music && { duration: music.duration, edit: soundtrack?.edit },
    )
    // Seek before recording so network latency cannot fill the first frames with black.
    const ranges = [...plan.main, ...plan.inserts, ...(plan.sound ? [plan.sound] : [])]
    await Promise.all(all.map(async (v, i) => {
      const range = ranges[i]
      if (range.from && (!v.seekable.length || v.seekable.end(v.seekable.length - 1) < range.from)) {
        const url = await seekable(sources[i])
        if (abort.signal.aborted) throw new Error('视频片段加载失败')
        v = await loadClip(url, loaded, abort.signal)
        if (i < clips.length) clips[i] = v
        else if (i < clips.length + overlays.length) overlays[i - clips.length] = v
        else music = v
      }
      v.playbackRate = range.rate
      v.muted = range.gain === 0 || (i < clips.length && !!opts.muteAudio)
      if (!range.from) return
      return new Promise<void>((resolve, reject) => {
        const timeout = window.setTimeout(() => reject(new Error('视频片段加载失败')), 15000)
        v.onseeked = () => {
          window.clearTimeout(timeout)
          if (Math.abs(v.currentTime - range.from) > 0.05) reject(new Error('视频片段加载失败'))
          else resolve()
        }
        v.onerror = () => { window.clearTimeout(timeout); reject(new Error('视频片段加载失败')) }
        v.currentTime = range.from
      })
    }))
  } catch (err) {
    release()
    throw err
  }
  // Use the first clip's aspect ratio and center subsequent clips with black letterboxing.
  const maxSide = opts.maxSide ?? 1920
  const s0 = Math.min(1, maxSide / Math.max(clips[0].videoWidth, clips[0].videoHeight))
  const W = Math.round((clips[0].videoWidth * s0) / 2) * 2
  const H = Math.round((clips[0].videoHeight * s0) / 2) * 2
  const canvas = document.createElement('canvas')
  canvas.width = W
  canvas.height = H
  const ctx = canvas.getContext('2d')!
  const fps = opts.fps ?? 30
  let stream: MediaStream
  try { stream = canvas.captureStream(fps) }
  catch (error) { release(); throw error }

  // Route all clips to a shared recording destination without speaker output. Safari may suspend the audio context until a user gesture.
  // Connect media only after the context is running because it becomes the element's only audio output.
  let audio: AudioContext | null = null
  const fading = new Map<HTMLVideoElement, GainNode>()
  if (opts.muteAudio && !music) {
    // Enforce a silent edit even when the model returned a soundtrack.
    for (const c of clips) c.muted = true
  } else {
    try {
      audio = new AudioContext()
      await Promise.race([audio.resume(), sleep(1500)])
      if (audio.state !== 'running') throw new Error('audio suspended')
      const dest = audio.createMediaStreamDestination()
      // Overlays are never connected to audio. A separate source can supply narration or music.
      const connect = (v: HTMLVideoElement, span: Range) => {
        if (v.muted) return
        const level = audio!.createGain()
        level.gain.value = span.gain * fadeAt(span, 0)
        if (span.fade) fading.set(v, level)
        audio!.createMediaElementSource(v).connect(level).connect(dest)
      }
      clips.forEach((v, i) => connect(v, plan.main[i]))
      if (music && plan.sound) connect(music, plan.sound)
      for (const t of dest.stream.getAudioTracks()) stream.addTrack(t)
    } catch {
      void audio?.close()
      audio = null
      if (opts.requireAudioContext || music || opts.edits?.some(edit => edit?.sourceEnd != null)) {
        stream.getTracks().forEach(track => track.stop())
        release()
        throw new Error('浏览器阻止了音频录制，请点击拼接节点重新运行')
      }
      for (const c of clips) c.muted = true
    }
  }

  let recorder: MediaRecorder
  try { recorder = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 8_000_000 }) }
  catch (error) {
    stream.getTracks().forEach(track => track.stop())
    void audio?.close()
    release()
    throw error
  }
  const chunks: Blob[] = []
  recorder.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data) }
  let recordingError: Error | undefined
  recorder.onerror = () => { recordingError = new Error('生成失败，请稍后重试') }
  const stopped = new Promise<void>((resolve) => { recorder.onstop = () => resolve() })

  const total = plan.duration
  let playbackError = false
  const sync = (video: HTMLVideoElement, range: Range, time: number) => {
    const inside = time >= range.at && time < range.at + range.length
    if (!inside) {
      if (!video.paused) video.pause()
    } else {
      const target = range.from + (time - range.at) * range.rate
      if (!video.seeking && Math.abs(video.currentTime - target) > 0.18) video.currentTime = target
      if (video.paused && !video.ended) void video.play().catch(() => { playbackError = true })
    }
    return inside
  }
  const painter = createFilmPainter(plan, { ...opts, inserts })
  const adjustGain = (v: HTMLVideoElement, span: Range, elapsed: number) => {
    const node = fading.get(v)
    if (!node || !audio) return
    const level = span.gain * fadeAt(span, elapsed)
    node.gain.setTargetAtTime(level, audio.currentTime, .005)
  }
  const draw = (index: number, elapsed: number) => {
    const time = plan.main[index].at + elapsed
    adjustGain(clips[index], plan.main[index], elapsed)
    overlays.forEach((overlay, i) => sync(overlay, plan.inserts[i], time))
    if (music && plan.sound && sync(music, plan.sound, time)) adjustGain(music, plan.sound, time - plan.sound.at)
    painter.paint(ctx, time, ({ index, overlay }) => overlays[overlay] ?? clips[index])
  }

  // Background tabs can throttle timers to one tick per second or pause muted video, disrupting real-time capture.
  // Pause recording and playback while hidden and resume from the same position when visible.
  let started = false
  let suspended = false
  let current: { hold: () => void; go: () => void } | null = null
  const onVisibility = () => {
    if (!started) return
    if (document.hidden && !suspended) {
      suspended = true
      current?.hold()
      ;[...clips, ...overlays, ...(music ? [music] : [])].forEach((m) => m.pause())
      if (recorder.state === 'recording') recorder.pause()
      opts.onPause?.(true)
    } else if (!document.hidden && suspended) {
      suspended = false
      if (recorder.state === 'paused') recorder.resume()
      current?.go()
      opts.onPause?.(false)
    }
  }
  document.addEventListener('visibilitychange', onVisibility)
  try {
    if (document.hidden) {
      opts.onPause?.(true)
      await new Promise<void>((resolve) => {
        const back = () => { if (!document.hidden) { document.removeEventListener('visibilitychange', back); resolve() } }
        document.addEventListener('visibilitychange', back)
      })
      opts.onPause?.(false)
    }
    draw(0, 0)
    recorder.start(250)
    started = true
    for (let i = 0; i < clips.length; i++) {
      const v = clips[i]
      const range = plan.main[i]
      const limit = (range.length + 15) * 1000
      await new Promise<void>((resolve, reject) => {
        let finished = false
        let guard = 0
        const arm = () => {
          window.clearTimeout(guard)
          guard = window.setTimeout(() => done(new Error('视频片段加载失败')), limit)
        }
        const done = (err?: Error) => {
          if (finished) return
          finished = true
          current = null
          window.clearInterval(timer)
          window.clearTimeout(guard)
          v.pause()
          v.onended = v.onerror = null
          if (err) reject(err)
          else resolve()
        }
        const play = () => v.play().catch((e) => done(e instanceof Error ? e : new Error('视频无法播放')))
        // When the requested cut is just past the last frame, keep the playback clock
        // moving silently. A background pause must neither consume that hold nor restart the clip.
        let endedAt: number | undefined
        let held = 0
        const heldSeconds = () => held + (endedAt == null ? 0 : (performance.now() - endedAt) / 1000)
        current = {
          hold: () => {
            window.clearTimeout(guard)
            held = heldSeconds()
            endedAt = undefined
          },
          go: () => {
            arm()
            if (v.ended) endedAt = performance.now()
            else void play()
          },
        }
        const timer = window.setInterval(() => {
          if (suspended) return
          if (recordingError) return done(recordingError)
          if (playbackError) return done(new Error('视频无法播放'))
          const elapsed = Math.max(0, (v.currentTime - range.from) / range.rate) + heldSeconds()
          if (elapsed >= range.length) return done()
          draw(i, elapsed)
          opts.onProgress?.(range.at + elapsed, total)
        }, 1000 / fps)
        arm()
        v.onended = () => {
          if ((opts.edits?.[i]?.sourceEnd ?? 0) <= v.duration) return done()
          if (!suspended) endedAt = performance.now()
        }
        v.onerror = () => done(new Error('视频无法播放'))
        if (i > 0) draw(i, 0)
        if (!suspended) void play()
      })
    }
  } finally {
    document.removeEventListener('visibilitychange', onVisibility)
    if (started) {
      if (recorder.state !== 'inactive') recorder.stop()
      await Promise.race([stopped, sleep(3000)])
    }
    stream.getTracks().forEach((t) => t.stop())
    void audio?.close()
    release()
  }
  if (recordingError) throw recordingError
  const blob = new Blob(chunks, { type: mime.split(';')[0] })
  if (!blob.size) throw new Error('拼接结果为空，请重试')
  opts.onProgress?.(total, total)
  return { blob, w: W, h: H, duration: total, ext }
}
