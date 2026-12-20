import { ScrubField } from '@/components/ui/ScrubField'
import { useContext, useEffect, useEffectEvent, useMemo, useRef, useState, type RefObject } from 'react'
import {
  AudioLines, CircleCheck, Clock3, ListChecks, Loader2, Maximize2, Minimize2, Pause, Play,
  RefreshCw, SkipBack, SkipForward, TriangleAlert, Volume2, VolumeX,
} from 'lucide-react'
import type { FlowRun } from '@/api/flows'
import { DisplayImage } from '@/components/ui/display-image'
import { Segmented } from '@/components/ui/segmented'
import { normalizeMediaUrl } from '@/lib/media'
import type { PreviewStage } from '@/lib/viralMediaPair'
import { playbackCues, playbackRatio, segmentAt, toSourceTime, toVideoTime } from '@/lib/viralPlayback'
import type { ViralProgress, ViralSegment } from '@/lib/viralProgress'
import { useT } from '@/stores/locale'
import { PlaybackState, PreviewClips, usePlaybackPair } from './ViralPlaybackState'
import { useFilmstrip, type FilmstripProgress } from './useFilmstrip'
import '@/styles/viralLivePlayer.css'

export { useFilmstrip }

type Props = {
  run: FlowRun
  model: ViralProgress
  selected: number
  /** All shared positions are in seconds on the submitted reference. */
  time: number
  onSelect: (index: number, time?: number) => void
  source?: string
  finalUrl?: string
  previewStage?: PreviewStage
  poster?: string
  disconnected?: boolean
}

type PlayerProps = Props & {
  seek?: { time: number }
  onTime: (time: number) => void
  original: RefObject<HTMLVideoElement | null>
  finalPlayer?: RefObject<HTMLVideoElement | null>
  background?: string
  onTasks?: () => void
  onPreview?: (url: string) => void
  still?: string
}

const pad = (n: number) => String(n).padStart(2, '0')
function stamp(sec: number, tenth = false) {
  const ticks = Math.round(Math.max(0, sec) * (tenth ? 10 : 1))
  const whole = tenth ? Math.floor(ticks / 10) : ticks
  return pad(Math.floor(whole / 60)) + ':' + pad(whole % 60) + (tenth ? '.' + ticks % 10 : '')
}

function percent(segment: ViralSegment) {
  if (segment.pct == null) return
  return (segment.state === 'running' && segment.pctSource !== 'provider' ? '≈' : '') + segment.pct + '%'
}

function StatusMeter({ part, disconnected }: { part: ViralSegment; disconnected?: boolean }) {
  const t = useT()
  const { etaSec, elapsedSec, state } = part
  return <>
    <span className="vlp-rail" aria-hidden><span style={{ width: (part.pct ?? 0) + '%' }} /></span>
    <span className="vlp-timing">
      <b>{percent(part) ?? (state === 'running' ? t('估算中') : '—')}</b>
      <span>{etaSec != null && !disconnected ? (state === 'waiting' ? t('预计') : t('预计剩余')) + ' ' + stamp(etaSec)
        : elapsedSec != null ? t('用时') + ' ' + stamp(elapsedSec) : null}</span>
    </span>
  </>
}

const statusLabels = { done: '已生成', running: '生成中', waiting: '等待中', failed: '生成失败', cancelled: '已取消', paused: '已暂停' }

function stageLabel(part: ViralSegment, model: ViralProgress) {
  const tool = model.tasks.find(s => s.ref === part.currentRef)?.tool
  if (part.state === 'running') {
    if (tool === 'analyze_video') return '分析中'
    if (tool === 'generate_image') return '绘制中'
  }
  if (part.state === 'waiting') return tool === 'analyze_video' ? '待分析' : '待生成'
  return statusLabels[part.state]
}

function Waiting({ model, selected, background, onTasks, onSelect, disconnected }: PlayerProps) {
  const t = useT()
  const part = model.segments[selected]
  const ready = model.segments.findLastIndex(s => !!s.url)
  const busy = part?.state === 'running'
  const Icon = part?.state === 'failed' ? TriangleAlert : busy ? AudioLines : Clock3
  const title = !part ? t('任务进度') : t('第 {n} 段').replace('{n}', String(part.index)) + ' · ' + t(stageLabel(part, model))
  const showReady = ready >= 0 && part?.state !== 'failed'
  return <div className="vlp-wait" data-state={part?.state}>
    {background && <DisplayImage alt="" original={background} variant={480} />}
    <Icon size={23} />
    <b>{title}</b>
    {part && <>
      <strong>{percent(part) ?? (busy ? t('估算中') : '')}</strong>
      <StatusMeter part={part} disconnected={disconnected} />
      {part.detail && (busy || part.state === 'failed') && <span className="vlp-detail" title={part.detail}>{part.detail}</span>}
    </>}
    {showReady ? <button type="button" onClick={() => onSelect(ready)}><Play size={13} />{t('回看已生成片段')}</button>
      : onTasks && <button type="button" onClick={onTasks}><ListChecks size={14} />{t('查看任务详情')}</button>}
  </div>
}

