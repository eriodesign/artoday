import { ScrubField } from '@/components/ui/ScrubField'
import { useViralRunSources } from './ViralRunSources'
import { PlaybackState, useClipUrl, usePlaybackPair } from './ViralPlaybackState'
import { deliveryPlan, reviewAt } from '@/lib/viralDelivery'
import { ViralAcceptance, type Retake, type ReviewFocus } from './ViralAcceptance'
import { ViralSpeechCheck } from './SpeechCheckPanel'
import { useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { ChevronDown, ChevronRight, ChevronUp, Columns2, ListVideo, Loader2, Pause, Play, ScanSearch,
  Scissors, StepBack, StepForward, TriangleAlert, Volume2, X } from 'lucide-react'
import type { FlowRun } from '@/api/flows'
import { Button } from '@/components/ui/button'
import { DisplayImage } from '@/components/ui/display-image'
import { Segmented } from '@/components/ui/segmented'
import { normalizeMediaUrl } from '@/lib/media'
import { qualityAxes, viralFormFromRun, viralReviewPlan } from '@/lib/viralHistory'
import type { ViralShot } from '@/lib/viralVideo'
import { useT } from '@/stores/locale'
import { useViralCuts } from './useViralCuts'
import type { useViralOutputCheck } from './useViralOutputCheck'
import '@/styles/viralReview.css'
import '@/styles/viralCheckedShots.css'

type Props = {
  run: FlowRun
  url?: string
  check?: ReturnType<typeof useViralOutputCheck>
  player: RefObject<HTMLVideoElement | null>
  edit: (shots: ViralShot[]) => void
  editWords: (words: import('@/api/videoAnalysis').SpeechCheckWord[]) => void
  busy: boolean
  rerun: Retake
  rejoin: (ref: string, omit: (Omission | null)[]) => Promise<void>
}

function seconds(n: number) {
  return Number(n.toFixed(3))
}

type Omission = { start: number; end: number }
type Take = { url: string; frames: number; fps: number }
type Join = { ref: string; takes: Take[]; saved: unknown; hasResult: boolean }

// Rerunning from a node also resets every descendant. Only offer the free
// edit for a terminal join with every source take already present.
function editableJoin(run: FlowRun): Join | undefined {
  const item = run.items?.[0]
  const graph = run.graph
  const final = graph?.outputs?.final
  const join = graph?.nodes?.find(n => 'node:' + n.ref === final && n.tool === 'concat_video')
  const args = join && { ...join.args, ...item?.overrides?.[join.ref] }
  const durations = args?.viral_durations
  if (!item || !join?.ref || !Array.isArray(durations) || !durations.length || durations.length > 8 ||
    durations.length !== join.inputs?.length || graph.nodes.some(n => n.inputs?.some(i => i.from === final)) ||
    graph.nodes.some(n => n !== join && item.steps?.findLast(s => s.ref === n.ref)?.status !== 'done')) return
  const clock = args?.fps
  const fps = clock === 24 || clock === 25 ? clock : 30
  const takes: Take[] = []
  let elapsed = 0
  for (const [i, input] of join.inputs.entries()) {
    const node = graph.nodes.find(n => 'node:' + n.ref === input.from && n.tool === 'generate_video')
    const step = item.steps?.findLast(s => s.ref === node?.ref)
    const url = step?.outputs?.find(output => output.kind === 'video' && output.url)?.url
    if (!node || input.arg !== 'clips' || step?.status !== 'done' || !url ||
      !Number.isFinite(durations[i]) || durations[i] < 2 || durations[i] > 15.15) return
    // FFmpeg uses differences between cumulative boundaries in the output frame rate.
    const first = Math.round(elapsed * fps)
    elapsed += durations[i]
    takes.push({ url: normalizeMediaUrl(url), fps, frames: Math.round(elapsed * fps) - first })
  }
  return { ref: join.ref, takes, saved: args?.viral_omit, hasResult: run.status === 'done' }
}

function validRange(mark: Partial<Omission>): mark is Omission {
  return typeof mark.start === 'number' && typeof mark.end === 'number' &&
    mark.start >= .1 && mark.end <= 16 && mark.end - mark.start >= 1 / 30
}

function cutRate(mark: Partial<Omission>, duration: number, take: Take) {
  if (!validRange(mark) || !Number.isFinite(duration) || duration - mark.end < .1) return
  const rate = (mark.start + (duration - mark.end)) * take.fps / take.frames
  if (rate >= .8 && rate <= 1.25) return rate
}

function OmitEditor({ join, busy, pause, rejoin, video }: Pick<Props, 'busy' | 'rejoin'> & {
  join: Join; pause: () => void; video: RefObject<HTMLVideoElement | null>
}) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [index, setIndex] = useState(0)
  const { takes, saved } = join
  const [lengths, setLengths] = useState<Record<number, number>>({})
  const [marks, setMarks] = useState<(Partial<Omission> | null)[]>(() => takes.map((_, i) => {
    const old = Array.isArray(saved) && saved.length === takes.length && saved[i]
    return old && validRange(old) ? { start: old.start, end: old.end } : null
  }))
  const mark = marks[index]
  const metadata = (i: number, duration: number) => {
    setLengths(prev => ({ ...prev, [i]: duration }))
    // A re-rendered take can be shorter than the historical clip. Clear
    // obsolete presets, but keep a user's incomplete edit for correction.
    if (duration > 0) setMarks(prev => prev.map((m, j) =>
      i === j && m && lengths[i] === undefined && !cutRate(m, duration, takes[i]) ? null : m))
  }
  const change = (next: Partial<Omission> | null) => {
    setConfirming(false)
    setMarks(prev => prev.map((m, i) => i === index ? next : m))
  }
  const setPoint = (field: keyof Omission, value: number) => {
    video.current?.pause()
    const next = { ...mark, [field]: Number.isFinite(value) ? value : undefined }
    change(next.start == null && next.end == null ? null : next)
  }
  const invalid = marks.findIndex((m, i) => m && !cutRate(m, lengths[i], takes[i]))
  const invalidMark = marks[invalid]
  const rate = mark && cutRate(mark, lengths[index], takes[index])
  const changed = saved == null ? marks.some(Boolean)
    : !Array.isArray(saved) || saved.length !== takes.length || marks.some((m, i) =>
      m ? m.start !== saved[i]?.start || m.end !== saved[i]?.end : saved[i] != null)
  const disabled = busy || invalid >= 0 || (join.hasResult && !changed)
  const submit = () => {
    if (disabled || !confirming) return
    setConfirming(false)
    video.current?.pause()
    void rejoin(join.ref, marks.map(m => m && validRange(m) ? m : null))
  }
  return <div data-testid="viral-omit" className={open ? 'w-full min-w-0 rounded-xl border border-line p-3' : ''}>
    <Button type="button" variant="outline" size="sm" aria-expanded={open} onClick={() => {
      if (!open) pause()
      setOpen(!open)
      setConfirming(false)
    }}>
      <Scissors />{t('删减口播')}<ChevronDown className={open ? 'rotate-180' : ''} />
    </Button>
    {!join.hasResult && !open && <span className="ml-2 text-xs text-mute">{t('重新合成')} · {t('不消耗积分')}</span>}
    {open && <div className="mt-3 grid min-w-0 gap-3 text-xs leading-relaxed">
      <div className="flex flex-wrap items-center gap-1.5">
        <strong className="mr-1">{t('原始片段')}</strong>
        {takes.map((_, i) => <button key={i} type="button" data-testid={'viral-omit-clip-' + (i + 1)}
          aria-pressed={i === index} onClick={() => { setIndex(i); setConfirming(false) }}
          className="flex items-center gap-1 rounded-lg bg-panel px-2 py-1.5 tabular-nums aria-pressed:bg-lime aria-pressed:text-black">
          {String(i + 1).padStart(2, '0')}{marks[i] && <Scissors size={12} />}
        </button>)}
      </div>
      <video key={index} ref={video} aria-label={t('原始片段')} controls playsInline preload="metadata"
        className="max-h-56 w-full rounded-lg bg-black object-contain" src={takes[index].url}
        onPlay={pause} onLoadedMetadata={e => metadata(index, e.currentTarget.duration)} onError={() => metadata(index, 0)} />
      {takes.map((take, i) => i !== index && marks[i] && lengths[i] === undefined &&
        <video key={i} hidden muted preload="metadata" src={take.url}
          onLoadedMetadata={e => metadata(i, e.currentTarget.duration)} onError={() => metadata(i, 0)} />)}
      <div className="flex flex-wrap items-center gap-2">
        {(['start', 'end'] as const).map(field => <div key={field} className="flex min-w-0 flex-wrap items-center gap-1">
          <Button type="button" size="xs" variant="outline" disabled={!lengths[index]}
            onClick={() => setPoint(field, seconds(video.current!.currentTime))}>
            {field === 'start' ? t('标记起点') : t('标记终点')}
          </Button>
          <input type="number" min={.1} max={lengths[index] ? lengths[index] - .1 : undefined} step=".001" placeholder="0.000"
            disabled={!lengths[index]} aria-label={field === 'start' ? t('开始时间') : t('结束时间')}
            value={mark?.[field] ?? ''} onChange={e => setPoint(field, e.currentTarget.valueAsNumber)}
            className="h-8 w-20 rounded-md border border-line bg-sheet px-2 tabular-nums" /> s
        </div>)}
        <Button type="button" size="xs" variant="ghost" disabled={!mark} onClick={() => change(null)}>{t('清除标记')}</Button>
      </div>
      {lengths[index] === 0 && <p role="alert" className="text-hot">{t('视频加载失败')}</p>}
      {invalidMark && <p role="alert" className="text-hot">
        {t('原始片段')} {invalid + 1} · {lengths[invalid] === undefined ? t('加载中…')
          : !lengths[invalid] ? t('视频加载失败')
          : validRange(invalidMark) && lengths[invalid] - invalidMark.end >= .1
            ? t('请检查剪除区间，剪辑后片段需保留目标时长的 80% 至 125%')
            : t('每段可删一处，至少一帧，首尾各保留 0.1 秒。')}
      </p>}
      <p className="text-mute">
        {rate && <strong className="mr-2 text-editor-text tabular-nums">{rate.toFixed(2)}×</strong>}
        {t('同步删去画面和声音，变速保留音高，可能出现跳切。')}
      </p>
      <div className="flex flex-wrap items-center justify-end gap-2">
        <span className="mr-auto text-mute">{confirming && join.hasResult ? t('只重新合成现有片段，将替换当前成片。') : t('不消耗积分')}</span>
        {confirming && <Button size="sm" type="button" variant="ghost" onClick={() => setConfirming(false)}>{t('取消')}</Button>}
        <Button type="button" size="sm" disabled={disabled} onClick={confirming ? submit : () => setConfirming(true)}>
          {busy && <Loader2 className="animate-spin" />}{confirming ? t('确认重新合成') : t('重新合成')}
        </Button>
      </div>
    </div>}
  </div>
}

