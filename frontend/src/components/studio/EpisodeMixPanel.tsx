import { ScrubField } from '@/components/ui/ScrubField'
import { useEffect, useMemo, useRef, useState } from 'react'
import { nanoid } from 'nanoid'
import { Library, LoaderCircle, Music, Play, Plus, Sparkles, Square, Trash2, Volume2, Waves } from 'lucide-react'
import { uploadAsset } from '@/api/engine'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { useBoardStore } from '@/stores/board'
import { useT } from '@/stores/locale'
import { normalizeMediaUrl } from '@/lib/media'
import { autoCrossfadeMusicCues, pad, timecode, type AudioCue, type ProgramMix, type inspectScene } from '@/lib/episode'
import { filterReferences, loadReferences, referenceMediaUrl, referenceName, type Reference as LibRef } from '@/lib/referenceLibrary'
import { FilmSelect } from './FilmSelect'

type Status = ReturnType<typeof inspectScene>
type CueKind = 'musicCues' | 'ambienceCues' | 'sfxCues'

const note = 'text-xs font-normal leading-5 text-hot'
const round1 = (n: number) => Math.max(0, Math.round(n * 10) / 10)

function cueEnvelope(cue: AudioCue, t: number, total: number) {
  const end = cue.end > 0 ? Math.min(total, cue.end) : total
  if (t < cue.start || t >= end) return 0
  const span = end - cue.start
  if (span <= 0.02) return 0
  const rel = t - cue.start
  const fi = Math.min(cue.fadeIn ?? 0, span / 2)
  const fo = Math.min(cue.fadeOut ?? 0, span / 2)
  let env = 1
  if (fi > 0.01 && rel < fi) env *= Math.sin((rel / fi) * Math.PI * 0.5)
  if (fo > 0.01 && span - rel < fo) env *= Math.sin(((span - rel) / fo) * Math.PI * 0.5)
  return Math.max(0, Math.min(1, env)) * (cue.level / 100)
}

