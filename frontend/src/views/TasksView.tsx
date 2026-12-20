import { AnimatedEmpty } from '@/components/AnimatedEmpty'
import { imageSrc } from '@/lib/imageUrl'
import { TrailSearch, TrailTabs, TrailTitle } from '@/components/market/Trail'
import { recordTime } from '@/stores/workspacePrefs'
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '@/components/ui/dialog'
import { formatCredits } from '@/components/CreditsButton'
import { useInfiniteQuery } from '@tanstack/react-query'
import { useTeam } from '@/api/work'
import { taskAppName, taskAppPath } from '@/lib/taskOrigin'
import { useT } from '@/stores/locale'
import '@/styles/taskCenter.css'
import { useEffect, useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { ArrowRight, ArrowUpRight, Bell, Blocks, ChevronRight, Image as ImageIcon, Loader2, Play, RefreshCw, RotateCcw, Square, UserRound, Video } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { TraceList, type StepState } from '@/components/ui/status'
import { useFlowRun } from '@/components/flows/RunParts'
import { activeSteps } from '@/lib/flowItem'
import { cancelFlowRun, getFlowRun, listFlowRuns, rerunFlowItem, resumeFlowRun, type FlowRun, type FlowRunSummary } from '@/api/flows'
import { taskPageSize, useTasksStore, viralTaskReview } from '@/stores/tasks'
import { OP_BY_TOOL } from '@/lib/opNodes'
import { cleanError } from '@/lib/brand'
import { translateRunError } from '@/lib/runError'
import { formatCost } from '@/lib/models'
import { toast } from '@/lib/toast'
import { cn } from '@/lib/utils'

type Filter = 'all' | 'active' | 'attention' | 'done'

const isActiveRun = (r: FlowRunSummary) => r.status === 'running' || r.status === 'queued'
const needsAttention = (r: FlowRunSummary) =>
  r.status === 'awaiting_confirmation' ||
  r.status === 'failed' ||
  r.status === 'interrupted' ||
  r.status === 'budget' ||
  (r.status === 'done' && (r.failed_count > 0 || !!viralTaskReview(r)))

const filters = [
  ['all', '全部任务'], ['active', '生成中'], ['done', '已完成'], ['attention', '失败与待处理'],
] as const

function includesRun(r: FlowRunSummary, value: Filter) {
  if (value === 'active') return isActiveRun(r)
  if (value === 'attention') return needsAttention(r)
  return value === 'all' || (r.status === 'done' && !needsAttention(r))
}

function StatusChip({ r }: { r: FlowRunSummary }) {
  const t = useT()
  const tone = needsAttention(r) ? 'warn' : isActiveRun(r) ? 'live' : r.status === 'done' ? 'done' : 'idle'
  const label = viralTaskReview(r)?.label ?? (r.status === 'awaiting_confirmation' ? '待确认文案' : r.status === 'failed' ? '失败'
    : needsAttention(r) ? '待处理' : r.status === 'queued' ? '排队中' : r.status === 'running' ? '生成中'
      : r.status === 'done' ? '已完成' : '已取消')
  return <span className="task-state" data-tone={tone}>{t(label)}</span>
}

function TaskPreview({ run }: { run: FlowRunSummary }) {
  const [failed, setFailed] = useState('')
  const preview = run.preview?.[0]
  const clip = !!preview && /\.(mp4|mov|webm|m4v)(?:[?#]|$)/i.test(preview)
  const video = clip || ['viral-video', 'storyboard-join', 'storyboard-clips', 'drama-master'].includes(run.app_id) ||
    run.app_id.startsWith('media:video_')
  const url = (!clip && preview) || run.input_cover
  const Icon = video ? Video : run.app_id.startsWith('talent:') ? UserRound : run.app_id.startsWith('tpl:') ? Blocks : ImageIcon
  return <span aria-hidden className="task-preview" data-video={video}>
    {url && url !== failed
      ? <img loading="lazy" decoding="async" src={imageSrc(url, 256)} alt="" onError={() => setFailed(url)} />
      : <Icon size={21} strokeWidth={1.6} />}
    {video && url && url !== failed && <span><Play size={9} fill="currentColor" /></span>}
  </span>
}

function taskFormat(r: FlowRunSummary) {
  const video = r.meta?.viral_video
  const duration = Number(video?.duration)
  return [duration > 0 && Number.isFinite(duration) ? Math.round(duration * 10) / 10 + ' s' : r.meta?.aspectRatio,
    video?.resolution || r.meta?.resolution].filter(x => typeof x === 'string' && x).join(' · ')
}

function TaskRow({ r, unseen, open }: { r: FlowRunSummary; unseen: boolean; open: () => void }) {
  const t = useT()
  const review = viralTaskReview(r)
  const path = review ? review.path : taskAppPath(r)
  const date = recordTime(r.created_at)
  const cost = r.credits?.charged
  const title = r.title || t(taskAppName(r))
  const format = taskFormat(r)
  return <tr data-task-row>
    <td>
      <Link to={path || '/apps/runs/' + r.id} className="task-title" title={t(review?.action ?? (path ? '回到原应用' : '查看结果'))}>
        <TaskPreview run={r} />
        <span className="task-copy">
          <span className="task-name">
            <strong data-i18n-skip>{title}</strong>
            {path && <ArrowUpRight size={15} aria-hidden />}
            {unseen && <span className="task-new">{t('新')}</span>}
          </span>
          <span className="task-meta">
            <span data-i18n-skip>{t(taskAppName(r))}</span>
            {format && <span data-i18n-skip>{format}</span>}
            <time dateTime={r.created_at}>{date.slice(5)}</time>
          </span>
        </span>
      </Link>
    </td>
    <td>
      <StatusChip r={r} />
      {r.status === 'queued' && !!r.queue_position && <small>{t('前面还有 {0} 个任务排队').replace('{0}', String(r.queue_position - 1))}</small>}
    </td>
    <td>{review?.state === 'first_take' ? t('暂停') : `${r.done_count} / ${r.total}`}</td>
    <td><time title={date} dateTime={r.created_at}>{date.slice(5)}</time></td>
    <td>{cost != null ? formatCredits(cost) : formatCost(r.cost_usd, false)}<span> {t('积分')}</span></td>
    <td>
      <button type="button" className="task-details" onClick={open} aria-label={t('任务详情') + ' · ' + title}>
        {t('详情')}<ChevronRight size={14} aria-hidden />
      </button>
    </td>
  </tr>
}

/** Show one row per batch item or one row per node for a single item. */
function planSteps(run: FlowRun): Array<{ key: string; label: string; state: StepState; statusLabel?: string }> {
  const ended = !isActiveRun(run)
  if (run.items.length > 1) {
    return run.items.map((it) => ({
      key: `i${it.index}`,
      label: it.inputs
        ? Object.values(it.inputs)
            .flat()
            .find((v) => v?.label)?.label || `第 ${it.index + 1} 项`
        : `第 ${it.index + 1} 项`,
      state:
        it.status === 'done'
          ? 'ready'
          : it.status === 'needs_review'
            ? 'ready'
            : it.status === 'running'
              ? 'working'
              : it.status === 'failed'
                ? 'error'
                : it.status === 'cancelled'
                  ? 'stopped'
                  : 'queued',
      statusLabel: it.status === 'needs_review' ? '待审核' : undefined,
    }))
  }
  const item = run.items[0]
  const paused = viralTaskReview(run)?.state === 'first_take'
  const steps = new Map((item?.steps ?? []).map((s) => [s.ref, s]))
  return run.nodes
    .filter((n) => n.tool !== 'prompt_template')
    .map((n) => {
      const working = !ended && activeSteps(item).some(p => p.ref === n.ref)
      const s = working ? undefined : steps.get(n.ref)
      const state: StepState =
        s?.status === 'done'
          ? 'ready'
          : s?.status === 'failed'
            ? 'error'
            : working
              ? 'working'
              : paused || (ended && run.status !== 'done')
                ? 'stopped'
                : 'queued'
      return { key: n.ref, label: n.name || OP_BY_TOOL[n.tool]?.title || n.ref, state,
        statusLabel: state === 'stopped' && paused ? '待确认' : undefined }
    })
}

export default function TasksView() {
  const recent = useTasksStore((s) => s.runs)
  const loaded = useTasksStore((s) => s.loaded)
  const refresh = useTasksStore((s) => s.refresh)
  const unseen = useTasksStore((s) => s.unseen)
  const markSeen = useTasksStore((s) => s.markSeen)
  const [busy, setBusy] = useState<string | null>(null)
  const { uid, team } = useTeam()
  const t = useT()
  const [params, setParams] = useSearchParams()
  const filter = filters.find(([key]) => key === params.get('status'))?.[0] ?? 'all'
  const q = params.get('q') || ''
  const change = (key: string, value: string) => {
    setParams(prev => {
      const next = new URLSearchParams(prev)
      if (value) next.set(key, value)
      else next.delete(key)
      return next
    }, { replace: true, preventScrollReset: true })
  }
  const [selected, setSelected] = useState<string | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const loadFailed = useTasksStore(s => s.loadFailed)

  useEffect(() => { void refresh() }, [refresh])
  useEffect(() => () => markSeen(), [markSeen])

  // Only the recent page is polled globally. Older pages load on demand,
  // and are retained for Back navigation without mixing workspaces.
  const boundary = recent.at(-1)?.id
  const history = useInfiniteQuery({
    queryKey: ['task-history', uid, team],
    initialPageParam: '',
    enabled: false, retry: false,
    queryFn: async ({ pageParam }) => {
      const before = pageParam || boundary
      return { before, rows: await listFlowRuns({ limit: taskPageSize, before }) }
    },
    getNextPageParam: ({ before, rows }) => rows.length === taskPageSize && rows.at(-1)?.id !== before ? rows.at(-1)?.id : undefined,
  })
  // A new submission can push a row off the polled page. Rebase the
  // requested history on its new boundary without dropping that row.
  const firstCursor = history.data?.pages[0]?.before
  const { refetch: refreshHistory } = history
  useEffect(() => {
    if (boundary && firstCursor && firstCursor !== boundary) void refreshHistory()
  }, [boundary, firstCursor, refreshHistory])
  const more = history.data ? history.hasNextPage : recent.length === taskPageSize
  const runs = useMemo(() => {
    const all = new Map(recent.map(r => [r.id, r]))
    for (const page of history.data?.pages ?? []) for (const r of page.rows) if (!all.has(r.id)) all.set(r.id, r)
    return Array.from(all.values())
  }, [recent, history.data])
  const matched = useMemo(() => {
    const kw = q.trim().toLowerCase()
    return !kw ? runs : runs.filter(r => [r.title, t(taskAppName(r)), taskFormat(r), r.id].join(' ').toLowerCase().includes(kw))
  }, [runs, q, t])
  const shown = useMemo(() => {
    const rank = (r: FlowRunSummary) => r.status === 'running' ? 0 : r.status === 'queued' ? 1 : 2
    return matched.filter(r => includesRun(r, filter)).sort((a, b) =>
      rank(a) - rank(b) || (a.status === 'queued' ? (a.queue_position ?? 0) - (b.queue_position ?? 0) : 0)
      || b.created_at.localeCompare(a.created_at))
  }, [matched, filter])
  const current = runs.find(r => r.id === selected)
  const refreshList = async () => {
    setRefreshing(true)
    try {
      await Promise.all([refresh(), history.data && history.refetch()])
    } finally {
      setRefreshing(false)
    }
  }

  const act = async (id: string, fn: () => Promise<unknown>, ok: string) => {
    setBusy(id)
    try {
      await fn()
      toast.success(ok)
      await refreshList()
    } catch (err: any) {
      toast.error(cleanError(err?.message) || '操作失败')
    } finally {
      setBusy(null)
    }
  }

  // Restart failed items individually and keep successful ones. Resume a failed or interrupted run as a whole.
  const retryFailed = (r: FlowRunSummary) =>
    act(
      r.id,
      async () => {
        const run = await getFlowRun(r.id)
        const failed = run.items.filter((i) => i.status === 'failed')
        for (const it of failed) await rerunFlowItem(r.id, it.index)
      },
      `已重试「${r.title}」里失败的 ${r.failed_count} 项`,
    )
  const resume = (r: FlowRunSummary) =>
    act(
      r.id,
      () => resumeFlowRun(r.id, r.status === 'budget' ? Math.max(r.max_cost_usd * 1.5, r.cost_usd + 0.5) : undefined),
      '已继续',
    )
  const cancel = (r: FlowRunSummary) => act(r.id, () => cancelFlowRun(r.id), '已取消')

  const unseenSet = useMemo(() => new Set(unseen), [unseen])
  const filterCounts = useMemo(() => {
    const counts = Object.fromEntries(filters.map(([key]) => [key, 0])) as Record<Filter, number>
    for (const r of matched) {
      for (const [key] of filters) {
        if (includesRun(r, key)) counts[key]++
      }
    }
    return counts
  }, [matched])

  return (
    <div className="cape">
      <div className="page task-center">
        <TrailTitle title={t('任务中心')} sub={t('点击任务名称，回到原应用继续编辑。')}>
          <Link to="/messages" className="action" aria-label={t('消息中心')}>
            <Bell size={16} /><span>{t('消息中心')}</span>
          </Link>
        </TrailTitle>
        <div className="task-toolbar">
          <TrailTabs<Filter> label={t('筛选任务')} value={filter} change={value => change('status', value === 'all' ? '' : value)}
            items={filters.map(([key, label]) => [key, <>{t(label)}<span>{filterCounts[key]}{key === 'all' && more && !q && '+'}</span></>])} />
          <div className="task-tools">
            <TrailSearch label={t('搜索任务或应用')} value={q} change={v => change('q', v)} />
            <button className="action" type="button" title={t('刷新')} aria-label={t('刷新')} onClick={refreshList} disabled={refreshing}>
              <RefreshCw size={15} className={refreshing ? 'animate-spin' : ''} />
            </button>
          </div>
        </div>
        {loadFailed && <div role="alert" className="task-notice">{t('加载数据失败，请稍后重试')}</div>}
        {shown.length ? <div className="task-history">
          <table aria-label={t('任务中心')}>
            <thead>
              <tr>{['任务名称 / 应用', '状态', '进度', '开始时间', '积分', '操作'].map(key =>
                <th key={key} scope="col">{t(key)}</th>)}</tr>
            </thead>
            <tbody>
              {shown.map(r => <TaskRow key={r.id} r={r} unseen={unseenSet.has(r.id)} open={() => setSelected(r.id)} />)}
            </tbody>
          </table>
        </div> : !loadFailed && <div className="sheet col center" role="status">
          {loaded ? <AnimatedEmpty scene={q || filter !== 'all' ? 'search' : 'history'} /> : <Loader2 className="animate-spin" />}
          <h2>{t(!loaded ? '正在加载任务…' : q || filter !== 'all' ? '没有匹配的任务' : '还没有任务')}</h2>
          {loaded && !more && <Link to="/apps" className="action primary">{t('去应用中心')}</Link>}
        </div>}
        <footer className="task-footer">
          <Link to="/settings/notifications" className="muted">{t('通知设置')}</Link>
          {(more || history.isError) && <button type="button" className="action" disabled={history.isFetching}
            onClick={() => void (history.isRefetchError ? history.refetch() : history.fetchNextPage())}>
            {history.isFetching && <Loader2 size={15} className="animate-spin" />}
            {t(history.isError ? '重试' : '加载更多')}
          </button>}
        </footer>

        <Dialog
          open={!!current}
          onOpenChange={(v) => {
            if (!v) setSelected(null)
          }}
        >
          <DialogContent className="max-h-[90dvh] overflow-y-auto">
            <DialogTitle>生成任务详情</DialogTitle>
            <DialogDescription>{current && t(taskAppName(current))}</DialogDescription>
            {current && (
              <TaskDetail
                key={current.id}
                r={current}
                busy={busy === current.id}
                onCancel={() => void cancel(current)}
                onResume={() => void resume(current)}
                onRetry={() => void retryFailed(current)}
              />
            )}
          </DialogContent>
        </Dialog>
      </div>
    </div>
  )
}

function TaskDetail({
  r,
  busy,
  onCancel,
  onResume,
  onRetry,
}: {
  r: FlowRunSummary
  busy: boolean
  onCancel: () => void
  onResume: () => void
  onRetry: () => void
}) {
  const { run, error, refresh } = useFlowRun(r.id)
  const review = viralTaskReview(run ?? r)
  const origin = review ? undefined : taskAppPath(r)
  const t = useT()
  const steps = run ? planSteps(run) : []
  const active = isActiveRun(r)
  const note = review
    ? t(review.detail)
    : r.error && needsAttention(r)
      ? translateRunError(cleanError(r.error))
      : r.app_id === 'viral-video'
        ? taskFormat(r)
        : active
          ? '已完成的图可以在结果页先看、先审核。'
          : r.status === 'done'
            ? r.failed_count
              ? `${r.failed_count} 项失败，其余可以审核、下载或在画布中打开。`
              : '可以逐张审核、下载，或在画布中打开继续改。'
            : ''
  return (
    <aside className="rounded-xl border border-line bg-sheet p-3.5 lg:sticky lg:top-[90px]" aria-label="任务详情">
      <div className="flex items-start justify-between gap-2">
        <h2 className="min-w-0 text-[17px] font-bold leading-snug" data-i18n-skip>{r.title}</h2>
        <StatusChip r={run ?? r} />
      </div>

      {error && !run ? <button type="button" className="text-hot underline" onClick={() => void refresh()}>加载失败，点击重试</button> : run ? (
        steps.length > 0 && <TraceList steps={steps} className="bg-recess" />
      ) : (
        <div className="flex justify-center rounded-lg border border-line py-6">
          <Loader2 className="size-4 animate-spin text-mute" />
        </div>
      )}
      {note && <p className={cn('mt-2.5 text-xs', r.error && needsAttention(r) ? 'text-hot' : 'text-mute')}>{note}</p>}
      <p className="mono mt-2 text-faint">
        {r.status === 'done' || r.cost_usd ? `已用 ${formatCost(r.cost_usd)}` : `预计 ${formatCost(r.estimate_usd)}`} ·{' '}
        {review?.state === 'first_take' ? t('暂停') : `${r.done_count}/${r.total}`}
        {r.failed_count ? ` · 失败 ${r.failed_count}` : ''} · {recordTime(r.created_at).slice(5)}
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button asChild>
          <Link to={review?.path ?? `/apps/runs/${r.id}`}>
            <ArrowRight />
            {t(review?.action ?? (r.status === 'awaiting_confirmation' ? '确认文案' : active ? '查看进度' : '查看结果'))}
          </Link>
        </Button>
        {origin && origin !== '/apps/runs/' + r.id && <Button asChild variant="outline">
          <Link to={origin}><ArrowUpRight />{t('回到原应用')}</Link>
        </Button>}
        {active && (
          <Button variant="outline" disabled={busy} onClick={onCancel}>
            <Square />
            取消
          </Button>
        )}
        {(!r.work_id || !r.done_count) && (r.status === 'interrupted' || r.status === 'budget' || r.status === 'failed') && (
          <Button variant="outline" disabled={busy} onClick={onResume}>
            <RotateCcw />
            {r.status === 'budget' ? '提高上限继续' : '继续'}
          </Button>
        )}
        {r.work_id && <Button asChild variant="outline"><Link to={'/works/' + r.work_id}>工作详情</Link></Button>}
        {!r.work_id && r.status === 'done' && r.failed_count > 0 && (
          <Button variant="outline" disabled={busy} onClick={onRetry}>
            <RotateCcw />
            重试失败项
          </Button>
        )}
      </div>
    </aside>
  )
}
