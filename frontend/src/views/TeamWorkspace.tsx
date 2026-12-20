import { useDeferredValue, useMemo, useState } from 'react'
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { ArrowLeft, ArrowUpRight, CalendarClock, CheckCheck, ChevronRight, CircleAlert, ClipboardCheck, FolderOpen, LayoutList, ListTodo, Network, Plus, Search, Settings2, Users } from 'lucide-react'
import { teamWrite, useTeam, useTeamAction, useTeamQuery, workPath, type Activity, type Campaign, type TeamGroups, type WorkList, type WorkStats } from '@/api/work'
import { reportingTree } from '@/lib/reporting'
import { useT } from '@/stores/locale'
import { AppOptions, GroupSettings, WorkForm } from '@/components/work/WorkForm'
import { Blank, Face, Loading, managed, Modal, Paginator, person, RunMeter, statuses, when, who, WorkRows } from '@/components/work/common'
import { WorkView } from '@/components/work/WorkView'
import { WorkspaceDesk } from '@/components/work/WorkspaceDesk'

export default function TeamWorkspace() {
  const { team } = useTeam()
  const { pathname } = useLocation()
  const { workId } = useParams()
  const roster = useTeamQuery<TeamGroups>('/team/groups')
  return <main className="tw tw-page">
    {!team ? <Blank action={<Link className="tw-btn tw-primary" to="/settings/workspace">工作空间设置</Link>}>请先切换到已启用协作的团队空间</Blank>
      : roster.isError ? <Blank error action={<button className="tw-btn" onClick={() => roster.refetch()}>重新加载</button>}>{roster.error.message}</Blank>
      : !roster.data ? <Loading />
      : pathname === '/workspace' ? <WorkspaceDesk key={team} roster={roster.data} />
      : workId ? <WorkView key={workId} id={workId} roster={roster.data} />
      : pathname === '/settings/groups' ? <GroupSettings roster={roster.data} />
      : <Overview key={pathname} roster={roster.data} />}
  </main>
}