export function ViralReview(props: Props) {
  const t = useT()
  const [output, setOutput] = useState<HTMLVideoElement | null>(null)
  const [focus, setFocus] = useState<ReviewFocus>()
  const takePlayer = useRef<HTMLVideoElement>(null)
  // The cut editor stays mounted during comparison to preserve unsaved marks.
  // Starting either result playback must silence the editor, and vice versa.
  useEffect(() => {
    const player = props.player.current
    const pauseTake = () => takePlayer.current?.pause()
    // The live timeline, speech panel and cut list can seek this same video.
    // Invalidate a prior quote on a new selection, not during playback.
    const followSeek = () => {
      if (!player?.paused) return
      const at = player.currentTime
      setFocus(old => old && Math.abs(old.at - at) < .001 ? old : { at })
    }
    player?.addEventListener('play', pauseTake)
    player?.addEventListener('seeking', followSeek)
    return () => {
      player?.removeEventListener('play', pauseTake)
      player?.removeEventListener('seeking', followSeek)
    }
  }, [props.player, props.url])
  const cards = useViralRunSources(props.run)?.cards
  const original = props.check?.source ?? cards?.find(c => c.video)?.urls[0] ?? viralFormFromRun(props.run)?.refVideo?.url
  const source = props.url && original !== normalizeMediaUrl(props.url) ? original : undefined
  const join = editableJoin(props.run)
  const film = props.run.items?.[0] ? deliveryPlan(props.run, props.run.items[0]) : undefined
  const speechPlan = props.run.meta?.viral_stage === 'shot_render' ? film?.shots ?? [] : viralReviewPlan(props.run)
  const selected = film && focus && !props.run.work_id && props.run.own_run !== false
    ? reviewAt(film, focus.at).range : undefined
  if (!props.url && !join) return null
  const compareAt = (time: number) => {
    const player = props.player.current
    if (!player) return
    takePlayer.current?.pause()
    player.pause()
    player.currentTime = time
    setOutput(player)
    setFocus({ at: time })
    requestAnimationFrame(() => player.parentElement?.scrollIntoView({ block: 'nearest' }))
  }
  return <div className="flex flex-wrap items-center gap-2">
    {props.check && <OutputCheck check={props.check} player={props.player} compareAt={compareAt}>
      {selected && focus && output && <div className="flex flex-wrap items-center gap-2" data-testid="viral-retake-target">
        <span className="tabular-nums">{focus.at.toFixed(2)}s → {t('重做范围')} · {selected.start.toFixed(2)}–{selected.end.toFixed(2)}s</span>
        <Button size="xs" variant="outline" type="button" onClick={() => setFocus({ at: focus.at, showRetake: true })}>
          {t('查看重做选项')}
        </Button>
      </div>}
    </OutputCheck>}
    {source && <Button type="button" variant={output ? 'secondary' : 'outline'} size="sm"
      aria-pressed={!!output} onClick={() => {
        takePlayer.current?.pause()
        setOutput(output ? null : props.player.current)
      }}>
      <Columns2 />{t('对照原片')}
    </Button>}
    {source && output?.parentElement && createPortal(
      <PairedPlayback key={JSON.stringify([props.url, source])} source={source} product={props.check?.product ?? cards?.find(c => c.label === '商品')?.urls[0]}
        output={output} focus={focus} fps={film?.fps} compareAt={compareAt} close={() => setOutput(null)} />,
      output.parentElement,
    )}
    {props.url && <ShotReview {...props} url={props.url} />}
    {props.url && <ViralAcceptance {...props} source={source} url={props.url} focus={focus} compareAt={compareAt} />}
    {props.url && <div key={props.url}><ViralSpeechCheck film={film} project={props.run.project_id} url={props.url}
      busy={props.busy} editWords={props.editWords} language={props.run.meta?.viral_shot_remake?.language ?? viralFormFromRun(props.run)?.language}
      lines={speechPlan.map(shot => shot.speech || '')}
      seek={time => { const v = props.player.current; if (v) { v.pause(); v.currentTime = time } }} /></div>}
    {join && <OmitEditor key={JSON.stringify([props.run.items[0].attempts, props.url, join.saved])}
      join={join} video={takePlayer} busy={props.busy} rejoin={props.rejoin} pause={() => {
        props.player.current?.pause()
        setOutput(null)
      }} />}
  </div>
}

