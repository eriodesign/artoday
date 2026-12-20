import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { AudioLines, Check, ChevronDown, Columns2, Expand, Link2, Loader2, Minimize, Pause, Play, RotateCcw, Volume2, VolumeX } from 'lucide-react'
import { Brand } from '@/components/brand/Brand'
import { LanguageSwitcher } from '@/components/ui/LanguageSwitcher'
import { detectBrowserLocale, intlLocaleFor } from '@/i18n'
import { useLocale, useLocaleStore, useT } from '@/stores/locale'
import './styles/viralShare.css'

type Side = 'source' | 'result'
type View = Side | 'both'
const sides = ['source', 'result'] as const
const clock = (sec: number) => [Math.floor(sec / 60), Math.floor(sec % 60)]
  .map(n => String(n).padStart(2, '0')).join(':') + '.' + String(Math.floor(sec * 100) % 100).padStart(2, '0')

function RoomHeader({ children }: { children?: ReactNode }) {
  const t = useT()
  return <header className="vs-header">
    <Brand to={null} size="sm" />
    <span className="vs-eyebrow">{t('放映室')}</span>
    <LanguageSwitcher variant="compact" className="vs-language" label={t('切换语言')} />
    {children}
  </header>
}

export default function PublicViralShare() {
  const t = useT()
  const ready = useLocaleStore(s => s.ready)
  const [tag, setTag] = useState('')
  const [failed, setFailed] = useState(false)
  useLayoutEffect(() => {
    void useLocaleStore.getState().init(detectBrowserLocale('en'))
  }, [])
  useEffect(() => {
    const previous = document.title
    const robots = document.createElement('meta')
    robots.name = 'robots'
    robots.content = 'noindex,nofollow,noarchive'
    document.head.append(robots)
    let controller: AbortController | undefined
    async function load() {
      controller?.abort()
      controller = new AbortController()
      const { signal } = controller
      setFailed(false)
      setTag('')
      try {
        const token = location.hash.slice(1)
        if (!token || token.length > 128) throw new Error()
        const res = await fetch('/api/viral-share', {
          method: 'POST', credentials: 'same-origin', cache: 'no-store', signal,
          headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token }),
        })
        const key = res.ok && (await res.json()).data?.tag
        if (!/^[0-9a-f]{24}$/.test(key)) throw new Error()
        if (!signal.aborted) setTag(key)
      } catch {
        if (!signal.aborted) setFailed(true)
      }
    }
    void load()
    window.addEventListener('hashchange', load)
    return () => {
      controller?.abort()
      window.removeEventListener('hashchange', load)
      robots.remove()
      document.title = previous
    }
  }, [])
  useEffect(() => {
    if (ready && (tag || failed)) document.title = t('放映室') + ' · Artoday'
  }, [ready, t, tag, failed])

  return <main className="vs-page" data-theme="dark">
    {ready && tag ? <Comparison key={tag} tag={tag} /> : <div className="vs-room">
      {ready && <RoomHeader />}
      <div className="vs-message" role="status">
        {ready && failed ? <><h1>{t('此分享已失效或暂时无法访问')}</h1>
          <button onClick={() => location.reload()}><RotateCcw size={15} />{t('重新加载')}</button></>
          : <Loader2 className="animate-spin" aria-label={t('加载中')} />}
      </div>
    </div>}
  </main>
}

