import { ScrubField } from '@/components/ui/ScrubField'
import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { AudioLines, LoaderCircle, Sparkles, Square } from 'lucide-react'
import type { Performance } from '@/lib/speechDirection'
import { uploadAsset } from '@/api/engine'
import { useAuthStore } from '@/stores/auth'
import { useBoardStore } from '@/stores/board'
import { useEngineStore } from '@/stores/engine'
import type { AudioBed, Episode, EpisodeShot, Reference } from '@/lib/episode'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { normalizeMediaUrl } from '@/lib/media'
import { effectiveRoleModel, supports } from '@/lib/creationDefaults'
import { modelDisplay } from '@/lib/models'
import { type dialogueFinish, distinctCast, isCloudVoice, readDialogue, shotCue, toggleDubbing, validVoiceForLanguage, type Cue, type VoiceMenu } from '@/lib/episodeVoices'
import { DIALOGUE_LIMIT } from '@/lib/drama'
import http from '@/lib/http'
import { useT } from '@/stores/locale'
import { FilmSelect } from './FilmSelect'
import { ModelPicker } from './ModelPicker'

type Language = Episode['language']
type Speech = Pick<Cue, 'voice' | 'line'> & { language: Language; seconds: number; delivery?: string; speech_model?: string }
const note = 'text-xs font-normal leading-5 text-hot'

export function useVoiceMenu() {
  const userId = useAuthStore(s => s.user?.id)
  return useQuery({
    queryKey: ['episode-voices', userId], queryFn: () => http.get<never, VoiceMenu>('/episode-voices', { working: false }),
    staleTime: 60_000, retry: false,
  })
}

function useSpeech(speech?: Speech, enabled = false) {
  return useQuery({
    queryKey: ['episode-audio', speech],
    queryFn: ({ signal }) => http.post<never, { src: string }>('/episode-voices/preview', speech, { signal, working: false, timeout: 60_000 }),
    gcTime: 60_000, staleTime: Infinity, retry: false, enabled: !!speech && enabled,
  })
}

export function voiceName(id: string, labels?: Record<string, string>) {
  if (labels?.[id]) return labels[id]
  if (id.startsWith('minimax:custom:')) return 'MiniMax · ' + id.slice('minimax:custom:'.length)
  if (id.startsWith('minimax:')) return 'MiniMax · ' + id.slice('minimax:'.length)
  if (id.startsWith('elevenlabs:custom:')) return 'ElevenLabs · ' + id.slice('elevenlabs:custom:'.length)
  if (id.startsWith('elevenlabs:')) return 'ElevenLabs · ' + id.slice('elevenlabs:'.length)
  const name = id.split('_')[1] || id
  return name.charAt(0).toUpperCase() + name.slice(1)
}

function Audition({ speech }: { speech: Speech }) {
  const t = useT()
  const query = useSpeech(speech)
  const audio = useRef<HTMLAudioElement>(null)
  const [playing, setPlaying] = useState(false)
  const [failed, setFailed] = useState(false)
  async function audition() {
    const player = audio.current
    if (!player) return
    if (playing) { player.pause(); return }
    setFailed(false)
    const data = query.data ?? (await query.refetch()).data
    if (!data || player !== audio.current) return
    player.src = data.src
    try { await player.play() } catch { setFailed(true) }
  }
  return <>
    <audio ref={audio} onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} />
    <button type="button" disabled={query.isFetching} onClick={audition}
      className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg bg-panel px-3 text-xs font-semibold hover:bg-lime/25 disabled:opacity-60">
      {query.isFetching ? <LoaderCircle size={15} className="animate-spin" /> : playing ? <Square size={13} /> : <AudioLines size={15} />}
      {playing ? t('停止') : t('试听')}
    </button>
    {(query.error || failed) && <p className={note + ' basis-full'} role="alert">{query.error?.message || t('固定配音服务不可用')}</p>}
  </>
}