type CheckProps = {
  check: NonNullable<Props['check']>; player: Props['player']; compareAt: (time: number) => void
}

function CheckedShots({ check, player, compareAt }: CheckProps) {
  const t = useT()
  const { shots, issues, seams, colorChange } = check
  const list = useRef<HTMLDivElement>(null)
  const [active, setActive] = useState(-1)
  const [filter, setFilter] = useState<'all' | 'flagged'>('flagged')
  const rows = useMemo(() => shots.map((shot, index) => {
    const contains = (at: number) => at >= shot.start_sec && at < shot.end_sec
    const jump = seams?.find(seam => seam.jump && contains(seam.at_sec))
    const change = colorChange && contains(colorChange.after)
    const weak = shot.color === 'weak'
    const loss = shot.motion_loss === true
    const drift = shot.cut_drift === true
    const flagged = weak || loss || drift || !!jump || !!change
    // Numbered cuts only match if the detected shot counts agree.
    const shift = drift && !issues.includes('cut_count') && Number.isFinite(shot.ordered_cut_sec)
      ? shot.ordered_cut_sec! - shot.start_sec : undefined
    const at = loss ? shot.motion_at_sec ?? shot.sample_sec
      : weak || drift ? shot.sample_sec : jump?.at_sec ?? (change ? colorChange.after : shot.sample_sec)
    return { index, at, flagged, weak, loss, drift, shift, jump, change, shot }
  }), [shots, seams, colorChange, issues])
  const flagged = rows.filter(row => row.flagged)
  const view = flagged.length ? filter : 'all'
  const visible = view === 'flagged' ? flagged : rows
  const previous = flagged.findLast(row => row.index < active) ?? flagged.at(-1)
  const next = flagged.find(row => row.index > active) ?? flagged[0]

  useEffect(() => {
    const output = player.current
    if (!output) return setActive(-1)
    const track = () => setActive(shots.findIndex(s => output.currentTime >= s.start_sec && output.currentTime < s.end_sec))
    track()
    output.addEventListener('timeupdate', track)
    output.addEventListener('seeking', track)
    return () => {
      output.removeEventListener('timeupdate', track)
      output.removeEventListener('seeking', track)
    }
  }, [player, shots])

  // Follow playback inside the list without pulling the player or outer
  // inspector out of view. Leave manual scrolling alone between cuts.
  useEffect(() => {
    const box = list.current
    if (!box) return
    const row = box.querySelector<HTMLElement>('[aria-pressed=true]')
    if (!row) return
    if (row.offsetTop < box.scrollTop) box.scrollTop = row.offsetTop
    else if (row.offsetTop + row.offsetHeight > box.scrollTop + box.clientHeight) {
      box.scrollTop = row.offsetTop + row.offsetHeight - box.clientHeight
    }
  }, [active, view])

  return <div className="vcs-shots">
    {check.status !== 'unavailable' && <div className="vcs-toolbar">
      <Segmented size="sm" value={view} onChange={setFilter} aria-label={t('镜头')} options={[
        { value: 'all', label: <>{t('全部')} <b>{shots.length}</b></> },
        { value: 'flagged', label: <>{t('有偏差')} <b>{flagged.length}</b></>, disabled: !flagged.length },
      ]} />
      <div className="vcs-arrows">
        <button type="button" aria-label={t('上一处偏差')} title={t('上一处偏差')}
          disabled={!previous} onClick={() => previous && compareAt(previous.at)}><ChevronUp size={16} /></button>
        <button type="button" aria-label={t('下一处偏差')} title={t('下一处偏差')}
          disabled={!next} onClick={() => next && compareAt(next.at)}><ChevronDown size={16} /></button>
      </div>
    </div>}
    {rows.length > 4 && <div className="vcs-map" aria-hidden="true">
      {rows.map(row => <i key={row.index} data-flagged={row.flagged} data-current={row.index === active} />)}
    </div>}
    <div ref={list} role="group" aria-label={t('逐镜核对')} className="vcs-list">
      {visible.map(({ index, at, shot, weak, loss, drift, shift, jump, change, flagged }) => (
        <button key={index} type="button" className="vcs-shot" aria-pressed={active === index} onClick={() => compareAt(at)}>
          <b><span className="sr-only">{t('镜头')} </span>{String(index + 1).padStart(2, '0')}</b>
          <time>{at.toFixed(2)}s</time>
          <span className="vcs-reasons" data-flagged={flagged}>
            {loss && <span>{t('运动不足')} −{Math.round(100 * (1 - shot.motion_output! / shot.motion_source!))}%</span>}
            {weak && <span>{t('主色不明显')}</span>}
            {drift && <span>{t('切点偏移')}
              {shift != null && <span className="ml-1 inline-block">{shift > 0 ? '+' : ''}{shift.toFixed(2)}s</span>}
            </span>}
            {!loss && !weak && !drift && <span>{jump ? t('疑似跳变') : change ? t('商品主色突变') : t('待核对')}</span>}
          </span>
          <ChevronRight size={14} />
        </button>
      ))}
    </div>
  </div>
}

