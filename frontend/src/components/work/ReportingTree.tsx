import { useState, type CSSProperties, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { ArrowUpRight, ChevronDown, CircleHelp, MailPlus, Network, Settings2 } from 'lucide-react'
import { reportingTree } from '@/lib/reporting'
import type { TeamMember } from '@/api/work'
import { useT } from '@/stores/locale'
import { Face, Modal } from './common'
import '@/styles/reporting.css'

export type DirectoryMember = TeamMember & {
  managed?: boolean
  id: string
  email: string
  self: boolean
  pending: boolean
  invited_by?: string | null
  can_invite?: boolean
}
export type OrganizationChange = { manager_id?: string; can_invite?: boolean }

type Tree = ReturnType<typeof reportingTree<DirectoryMember>>
type Save = (member: DirectoryMember, patch: OrganizationChange) => Promise<boolean>

function EditReporting({ member, tree, close, save, busy }: {
  member: DirectoryMember; tree: Tree; close: () => void; save: Save; busy: boolean
}) {
  const t = useT()
  const original = member.manager_id || ''
  const [manager, selectManager] = useState(original)
  const [invite, allowInvite] = useState(!!member.can_invite)
  const id = member.user_id
  const reports = tree.reports(id)
  const candidates = Array.from(tree.byId.values()).filter(m =>
    m.role !== 'viewer' && m.user_id !== id && !reports.has(m.user_id))
  const seen = new Set<string>()
  const duplicates = new Set<string>()
  for (const m of candidates) {
    if (seen.has(m.name)) duplicates.add(m.name)
    seen.add(m.name)
  }
  const proposer = tree.byId.get(member.invited_by || '')
  const patch: OrganizationChange = {}
  if (manager !== original) patch.manager_id = manager
  if (invite !== !!member.can_invite) patch.can_invite = invite
  const current = tree.byId.get(id)
  const stale = !current || current.manager_id !== member.manager_id || current.can_invite !== member.can_invite ||
    current.role !== member.role || (manager && !candidates.some(m => m.user_id === manager))
  return <Modal title={t('设置汇报关系')} close={() => { if (!busy) close() }}>
    <form className="tw-form org-form" onSubmit={async e => {
      e.preventDefault()
      if (!busy && !stale && Object.keys(patch).length && await save(member, patch)) close()
    }}>
      <div className="tw-line">
        <Face member={member} />
        <div className="tw-grow"><b data-i18n-skip>{member.name}</b>
          {proposer && <small>{t('邀请人')} · <span data-i18n-skip>{proposer.name}</span></small>}</div>
      </div>
      <label>{t('直属主管')}
        <select aria-label={t('直属主管')} value={manager} disabled={busy} onChange={e => selectManager(e.target.value)}>
          <option value="">{t('暂不指定')}</option>
          {candidates.map(m => <option key={m.user_id} value={m.user_id} data-i18n-skip>
            {m.name}{m.self ? t('（我）') : ''}{m.email && duplicates.has(m.name) ? ' · ' + m.email : ''}
          </option>)}
        </select>
      </label>
      <small>{t('主管可向各级下属派单、协助修改。需要审核时，默认交给直属主管。')}</small>
      {manager !== original && <p className="org-warning">
        {t('调整会连同该成员的下属一起移动。自动分配的待审工作会退回重提，手动指定的审核人不变。')}
      </p>}
      <div className="org-permission">
        <label className="tw-check"><input type="checkbox" checked={invite} disabled={busy} onChange={e => allowInvite(e.target.checked)} />
          <MailPlus size={16} />{t('允许邀请成员')}</label>
        <small>{t(member.role === 'viewer' ? '查看者只能邀请其他查看者。' : '可邀请编辑者和查看者。邀请不会建立上下级关系。')}</small>
        {!invite && member.can_invite && <p className="org-warning">{t('关闭后，该成员发出的待接受邀请将一并撤回。')}</p>}
      </div>
      {stale && <p role="alert">{t('成员信息已更新，请重新打开设置。')}</p>}
      <div className="tw-actions">
        <button type="button" className="tw-btn" onClick={close} disabled={busy}>{t('取消')}</button>
        <button className="tw-btn tw-primary" disabled={!!stale || busy || !Object.keys(patch).length}>{t('保存')}</button>
      </div>
    </form>
  </Modal>
}

export function ReportingTree({ members, owner, search, busy, save, active }: {
  members: DirectoryMember[]; owner: boolean; search: string; busy: boolean; save: Save; active: boolean
}) {
  const t = useT()
  const [edit, setEdit] = useState<DirectoryMember>()
  const [closed, setClosed] = useState<Set<string>>(new Set())
  const tree = reportingTree(members.filter(m => !m.pending))
  const term = search.trim().toLowerCase()
  const visible = new Set<string>()
  if (term) {
    for (const entry of tree.byId.values()) {
      if (!(entry.name + ' ' + entry.email).toLowerCase().includes(term)) continue
      let m: DirectoryMember | undefined = entry
      while (m && !visible.has(m.user_id)) {
        visible.add(m.user_id)
        m = tree.parents.get(m.user_id)
      }
    }
  }
  function toggle(id: string) {
    const next = new Set(closed)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    setClosed(next)
  }
  function row(member: DirectoryMember, depth = 0): ReactNode {
    const { user_id: id, role } = member
    if (term && !visible.has(id)) return null
    const children = tree.children.get(id) || []
    const parent = tree.parents.get(id)
    const expanded = !!term || !closed.has(id)
    const count = tree.totals.get(id) || 0
    const label = <><span data-i18n-skip>{member.name || t('未命名')}</span>{member.self && t('（我）')}</>
    const inviter = tree.byId.get(member.invited_by || '')
    const scope = <>{t('直属')} {children.length} · {t('全部下属')} {count}</>
    const style = { '--org-depth': Math.min(depth, 6) } as CSSProperties
    return <li key={id} style={style}>
      <div className="org-row" data-level={depth} data-owner={role === 'owner'}>
        <div className="org-identity">
          {children.length && !term ? <button type="button" className="org-toggle" aria-expanded={expanded}
            aria-label={t(expanded ? '收起下属' : '展开下属') + ' · ' + member.name} onClick={() => toggle(id)}>
            <ChevronDown size={15} />
          </button> : <span className="org-leaf" />}
          <Face member={member} />
          <div className="org-about">
            <div className="org-name">
              {active ? <Link to={'/team/members/' + id}>{label}</Link> : <b>{label}</b>}
              {role === 'viewer' && <small className="org-viewer">{t('查看者')}</small>}
              {member.can_invite && role !== 'owner' && <span title={t('可邀请成员')}><MailPlus size={15} aria-label={t('可邀请成员')} /></span>}
            </div>
            <small>
              {role === 'owner' ? t('空间所有者') : parent ?
                <>{t('直属主管')} <span data-i18n-skip>{parent.name}</span></> : t('未设置直属主管')}
              {inviter && <> · {t('邀请人')} <span data-i18n-skip>{inviter.name}</span></>}
            </small>
          </div>
        </div>
        {!!count && (active ? <Link className="org-count" to={'/team/overview?reports=all&manager_id=' + id}>{scope}<ArrowUpRight size={13} /></Link>
          : <span className="org-count">{scope}</span>)}
        {owner && !member.managed && role !== 'owner' && <button className="org-edit" type="button" title={t('设置汇报关系')}
          aria-label={t('设置汇报关系') + ' · ' + member.name} onClick={() => setEdit(member)}>
          <Settings2 size={15} /><span>{t('设置')}</span>
        </button>}
      </div>
      {expanded && !!children.length && <ul>{children.map(child => row(child, depth + 1))}</ul>}
    </li>
  }
  const unassigned = tree.roots.filter(m => m.role !== 'owner' && (!term || visible.has(m.user_id)))
  return <div className="native org-tree">
    <div className="org-intro">
      <Network size={16} />
      <p>{t(owner ? '为每位成员指定直属主管。邀请人只记录加入来源。' : '沿汇报关系查看各级下属，点击人数可查看工作动态。')}</p>
      <Link to="/help?topic=team&lesson=reporting"><CircleHelp size={15} />{t('查看示例')}</Link>
    </div>
    {term && !visible.size && <p className="org-empty">{t('没有匹配成员')}</p>}
    <ul>{tree.roots.filter(m => m.role === 'owner').map(m => row(m))}</ul>
    {!!unassigned.length && <>
      <h3>{t('未设置直属主管')} <span>{unassigned.length}</span></h3>
      <ul>{unassigned.map(m => row(m))}</ul>
    </>}
    {edit && <EditReporting member={edit} tree={tree} close={() => setEdit(undefined)} busy={busy} save={save} />}
  </div>
}
