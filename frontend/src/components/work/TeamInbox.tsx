import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { switchWorkspace, useWorkspaceDirectory } from '@/stores/workspacePrefs'
import { Bell, CheckCheck, ChevronRight } from 'lucide-react'
import { teamWrite, useTeam, useTeamAction, useTeamQuery, workPath, type Notices, type TeamGroups, type WorkEvent } from '@/api/work'
import { Blank, events, Face, Loading, person, when, who } from './common'

function destination(e: WorkEvent) {
  if (e.run_id && e.image_key) return '/workspace?' + new URLSearchParams({ view: 'history', run: e.run_id, image: e.image_key })
  const tab = e.kind.startsWith('review.') ? 'review' : e.kind.startsWith('version.') ? 'versions' :
    e.kind.startsWith('comment.') ? 'discussion' : e.kind.startsWith('run.') ? 'results' : ''
  const params = new URLSearchParams()
  if (tab) params.set('tab', tab)
  if (e.target_id && tab === 'discussion') params.set('note', e.target_id)
  if (e.target_id && tab === 'versions') params.set('version', e.target_id)
  return workPath(e.work_id, params.size ? '?' + params : '')
}
export function TeamInbox({ compact = false, roster }: { compact?: boolean; roster?: TeamGroups }) {
  const { team, uid } = useTeam()
  const { list } = useWorkspaceDirectory()
  const navigate = useNavigate()
  const [offset, setOffset] = useState(0)
  const limit = compact ? 5 : 30
  const { data, isError, error } = useTeamQuery<Notices>('/notifications?images=all&limit=' + limit + '&offset=' + offset + (compact ? '&unread=1' : ''), true, 15000)
  const groups = useTeamQuery<TeamGroups>('/team/groups', !roster)
  const people = roster || groups.data
  const { perform, busy, refresh } = useTeamAction()
  if (!team || !people) return null
  return <section className="tw tw-box tw-notices">
    <div className="tw-section-heading">
      <h2><Bell size={16} />{compact ? '待处理' : '团队消息'} <small>{data?.unread || 0}</small></h2>
      {compact ? <Link className="tw-link" to="/messages">全部<ChevronRight size={14} /></Link> :
        <button className="tw-btn tw-small" disabled={!data?.unread || busy} onClick={() => perform(() =>
          teamWrite('/notifications/read?images=all', { all: true }, 'PATCH'))}><CheckCheck size={14} />全部已读</button>}
    </div>
    {isError ? <Blank error>{error.message}</Blank> : !data ? <Loading /> : !data.items.length ? <Blank>暂无消息</Blank> :
      data.items.map(e => <Link className="tw-notice" key={e.id} to={destination(e)} onClick={event => {
        const space = e.run_id && e.team_id !== team && list.find(s => s.id === e.team_id)
        if (space) event.preventDefault()
        if (!e.read_at) void teamWrite('/notifications/read?images=all', { id: e.id }, 'PATCH', team).then(refresh).catch(() => {})
        if (space) switchWorkspace(navigate, uid, space, '已切换至' + space.name, destination(e))
      }}>
        <Face member={person(people, e.actor_id) || (e.actor_name ? { name: e.actor_name } : undefined)} />
        <span className="tw-grow"><b data-i18n-skip>{e.title || '任务结果'}{e.image_number ? ' · 第 ' + e.image_number + ' 张' : ''}</b><small>{e.actor_name || who(people, e.actor_id)} · {events[e.kind] || e.kind}</small>
          {!compact && e.detail && <p data-i18n-skip>{e.detail}</p>}</span>
        <small>{when(e.created_at)}</small>{!e.read_at && <span className="tw-pulse" />}
      </Link>)}
    {!compact && (offset > 0 || data?.items.length === limit) && <div className="tw-pages">
      <button className="tw-btn" disabled={!offset} onClick={() => setOffset(offset - limit)}>上一页</button>
      <button className="tw-btn" disabled={data?.items.length !== limit} onClick={() => setOffset(offset + limit)}>下一页</button>
    </div>}
  </section>
}