function OutputCheck({ check, player, compareAt, children }: CheckProps & { children?: React.ReactNode }) {
  const t = useT()
  const { issues, shots, status, colorChange, metrics, seams, worstShot } = check
  const worst = worstShot && shots[worstShot - 1]
  const attention = status === 'attention'
  const notes = [
    issues.includes('product_color_partial') && t('仅部分镜头采样中能看到商品主色。'),
    issues.includes('product_color_missing') && t('采样画面中未检测到明显的商品主色。'),
    issues.includes('cut_count') && t('检测到的镜头数与原片不同。'),
    issues.includes('cut_drift') && t('部分切点与原片有偏差。'),
    issues.includes('insufficient_evidence') && t('采样不足，无法判断。'),
  ].filter(Boolean)
  return <div className="vcs-panel" data-testid="viral-output-check">
    <div className="vcs-heading">
      <strong><ListVideo size={16} />{t('逐镜核对')}</strong>
      {check.request && <button type="button" disabled={check.loading} onClick={check.request}>
        {check.loading ? <Loader2 size={14} className="animate-spin" /> : <ScanSearch size={14} />}
        {check.loading ? t('正在逐镜检查成片') : t('检查这条成片')} · {t('不消耗积分')}
      </button>}
    </div>
    {check.failed && <p role="alert" className="text-hot">{t('未能核对这条成片，请刷新后重试。')}</p>}
    {status === 'unavailable' && <p className="text-mute">{t('此成片没有自动检查记录。')}</p>}
    {notes.length > 0 && <p className="vcs-note">
      {attention && <TriangleAlert size={14} className="text-hot" />}{notes.join(' ')}
    </p>}
    {shots.length > 0 && <CheckedShots check={check} player={player} compareAt={compareAt} />}
    {children}
    {metrics && <details className="vcs-measures" data-testid="viral-similarity">
      <summary>{t('画面相似度')}<ChevronDown size={14} /></summary>
      <dl className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,88px),1fr))] gap-1">
        {metrics.map(({ axis, score }) => <div key={axis} className="flex flex-col justify-between rounded-lg bg-panel px-2 py-1">
          <dt className="text-mute [overflow-wrap:anywhere]">{t(qualityAxes[axis])}</dt>
          <dd className="text-sm font-semibold tabular-nums">{Math.round(score)}</dd>
        </div>)}
      </dl>
      <p className="mt-1 text-mute">{t('画面相似度按 100 分计，仅比较可测的特征。')}</p>
    </details>}
    {worst && <button type="button" data-testid="viral-worst" onClick={() => compareAt(worst.motion_at_sec ?? worst.sample_sec)}
      className="flex w-full flex-wrap items-center gap-x-2 rounded-lg border border-line px-2 py-1.5 text-left hover:border-mark">
      <strong>{t('运动差异最大')} · {String(worstShot).padStart(2, '0')}</strong>
      <span className="tabular-nums">{(worst.motion_at_sec ?? worst.sample_sec).toFixed(2)}s</span>
      <span className="ml-auto text-mute">{t('运动与节奏')} · {worst.score}/100</span>
    </button>}
    {seams && <details className="vcs-measures" data-testid="viral-seams" open={seams.length <= 3}>
      <summary>
        <span>{t('拼接点')} · {seams.length}</span>
        {seams.length > 3 && seams.some(s => s.jump) && <span className="ml-auto text-hot">{t('疑似跳变')} · {seams.filter(s => s.jump).length}</span>}
        <ChevronDown size={14} />
      </summary>
      <div className="flex flex-wrap gap-1">
        {seams.map((s, i) => <button type="button" key={i} onClick={() => compareAt(s.at_sec)}
          className="flex flex-wrap items-center gap-1.5 rounded-lg border border-line px-2 py-1 text-left hover:border-mark">
          <b className="tabular-nums">{s.at_sec.toFixed(2)}s</b>
          {s.jump === true && <span className="text-hot">{t('疑似跳变')}</span>}
          <span className="text-mute tabular-nums">{s.source_delta.toFixed(1)}% → {s.output_delta.toFixed(1)}%</span>
        </button>)}
      </div>
      <p className="mt-1 text-mute">{t('接缝两侧的亮度变化量（原片 → 成片）。点选后可逐帧对照。')}</p>
    </details>}
    {colorChange && <div className="flex flex-wrap items-center gap-2" data-testid="viral-color-change">
      <strong className="text-hot">{t('商品主色突变')}</strong>
      <Button type="button" size="sm" variant="outline" className="tabular-nums" onClick={() => compareAt(colorChange.before)}>
        {t('变化前')} · {colorChange.before.toFixed(2)}s
      </Button>
      <Button type="button" size="sm" variant="outline" className="tabular-nums" onClick={() => compareAt(colorChange.after)}>
        {t('变化后')} · {colorChange.after.toFixed(2)}s
      </Button>
    </div>}
    <p className="text-mute">
      {shots.length > 0 && <>{t('点选镜头，同步查看原片和成片。')} </>}
      {t('请对照商品图核对款式和细节，并回放确认动作和运镜。')}
    </p>
  </div>
}