function ContinuousMixPreview({ mix, states, seconds }: { mix: ProgramMix; states: Status[]; seconds: number }) {
  const t = useT()
  const clips = states.flatMap(s => s.rows.map(r => ({ url: r.video?.url, seconds: r.shot.seconds })))
  const ready = clips.length > 0 && clips.every(c => !!c.url)
  const [playing, setPlaying] = useState(false)
  const [clock, setClock] = useState(0)
  const [clipIdx, setClipIdx] = useState(0)
  const videoRef = useRef<HTMLVideoElement>(null)
  const audiosRef = useRef<Array<{ cue: AudioCue; el: HTMLAudioElement }>>([])
  const rafRef = useRef<number>(0)
  const stateRef = useRef({ playing: false, idx: 0, offset: 0, startPerf: 0 })

  const allCues: AudioCue[] = [
    ...(mix.music ? [{ id: '_m', url: mix.music.url, name: mix.music.name, start: 0, end: seconds, level: mix.music.level, fadeIn: 0.08, fadeOut: 0.5 }] : []),
    ...(mix.effects ? [{ id: '_e', url: mix.effects.url, name: mix.effects.name, start: 0, end: seconds, level: mix.effects.level, fadeIn: 0.08, fadeOut: 0.5 }] : []),
    ...(mix.musicCues ?? []),
    ...(mix.ambienceCues ?? []),
    ...(mix.sfxCues ?? []),
  ]

  function stop() {
    stateRef.current.playing = false
    setPlaying(false)
    cancelAnimationFrame(rafRef.current)
    videoRef.current?.pause()
    for (const a of audiosRef.current) {
      a.el.pause()
      a.el.src = ''
    }
    audiosRef.current = []
  }

  useEffect(() => () => stop(), [])

  if (!ready || !allCues.length) return null

  const clipStarts: number[] = []
  clips.forEach((c, i) => clipStarts.push(i ? clipStarts[i - 1] + clips[i - 1].seconds : 0))

  function startPreview() {
    if (playing) { stop(); return }
    stop()
    const pool = allCues.map(cue => {
      const el = new Audio(normalizeMediaUrl(cue.url))
      el.loop = !!cue.loop
      el.preload = 'auto'
      el.volume = 0
      return { cue, el }
    })
    audiosRef.current = pool
    stateRef.current = { playing: true, idx: 0, offset: 0, startPerf: performance.now() }
    setClipIdx(0)
    setClock(0)
    setPlaying(true)
    const v = videoRef.current
    if (v && clips[0]?.url) {
      v.src = normalizeMediaUrl(clips[0].url)
      v.currentTime = 0
      void v.play().catch(() => {})
    }
    const tick = () => {
      if (!stateRef.current.playing) return
      const now = (performance.now() - stateRef.current.startPerf) / 1000
      if (now >= seconds) { stop(); setClock(0); return }
      setClock(now)
      let targetIdx = clips.length - 1
      for (let i = 0; i < clips.length; i++) {
        if (now < clipStarts[i] + clips[i].seconds) { targetIdx = i; break }
      }
      if (targetIdx !== stateRef.current.idx) {
        stateRef.current.idx = targetIdx
        setClipIdx(targetIdx)
        const vid = videoRef.current
        if (vid && clips[targetIdx]?.url) {
          vid.src = normalizeMediaUrl(clips[targetIdx].url!)
          vid.currentTime = Math.max(0, now - clipStarts[targetIdx])
          void vid.play().catch(() => {})
        }
      }
      for (const { cue, el } of audiosRef.current) {
        const vol = cueEnvelope(cue, now, seconds)
        if (vol > 0.001) {
          el.volume = vol
          if (el.paused) {
            const rel = Math.max(0, now - cue.start) + (cue.sourceOffset ?? 0)
            if (Number.isFinite(el.duration) && el.duration > 0) {
              el.currentTime = cue.loop ? rel % el.duration : Math.min(rel, el.duration)
            }
            void el.play().catch(() => {})
          }
        } else if (!el.paused) {
          el.pause()
        }
      }
      rafRef.current = requestAnimationFrame(tick)
    }
    rafRef.current = requestAnimationFrame(tick)
  }

  return <div className="space-y-2 rounded-lg border border-line bg-panel/60 p-3">
    <div className="flex items-center gap-2 text-xs">
      <Button type="button" size="sm" variant={playing ? 'outline' : 'default'} onClick={startPreview}>
        {playing ? <Square size={13} /> : <Play size={13} />}
        {playing ? t('停止预演') : t('连续预演转场')}
      </Button>
      <span className="font-mono text-mute tabular-nums">{timecode(Math.floor(clock))} / {timecode(seconds)} · #{clipIdx + 1}</span>
    </div>
    <video ref={videoRef} playsInline className={playing ? 'max-h-48 w-full rounded-md bg-black object-contain' : 'hidden'} />
  </div>
}

