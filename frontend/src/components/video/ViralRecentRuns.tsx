import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { ArrowUpRight, ChevronDown, Clapperboard, Copy, Film, Image, Loader2 } from 'lucide-react'
import { listFlowRuns, type FlowRun, type FlowRunSummary } from '@/api/flows'
import { useTeam } from '@/api/work'
import { runStatusInfo } from '@/components/flows/RunParts'
import { imageSrc } from '@/lib/imageUrl'
import { formatCost } from '@/lib/models'
import { validRunKey } from '@/lib/taskOrigin'
import { useT } from '@/stores/locale'
import { viralTaskReview } from '@/stores/tasks'
import { recordTime } from '@/stores/workspacePrefs'

// Older automatic titles frequently have a storage hash instead of a product name.
// Keep the submitted title untouched in run details and downloads.
export function viralRunTitle(run: FlowRunSummary, t: ReturnType<typeof useT>) {
  const title = run.title?.trim()
  const generated = title?.match(/^(?:TikTok 爆款复刻|原片复刻|原片直编|逐镜复刻首帧|逐镜复刻成片)\s*·\s*(.*)$/i)
  if (title && !generated) return title
  const name = generated?.[1].trim()
  const talent = run.meta?.viral_video?.controls?.talentName
  const product = name && !/^(?:[a-f0-9-]{14,}|\d{10,}[_-][\w-]*)$/i.test(name) ? name : ''
  const kind = run.meta?.viral_stage === 'direct_edit' || run.meta?.viral_video?.work_mode === 'direct_edit' ? t('原片复刻')
    : run.meta?.viral_stage === 'shot_frames' ? t('逐镜首帧')
      : run.meta?.viral_stage === 'shot_render' ? t('逐镜复刻成片')
        : run.meta?.viral_stage === 'preview' ? t('原创开场首帧') : t('视频复刻')
  return [typeof talent === 'string' && talent, product || kind].filter(Boolean).join(' · ')
}

function Cover({ run, cover }: { run: FlowRunSummary; cover?: string }) {
  const [loaded, setLoaded] = useState('')
  const [failed, setFailed] = useState('')
  const src = cover && !/\.(?:mov|mp4|webm|m4v)(?:[?#]|$)/i.test(cover) ? imageSrc(cover, 256) : undefined
  const frame = ['preview', 'shot_frames'].includes(run.meta?.viral_stage)
  const Icon = frame ? Image : Film
  const duration = Number(run.meta?.viral_video?.duration)
  return <span className="vr-cover" aria-hidden="true">
    {src && failed !== src
      ? <img src={src} alt="" decoding="async" loading="lazy" data-loaded={loaded === src}
          onLoad={() => setLoaded(src)} onError={() => setFailed(src)} />
      : <Icon size={23} strokeWidth={1.5} />}
    {!frame && Number.isFinite(duration) && duration > 0 && <small>{Number(duration.toFixed(2))}s</small>}
  </span>
}

function RecordCard({ run, cover, disabled, open }: {
  run: FlowRunSummary; cover?: string; disabled: boolean; open: (id: string) => void
}) {
  const t = useT()
  const date = recordTime(run.created_at)
  const status = runStatusInfo(run.status)
  const review = viralTaskReview(run)
  const label = t(review?.label ?? status.label)
  const title = viralRunTitle(run, t)
  const resolution = run.meta?.viral_video?.resolution
  const cost = run.credits?.charged != null ? run.credits.charged + ' ' + t('积分') : run.cost_usd > 0 ? formatCost(run.cost_usd) : ''
  const reuse = !disabled && !run.work_id && run.own_run !== false && run.status === 'done' &&
    (run.meta?.viral_video || run.meta?.preview_id) && validRunKey(run.id) &&
    '/apps/viral-video?restore=' + run.id + '&edit=1'
  return <article className="vr-card">
    <Cover run={run} cover={cover} />
    <div className="vr-info">
      <div className="vr-meta">
        <span className="vr-status" data-tone={review ? 'warn' : status.tone}>
          {run.status === 'running' ? <Loader2 size={12} className="motion-safe:animate-spin" /> : <i />}{label}
        </span>
        <time dateTime={run.created_at} title={date}>{date.replace(/^\d{4}-/, '')}</time>
      </div>
      <button type="button" className="vr-open" disabled={disabled} title={run.title}
        aria-label={[title, label, date].join(' · ')} onClick={() => open(run.id)}>
        <span data-i18n-skip>{title}</span><ArrowUpRight size={15} />
      </button>
      <div className="vr-meta">
        <span>{[typeof resolution === 'string' && resolution, cost].filter(Boolean).join(' · ')}</span>
        {reuse && <Link to={reuse} aria-label={t('复用设置') + ' · ' + title}><Copy size={12} />{t('复用设置')}</Link>}
      </div>
    </div>
  </article>
}

export function ViralRecentRuns({ active, disabled, open }: {
  active: FlowRun | null; disabled: boolean; open: (id: string) => void
}) {
  const t = useT()
  const { uid, team } = useTeam()
  const [expanded, setExpanded] = useState(false)
  const recent = useQuery({
    queryKey: ['viral-recent', uid, team], retry: false,
    queryFn: () => listFlowRuns({ app_id: 'viral-video', limit: 6 }),
  })
  const list = recent.data ?? []
  // A late list response must not roll back the workspace's current snapshot.
  const rows = active ? [active, ...list.filter(r => r.id !== active.id)]
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at)).slice(0, 6) : list
  const item = active?.items?.[0]
  const final = item?.final?.[0]
  const poster = final?.kind === 'image' ? final.url : final?.poster_url
  if (!rows.length && recent.isSuccess) return null
  return <section className="vr-history" aria-labelledby="vr-title">
    <div className="viral-heading">
      <h2 id="vr-title"><Clapperboard size={17} />{t('最近复刻记录')}</h2>
      <div>
        {rows.length > 3 && <button type="button" aria-expanded={expanded} className="viral-inline" onClick={() => setExpanded(v => !v)}>
          {t(expanded ? '收起' : '显示更多')}<ChevronDown size={14} className={expanded ? 'rotate-180' : ''} />
        </button>}
        <Link to="/tasks" className="viral-inline">{t('全部任务')}<ArrowUpRight size={15} /></Link>
      </div>
    </div>
    {recent.isError && <button type="button" className="viral-inline" onClick={() => void recent.refetch()}>
      {t('运行记录加载失败')} · {t('重新加载')}
    </button>}
    <div className="vr-grid" aria-busy={recent.isPending}>
      {!rows.length && recent.isPending && [1, 2, 3].map(i => <div key={i} className="vr-placeholder motion-safe:animate-pulse" />)}
      {rows.slice(0, expanded ? 6 : 3).map(run => {
        const summary = run === active ? list.find(r => r.id === run.id) : run
        const cover = run === active ? poster || summary?.preview?.[0] || item?.inputs?.product?.[0]?.url : run.preview?.[0]
        return <RecordCard key={run.id} run={run} cover={cover || summary?.input_cover} disabled={disabled} open={open} />
      })}
    </div>
  </section>
}
