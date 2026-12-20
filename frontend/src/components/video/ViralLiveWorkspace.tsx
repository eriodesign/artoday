import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import {
  ArrowLeft, Check, ChevronRight, Clock3, Coins, Flag, Image, Layers, ListChecks,
  Maximize2, Pause, Play, Scissors, SlidersHorizontal, TriangleAlert, Video,
} from 'lucide-react'
import type { FlowRun } from '@/api/flows'
import { useTeam } from '@/api/work'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { Segmented } from '@/components/ui/segmented'
import { modelNameForCode, formatCost } from '@/lib/models'
import { useEngineStore } from '@/stores/engine'
import { viralLanguageLabel } from '@/lib/viralVideo'
import { normalizeMediaUrl } from '@/lib/media'
import { PreviewClips, usePreviewClip } from './ViralPlaybackState'
import { buildViralProgress, type ViralEvent, type ViralProgress, type ViralStage, type ViralTaskState } from '@/lib/viralProgress'
import { useT } from '@/stores/locale'
import { ViralLivePlayer, ViralLiveTimeline } from './ViralLivePlayer'
import { useViralRunSources, ViralRunSources } from './ViralRunSources'
import { ViralDirectorResult } from './ViralDirectorResult'
import '@/styles/viralLive.css'

type Props = {
  run: FlowRun
  player: RefObject<HTMLVideoElement | null>
  title: string
  reviewRequired: boolean
  finalUrl?: string
  poster?: string
  still?: string
  firstTake: boolean
  storyboard?: ReactNode
  actions: ReactNode
  download?: ReactNode
  review: ReactNode
  alert?: ReactNode
  instructions?: ReactNode
  back: () => void
  disconnected: boolean
}

const labels: Record<ViralTaskState, string> = {
  done: '已完成', running: '进行中', waiting: '等待中', paused: '已暂停', failed: '失败', cancelled: '已取消',
}
const icons = { sources: Layers, analysis: Scissors, frames: Image, video: Video, join: Layers }

function clock(seconds: number) {
  const s = Math.max(0, Math.round(seconds))
  return [Math.floor(s / 60), s % 60].map(x => String(x).padStart(2, '0')).join(':')
}

function Meter({ pct, title }: { pct: number | null; title: string }) {
  return <span className="vl-meter" role="progressbar" aria-label={title} aria-valuenow={pct ?? undefined}>
    <i style={pct == null ? undefined : { width: pct + '%' }} />
  </span>
}

function StageIcon({ stage }: { stage: ViralStage }) {
  const Icon = stage.state === 'done' ? Check : stage.state === 'failed' ? TriangleAlert : icons[stage.id]
  return <span className="vl-orb"><Icon size={14} /></span>
}

function StageList({ model, open }: { model: ViralProgress; open: (stage?: string) => void }) {
  const t = useT()
  return <>
    <div className="vl-row vl-rail-title"><strong>{t('任务进度')}</strong>
      <button type="button" onClick={() => open()}>{t('全部任务')} <ChevronRight size={13} /></button>
    </div>
    <div className="vl-stages">
      {model.stages.map(s => <button key={s.id} type="button" className="vl-stage" data-state={s.state}
        title={s.detail} onClick={() => open(s.id)}>
        <StageIcon stage={s} />
        <div>
          <div className="vl-row"><b>{s.title}</b><strong>{s.pct == null ? t(labels[s.state]) : s.pct + '%'}</strong></div>
          <div className="vl-row vl-meta">
            <span className="truncate">{s.total > 1 ? s.done + ' / ' + s.total + ' ' + t('已完成') : s.detail || t(labels[s.state])}</span>
            {s.etaSec != null && s.state !== 'done' ? <span>≈ {clock(s.etaSec)}</span>
              : s.elapsedSec != null && <span>{clock(s.elapsedSec)}</span>}
          </div>
          {s.state === 'running' && <Meter pct={s.pct} title={s.title} />}
        </div>
      </button>)}
    </div>
  </>
}

