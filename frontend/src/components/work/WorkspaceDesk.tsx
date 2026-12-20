import { useDeferredValue, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import {
  ArrowUpRight, CheckCheck, ChevronRight, CircleAlert, ClipboardCheck, FileImage, FolderOpen,
  History, Layers, LayoutGrid, ListTodo, MessageSquare, Plus, Search, SlidersHorizontal, X,
} from 'lucide-react'
import { appWorkURL, teamWrite, useTeam, useTeamAction, useTeamQuery, type Campaign, type Instance, type TeamGroups, type Work, type WorkList, type WorkStats } from '@/api/work'
import { deskView, displaySpace, workspaceDestination, type DeskView } from '@/lib/workspaceTree'
import { Blank, Face, Loading, Modal, Paginator, person, State, statuses, Thumb, when, who } from './common'
import { WorkView } from './WorkView'
import { AppOptions, WorkForm } from './WorkForm'
import { DeskHistory } from './DeskHistory'
import { DeskLibrary, LibraryTabs } from './DeskLibrary'
import { TeamInbox } from './TeamInbox'
import { WorkspacePicker } from '../WorkspacePicker'
import { switchWorkspace, useWorkspaceDirectory, type Workspace } from '@/stores/workspacePrefs'
import type { PublishedApp } from './TeamTemplate'

const tabs = [
  ['works', '全部工作', ListTodo], ['campaigns', '业务项目', FolderOpen],
  ['canvas', '画布', FileImage], ['apps', '应用', LayoutGrid],
  ['history', '任务历史', History], ['reviews', '待审核', ClipboardCheck],
] as const
const limit = 20
type Project = { id: string; name: string; updated_at: string; cover_url?: string }
type AppLink = Instance & Pick<Work, 'title' | 'status' | 'updated_at' | 'assignee_id' | 'campaign_id'> & { work_id: string }
type QuickLook = { id: string; tab?: 'discussion' | 'review' | 'results' }
export type Inspect = (id: string, tab?: QuickLook['tab']) => void

export function WorkspaceDesk({ roster }: { roster: TeamGroups }) {
  const { uid, workspace } = useTeam()
  const { list: directory } = useWorkspaceDirectory()
  const members = directory.filter(s => s.member_library && s.enterprise_id === workspace.enterprise_id &&
    (workspace.group_space ? s.parent_space_id === workspace.id : workspace.common || workspace.member_home && workspace.owner_id === uid))
  const [params, set] = useSearchParams()
  const view = deskView(params.get('view'))
  const [draft, create] = useState<{ app?: string; title?: string }>()
  const [creatingProject, addProject] = useState(false)
  const [inspect, look] = useState<QuickLook>()
  const [name, rename] = useState('')
  const [parent, chooseParent] = useState('')
  const { busy, perform } = useTeamAction()
  const [search, type] = useState('')
  const query = useDeferredValue(search.trim().toLowerCase())
  const [filters, toggle] = useState(false)
  const [expanded, expand] = useState(false)
  const canCreate = roster.role !== 'viewer'
  const campaigns = useTeamQuery<Campaign[]>('/campaigns')
  const projects = campaigns.data || []
  const get = (key: string) => params.get(key) || ''
  const campaign = get('campaign_id')
  const campaignName = projects.find(p => p.id === campaign)?.name
  const reviewing = view === 'reviews'
  const works = reviewing || view === 'works'
  const offset = Math.max(0, Number(get('offset')) || 0)
  const update = (changes: Record<string, string>) => {
    const next = new URLSearchParams(window.location.search)
    next.delete('offset')
    for (const [k, v] of Object.entries(changes)) if (v) next.set(k, v); else next.delete(k)
    set(next, { replace: true, preventScrollReset: true })
  }
  const go = (target: DeskView, extra: Record<string, string> = {}) => {
    type('')
    toggle(false)
    set({ view: target, ...extra }, { preventScrollReset: true })
  }
  const open: Inspect = (id, tab) => look({ id, tab })
  const mine = reviewing ? get('reviewer_id') === uid : get('team') === '0'
  const scope = new URLSearchParams()
  for (const key of ['campaign_id', 'group_id', 'assignee_id', 'app_id', 'project_id']) if (get(key)) scope.set(key, get(key))
  if (mine) scope.set(reviewing ? 'reviewer_id' : 'mine', reviewing ? uid : '1')
  if (query && works) scope.set('q', query)
  const stats = useTeamQuery<WorkStats>('/team/dashboard?' + scope, view === 'works', 30000)
  const status = reviewing ? 'review' : get('status')
  if (status === 'completed_today') scope.set('completed_today', '1')
  else if (status) scope.set('status', status)
  scope.set('limit', String(limit))
  scope.set('offset', String(offset))
  const list = useTeamQuery<WorkList>('/works?' + scope, works, 30000)
  const canvas = useTeamQuery<Project[]>('/projects', view === 'canvas')
  const prior = useTeamQuery<{ items: Array<Project & { url?: string }>; total: number }>(
    '/team/library?kind=canvas&limit=100&q=' + encodeURIComponent(query), view === 'canvas' && !!workspace.member_library)
  const apps = useTeamQuery<{ items: AppLink[]; total: number }>('/team/work-links?' + new URLSearchParams({
    q: query, limit: String(limit), offset: String(offset), campaign,
  }), view === 'apps')
  const published = useTeamQuery<PublishedApp[]>('/team/templates', view === 'apps' && canCreate)
  const active = works ? list : view === 'apps' ? apps : view === 'canvas' ? canvas : campaigns
  const matches = (p: { name: string }) => p.name.toLowerCase().includes(query)
  const canvases = [...(canvas.data || []).filter(matches).map(p => ({ ...p, historical: false })),
    ...(prior.data?.items || []).map(p => ({ ...p, historical: true, cover_url: p.url }))]
  const visible = view === 'canvas' ? canvases : projects.filter(matches)
  const count = works ? list.data?.total : view === 'apps' ? apps.data?.total : visible?.length
  const page = <Paginator limit={limit} total={count || 0} offset={offset} set={v => update({ offset: String(v) })} />
  const filterCount = ['group_id', 'app_id', 'assignee_id'].filter(k => get(k)).length
  const campaignPicker = <select aria-label="业务项目" value={campaign} onChange={e => update({ campaign_id: e.target.value })}>
    <option value="">全部业务项目</option>{projects.map(p => <option data-i18n-skip value={p.id} key={p.id}>{p.name}</option>)}
  </select>
  const newWork = (app?: string, title?: string) => create({ app, title })
  return <div className="desk">
    <div className="desk-heading">
      <div>
        <WorkspacePicker desk />
        <h1>工作台</h1>
      </div>
      <div className="tw-line tw-wrap">
        <Link className="tw-btn" to="/team/overview">团队动态<ArrowUpRight size={14} /></Link>
        {canCreate && <button className="tw-btn" onClick={() => { chooseParent(''); addProject(true) }}><FolderOpen size={15} />新建业务项目</button>}
        {canCreate && <button className="tw-btn tw-primary" onClick={() => newWork(get('project_id') ? 'canvas:' + get('project_id') : undefined)}><Plus size={16} />新建工作</button>}
      </div>
    </div>
    <nav className="desk-tabs" aria-label="工作台视图">
      {tabs.map(([key, label, Icon]) => <button key={key} aria-current={view === key ? 'page' : undefined} onClick={() => go(key)}>
        <Icon size={16} />{label}
      </button>)}
    </nav>
    {workspace.common && <p className="desk-hint">全员共享 · 这里的工作与交付物对本企业所有成员可见。</p>}
    {!workspace.member_library && !!members.length && <div className="desk-members">
      <span>切换至成员空间</span>
      {members.slice(0, expanded ? members.length : 5).map(member =>
        <MemberShortcut key={member.id} space={member} view={view} />)}
      {members.length > 5 && <button className="tw-link" onClick={() => expand(!expanded)}>{expanded ? '收起' : '显示全部成员'}</button>}
    </div>}
    {workspace.member_library && view !== 'library' && <div className="desk-members">
      <span>成员资源</span><LibraryTabs open={kind => go('library', { kind })} />
    </div>}
    {view === 'library' ? workspace.member_library ? <DeskLibrary /> : <Blank>请先选择有权查看的成员工作空间</Blank>
      : view === 'history' ? <DeskHistory roster={roster} projects={projects} inspect={open} /> : <>
      {view === 'works' && <div className="desk-metrics">
        {([['', '全部', ListTodo], ['active', '进行中', History], ['review', '待审核', ClipboardCheck],
          ['changes', '需修改', CircleAlert], ['blocked', '受阻', CircleAlert], ['completed_today', '今日完成', CheckCheck]] as const)
          .map(([key, label, Icon]) => <button key={key} aria-pressed={key === status} onClick={() => update({ status: key === status ? '' : key })}>
            <Icon size={15} /><span>{label}</span><strong>{stats.data?.[key || 'total'] ?? '–'}</strong>
          </button>)}
      </div>}
      <div className="desk-tools">
        {works && <div className="tw-tabs">
          <button aria-pressed={!mine} onClick={() => update(reviewing ? { reviewer_id: '' } : { team: '' })}>{reviewing ? '全部待审' : '全部成员'}</button>
          <button aria-pressed={mine} onClick={() => update(reviewing ? { reviewer_id: uid } : { team: '0' })}>{reviewing ? '待我审核' : '我的工作'}</button>
        </div>}
        {(works || view === 'apps') && campaignPicker}
        {view === 'works' && <select aria-label="工作状态" value={status} onChange={e => update({ status: e.target.value })}>
          <option value="">全部状态</option>{Object.entries(statuses).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          <option value="completed_today">今日完成</option>
        </select>}
        {works && <button className="tw-btn" aria-expanded={filters} onClick={() => toggle(!filters)}><SlidersHorizontal size={14} />筛选{filterCount || ''}</button>}
        {view === 'canvas' && <Link className="tw-btn" to="/projects">管理画布<ArrowUpRight size={14} /></Link>}
        {view === 'apps' && <Link className="tw-btn" to="/apps">应用中心<ArrowUpRight size={14} /></Link>}
        <label className="tw-search"><Search size={15} /><input type="search" placeholder={works ? '搜索标题或需求' : view === 'apps' ? '搜索应用或工作' : '搜索名称'}
          value={search} onChange={e => { type(e.target.value); if (offset) update({ offset: '' }) }} /></label>
      </div>
      {works && filters && <div className="desk-tools">
        <select aria-label="负责人" value={get('assignee_id')} onChange={e => update({ assignee_id: e.target.value })}>
          <option value="">全部负责人</option>{roster.members.map(m => <option data-i18n-skip key={m.user_id} value={m.user_id}>{m.name}</option>)}
        </select>
        <select aria-label="所属小组" value={get('group_id')} onChange={e => update({ group_id: e.target.value })}>
          <option value="">全部小组</option>{roster.groups.map(g => <option data-i18n-skip key={g.id} value={g.id}>{g.name}</option>)}
        </select>
        <select aria-label="应用" value={get('app_id')} onChange={e => update({ app_id: e.target.value })}><option value="">全部应用</option><AppOptions /></select>
        <button className="tw-link" onClick={() => go(view)}>清除筛选</button>
      </div>}
      {works && get('project_id') && <button className="tw-btn desk-reset" onClick={() => update({ project_id: '', canvas: '' })}>
        关联画布 · <span data-i18n-skip>{get('canvas')}</span><X size={14} /></button>}
      {view === 'apps' && !!published.data?.filter(matches).length && <div className="desk-published">
        <span>我的已发布应用</span>{published.data.filter(matches).map(a =>
          <button key={a.id} className="tw-btn" onClick={() => newWork('tpl:tpl_' + a.id, a.name)}><Plus size={14} /><span data-i18n-skip>{a.name}</span></button>)}
      </div>}
      {view === 'canvas' && prior.isError && <Blank error>{prior.error.message}</Blank>}
      {view === 'campaigns' && <p className="desk-hint">团队默认项目归集未指定项目的工作和任务。按站点建立项目，再添加品类等子项目。数量仅统计当前空间。</p>}
      <section className="tw-box desk-list">
        <div className="tw-section-heading"><h2>{reviewing ? '审核队列' : works ? campaignName || '工作列表' : view === 'canvas' ? '空间画布' : view === 'apps' ? '工作关联的应用' : '业务项目'}
          <small>{count ?? ''}</small></h2>
          {view === 'works' && !campaign && projects.some(p => p.tasks) && <button className="tw-link" onClick={() => go('history')}>查看任务历史<ChevronRight size={14} /></button>}
          {works && campaign && <button className="tw-link" onClick={() => go('history', { campaign_id: campaign })}>查看项目任务<ChevronRight size={14} /></button>}
        </div>
        {active.isError ? <Blank error action={<button className="tw-btn" onClick={() => active.refetch()}>重新加载</button>}>{active.error.message}</Blank>
          : !active.data ? <Loading /> : !count ? <Blank action={canCreate && (
            view === 'campaigns' ? <button className="tw-btn" onClick={() => { chooseParent(''); addProject(true) }}>新建业务项目</button>
            : view === 'canvas' ? <Link to="/projects" className="tw-btn">前往画布项目</Link>
            : reviewing ? undefined : <button className="tw-btn" onClick={() => newWork(get('project_id') ? 'canvas:' + get('project_id') : undefined)}>新建工作</button>)}>
            {query || campaign || status && !reviewing || mine || filterCount || get('project_id') ? '没有符合条件的记录' : reviewing ? '当前空间没有待审核的工作' :
              view === 'canvas' ? '当前空间暂无画布' : view === 'apps' ? '新建工作并关联应用后，可在这里继续创作和查看结果' :
                view === 'campaigns' ? '用业务项目归集同一目标下的工作' :
                  projects.some(p => p.tasks) ? '尚未创建工作单，已有的生成记录可在「任务历史」中查看' : '当前空间暂无工作'}</Blank>
          : works ? list.data?.items.map(w => <DeskRow key={w.id} work={w} roster={roster} inspect={open}
              campaign={projects.find(p => p.id === w.campaign_id)?.name} history={() => go('history', { work: w.id })} />)
          : view === 'campaigns' ? projects.filter(matches).slice(offset, offset + limit).map(p => <div className="desk-row" key={p.id}>
              <button className="desk-main" onClick={() => go(!p.total && p.tasks ? 'history' : 'works', { campaign_id: p.id })}>
                <FolderOpen size={20} /><div><b data-i18n-skip>{p.name}</b>
                  {!!p.is_default && <small>团队默认项目</small>}</div></button>
              <span className="desk-count">{p.total ? `工作单已完成 ${p.completed} / ${p.total}` : '暂无工作单'}</span>
              {canCreate && <button className="tw-link" onClick={() => { chooseParent(p.id); addProject(true) }}>新建子项目</button>}
              <button className="tw-link" onClick={() => go('history', { campaign_id: p.id })}>{p.tasks || 0} 项任务</button>
              <button className="tw-link" onClick={() => go('works', { campaign_id: p.id })}>查看工作<ChevronRight size={14} /></button>
            </div>)
          : view === 'canvas' ? canvases.slice(offset, offset + limit).map(p => <div className="desk-row" key={p.id}>
              <Link to={'/projects/' + p.id + '/workflow'} className="desk-main">
                <Thumb value={p.cover_url ? { kind: 'image', url: p.cover_url } : undefined} />
                <div><b data-i18n-skip>{p.name}</b><small>{when(p.updated_at)}</small></div>
              </Link>
              {p.historical ? <span className="desk-count">历史画布 · {workspace.owner_id === uid ? '原件' : '只读'}</span>
                : <button className="tw-link" onClick={() => go('works', { project_id: p.id, canvas: p.name })}>关联工作</button>}
              {!p.historical && canCreate && <button className="tw-btn" onClick={() => newWork('canvas:' + p.id, p.name)}>新建关联工作</button>}
            </div>)
          : apps.data?.items.map(a => <div className="desk-row" key={a.id}>
              <Link className="desk-main" to={appWorkURL(a.work_id, a)}><LayoutGrid size={18} />
                <div><b data-i18n-skip>{a.label}</b><small data-i18n-skip>{a.title} · {who(roster, a.assignee_id)}</small></div>
              </Link>
              <State status={a.status} />
              <button className="tw-link" onClick={() => open(a.work_id)}>查看工作</button>
              <button className="tw-btn" onClick={() => open(a.work_id, 'discussion')}>批注</button>
            </div>)}
        {page}
      </section>
    </>}
    {view === 'works' && <SpaceSummary roster={roster} />}
    {inspect && <Modal title="工作详情" close={() => look(undefined)} wide>
      <WorkView key={inspect.id} id={inspect.id} roster={roster} inspector={{ tab: inspect.tab, close: () => look(undefined) }} />
    </Modal>}
    {draft && <WorkForm roster={roster} campaign={campaign} initialApp={draft.app} initialTitle={draft.title} onCreated={id => open(id)} close={() => create(undefined)} />}
    {creatingProject && <Modal title="新建业务项目" close={() => addProject(false)}>
      <form className="tw-form" onSubmit={e => {
        e.preventDefault()
        void perform(async () => {
          const result = await teamWrite<{ id: string }>('/campaigns', { name: name.trim(), parent_id: parent || undefined })
          return result.id
        }, () => { addProject(false); rename(''); go('campaigns') })
      }}>
        {!!projects.length && <label>上级项目<select value={parent} onChange={e => chooseParent(e.target.value)}>
          <option value="">独立项目</option>{projects.map(p => <option key={p.id} value={p.id} data-i18n-skip>{p.name}</option>)}
        </select></label>}
        <label>项目名称<input autoFocus required value={name} placeholder={parent ? '例如：接发产品' : '例如：美国站'} maxLength={120} onChange={e => rename(e.target.value)} /></label>
        <button disabled={!name.trim() || busy} className="tw-btn tw-primary">创建</button>
      </form>
    </Modal>}
  </div>
}

function MemberShortcut({ space, view }: { space: Workspace; view: DeskView }) {
  const { uid } = useTeam()
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const summary = useTeamQuery<{ total: number }>('/team/history?limit=1', view === 'history' || view === 'campaigns', 0, space.id)
  return <button className="tw-btn tw-small" onClick={() => switchWorkspace(navigate, uid, space,
    '已切换工作空间', workspaceDestination('/workspace', params.toString()))}>
    <span data-i18n-skip>{space.name}</span>
    {summary.data && (view === 'history' || view === 'campaigns') && <span>{summary.data.total} 项任务</span>}
    <ChevronRight size={14} />
  </button>
}

function SpaceSummary({ roster }: { roster: TeamGroups }) {
  const { workspace, uid } = useTeam()
  const { list } = useWorkspaceDirectory()
  const navigate = useNavigate()
  const [all, expand] = useState(false)
  const byId = new Map(list.filter(s => s.collaboration && s.enterprise_id === workspace.enterprise_id && s.id !== workspace.id).map(s => [s.id, s]))
  const summary = useTeamQuery<{ id: string; total: number; review: number }[]>('/team/space-summary', !!byId.size, 60000)
  const rows = summary.data?.filter(s => byId.has(s.id)) ?? []
  const inbox = <TeamInbox compact roster={roster} />
  if (!rows.length) return <div className="desk-below">{inbox}</div>
  return <div className="desk-below tw-dashboard">
    <section className="tw-box desk-list">
      <div className="tw-section-heading">
        <h2>本企业其他空间<small>{rows.length}</small></h2>
        {rows.length > 4 && <button className="tw-link" aria-expanded={all} onClick={() => expand(!all)}>{all ? '收起' : '显示全部'}</button>}
      </div>
      {rows.slice(0, all ? rows.length : 4).map(row => {
        const space = byId.get(row.id)!
        const select = (view: DeskView) => switchWorkspace(navigate, uid, space, '已切换工作空间', '/workspace?view=' + view)
        return <div className="desk-row desk-summary" key={row.id}>
          <button className="desk-main" onClick={() => select('works')}><Layers size={16} /><b data-i18n-skip>{displaySpace(space)}</b></button>
          <button className="tw-link" onClick={() => select('works')}>{row.total} 项工作</button>
          {row.review > 0 && <button className="tw-btn tw-small" onClick={() => select('reviews')}>{row.review} 项待审核</button>}
          <button className="tw-link" onClick={() => select('history')}>任务历史<ChevronRight size={14} /></button>
        </div>
      })}
    </section>
    <aside>{inbox}</aside>
  </div>
}

function DeskRow({ work, roster, inspect, campaign, history }: {
  work: Work; roster: TeamGroups; inspect: Inspect; campaign?: string; history: () => void
}) {
  return <div className="desk-row">
    <button className="desk-main" onClick={() => inspect(work.id)}>
      <Thumb value={work.preview} />
      <div><b data-i18n-skip>{work.title}</b>
        <small>{campaign && <span data-i18n-skip>{campaign} · </span>}{work.label || '未关联应用'} · {when(work.updated_at)}</small>
        {work.blocker && work.status === 'blocked' && <small className="tw-blocker" data-i18n-skip>{work.blocker}</small>}
      </div>
    </button>
    <span className="desk-owner" data-i18n-skip><Face member={person(roster, work.assignee_id)} />{who(roster, work.assignee_id)}</span>
    <State status={work.status} />
    <div className="desk-actions">
      <button className="tw-icon" aria-label={'任务历史 · ' + work.title} title="任务历史" onClick={history}><History size={16} /></button>
      <button className="tw-link" onClick={() => inspect(work.id, 'discussion')}><MessageSquare size={14} />批注{work.unresolved || ''}</button>
      <button className="tw-btn" onClick={() => inspect(work.id, work.status === 'review' ? 'review' : 'results')}>{work.status === 'review' ? '查看审核' : '查看结果'}</button>
    </div>
  </div>
}
