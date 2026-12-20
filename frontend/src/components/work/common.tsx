import { type ReactNode } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { Link } from 'react-router-dom'
import { AlertCircle, CalendarClock, Check, ChevronLeft, ChevronRight, FileText, Inbox, Loader2, MessageSquare, Play, X } from 'lucide-react'
import { recordTime } from '@/stores/workspacePrefs'
import { recordDate } from '@/lib/recordTime'
import type { FlowValue } from '@/api/flows'
import { workPath, type TeamGroups, type TeamMember, type Work, type WorkStatus } from '@/api/work'

export const statuses: Record<WorkStatus, string> = {
  todo: '待开始', active: '进行中', blocked: '受阻', review: '待审核', changes: '需修改', done: '已完成', archived: '已归档',
}
export const events: Record<string, string> = {
  'image.comment': '点评了图片', 'image.changes': '要求修改', 'image.approved': '图片审核通过', 'image.reply': '回复了图片点评',
  'version.removed': '移出结果', 'review.withdrawn': '撤回审核', 'version.canvas': '记录画布快照', 'version.imported': '从个人空间复制', 'work.reassigned': '调整负责人或审核人', 'instance.added': '关联应用', 'work.updated': '更新工作', 'work.created': '创建工作', 'work.assigned': '指派工作',
  'work.blocked': '报告受阻', 'work.completed': '完成工作', 'work.reopened': '重新打开工作', 'work.due': '即将到期',
  'version.checkpoint': '保存版本', 'version.proposal': '提交提案', 'version.generated': '生成新版本', 'version.adopted': '采纳版本',
  'run.created': '开始生成', 'run.done': '生成完成', 'run.failed': '生成失败', 'run.cancelled': '已取消',
  'run.budget': '达到费用上限', 'run.interrupted': '运行中断', 'review.submitted': '提交审核', 'review.progress': '审核中',
  'review.approved': '审核通过', 'review.rejected': '退回修改', 'asset.shared': '共享素材',
  'comment.added': '添加批注', 'comment.reply': '回复批注', 'comment.open': '重新打开批注', 'comment.resolved': '解决批注', 'comment.working': '处理批注',
}
export const canChange = (w: Work) => !['done', 'archived', 'review'].includes(w.status)
export const person = (roster: TeamGroups, id?: string) => roster.members.find(m => m.user_id === id)
export const who = (roster: TeamGroups, id?: string) => !id ? '系统' : person(roster, id)?.name || '已离开的成员'
export const when = (time?: string) => time ? recordTime(time).slice(5) : '—'
export const managed = (roster: TeamGroups, uid: string, group?: string) => roster.role === 'owner' ||
  roster.links.some(m => m.user_id === uid && m.is_lead && (!group || m.group_id === group))

export function Modal({ title, close, children, wide = false }: { title: string; close: () => void; children: ReactNode; wide?: boolean }) {
  return <Dialog.Root open onOpenChange={open => { if (!open) close() }}>
    <Dialog.Portal>
      <Dialog.Overlay className="tw-overlay" />
      <Dialog.Content className={'tw tw-modal' + (wide ? ' tw-wide' : '')} aria-describedby={undefined}>
        <div className="tw-section-heading"><Dialog.Title>{title}</Dialog.Title>
          <Dialog.Close className="tw-icon" aria-label="关闭"><X size={18} /></Dialog.Close></div>
        {children}
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
}

