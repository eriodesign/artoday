import { recordTime } from '@/stores/workspacePrefs'
import { OP_BY_TOOL } from '@/lib/opNodes'
import { wholeCredits } from '@/lib/credits'
import { EnterpriseAdmin } from './Enterprise'
import { roleTitles, type EnterpriseRole } from '@/api/auth'
import { CreditPricing } from './CreditPricing'
import { DraftInput } from '@/components/ui/DraftField'
import { MediaRoutes } from './MediaRoutes'
import { lazy, useEffect, useState, type ReactNode } from 'react'
import { Link, Navigate, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import {
  ArrowLeftRight,
  Blocks,
  Building2,
  Calculator,
  Download,
  Flame,
  House,
  Layers,
  ListChecks,
  Receipt,
  RotateCw,
  Search,
  Settings,
  ShieldCheck,
  Sparkles,
  Users,
  Workflow,
  Zap,
  type LucideIcon,
} from 'lucide-react'
import { TrailLogo, TrailTitle } from '@/components/market/Trail'
import type { Topup } from '@/api/billing'
import { useAuthStore } from '@/stores/auth'
import { useEngineStore } from '@/stores/engine'
import { formatCredits as fmt } from '@/components/CreditsButton'
import { ModelIcon } from '@/components/studio/ModelIcon'
import { useConfirm } from '@/components/ui/confirm'
import { modelNameForCode, normalizeModels, type EngineModel } from '@/lib/models'
import { toast } from '@/lib/toast'
import http from '@/lib/http'
import { ModelSettings } from './ModelSettings'
import { PlatformEngine } from './PlatformEngine'
import { Setting } from './Preferences'

const Nodes = lazy(() => import('./AdminNodeDefinitionsView'))
const Skills = lazy(() => import('./SkillsView'))
const Community = lazy(() => import('./CommunityView'))
const sections: [string, [string, string, LucideIcon][]][] = [
  [
    '运营',
    [
      ['overview', '运营总览', House],
      ['users', '用户管理', Users],
      ['enterprises', '企业管理', Building2],
      ['credits', '充值与调账', Zap],
      ['ledger', '账单流水', Receipt],
      ['plans', '套餐管理', Layers],
      ['pricing', '积分定价', Calculator],
      ['community', '爆款社区', Flame],
    ],
  ],
  [
    '创作配置',
    [
      ['models', '模型与价格', Blocks],
      ['media-tools', '媒体工具', Sparkles],
      ['defaults', '模型与节点默认值', Settings],
      ['engine', '上游引擎', ArrowLeftRight],
      ['nodes', '节点定义管理', Workflow],
      ['skills', '系统 Skill', Sparkles],
    ],
  ],
  ['系统', [['audit', '操作记录', ListChecks]]],
]
type Page<T> = { items: T[]; more: boolean }
type Account = {
  enterprise?: string
  enterprise_role?: EnterpriseRole
  removed?: boolean
  id: string
  name: string
  email: string
  plan: string
  disabled: boolean
  balance: number
  reserved: number
}
type Plan = { id: string; name: string; price: number; credits: number; active: boolean }
type Entry = {
  id: string
  email: string
  time: string
  reason: string
  delta: number
  balance: number
  label: string
  ref: string
  credits: number
}
type Audit = {
  id: string
  actor: string
  action: string
  target: string
  detail: string
  receipt: string
  time: string
}
type Overview = {
  users: number
  blocked: number
  negative: number
  reserved: number
  added: number
  used: number
  rate: number
  base: number
  mode: string
}
type ModelCall = { tool: string; field: string; role: string; model: string; source: string; unavailable?: boolean }
type Catalog = { defaults?: ModelCall[]; factors: Record<string,number>; items: EngineModel[]; rate: number; blocked: Record<string, boolean>; host: string; shared: boolean }
const modes: Record<string, string> = { track: '记账模式', off: '未记账', enforce: '余额校验' }

const money = (n: number) => '¥' + (n / 100).toFixed(2)
const time = (t: string) => recordTime(t, undefined, true)

function useData<T>(path: string) {
  const [rev, reload] = useState(0)
  const [result, set] = useState<{ path: string; data?: T; error?: boolean }>()
  useEffect(() => {
    let valid = true
    const timer = setTimeout(
      () => {
        http
          .get<T, T>('/bm/' + path)
          .then((data) => {
            if (valid) set({ path, data })
          })
          .catch(() => {
            if (valid) set({ path, error: true })
          })
      },
      0,
    )
    return () => {
      valid = false
      clearTimeout(timer)
    }
  }, [path, rev])
  const refresh = () => {
    set(undefined)
    reload((v) => v + 1)
  }
  const current = result?.path === path ? result : undefined
  return {
    data: current?.data,
    refresh,
    status: current?.error ? (
      <div className="sheet between">
        无法读取数据
        <button className="action" onClick={refresh}>
          重试
        </button>
      </div>
    ) : !current ? (
      <small aria-busy="true" role="status">正在读取…</small>
    ) : null,
  }
}
function useQuery() {
  const [params, set] = useSearchParams()
  const page = Number(params.get('page')) || 1
  const update = (key: string, value: string) => {
    const next = new URLSearchParams(params)
    if (key !== 'page') next.delete('page')
    if (value) next.set(key, value)
    else next.delete(key)
    set(next, { replace: true })
  }
  const pages = (more = false) =>
    page > 1 || more ? (
      <div className="between">
        <button className="action" disabled={page <= 1} onClick={() => update('page', String(page - 1))}>
          上一页
        </button>
        <small>第 {page} 页</small>
        <button className="action" disabled={!more} onClick={() => update('page', String(page + 1))}>
          下一页
        </button>
      </div>
    ) : null
  return { params, update, pages }
}
function SearchField({
  value,
  onChange,
  hint = '邮箱或昵称',
}: {
  value: string
  onChange: (v: string) => void
  hint?: string
}) {
  return (
    <label className="row search">
      <Search size={16} />
      <DraftInput delay={260}
        type="search"
        aria-label={'搜索' + hint}
        value={value}
        placeholder={'搜索' + hint}
        onCommit={onChange}
      />
    </label>
  )
}
function Filter({ options }: { options: Record<string, string> }) {
  const { params, update } = useQuery()
  return (
    <div className="between">
      <SearchField value={params.get('q') || ''} onChange={(v) => update('q', v)} />
      <div className="field">
        <select aria-label="筛选" value={params.get('filter') || ''} onChange={(e) => update('filter', e.target.value)}>
          {Object.entries(options).map(([k, v]) => (
            <option value={k} key={k}>
              {v}
            </option>
          ))}
        </select>
      </div>
    </div>
  )
}
function Table({ columns, children, empty }: { columns: string; children: ReactNode; empty: boolean }) {
  return empty ? (
    <div className="sheet">
      <small>暂无匹配记录</small>
    </div>
  ) : (
    <div className="table">
      <table>
        <thead>
          <tr>
            {columns.split(' ').map((c) => (
              <th key={c}>{c}</th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  )
}

function Dashboard() {
  const { data: d, status } = useData<Overview>('overview')
  return (
    <>
      <TrailTitle title="运营总览" sub="全平台账户与积分动态">
        <Link to="/bm/credits" className="action primary">
          <Zap size={16} />
          充值与调账
        </Link>
      </TrailTitle>
      <div className="col">
        {status}
        {d && (
          <>
            <div className="bm-stats">
              {[
                ['用户数', fmt(d.users), '已停用 ' + d.blocked, 'users'],
                ['本月充值', fmt(d.added), '积分', 'credits'],
                ['本月消耗', fmt(d.used), '积分', 'ledger?filter=settle'],
                ['预留中', fmt(d.reserved), '积分', 'ledger?filter=reserve'],
              ].map(([label, value, note, to]) => (
                <Link key={to} to={'/bm/' + to} className="sheet">
                  <small>{label}</small>
                  <div className="stat">{value}</div>
                  <small>{note}</small>
                </Link>
              ))}
            </div>
            <div className="sheet">
              <div className="between">
                <h2>积分规则</h2>
                <span className="tag">{modes[d.mode]}</span>
              </div>
              <Setting label="模型费用换算" sub="每个计费步骤的预留与结算均向上取整">
                <Link className="action" to="/bm/pricing">默认 {d.base} 倍 · 每美元采购成本 {fmt(d.base * d.rate)} 积分</Link>
              </Setting>
              <Setting label="负余额账户" sub={d.mode === 'track' ? '记账模式允许超额使用' : '可在用户管理查看明细'}>
                <Link to="/bm/users?filter=negative">{d.negative} 个账户 →</Link>
              </Setting>
            </div>
          </>
        )}
        <div className="between">
          <h2>最近流水</h2>
          <Link to="/bm/ledger">查看全部 →</Link>
        </div>
        <Ledger mode="summary" />
      </div>
    </>
  )
}
function UsersPanel() {
  const { params, pages } = useQuery()
  const { data, status, refresh } = useData<Page<Account>>('users?' + params)
  const plans = useData<Page<Plan>>('plans')
  const [ask, dialog] = useConfirm()
  const [busy, setBusy] = useState(false)
  const update = async (u: Account, plan?: Plan) => {
    const verb = u.disabled ? '启用' : '停用'
    if (
      busy ||
      !(await ask({
        title: plan ? '调整套餐' : verb + '账户',
        description: plan
          ? u.email + ' 将改为「' + plan.name + '」，不自动发放积分。'
          : u.email + (u.disabled ? ' 将恢复使用权限。' : ' 的登录和接口访问将被停用，已提交任务会继续执行。'),
        confirm: '确认' + (plan ? '调整' : verb),
      }))
    )
      return
    setBusy(true)
    try {
      await http.put('/bm/users/' + u.id, plan ? { plan_id: plan.id } : { disabled: !u.disabled })
      refresh()
      toast.success('已更新账户')
    } catch {
      toast.error('账户更新失败')
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <TrailTitle title="用户管理" sub="查看可用积分、管理账户状态和套餐。" />
      <div className="col">
        <Filter options={{ '': '全部账户', active: '正常', disabled: '已停用', negative: '负余额' }} />
        {status}
        {data && (
          <Table columns="用户 套餐 可用积分 预留 状态 操作" empty={!data.items.length}>
            {data.items.map((u) => (
              <tr key={u.id}>
                <td>
                  <b>{u.name || u.email}</b>
                  <small style={{ display: 'block' }}>{u.email}</small>
                  <small>{u.enterprise_role ? (u.enterprise || '原协作空间') + ' · ' + roleTitles[u.enterprise_role] + (u.removed ? ' · 已移除' : '') : '个人账号'}</small>
                </td>
                <td>
                  <div className="field">
                    <select
                      aria-label={u.email + ' 套餐'}
                      value=""
                      disabled={busy || !plans.data}
                      onChange={(e) => {
                        const plan = plans.data?.items.find((p) => p.id === e.target.value)
                        if (plan) void update(u, plan)
                      }}
                    >
                      <option disabled value="">
                        {u.plan}
                      </option>
                      {plans.data?.items
                        .filter((p) => p.active)
                        .map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name}
                          </option>
                        ))}
                    </select>
                  </div>
                </td>
                <td className={u.balance < u.reserved ? 'text-hot' : ''}>{fmt(u.balance - u.reserved)}</td>
                <td>{fmt(u.reserved)}</td>
                <td>
                  <span className={'tag ' + (u.disabled ? 'warn' : 'ok')}>{u.disabled ? '已停用' : '正常'}</span>
                </td>
                <td>
                  <div className="row">
                    <Link className="action" to={'/bm/credits?user=' + u.id}>
                      调账
                    </Link>
                    <Link className="action" to={'/bm/ledger?user=' + u.id}>
                      账单
                    </Link>
                    <button disabled={busy} className="action" onClick={() => update(u)}>
                      {u.disabled ? '启用' : '停用'}
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </Table>
        )}
        {pages(data?.more)}
      </div>
      {dialog}
    </>
  )
}
const ops: Record<string, string> = { topup: '人工充值', add: '补发积分', subtract: '扣减积分' }
function PendingTopups({ onCredited }: { onCredited: () => void }) {
  const { data, status, refresh } = useData<Page<Topup>>('topups')
  const [selected, setSelected] = useState('')
  const [receipt, setReceipt] = useState('')
  const [busy, setBusy] = useState(false)
  const [ask, dialog] = useConfirm()
  async function review(item: Topup, reject: boolean) {
    if (
      busy ||
      !(await ask({
        title: reject ? '驳回充值申请？' : '确认已收到 ' + money(item.price) + '？',
        description:
          item.email +
          ' · ' +
          item.plan +
          ' · ' +
          fmt(item.credits) +
          ' 积分 · ' +
          (reject ? '本次不入账' : '收款单号 ' + receipt),
        confirm: reject ? '确认驳回' : '确认到账并入账',
      }))
    )
      return
    setBusy(true)
    try {
      if (reject) await http.delete('/bm/topups/' + item.id)
      else
        await http.post('/bm/credits', {
          order_id: item.id,
          user_id: item.user,
          amount: item.credits,
          kind: 'topup',
          receipt: receipt.trim(),
          note: item.plan + ' · ' + money(item.price),
        })
      toast.success(reject ? '已驳回' : '已入账')
      setSelected('')
      setReceipt('')
      if (!reject) onCredited()
    } catch (e) {
      const msg = (e as Error).message
      toast.error(
        msg === 'duplicate_receipt'
          ? '业务单号已入账，请核实流水'
          : msg === 'request_closed'
            ? '申请已经关闭'
            : '请按单号核对流水',
      )
    } finally {
      setBusy(false)
      refresh()
    }
  }
  if (!data) return status
  if (!data.items.length) return null
  return (
    <div className="sheet">
      <h2>待核实充值</h2>
      {data.items.map((o) => (
        <div key={o.id}>
          <Setting
            label={o.email}
            sub={[o.plan, money(o.price), fmt(o.credits) + ' 积分', time(o.time), o.id].join(' · ')}
          >
            <div className="row">
              <button className="action" disabled={busy} onClick={() => review(o, true)}>
                驳回
              </button>
              <button
                className="action"
                disabled={busy}
                onClick={() => {
                  setSelected(selected === o.id ? '' : o.id)
                  setReceipt('')
                }}
              >
                {selected === o.id ? '收起' : '核实收款'}
              </button>
            </div>
          </Setting>
          {selected === o.id && (
            <form
              className="between"
              onSubmit={(e) => {
                e.preventDefault()
                void review(o, false)
              }}
            >
              <label className="field">
                收款业务单号
                <input
                  required
                  pattern="[a-zA-Z0-9_\-]{6,64}"
                  value={receipt}
                  onChange={(e) => setReceipt(e.target.value)}
                  placeholder="6–64 位实际收款单号"
                />
              </label>
              <button className="action primary" disabled={busy || !receipt}>
                已核实收款
              </button>
            </form>
          )}
        </div>
      ))}
      {data.more && <small>按申请先后显示最早 25 条，处理后自动补入下一条。</small>}
      {dialog}
    </div>
  )
}
function Credits() {
  const { params, update } = useQuery()
  const user = params.get('user') || ''
  const [q, setQ] = useState('')
  const { data, status, refresh } = useData<Page<Account>>(
    'users?' + (user ? 'user=' + user : 'q=' + encodeURIComponent(q)),
  )
  const target = data?.items.find((u) => u.id === user)
  const available = target ? target.balance - target.reserved : 0
  const [kind, setKind] = useState('topup')
  const [amount, setAmount] = useState('')
  const [receipt, setReceipt] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [ask, dialog] = useConfirm()
  const [rev, setRev] = useState(0)
  const after = available + (kind === 'subtract' ? -1 : 1) * Number(amount)
  async function submit() {
    if (
      !target ||
      busy ||
      !receipt.trim() ||
      !note.trim() ||
      !(Number(amount) > 0) || !Number.isInteger(Number(amount)) ||
      !(await ask({
        title: ops[kind] + ' ' + fmt(Number(amount)) + ' 积分',
        description: target.email + '　可用积分 ' + fmt(available) + ' → ' + fmt(after) + '　单号 ' + receipt,
        confirm: '确认入账',
      }))
    )
      return
    setBusy(true)
    try {
      await http.post('/bm/credits', {
        user_id: user,
        kind,
        amount: Number(amount),
        receipt: receipt.trim(),
        note: note.trim(),
      })
      setReceipt('')
      setNote('')
      setAmount('')
      refresh()
      setRev((v) => v + 1)
      toast.success('已入账')
    } catch (e) {
      const code = (e as Error).message
      toast.error(
        code === 'duplicate_receipt'
          ? '单号已入账，请核对记录，勿重复发放'
          : code === 'insufficient_credits'
            ? '可用积分不足'
            : '请先按单号核对流水，再决定是否重试',
      )
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <TrailTitle title="充值与调账" sub="仅登记已确认的人工充值或积分调整。" />
      <div className="col">
        <PendingTopups
          onCredited={() => {
            refresh()
            setRev((v) => v + 1)
          }}
        />
        <form
          className="sheet col"
          onSubmit={(e) => {
            e.preventDefault()
            void submit()
          }}
        >
          {!user && <SearchField value={q} onChange={setQ} />}
          {status}
          <div className="two">
            <label className="field">
              用户
              <select required value={user} onChange={(e) => update('user', e.target.value)}>
                <option value="">{user ? '切换用户' : '请选择用户'}</option>
                {data?.items.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.email}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              操作
              <select value={kind} onChange={(e) => setKind(e.target.value)}>
                {Object.entries(ops).map(([k, v]) => (
                  <option value={k} key={k}>
                    {v}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <Setting label="可用积分" sub={'预留 ' + fmt(target?.reserved)}>
            {target ? fmt(available) : '—'}
          </Setting>
          <div className="two">
            <label className="field">
              积分数量
              <input
                type="number"
                min="1"
                step="1"
                max="10000000"
                required
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                onBlur={() => amount && setAmount(String(wholeCredits(Number(amount))))}
              />
            </label>
            <label className="field">
              业务单号
              <input
                required
                pattern="[a-zA-Z0-9_\-]{6,64}"
                placeholder="6–64 位字母、数字、下划线或短横线"
                value={receipt}
                onChange={(e) => setReceipt(e.target.value)}
              />
            </label>
          </div>
          <label className="field">
            备注
            <input
              required
              maxLength={140}
              placeholder="收款方式或调整原因"
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          </label>
          <div className="between">
            <div>
              <b>调整后可用积分</b>　{target ? fmt(after) : '—'}
            </div>
            <button
              className="action primary"
              disabled={!target || busy || !note.trim() || (kind === 'subtract' && after < 0)}
            >
              核对并确认
            </button>
          </div>
        </form>
        <h2>充值与调账记录</h2>
        <Ledger key={rev} mode="manual" />
      </div>
      {dialog}
    </>
  )
}
const reasons: Record<string, string> = {
  settle: '结算',
  reserve: '预留',
  refund: '释放',
  topup: '充值',
  grant: '发放',
  transfer_in: '企业划入',
  transfer_out: '企业划出',
  adjust: '调整',
  usage: '用量',
}
function Ledger({ mode = 'all' }: { mode?: 'summary' | 'manual' | 'all' }) {
  const { params, pages, update } = useQuery()
  const query = mode === 'summary' ? new URLSearchParams() : new URLSearchParams(params)
  if (mode === 'manual') query.set('filter', 'manual')
  const { data, status } = useData<Page<Entry>>('ledger?' + query)
  const list = data?.items.slice(0, mode === 'summary' ? 6 : 25) ?? []
  const display = (v: Entry) => [
    time(v.time),
    v.email,
    reasons[v.reason] || v.reason,
    fmt(v.credits),
    fmt(v.delta),
    fmt(v.balance),
    v.label,
    v.ref,
  ]
  const titles = '时间 账号 类型 流水积分 余额变动 余额 说明 关联单号'
  function download() {
    const csv = [titles.split(' '), ...list.map(display)]
      .map((row) =>
        row
          .map((v) => '"' + (/^[\s=+@-]/.test(v) && !/^[-+]?[\d,.]+$/.test(v) ? "'" : '') + v.replaceAll('"', '""') + '"')
          .join(','),
      )
      .join('\r\n')
    const a = document.createElement('a')
    a.href = URL.createObjectURL(new Blob(['\ufeff', csv], { type: 'text/csv;charset=utf-8' }))
    a.download = '账单流水.csv'
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 1000)
  }
  const content = (
    <>
      {status}
      {data && (
        <Table columns={titles} empty={!list.length}>
          {list.map((v) => (
            <tr key={v.id}>
              {display(v).map((cell, i) => (
                <td key={i}>{i === 2 ? <span className="tag">{cell}</span> : cell || '—'}</td>
              ))}
            </tr>
          ))}
        </Table>
      )}
      {mode !== 'summary' && pages(data?.more)}
    </>
  )
  if (mode !== 'all') return content
  return (
    <>
      <TrailTitle title="账单流水" sub="预留与释放只影响可用积分，余额变动以结算为准。">
        <button className="action" disabled={!list.length} onClick={download}>
          <Download size={16} />
          导出本页
        </button>
      </TrailTitle>
      <div className="col">
        {params.has('user') && (
          <button className="pill" onClick={() => update('user', '')}>
            仅当前账户 · 清除筛选 ×
          </button>
        )}
        <Filter options={{ '': '全部类型', ...reasons, manual: '充值与调账' }} />
        {content}
      </div>
    </>
  )
}
function AuditPanel() {
  const { params, pages } = useQuery()
  const { data, status } = useData<Page<Audit>>('audit?' + params)
  return (
    <>
      <TrailTitle title="操作记录" sub="记录管理员、操作对象和变更时间。" />
      <div className="col">
        {status}
        {data && (
          <Table columns="时间 管理员 操作 目标 说明 业务单号" empty={!data.items.length}>
            {data.items.map((a) => (
              <tr key={a.id}>
                <td>{time(a.time)}</td>
                <td>{a.actor}</td>
                <td>{a.action}</td>
                <td>{a.target}</td>
                <td>{a.detail}</td>
                <td>{a.receipt || '—'}</td>
              </tr>
            ))}
          </Table>
        )}
        {pages(data?.more)}
      </div>
    </>
  )
}
function Plans() {
  const { params, pages } = useQuery()
  const { data, status, refresh } = useData<Page<Plan>>('plans?' + params)
  const [edit, setEdit] = useState<Plan>()
  const [busy, setBusy] = useState(false)
  const [ask, dialog] = useConfirm()
  async function save() {
    if (
      !edit ||
      busy ||
      !(await ask({
        title: '保存套餐设置',
        description:
          edit.name +
          ' · ' +
          money(edit.price) +
          ' / 月 · ' +
          edit.credits +
          ' 积分 · ' +
          (edit.active ? '上架' : '下架'),
        confirm: '确认保存',
      }))
    )
      return
    setBusy(true)
    try {
      await http.put('/bm/plans/' + edit.id, edit)
      setEdit(undefined)
      refresh()
      toast.success('套餐已更新')
    } catch {
      toast.error('无法保存套餐')
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <TrailTitle title="套餐管理" sub="维护套餐展示价格、每月积分和上下架状态。" />
      <div className="col">
        {status}
        <div className="sheet">
          {data?.items.map((p) =>
            edit?.id === p.id ? (
              <form
                key={p.id}
                className="col"
                onSubmit={(e) => {
                  e.preventDefault()
                  void save()
                }}
              >
                <label className="field">
                  名称
                  <input
                    required
                    maxLength={48}
                    value={edit.name}
                    onChange={(e) => setEdit({ ...edit, name: e.target.value })}
                  />
                </label>
                <div className="two">
                  <label className="field">
                    月价（元）
                    <input
                      required
                      min="0"
                      max="1000000"
                      step="0.01"
                      type="number"
                      defaultValue={edit.price / 100}
                      onChange={(e) => setEdit({ ...edit, price: Math.round(Number(e.target.value) * 100) })}
                    />
                  </label>
                  <label className="field">
                    每月积分
                    <input
                      required
                      min="0"
                      max="10000000"
                      type="number"
                      step="1"
                      defaultValue={edit.credits}
                      onChange={(e) => setEdit({ ...edit, credits: wholeCredits(Number(e.target.value)) })}
                      onBlur={(e) => { if (e.target.value) e.target.value = String(edit.credits) }}
                    />
                  </label>
                </div>
                <Setting label="上架">
                  <input
                    aria-label="上架"
                    type="checkbox"
                    className="switch"
                    checked={edit.active}
                    onChange={(e) => setEdit({ ...edit, active: e.target.checked })}
                  />
                </Setting>
                <div className="row">
                  <button type="button" className="action" onClick={() => setEdit(undefined)}>
                    取消
                  </button>
                  <button className="action primary" disabled={busy}>
                    保存更改
                  </button>
                </div>
              </form>
            ) : (
              <Setting key={p.id} label={p.name} sub={money(p.price) + ' / 月 · ' + fmt(p.credits) + ' 积分'}>
                <div className="row">
                  <span className="tag">{p.active ? '上架中' : '已下架'}</span>
                  <button className="action" disabled={!!edit} onClick={() => setEdit(p)}>
                    编辑
                  </button>
                </div>
              </Setting>
            ),
          )}
        </div>
        {pages(data?.more)}
      </div>
      {dialog}
    </>
  )
}
const roles: Record<string, string> = { agent: '对话与工具', image: '图像', video: '视频', audio: '音频', text: '文本', vision: '视觉' }
function rates(m: EngineModel): [string, number][] {
  const p = m.pricing
  if (p?.per_1k_chars) return [['每千字', p.per_1k_chars]]
  if (p?.per_second) return [['每秒', p.per_second]]
  if (p?.image || p?.second) {
    const rows: [string, number][] = Object.entries(p.image || p.second || {})
      .sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true }))
      .map(([k, v]) => [k + (p.image ? ' / 张' : ' / 秒'), v])
    if (p.ref) rows.push(['参考图 / 张', p.ref])
    return rows
  }
  if (p?.input || p?.output)
    return [
      ['输入 / 百万 Token', p.input || 0],
      ['输出 / 百万 Token', p.output || 0],
    ]
  if (p?.unit === 'request' && m.estimated_usd) return [['每次', m.estimated_usd]]
  return [['每次参考', m.estimated_usd || 0]]
}
const callSources: Record<string, string> = {
  platform: '平台默认', node: '节点指定', preferred: '引擎优选', engine: '引擎默认', dynamic: '动态选择',
}
function CallSummary({ catalog, query = '', role = '', embedded = false }: {
  catalog: Catalog; query?: string; role?: string; embedded?: boolean
}) {
  const calls = catalog.defaults ?? []
  const names: Record<string, string> = { agent: '设计助手', enhance_prompt: '提示词优化' }
  const options = normalizeModels(catalog.items)
  const groups = new Map<string, { call: ModelCall; model?: EngineModel; scenes: ReactNode[] }>()
  for (const item of calls) {
    if (role && item.role !== role) continue
    const model = catalog.items.find((entry) => entry.code === item.model)
    const title = OP_BY_TOOL[item.tool]?.title || names[item.tool] || item.tool
    const sub = item.field === 'qa_model' ? '质检与识别' : item.field === 'text_model'
      ? (item.role === 'vision' ? '有图策划' : '文本策划') : roles[item.role]
    const keywords = [title, sub, modelNameForCode(options, item.model)].join(' ')
    if (!keywords.toLowerCase().includes(query.trim().toLowerCase())) continue
    const key = JSON.stringify([item.model, item.source, !!item.unavailable])
    if (!groups.has(key)) groups.set(key, { call: item, model, scenes: [] })
    groups.get(key)!.scenes.push(
      <span key={item.tool + item.field + item.role}>{title}<small>{sub}</small></span>,
    )
  }
  const content = (
    <>
      <div className="br-note">应用沿用节点模型，手动指定和个人设置优先。<Link to="/bm/media-tools">配置媒体工具 →</Link></div>
      <div className="sheet br-groups">
        {!groups.size && <div className="br-group">暂无匹配场景</div>}
        {Array.from(groups, ([key, { call, model, scenes }]) => (
          <div className="br-group" key={key}>
            <div className="br-identity">
              <ModelIcon code={model?.id || call.model} size={22} />
              <div>
                <b>{modelNameForCode(options, call.model, '由引擎按请求选择')}</b>
              </div>
            </div>
            <div>
              <div className="row">
                <b className={call.unavailable ? 'danger' : ''}>{call.unavailable ? '不可用' : callSources[call.source] || call.source}</b>
                <small>{scenes.length} 个场景</small>
              </div>
              <div className="br-chips">{scenes}</div>
            </div>
          </div>
        ))}
      </div>
    </>
  )
  if (!embedded) return content
  return calls.length ? (
    <details className="sheet bm-call-summary">
      <summary>默认调用模型 <span className="tag">{calls.length} 个调用场景</span></summary>
      {content}
    </details>
  ) : null
}

function Models() {
  const [version, sync] = useState(0)
  const { data, status, refresh } = useData<Catalog>('models?refresh=' + (version ? '1' : '0') + '&v=' + version)
  const [calls, setCalls] = useState(false)
  const [q, setQ] = useState('')
  const [role, setRole] = useState('')
  const [busy, setBusy] = useState(false)
  const [ask, dialog] = useConfirm()
  const options = normalizeModels(data?.items ?? [])
  const nameOf = (m: EngineModel) => modelNameForCode(options, m.code)
  const list =
    data?.items.filter(
      (m) =>
        (!role || m.modality === role) &&
        nameOf(m).toLowerCase().includes(q.trim().toLowerCase()),
    ) ?? []
  async function toggle(m: EngineModel, enabled: boolean) {
    const action = enabled ? '启用' : '停用'
    if (
      busy ||
      !(await ask({
        title: action + '模型',
        description: '将对全平台用户' + action + '「' + nameOf(m) + '」的全部' + roles[m.modality] + '线路。',
        confirm: '确认' + action,
      }))
    )
      return
    setBusy(true)
    try {
      await http.put('/bm/models', { modality: m.modality, model: m.id, enabled })
      refresh()
      useEngineStore.setState({ loaded: false })
      toast.success('已' + action + '模型')
    } catch {
      toast.error('未能保存模型状态')
    } finally {
      setBusy(false)
    }
  }
  const source =
    data?.items[0]?.price_source === 'account'
      ? '平台账户价'
      : data?.shared ? '公开参考价（平台报价暂不可用）' : '公开参考价（尚未配置平台密钥）'
  return (
    <>
      <TrailTitle
        title="模型与价格"
        sub={data ? source + '　/　基础换算每美元 ' + data.rate + ' 积分' : '模型服务'}
      >
        <button className="action" onClick={() => sync((v) => v + 1)}>
          <RotateCw size={16} />
          刷新价格
        </button>
      </TrailTitle>
      <div className="br-catalog">
        <div className="br-controls">
          <div className="br-tabs">
            <button aria-pressed={!calls} onClick={() => setCalls(false)}>模型目录<small>{data?.items.length}</small></button>
            <button aria-pressed={calls} onClick={() => setCalls(true)}>默认调用<small>{data?.defaults?.length ?? 0}</small></button>
          </div>
          <div className="row">
            <SearchField hint={calls ? '调用场景或模型' : '模型名称或线路'} value={q} onChange={setQ} />
            <div className="field">
              <select aria-label="模型类型" value={role} onChange={(e) => setRole(e.target.value)}>
                <option value="">全部模型</option>
                {Object.entries(roles).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>
        {status}
        {data && (calls ? <CallSummary catalog={data} query={q} role={role} /> : (
          <>
            <div className="br-note">
              共 {list.length} 条线路 · 按线路倍率折算积分，参考图另计。平台开关影响同一模型的全部线路。
              <Link to="/bm/pricing">工具积分定价 →</Link>
              {'　'}
              <Link to="/bm/defaults">配置爆款复刻模式模型 →</Link>
            </div>
            <Table columns="模型 类型 计价规格 采购美元 用户积分 平台启用" empty={!list.length}>
              {list.map((m) => {
                const prices = rates(m)
                const enabled = !data.blocked[m.modality + ':' + m.id]
                return (
                  <tr key={m.modality + m.code}>
                    <td>
                      <div className="br-identity">
                        <ModelIcon code={m.id} />
                        <div>
                          <b>{nameOf(m)}</b>
                        </div>
                      </div>
                    </td>
                    <td>{roles[m.modality]}</td>
                    {[0, 1, 2].map((col) => (
                      <td key={col} data-label={['计价规格', '采购美元', '用户积分'][col]}>
                        {prices.map(([k, v]) => (
                          <div key={k}>{col === 0 ? k : col === 1 ? v : wholeCredits(v * data.rate * (data.factors[m.code] ?? 1))}</div>
                        ))}
                      </td>
                    ))}
                    <td>
                      <input
                        className="switch"
                        aria-label={nameOf(m) + ' 平台启用'}
                        type="checkbox"
                        disabled={busy}
                        checked={enabled}
                        onChange={() => toggle(m, !enabled)}
                      />
                    </td>
                  </tr>
                )
              })}
            </Table>
          </>
        ))}
        {dialog}
      </div>
    </>
  )
}

function Engine() {
  const { data, status, refresh } = useData<Catalog>('models')
  return (
    <div className="col">
      <PlatformEngine onChange={refresh}>
        {status}
        {data && (
          <div className="sheet">
            <Setting label="模型服务">
              <span className="tag ok">{data.items.length} 条线路</span>
            </Setting>
            <Setting label="报价来源" sub="全站统一使用平台密钥，用户消费自己的积分">
              {data.items[0]?.price_source === 'account' ? '平台账户价' : '公开零售价'}
            </Setting>
          </div>
        )}
      </PlatformEngine>
    </div>
  )
}
function Defaults() {
  const revision = useAuthStore((s) => s.user?.creation_defaults?.platform.revision)
  const { data, status } = useData<Catalog>('models?refresh=1&defaults=' + (revision || 0))
  useEffect(() => {
    void useEngineStore.getState().load(true)
  }, [])
  return (
    <div className="prefs bm-defaults">
      <div className="col">
        {status}
        {data && <CallSummary catalog={data} embedded />}
        <ModelSettings admin openEngine={() => {}} />
      </div>
    </div>
  )
}
export default function BM() {
  const studio = useAuthStore(s => s.user?.admin_studio)
  const { section = 'overview' } = useParams()
  const navigate = useNavigate()
  const name = sections.flatMap(([, items]) => items).find(([id]) => id === section)?.[1]
  if (!name) return <Navigate to="/bm" replace />
  const screens: Record<string, ReactNode> = {
    overview: <Dashboard />,
    users: <UsersPanel />,
    enterprises: <EnterpriseAdmin />,
    credits: <Credits />,
    ledger: <Ledger />,
    audit: <AuditPanel />,
    plans: <Plans />,
    pricing: <CreditPricing />,
    models: <Models />,
    'media-tools': <MediaRoutes />,
    defaults: <Defaults />,
    engine: <Engine />,
  }
  const signOut = async () => {
    await useAuthStore.getState().logout()
    navigate('/login', { replace: true })
  }
  return (
    <div className="cape">
      <div className="bm">
        <div className="menu" role="navigation" aria-label="管理后台">
          <TrailLogo />
          {studio && <Link to="/">返回首页</Link>}
          {sections.map(([group, items]) => (
            <BMGroup key={group} group={group} items={items} section={section} />
          ))}
          <div className="spacer" />
          <div className="rule" />
          <Link
            title="退出登录"
            className="profile"
            to="/login"
            onClick={(e) => {
              e.preventDefault()
              void signOut()
            }}
          >
            <span className="avatar">BM</span>
            <span>
              超级管理员<small>退出登录</small>
            </span>
          </Link>
        </div>
        <div className="shell">
          <header>
            <ShieldCheck size={17} />
            <b>Artoday 管理后台</b>
            <span className="line" />
            {name}
            <span className="spacer" />
            <span className="tag">BM</span>
          </header>
          {section === 'nodes' ? (
            <div className="native">
              <Nodes embedded />
            </div>
          ) : section === 'skills' ? (
            <Skills management />
          ) : section === 'community' ? (
            <div className="native"><Community management /></div>
          ) : (
            <div key={section} className="page">
              {screens[section]}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
function BMGroup({ group, items, section }: { group: string; items: [string, string, LucideIcon][]; section: string }) {
  return (
    <>
      <small>{group}</small>
      {items.map(([id, label, Icon]) => (
        <Link key={id} to={'/bm/' + id} className={id === section ? 'current' : ''} title={label}>
          <Icon size={18} />
          <span className="navlabel">{label}</span>
        </Link>
      ))}
    </>
  )
}