function Overview({ roster }: { roster: TeamGroups }) {
  const { uid, workspace } = useTeam()
  const { memberId, campaignId } = useParams()
  const { pathname } = useLocation()
  const navigate = useNavigate()
  const [params, navigateFilters] = useSearchParams()
  const [creating, open] = useState(false)
  const [project, createProject] = useState(false)
  const [q, search] = useState(params.get('q') || '')
  const query = useDeferredValue(q.trim())
  const [name, setName] = useState('')
  const { perform, busy } = useTeamAction()
  const activity = pathname === '/team/overview'
  const review = pathname === '/reviews'
  const t = useT()
  const tree = useMemo(() => reportingTree(roster.members), [roster.members])
  const hasReports = tree.children.has(uid)
  const groupLead = managed(roster, uid)
  const manager = groupLead || hasReports
  const { data: projects } = useTeamQuery<Campaign[]>('/campaigns')
  const campaign = projects?.find(c => c.id === campaignId)
  const selected = memberId && person(roster, memberId)
  const title = selected ? selected.name : campaignId ? campaign?.name || '业务项目' :
    activity ? '团队动态' : review ? '待审核' : '全部工作'
  const update = (changes: Record<string, string>) => {
    // BrowserRouter updates history before a pending render commits. Merge
    // rapid selections with the latest URL so adjacent filters stay selected.
    const copy = new URLSearchParams(window.location.search)
    copy.delete('offset')
    // Keep an implicit reporting scope when adding a group. An explicit
    // scope in the latest URL may already reflect another pending selection.
    if ('group_id' in changes && !copy.has('reports') && reports) copy.set('reports', scope)
    for (const [key, v] of Object.entries(changes)) if (v) copy.set(key, v); else copy.delete(key)
    navigateFilters(copy, { replace: true, preventScrollReset: true })
  }
  const groupId = params.get('group_id') || ''
  const defaultScope = activity && roster.role !== 'owner' && !groupId && !params.has('managed') && !params.has('reports')
  const managedOnly = params.get('managed') === '1' || (defaultScope && groupLead && !hasReports)
  const viewing = tree.byId.get(params.get('manager_id') || uid)
  const scope = memberId ? '' : params.get('reports') || (defaultScope && hasReports ? 'all' : '')
  const reports = viewing && (scope === 'all' || scope === 'direct') ? tree.reports(viewing.user_id, scope === 'direct') : undefined
  const filters = new URLSearchParams()
  for (const key of ['group_id', 'managed', 'assignee_id', 'campaign_id', 'app_id', 'reviewer_id']) {
    if (params.get(key)) filters.set(key, params.get(key)!)
  }
  if (reports && viewing) {
    filters.set('reports', scope)
    filters.set('manager_id', viewing.user_id)
  }
  if (memberId) filters.set('assignee_id', memberId)
  if (campaignId) filters.set('campaign_id', campaignId)
  if (managedOnly) filters.set('managed', '1')
  else filters.delete('managed')
  const stats = useTeamQuery<WorkStats>('/team/dashboard?' + filters)
  // The list shows assigned work. A member can also be helping on another
  // person's work, so the live row follows their session across assignments.
  const activityFilters = new URLSearchParams(filters)
  if (memberId) activityFilters.delete('assignee_id')
  const live = useTeamQuery<Activity>('/team/activity?' + activityFilters, activity || !!memberId, 30000)
  const offset = Math.max(0, Number(params.get('offset')) || 0)
  const limit = 30
  for (const k of ['status', 'due', 'completed_today', 'attention']) if (params.get(k)) filters.set(k, params.get(k)!)
  if (review) filters.set('status', 'review')
  if (query) filters.set('q', query)
  filters.set('limit', String(limit))
  filters.set('offset', String(offset))
  const works = useTeamQuery<WorkList>('/works?' + filters)
  const selectedTab = filters.get('status') || (filters.has('due') ? 'due' : filters.has('attention') ? 'attention' : filters.has('completed_today') ? 'completed_today' : '')
  const setStatus = (key: string) => {
    const values: Record<string, string> = { status: '', attention: '', due: '', completed_today: '' }
    if (['attention', 'due', 'completed_today'].includes(key)) values[key] = '1'
    else values.status = key
    update(values)
  }
  const cards = [
    ['todo', '待开始', ListTodo], ['active', '进行中', LayoutList], ['blocked', '受阻', CircleAlert],
    ['review', '待审核', ClipboardCheck], ['due', '即将到期', CalendarClock], ['completed_today', '今日完成', CheckCheck],
  ] as const
  const allowCreate = roster.role !== 'viewer'
  const create = allowCreate && <button className="tw-btn tw-primary" onClick={() => open(true)}><Plus size={16} />新建工作</button>
  const reportsFilter = !memberId && viewing && (tree.children.has(viewing.user_id) || reports) &&
    <select aria-label={t('汇报范围')} value={reports ? scope : 'none'}
      onChange={e => update({ reports: e.target.value, manager_id: e.target.value === 'none' ? '' : viewing.user_id, assignee_id: '' })}>
      <option value="none">{t('全部成员')}</option>
      <option value="direct">{viewing.user_id === uid ? t('我的直属下属') : viewing.name + ' · ' + t('直属下属')}</option>
      <option value="all">{viewing.user_id === uid ? t('我的全部下属') : viewing.name + ' · ' + t('全部下属')}</option>
    </select>
  const groupFilter = <select aria-label="所属小组" value={managedOnly ? 'managed' : groupId} onChange={e =>
    update({ managed: e.target.value === 'managed' ? '1' : '0', group_id: e.target.value === 'managed' ? '' : e.target.value })}>
    <option value="">全部小组</option>{groupLead && roster.role !== 'owner' && <option value="managed">我管理的小组</option>}
    {roster.groups.map(g => <option data-i18n-skip key={g.id} value={g.id}>{g.name}</option>)}
  </select>
  return <>
    {(memberId || campaignId) && <Link className="tw-back" to={memberId ? '/team/overview' : '/works'}><ArrowLeft size={15} />{memberId ? '团队动态' : '全部工作'}</Link>}
    <div className="tw-page-heading">
      <div>
        <div data-i18n-skip className="tw-kicker">{selected ? <Face member={selected} /> : <Users size={14} />}{workspace.name}</div>
        <h1 data-i18n-skip={selected || campaign ? true : undefined}>{title}</h1>
        {selected && <div className="tw-line tw-wrap">
          {selected.manager_id && <Link className="tw-link" to={'/team/members/' + selected.manager_id}>{t('直属主管')} · <span data-i18n-skip>{who(roster, selected.manager_id)}</span></Link>}
          {tree.children.has(selected.user_id) && <Link className="tw-link" to={'/team/overview?reports=all&manager_id=' + selected.user_id}>
            {t('全部下属')} {tree.totals.get(selected.user_id)}<ArrowUpRight size={13} /></Link>}
        </div>}
      </div>
      <div className="tw-line tw-wrap">
        {activity && <Link to="/settings/team?tab=organization" className="tw-btn"><Network size={15} />{t('组织架构')}</Link>}
        {activity && <Link to="/settings/groups" className="tw-btn"><Settings2 size={15} />小组管理</Link>}
        {!review && !activity && !memberId && !campaignId && allowCreate && <button className="tw-btn" onClick={() => createProject(true)}><FolderOpen size={15} />新建业务项目</button>}
        {!review && create}
      </div>
    </div>
    {(activity || review) && <div className="tw-between tw-wrap tw-switch">
      {review ? <div className="tw-tabs">
        <button aria-pressed={!params.has('reviewer_id')} onClick={() => update({ reviewer_id: '' })}>全部待审</button>
        <button aria-pressed={params.has('reviewer_id')} onClick={() => update({ reviewer_id: uid })}>待我审核</button>
      </div> : <div className="tw-line"><span className="tw-pulse" />仅显示团队内的工作动态</div>}
      <div className="tw-line tw-wrap tw-scopes">{reportsFilter}{groupFilter}</div>
    </div>}
    {!review && <div className="tw-stats">{cards.map(([id, text, Icon]) => <button
      key={id} className={'tw-metric tw-metric-' + id} aria-pressed={selectedTab === id} onClick={() => setStatus(selectedTab === id ? '' : id)}>
      <span><Icon size={16} />{text}</span><strong>{stats.data?.[id] ?? '—'}</strong>
    </button>)}</div>}
    {(activity || memberId) && <MemberActivity roster={roster} reports={reports} live={live.data} group={groupId} managedOnly={managedOnly} uid={uid} memberId={memberId} />}
    <div>
      <section className="tw-box tw-list-panel">
        <div className="tw-section-heading">
          <h2>{review ? '审核队列' : '工作列表'} <small>{works.data?.total ?? ''}</small></h2>
          <label className="tw-search"><Search size={15} /><input type="search" value={q} placeholder="搜索标题或需求" onChange={e => { search(e.target.value); if (offset) update({ offset: '' }) }} /></label>
        </div>
        <div className="tw-filters">
          {!activity && !review && <>{reportsFilter}{groupFilter}</>}
          {!review && <select aria-label="工作状态" value={selectedTab} onChange={e => setStatus(e.target.value)}>
            <option value="">全部状态</option>{Object.entries(statuses).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
            <option value="due">即将到期</option><option value="attention">受阻或生成异常</option><option value="completed_today">今日完成</option>
          </select>}
          {!memberId && <select aria-label="负责人" value={params.get('assignee_id') || ''} onChange={e => update({ assignee_id: e.target.value })}>
            <option value="">全部负责人</option>{roster.members.filter(m => !reports || reports.has(m.user_id)).map(m => <option data-i18n-skip key={m.user_id} value={m.user_id}>{m.name}</option>)}</select>}
          {!campaignId && <select aria-label="业务项目" value={params.get('campaign_id') || ''} onChange={e => update({ campaign_id: e.target.value })}>
            <option value="">全部业务项目</option>{projects?.map(c => <option data-i18n-skip key={c.id} value={c.id}>{c.name}</option>)}</select>}
          <select aria-label="应用" value={params.get('app_id') || ''} onChange={e => update({ app_id: e.target.value })}><option value="">全部应用</option><AppOptions /></select>
        </div>
        {works.isError ? <Blank error action={<button className="tw-btn" onClick={() => works.refetch()}>重新加载</button>}>{works.error.message}</Blank>
          : works.data ? <><WorkRows rows={works.data.items} roster={roster} action={review ? null : <Link className="tw-btn" to="/apps">前往应用中心<ArrowUpRight size={14} /></Link>} />
            <Paginator limit={limit} total={works.data.total} offset={offset} set={v => update({ offset: String(v) })} /></> : <Loading />}
      </section>
    </div>
    {creating && <WorkForm roster={roster} owner={memberId && manager && selected && selected.role !== 'viewer' ? memberId : undefined}
      group={groupId && roster.links.some(g => g.group_id === groupId && g.user_id === uid) ? groupId : undefined}
      campaign={campaignId || params.get('campaign_id') || ''} close={() => open(false)} />}
    {project && <Modal title="新建业务项目" close={() => createProject(false)}>
      <form className="tw-form" onSubmit={e => {
        e.preventDefault()
        void perform(async () => {
          const row = await teamWrite<{ id: string }>('/campaigns', { name })
          createProject(false)
          navigate('/campaigns/' + row.id)
        })
      }}>
        <label>项目名称<input autoFocus maxLength={120} required value={name} onChange={e => setName(e.target.value)} /></label>
        <button className="tw-btn tw-primary" disabled={!name.trim() || busy}>创建</button>
      </form>
    </Modal>}
  </>
}

function MemberActivity({ roster, live, group, uid, managedOnly, memberId, reports }: {
  roster: TeamGroups; live?: Activity; group: string; uid: string; managedOnly: boolean; memberId?: string; reports?: Set<string>
}) {
  if (!live) return <Loading />
  const members = roster.members.filter(m => (!reports || reports.has(m.user_id)) && (!memberId || memberId === m.user_id) && (
    !group && !managedOnly || roster.links.some(g => g.user_id === m.user_id &&
      (managedOnly ? managed(roster, uid, g.group_id) : g.group_id === group))))
  const sessions = live.sessions.filter(s => s.state !== 'away' && live.subjects.some(a => a.id === s.work_id))
    .sort((a, b) => Number(b.state === 'editing') - Number(a.state === 'editing') || b.at - a.at)
  const online = members.filter(m => sessions.some(s => s.user_id === m.user_id)).length
  return <section className="tw-box tw-activity">
    <div className="tw-section-heading"><h2>成员动态 <small>{online} / {members.length} 在线</small></h2>
      <Link className="tw-link" to="/settings/team">团队成员<ChevronRight size={14} /></Link></div>
    {members.map(m => {
      const now = sessions.find(s => s.user_id === m.user_id)
      const active = live.subjects.find(s => s.id === now?.work_id && (!now.instance_id || s.instance_id === now.instance_id))
      const recent = live.members.find(w => w.assignee_id === m.user_id)
      const run = live.active_runs.find(f => f.user_id === m.user_id)
      const subject = active || (run ? { ...run, id: run.work_id, status: run.work_status } : recent)
      const target = subject?.id
      return <div className="tw-member-row" key={m.user_id}>
        <Link className="tw-owner" to={'/team/members/' + m.user_id}><Face member={m} online={!!now} /><b data-i18n-skip>{m.name}</b></Link>
        <div className="tw-grow">
          {target ? <Link className="tw-line" to={workPath(target)}>
            {now && <span className="tw-tag">{now.state === 'editing' ? '正在编辑' : '查看中'}</span>}
            <b data-i18n-skip>{subject?.title}</b></Link> : <small>暂无工作</small>}
          <small>{subject?.label}{subject?.saved_at && <> · 最近保存 {when(subject.saved_at)}</>}
            {!now && !run && recent && !recent.saved_at && <> · 最近更新 {when(recent.updated_at)}</>}</small>
        </div>
        {run ? <Link title={run.title} to={workPath(run.work_id)}><RunMeter {...run} /></Link> : subject?.status === 'blocked'
          ? <Link data-i18n-skip to={workPath(subject.id)} className="tw-blocker">{subject.blocker}</Link>
          : subject && <Link to={workPath(subject.id)} className="tw-link">{statuses[subject.status]}</Link>}
        <Link className="tw-count" to={'/team/members/' + m.user_id}>未完成 {recent?.open_count || 0}<ChevronRight size={15} /></Link>
      </div>
    })}
    {!members.length && <Blank>暂无成员</Blank>}
  </section>
}