export function Face({ member, online = false }: { member?: Pick<TeamMember, 'name' | 'avatar_url'>; online?: boolean }) {
  const name = member?.name || '?'
  const hue = Array.from(name).reduce((n, c) => n * 3 + c.charCodeAt(0), 0) % 7
  return <span data-i18n-skip className={'tw-face tw-face-' + hue + (online ? ' tw-online' : '')} title={name}>
    {member?.avatar_url ? <img alt="" src={member.avatar_url} /> : Array.from(name).slice(0, 1).join('').toUpperCase()}
  </span>
}
export function State({ status }: { status: WorkStatus }) {
  return <span className={'tw-status tw-' + status}>{status === 'done' ? <Check size={12} /> : <i />}{statuses[status]}</span>
}
export function Blank({ children, action, error = false }: { children: ReactNode; action?: ReactNode; error?: boolean }) {
  return <div className="tw-empty" role={error ? 'alert' : 'status'}>
    {error ? <AlertCircle size={24} /> : <Inbox size={26} strokeWidth={1.5} />}<span>{children}</span>{action}
  </div>
}
export function Loading() {
  return <div className="tw-loading" role="status"><Loader2 className="animate-spin" size={19} />正在加载…</div>
}
export function Paginator({ offset, total, set, limit = 30 }: { offset: number; total: number; set: (offset: number) => void; limit?: number }) {
  if (total <= limit && !offset) return null
  return <div className="tw-pages">
    <span>{offset + 1} – {Math.min(offset + limit, total)} / {total}</span>
    <button className="tw-icon" disabled={offset === 0} aria-label="上一页" onClick={() => set(Math.max(0, offset - limit))}><ChevronLeft size={16} /></button>
    <button className="tw-icon" disabled={offset + limit >= total} aria-label="下一页" onClick={() => set(offset + limit)}><ChevronRight size={16} /></button>
  </div>
}

export function Thumb({ value, title = '' }: { value?: FlowValue; title?: string }) {
  const src = value?.kind === 'image' ? value.url : value?.poster_url
  return <span className="tw-thumb">
    {src ? <img loading="lazy" alt={title} src={src} /> : value?.kind === 'video' ? <Play size={17} /> : <FileText size={17} />}
  </span>
}

export function RunMeter({ done_count = 0, total = 0, failed_count = 0 }: { done_count?: number; total?: number; failed_count?: number }) {
  return <span className="tw-meter"><progress max={total || 1} value={done_count + failed_count} />{done_count}/{total}
    {!!failed_count && <em>失败 {failed_count}</em>}</span>
}

export function WorkRows({ rows, roster, action }: { rows: Work[]; roster: TeamGroups; action?: ReactNode }) {
  if (!rows.length) return <Blank action={action}>暂无工作</Blank>
  return <div className="tw-work-list">
    {rows.map(w => <Link key={w.id} className="tw-work-row" to={workPath(w.id)}>
      <Thumb value={w.preview} />
      <div className="tw-grow">
        <div className="tw-line"><b data-i18n-skip>{w.title}</b>{w.priority === 'urgent' && <em>紧急</em>}</div>
        <small>{w.label || '未关联应用'}<span className="tw-dot">·</span>{w.saved_at ? '最近保存' : '最近更新'} {when(w.saved_at || w.updated_at)}</small>
        {w.blocker && w.status === 'blocked' && <span data-i18n-skip className="tw-blocker">{w.blocker}</span>}
      </div>
      <span data-i18n-skip className="tw-owner"><Face member={person(roster, w.assignee_id)} />{who(roster, w.assignee_id)}</span>
      <span className="tw-row-progress">
        {w.run_status === 'awaiting_copy' ? <small>文案待确认</small> : ['running', 'queued'].includes(w.run_status || '') ? <RunMeter {...w} /> : w.status === 'review' || w.status === 'changes'
          ? <small>{w.approved_count} / {w.output_count} 已通过</small> : w.due_at && canChange(w)
            ? <small className={recordDate(w.due_at).getTime() < Date.now() ? 'tw-danger' : ''}><CalendarClock size={13} />{when(w.due_at)}</small>
            : w.unresolved > 0 ? <small><MessageSquare size={12} /> {w.unresolved}</small> : null}
      </span>
      <State status={w.status} /><ChevronRight className="tw-arrow" size={15} />
    </Link>)}
  </div>
}

export function Choices({ members, selected, onChange }: { members: TeamMember[]; selected: string[]; onChange: (ids: string[]) => void }) {
  return <div className="tw-choices">{members.map(m => <label className="tw-check" key={m.user_id}>
    <input type="checkbox" checked={selected.includes(m.user_id)} onChange={e => onChange(e.target.checked ? [...selected, m.user_id] : selected.filter(id => id !== m.user_id))} />
    {m.name}
  </label>)}</div>
}
