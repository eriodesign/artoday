import { modelNameForCode, normalizeModels, publicModelText, type Modality } from '@/lib/models'
import { wholeCredits } from '@/lib/credits'
import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { RotateCcw, Search } from 'lucide-react'
import { TrailTitle } from '@/components/market/Trail'
import { useConfirm } from '@/components/ui/confirm'
import { useEngineStore } from '@/stores/engine'
import http from '@/lib/http'
import { toast } from '@/lib/toast'
import { Choice } from './MediaRoutes'
import '@/styles/creditPricing.css'

type Rules = { revision: number; base: number; fx: number; overrides: Record<string, number> }
type Item = { key: string; name: string; role: string; model?: string; cost: number; unit: string }
type Data = { settings: Rules; items: Item[]; rate: number }
type Plan = { id: string; name: string; price: number; credits: number; active: boolean }
const names: Record<string, string> = { text: '文本', vision: '识图', image: '图像', video: '视频' }
const valid = (n: number) => n >= 0.01 && n <= 100 && Math.abs(n * 1000 - Math.round(n * 1000)) < 1e-7
const percent = (n: number) => Number.isFinite(n) ? (n * 100).toFixed(1) + '%' : '—'

export function CreditPricing() {
  const query = useQuery({
    queryKey: ['bm-pricing'],
    queryFn: async () => {
      const [data, result] = await Promise.all([
        http.get<never, Data>('/bm/pricing?refresh=1'),
        http.get<never, { items: Plan[] }>('/bm/plans'),
      ])
      const plans = result.items.filter(p => p.active && p.credits > 0 && p.price > 0)
        .sort((a, b) => a.price / a.credits - b.price / b.credits)
      return { data, plans }
    },
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: 1,
  })
  if (!query.data) return (
    <div className="sheet col">
      {query.isError ? '暂时无法读取定价，请检查平台密钥和模型目录。' : '正在读取模型成本与套餐…'}
      {query.isError && <button className="action" onClick={() => query.refetch()}>重新加载</button>}
    </div>
  )
  return <Editor key={query.data.data.settings.revision} {...query.data} refresh={async () => { await query.refetch() }} />
}