export function DramaModel({ value, change }: { value: string; change: (videoModel: string) => void }) {
  const t = useT()
  return <div className="space-y-2">
    <div>{t('视频模型')}</div>
    <ModelPicker modalities={['video']} filter={m => supports(m, 'video')} value={value ? [value] : []} onChange={codes => change(codes[0] ?? '')}
      resolution="720p" showPrice={false} fieldLabel={t('视频模型')} />
  </div>
}

export function FilmAudioModels({ data, patch, locked = false }: {
  data: Episode; patch: (change: Partial<Episode>) => void; locked?: boolean
}) {
  const t = useT()
  const models = useEngineStore(s => s.models)
  const defaults = useEngineStore(s => s.defaults)
  const settings = useAuthStore(s => s.user?.creation_defaults)
  const speechList = models.filter(m => supports(m, 'speech'))
  const lipsyncList = models.filter(m => supports(m, 'lipsync'))
  if (!speechList.length && !lipsyncList.length) return null
  const speechDefault = effectiveRoleModel('speech', models, defaults, settings?.personal, settings?.platform)
  const lipsyncDefault = effectiveRoleModel('lipsync', models, defaults, settings?.personal, settings?.platform)
  return <fieldset disabled={locked} className="min-w-0 space-y-3 rounded-xl border border-line p-3 text-xs font-normal">
    <div className="flex items-center justify-between gap-2">
      <strong className="font-semibold">{t('语音与口型模型')}</strong>
      <Link to="/settings" className="text-mute underline-offset-2 hover:text-mark hover:underline">{t('设置默认模型')}</Link>
    </div>
    {speechList.length > 0 && <div className="space-y-1.5">
      <div className="font-medium">{t('语音合成模型')}</div>
      <ModelPicker modalities={['audio']} filter={m => supports(m, 'speech')}
        value={data.speechModel ? [data.speechModel] : []}
        onChange={codes => patch({ speechModel: codes[0] || undefined })}
        autoLabel={t('跟随设置默认')}
        autoHint={speechDefault ? modelDisplay(speechDefault) : t('在设置中配置默认语音合成模型')}
        showPrice fieldLabel={t('语音合成模型')} />
    </div>}
    {lipsyncList.length > 0 && <div className="space-y-1.5">
      <div className="font-medium">{t('口型同步模型')}</div>
      <ModelPicker modalities={['video']} filter={m => supports(m, 'lipsync')}
        value={data.lipsyncModel ? [data.lipsyncModel] : []}
        onChange={codes => patch({ lipsyncModel: codes[0] || undefined })}
        autoLabel={t('跟随设置默认')}
        autoHint={lipsyncDefault ? modelDisplay(lipsyncDefault) : t('在设置中配置默认口型同步模型')}
        showPrice fieldLabel={t('口型同步模型')} />
    </div>}
  </fieldset>
}

