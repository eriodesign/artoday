import { cachedViralPreview } from '@/api/flows'
import { createContext, useContext, useEffect, useRef, useState, type RefObject } from 'react'
import { Loader2, RefreshCw } from 'lucide-react'
import { bufferedPercent, watchFirstFrame, watchMediaPair, type PreviewStage, type MediaPhase, type MediaSide, type PairState } from '@/lib/viralMediaPair'
import { useT } from '@/stores/locale'
import { cdnStoragePath } from '@/lib/cdn'

type Player = RefObject<HTMLVideoElement | null>

type Clip = {
  url?: string
  src?: string
  playback?: string
  stage?: PreviewStage
  pct?: number
}

export const PreviewClips = createContext<Partial<Record<MediaSide, Clip>>>({})

// Keep object URLs scoped to the mounted run. All playback-only consumers
// (including the comparison portal and thumbnails) can reuse the same bytes.
export function useClipUrl(side: MediaSide, original?: string) {
  const clip = useContext(PreviewClips)[side]
  return clip && clip.url === original ? clip.playback : original
}

export function usePreviewClip(runId: string, side: MediaSide, media: Player, url?: string, finished = false): Clip {
  const cached = finished && !!url && /^\/storage\/(?:generated|imports|uploads)\/[a-zA-Z0-9_./-]+\.mp4$/.test(cdnStoragePath(url) ?? '')
  // On loopback the render and import are already on this computer. Skip
  // opening a potentially slow CDN connection while reading them from disk.
  const local = cached && ['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname)
  const [initial, setInitial] = useState<{ url: string; src: string }>()
  const [state, setState] = useState<{ src: string; stage: PreviewStage; pct?: number; blob?: string }>()
  const src = local ? (initial?.url === url ? initial?.src : undefined) : url
  useEffect(() => {
    if (!local || !url) return
    const controller = new AbortController()
    const { signal } = controller
    let blob: string | undefined
    void cachedViralPreview(runId, url, signal, undefined, side, 1500).then(file => {
      if (signal.aborted) return
      blob = URL.createObjectURL(file)
      setInitial({ url, src: blob })
    }).catch(() => {
      if (!signal.aborted) setInitial({ url, src: url })
    })
    return () => {
      controller.abort()
      if (blob) URL.revokeObjectURL(blob)
      setInitial(undefined)
    }
  }, [runId, url, side, local])
  useEffect(() => {
    const video = media.current
    if (!src || !video) return
    return watchFirstFrame(video, (stage, pct) => {
      const blob = video.src.startsWith('blob:') ? video.src : undefined
      setState({ src, stage, pct, blob })
    }, cached && !local ? (signal, progress) => cachedViralPreview(runId, src, signal, progress, side) : undefined)
  }, [media, src, runId, side, cached, local])
  const current = state?.src === src ? state : undefined
  return { url, src, playback: current?.blob || src, stage: url ? current?.stage ?? 'loading' : undefined, pct: current?.pct }
}

// Both inline playback and the frame-by-frame comparison portal can own the
// final video. Attach only to the visible pair, including when a take changes.
export function usePlaybackPair(source: Player, output: Player | HTMLVideoElement, sourceUrl?: string, outputUrl?: string, enabled = true) {
  const controls = useRef<ReturnType<typeof watchMediaPair> | null>(null)
  const [state, setState] = useState<PairState>({ source: 'loading', output: 'loading', playing: false })
  useEffect(() => {
    if (!enabled) return
    const pair = watchMediaPair(source.current, 'current' in output ? output.current : output, setState)
    controls.current = pair
    return () => {
      controls.current = null
      pair.dispose()
    }
  }, [source, output, sourceUrl, outputUrl, enabled])
  const clips = useContext(PreviewClips)
  const sourceStage = clips.source?.stage
  const outputStage = clips.output?.stage
  useEffect(() => {
    if (sourceStage === 'timeout') controls.current?.timeout('source')
    if (outputStage === 'timeout') controls.current?.timeout('output')
  }, [sourceStage, outputStage, sourceUrl, outputUrl, enabled])
  return {
    ...state,
    busy: [state.source, state.output].some(phase => phase !== 'ready' && phase !== 'error'),
    play: () => controls.current?.play(),
    pause: () => controls.current?.pause(),
    reload: (side: MediaSide) => controls.current?.reload(side),
  }
}

export function PlaybackState({ phase, side, title, reload, media, preview, previewPct }: {
  phase: MediaPhase; side: MediaSide; title: string; reload: (side: MediaSide) => void
  media: Player | HTMLVideoElement; preview?: PreviewStage; previewPct?: number
}) {
  const t = useT()
  const retrying = preview === 'retrying'
  const busy = retrying || (phase !== 'ready' && phase !== 'error' && preview !== 'timeout' && preview !== 'error')
  const [wait, setWait] = useState({ seconds: 0, idle: 0, buffered: null as number | null })
  useEffect(() => {
    if (!busy) return
    const video = 'current' in media ? media.current : media
    if (!video) return
    let start = performance.now()
    let lastProgress = start
    const read = () => {
      const now = performance.now()
      setWait({
        seconds: Math.floor((now - start) / 1000),
        idle: Math.floor((now - lastProgress) / 1000),
        buffered: bufferedPercent(video),
      })
    }
    const reset = () => { start = lastProgress = performance.now(); read() }
    const progress = () => { lastProgress = performance.now(); read() }
    read()
    const timer = window.setInterval(read, 1000)
    video.addEventListener('loadstart', reset)
    video.addEventListener('progress', progress)
    video.addEventListener('loadedmetadata', progress)
    return () => {
      window.clearInterval(timer)
      video.removeEventListener('loadstart', reset)
      video.removeEventListener('progress', progress)
      video.removeEventListener('loadedmetadata', progress)
    }
  }, [busy, media])
  if (phase === 'ready' && !retrying) return null
  const slow = busy && !retrying && wait.seconds >= 8
  const stalled = slow && wait.idle >= 8
  const status = retrying ? t('正在自动重连预览…') : preview === 'timeout' ? t('预览加载超时') : !busy ? t('视频加载失败')
    : stalled ? t('暂未收到新的视频数据') : phase === 'seeking' ? t('正在定位…')
    : phase === 'waiting' ? t('正在缓冲…') : t('正在读取视频信息…')
  const showBuffer = busy && !retrying && wait.buffered != null
  return <div className="vlp-loading" data-side={side} data-phase={phase} data-stalled={stalled}>
    <div className="vlp-load-card">
      <strong role={busy ? 'status' : 'alert'}>
        {busy && !stalled && <Loader2 size={15} className="motion-safe:animate-spin" />}
        <span><span className="sr-only">{title} </span>{status}</span>
      </strong>
      {retrying && previewPct != null && <>
        <progress value={previewPct} max={100} aria-label={t('视频缓冲进度')} />
        <small>{t('已缓冲 {pct}%').replace('{pct}', String(previewPct))}</small>
      </>}
      {busy && !retrying && <>
        {showBuffer && <progress value={wait.buffered!} max={100} aria-label={t('视频缓冲进度')} />}
        <small>
          {showBuffer && t('已缓冲 {pct}%').replace('{pct}', String(wait.buffered)) + ' · '}
          {t('已等待 {n} 秒').replace('{n}', String(wait.seconds))}
        </small>
      </>}
      {side === 'output' && preview && (slow || !busy) && <small>{t('可直接下载成片，无需重新生成')}</small>}
      {(!busy || slow) && <button type="button" className="vlp-reload" aria-label={title + ' · ' + t('重新加载')}
        onClick={() => reload(side)}><RefreshCw size={14} />{t('重新加载')}</button>}
    </div>
  </div>
}
