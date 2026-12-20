import { useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { ArrowLeft, ArrowUpRight, Building2, ChevronRight, Layers, Plus, RotateCw, UserPlus, Zap } from 'lucide-react'
import { roleTitles, type EnterpriseRole } from '@/api/auth'
import { newKey } from '@/api/work'
import { TrailTitle, initials } from '@/components/market/Trail'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { formatCredits } from '@/components/CreditsButton'
import { useAuthStore } from '@/stores/auth'
import { useBillingStore } from '@/stores/billing'
import { loadWorkspaces, recordTime, switchWorkspace, useWorkspace, useWorkspaceDirectory } from '@/stores/workspacePrefs'
import { toast } from '@/lib/toast'
import http from '@/lib/http'
import '@/styles/enterprise.css'

type Member = {
  id: string
  name: string
  email: string
  role: EnterpriseRole
  lead_id?: string
  disabled: boolean
  removed: boolean
  balance?: number
}
type Company = { id: string; name: string; shared_team_id?: string; members: Member[]; available?: number }
type Summary = { id: string; name: string; members: number; managers: number }
type Entry = { id: string; title: string; user_id: string; team_id?: string; work_id?: string; project_id?: string; updated_at: string; status: string }
type Page<T> = { items: T[]; more: boolean }
type Action = 'bind' | 'create' | 'role' | 'remove' | 'transfer' | 'rename'
type Operation = { action: Action; member?: Member }
const sections = { members: '成员与积分', spaces: '工作空间', works: '全部工作', projects: '画布项目', runs: '生成记录' }
type Section = keyof typeof sections
const states: Record<string, string> = {
  todo: '待开始', active: '进行中', blocked: '受阻', review: '待审核', changes: '待修改', done: '已完成', archived: '已归档',
  trash: '回收站', queued: '排队中', running: '生成中', failed: '失败', canceled: '已取消', awaiting_copy: '待确认', partial: '部分完成',
}
const operations = { bind: '绑定已有账号', create: '开通账号', role: '调整角色与上级', remove: '移除成员', transfer: '划拨积分', rename: '修改企业名称' }

function useDirectory<T>(url: string, poll = false) {
  const uid = useAuthStore(s => s.user?.id)
  return useQuery<T>({
    queryKey: ['enterprise', uid, url],
    queryFn: ({ signal }) => http.get<T, T>(url, { signal }),
    refetchInterval: poll ? 30000 : false,
    retry: false,
  })
}

function Pager({ page, more, change }: { page: number; more: boolean; change: (n: number) => void }) {
  if (!more && page === 1) return null
  return <div className="row">
    <button className="action" disabled={page === 1} onClick={() => change(page - 1)}>上一页</button>
    <small>第 {page} 页</small>
    <button className="action" disabled={!more} onClick={() => change(page + 1)}>下一页</button>
  </div>
}

export function EnterpriseAdmin() {
  const [params, set] = useSearchParams()
  const id = params.get('id')
  if (id) return <Management key={id} bm path={'/bm/enterprises/' + id} />
  return <CompanyList select={id => set({ id })} />
}

function CompanyList({ select }: { select: (id: string) => void }) {
  const [q, search] = useState('')
  const [page, change] = useState(1)
  const [name, rename] = useState('')
  const [busy, wait] = useState(false)
  const { data, error, refetch } = useDirectory<Page<Summary>>('/bm/enterprises?' + new URLSearchParams({ q, page: String(page) }))
  return <div className="ent col">
    <TrailTitle title="企业管理" sub="创建企业后，可开通多位经理账号，也可将企业内的成员提为经理。" />
    <form className="sheet between wrap" onSubmit={async e => {
      e.preventDefault()
      if (!name.trim() || busy) return
      wait(true)
      try {
        const company = await http.post<Summary, Summary>('/bm/enterprises', { name })
        select(company.id)
      } catch (e) {
        toast.error((e as Error).message)
      } finally { wait(false) }
    }}>
      <label className="field ent-grow"><input required aria-label="企业名称" placeholder="输入企业名称" maxLength={80} value={name} onChange={e => rename(e.target.value)} /></label>
      <button className="action primary" disabled={!name.trim() || busy}><Plus size={16} />创建企业</button>
    </form>
    <label className="field"><input type="search" aria-label="搜索企业" placeholder="搜索企业名称" value={q} onChange={e => { search(e.target.value); change(1) }} /></label>
    <div className="sheet">
      {error && <button className="action" onClick={() => refetch()}>加载失败，重试</button>}
      {!data && !error && <small>正在读取企业…</small>}
      {data && !data.items.length && <small>暂无匹配企业</small>}
      {data?.items.map(c => <button className="ent-row" key={c.id} onClick={() => select(c.id)}>
        <span className="avatar"><Building2 size={17} /></span>
        <b className="ent-grow" data-i18n-skip>{c.name}</b>
        <small>{c.members} 人</small><span className={c.managers ? 'tag ok' : 'tag'}>{c.managers ? c.managers + ' 位经理' : '待分配经理'}</span><ChevronRight size={15} />
      </button>)}
    </div>
    <Pager page={page} more={!!data?.more} change={change} />
  </div>
}

export default function Enterprise() {
  const { list } = useWorkspaceDirectory()
  const current = useWorkspace()
  const user = useAuthStore(s => s.user)!
  const navigate = useNavigate()
  const companies = list.filter(space => space.common && space.enterprise_id)
  const company = current.enterprise_id || user.enterprise_id
  return <div className="cape"><div role="main" className="page">
    {companies.length > 1 && <div className="row wrap mb-5" aria-label="切换企业">
      {companies.map(space => <button key={space.id} data-i18n-skip
        className={space.enterprise_id === company ? 'pill active' : 'pill'} aria-pressed={space.enterprise_id === company}
        onClick={() => switchWorkspace(navigate, user.id, space, '已切换到' + space.enterprise_name, '/enterprise')}>{space.enterprise_name}</button>)}
    </div>}
    {company && <Management key={company} path={'/enterprise?enterprise=' + company} />}
  </div></div>
}

function Management({ path, bm = false }: { path: string; bm?: boolean }) {
  const { data, error, refetch, isFetching } = useDirectory<Company>(path, !bm)
  const user = useAuthStore(s => s.user)!
  const [refresh, reload] = useState(0)
  const [section, setSection] = useState<Section>('members')
  const [who, select] = useState('')
  const [q, search] = useState('')
  const [operation, edit] = useState<Operation>()
  const { list } = useWorkspaceDirectory()
  const navigate = useNavigate()
  if (error) return <button className="action" onClick={() => refetch()}>{error.message} · 重试</button>
  if (!data) return <small>正在读取企业…</small>
  const members = data.members
  const active = members.filter(m => !m.removed)
  const name = (id?: string) => members.find(m => m.id === id)?.name ?? '—'
  const matches = (text: string) => text.toLowerCase().includes(q.trim().toLowerCase())
  const visible = members.filter(m => matches(m.name + ' ' + m.email + ' ' + roleTitles[m.role]))
  const spaces = list.filter(s => s.id && s.enterprise_id === data.id && matches(s.name) && (!who || s.owner_id === who))
  const view = (key: Section, member = '') => {
    setSection(key)
    select(member)
    search('')
    if (!bm) void loadWorkspaces(user.id).catch(() => toast.error('未能刷新工作空间'))
  }
  const open = (id: string, to: string) => {
    const space = list.find(s => s.id === id)
    if (space) switchWorkspace(navigate, user.id, space, '已进入' + space.name, to)
    else toast.error('未找到工作空间，请刷新')
  }
  return <div className="ent col">
    {bm && <Link to="/bm/enterprises"><ArrowLeft size={15} />全部企业</Link>}
    <TrailTitle title={data.name} sub={active.length + ' 名成员 · ' + active.filter(m => m.role === 'manager').length + ' 位经理'}>
      <div className="row wrap">
        <button className="action" onClick={() => edit({ action: 'rename' })}>修改名称</button>
        {bm && <button className="action" onClick={() => edit({ action: 'bind' })}>绑定已有账号</button>}
        <button className="action primary" onClick={() => edit({ action: 'create' })}><UserPlus size={16} />{bm ? '开通经理账号' : '开通账号'}</button>
      </div>
    </TrailTitle>
    {bm ? <div className="sheet"><small>经理可以查看和管理企业的全部工作。经理任免由 BM 负责，积分可在「充值与调账」中发放。</small></div> : <>
      <div className="ent-balance between wrap">
        <div className="row"><Zap size={17} />我可划拨的积分 <b>{formatCredits(data.available)}</b></div>
        <div className="row"><Link to="/settings/ledger">积分明细</Link><span>·</span>
          <button onClick={() => open(data.shared_team_id!, '/team/overview')}>全员协作空间 <ArrowUpRight size={14} /></button>
        </div>
      </div>
      <div className="row wrap" aria-label="企业管理视图">
        {(Object.keys(sections) as Section[]).map(key => <button key={key} aria-pressed={section === key}
          onClick={() => view(key)} className={section === key ? 'pill active' : 'pill'}>{sections[key]}</button>)}
      </div>
    </>}
    <div className="between wrap">
      <label className="field ent-grow"><input type="search" aria-label="搜索" placeholder={section === 'members' ? '搜索姓名、邮箱或角色' : '搜索' + sections[section]} value={q} onChange={e => search(e.target.value)} /></label>
      {section !== 'members' && <label className="field"><select aria-label="成员筛选" value={who} onChange={e => select(e.target.value)}>
        <option value="">全部成员</option>
        {members.map(m => <option key={m.id} value={m.id}>{m.name}{m.removed ? '（已移除）' : ''}</option>)}
      </select></label>}
      <button className="action" aria-label="刷新" disabled={isFetching} onClick={() => { void refetch(); reload(v => v + 1); if (!bm) void loadWorkspaces(user.id).catch(() => {}) }}><RotateCw size={15} /></button>
    </div>
    {section === 'members' ? <div className="sheet">
      {!visible.length && <small>{!members.length ? '请先开通第一位企业经理账号。' : '没有匹配成员'}</small>}
      {visible.map(m => <div className="ent-row" key={m.id}>
        <span className="avatar" data-i18n-skip>{initials(m.name)}</span>
        <div className="ent-grow" data-i18n-skip>
          <b>{m.name}</b> <span className="ent-role">{roleTitles[m.role]}{m.removed ? ' · 已移除' : m.disabled ? ' · 已停用' : ''}</span>
          <small>{m.email}{m.lead_id && ' · 上级 ' + name(m.lead_id)}</small>
        </div>
        {m.balance != null && <span className="ent-credits">{formatCredits(m.balance)} 积分</span>}
        <div className="row wrap">
          {!bm && <button className="action" onClick={() => view('spaces', m.id)}>查看空间</button>}
          {!m.removed && (bm || m.role !== 'manager') && <>
            {!bm && !m.disabled && <button className="action" onClick={() => edit({ action: 'transfer', member: m })}>划拨积分</button>}
            <button className="action" onClick={() => edit({ action: 'role', member: m })}>调整角色</button>
            <button className="ent-remove" onClick={() => edit({ action: 'remove', member: m })}>移除</button>
          </>}
        </div>
      </div>)}
    </div> : section === 'spaces' ? <div className="sheet">
      {!spaces.length && <small>没有匹配的工作空间</small>}
      {spaces.map(s => <div className="ent-row" key={s.id}>
        <Layers size={17} /><div className="ent-grow" data-i18n-skip><b>{s.name}</b>
          <small>{s.id === data.shared_team_id ? '全员协作' : name(s.owner_id)}</small></div>
        <button className="action" onClick={() => open(s.id!, '/projects')}>画布项目</button>
        <button className="action" onClick={() => open(s.id!, '/works')}>全部工作<ArrowUpRight size={15} /></button>
      </div>)}
    </div> : <Activity company={data.id} key={[section, who, q, refresh].join('/')} kind={section} who={who} q={q} name={name} open={open} />}
    {operation && <AccountDialog company={data} bm={bm} path={path} operation={operation} close={() => edit(undefined)} saved={() => {
      edit(undefined)
      void refetch()
      if (!bm) {
        void loadWorkspaces(user.id).catch(() => {})
        void useBillingStore.getState().loadSummary().catch(() => {})
      }
    }} />}
  </div>
}

function Activity({ company, kind, who, q, name, open }: {
  company: string
  kind: string; who: string; q: string; name: (id: string) => string; open: (team: string, path: string) => void
}) {
  const [page, change] = useState(1)
  const [results, showResults] = useState<Entry>()
  const params = new URLSearchParams({ enterprise: company, kind, user: who, q, page: String(page) })
  const { data, error, refetch } = useDirectory<Page<Entry>>('/enterprise/activity?' + params, true)
  if (error) return <button className="action" onClick={() => refetch()}>读取失败，重试</button>
  if (!data) return <small>正在加载…</small>
  return <>
    <div className="sheet">
      {!data.items.length && <small>暂无匹配记录</small>}
      {data.items.map(row => {
        const work = kind === 'works' ? row.id : row.work_id
        const project = kind === 'projects' ? row.id : row.project_id
        return <div className="ent-row" key={row.id}>
          <div className="ent-grow" data-i18n-skip><b>{row.title || '未命名'}</b><small>{name(row.user_id)} · {recordTime(row.updated_at)}</small></div>
          <span className="tag">{kind === 'projects' && row.status === 'active' ? '画布' : states[row.status] ?? row.status}</span>
          {kind === 'runs' && !work && <button className="action" onClick={() => showResults(row)}>查看结果</button>}
          {row.team_id && row.status === 'trash' && <button className="action" onClick={() => open(row.team_id!, '/trash')}>进入回收站</button>}
          {row.team_id && row.status !== 'trash' && (work || project) &&
            <button className="action" onClick={() => open(row.team_id!, work ? '/works/' + work : '/projects/' + project + '/workflow')}>
              {work ? '查看与批注' : '打开画布'}<ArrowUpRight size={15} />
            </button>}
        </div>
      })}
    </div>
    <Pager page={page} more={data.more} change={change} />
    {results && <RunResults row={results} close={() => showResults(undefined)} />}
  </>
}

type RunItem = { index: number; status: string; outputs: { kind: string; text?: string; url?: string }[] }

function RunResults({ row, close }: { row: Entry; close: () => void }) {
  const [page, change] = useState(1)
  const { data, error } = useDirectory<Page<RunItem>>('/enterprise/runs/' + row.id + '/results?page=' + page, true)
  return <Dialog open onOpenChange={open => { if (!open) close() }}>
    <DialogContent className="max-h-[85dvh] max-w-2xl overflow-auto" aria-describedby={undefined}>
      <DialogTitle>{row.title || '生成结果'}</DialogTitle>
      {error ? <p>{error.message}</p> : !data ? <small>正在读取…</small> : <div className="cape">
        {!data.items.length && <small>暂无生成结果</small>}
        {data.items.map(item => <div key={item.index} className="mb-4 grid gap-2">
          <small>第 {item.index + 1} 项 · {states[item.status] ?? item.status}</small>
          {!item.outputs.length && <small>暂无可预览结果</small>}
          {item.outputs.map((out, i) => <div key={i}>
            {out.text && <p className="whitespace-pre-wrap break-words">{out.text}</p>}
            {out.url && (out.kind === 'video' ? <video className="max-h-80" controls src={out.url} /> : out.kind === 'audio'
              ? <audio controls src={out.url} /> : <img className="max-h-80 object-contain" src={out.url} alt="生成结果" />)}
          </div>)}
        </div>)}
        <Pager page={page} more={data.more} change={change} />
      </div>}
    </DialogContent>
  </Dialog>
}

function AccountDialog({ company, bm, path, operation, close, saved }: {
  company: Company; bm: boolean; path: string; operation: Operation; close: () => void; saved: () => void
}) {
  const { action, member } = operation
  const [role, setRole] = useState<EnterpriseRole>(member?.role || (bm ? 'manager' : 'employee'))
  const [busy, wait] = useState(false)
  const [error, warn] = useState('')
  const [receipt] = useState(newKey)
  const leads = company.members.filter(m => m.id !== member?.id && !m.removed && !m.disabled && (m.role === 'manager' || role === 'employee' && m.role === 'supervisor'))
  return <Dialog open onOpenChange={open => { if (!open && !busy) close() }}>
    <DialogContent className="max-h-[90dvh] max-w-md overflow-auto" aria-describedby={undefined}>
      <DialogTitle>{operations[action]}{member && ' · ' + member.name}</DialogTitle>
      <div className="cape">
        <form className="ent-form" onSubmit={async e => {
          e.preventDefault()
          if (busy) return
          wait(true)
          warn('')
          const fields = Object.fromEntries(new FormData(e.currentTarget))
          try {
            await http.post(path, {
              ...fields, action, role, user_id: member?.id, lead_id: fields.lead_id || undefined,
              amount: Number(fields.amount || 0), receipt,
            }, { inlineErrors: true })
            toast.success(operations[action] + '成功')
            saved()
          } catch (e) {
            warn((e as Error).message)
          } finally { wait(false) }
        }}>
          {action === 'rename' && <label className="field">企业名称<input required name="name" maxLength={80} defaultValue={company.name} /></label>}
          {action === 'create' && <>
            <label className="field">姓名<input required name="name" maxLength={80} /></label>
            <label className="field">工作邮箱<input required type="email" autoComplete="off" name="email" maxLength={190} placeholder="使用未注册的邮箱" /></label>
            <label className="field">初始密码<input required type="password" autoComplete="new-password" name="password" minLength={8} maxLength={72} placeholder="至少 8 位" /></label>
          </>}
          {action === 'bind' && <>
            <label className="field">已注册邮箱<input required type="email" name="email" autoComplete="off" maxLength={190} /></label>
            <small>保留原账号、密码和积分。加入前的记录默认私有，单独确认归属企业的资料除外。仅经理可同时管理多家企业。</small>
          </>}
          {(action === 'role' || action === 'create' || action === 'bind') && <>
            <label className="field">企业角色<select value={role} onChange={e => setRole(e.target.value as EnterpriseRole)}>
              {bm && <option value="manager">经理</option>}
              {company.shared_team_id && <><option value="supervisor">主管</option><option value="employee">员工</option></>}
            </select></label>
            {role !== 'manager' && <label className="field">直属上级<select key={role} name="lead_id" defaultValue={member?.lead_id || ''}>
              <option value="">暂不指定</option>
              {leads.map(m => <option key={m.id} value={m.id}>{m.name} · {roleTitles[m.role]}</option>)}
            </select></label>}
            {role === 'supervisor' && action !== 'role' && <label className="field">团队名称<input name="team_name" maxLength={40} placeholder="填写后建立团队空间，主管可邀请员工" /></label>}
            <small>{role === 'manager' ? '经理可管理共享空间、团队和下属空间，开通账号并划拨本人积分。经理之间的个人空间互不可见。' :
              '直属上级可在全员协作空间派单、跟进和审核。企业经理可以查看该账号的所有工作空间。'}</small>
          </>}
          {action === 'transfer' && <>
            <small>{member?.email} · 当前余额 {formatCredits(member?.balance)} 积分</small>
            <label className="field">划拨积分<input type="number" name="amount" required min={1} step={1} max={Math.min(company.available ?? 0, 999999)} /></label>
            <small>从你的可用积分中扣除。当前可用 {formatCredits(company.available)} 积分，已扣除预留。</small>
          </>}
          {action === 'remove' && <p>移除后立即失去本企业权限。若没有其他企业身份，账号将停用。原有工作、项目与积分记录会保留。此操作不可撤销。</p>}
          {error && <p className="ent-remove" role="alert">{error}</p>}
          <div className="row justify-end">
            <button type="button" className="action" disabled={busy} onClick={close}>取消</button>
            <button className={'action ' + (action === 'remove' ? 'ent-remove' : 'primary')} disabled={busy}>确认{operations[action]}</button>
          </div>
        </form>
      </div>
    </DialogContent>
  </Dialog>
}