function TaskDetails({ model, focus, locate, run }: {
  model: ViralProgress; focus: string; locate: (index: number) => void; run: FlowRun
}) {
  const t = useT()
  const models = useEngineStore(state => state.models)
  return <div className="vl-task-list">
    {model.stages.map(stage => <details key={stage.id} open={!focus || stage.id === focus} data-state={stage.state}>
      <summary><StageIcon stage={stage} /><b>{stage.title}</b><small>{stage.done} / {stage.total}</small>
        <span>{stage.pct == null ? t(labels[stage.state]) : stage.pct + '%'}</span>
        <ChevronRight size={15} />
      </summary>
      {model.tasks.filter(task => stage.refs.includes(task.ref)).map(task => {
        const node = run.nodes?.find(n => n.ref === task.ref)
        const args = { ...node?.args, ...run.items?.[0]?.overrides?.[task.ref], ...run.items?.[0]?.steps?.find(s => s.ref === task.ref)?.args }
        return <div className="vl-task" key={task.ref} data-state={task.state}>
          <div className="vl-row"><b>{task.title}</b><strong>{t(labels[task.state])} {task.pct != null && task.pct + '%'}</strong></div>
          {task.detail && <div>{task.detail}</div>}
          {task.script && <p data-i18n-skip>{task.script}</p>}
          {task.state === 'running' && <Meter pct={task.pct} title={task.title} />}
          <div className="vl-meta">
            {task.tool === 'generate_video' && <span data-i18n-skip>{[modelNameForCode(models, args.model), args.resolution, args.duration && args.duration + 's'].filter(Boolean).join(' · ')}</span>}
            {task.elapsedSec != null && <span>{t('已用时')} {clock(task.elapsedSec)}</span>}
            {task.etaSec != null && task.state !== 'done' && <span>{t('预计剩余')} {clock(task.etaSec)}</span>}
            {task.pctSource === 'provider' && <span>{t('模型回报')}</span>}
            {task.segment != null && <button type="button" onClick={() => locate(task.segment! - 1)}>
              {t('定位片段')} <ChevronRight size={13} /></button>}
          </div>
        </div>
      })}
    </details>)}
  </div>
}

type Filter = 'all' | 'part' | 'ready'
function LiveFeed({ model, selected, locate, isActive, preview }: {
  model: ViralProgress; selected: number; locate: (index: number) => void; isActive: boolean; preview: (url: string) => void
}) {
  const t = useT()
  const [filter, setFilter] = useState<Filter>('all')
  const [snapshot, freeze] = useState<ViralEvent[]>()
  const list = useRef<HTMLDivElement>(null)
  const events = (snapshot ?? model.events).filter(e => filter === 'part' ? e.segment === selected + 1
    : filter === 'ready' ? !!e.url && e.state === 'done' && (e.tool === 'generate_video' || e.tool === 'concat_video') : true).reverse()
  const last = snapshot?.at(-1)
  const fresh = model.events.at(-1)
  const changed = last?.id !== fresh?.id || last?.script !== fresh?.script || last?.text !== fresh?.text
  const resume = () => { freeze(undefined); if (list.current) list.current.scrollTop = 0 }
  useEffect(() => { if (list.current) list.current.scrollTop = 0 }, [selected, filter])
  return <div className="vl-feed">
    <div className="vl-filters">
      {(['all', 'part', 'ready'] as const).map(key => key !== 'part' || model.segments.length
        ? <button type="button" key={key} aria-pressed={filter === key} onClick={() => setFilter(key)}>
          {key === 'all' ? t('全部') : key === 'part' ? t('第 {n} 段').replace('{n}', String(selected + 1)) : t('已出片')}
        </button> : null)}
      {(isActive || snapshot) && <button type="button" className="vl-freeze" onClick={() => snapshot ? resume() : freeze(model.events)}>
        {snapshot ? <Play size={12} /> : <Pause size={12} />}{snapshot ? t('继续滚动') : t('暂停滚动')}
      </button>}
    </div>
    <div ref={list} className="vl-events" data-testid="viral-live-feed" onScroll={e => {
      if (isActive && !snapshot && e.currentTarget.scrollTop > 32) freeze(model.events)
    }}>
      {events.map((e, i) => {
        const Icon = e.state === 'failed' ? TriangleAlert : e.state === 'done' ? Check : e.tool === 'generate_video' ? Video : Scissors
        const canLocate = e.segment != null && model.segments[e.segment - 1]?.index === e.segment
        return <article key={e.id} data-state={e.state} data-latest={i === 0 && isActive && !snapshot}>
          <span className="vl-orb"><Icon size={13} /></span>
          <div>
            <div className="vl-row"><b>{e.title}</b>
              {e.at > 0 && <time dateTime={new Date(e.at).toISOString()}>{new Date(e.at).toTimeString().slice(0, 8)}</time>}
            </div>
            <p>{e.text || t(labels[e.state])} {e.pct != null && e.pct > 0 && e.pct < 100 && !e.text.includes(e.pct + '%') && <strong>{e.pct}%</strong>}</p>
            {e.script && <p className="vl-script" data-writing={e.state === 'running' && !snapshot} data-i18n-skip>{e.script}</p>}
            {(canLocate || (e.url && e.tool === 'generate_image')) &&
              <button type="button" className="vl-link" onClick={() => e.url && e.tool === 'generate_image' ? preview(e.url) : locate(e.segment! - 1)}>
                {e.poster && <img loading="lazy" src={e.poster} alt="" />}
                {e.url ? e.tool === 'generate_image' ? t('查看首帧') : t('同步预览') : t('定位片段')} <ChevronRight size={12} />
              </button>}
          </div>
        </article>
      })}
      {!events.length && <p className="vl-empty">{t(filter === 'ready' ? '还没有已完成的片段' : isActive ? '等待任务回报进度' : '暂无记录')}</p>}
    </div>
    {snapshot && changed && <button type="button" className="vl-new" onClick={resume}>{t('有新输出，回到最新')}</button>}
  </div>
}

