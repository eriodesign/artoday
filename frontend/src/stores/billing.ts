import { useAuthStore } from './auth'
import { create } from 'zustand'
import * as api from '@/api/billing'
import type { CreditsNote, CreditsSummary, LedgerRow, PlanRow, TransactionRow, UsageRow } from '@/api/billing'

interface BillingState {
  summary: CreditsSummary | null
  usage: UsageRow[]
  transactions: TransactionRow[]
  plans: PlanRow[]
  ledger: LedgerRow[]
  ledgerNext: string | null
  loading: boolean
  loadLedger: (more?: boolean) => Promise<void>
  /** Update the header from a tool result's latest balance to avoid an additional request. */
  applyNote: (note?: CreditsNote | null) => void
  loadSummary: (force?: boolean) => Promise<void>
  loadUsage: (days?: number) => Promise<void>
  loadTransactions: (limit?: number) => Promise<void>
  loadPlans: (force?: boolean) => Promise<void>
}

let version = 0
let summaryFetchedAt = 0
let summaryPending: Promise<void> | undefined
let plansPending: Promise<void> | undefined
const SUMMARY_TTL_MS = 10_000

export const useBillingStore = create<BillingState>((set, get) => ({
  summary: null,
  usage: [],
  transactions: [],
  plans: [],
  ledger: [],
  ledgerNext: null,
  loading: false,

  async loadLedger(more = false) {
    const token = useAuthStore.getState().token
    const before = more ? (useBillingStore.getState().ledgerNext ?? undefined) : undefined
    const resp = await api.fetchLedger(30, before)
    if (token !== useAuthStore.getState().token) return
    set((s) => ({
      ledger: more ? [...s.ledger, ...resp.rows] : resp.rows,
      ledgerNext: resp.next_before_id || null,
      summary: s.summary
        ? { ...s.summary, balance: resp.balance, reserved: resp.reserved, available: resp.available }
        : s.summary,
    }))
  },

  applyNote(note) {
    if (!note || note.available == null) return
    const hadSummary = !!get().summary
    set((s) =>
      s.summary
        ? {
            summary: {
              ...s.summary,
              available: note.available!,
              balance: note.balance ?? s.summary.balance,
              reserved: Math.max(0, (note.balance ?? s.summary.balance) - note.available!),
            },
          }
        : {},
    )
    if (hadSummary) {
      summaryFetchedAt = Date.now()
      return
    }
    void get()
      .loadSummary(true)
      .catch(() => {})
  },
  async loadSummary(force = false) {
    if (!force && get().summary && Date.now() - summaryFetchedAt < SUMMARY_TTL_MS) return
    if (summaryPending && !force) return summaryPending
    const id = ++version
    const token = useAuthStore.getState().token
    set({ loading: true })
    let task: Promise<void> | undefined
    task = (async () => {
      try {
        const summary = await api.fetchCredits()
        if (id === version && token === useAuthStore.getState().token) {
          summaryFetchedAt = Date.now()
          set({ summary })
        }
      } finally {
        if (summaryPending === task) summaryPending = undefined
        if (id === version) set({ loading: false })
      }
    })()
    summaryPending = task
    return task
  },

  async loadUsage(days = 30) {
    const token = useAuthStore.getState().token
    const resp = await api.fetchUsage(days)
    if (token !== useAuthStore.getState().token) return
    set({ usage: resp.rows })
  },

  async loadTransactions(limit = 50) {
    const token = useAuthStore.getState().token
    const resp = await api.fetchTransactions(limit)
    if (token !== useAuthStore.getState().token) return
    set({ transactions: resp.rows })
  },

  async loadPlans(force = false) {
    if (!force && get().plans.length > 0) return
    if (plansPending && !force) return plansPending
    let task: Promise<void> | undefined
    task = (async () => {
      try {
        const plans = await api.fetchPlans()
        set({ plans })
      } finally {
        if (plansPending === task) plansPending = undefined
      }
    })()
    plansPending = task
    return task
  },
}))

useAuthStore.subscribe(({ token }, previous) => {
  if (token !== previous.token) {
    version++
    summaryFetchedAt = 0
    summaryPending = undefined
    plansPending = undefined
    useBillingStore.setState({
      summary: null,
      loading: false,
      ledger: [],
      ledgerNext: null,
      transactions: [],
      usage: [],
    })
  }
})
