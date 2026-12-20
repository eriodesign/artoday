import { useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { Copy, UserPlus } from 'lucide-react'
import { useAuthStore } from '@/stores/auth'
import { loadWorkspaces, switchWorkspace } from '@/stores/workspacePrefs'
import http from '@/lib/http'
import { toast } from '@/lib/toast'

const endpoint = '/enterprise/invitations'
type Directory = { groups: { id: string; name: string }[]; pending: { id: string; email: string; team: string }[] }
type Preview = { name: string; team: string; supervisor: string }

export function EmployeeInvites() {
  const uid = useAuthStore(s => s.user?.id)
  const { data, refetch, isError } = useQuery({
    queryKey: ['employee-invitations', uid], queryFn: () => http.get<Directory, Directory>(endpoint),
  })
  const [url, show] = useState('')
  const [busy, wait] = useState(false)
  const [error, warn] = useState('')
  const invite = async (fields: Record<string, unknown>) => {
    if (busy) return
    wait(true)
    show('')
    warn('')
    try {
      const result = await http.post<{ token?: string }, { token?: string }>(endpoint, fields, { inlineErrors: true })
      if (result.token) show(location.origin + '/join#' + result.token)
      else toast.success('邀请已撤回')
      await refetch()
    } catch (e) { warn((e as Error).message) } finally { wait(false) }
  }
  return <div className="sheet col">
    <h2>邀请员工</h2>
    <small>将一次性链接私发给本人。员工须用指定邮箱登录或注册并确认加入，随后自动加入你的团队并向你汇报。链接 7 天有效，重新生成会替换旧链接。</small>
    {isError ? <button className="action" onClick={() => refetch()}>重新读取团队</button>
      : !data ? <small>正在读取团队…</small> : !data.groups.length ? <small>请联系经理，在全员协作空间将你设为对应小组的主管。</small>
        : <form className="row wrap" onSubmit={e => {
          e.preventDefault()
          void invite({ action: 'invite', ...Object.fromEntries(new FormData(e.currentTarget)) })
        }}>
          <label className="field"><select name="group_id" aria-label="选择团队">{data.groups.map(g => <option key={g.id} value={g.id}>{g.name}</option>)}</select></label>
          <label className="field min-w-0 flex-1"><input required name="email" type="email" maxLength={190} aria-label="员工邮箱" placeholder="员工邮箱" /></label>
          <button className="action primary" disabled={busy}><UserPlus size={16} />生成邀请链接</button>
        </form>}
    {url && <div className="row wrap">
      <label className="field min-w-0 flex-1"><input aria-label="专属邀请链接" value={url} readOnly onFocus={e => e.target.select()} /></label>
      <button className="action" onClick={async () => {
        try { await navigator.clipboard.writeText(url); toast.success('已复制邀请链接') } catch { toast.error('请手动复制链接') }
      }}><Copy size={16} />复制链接</button>
    </div>}
    {error && <p role="alert">{error}</p>}
    {data?.pending.map(row => <div key={row.id} className="between wrap">
      <span className="break-all" data-i18n-skip>{row.team} · {row.email}</span>
      <button className="action" disabled={busy} onClick={() => invite({ action: 'revoke', id: row.id })}>撤回邀请</button>
    </div>)}
  </div>
}

// Keep the one-time token out of HTTP URLs, referrers and the sign-in redirect.
const pendingKey = 'artoday.pendingEnterpriseInvite'
export default function EnterpriseInvite() {
  const [token] = useState(() => location.hash.slice(1) || sessionStorage.getItem(pendingKey) || '')
  const user = useAuthStore(s => s.user)
  const navigate = useNavigate()
  const [preview, setPreview] = useState<Preview>()
  const [error, warn] = useState('')
  const [busy, wait] = useState(false)
  useEffect(() => {
    if (!token) return
    sessionStorage.setItem(pendingKey, token)
    if (!user) { navigate('/login?next=%2Fjoin', { replace: true }); return }
    if (location.hash) navigate('/join', { replace: true })
    let live = true
    http.post<Preview, Preview>(endpoint, { action: 'preview', token }, { inlineErrors: true })
      .then(data => { if (live) setPreview(data) })
      .catch(e => { if (live) warn(e.message) })
    return () => { live = false }
  }, [token, user?.id, navigate])
  const accept = async () => {
    if (!user || busy) return
    wait(true)
    try {
      await http.post(endpoint, { action: 'accept', token }, { inlineErrors: true })
      sessionStorage.removeItem(pendingKey)
      await useAuthStore.getState().loadMe()
      const home = useAuthStore.getState().user?.home_workspace_id
      if (home) switchWorkspace(navigate, user.id, { id: home, name: '', description: '', collaboration: true }, '已加入团队', '/workspace')
      else navigate('/', { replace: true })
      await loadWorkspaces(user.id)
    } catch (e) { warn((e as Error).message) } finally { wait(false) }
  }
  return <div className="cape"><div className="page"><div className="sheet col mx-auto max-w-lg">
    <h1>加入企业团队</h1>
    {error || !token ? <p role="alert">{error || '请使用主管发来的完整邀请链接。'}</p>
      : preview ? <>
        <h2 data-i18n-skip>{preview.name} · {preview.team}</h2>
        <p data-i18n-skip>{user?.email} · 直属主管 {preview.supervisor}</p>
        <p>确认后将以员工身份加入。企业经理可查看企业工作、画布、任务，以及加入后新增的素材、模特生成视图和提示词。账户余额和原有个人项目保留，入企前的个人记录不会自动共享。</p>
        <button className="action primary" disabled={busy} onClick={accept}>确认加入</button>
      </> : <small>正在核对邀请…</small>}
    <Link to="/" onClick={() => sessionStorage.removeItem(pendingKey)}>返回首页</Link>
  </div></div></div>
}