function Editor({ data, plans, refresh }: { data: Data; plans: Plan[]; refresh: () => Promise<void> }) {
  const initial = data.settings
  const [base, setBase] = useState(String(initial.base))
  const [fx, setFX] = useState(String(initial.fx))
  const [rules, setRules] = useState<Record<string,string>>(() => Object.fromEntries(
    Object.entries(initial.overrides).map(([k,v]) => [k,String(v)]),
  ))
  const [planID, choosePlan] = useState('')
  const [scope, chooseScope] = useState('route')
  const [role, chooseRole] = useState('')
  const [search, setSearch] = useState('')
  const [edited, showEdited] = useState(false)
  const [busy, setBusy] = useState(false)
  const [conflict, setConflict] = useState(false)
  const [ask, dialog] = useConfirm()
  const overrides = Object.fromEntries(Object.entries(rules).filter(([,v]) => v.trim()).map(([k,v]) => [k,Number(v)]))
  const invalid = !valid(Number(base)) || !(Number(fx) >= 0.01 && Number(fx) <= 1000) || Object.values(overrides).some(n => !valid(n))
  const diff = [...new Set([...Object.keys(initial.overrides), ...Object.keys(overrides)])]
    .filter(k => overrides[k] !== initial.overrides[k])
  const changed = diff.length + Number(initial.base !== Number(base)) + Number(initial.fx !== Number(fx))
  const plan = plans.find(p => p.id === planID) ?? plans[0]
  const value = plan ? plan.price / 100 / plan.credits : 0
  const margin = (n: number) => value && n > 0 ? 1 - Number(fx) / (n * data.rate * value) : NaN
  const roles = Array.from(new Set(data.items.map(x => x.role)))
  const models = normalizeModels(data.items.filter(item => item.key.startsWith('model:')).map(item => ({
    id: item.name || item.model || item.key.slice(6),
    code: item.model || item.key.slice(6),
    modality: item.role as Modality,
  })))
  const nameOf = (item: Item) => item.key.startsWith('model:')
    ? modelNameForCode(models, item.model || item.key.slice(6))
    : publicModelText(item.name)
  const rows = data.items.filter(x => x.key.startsWith(scope + ':') && (!role || x.role === role) &&
    (!edited || overrides[x.key] != null) &&
    [nameOf(x), modelNameForCode(models, x.model)].join(' ').toLowerCase().includes(search.trim().toLowerCase()))
  const setRule = (k: string, v: string) => setRules(prev => ({ ...prev, [k]: v }))
  function field(k: string, label: string, fallback: number) {
    return <div className="cp-factor">
      <input type="number" min=".01" max="100" step=".001" inputMode="decimal" aria-label={label + '倍率'}
        placeholder={String(fallback)} value={rules[k] ?? ''} aria-invalid={overrides[k] != null && !valid(overrides[k])}
        onChange={e => setRule(k, e.target.value)} />
      <span>×</span>
      <button type="button" aria-label={label + '恢复继承'} title="恢复继承" disabled={!rules[k]} onClick={() => setRule(k, '')}>
        <RotateCcw size={14} />
      </button>
    </div>
  }
  async function save() {
    if (busy || invalid || !changed || conflict) return
    if (!(await ask({
      title: '发布积分定价？',
      description: '共 ' + changed + ' 处变更。全局 ' + Number(base) + ' 倍，独立规则 ' + Object.keys(overrides).length +
        ' 条。新任务按新价格结算，已提交的任务和账户余额保持不变。',
      confirm: '确认发布',
    }))) return
    setBusy(true)
    try {
      await http.put('/bm/pricing', { revision: initial.revision, base: Number(base), fx: Number(fx), overrides })
      useEngineStore.setState({ loaded: false })
      toast.success('积分定价已发布')
      await refresh()
    } catch (e) {
      if ((e as Error).message === 'pricing_changed') setConflict(true)
      toast.error('未能发布，请检查数值或重新加载最新定价')
    } finally {
      setBusy(false)
    }
  }
  return <>
    <TrailTitle title="积分定价" sub={'第 ' + initial.revision + ' 版 · 采购成本 × ' + data.rate + ' × 生效倍率，按实际用量结算'}>
      <div className="row">
        <button className="action" disabled={busy} onClick={async () => {
          if (changed && !await ask({ title: '放弃未发布的更改？', description: '重新载入当前线上定价。', confirm: '重新载入' })) return
          setBase(String(initial.base)); setFX(String(initial.fx))
          setRules(Object.fromEntries(Object.entries(initial.overrides).map(([k,v]) => [k,String(v)])))
          await refresh()
        }}>重新载入</button>
        <button className="action primary" disabled={busy || !changed || invalid || conflict} onClick={save}>
          {busy ? '发布中…' : '发布定价' + (changed ? ' · ' + changed : '')}
        </button>
      </div>
    </TrailTitle>
    <fieldset className="col cp" disabled={busy}>
      <div className="sheet col">
        <div className="cp-grid">
          <label className="field">全局倍率
            <input type="number" min=".01" max="100" step=".001" value={base} onChange={e => setBase(e.target.value)} />
          </label>
          <label className="field">试算汇率 · 人民币 / 美元
            <input type="number" min=".01" max="1000" step=".01" value={fx} onChange={e => setFX(e.target.value)} />
          </label>
          <div className="field">试算套餐
            {plan ? <Choice label="试算套餐" value={plan.id} onChange={choosePlan} options={plans.map(p => [p.id, p.name + ' · ¥' + p.price/100 + ' / ' + p.credits + ' 积分'])} /> : <small>暂无付费套餐</small>}
          </div>
          <div className="cp-preview">
            <small>全局预计毛利率</small>
            <strong className={margin(Number(base)) < 0 ? 'cp-loss' : ''}>{invalid ? '—' : percent(margin(Number(base)))}</strong>
          </div>
        </div>
        <p>{value > 0 && Number(fx) > 0 && <>每积分收入 ¥{value.toFixed(4)}，保本约需 {Math.ceil(Number(fx) / (data.rate * value) * 100) / 100} 倍。  </>}
          汇率和套餐仅供试算，毛利未扣支付、服务器等费用。</p>
        <div className="cp-grid cp-roles">{roles.map(k => <div className="field" key={k}>{names[k] || k}默认倍率
          {field('type:' + k, names[k] || k, Number(base))}
        </div>)}</div>
        <small>优先使用工具或应用倍率，其次是主模型线路、模型类型、全局倍率。留空继承上级，倍率不叠乘。</small>
        {(invalid || conflict) && <p role="alert" className="cp-loss">{conflict ? '线上定价已变更，请重新载入。' : '倍率支持 0.01 到 100，最多三位小数。试算汇率须在 0.01 到 1000 之间。'}</p>}
      </div>
      <div className="between cp-toolbar">
        <div className="cp-tabs">{[['route','工具与应用'],['model','模型线路']].map(([k,v]) =>
          <button key={k} aria-pressed={scope === k} onClick={() => {chooseScope(k);setSearch('');chooseRole('')}}>{v}</button>)}</div>
        <div className="row">
          <label className="cp-filter"><input type="checkbox" checked={edited} onChange={e => showEdited(e.target.checked)} />仅看独立定价</label>
          <Choice label="模型类型" value={role} onChange={chooseRole} options={[[ '', '全部类型' ], ...roles.map((k):[string,string] => [k,names[k] || k])]} />
          <label className="cp-search"><Search size={15} /><input value={search} onChange={e => setSearch(e.target.value)} placeholder="搜索名称或线路" /></label>
        </div>
      </div>
      <div className="table"><table>
        <thead><tr><th>名称 · {rows.length}</th><th>采购成本</th><th>独立倍率</th><th>生效倍率</th><th>预计积分</th><th>预计毛利率</th></tr></thead>
        <tbody>{rows.map(item => {
          const parent = (scope === 'route' && item.model ? overrides['model:' + item.model] : undefined)
          const group = overrides['type:' + item.role]
          const inherited = parent ?? group ?? Number(base)
          const multiple = overrides[item.key] ?? inherited
          const origin = overrides[item.key] != null ? '独立' : parent != null ? '主线路' : group != null ? '类型' : '全局'
          const amount = item.cost > 0 && valid(multiple) ? wholeCredits(item.cost * data.rate * multiple) : 0
          const gross = value && amount ? 1 - item.cost * Number(fx) / (value * amount) : NaN
          return <tr key={item.key}>
            <td><b>{nameOf(item)}</b>
              {scope === 'route' && item.model && <small>{modelNameForCode(models, item.model)}</small>}
            </td>
            <td>{item.cost > 0 ? '$' + Number(item.cost.toFixed(6)) : '—'}<small>{item.unit}</small></td>
            <td>{field(item.key, nameOf(item), inherited)}</td>
            <td>{multiple}×<small>{origin}</small></td>
            <td><b>{amount || '—'}</b></td>
            <td className={gross < 0 ? 'cp-loss' : 'cp-margin'}>{percent(gross)}</td>
          </tr>
        })}</tbody>
      </table>{!rows.length && <p className="cp-empty">没有匹配的定价项目</p>}</div>
      <small>工具按当前主备采购上限试算，切换备用线路时沿用主线路倍率。模型按默认规格展示。每个计费步骤向上取整，最低 1 积分。免费步骤不扣分。</small>
    </fieldset>
    {dialog}
  </>
}
