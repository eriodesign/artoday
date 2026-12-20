import { TeamInbox } from '@/components/work/TeamInbox'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { Bell, CheckCheck, ChevronRight, CircleAlert, CircleCheck, CircleMinus, Clock, FileText, ListChecks, Loader, Settings } from 'lucide-react'
import type { FlowRunSummary } from '@/api/flows'
import { TrailTitle } from '@/components/market/Trail'
import { imageSrc } from '@/lib/imageUrl'
import { recordTime, useWorkspacePrefs } from '@/stores/workspacePrefs'
import { useTasksStore, viralTaskReview } from '@/stores/tasks'
import { useT } from '@/stores/locale'
import '@/styles/inbox.css'

const states = {
  done: ['已完成', 'ok', CircleCheck, '查看结果'],
  queued: ['排队中', 'active', Clock, '查看进度'],
  running: ['生成中', 'active', Loader, '查看进度'],
  awaiting_confirmation: ['待确认', 'warn', FileText, '确认文案'],
  budget: ['达到费用上限', 'warn', CircleAlert, '查看费用'],
  failed: ['生成失败', 'warn', CircleAlert, '查看详情'],
  interrupted: ['已中断', 'warn', CircleAlert, '查看详情'],
  cancelled: ['已取消', 'quiet', CircleMinus, '查看详情'],
  partial: ['部分失败', 'warn', CircleAlert, '查看详情'],
} as const

function describe(run: FlowRunSummary) {
  const review = viralTaskReview(run)
  if (review) return { ...review, tone: 'warn', Icon: CircleAlert }
  const status = run.status === 'done' && run.failed_count ? 'partial' : run.status
  const [label, tone, Icon, action] = states[status]
  const detail = {
    done: '已完成 ' + run.done_count + ' 项',
    partial: '已完成 ' + run.done_count + ' 项，另有 ' + run.failed_count + ' 项可重试',
    queued: run.queue_position ? '当前排在第 ' + run.queue_position + ' 位' : '等待开始处理',
    running: '已完成 ' + run.done_count + ' / ' + run.total + ' 项',
    awaiting_confirmation: '请确认文案，确认后继续生成图片',
    budget: '任务已暂停，请检查费用上限',
    failed: '打开任务查看失败原因和重试选项',
    interrupted: '任务意外中断，可在详情中继续',
    cancelled: '任务已停止',
  }[status]
  return { label, tone, Icon, action, detail, path: undefined }
}

export default function Messages() {
  const t = useT()
  const { runs, unseen, markSeen, loaded, loadFailed, refresh } = useTasksStore()
  const zone = useWorkspacePrefs((s) => s.general.timeZone)
  const [filter, select] = useState('全部')
  const notices = runs.map((run) => ({
    run, ...describe(run), unread: unseen.includes(run.id),
    time: recordTime(run.finished_at || run.created_at, zone),
  })).sort((a, b) => b.time.localeCompare(a.time))
  const unread = notices.filter((n) => n.unread)
  const groups = new Map([
    ['全部', notices], ['未读', unread],
    ['待处理', notices.filter((n) => n.tone === 'warn')],
    ['进行中', notices.filter((n) => n.tone === 'active')],
  ])
  const visible = groups.get(filter) || []
  const today = recordTime(new Date().toISOString(), zone).slice(0, 10)
  const yesterday = new Date(Date.parse(today) - 86400000).toISOString().slice(0, 10)
  const dates = new Map<string, typeof notices>()
  for (const item of visible) {
    const day = item.time.slice(0, 10)
    if (!dates.has(day)) dates.set(day, [])
    dates.get(day)!.push(item)
  }

  return (
    <div className="cape">
      <div className="page inbox">
        <TrailTitle title="消息中心" sub={unread.length ? unread.length + ' 条未读消息' : '最近的任务动态'}>
          <div className="inbox-tools">
            <Link className="action" to="/settings/notifications"><Settings size={16} />通知设置</Link>
            <Link className="action" to="/tasks"><ListChecks size={16} />任务中心</Link>
          </div>
        </TrailTitle>
        <TeamInbox />
        <div className="inbox-bar">
          <div className="inbox-tabs" role="group" aria-label="筛选消息">
            {Array.from(groups, ([name, items]) => (
              <button key={name} aria-pressed={filter === name} onClick={() => select(name)}>
                {name}<span>{items.length}</span>
              </button>
            ))}
          </div>
          <button className="read-all" disabled={!unread.length} onClick={() => markSeen()}>
            <CheckCheck size={16} />全部标为已读
          </button>
        </div>
        {loadFailed && <div className="sheet between" role="alert">
          消息刷新失败<button className="action" onClick={() => void refresh()}>重新加载</button>
        </div>}
        {!loadFailed && !visible.length && (
          <div className="notice-list notice-empty" role="status">
            <Bell size={28} strokeWidth={1.5} />
            <strong>{!loaded ? '正在读取消息…' : filter === '全部' ? '暂无任务动态' : '暂无' + filter + '消息'}</strong>
            {loaded && filter !== '全部' && <button className="action" onClick={() => select('全部')}>查看全部消息</button>}
          </div>
        )}
        {Array.from(dates, ([date, items]) => (
          <section className="notice-group" key={date}>
            <h2>{date === today ? '今天' : date === yesterday ? '昨天' : date}</h2>
            <div className="notice-list">
              {items.map(({ run, unread, Icon, time, label, tone, detail, action, path }) => (
                <Link key={run.id} to={path ?? '/apps/runs/' + run.id} className="notice" data-tone={tone}
                  data-unread={unread || undefined} onClick={() => markSeen(run.id)}>
                  {run.preview?.[0] && tone === 'ok'
                    ? <img className="notice-thumb" src={imageSrc(run.preview[0], 128)} alt="" loading="lazy" />
                    : <span className="notice-icon"><Icon size={21} aria-hidden /></span>}
                  <span className="notice-copy">
                    <span className="notice-title">
                      {unread && <span className="sr-only">未读</span>}
                      <b>{run.title || '未命名任务'}</b><em>{t(label)}</em>
                    </span>
                    <small>{t(detail)}</small>
                  </span>
                  <span className="notice-end">
                    <time title={time}>{time.slice(11, 16)}</time>
                    <span>{t(action)}</span><ChevronRight size={15} />
                  </span>
                </Link>
              ))}
            </div>
          </section>
        ))}
      </div>
    </div>
  )
}
