import { Circle, CircleCheck, ArrowRight } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { fetchPlans, fetchTopups, requestTopup, cancelTopup, type Topup, type PlanRow } from '@/api/billing'
import { usePersonalWorkspace } from '@/stores/workspacePrefs'
import { useBillingStore } from '@/stores/billing'
import { useConfirm } from '@/components/ui/confirm'
import { formatCredits } from '@/components/CreditsButton'
import { TrailTitle } from '@/components/market/Trail'
import { toast } from '@/lib/toast'
import { Setting } from './Preferences'
import { recordTime } from '@/stores/workspacePrefs'

const state = { pending: '待核实', credited: '已入账', cancelled: '已撤回', rejected: '已驳回' }
const money = (price: number) => '¥' + (price / 100).toFixed(2)

export default function TopupView() {
  const [plans, setPlans] = useState<PlanRow[]>([])
  const [orders, setOrders] = useState<Topup[]>()
  const [selected, select] = useState('')
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const [ask, dialog] = useConfirm()
  const workspace = usePersonalWorkspace()
  const available = useBillingStore((s) => s.summary?.available)
  const reload = async () => {
    setFailed(false)
    try {
      const [offers, history] = await Promise.all([
        fetchPlans(),
        fetchTopups(),
        useBillingStore.getState().loadSummary(),
      ])
      setPlans(offers.filter((p) => p.monthly_price_cents > 0 && p.monthly_credits > 0))
      setOrders(history.items)
    } catch {
      setFailed(true)
    }
  }
  useEffect(() => {
    void reload()
    const focus = () => void reload()
    window.addEventListener('focus', focus)
    return () => window.removeEventListener('focus', focus)
  }, [])
  const plan = plans.find((p) => p.id === selected) ?? plans[0]
  const pending = orders?.some((item) => item.status === 'pending')
  async function change(order?: Topup) {
    if (
      busy ||
      (!order && !plan) ||
      !(await ask({
        title: order ? '撤回充值申请？' : '确认充值申请',
        description: order
          ? '本次申请将关闭，余额不变。'
          : plan.name +
            ' · ' +
            money(plan.monthly_price_cents) +
            ' · ' +
            formatCredits(plan.monthly_credits) +
            ' 积分。管理员确认收款后入账。',
        confirm: order ? '确认撤回' : '确认提交',
      }))
    )
      return
    setBusy(true)
    try {
      if (order) await cancelTopup(order.id)
      else await requestTopup(plan)
      toast.success(order ? '已撤回' : '已提交，等待管理员核实收款')
    } catch (e) {
      toast.error((e as Error).message === 'pending_request' ? '已有待核实申请' : '申请或价格已变化，请核对最新记录')
    } finally {
      await reload()
      setBusy(false)
    }
  }
  return (
    <div className="cape">
      <div className="page">
        <TrailTitle title="补充积分" sub={'当前可用 ' + formatCredits(available) + ' 积分　·　' + workspace.name} />
        <div className="col">
          {failed ? (
            <div className="sheet between">
              暂时无法读取充值信息
              <button className="action" onClick={() => void reload()}>
                重试
              </button>
            </div>
          ) : !orders ? (
            <small role="status">正在读取…</small>
          ) : (
            <>
              <div className="three plans">
                {plans.map((p) => (
                  <button
                    type="button"
                    key={p.id}
                    className={'tile ' + (p === plan ? 'selected' : '')}
                    aria-pressed={p === plan}
                    onClick={() => select(p.id)}
                  >
                    <div className="info">
                      <div className="between">
                        <span className="tag">{p.name}</span>
                        {p === plan ? <CircleCheck size={18} /> : <Circle size={18} />}
                      </div>
                      <div className="stat">
                        {formatCredits(p.monthly_credits)} <small>积分</small>
                      </div>
                      <small>{money(p.monthly_price_cents)}</small>
                    </div>
                  </button>
                ))}
              </div>
              <div className="sheet col">
                <h2>补充明细</h2>
                <Setting label="到账空间">{workspace.name}</Setting>
                {plan ? (
                  <Setting label="补充后可用积分">
                    {available == null ? '—' : formatCredits(available + plan.monthly_credits) + ' 积分'}
                  </Setting>
                ) : (
                  <small>暂无可用的充值方案</small>
                )}
                <div className="hint">提交后请联系管理员确认收款。本次仅补充积分，不会更改套餐或自动续费。</div>
                <div className="between">
                  <Link className="action" to="/settings/usage">
                    返回用量
                  </Link>
                  <button className="action primary" disabled={busy || pending || !plan} onClick={() => void change()}>
                    {pending ? '等待核实' : '提交申请'}
                    <ArrowRight size={16} />
                  </button>
                </div>
              </div>
              {!!orders.length && (
                <div className="sheet">
                  <h2>最近申请</h2>
                  {orders.map((o) => (
                    <Setting
                      key={o.id}
                      label={o.plan + ' · ' + formatCredits(o.credits) + ' 积分'}
                      sub={money(o.price) + ' · ' + recordTime(o.time) + ' · ' + o.id}
                    >
                      <div className="row">
                        <span className="tag">{state[o.status]}</span>
                        {o.status === 'pending' && (
                          <button className="action" disabled={busy} onClick={() => void change(o)}>
                            撤回申请
                          </button>
                        )}
                      </div>
                    </Setting>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
        {dialog}
      </div>
    </div>
  )
}