// Keep the existing result player as the clock, including seeks from ShotReview.
function PairedPlayback({ source, product, output, close, focus, fps, compareAt }: {
  source: string; product?: string; output: HTMLVideoElement; close: () => void
  focus?: ReviewFocus; fps?: number; compareAt: (time: number) => void
}) {
  const t = useT()
  const original = useRef<HTMLVideoElement>(null)
  const [audio, setAudio] = useState<'reference' | 'result'>('result')
  const playback = useClipUrl('source', source)
  const pair = usePlaybackPair(original, output, playback)
  const { playing } = pair
  const failed = pair.source === 'error' || pair.output === 'error'
  const [time, setTime] = useState(0)
  const [duration, setDuration] = useState(0)
  const [issue, setIssue] = useState('')
  const stopAt = useRef<number | undefined>(undefined)

  useEffect(() => {
    const ref = original.current!
    const saved = { muted: output.muted, controls: output.controls, loop: output.loop, playbackRate: output.playbackRate, autoplay: output.autoplay }
    output.pause()
    output.autoplay = output.controls = output.loop = false
    output.playbackRate = 1
    const sync = (event?: Event) => {
      const position = Math.min(output.currentTime, ref.duration || output.currentTime)
      setTime(position)
      // A pause during buffering sends timeupdate as well. Only align to
      // frame precision for an explicit seek, never chase network stalls.
      const tolerance = output.paused && event?.type !== 'timeupdate' ? 0.001 : 0.08
      if (ref.readyState && !ref.seeking && Math.abs(position - ref.currentTime) > tolerance) {
        ref.currentTime = position
      }
    }
    const ready = () => {
      if (!Number.isFinite(ref.duration) || !Number.isFinite(output.duration)) return
      // Allow rounding and encoder padding, but never stretch a historical
      // short edit to match the source or change the cadence of either voice.
      if (Math.abs(ref.duration - output.duration) > 0.25) return setIssue('原片和成片时长不同，无法同步播放。')
      setDuration(Math.min(ref.duration, output.duration))
      sync()
    }
    for (const video of [ref, output]) {
      video.addEventListener('loadedmetadata', ready)
    }
    output.addEventListener('timeupdate', sync)
    output.addEventListener('seeking', sync)
    output.addEventListener('seeked', sync)
    ref.addEventListener('seeked', sync)
    ready()
    return () => {
      for (const video of [ref, output]) {
        video.removeEventListener('loadedmetadata', ready)
        video.pause()
      }
      output.removeEventListener('timeupdate', sync)
      output.removeEventListener('seeking', sync)
      output.removeEventListener('seeked', sync)
      ref.removeEventListener('seeked', sync)
      Object.assign(output, saved)
    }
  }, [output, source])

  useEffect(() => {
    output.muted = audio === 'reference'
    original.current!.muted = audio === 'result'
  }, [audio, output])

  // A frame replay starts only once both seeks have completed. A network
  // pause must not silently remove its stop point.
  useEffect(() => {
    const end = stopAt.current
    if (!playing || pair.busy || end == null) return
    let frame: number
    const check = () => {
      if (output.currentTime >= end) output.pause()
      else frame = requestAnimationFrame(check)
    }
    frame = requestAnimationFrame(check)
    return () => cancelAnimationFrame(frame)
  }, [playing, pair.busy, output])

  const seek = (position: number) => {
    output.currentTime = original.current!.currentTime = position
    setTime(position)
  }
  const toggle = () => {
    const ref = original.current!
    if (playing) return pair.pause()
    if (output.currentTime >= duration - 0.01) seek(0)
    else if (Math.abs(ref.currentTime - output.currentTime) > .001) ref.currentTime = output.currentTime
    stopAt.current = undefined
    pair.play()
  }
  const step = (delta: number) => {
    if (!fps) return
    const frame = Math.floor(output.currentTime * fps + .0001) + delta
    compareAt(Math.max(0, Math.min(frame, Math.round(duration * fps) - 1)) / fps)
  }
  const replayAround = (at: number) => {
    seek(Math.max(0, at - .5))
    stopAt.current = at + .5
    pair.play()
  }

  return <>
    <video className="viral-compare-source" ref={original} playsInline preload="auto" src={playback} aria-label={t('原片')} />
    <PlaybackState media={original} phase={pair.source} title={t('原片')} side="source" reload={pair.reload} />
    <PlaybackState media={output} phase={pair.output} title={t('成片')} side="output" reload={pair.reload} />
    <span className="viral-compare-label">{audio === 'reference' && <Volume2 size={13} />}{t('原片')}</span>
    <span className="viral-compare-label is-output">{audio === 'result' && <Volume2 size={13} />}{t('成片')}</span>
    {product && <figure className="viral-compare-product">
      <DisplayImage original={product} alt={t('商品图')} />
      <figcaption className="viral-compare-label">{t('商品图')}</figcaption>
    </figure>}
    <div className="viral-compare-tools">
      <div className="flex items-center justify-between gap-1">
        {issue ? <p role="alert" className="text-hot">{t(issue)}</p>
          : <Segmented size="sm" aria-label={t('音频')} value={audio} onChange={setAudio}
            options={[{ value: 'reference', label: t('听原片') }, { value: 'result', label: t('听成片') }]} />}
        <Button type="button" variant="ghost" size="icon" aria-label={t('关闭')} onClick={close}><X /></Button>
      </div>
      {issue || failed ? null
        : !duration ? <span role="status" className="flex items-center gap-1"><Loader2 size={14} className="animate-spin" />{t('加载中…')}</span>
        : <>
          <div className="viral-compare-bar">
            <Button type="button" size="sm" onClick={toggle}>
              {playing && pair.busy ? <Loader2 className="animate-spin" /> : playing ? <Pause /> : <Play />}
              {playing ? t('暂停') : t('同时播放')}
            </Button>
            <ScrubField seek label={t('进度')} min={0} max={duration} step={.01} value={time} onChange={compareAt} />
            <span className="tabular-nums">{time.toFixed(2)} / {duration.toFixed(2)}s</span>
          </div>
          {fps && <div className="flex flex-wrap items-center gap-1.5">
            <Button type="button" variant="outline" size="xs" aria-label={t('上一帧')} onClick={() => step(-1)}><StepBack /></Button>
            <Button type="button" variant="outline" size="xs" aria-label={t('下一帧')} onClick={() => step(1)}><StepForward /></Button>
            {focus && <Button type="button" variant="outline" size="xs" disabled={playing} onClick={() => replayAround(focus.at)}>
              <Play />{focus.at.toFixed(2)}s ±0.5s
            </Button>}
          </div>}
          <p>{t('仅对比剪辑时间，动作、口型和语气需回放核对。')}</p>
        </>}
    </div>
  </>
}

