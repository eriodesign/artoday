import http from '@/lib/http'

export interface CreditsSummary {
  balance: number
  /** 进行中的预留（运行结束后按实际结算，多余的退回） */
  reserved: number
  available: number
  mode: 'off' | 'track' | 'enforce'
  credits_per_usd: number
  plan: { id: string; code: string; name: string; monthly_credits: number } | null
  used_last_30d: number
  /** 本月（自然月）已用积分 */
  used_this_month?: number
}

/** 积分明细一行：reserve / refund 只动可用积分，settle / grant / adjust / transfer_in / transfer_out 会改变余额 */
export interface LedgerRow {
  id: string
  kind: 'reserve' | 'settle' | 'refund' | 'grant' | 'adjust' | string
  credits: number
  balance_delta: number
  balance_after: number
  available_after: number
  label: string
  ref_type?: string | null
  ref_id?: string | number | null
  created_at: string
}

/** 工具结果 / 运行里带的积分记录 */
export interface CreditsNote {
  reserved?: number
  charged?: number
  refunded?: number
  held?: number
  balance?: number
  available?: number
}

export interface UsageRow {
  day: string
  kind: string
  credits: number
  n: number
}

export interface TransactionRow {
  id: string
  delta: number
  balance_after: number
  reason: string
  ref_type?: string | null
  ref_id?: string | null
  note?: string | null
  created_at: string
}

export interface PlanRow {
  id: string
  code: string
  name: string
  monthly_price_cents: number
  monthly_credits: number
  features_json: Record<string, any> | null
  stripe_price_id?: string | null
}

export const fetchCredits = () => http.get<CreditsSummary, CreditsSummary>('/me/credits')

export const fetchUsage = (days = 30) =>
  http.get<{ days: number; rows: UsageRow[] }, { days: number; rows: UsageRow[] }>(
    '/me/usage', { params: { days } } as any,
  )

export const fetchTransactions = (limit = 50) =>
  http.get<{ balance: number; rows: TransactionRow[] }, { balance: number; rows: TransactionRow[] }>(
    '/me/transactions', { params: { limit } } as any,
  )

export const fetchLedger = (limit = 30, beforeId?: string) =>
  http.get<
    { balance: number; reserved: number; available: number; next_before_id: string | null; rows: LedgerRow[] },
    { balance: number; reserved: number; available: number; next_before_id: string | null; rows: LedgerRow[] }
  >('/me/credit-ledger', { params: { limit, before_id: beforeId } } as any)

export const fetchPlans = () => http.get<PlanRow[], PlanRow[]>('/billing/plans')

export const checkout = (planId: string) =>
  http.post<
    { mode: 'stripe' | 'dev_grant'; url: string; credits?: number },
    { mode: 'stripe' | 'dev_grant'; url: string; credits?: number }
  >('/billing/checkout', { plan_id: planId })

export type Topup = {
  id: string
  user: string
  email: string
  plan: string
  price: number
  credits: number
  status: 'pending' | 'credited' | 'cancelled' | 'rejected'
  time: string
}
export const fetchTopups = () => http.get<unknown, { items: Topup[] }>('/me/topups')
export const requestTopup = (plan: PlanRow) =>
  http.post('/me/topups', { plan_id: plan.id, price: plan.monthly_price_cents, credits: plan.monthly_credits })
export const cancelTopup = (id: string) => http.delete('/me/topups/' + id)
