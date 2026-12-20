import { EmployeeInvites } from './EnterpriseInvite'
import { useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Network, UsersRound } from 'lucide-react'
import { ReportingTree, type DirectoryMember as Member, type OrganizationChange } from '@/components/work/ReportingTree'
import { useT } from '@/stores/locale'
import { useConfirm } from '@/components/ui/confirm'
import { initials } from '@/components/market/Trail'
import { useAuthStore } from '@/stores/auth'
import { loadWorkspaces, switchWorkspace, useWorkspace, usePersonalWorkspace, workspaceRequest } from '@/stores/workspacePrefs'
import http from '@/lib/http'
import { toast } from '@/lib/toast'

const titles = { owner: '所有者', editor: '编辑者', viewer: '查看者' }
type Team = { owner: boolean; can_invite: boolean; members: Member[]; inbox: (Member & { space: string })[] }

export function TeamSettings() {
  const space = useWorkspace()
  const t = useT()
  const client = useQueryClient()
  const [params, setParams] = useSearchParams()
  const personal = usePersonalWorkspace()
  const user = useAuthStore(s => s.user)
  const common = space.common || (space.id && space.id === user?.shared_workspace_id)
  const uid = useAuthStore((s) => s.user?.id)
  const navigate = useNavigate()
  const [ask, dialog] = useConfirm()
  const [email, setEmail] = useState('')
  const [role, setRole] = useState('viewer')
  const [filter, setFilter] = useState('')
  const [busy, setBusy] = useState(false)
  const request = workspaceRequest()
  const team = useQuery({
    queryKey: ['team', uid, request?.headers['X-Workspace-ID'], space.pending_invites, space.collaboration],
    queryFn: () => http.get<Team, Team>('/team', request),
    enabled: !!uid,
    refetchOnWindowFocus: 'always',
  })
  const data = team.data
  const organization = space.collaboration && params.get('tab') !== 'members'
  const inviteRole = space.role === 'viewer' ? 'viewer' : role
  const chooseTab = (tab: 'organization' | 'members') => {
    setFilter('')
    setParams({ tab }, { replace: true })
  }
  const change = async (action: string, member?: Member, next = inviteRole, patch?: OrganizationChange) => {
    if (!uid || busy) return false
    const demoting = action === 'role' && next === 'viewer'
    if ((['remove', 'leave', 'revoke'].includes(action) || demoting) && !await ask({
      title: demoting ? t('改为查看者？') : action === 'leave' ? '退出此工作空间？' : action === 'remove' ? '移除成员？' : '撤回邀请？',
      description: action === 'revoke' ? (member?.name || member?.email) + ' · ' + space.name :
        (member?.name || member?.email) + ' · ' + t('该成员的直属下属将变为未设置主管，邀请权和待接受的邀请将一并撤销。'),
      confirm: '确认', danger: true,
    })) return false
    setBusy(true)
    try {
      await http.post('/team', { action, id: member?.id, ...patch,
        ...(action === 'invite' ? { role: next, email: email.trim() } : action === 'role' ? { role: next } : {}),
      }, request)
      if (action === 'leave') {
        switchWorkspace(navigate, uid, personal, '已退出工作空间')
        await loadWorkspaces(uid)
        return true
      }
      if (action !== 'decline' && action !== 'organization') await loadWorkspaces(uid)
      if (action === 'invite') {
        setEmail('')
        chooseTab('members')
      }
      await Promise.all([team.refetch(), client.invalidateQueries({ queryKey: ['team-work', uid, space.id] })])
      toast.success(action === 'invite' ? '已发送站内邀请' : action === 'accept' ? '已加入，可从顶部切换工作空间' : '已更新团队')
      return true
    } catch (err) {
      toast.error((err as Error).message)
      void team.refetch()
      return false
    } finally { setBusy(false) }
  }
  if (team.isError) return <div className="sheet row wrap">无法访问此空间
    <button className="action" onClick={() => team.refetch()}>重试</button>
    <button className="action" onClick={() => uid && switchWorkspace(navigate, uid, personal)}>{user?.home_workspace_id ? '返回我的工作空间' : '返回个人空间'}</button></div>
  if (!data) return <div className="sheet">正在读取团队…</div>
  const members = data.members.filter((m) => (m.name + ' ' + m.email).toLowerCase().includes(filter.trim().toLowerCase()))
  const pending = data.members.filter(m => m.pending).length
  const roles = <><option value="viewer">查看者</option><option value="editor">编辑者</option></>
  return <>
    {dialog}
    {user?.enterprise_role === 'supervisor' && user.enterprise_id && <EmployeeInvites />}
    <fieldset disabled={busy} className="settingsbody min-w-0">
      {!!data.inbox.length && <div className="sheet"><h2>收到的邀请</h2>{data.inbox.map((m) =>
        <div key={m.id} className="setting between wrap">
          <div><b><span data-i18n-skip>{m.space}</span> · {titles[m.role]}</b><small>{t('邀请人')} · <span data-i18n-skip>{m.name}{m.email && ' · ' + m.email}</span></small></div>
          <div className="row"><button className="action" onClick={() => change('decline', m)}>拒绝</button>
            <button className="action primary" onClick={() => change('accept', m)}>接受邀请</button></div>
        </div>)}</div>}
      <div className="sheet org-summary">
        <div className="between wrap"><h2 data-i18n-skip>{space.name}</h2>
          {!space.id && user?.enterprise_id && <Link className="action primary" to="/settings/workspace?create=1">新建协作空间</Link>}</div>
        <small>{space.id ? (user?.enterprise_id ? '企业经理可查看并管理全部工作。' : '') + '空间成员可以查看这里的项目、画布和对话。' : '请切换到已有的工作空间。'}</small>
        {common && <small>全员自动加入，角色和汇报关系由企业经理在「企业管理」中设置。</small>}
        {user?.enterprise_role === 'manager' && <Link className="action" to="/enterprise">企业管理</Link>}
        {space.id && !common && user?.enterprise_id && data.can_invite && <form className="row wrap org-invite" onSubmit={(e) => { e.preventDefault(); void change('invite') }}>
          <label className="field min-w-0 flex-1"><input type="email" required aria-label="成员邮箱" placeholder="同一企业的工作邮箱" value={email} onChange={(e) => setEmail(e.target.value)} /></label>
          <div className="field org-invite-role"><select aria-label="邀请角色" disabled={space.role === 'viewer'} value={inviteRole} onChange={(e) => setRole(e.target.value)}>{space.role === 'viewer' ? <option value="viewer">查看者</option> : roles}</select></div>
          <button className="action primary" disabled={!email.trim()}>发送站内邀请</button>
        </form>}
      </div>
      <div className="sheet org-directory">
        <div className="org-heading">
          {space.collaboration ? <div className="native org-tabs" role="group" aria-label={t('团队成员')}>
            <button type="button" aria-pressed={!!organization} onClick={() => chooseTab('organization')}><Network size={16} />{t('组织架构')}</button>
            <button type="button" aria-pressed={!organization} onClick={() => chooseTab('members')}><UsersRound size={16} />{t('成员与邀请')}
              {!!pending && <span>{pending}</span>}</button>
          </div> : <h2>成员与邀请 · {data.members.length}</h2>}
          <label className="field"><input type="search" placeholder="成员姓名或邮箱" aria-label="搜索团队" value={filter} onChange={(e) => setFilter(e.target.value)} /></label>
        </div>
        {organization && <ReportingTree members={data.members} owner={data.owner} active={!!space.collaboration} busy={busy} search={filter}
          save={(m, patch) => change('organization', m, undefined, patch)} />}
        {!organization && !members.length && <div className="setting">没有匹配成员</div>}
        {!organization && members.map((m) => <div key={m.id || 'owner'} className="setting between wrap">
          <div className="row min-w-0"><span data-i18n-skip className="avatar">{initials(m.name || m.email)}</span>
            <div className="min-w-0 [overflow-wrap:anywhere]"><b data-i18n-skip>{m.name || t('未命名')}{m.self && t('（我）')}</b>
              <small data-i18n-skip>{m.email}</small>
              {m.pending && m.invited_by && <small>{t('邀请人')} · <span data-i18n-skip>{data.members.find(entry => entry.user_id === m.invited_by)?.name}</span></small>}
            </div></div>
          <div className="row wrap">
            <span className={m.pending ? 'tag' : 'tag ok'}>{m.pending ? '待接受' : '已加入'}</span>
            {data.owner && !m.managed && !!m.id && !m.self && !m.pending ? <div className="field"><select aria-label={m.name + '的权限'} value={m.role} onChange={(e) => change('role', m, e.target.value)}>{roles}</select></div> : titles[m.role]}
            {(data.owner || (m.pending && m.invited_by === uid)) && !m.managed && !!m.id && !m.self && <button className="action" onClick={() => change(m.pending ? 'revoke' : 'remove', m)}>{m.pending ? '撤回邀请' : '移除'}</button>}
            {!data.owner && !m.managed && m.self && <button className="action" onClick={() => change('leave', m)}>退出空间</button>}
          </div>
        </div>)}
      </div>
    </fieldset>
  </>
}