function ShotReview({ run, url, player, edit, busy }: Props & { url: string }) {
  const t = useT()
  const [checking, setChecking] = useState(false)
  const plan = viralReviewPlan(run)
  const target = plan.reduce((sum, s) => sum + s.seconds, 0)
  const review = useViralCuts(checking ? { url, name: run.title, sourceKind: 'library' } : null, target, false)
  if (!checking) return (
    <Button type="button" variant="outline" size="sm" onClick={() => setChecking(true)}>
      <Scissors size={14} />{t('核对成片切点')}
    </Button>
  )
  if (review.loading) return <div role="status" className="flex items-center gap-2 text-xs text-mute">
    <Loader2 size={14} className="animate-spin" />{t('正在分析成片…')}
  </div>
  if (!review.cuts.length) return (
    <Button type="button" variant="outline" size="sm" onClick={review.retry}>{t('分析失败')} · {t('重新分析')}</Button>
  )
  const seek = (time: number) => {
    if (!player.current) return
    player.current.pause()
    player.current.currentTime = time
  }
  return <div className="w-full space-y-3 rounded-xl border border-line p-3 text-xs">
    {plan.length > 0 && <div className="flex flex-wrap items-center gap-1">
      <strong className="mr-1">{t('分镜脚本')} · {plan.length}</strong>
      {plan.map((shot, i) => {
        const start = seconds(plan.slice(0, i).reduce((sum, s) => sum + s.seconds, 0))
        return <button className="rounded bg-panel px-2 py-1.5 tabular-nums hover:bg-lime/30" key={start}
          type="button" title={shot.action} onClick={() => seek(start)}>{start}–{seconds(start + shot.seconds)}s</button>
      })}
    </div>}
    <div className="flex flex-wrap items-center gap-1">
      <strong className="mr-1">{t('成片检测')} · {review.cuts.length}</strong>
      {review.cuts.map(shot => <button type="button" key={shot.start} onClick={() => seek(shot.start + .04)}
        className="rounded bg-lime/20 px-2 py-1.5 tabular-nums hover:bg-lime/40">{shot.start.toFixed(1)}–{shot.end.toFixed(1)}s</button>)}
    </div>
    {plan.length > 0 && <Button type="button" size="xs" variant="outline" disabled={busy} onClick={() => edit(plan)}>
      {t('带入逐镜控制')}
    </Button>}
  </div>
}