export function SoundMode({ data, patch }: { data: Episode; patch: (change: Partial<Episode>) => void }) {
  const t = useT()
  const menu = useVoiceMenu()
  const ready = menu.data?.available && !!menu.data.voices[data.language]?.length
  const mode = data.dubbing ? 'dub' : data.audio ? 'native' : 'silent'
  return <div className="space-y-2 rounded-xl border border-line p-3">
    <div className="flex gap-1 rounded-lg bg-panel p-1" role="group" aria-label={t('声音模式')}>
      {([['native', t('同期对白')], ['dub', t('固定旁白')], ['silent', t('静音')]] as const).map(([id, title]) =>
        <button key={id} type="button" aria-pressed={mode === id} disabled={id === 'dub' && !ready && !data.dubbing}
          className="flex-1 rounded-md px-1 py-2 text-xs font-medium text-mute hover:text-mark disabled:opacity-40 aria-pressed:bg-sheet aria-pressed:text-mark aria-pressed:shadow-sm"
          onClick={() => mode !== id && patch({ ...toggleDubbing(data, id === 'dub'), audio: id !== 'silent' })}>
          {title}
        </button>)}
    </div>
    <p className="text-xs font-normal leading-5 text-mute">
      {data.dubbing
        ? (data.dubbingLipsync ? t('每个角色使用独立云端音色，导出时自动通过云端 Sync Lipsync 匹配唇形。')
          : t('每个角色使用独立音色。审核和导出时替换原声，不做口型同步。'))
        : data.audio ? t('让角色在镜头里开口说话。请选择支持同步生成声音的视频模型。') : t('生成无声画面，字幕可单独开启。')}
    </p>
    {data.dubbing && (menu.data?.cloud?.lipsync || data.dubbingLipsync) && (
      <Switch checked={!!data.dubbingLipsync} label={t('开启云端口型同步（Sync Lipsync）')}
        description={t('导出时由云端 Sync Lipsync 为画内说话镜头匹配唇形，画外音保持纯配音。')}
        onChange={dubbingLipsync => patch({ dubbingLipsync, ...(data.lipsyncModel === 'local' ? { lipsyncModel: undefined } : {}) })} />
    )}
    {data.audio && !data.dubbing && menu.data?.sync && <p className="text-xs leading-5 text-mute">
      {t('审核后可在「成片导出」中固定角色音色并同步口型。')}
    </p>}
    {!menu.isPending && !ready && <p className="text-xs font-normal leading-5 text-mute">
      {menu.data?.available ? t('固定配音支持普通话和英语。') : t('固定配音服务不可用')}
    </p>}
    {data.dubbing && !distinctCast(data) && <p className={note}>{t('请为每个角色设置不同的名字和音色。')}</p>}
  </div>
}

export function VoicePicker({ data, actor, onChange }: { data: Episode; actor: Reference; onChange: (voiceId: string) => void }) {
  const t = useT()
  const menu = useVoiceMenu().data
  const choices = menu?.voices[data.language] ?? []
  const labels = menu?.labels
  const voice = actor.voiceId || ''
  const line = data.language === 'zh' ? '下一站，去看看明天的日出。' : 'At the next stop, let’s watch the sunrise.'
  const [designing, setDesigning] = useState(false)
  const [designErr, setDesignErr] = useState('')
  const [previewSrc, setPreviewSrc] = useState('')

  const minimax = choices.filter(v => v.startsWith('minimax:'))
  const eleven = choices.filter(v => v.startsWith('elevenlabs:'))
  const kokoro = (minimax.length || eleven.length) ? [] : choices.filter(v => !isCloudVoice(v))
  const customMinimax = voice.startsWith('minimax:custom:') && !choices.includes(voice)
  const customEleven = voice.startsWith('elevenlabs:custom:') && !choices.includes(voice)
  const groups = [
    ...(kokoro.length ? ['f', 'm'].map(gender => ({
      label: gender === 'f' ? t('女声') : t('男声'),
      options: kokoro.filter(v => v[1] === gender).sort().map((id): [string, string, boolean] =>
        [id, voiceName(id, labels), data.cast.some(r => r !== actor && r.voiceId === id)]),
    })) : []),
    ...(minimax.length || customMinimax ? [{
      label: t('云端人设音色 · MiniMax'),
      options: [...(customMinimax ? [voice] : []), ...minimax].map((id): [string, string, boolean] =>
        [id, voiceName(id, labels), data.cast.some(r => r !== actor && r.voiceId === id)]),
    }] : []),
    ...(eleven.length || customEleven ? [{
      label: t('云端多语种音色 · ElevenLabs'),
      options: [...(customEleven ? [voice] : []), ...eleven].map((id): [string, string, boolean] =>
        [id, voiceName(id, labels), data.cast.some(r => r !== actor && r.voiceId === id)]),
    }] : []),
  ]
  const active = choices.includes(voice) || customMinimax || customEleven

  async function designByPersona() {
    if (designing || !actor.voice.trim()) return
    setDesigning(true)
    setDesignErr('')
    try {
      const res = await http.post<never, { voice_id: string; src: string }>('/episode-voices/design',
        { prompt: actor.voice.trim(), preview_text: line }, { working: false, timeout: 60_000 })
      if (res?.voice_id) {
        onChange(res.voice_id)
        setPreviewSrc(res.src || '')
      }
    } catch (e) {
      setDesignErr(e instanceof Error ? e.message : t('按人设生成音色失败'))
    } finally {
      setDesigning(false)
    }
  }

  return <div className="space-y-2">
    <div className="flex flex-wrap items-center gap-2">
      <FilmSelect className="flex-1" label={t('角色音色')} value={active ? voice : ''} onChange={onChange}
        options={[['', t('选择音色')]]} groups={groups} />
      {menu?.available && validVoiceForLanguage(voice, data.language) && active &&
        <Audition key={voice + (data.speechModel || '')} speech={{
          language: data.language, voice, line, seconds: 6,
          ...(data.speechModel ? { speech_model: data.speechModel } : {}),
        }} />}
    </div>
    {menu?.cloud?.design && <div className="flex flex-wrap items-center gap-2">
      <button type="button" disabled={designing || !actor.voice.trim()} onClick={designByPersona}
        className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line bg-sheet px-2.5 text-xs font-medium hover:border-mark disabled:opacity-50">
        {designing ? <LoaderCircle size={13} className="animate-spin" /> : <Sparkles size={13} />}
        {t('按声线人设生成专属 Voice ID')}
      </button>
      {!actor.voice.trim() && <span className="text-xs text-mute">{t('先在上方填写声线人设描述')}</span>}
      {designErr && <p className={note + ' basis-full'} role="alert">{designErr}</p>}
      {previewSrc && <audio className="h-8 w-full" src={previewSrc} controls />}
    </div>}
  </div>
}

