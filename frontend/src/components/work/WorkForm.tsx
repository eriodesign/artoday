import { useMemo, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { ArrowLeft, Pencil, Plus, Trash2, Users } from 'lucide-react'
import { newKey, teamWrite, useTeam, useTeamAction, useTeamQuery, workPath, type TeamGroups, type WorkDetail, type WorkIdentity, type Campaign } from '@/api/work'
import { trailApps } from '@/components/market/Trail'
import { useT } from '@/stores/locale'
import { reportingTree } from '@/lib/reporting'
import { marketPath } from '@/lib/marketEditor'
import { useMediaTools } from '@/api/mediaTools'
import { ConfirmTemplate, publishedInstance, type PublishedApp } from './TeamTemplate'
import { Blank, Choices, Face, managed, Modal, who } from './common'

const apps = [...trailApps.values()].map(app => ({ app_id: 'market:' + app.id, app_path: marketPath(app.id), label: app.title }))
apps.push({ app_id: 'set-model-swap', app_path: '/apps/set-model-swap/run', label: '组图换模特' })

function useApplications(enabled = true) {
  const { data } = useTeamQuery<{ id: string; name: string }[]>('/projects', enabled)
  const projects = (data || []).map(p => ({ app_id: 'canvas', project_id: p.id, app_path: '/projects/' + p.id + '/workflow', label: p.name }))
  const { data: published = [] } = useTeamQuery<PublishedApp[]>('/team/templates', enabled)
  const media = useToolApps()
  const own = (key: string) => published.find(a => 'tpl:tpl_' + a.id === key)
  const find = (key: string) => {
    const template = own(key)
    if (template) return publishedInstance(template)
    return key.startsWith('canvas:') ? projects.find(p => p.project_id === key.slice(7)) : [...apps, ...media].find(a => a.app_id === key)
  }
  const confirmTemplate = (key: string) => {
    const app = own(key)
    return app && <ConfirmTemplate app={app} />
  }
  const options = <><AppOptions />{!!published.length && <optgroup label="我的应用">
    {published.map(p => <option data-i18n-skip key={p.id} value={'tpl:tpl_' + p.id}>{p.name} · v{p.version}</option>)}
  </optgroup>}{!!projects.length && <optgroup label="团队画布">
    {projects.map(p => <option key={p.project_id} value={'canvas:' + p.project_id}>{p.label}</option>)}
  </optgroup>}</>
  return { options, find, confirmTemplate }
}

function useToolApps() {
  const { data } = useMediaTools()
  return (data?.items || []).filter(t => t.available).map(t => ({ app_id: 'media:' + t.id, app_path: '/apps/tools?tool=' + t.id, label: t.name }))
}
export function AppOptions() {
  const media = useToolApps()
  return <>{apps.map(m => <option key={m.app_id} value={m.app_id}>{m.label}</option>)}{!!media.length && <optgroup label="媒体工具">
    {media.map(m => <option key={m.app_id} value={m.app_id}>{m.label}</option>)}
  </optgroup>}</>
}
export function AddApp({ work, close }: { work: WorkDetail; close: () => void }) {
  const { perform, busy } = useTeamAction()
  const { options, find, confirmTemplate } = useApplications()
  const [app, pick] = useState(apps[0].app_id)
  return <Modal title="关联应用" close={close}>
    <form className="tw-form" onSubmit={e => {
      e.preventDefault()
      void perform(() => teamWrite(workPath(work.id, '/instances'), find(app)), close)
    }}>
      <label>应用<select value={app} onChange={e => pick(e.target.value)}>{options}</select></label>
      {confirmTemplate(app)}
      <button className="tw-btn tw-primary" disabled={busy}>添加</button>
    </form>
  </Modal>
}

export function WorkForm({ roster, work, close, owner, campaign, group, initialApp, initialTitle, onCreated }: {
  initialApp?: string; initialTitle?: string; onCreated?: (id: string) => void
  roster: TeamGroups; work?: WorkDetail; close: () => void; owner?: string; campaign?: string; group?: string
}) {
  const navigate = useNavigate()
  const { uid } = useTeam()
  const { perform, busy } = useTeamAction()
  const { data: campaigns } = useTeamQuery<Campaign[]>('/campaigns')
  const t = useT()
  const tree = useMemo(() => reportingTree(roster.members), [roster.members])
  const reports = useMemo(() => tree.reports(uid), [tree, uid])
  const managedGroup = (id: string) => roster.links.find(link => link.user_id === id && managed(roster, uid, link.group_id))
  const initialOwner = work?.assignee_id || (owner && (roster.role === 'owner' || reports.has(owner) || managedGroup(owner)) ? owner : uid)
  const [assignee, assign] = useState(initialOwner)
  const [title, setTitle] = useState(work?.title || initialTitle || '')
  const [brief, setBrief] = useState(work?.brief || '')
  const [app, selectApp] = useState(initialApp || '')
  const [priority, setPriority] = useState(work?.priority || 'normal')
  const [business, setBusiness] = useState(work?.campaign_id || campaign || '')
  const [due, setDue] = useState((work?.due_at || '').replace(' ', 'T').slice(0, 16))
  const { options, find, confirmTemplate } = useApplications(!work)
  const belongs = (id: string) => roster.links.filter(g => g.user_id === id)
  const primary = (id: string) => belongs(id).find(g => g.is_primary)?.group_id || belongs(id)[0]?.group_id || ''
  const assignedGroup = initialOwner !== uid && roster.role !== 'owner' && !reports.has(initialOwner) ? managedGroup(initialOwner)?.group_id : undefined
  const [groupId, selectGroup] = useState(work ? work.group_id || '' : assignedGroup || group || primary(initialOwner))
  const initialReviewer = work?.reviewer_auto ? '' : work?.reviewer_id || ''
  const [reviewer, reviewBy] = useState(initialReviewer)
  const direct = tree.parents.get(assignee)
  const fallback = work && work.assignee_id === assignee && work.reviewer_auto
    ? work.reviewer_id : assignee !== uid ? uid : undefined
  const [review, requireReview] = useState(work ? !!work.requires_review : initialOwner !== uid)
  const [others, invite] = useState(work?.participants.map(m => m.user_id) || [])
  const request = useRef(newKey())
  const managers = roster.links.filter(g => g.group_id === groupId && g.is_lead).map(g => g.user_id)
  const mayAssign = work ? work.permissions.manage : managed(roster, uid) || reports.size > 0
  const canSet = !work || work.permissions.manage
  const canSchedule = canSet || work?.creator_id === uid && work.assignee_id === uid
  const editors = roster.members.filter(m => m.role !== 'viewer')
  const groups = roster.groups.filter(g => roster.role === 'owner' || belongs(assignee).some(m => m.group_id === g.id) &&
    (assignee === uid || reports.has(assignee) || managed(roster, uid, g.id)))
  const chooseAssignee = (id: string) => {
    assign(id)
    const permitted = belongs(id).filter(g => reports.has(id) || managed(roster, uid, g.group_id) || uid === id)
    const next = permitted.find(g => g.group_id === groupId) || permitted.find(g => g.is_primary) || permitted[0]
    selectGroup(next?.group_id || '')
    if (id === work?.assignee_id) {
      requireReview(!!work.requires_review)
      reviewBy(initialReviewer)
    } else {
      requireReview(id !== uid)
      reviewBy('')
    }
  }
  const submit = () => perform(async () => {
    if (!work && app && !find(app)) throw new Error('请确认所选应用或画布仍在当前空间')
    // Saving a title or deadline must not make the editor the new reviewer.
    const reviewChanged = !work || work.assignee_id !== assignee || !!work.requires_review !== review || initialReviewer !== reviewer
    const body = {
      title: title.trim(), brief, campaign_id: business, revision: work?.revision,
      ...(canSet ? { assignee_id: assignee, group_id: groupId } : {}),
      ...(canSchedule ? {
        ...(reviewChanged ? { reviewer_id: review ? reviewer : '', requires_review: review } : {}),
        due_at: due ? due.replace('T', ' ') + ':00' : '', priority,
      } : {}),
      ...(!work || work.permissions.invite ? { collaborators: others.filter(id => id !== assignee) } : {}),
    }
    if (work) await teamWrite(workPath(work.id), body, 'PATCH')
    else {
      const row = await teamWrite<WorkIdentity>('/works', { ...body, client_request_id: request.current, instance: find(app) })
      if (onCreated) onCreated(row.id)
      else navigate(workPath(row.id))
    }
  }, close)
  return <Modal title={work ? '编辑工作' : '新建工作'} close={close}>
    <form className="tw-form" onSubmit={e => { e.preventDefault(); void submit() }}>
      <label>工作标题<input required autoFocus maxLength={191} value={title} placeholder="例如，春夏新品主图" onChange={e => setTitle(e.target.value)} /></label>
      <label>需求说明<textarea rows={3} maxLength={8000} value={brief} placeholder="交付内容、尺寸和注意事项" onChange={e => setBrief(e.target.value)} /></label>
      <div className="tw-two">
        {!work && <label>应用<select value={app} onChange={e => selectApp(e.target.value)}><option value="">稍后选择</option>{options}</select></label>}
        <label>业务项目<select value={business} onChange={e => setBusiness(e.target.value)}><option value="">{!work && campaigns?.some(p => p.is_default) ? '使用团队默认项目' : '无'}</option>
          {campaigns?.map(c => <option data-i18n-skip key={c.id} value={c.id}>{c.name}</option>)}</select></label>
        {canSet && <>
          <label>负责人<select value={assignee} disabled={!mayAssign} onChange={e => chooseAssignee(e.target.value)}>
            {editors.filter(m => m.user_id === assignee || m.user_id === uid || roster.role === 'owner' || reports.has(m.user_id) ||
              belongs(m.user_id).some(g => managed(roster, uid, g.group_id))).map(m => <option data-i18n-skip key={m.user_id} value={m.user_id}>{m.name}</option>)}
          </select></label>
          <label>所属小组<select value={groupId} onChange={e => selectGroup(e.target.value)}>
            {(roster.role === 'owner' || uid === assignee || reports.has(assignee) || !groupId) && <option value="">未分组</option>}
            {groups.map(g => <option data-i18n-skip key={g.id} value={g.id}>{g.name}</option>)}
          </select></label>
        </>}
        {canSchedule && <>
          <label>优先级<select value={priority} onChange={e => setPriority(e.target.value as typeof priority)}>
            <option value="normal">普通</option><option value="urgent">紧急</option><option value="low">低</option>
          </select></label>
          <label>截止时间 (UTC+8)<input type="datetime-local" value={due} onChange={e => setDue(e.target.value)} /></label>
        </>}
      </div>
      {!work && confirmTemplate(app)}
      {(!work || work.permissions.invite) && <div><b>协作者</b>
        <Choices members={editors.filter(m => m.user_id !== assignee)} selected={others} onChange={invite} /></div>}
      {canSchedule && <>
        <label className="tw-check"><input type="checkbox" checked={review} onChange={e => requireReview(e.target.checked)} />需要审核</label>
        {review && <label>审核人<select value={reviewer} onChange={e => reviewBy(e.target.value)}>
          <option data-i18n-skip value="">{direct ? t('直属主管') + ' · ' + direct.name : fallback ? t('派单人') + ' · ' + who(roster, fallback) : t('送审时选择主管')}</option>
          {editors.filter(m => m.user_id !== assignee && (m.user_id === roster.owner_id || m.user_id === direct?.user_id || m.user_id === initialReviewer && assignee === work?.assignee_id || managers.includes(m.user_id) || work?.permissions.manage || reports.has(assignee) || groupId && managed(roster, uid, groupId)))
            .map(m => <option data-i18n-skip key={m.user_id} value={m.user_id}>{m.name}</option>)}
        </select></label>}
      </>}
      <small>团队所有成员可查看和批注。生成扣本人积分。</small>
      <div className="tw-actions"><button type="button" onClick={close} className="tw-btn">取消</button>
        <button className="tw-btn tw-primary" disabled={busy || !title.trim()}>{work ? '保存' : assignee !== uid ? '指派工作' : '创建工作'}</button>
      </div>
    </form>
  </Modal>
}

export function GroupSettings({ roster }: { roster: TeamGroups }) {
  const [edit, pick] = useState<string>()
  const [remove, confirm] = useState<string>()
  const [name, setName] = useState('')
  const [members, setMembers] = useState<{ user_id: string; lead: boolean; primary: boolean }[]>([])
  const admin = roster.role === 'owner'
  const { busy, perform } = useTeamAction()
  const open = (id: string) => {
    setMembers(roster.links.filter(m => m.group_id === id).map(m => ({ user_id: m.user_id, lead: !!m.is_lead, primary: !!m.is_primary })))
    setName(roster.groups.find(g => g.id === id)?.name || '')
    pick(id)
  }
  const save = () => perform(() => teamWrite(edit ? '/team/groups/' + edit + '/members' : '/team/groups',
    { name, members }, edit ? 'PUT' : 'POST'), () => pick(undefined))
  return <>
    <Link to="/team/overview" className="tw-back"><ArrowLeft size={15} />团队动态</Link>
    <div className="tw-page-heading"><div><h1>小组管理</h1><p>成员可以加入多个小组。自主创建的工作默认归入主组。</p></div>
      <div className="tw-line"><Link to="/settings/team" className="tw-btn"><Users size={16} />团队成员</Link>
        {admin && <button className="tw-btn tw-primary" onClick={() => open('')}><Plus size={16} />新建小组</button>}</div></div>
    {!roster.groups.length && <Blank>暂无小组</Blank>}
    <div className="tw-group-grid">{roster.groups.map(g => {
      const links = roster.links.filter(m => m.group_id === g.id)
      return <section className="tw-box" key={g.id}>
        <div className="tw-section-heading"><h2 data-i18n-skip>{g.name} <small>{links.length}</small></h2>
          {admin && <div className="tw-line"><button className="tw-icon" aria-label="编辑小组" onClick={() => open(g.id)}><Pencil size={15} /></button>
            <button className="tw-icon" aria-label="删除小组" onClick={() => confirm(g.id)}><Trash2 size={15} /></button></div>}</div>
        {links.map(l => <div key={l.user_id} className="tw-member"><Face member={roster.members.find(m => m.user_id === l.user_id)} />
          <Link className="tw-grow" to={'/team/members/' + l.user_id}>{who(roster, l.user_id)}</Link>
          {!!l.is_primary && <small>主组</small>}{!!l.is_lead && <span className="tw-tag">主管</span>}</div>)}
      </section>
    })}</div>
    {remove && <Modal title="删除小组" close={() => confirm(undefined)}>
      <p>{roster.groups.find(g => g.id === remove)?.name}</p>
      <div className="tw-actions"><button className="tw-btn" onClick={() => confirm(undefined)}>取消</button>
        <button className="tw-btn tw-danger" disabled={busy} onClick={() => perform(() => teamWrite('/team/groups/' + remove, {}, 'DELETE'), () => confirm(undefined))}>确认删除</button></div>
    </Modal>}
    {edit !== undefined && <Modal title={edit ? '编辑小组' : '新建小组'} close={() => pick(undefined)}>
      <form className="tw-form" onSubmit={e => { e.preventDefault(); void save() }}>
        <label>小组名称<input autoFocus maxLength={80} required value={name} onChange={e => setName(e.target.value)} /></label>
        <div className="tw-roster">{roster.members.map(m => {
          const row = members.find(i => i.user_id === m.user_id)
          const change = (key: 'lead' | 'primary', val: boolean) => setMembers(members.map(r => r === row ? { ...r, [key]: val } : r))
          return <div key={m.user_id} className="tw-member">
            <label className="tw-check tw-grow"><input type="checkbox" checked={!!row} onChange={e => setMembers(e.target.checked
              ? [...members, { user_id: m.user_id, lead: false, primary: !roster.links.some(l => l.user_id === m.user_id && l.is_primary) }]
              : members.filter(r => r !== row))} /><Face member={m} />{m.name}</label>
            <label className="tw-check"><input disabled={!row} type="checkbox" checked={!!row?.primary} onChange={e => change('primary', e.target.checked)} />主组</label>
            <label className="tw-check"><input disabled={!row || m.role === 'viewer'} type="checkbox" checked={!!row?.lead} onChange={e => change('lead', e.target.checked)} />主管</label>
          </div>
        })}</div>
        <button disabled={busy || !name.trim()} className="tw-btn tw-primary">保存</button>
      </form>
    </Modal>}
  </>
}
