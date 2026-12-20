import { AnimatedEmpty } from '@/components/AnimatedEmpty'
import { useEffect, useState } from 'react'
import { Download } from 'lucide-react'
import { useBillingStore } from '@/stores/billing'
import { recordTime } from '@/stores/workspacePrefs'
import { formatCredits } from '@/components/CreditsButton'
import { toast } from '@/lib/toast'

export function CreditLedger() {
  const { ledger, ledgerNext, summary, loadLedger } = useBillingStore()
  const [month, setMonth] = useState('')
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const load = async (more = false) => {
    setBusy(true)
    setFailed(false)
    try {
      await loadLedger(more)
    } catch {
      setFailed(true)
      toast.error('积分明细加载失败')
    } finally {
      setBusy(false)
    }
  }
  useEffect(() => {
    void load()
  }, [loadLedger])
  const data = ledger.map((row) => ({ ...row, time: recordTime(row.created_at) }))
  const months = Array.from(new Set(data.map((x) => x.time.slice(0, 7))))
  const rows = data.filter((x) => x.time.startsWith(month))
  const labels = ['时间', '事项', '流水积分', '余额变动', '余额']
  const download = () => {
    const csv = [
      labels,
      ...rows.map((x) => [
        x.time,
        /^[\s=+@-]/.test(x.label) ? "'" + x.label : x.label,
        String(x.credits),
        String(x.balance_delta),
        String(x.balance_after),
      ]),
    ]
    const content = csv.map((line) => line.map((v) => '"' + v.replaceAll('"', '""') + '"').join(',')).join('\r\n')
    const link = document.createElement('a')
    link.href = URL.createObjectURL(new Blob(['\ufeff', content], { type: 'text/csv;charset=utf-8' }))
    link.download = '积分明细-' + (month || '全部') + '.csv'
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 1000)
  }
  return (
    <>
      <div className="three">
        {[
          ['可用积分', summary?.available],
          ['预留中', summary?.reserved],
          ['本月消耗', summary?.used_this_month],
        ].map(([name, value]) => (
          <div key={name} className="sheet">
            <small>{name}</small>
            <div className="stat">{formatCredits(value as number)}</div>
          </div>
        ))}
      </div>
      <div className="between filterbar">
        <label className="field">
          <select value={month} aria-label="账单月份" onChange={(e) => setMonth(e.target.value)}>
            <option value="">全部月份</option>
            {months.map((m) => (
              <option value={m} key={m}>
                {m.slice(0, 4)} 年 {Number(m.slice(5))} 月
              </option>
            ))}
          </select>
        </label>
        <button className="action" onClick={download} disabled={busy || !rows.length}>
          <Download size={15} />
          {ledgerNext ? '导出当前明细' : '导出明细'}
        </button>
      </div>
      <small>预留和释放只影响可用积分。余额变动以结算或实际入账为准。</small>
      <div className="table">
        <table>
          <thead>
            <tr>
              {labels.map((x) => (
                <th key={x}>{x}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((x) => (
              <tr key={x.id}>
                <td>{x.time.slice(5)}</td>
                <td>{x.label}</td>
                <td>
                  {x.credits > 0 ? '+' : ''}
                  {formatCredits(x.credits)}
                </td>
                <td>
                  {x.balance_delta > 0 ? '+' : ''}
                  {formatCredits(x.balance_delta)}
                </td>
                <td>{formatCredits(x.balance_after)}</td>
              </tr>
            ))}
            {!rows.length && (
              <tr>
                <td colSpan={5} style={{ textAlign: 'center' }}>
                  {busy ? '正在加载…' : failed ? '读取失败' : <><AnimatedEmpty scene="history" />还没有积分记录</>}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {ledgerNext && <small>当前显示已加载的 {rows.length} 条记录。加载更早的记录后可一并导出。</small>}
      {(ledgerNext || failed) && (
        <button className="action" disabled={busy} onClick={() => void load(!!ledgerNext)}>
          {failed ? '重新加载' : '更早的记录'}
        </button>
      )}
    </>
  )
}