export function DeliveryControls({ shot, change }: { shot: Performance; change: (p: Performance) => void }) {
  const t = useT()
  return <div className="flex w-full flex-wrap items-center gap-2">
    <FilmSelect className="w-[40%] max-w-36" label={t('对白位置')} value={shot.offscreen ? 'off' : 'on'}
      options={[['on', t('画内对白')], ['off', t('画外音')]]} onChange={v => change({ offscreen: v === 'off' })} />
    <Input className="min-w-32 flex-1" aria-label={t('表演提示')} maxLength={140}
      value={shot.delivery || ''} onChange={e => change({ delivery: e.target.value })}
      placeholder={t('语气与停顿，例如压低声音，停一下再追问')} />
  </div>
}

export function DialogueEditor({ data, shot, change }: { data: Episode; shot: EpisodeShot; change: (p: Partial<EpisodeShot>) => void }) {
  const t = useT()
  const menu = useVoiceMenu().data
  const cue = shotCue(data, shot)
  const parsed = shot.speakerId ? shot : readDialogue(data, shot.dialogue)
  const cloudVoice = isCloudVoice(cue?.voice)
  return <div className="flex flex-wrap items-center gap-2">
    {!!data.cast.length && <FilmSelect className="w-[40%] max-w-36" label={t('说话角色')} value={parsed.speakerId || ''}
      onChange={id => change({ speakerId: id || undefined, dialogue: parsed.dialogue })}
      options={[['', t('说话角色')], ...data.cast.map((r, i): [string, string] =>
        [r.id, (r.name || t('角色') + ' ' + (i + 1)) + (data.dubbing && r.voiceId ? ' · ' + voiceName(r.voiceId, menu?.labels) : '')])]} />}
    <Input className="min-w-32 flex-1" value={parsed.dialogue} aria-label={t('对白')} maxLength={DIALOGUE_LIMIT}
      placeholder={data.dubbing ? t('只填台词，留空则静音') : t('对白')} onChange={e => {
        const dialogue = e.target.value
        const pasted = readDialogue(data, dialogue)
        change(pasted.speakerId && pasted.dialogue !== dialogue ? pasted : { dialogue, speakerId: parsed.speakerId })
      }} />
    {((data.audio && !data.dubbing) || cloudVoice) && !!shot.dialogue.trim() && <DeliveryControls shot={shot} change={change} />}
    {cue && <Audition key={JSON.stringify([cue, shot.seconds, cloudVoice ? shot.delivery : '', data.speechModel || ''])}
      speech={{
        language: data.language, seconds: shot.seconds, line: cue.line, voice: cue.voice,
        ...(cloudVoice && shot.delivery ? { delivery: shot.delivery } : {}),
        ...(data.speechModel ? { speech_model: data.speechModel } : {}),
      }} />}
  </div>
}