type Note = { text: string; at: number; reviewed: boolean }

function SegmentNote({ id, time, seek, ready, drafts }: {
  id: string; time: number; seek: (at: number) => void; ready: boolean; drafts: Map<string, Note>
}) {
  const t = useT()
  const [note, setNote] = useState<Note | null>(() => {
    try { return JSON.parse(sessionStorage.getItem(id) || 'null') } catch { return null }
  })
  const [draft, setDraft] = useState<Note | undefined>(() => drafts.get(id))
  const edit = (next?: Note) => {
    if (next) drafts.set(id, next)
    else drafts.delete(id)
    setDraft(next)
  }
  const save = (value: Note | null) => {
    setNote(value)
    edit(undefined)
    try {
      if (value) sessionStorage.setItem(id, JSON.stringify(value))
      else sessionStorage.removeItem(id)
    } catch { /* Restricted storage still permits in-memory review. */ }
  }
  return <div className="vl-note">
    {note && <button type="button" onClick={() => seek(note.at)}>
      {note.reviewed ? <Check size={14} /> : <Flag size={14} />} {clock(note.at)}　{note.text || t('已核对')}
    </button>}
    {draft ? <>
      <textarea rows={3} autoFocus maxLength={500} placeholder={t('记录需要调整的动作、口播或画面')}
        aria-label={t('标记待改')} value={draft.text} onChange={e => edit({ ...draft, text: e.target.value })} />
      <div className="vl-row"><small>{clock(draft.at)} · {t('仅当前标签页可见')}</small>
        <Button variant="outline" size="xs" onClick={() => edit(undefined)}>{t('取消')}</Button>
        <Button size="xs" disabled={!draft.text.trim()} onClick={() => save(draft)}>{t('保存')}</Button>
      </div>
    </> : <div className="vl-row">
      <Button size="sm" variant="outline" onClick={() => {
        seek(time)
        edit({ text: note?.text ?? '', at: time, reviewed: false })
      }}>
        <Flag size={14} />{t('标记待改')}
      </Button>
      {note && <Button variant="ghost" size="xs" onClick={() => save(null)}>{t('清除')}</Button>}
      {ready && !note?.reviewed && <Button size="sm" onClick={() => save({ text: note?.text ?? '', at: note?.at ?? time, reviewed: true })}>
        <Check size={14} />{t('标记已核对')}
      </Button>}
    </div>}
  </div>
}