export function EpisodeMixPanel({ mix, states, starts, seconds, locked, change, onUploading }: {
  mix?: ProgramMix
  states: Status[]
  starts: number[]
  seconds: number
  locked: boolean
  change: (mix: ProgramMix) => void
  onUploading: (busy: boolean) => void
}) {
  const t = useT()
  const project = useBoardStore(s => s.projectId)
  const [uploadKind, setUploadKind] = useState<CueKind>()
  const [error, setError] = useState('')
  const [sfxBus, setSfxBus] = useState<CueKind | null>(null)
  const [sfxRows, setSfxRows] = useState<LibRef[] | null>(null)
  const [sfxLoading, setSfxLoading] = useState(false)
  const [sfxQuery, setSfxQuery] = useState('')
  const [importingId, setImportingId] = useState('')
  const current: ProgramMix = mix ?? { smoothDuck: true, loudnorm: true }

  const filteredSfx = useMemo(() => {
    if (!sfxRows) return []
    return filterReferences(sfxRows, sfxQuery, '', '').slice(0, 24)
  }, [sfxRows, sfxQuery])

  async function toggleSfxLibrary(kind: CueKind) {
    if (sfxBus === kind) { setSfxBus(null); return }
    setSfxBus(kind)
    setError('')
    if (!sfxRows && !sfxLoading) {
      setSfxLoading(true)
      try {
        setSfxRows(await loadReferences('sfx'))
      } catch {
        setError(t('音效库加载失败'))
      } finally {
        setSfxLoading(false)
      }
    }
  }

  async function importLibrarySfx(kind: CueKind, row: LibRef) {
    if (importingId || uploadKind || !project) return
    setError('')
    setImportingId(row[0])
    onUploading(true)
    try {
      const mediaUrl = referenceMediaUrl('sfx', row, { large: true })
      if (!mediaUrl) throw new Error()
      const resp = await fetch(mediaUrl, { referrerPolicy: 'no-referrer' })
      if (!resp.ok) throw new Error()
      const blob = await resp.blob()
      const filename = referenceName('sfx', row)
      const asset = await uploadAsset(blob, project, filename)
      if (asset.type !== 'audio') throw new Error()
      const existing = current[kind] ?? []
      const lastEnd = existing.length ? Math.min(seconds, existing[existing.length - 1].end || seconds) : 0
      const isAmb = kind === 'ambienceCues'
      const defaultStart = existing.length && lastEnd < seconds ? Math.max(0, round1(lastEnd - (isAmb ? 1 : 0))) : 0
      const dur = Math.max(1, Math.min(30, Number(row[7]?.d) || 4))
      const cue: AudioCue = {
        id: nanoid(),
        url: asset.url.split(/[?#]/)[0],
        name: row[2] || filename,
        start: defaultStart,
        end: isAmb ? seconds : Math.min(seconds, round1(defaultStart + dur)),
        level: isAmb ? 26 : 65,
        loop: isAmb,
        fadeIn: isAmb ? 1.0 : 0.05,
        fadeOut: isAmb ? 1.2 : 0.15,
      }
      updateList(kind, [...existing, cue])
      setSfxBus(null)
    } catch {
      setError(t('音效导入失败'))
    } finally {
      setImportingId('')
      onUploading(false)
    }
  }

  const sceneOptions: [string, string][] = states.map((s, i) => [
    String(i),
    `SC ${pad(i + 1)} (${timecode(starts[i])}–${timecode(starts[i] + s.seconds)})`,
  ])

  function updateList(kind: CueKind, next: AudioCue[]) {
    change({ ...current, [kind]: next.length ? next : undefined })
  }

  async function addCue(kind: CueKind, file: File) {
    if (uploadKind || !project) return
    setError('')
    setUploadKind(kind)
    onUploading(true)
    try {
      const asset = await uploadAsset(file, project)
      if (asset.type !== 'audio') throw new Error()
      const existing = current[kind] ?? []
      const lastEnd = existing.length ? Math.min(seconds, existing[existing.length - 1].end || seconds) : 0
      const isMusic = kind === 'musicCues'
      const isAmb = kind === 'ambienceCues'
      const defaultStart = existing.length && lastEnd < seconds ? Math.max(0, round1(lastEnd - (isMusic ? 2 : 1))) : 0
      const cue: AudioCue = {
        id: nanoid(),
        url: asset.url.split(/[?#]/)[0],
        name: file.name,
        start: defaultStart,
        end: kind === 'sfxCues' ? Math.min(seconds, round1(defaultStart + 4)) : seconds,
        level: isMusic ? 38 : isAmb ? 26 : 65,
        loop: isMusic || isAmb,
        fadeIn: isMusic ? 1.5 : isAmb ? 1.0 : 0.05,
        fadeOut: isMusic ? 2.5 : isAmb ? 1.2 : 0.15,
      }
      updateList(kind, [...existing, cue])
    } catch {
      setError(t('音轨上传失败，请使用 MP3 或 WAV'))
    } finally {
      setUploadKind(undefined)
      onUploading(false)
    }
  }

  const sections: Array<{ kind: CueKind; title: string; desc: string; icon: typeof Music }> = [
    { kind: 'musicCues', title: t('连续背景音乐'), desc: t('支持多段情绪曲目、无缝循环和跨场 J/L-Cut 交叉淡化，切镜绝不断音。'), icon: Music },
    { kind: 'ambienceCues', title: t('场景环境底噪'), desc: t('按场次铺设连续环境声（雨夜/室内/街头），场间自动淡入淡出。'), icon: Waves },
    { kind: 'sfxCues', title: t('拟音与转场音效'), desc: t('按时间码放置脚步、开门或转场冲击音（Riser/Boom），自然桥接剪辑点。'), icon: Volume2 },
  ]

  return <fieldset disabled={locked || !!uploadKind} className="min-w-0 space-y-4 rounded-xl border border-line p-4 text-xs">
    <div className="space-y-1">
      <strong className="text-sm">{t('整集配乐与四总线混音')}</strong>
      <p className="leading-5 text-mute">{t('独立于单镜切分，在同期对白、固定配音和静音模式下均连续播放，不再因切镜生硬停止。')}</p>
    </div>

    <div className="grid gap-2 sm:grid-cols-2">
      <Switch checked={current.smoothDuck !== false} label={t('对白平滑闪避')}
        description={t('人声响起自动压低配乐，句间停顿不抽吸。')}
        onChange={smoothDuck => change({ ...current, smoothDuck })} />
      <Switch checked={!!current.loudnorm} label={t('广播级响度统一')}
        description={t('统一母带至 -16 LUFS，全剧音量一致。')}
        onChange={loudnorm => change({ ...current, loudnorm })} />
    </div>

    {sections.map(({ kind, title, desc, icon: Icon }) => {
      const cues = current[kind] ?? []
      const isSfx = kind === 'sfxCues'
      const isMusic = kind === 'musicCues'
      return <div key={kind} className="space-y-2.5 border-t border-line pt-3">
        <div className="flex flex-wrap items-center gap-2">
          <Icon size={14} className="shrink-0 text-mark" />
          <span className="flex-1 font-semibold">{title} <span className="font-mono text-mute">({cues.length})</span></span>
          {isMusic && cues.length >= 2 && <Button type="button" size="sm" variant="outline"
            onClick={() => updateList(kind, autoCrossfadeMusicCues(cues, seconds))}>
            <Sparkles size={12} />{t('一键跨场衔接')}
          </Button>}
          {!isMusic && <Button type="button" size="sm" variant={sfxBus === kind ? 'default' : 'outline'}
            onClick={() => void toggleSfxLibrary(kind)}>
            <Library size={12} />{t('音效库')}
          </Button>}
          <label className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-line px-2.5 py-1 font-medium hover:border-mark focus-within:bg-mark/10">
            <Plus size={12} />{uploadKind === kind ? t('上传中') : t('添加音轨')}
            <input aria-label={title} type="file" accept=".mp3,.wav" className="sr-only"
              onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void addCue(kind, f) }} />
          </label>
        </div>
        {sfxBus === kind && <div className="space-y-2 rounded-lg border border-line bg-panel/60 p-3">
          <Input value={sfxQuery} onChange={e => setSfxQuery(e.target.value)}
            placeholder={t('搜索内置音效（如：雨声、脚步、转场、开门）')} />
          {sfxLoading ? <div className="flex items-center gap-2 py-2 text-mute"><LoaderCircle size={13} className="animate-spin" />{t('加载中')}</div>
            : <div className="max-h-56 space-y-1.5 overflow-y-auto pr-1">
              {filteredSfx.map(row => {
                const media = referenceMediaUrl('sfx', row, { large: true })
                const busyItem = importingId === row[0]
                return <div key={row[0]} className="space-y-1 rounded-md border border-line bg-sheet p-2">
                  <div className="flex items-center gap-2">
                    <span className="min-w-0 flex-1 truncate font-medium" title={row[2]}>{row[2]} <span className="font-normal text-mute">· {row[1]}</span></span>
                    <Button type="button" size="sm" variant="outline" disabled={!!importingId}
                      onClick={() => void importLibrarySfx(kind, row)}>
                      {busyItem ? <LoaderCircle size={12} className="animate-spin" /> : <Plus size={12} />}
                      {busyItem ? t('导入中') : t('导入')}
                    </Button>
                  </div>
                  {media && <audio className="h-7 w-full" src={media} preload="none" controls />}
                </div>
              })}
            </div>}
        </div>}
        {!cues.length && <p className="leading-5 text-mute">{desc}</p>}
        {cues.map((cue, idx) => {
          const patchCue = (patch: Partial<AudioCue>) => updateList(kind, cues.map(c => c.id === cue.id ? { ...c, ...patch } : c))
          const startScene = Math.max(0, starts.findLastIndex(st => st <= cue.start + 0.01))
          const endScene = Math.max(startScene, starts.findLastIndex((st, i) => st + states[i].seconds <= (cue.end || seconds) + 0.01))
          return <div key={cue.id} className="space-y-2 rounded-lg border border-line bg-sheet p-3">
            <div className="flex items-center gap-2">
              <span className="font-mono text-mute">#{idx + 1}</span>
              <span className="min-w-0 flex-1 truncate font-medium" title={cue.name}>{cue.name}</span>
              <button type="button" className="text-mute hover:text-hot" aria-label={t('移除')}
                onClick={() => updateList(kind, cues.filter(c => c.id !== cue.id))}><Trash2 size={14} /></button>
            </div>
            <audio className="h-8 w-full" src={normalizeMediaUrl(cue.url)} preload="none" controls />
            {!isSfx && states.length > 1 && <div className="grid grid-cols-2 gap-2">
              <label className="grid gap-1 text-mute">{t('起始场次')}
                <FilmSelect label={t('起始场次')} value={String(startScene)} options={sceneOptions}
                  onChange={v => {
                    const si = Number(v)
                    const nextStart = starts[si] ?? 0
                    const nextEnd = Math.max(nextStart + 1, cue.end || seconds)
                    patchCue({ start: nextStart, end: Math.min(seconds, nextEnd) })
                  }} />
              </label>
              <label className="grid gap-1 text-mute">{t('结束场次')}
                <FilmSelect label={t('结束场次')} value={String(endScene)} options={sceneOptions}
                  onChange={v => {
                    const ei = Number(v)
                    const nextEnd = Math.min(seconds, (starts[ei] ?? 0) + (states[ei]?.seconds ?? 0))
                    patchCue({ end: Math.max(cue.start + 1, nextEnd) })
                  }} />
              </label>
            </div>}
            <div className="grid gap-2 [grid-template-columns:repeat(auto-fit,minmax(min(100%,132px),1fr))]">
              <ScrubField compact label={t('入点 (s)')} min={0} max={Math.max(0, seconds - 0.5)} step={0.5} value={cue.start}
                onChange={start => patchCue({ start, end: cue.end > 0 && cue.end <= start ? Math.min(seconds, round1(start + 1)) : cue.end })} />
              <ScrubField compact label={t('出点 (s)')} min={round1(cue.start + 0.5)} max={seconds} step={0.5} value={cue.end || seconds}
                onChange={end => patchCue({ end })} />
              <ScrubField compact label={t('淡入 (s)')} min={0} max={15} step={0.5} value={cue.fadeIn ?? 0}
                onChange={fadeIn => patchCue({ fadeIn })} />
              <ScrubField compact label={t('淡出 (s)')} min={0} max={15} step={0.5} value={cue.fadeOut ?? 0}
                onChange={fadeOut => patchCue({ fadeOut })} />
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {!isSfx && <>
                <Button type="button" size="sm" variant="outline"
                  onClick={() => patchCue({ start: Math.max(0, round1(cue.start - 1.5)), fadeIn: Math.max(cue.fadeIn ?? 0, 1.5) })}>
                  {t('J-Cut 提前渐入')}
                </Button>
                <Button type="button" size="sm" variant="outline"
                  onClick={() => patchCue({ end: Math.min(seconds, round1((cue.end || seconds) + 2.5)), fadeOut: Math.max(cue.fadeOut ?? 0, 2.5) })}>
                  {t('L-Cut 延后淡出')}
                </Button>
              </>}
              <label className="ml-auto inline-flex cursor-pointer items-center gap-1.5 text-mute">
                <input type="checkbox" checked={!!cue.loop} onChange={e => patchCue({ loop: e.target.checked })} className="accent-mark" />
                {t('无缝循环')}
              </label>
            </div>
            <ScrubField label={t('音量')} aria-label={cue.name + ' · ' + t('音量')} min={0} max={100}
              value={cue.level} suffix="%" onChange={level => patchCue({ level })} />
          </div>
        })}
      </div>
    })}

    <ContinuousMixPreview mix={current} states={states} seconds={seconds} />
    {error && <p role="alert" className={note}>{error}</p>}
  </fieldset>
}
