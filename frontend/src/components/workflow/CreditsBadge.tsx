import { creditLabel } from '@/lib/credits'
import { useEffect, useState } from 'react'
import { Coins, Loader2 } from 'lucide-react'
import { toast } from '@/lib/toast'
import { Button } from '@/components/ui/button'
import {
  Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger,
} from '@/components/ui/dialog'
import { useBillingStore } from '@/stores/billing'
import { checkout as apiCheckout, type PlanRow } from '@/api/billing'
import { cn } from '@/lib/utils'

/**
 * Compact credits indicator for the editor's TopBar. Auto-loads on mount and
 * exposes a "刷新" trigger via window event so the workflow store can refresh
 * it after each completed run without importing this file directly.
 */
export function CreditsBadge() {
  const summary = useBillingStore((s) => s.summary)
  const loadSummary = useBillingStore((s) => s.loadSummary)
  const loading = useBillingStore((s) => s.loading)

  useEffect(() => {
    void loadSummary()
    const onRefresh = () => { void loadSummary() }
    window.addEventListener('credits:refresh', onRefresh)
    return () => window.removeEventListener('credits:refresh', onRefresh)
  }, [loadSummary])

  const balance = summary?.balance ?? null
  const low = balance != null && balance < 5
  return (
    <Dialog>
      <DialogTrigger asChild>
        <button
          className={cn(
            'flex h-8 items-center gap-1.5 rounded-md border px-2.5 text-xs transition-colors',
            low
              ? 'border-orange-500/40 bg-orange-500/10 text-orange-300 hover:bg-orange-500/15'
              : 'border-card-border bg-[#1c1c22] text-editor-text hover:bg-white/8',
          )}
          title={low ? '积分余额偏低，点击充值' : '点击查看积分明细'}
        >
          <Coins className="size-3.5" />
          {loading && balance == null ? (
            <Loader2 className="size-3 animate-spin" />
          ) : (
            <span className="font-medium tabular-nums">
              {balance == null ? '--' : formatBalance(balance)}
            </span>
          )}
        </button>
      </DialogTrigger>
      <CreditsDialogBody />
    </Dialog>
  )
}

function CreditsDialogBody() {
  const summary = useBillingStore((s) => s.summary)
  const plans = useBillingStore((s) => s.plans)
  const loadSummary = useBillingStore((s) => s.loadSummary)
  const loadPlans = useBillingStore((s) => s.loadPlans)

  useEffect(() => {
    void loadSummary()
    void loadPlans()
  }, [loadSummary, loadPlans])

  return (
    <DialogContent className="max-w-lg">
      <DialogHeader>
        <DialogTitle>积分账户</DialogTitle>
        <DialogDescription>
          积分用于运行需要后端 AI 模型的节点。本地处理类节点（裁剪 / 色阶 / 模糊等）不消耗积分。
        </DialogDescription>
      </DialogHeader>
      <div className="rounded border border-card-border bg-[#1c1c22] p-3">
        <div className="text-[11px] text-editor-muted">当前余额</div>
        <div className="text-2xl font-semibold text-editor-text">
          {summary ? formatBalance(summary.balance) : '--'}
          <span className="ml-1 text-xs font-normal text-editor-muted">积分</span>
        </div>
        {summary?.plan && (
          <div className="mt-2 text-[11px] text-editor-muted">
            当前套餐：<span className="text-editor-text">{summary.plan.name}</span>
            ，月度赠送 {summary.plan.monthly_credits} 积分
          </div>
        )}
        {summary && (
          <div className="mt-1 text-[11px] text-editor-muted">
            最近 30 天消耗：<span className="text-editor-text tabular-nums">{formatBalance(summary.used_last_30d)}</span>
          </div>
        )}
      </div>
      <div className="space-y-2">
        <div className="text-[11px] uppercase tracking-wide text-editor-muted">充值套餐</div>
        {plans.length === 0 ? (
          <div className="rounded border border-dashed border-card-border p-3 text-center text-xs text-editor-muted">
            暂无可用套餐
          </div>
        ) : (
          <ul className="divide-y divide-card-border rounded border border-card-border bg-[#1c1c22]">
            {plans.map((plan) => (
              <PlanRowItem key={plan.id} plan={plan} />
            ))}
          </ul>
        )}
      </div>
    </DialogContent>
  )
}

function PlanRowItem({ plan }: { plan: PlanRow }) {
  const [busy, setBusy] = useState(false)
  const loadSummary = useBillingStore((s) => s.loadSummary)
  const priceLabel = plan.monthly_price_cents === 0
    ? '免费'
    : `¥${(plan.monthly_price_cents / 100).toFixed(2)}/月`

  async function buy() {
    setBusy(true)
    try {
      const resp = await apiCheckout(plan.id)
      if (resp.mode === 'stripe' && resp.url) {
        window.location.href = resp.url
        return
      }
      // dev_grant mode (free top-up for local dev)
      toast.success(`已发放 ${resp.credits ?? plan.monthly_credits} 积分`)
      await loadSummary()
    } catch (e) {
      toast.error('购买失败：' + (e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <li className="flex items-center gap-3 px-3 py-2">
      <div className="min-w-0 flex-1">
        <div className="text-sm font-medium text-editor-text">{plan.name}</div>
        <div className="text-[11px] text-editor-muted">
          {priceLabel} · 每月 {plan.monthly_credits} 积分
        </div>
      </div>
      <Button size="sm" variant="outline" onClick={buy} disabled={busy}>
        {busy && <Loader2 className="mr-1 size-3.5 animate-spin" />}
        {plan.monthly_price_cents === 0 ? '领取' : '订阅'}
      </Button>
    </li>
  )
}

function formatBalance(n: number) {
  if (!Number.isFinite(n)) return '--'
  return creditLabel(n)
}

/**
 * Public helper for other modules (e.g. workflow store after a node run) to
 * ask the badge to refetch its balance without taking a direct store dep.
 */
export function refreshCredits() {
  window.dispatchEvent(new CustomEvent('credits:refresh'))
}