function Comparison({ tag }: { tag: string }) {
  const t = useT()
  const locale = useLocale()
  const speedFormat = useMemo(() => new Intl.NumberFormat(intlLocaleFor(locale)), [locale])
  const videos = useRef<Partial<Record<Side, HTMLVideoElement>>>({})
  const room = useRef<HTMLDivElement>(null)
  const [view, setView] = useState<View>('both')
  const [sound, setSound] = useState<Side | null>('result')
  const [rate, setRate] = useState(1)
  const [full, setFull] = useState(false)
  const [copied, setCopied] = useState(false)
  const [playing, setPlaying] = useState(false)
  const [time, setTime] = useState(0)
  const [error, setError] = useState(false)
  const [meta, setMeta] = useState<Partial<Record<Side, { length: number; w: number; h: number }>>>({})
  const duration = meta.source && meta.result ? Math.max(meta.source.length, meta.result.length) : 0
  const master = (meta.source?.length ?? 0) > (meta.result?.length ?? 0) ? 'source' : 'result'
  const [source, result] = [t('原片'), t('成片')]
  const names = { source, result, both: t('双屏') }
  const audioNames = { source: t('听原片'), result: t('听成片') }
  const playLabel = t(playing ? '暂停' : view === 'both' ? '同步播放' : '播放')
  const copyLabel = t(copied ? '已复制链接' : '复制链接')

  function seek(at: number) {
    if (!duration) return
    const next = Math.max(0, Math.min(at, duration))
    for (const side of sides) {
      const video = videos.current[side]!
      video.currentTime = Math.min(next, video.duration)
    }
    setTime(next)
  }

  function pause() {
    for (const video of Object.values(videos.current)) video.pause()
    setPlaying(false)
  }

  function toggle() {
    if (!duration || error) return
    if (playing) return pause()
    if (time >= duration - .02) seek(0)
    setPlaying(true)
    for (const side of sides) {
      const video = videos.current[side]!
      video.playbackRate = rate
      if (video.currentTime < video.duration) {
        video.play().catch(err => { if (err.name !== 'AbortError') pause() })
      }
    }
  }

  useEffect(() => {
    if (!playing) return
    // Follow the longer clip in seconds. Freeze the shorter one on its last
    // frame, without changing either track's pitch or stretching its timing.
    let frame = 0
    const lead = videos.current[master]!
    const follower = videos.current[master === 'source' ? 'result' : 'source']!
    const tick = () => {
      if (lead.ended) {
        pause()
        setTime(duration)
        return
      }
      if (!lead.seeking && !follower.seeking) {
        const at = lead.currentTime
        setTime(at)
        const diff = Math.min(at, follower.duration) - follower.currentTime
        if (Math.abs(diff) > .095 && follower.readyState >= 1) follower.currentTime += diff
        if (at < follower.duration && follower.paused && !lead.paused) follower.play().catch(pause)
      }
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [playing, master, duration])

  useEffect(() => {
    const onFull = () => setFull(document.fullscreenElement === room.current)
    const stop = () => { if (document.hidden) pause() }
    document.addEventListener('fullscreenchange', onFull)
    document.addEventListener('visibilitychange', stop)
    return () => {
      document.removeEventListener('fullscreenchange', onFull)
      document.removeEventListener('visibilitychange', stop)
    }
  }, [])

  function changeView(mode: View) {
    setView(mode)
    if (mode !== 'both' && sound) setSound(mode)
  }
  function listen(side: Side) {
    setSound(sound === side ? null : side)
  }
  async function copy() {
    try {
      await navigator.clipboard.writeText(location.href)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 2000)
    } catch {
      window.prompt(t('请手动复制链接'), location.href)
    }
  }

  const ratio = Math.max(...(view === 'both' ? sides : [view]).map(side => {
    const m = meta[side]
    return m?.h ? m.w / m.h : 9 / 16
  }))
  return <div className="vs-room" ref={room} data-view={view} onKeyDown={e => {
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault()
      seek(time + (e.key === 'ArrowLeft' ? -.25 : .25))
    }
  }}>
    <RoomHeader>
      <button onClick={copy} className="vs-copy" title={copyLabel} aria-label={copyLabel}>
        {copied ? <Check /> : <Link2 />}<span aria-live="polite">{copyLabel}</span>
      </button>
    </RoomHeader>
    <div className="vs-deck" data-portrait={ratio < .8}>
      <div className="vs-title">
        <h1>{t('原片与成片')}</h1>
        <div className="vs-views" role="group" aria-label={t('对比')}>
          {(['both', ...sides] as const).map(mode =>
            <button key={mode} aria-pressed={view === mode} onClick={() => changeView(mode)}>
              {mode === 'both' && <Columns2 size={14} />}{names[mode]}
            </button>)}
        </div>
      </div>

      <div className="vs-stage" style={{ '--vs-ratio': ratio } as React.CSSProperties}>
        {sides.map((side, i) => {
          const m = meta[side]
          const audible = side === sound
          return <section key={side} aria-label={names[side]} className="vs-track" data-hidden={view !== 'both' && view !== side}>
            <div className="vs-label">
              <b>{i ? 'B' : 'A'}</b><strong>{names[side]}</strong>
              {m && <span>{m.w} × {m.h}</span>}
              <button onClick={() => listen(side)} title={audioNames[side]} aria-label={audioNames[side]} aria-pressed={audible}>
                {audible ? <Volume2 /> : <VolumeX />}
              </button>
            </div>
            <button className="vs-frame" onClick={toggle} disabled={!duration || error} aria-label={playLabel + ' · ' + names[side]}>
              <video playsInline preload="auto" disablePictureInPicture muted={!audible}
                ref={v => { if (v) videos.current[side] = v; else delete videos.current[side] }}
                src={`/api/viral-share/media?tag=${tag}&clip=${side}`}
                onLoadedMetadata={e => {
                  const { duration: length, videoWidth: w, videoHeight: h } = e.currentTarget
                  if (!Number.isFinite(length) || length <= 0 || !w || !h) return setError(true)
                  setMeta(prev => ({ ...prev, [side]: { length, w, h } }))
                }}
                onError={() => { pause(); setError(true) }}
                onPause={e => { if (playing && side === master && !e.currentTarget.ended) pause() }} />
              {!m && !error && <Loader2 size={20} className="animate-spin" />}
            </button>
          </section>
        })}
        {error && <div className="vs-error" role="alert">
          <p>{t('视频暂时无法播放，请重新加载')}</p>
          <button onClick={() => location.reload()}><RotateCcw />{t('重新加载')}</button>
        </div>}
      </div>

      <div className="vs-console">
        <div className="vs-transport">
          <button className="vs-play" onClick={toggle} disabled={!duration || error} title={playLabel} aria-label={playLabel}>
            {playing ? <Pause fill="currentColor" /> : time >= duration && duration ? <RotateCcw /> : <Play fill="currentColor" />}
          </button>
          <div className="vs-clock"><b>{clock(time)}</b><span>/</span>{clock(duration)}</div>
          <div className="vs-sync"><AudioLines />{sound ? audioNames[sound] : t('静音')}</div>
          <label className="vs-speed">
            <select aria-label={t('播放速度')} value={rate} onChange={e => {
              const next = Number(e.target.value)
              setRate(next)
              for (const video of Object.values(videos.current)) video.playbackRate = next
            }}>
              {[.5, .75, 1, 1.25, 1.5, 2].map(n => <option key={n} value={n}>{speedFormat.format(n)}×</option>)}
            </select><ChevronDown className="pointer-events-none" />
          </label>
          {document.fullscreenEnabled && <button className="vs-full" aria-label={t(full ? '退出全屏' : '全屏')}
            onClick={() => { void (full ? document.exitFullscreen() : room.current?.requestFullscreen())?.catch(() => {}) }}>
            {full ? <Minimize /> : <Expand />}
          </button>}
        </div>
        <div className="vs-scrub" style={{ '--vs-progress': (duration ? time * 100 / duration : 0) + '%' } as React.CSSProperties}>
          <input type="range" aria-label={t('播放进度')} aria-valuetext={clock(time)} min={0} max={duration || 1} step={0.01}
            disabled={!duration || error} value={time} onChange={e => seek(Number(e.target.value))} />
        </div>
      </div>
    </div>
  </div>
}