function move(video: HTMLVideoElement | null, at: number, tolerance = .002) {
  if (!video?.readyState || video.error || !Number.isFinite(at)) return
  const value = Math.max(0, Math.min(at, video.duration))
  if (Math.abs(value - video.currentTime) > tolerance) video.currentTime = value
}

type Side = 'source' | 'output'

export function ViralLivePlayer(props: PlayerProps) {
  const { run, model: { segments }, selected, source, finalUrl, finalPlayer, poster, time, seek, onTime, onSelect } = props
  const t = useT()
  const root = useRef<HTMLDivElement>(null)
  const { original } = props
  const clips = useContext(PreviewClips)
  const raw = useRef<HTMLVideoElement>(null)
  // Before approval, only the first take may supply a continuation frame.
  const result = (finalUrl || selected === 0) && finalPlayer ? finalPlayer : raw
  const [speed, setSpeed] = useState(1)
  const [sound, setSound] = useState<Side | null>('output')
  const [expanded, setExpanded] = useState(false)
  const [review, setReview] = useState(false)
  const part = segments[selected]
  const take = !finalUrl ? part : undefined
  const video = finalUrl || part?.url
  const pair = usePlaybackPair(original, result, source, video, !review)
  const { playing } = pair
  const picture = part?.state === 'done' && part.poster ? part.poster : props.still
  const duration = segments.at(-1)?.end || 0
  const hasSource = !!source && pair.source !== 'error'
  const hasOutput = !!video && pair.output !== 'error'
  const master = hasOutput && (sound !== 'source' || !hasSource) ? 'output' : 'source'
  const presenter = run.meta?.viral_video?.controls?.talentName
  const label = t('复刻') + (typeof presenter === 'string' && presenter ? ' · ' + presenter : '')
  const first = segments[0]?.start ?? 0
  const outputAt = (at: number) => toVideoTime(segments, at, take)

  function pause() {
    if (review) original.current?.pause()
    else pair.pause()
  }

  function align(at: number) {
    move(original.current, at)
    move(result.current, outputAt(at))
  }

  // ViralReview can temporarily take ownership of the final video via its
  // comparison portal. Do not compete with its frame controls or audio.
  useEffect(() => {
    const host = finalUrl && result.current?.parentElement
    if (!host) return
    const check = () => setReview(!!host.querySelector('.viral-compare-source'))
    const observer = new MutationObserver(check)
    observer.observe(host, { childList: true })
    check()
    return () => { observer.disconnect(); setReview(false) }
  }, [finalUrl, result])

  const reposition = useEffectEvent((at?: number) => {
    pause()
    if (!review) align(at ?? time)
    else if (at != null) {
      // Explicit picks on the live timeline also seek the review pair.
      result.current?.pause()
      move(result.current, outputAt(at))
    }
  })
  useEffect(() => { reposition(seek?.time) }, [seek])
  useEffect(() => { reposition() }, [source, video, review])

  // Keep the audible side at the chosen playback rate. Only the muted side
  // follows the ratio between reference and edit intervals.
  const ratio = part ? playbackRatio(part) : 1
  const limit = take && video ? take.end : duration
  // Keep an unjoined take paused on its last usable frame, including the
  // frame the viewer may pick to continue a first-take approval.
  const finish = () => {
    pause()
    const at = take && video ? Math.max(take.start, limit - .035) : limit
    if (at > 0) {
      align(at)
      onTime(at)
    }
  }
  const adjust = (v: HTMLVideoElement, side: Side) => {
    const rate = side === master ? speed : speed * (side === 'source' ? 1 / ratio : ratio)
    v.playbackRate = Math.max(.25, Math.min(4, rate))
    v.muted = sound == null || side !== master
  }
  useEffect(() => {
    if (review) return
    if (original.current) adjust(original.current, 'source')
    if (result.current) adjust(result.current, 'output')
  }, [source, video, sound, master, speed, ratio, review])

  const tick = useEffectEvent(() => {
    const output = result.current
    const ref = original.current
    const lead = master === 'output' ? output : ref
    if (review || !lead || lead.seeking || lead.readyState < 2) return
    const position = master === 'output' ? toSourceTime(segments, lead.currentTime, take) : lead.currentTime
    if (limit && position >= limit - .001) return finish()
    if (master === 'output' && hasSource && !ref?.seeking) move(ref, position, .09)
    if (master === 'source' && hasOutput && !output?.seeking) move(output, outputAt(position), .09)
    onTime(position)
  })
  useEffect(() => {
    if (!playing || review || pair.busy) return
    const timer = window.setInterval(tick, 75)
    return () => window.clearInterval(timer)
  }, [playing, review, pair.busy])

  function toggle() {
    if (review || (!hasSource && !hasOutput)) return
    if (playing) return pause()
    const at = limit && time >= limit - .04 ? (take && video ? take.start : first) : time
    if (at !== time && !finalUrl && !video && selected !== 0) {
      onSelect(0)
      return
    }
    align(at)
    pair.play()
  }

  useEffect(() => {
    const close = (e: KeyboardEvent) => { if (e.key === 'Escape') setExpanded(false) }
    const fullscreen = () => setExpanded(document.fullscreenElement === root.current)
    document.addEventListener('fullscreenchange', fullscreen)
    document.addEventListener('keydown', close)
    return () => {
      document.removeEventListener('fullscreenchange', fullscreen)
      document.removeEventListener('keydown', close)
    }
  }, [])

  function full() {
    if (document.fullscreenElement === root.current) void document.exitFullscreen()
    else if (expanded) setExpanded(false)
    else if (root.current?.requestFullscreen) void root.current.requestFullscreen().catch(() => setExpanded(true))
    else setExpanded(true)
  }

  function screen(kind: Side, url: string, title: string, cover?: string) {
    const ref = kind === 'source' ? original : result
    const audible = master === kind && sound != null
    const phase = pair[kind]
    const clip = clips[kind]?.url === url ? clips[kind] : undefined
    const src = clip ? clip.src : url
    return <div className={'vlp-screen ' + (kind === 'output' ? 'viral-result-player' : 'vlp-source')} key={kind}>
      <video key={url} ref={ref} src={src} playsInline preload="auto" poster={src === url ? cover : undefined} aria-label={title}
        onLoadedMetadata={e => {
          if (review) return
          adjust(e.currentTarget, kind)
          move(e.currentTarget, kind === 'source' ? time : outputAt(time))
        }}
        onEnded={() => { if (!review && kind === master) finish() }}
        onSeeked={e => {
          if (kind !== 'output' || playing || !finalUrl || e.currentTarget.seeking || review) return
          const at = toSourceTime(segments, e.currentTarget.currentTime)
          if (Math.abs(at - time) > .01) { move(original.current, at); onTime(at) }
        }}
        onTimeUpdate={e => {
          if (review && kind === 'output' && !e.currentTarget.seeking) {
            onTime(toSourceTime(segments, e.currentTarget.currentTime))
          }
        }}
        onClick={toggle} />
      {!review && <PlaybackState key={'load:' + url} media={ref} phase={phase} side={kind} title={title}
        preview={clip?.stage} previewPct={clip?.pct} reload={pair.reload} />}
      <span className="vlp-label" title={title}>{title}</span>
      {phase !== 'error' && <button type="button" className="vlp-audio" aria-pressed={audible}
            aria-label={title + ' · ' + t('声音')} onClick={() => setSound(audible ? null : kind)}>
            {audible ? <Volume2 size={15} /> : <VolumeX size={15} />}
          </button>}
    </div>
  }

  const speedOptions = [1, 1.25, 1.5, 2, .5, .75]
  const step = (delta: number) => onSelect((selected + delta + segments.length) % segments.length)
  const originalPoster = run.items?.[0]?.inputs?.ref_video?.[0]?.poster_url
  return <div className="viral-live-player" ref={root} data-expanded={expanded}>
    <div className="vlp-stage">
      {source && screen('source', source, t('参考原片'), originalPoster ? normalizeMediaUrl(originalPoster) : undefined)}
      {video ? screen('output', video, label, finalUrl ? poster : part?.poster)
        : <div className="vlp-screen">{picture
          ? <button type="button" className="vlp-still" disabled={!props.onPreview} onClick={() => props.onPreview?.(picture)}>
              <DisplayImage original={picture} alt={t('首帧')} /><span className="vlp-label">{t('首帧')}</span>
            </button> : <Waiting {...props} />}</div>}
      {hasSource && hasOutput && Math.abs(ratio - 1) > .01 && <span className="vlp-ratio">{t('按时长对齐')}</span>}
    </div>
    <div className="vlp-controls">
      <button type="button" disabled={segments.length < 2} aria-label={t('上一段')} onClick={() => step(-1)}><SkipBack size={15} /></button>
      <button type="button" disabled={!hasSource && !hasOutput} className="vlp-play" aria-label={t(playing ? '暂停' : '同步播放')} onClick={toggle}>
        {playing && pair.busy ? <Loader2 size={15} className="motion-safe:animate-spin" />
          : playing ? <Pause size={14} fill="currentColor" /> : <Play size={14} fill="currentColor" />}
      </button>
      <button type="button" disabled={segments.length < 2} aria-label={t('下一段')} onClick={() => step(1)}><SkipForward size={15} /></button>
      <time>{stamp(time, true)}<span> / {duration ? stamp(duration, true) : '—'}</span></time>
      <ScrubField seek className="flex-1" label={t('播放位置')} min={first} max={duration} step={.001}
        value={time} disabled={!duration} onChange={at => onSelect(segmentAt(segments, at), at)} />
      <button type="button" aria-label={t('播放速度')} className="vlp-speed"
        onClick={() => setSpeed(speedOptions[(speedOptions.indexOf(speed) + 1) % speedOptions.length])}>{speed}×</button>
      <button type="button" aria-label={t(expanded ? '退出全屏' : '放大预览')} onClick={full}>
        {expanded ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
      </button>
    </div>
  </div>
}

function Strip({ url, start, end, cover, count }: {
  url?: string; start: number; end: number; cover?: string; count: number
}) {
  return <>
    {cover && <DisplayImage key={cover} original={cover} alt="" variant={256} loading="lazy"
      onError={e => { e.currentTarget.hidden = true }} />}
    {url && Array.from({ length: count }, (_, i) => {
      const at = start + (end - start) * (i + .45) / count
      return <canvas key={url + ':' + at} data-film={url} data-at={at} aria-hidden />
    })}
  </>
}

export function ViralLiveTimeline({ run, model, selected, source, finalUrl, previewStage, poster, time, onSelect, disconnected }: Props) {
  const t = useT()
  const parts = model.segments
  const [mode, setMode] = useState<'segments' | 'actions'>('segments')
  const cues = useMemo(() => playbackCues(run, parts), [run, parts])
  const actions = !!cues.length && mode === 'actions'
  const dense = cues.length > 12
  const active = cues.findLastIndex(cue => cue.time <= time)
  const selectedPart = parts[selected]
  const duration = parts.at(-1)?.end ?? 0
  const [samples, setSamples] = useState<FilmstripProgress>({ ready: 0, failed: 0, total: 0 })
  const [retry, setRetry] = useState(0)
  const deferred = !!previewStage && previewStage !== 'ready' && !(actions && source)
  const loading = samples.ready + samples.failed < samples.total
  const note = deferred
    ? t(previewStage === 'error' || previewStage === 'timeout' ? '重试预览后将加载缩略图' : '预览可播放后将提取缩略图')
    : !loading && samples.failed > 0 ? t('缩略图未完全加载，不影响播放') : ''
  const track = useFilmstrip(JSON.stringify([retry, run.id, source, finalUrl, actions, actions ? cues.map(c => c.time)
    : parts.map(p => [p.url, p.start, p.end, p.targetStart, p.targetEnd])]), setSamples, !deferred)
  useEffect(() => {
    const row = track.current
    const card = row?.querySelector<HTMLElement>('[aria-pressed=true]')
    if (!card || !row) return
    const clip = row.getBoundingClientRect()
    const box = card.getBoundingClientRect()
    if (box.left < clip.left || box.right > clip.right) row.scrollLeft += box.left - clip.left - 3
    if (box.top < clip.top || box.bottom > clip.bottom) row.scrollTop += box.top - clip.top - 3
  }, [selected, actions, active])
  if (!parts.length) return null

  const frameOnly = run.meta?.viral_stage === 'shot_frames' || run.meta?.viral_stage === 'preview'
  const splitClocks = Math.abs(duration - parts.at(-1)!.targetEnd) > .1
  const originalPoster = run.items?.[0]?.inputs?.ref_video?.[0]?.poster_url
  return <section className="viral-live-timeline" aria-label={t('分段时间轴')}>
    <div className="vlp-heading">
      <h2>{t('分段时间轴')}</h2>
      <span>{splitClocks && t('原片') + ' '}{Number(duration.toFixed(2))} {t('秒')} · {parts.length} {t('段')}</span>
      {note && (parts.length > 1 || actions) && <small className="vlp-strip-message" role="status">{note}</small>}
      {!deferred && (loading ? <small className="vlp-samples" role="status" aria-label={t('正在加载缩略图')}>
        <Loader2 size={13} className="motion-safe:animate-spin" />
        <span>{t('正在加载缩略图')}</span> {samples.ready}/{samples.total}
      </small> : samples.failed > 0 && <button type="button" className="vlp-samples"
        aria-label={t('重新加载缩略图')} title={t('重新加载缩略图')} onClick={() => setRetry(n => n + 1)}>
        <RefreshCw size={13} /><span>{t('重新加载缩略图')}</span> {samples.ready}/{samples.total}
      </button>)}
      {cues.length > 0 && <Segmented size="sm" bare aria-label={t('时间轴视图')} value={mode} onChange={setMode} options={[
        { value: 'segments', label: t(frameOnly ? '首帧' : '生成段') },
        { value: 'actions', label: t(cues.some(c => c.event) ? '动作点' : '分镜') + ' · ' + cues.length },
      ]} />}
    </div>
    <div ref={track} className={actions ? 'vlp-cues' : 'vlp-track'} data-dense={dense}>
      {actions ? cues.map((cue, i) => {
        const index = segmentAt(parts, cue.time)
        const at = source ? cue.time : toVideoTime(parts, cue.time)
        return <button type="button" key={cue.time} title={cue.note} aria-pressed={i === active}
          data-grouped={index === selected} onClick={() => onSelect(index, cue.time)}>
          {!dense && <span className="vlp-strip"><Strip url={source || finalUrl} count={1} start={at} end={at + .04}
            cover={parts[index]?.poster} /></span>}
          <b>{pad(i + 1)}</b><time>{Number(cue.time.toFixed(3))}s</time>
        </button>
      }) : parts.map((part, i) => {
        const current = part === selectedPart
        const at = (time - part.start) / (part.end - part.start)
        const completed = part.state === 'done'
        const doneStill = completed && !part.url && !finalUrl && part.poster
        const raw = !finalUrl && part.url
        const fromSource = !raw && !doneStill && !finalUrl
        const film = doneStill ? undefined : finalUrl || part.url || source
        // A global poster belongs to the opening, not to every segment.
        const cover = fromSource ? (i === 0 && originalPoster ? normalizeMediaUrl(originalPoster) : undefined)
          : (i === 0 && finalUrl ? poster : undefined) || part.poster
        const start = raw ? 0 : fromSource ? part.start : part.targetStart
        const end = raw ? part.targetEnd - part.targetStart : fromSource ? part.end : part.targetEnd
        const Icon = completed ? CircleCheck : part.state === 'running' ? Loader2 : part.state === 'failed' ? TriangleAlert : Clock3
        const status = stageLabel(part, model)
        return <button className="vlp-part" key={part.index} type="button" aria-pressed={current}
          data-state={part.state} title={part.title} onClick={event => {
            const strip = event.currentTarget.querySelector('.vlp-strip')
            if (strip?.contains(event.target as Node) && event.detail) {
              const bounds = strip.getBoundingClientRect()
              const offset = Math.max(0, Math.min(.999, (event.clientX - bounds.left) / bounds.width))
              onSelect(i, part.start + offset * (part.end - part.start))
            } else onSelect(i)
          }}>
          <span className="vlp-part-head">
            <span>{pad(part.index)}</span><b>{part.title}</b>
            <span><Icon size={13} className={part.state === 'running' ? 'motion-safe:animate-spin' : ''} />{t(status)}</span>
          </span>
          <span className="vlp-strip" data-original={fromSource}>
            <Strip url={film} start={start} end={end} cover={cover} count={Math.max(4, Math.floor(24 / parts.length))} />
            {parts.length === 1 && note && <span className="vlp-strip-note" role="status">{note}</span>}
            {fromSource && film && <em>{t('原片')}</em>}
            <time>{Number((part.end - part.start).toFixed(2))}s</time>
            {current && <span className="vlp-cursor" style={{ left: Math.max(0, Math.min(99.7, at * 100)) + '%' }} />}
          </span>
          <StatusMeter part={part} disconnected={disconnected} />
        </button>
      })}
    </div>
  </section>
}