// Source clips are never modified. During review, follow the video clock,
// including seeking and pauses, with the same offline voice as the master.
export function ReviewClip({ src, cue, data, seconds, onPlay, className }: {
  src: string; cue?: Cue; data: Episode; seconds: number; onPlay?: (ok: boolean) => void; className: string
}) {
  const t = useT()
  const query = useSpeech(cue && {
    language: data.language, seconds, line: cue.line, voice: cue.voice,
    ...(data.speechModel ? { speech_model: data.speechModel } : {}),
  }, true)
  const audio = useRef<HTMLAudioElement>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    const player = audio.current
    return () => player?.pause()
  }, [query.data])
  const fail = () => { onPlay?.(false); setFailed(true) }
  function play(video: HTMLVideoElement) {
    setFailed(false)
    const player = audio.current
    if (!player) { onPlay?.(true); return }
    player.currentTime = video.currentTime
    player.playbackRate = video.playbackRate
    if (video.currentTime >= player.duration) return
    player.play().then(() => onPlay?.(true)).catch(() => { if (!video.paused && !video.seeking) fail() })
  }
  if (cue && query.isPending) return <LoaderCircle className="animate-spin text-lime" />
  if (query.error) return <button className="p-3 text-xs" onClick={() => query.refetch()}>{query.error.message} · {t('重试')}</button>
  return <div className="w-full">
    {cue && query.data && <audio ref={audio} preload="auto" src={query.data.src} onError={fail} />}
    <video className={className} controls playsInline preload="metadata" muted={!!data.dubbing || !data.audio} src={src}
      onPlaying={e => play(e.currentTarget)} onPause={() => audio.current?.pause()} onWaiting={() => audio.current?.pause()}
      onSeeking={() => audio.current?.pause()} onSeeked={e => { if (!e.currentTarget.paused) play(e.currentTarget) }}
      onRateChange={e => { if (audio.current) audio.current.playbackRate = e.currentTarget.playbackRate }}
      onVolumeChange={e => { if (data.dubbing) e.currentTarget.muted = true }} onError={fail} />
    {failed && <p role="alert" className={note}>{t('视频加载失败')}</p>}
  </div>
}

type Mix = NonNullable<NonNullable<Episode['sync']>['mix']>