export function ViralLiveWorkspace(props: Props) {
  const { run, player, firstTake, finalUrl, still, storyboard, disconnected } = props
  const t = useT()
  const { team, uid } = useTeam()
  const [drafts] = useState(() => new Map<string, Note>())
  const active = ['running', 'queued'].includes(run.status)
  const [tick, setTick] = useState(Date.now)
  useEffect(() => {
    if (!active || disconnected) return
    const timer = window.setInterval(() => {
      if (!document.hidden) setTick(Date.now())
    }, 1000)
    const onVisible = () => { if (!document.hidden) setTick(Date.now()) }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [active, disconnected])
  const model = useMemo(() => {
    const current = buildViralProgress(run, tick)
    if (disconnected) {
      for (const row of [...current.stages, ...current.tasks, ...current.segments]) row.etaSec = null
    }
    return current
  }, [run, tick, t, disconnected])
  const { stages, tasks, segments, events } = model
  const [selected, setSelected] = useState(0)
  const [time, setTime] = useState(0)
  const [seek, setSeek] = useState<{ time: number }>()
  const [pane, setPane] = useState<'review' | 'output'>(active || storyboard ? 'output' : 'review')
  const [dialog, show] = useState<'tasks' | 'settings' | 'output' | 'image'>()
  const [stage, setStage] = useState('')
  const [image, setImage] = useState('')
  const storyRef = useRef<HTMLDivElement>(null)
  const sources = useViralRunSources(run)
  const part = segments[selected]
  const current = stages.find(s => s.state === 'running') ?? stages.find(s => s.state === 'waiting')
  const running = tasks.filter(a => a.state === 'running')
  const producing = running.filter(a => a.tool === 'generate_video' && a.segment)
  const ready = segments.filter(s => s.url)
  const stopped = firstTake || run.status === 'awaiting_confirmation'
  const finished = !stopped && run.status === 'done'
  const film = finalUrl && !storyboard ? normalizeMediaUrl(finalUrl) : undefined
  const original = useRef<HTMLVideoElement>(null)
  const source = storyboard ? undefined : sources?.cards.find(c => c.video)?.urls[0]
  const reference = usePreviewClip(run.id, 'source', original, source, finished)
  const output = usePreviewClip(run.id, 'output', player, film, finished)
  const previewStage = output.stage
  const eta = active && !disconnected ? model.etaSec : null
  const stale = running.some(task => task.updatedAt && tick - task.updatedAt >= 60_000)
  const latest = events.at(-1)
  const openTasks = (id = '') => { setStage(id); show('tasks') }
  const preview = (url: string) => { setImage(url); show('image') }
  const locate = (index: number, at?: number) => {
    if (!segments[index] && at == null) return
    if (storyboard) {
      setSelected(index)
      show(undefined)
      requestAnimationFrame(() => {
        const frame = storyRef.current?.querySelector<HTMLElement>(`[data-viral-frame="${index + 1}"]`)
        frame?.focus({ preventScroll: true })
        frame?.scrollIntoView({ block: 'center' })
      })
      return
    }
    const time = at ?? segments[index].start
    setSelected(index)
    setSeek({ time })
    setTime(time)
    show(undefined)
  }
  const onTime = (at: number) => {
    setTime(at)
    const index = segments.findIndex(s => s.start <= at && at < s.end)
    if (index >= 0) setSelected(index)
  }

  useEffect(() => {
    setPane(active || storyboard ? 'output' : 'review')
  }, [active, !!storyboard])
  useEffect(() => {
    if (selected >= segments.length) setSelected(0)
  }, [segments.length, selected])
  const heading = disconnected ? t('进度更新已中断')
    : run.status === 'queued' ? t('排队中…')
    : model.retaking ? t('自动补拍中')
    : producing.length && producing.length <= 4 ? t('正在生成第 {n} 段').replace('{n}', producing.map(task => task.segment).join(', '))
    : active && current ? current.title
    : finished && (previewStage === 'error' || previewStage === 'timeout') ? t('成片已生成，预览加载失败')
    : finished && previewStage === 'retrying' ? t('成片已生成，正在重连预览')
    : finished && previewStage === 'loading' ? t('成片已生成，正在加载预览')
    : props.title
  const context = [props.reviewRequired && heading !== props.title ? props.title : '', model.total ? t('已完成 {done} / {total} 项任务').replace('{done}', String(model.done)).replace('{total}', String(model.total)) : '',
    run.status === 'queued' && run.queue_position ? t('前面还有 {n} 个任务').replace('{n}', String(run.queue_position))
      : ready.length ? t('已生成 {done} / {total} 段').replace('{done}', String(ready.length)).replace('{total}', String(segments.length))
      : running[0]?.detail].filter(Boolean).join(' · ')
  const estimate = run.estimate_usd > 0 ? formatCost(run.estimate_usd) : undefined
  const charge = run.credits?.charged != null ? run.credits.charged + ' ' + t('积分') : run.cost_usd > 0 ? formatCost(run.cost_usd) : null
  const shared = {
    run, model, selected, time, disconnected, onSelect: locate,
    source, finalUrl: film, previewStage,
    poster: props.poster && normalizeMediaUrl(props.poster),
  }
  const feed = <LiveFeed model={model} selected={selected} locate={locate} preview={preview} isActive={active && !disconnected} />
  const canReview = !!(part?.url || finalUrl)
  const inspector = <>
    {part && !storyboard && <div className="vl-row">
      <b>{t('第 {n} 段').replace('{n}', String(selected + 1))} · {t(labels[part.state])}</b>
      <span>{part.start.toFixed(1)} – {part.end.toFixed(1)} s</span>
    </div>}
    {props.review}
    {!storyboard && part && <SegmentNote key={run.items?.[0]?.attempts + ':' + selected}
      id={['viral-note', uid, team, run.id, run.items?.[0]?.attempts, selected].join(':')} drafts={drafts}
      time={time} seek={at => locate(selected, at)} ready={canReview} />}
    {!active && <ViralRunSources run={run} player={player} />}
    {props.instructions}
  </>
  return <PreviewClips.Provider value={{ source: reference, output }}>
  <div className="vl-workspace viral-results">
    <div className="vl-top vl-row">
      <button type="button" onClick={props.back}><ArrowLeft size={15} />{t('返回编辑')}</button>
      <b className="truncate" data-i18n-skip>{run.title}</b>
      <div className="vl-actions">{props.actions}</div>
    </div>
    <header className="vl-head">
      <div className="vl-total"><span>{model.pct}<em>%</em></span>
        <small>{t(finished ? film ? '生成进度' : '总进度' : '预估总进度')}</small></div>
      <div className="vl-title">
        <div className="vl-status" role="status">
          <h1>{heading}</h1>
          {active && !disconnected && <span className="vl-wave" aria-hidden><i /><i /><i /><i /><i /></span>}
          <span>{context}</span>
        </div>
        <Meter pct={model.pct} title={t(finished && film ? '生成进度' : '总进度')} />
      </div>
      {(active || stopped) && <div className="vl-eta">
        <small><Clock3 size={13} />{t('预计剩余')}</small>
        <b>{eta != null ? '≈ ' + clock(eta) : t(disconnected || stopped ? '已暂停' : run.status === 'queued' ? '等待接单' : stale ? '等待模型更新' : '估时中')}</b>
      </div>}
      <div className="vl-elapsed"><small>{t('已用时')}</small><b>{clock(model.elapsedSec)}</b></div>
      <button type="button" className="vl-outline" onClick={() => openTasks()}>
        <ListChecks size={16} />{t('任务详情')}<ChevronRight size={13} />
      </button>
    </header>
    {props.alert}
    {active && latest && <button className="vl-ticker" type="button" onClick={() => show('output')}>
      <i /> <b>{t('实时输出')}</b><span className="truncate">{latest.title} · {latest.script || latest.text}</span><ChevronRight size={14} />
    </button>}
    <div className="vl-panel" data-frames={!!storyboard}>
      <aside className="vl-rail">
        <StageList model={model} open={openTasks} />
        <button type="button" className="vl-settings" onClick={() => show('settings')}>
          <SlidersHorizontal size={14} />{t('素材与参数')} <ChevronRight size={14} />
        </button>
        {(active ? estimate : charge) && <button type="button" className="vl-settings vl-credit" onClick={() => show('settings')}>
          <Coins size={14} />{t(active ? '预计' : '已花费')} {active ? estimate : charge}<ChevronRight size={14} />
        </button>}
      </aside>
      {storyboard ? <div className="vl-story" ref={storyRef}>{storyboard}</div>
        : <ViralLivePlayer {...shared} seek={seek} onTime={onTime} onPreview={preview} onTasks={openTasks}
          original={original} finalPlayer={player} still={still && normalizeMediaUrl(still)}
          background={sources?.cards.find(c => !c.video)?.urls[0]} />}
      <aside className="vl-inspector">
        <div className="vl-tabs vl-row">
          <Segmented size="sm" aria-label={t('复刻记录')} value={pane} onChange={setPane}
            options={[
              { label: t('实时输出'), value: 'output', icon: <i className="vl-dot" data-active={active && !disconnected} /> },
              { label: t(props.download ? '成片' : storyboard ? '素材与参数' : finished && finalUrl ? '成片核对' : '片段核对'), value: 'review' },
            ]} />
          <button type="button" aria-label={t('查看全部输出')} onClick={() => show('output')}><Maximize2 size={15} /></button>
        </div>
        <div hidden={pane !== 'output'} className="vl-feed-slot">{feed}</div>
        <div className="vl-review" hidden={pane !== 'review'}>
          {props.download ? <ViralDirectorResult run={run} download={props.download}>{inspector}</ViralDirectorResult> : inspector}
        </div>
        {pane === 'output' && !storyboard && <div className="vl-footer">
          <Button variant="outline" size="sm" onClick={() => show('settings')}><SlidersHorizontal size={14} />{t('素材与参数')}</Button>
          <Button size="sm" onClick={() => setPane('review')}>
            {canReview ? <Play size={13} /> : <Flag size={13} />}
            {props.download ? t('成片') : part ? t('核对第 {n} 段').replace('{n}', String(selected + 1)) : t('片段核对')}
          </Button>
        </div>}
      </aside>
      {!storyboard && <ViralLiveTimeline {...shared} source={reference.playback} finalUrl={output.playback || film} />}
    </div>
    <Dialog open={!!dialog} onOpenChange={open => { if (!open) show(undefined) }}>
      <DialogContent aria-describedby={undefined} className="native vl-dialog">
        <DialogTitle>{t(dialog === 'tasks' ? '全部任务' : dialog === 'settings' ? '素材与参数' : dialog === 'image' ? '查看首帧' : '实时输出')}</DialogTitle>
        {dialog === 'tasks' && <TaskDetails model={model} focus={stage} locate={locate} run={run} />}
        {dialog === 'output' && feed}
        {dialog === 'image' && <img className="mx-auto max-h-[70dvh] max-w-full object-contain" alt={t('查看首帧')} src={image} />}
        {dialog === 'settings' && <div className="vl-review">
          <ViralRunSources run={run} player={player} />
          <RunSettings run={run} />
          <div className="vl-row">
            {estimate && <span>{t('预计')} {estimate}</span>}
            {charge && <span>{t('已花费')} {charge}</span>}
          </div>
          {props.instructions}
          <Button variant="outline" onClick={() => openTasks()}>{t('全部任务')}</Button>
        </div>}
      </DialogContent>
    </Dialog>
  </div>
  </PreviewClips.Provider>
}

// Read the submitted parameters, never the editable draft behind the workspace.
function RunSettings({ run }: { run: FlowRun }) {
  const models = useEngineStore(state => state.models)
  const t = useT()
  const meta = run.meta?.viral_video ?? run.meta?.viral_shot_remake
  const videos = (run.nodes ?? []).filter(node => node.tool === 'generate_video')
  const item = run.items?.[0]
  const effective = videos.map(node => ({ ...node.args, ...item?.overrides?.[node.ref] }))
  const values = (key: string) => Array.from(new Set(effective.map(args => args[key]).filter(Boolean)))
  const codes = values('model')
  const names = (codes.length ? codes : [meta?.model]).filter(Boolean).map(code => modelNameForCode(models, code))
  const specs = [values('resolution').join(' / ') || meta?.resolution, meta?.aspect_ratio, meta?.language && t(viralLanguageLabel(meta.language))]
  return <dl className="space-y-2 border-y border-line py-3 text-sm">
    {!!names.length && <div className="vl-row"><dt>{t('视频模型')}</dt><dd data-i18n-skip>{names.join(' / ')}</dd></div>}
    {!!specs.filter(Boolean).length && <div className="vl-row"><dt>{t('输出规格')}</dt><dd>{specs.filter(Boolean).join(' · ')}</dd></div>}
    {meta?.duration > 0 && <div className="vl-row"><dt>{t('视频时长')}</dt><dd>{meta.duration}s</dd></div>}
  </dl>
}