function ProgramAudio({ mix, change, onUploading }: {
  mix: Mix; change: (mix: Mix) => void; onUploading: (busy: boolean) => void
}) {
  const t = useT()
  const [upload, setUpload] = useState<keyof Pick<Mix, 'music' | 'effects'>>()
  const [error, setError] = useState('')
  const project = useBoardStore(s => s.projectId)
  async function select(kind: 'music' | 'effects', file: File) {
    if (upload || !project) return
    setError('')
    setUpload(kind)
    onUploading(true)
    try {
      const asset = await uploadAsset(file, project)
      if (asset.type !== 'audio') throw new Error()
      const bed: AudioBed = { url: asset.url.split(/[?#]/)[0], name: file.name, level: kind === 'music' ? 35 : 70 }
      change({ ...mix, [kind]: bed })
    } catch {
      setError(t('音轨上传失败，请使用 MP3 或 WAV'))
    } finally {
      setUpload(undefined)
      onUploading(false)
    }
  }
  return <fieldset disabled={!!upload} className="min-w-0 space-y-3 border-t border-line pt-3 text-xs">
    <b>{t('整集混音')}</b>
    <p className="leading-5 text-mute">{t('仅保留人声。配乐和音效从片头连续播放，配乐在对白时自动降低音量。')}</p>
    {(['music', 'effects'] as const).map(kind => {
      const bed = mix[kind]
      const label = kind === 'music' ? t('背景音乐') : t('环境与音效')
      return <div key={kind} className="min-w-0 space-y-2">
        <div className="flex items-center gap-2">
          <span className="flex-1 font-medium">{label}</span>
          {bed && <button type="button" className="text-mute hover:text-hot" onClick={() => change({ ...mix, [kind]: undefined })}>{t('移除')}</button>}
          <label className="relative cursor-pointer rounded-md border border-line px-2 py-1 focus-within:bg-mark/10">
            {upload === kind ? t('上传中') : bed ? t('替换') : t('上传音轨')}
            <input aria-label={label} type="file" accept=".mp3,.wav" className="sr-only"
              onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void select(kind, f) }} />
          </label>
        </div>
        {bed && <>
          <div className="truncate text-mute" title={bed.name}>{bed.name}</div>
          <audio className="h-8 w-full" src={normalizeMediaUrl(bed.url)} preload="none" controls />
          <ScrubField label={t('音量')} aria-label={label + ' · ' + t('音量')} min={0} max={100} value={bed.level}
            suffix="%" onChange={level => change({ ...mix, [kind]: { ...bed, level } })} />
        </>}
      </div>
    })}
    {error && <p role="alert" className={note}>{error}</p>}
  </fieldset>
}

export function DialogueFinishing({ finish, available, locked, reviewed, change, menu, language, onUploading }: {
  menu?: VoiceMenu
  language: Language
  onUploading: (busy: boolean) => void
  finish: ReturnType<typeof dialogueFinish>
  available: boolean
  locked: boolean
  reviewed: boolean
  change: (sync: Episode['sync']) => void
}) {
  const t = useT()
  const { sync, lines, roles, defaults, error } = finish
  const choices = menu?.available ? menu.voices[language] ?? [] : []
  const [uploading, setUploading] = useState(false)
  const guides = sync?.mix?.clean && sync.guides
  function setFace(take: string, value: string) {
    if (!sync) return
    const faces = { ...sync.faces }
    if (value === 'left' || value === 'right' || value === 'off') faces[take] = value
    else delete faces[take]
    change({ ...sync, faces })
  }
  return <fieldset disabled={locked || uploading} className="min-w-0 space-y-4 rounded-xl border border-line p-4">
    <Switch checked={!!sync} disabled={!sync && (!available || !reviewed)} label={t('固定声纹与口型同步')}
      description={!available ? t('声纹与口型服务未安装') : !reviewed ? t('请先审核全部镜头')
        : t('导出时按角色统一音色，保留每一镜的语气和停顿。请选择有权使用的单人对白。')}
      onChange={on => change(on ? { anchors: defaults, faces: {}, mix: { clean: true } } : undefined)} />
    {sync && !reviewed && guides && <dl className="space-y-1.5 text-xs">
      {Array.from(new Set(lines.map(l => l.actor).filter(Boolean))).map(actor =>
        actor && guides[actor.id] && <div key={actor.id} className="flex items-center justify-between gap-2">
          <dt className="truncate">{actor.name}</dt>
          <dd className="text-mute">{voiceName(guides[actor.id])}</dd>
        </div>)}
    </dl>}
    {sync && reviewed && <>
      <Switch checked={!!sync.mix?.clean} label={t('分离人声与原片音效')}
        onChange={clean => change({ ...sync, mix: { ...sync.mix, clean } })} />
      {sync.mix?.clean && (!!choices.length || sync.guides) && <Switch label={t('按台词统一发音')} checked={!!sync.guides}
        description={t('用固定发音人校正口音，再按角色样音还原音色。试听为换声前的读法。')}
        onChange={on => change({ ...sync, guides: on ? {} : undefined })} />}
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,200px),1fr))] gap-3">
        {roles.map(({ actor, choices: samples, anchor }) => <div key={actor.id} className="min-w-0 space-y-2">
          <label className="grid gap-1.5 text-xs font-medium">
            <span className="truncate">{actor.name} · {t('角色样音')}</span>
            <FilmSelect label={actor.name + ' · ' + t('角色样音')} value={anchor?.take || ''}
              onChange={take => change({ ...sync, anchors: { ...sync.anchors, [actor.id]: take } })}
              options={[['', t('选择镜头'), true], ...samples.map((c): [string, string] =>
                [c.take, (c.audioOnly ? t('独立干声') : c.index || t('上集样音')) + ' · ' + c.line])]} />
          </label>
          {sync.mix?.clean && sync.guides && <FilmSelect label={actor.name + ' · ' + t('发音人')}
            value={sync.guides[actor.id] || ''} onChange={voice => change({ ...sync, guides: { ...sync.guides, [actor.id]: voice } })}
            options={[[ '', t('选择发音人'), true ], ...choices.map((v): [string, string, boolean] =>
              [v, voiceName(v, menu?.labels), roles.some(r => r.actor.id !== actor.id && sync.guides?.[r.actor.id] === v)])]} />}
          {anchor?.url && <audio controls preload="none" className="h-8 w-full" src={normalizeMediaUrl(anchor.url)} />}
        </div>)}
      </div>
      {sync.mix?.clean && sync.guides && <details>
        <summary className="cursor-pointer text-xs font-medium">{t('校对读音与停顿')} · {lines.length}</summary>
        <p className="mt-2 text-xs text-mute">{t('调整数字读法和标点，不改变字幕。')}</p>
        {lines.map(l => {
          const voice = l.actor && sync.guides?.[l.actor.id]
          const line = finish.readings[l.index - 1] || l.line
          const edit = sync.readings?.[l.take]
          return <div key={l.take + l.index} className="mt-3 space-y-1 text-xs">
            <div>{l.index} · {l.name}　{l.line}</div>
            <div className="flex items-center gap-2">
              <Input className="min-w-0 flex-1" maxLength={300} aria-label={t('读音') + l.index} placeholder={l.line}
                value={edit?.line === l.line ? edit.text : ''}
                onChange={e => change({ ...sync, readings: { ...sync.readings, [l.take]: { line: l.line, text: e.target.value } } })} />
              {voice && <Audition key={voice + line} speech={{ language, line, seconds: l.seconds, voice }} />}
            </div>
          </div>
        })}
      </details>}
      <details open={lines.length <= 6}>
        <summary className="cursor-pointer text-xs font-medium">{t('说话人位置')} · {lines.length}</summary>
        <div className="mt-2 max-h-64 divide-y divide-line overflow-y-auto">
          {lines.map(l => <label key={l.index} className="flex items-center gap-2 py-1.5 text-xs">
            <span className="min-w-0 flex-1 truncate" title={l.line}>{l.index} · {l.name} · {l.line}</span>
            <FilmSelect className="w-1/2" label={t('说话人位置') + ' ' + l.index} value={l.offscreen ? 'off' : sync.faces[l.take] || 'auto'}
              disabled={l.offscreen} onChange={v => setFace(l.take, v)}
              options={[['auto', t('自动（单人）')], ['left', t('画面左侧')], ['right', t('画面右侧')], ['off', t('画外音（仅换声）')]]} />
          </label>)}
        </div>
      </details>
      {error && <p role="alert" className={note}>{t(error)}</p>}
    </>}
    {sync?.mix?.clean && (sync.mix.music || sync.mix.effects) && <ProgramAudio mix={sync.mix} change={mix => change({ ...sync, mix })}
      onUploading={v => { setUploading(v); onUploading(v) }} />}
  </fieldset>
}
