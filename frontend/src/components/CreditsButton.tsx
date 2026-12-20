import { creditLabel } from '@/lib/credits'
import { AnimatedEmpty } from '@/components/AnimatedEmpty'
import { recordTime } from '@/stores/workspacePrefs'
import { useEffect, useState } from 'react'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Button } from '@/components/ui/button'
import { useBillingStore } from '@/stores/billing'
import { useEngineStore } from '@/stores/engine'
import { ENGINE_NAME } from '@/lib/brand'
import { cn } from '@/lib/utils'

/** Show whole credits consistently in user and admin views. */
export function formatCredits(v: number | null | undefined) {
  return creditLabel(v)
}

const MODE_NOTE: Record<string, string> = {
  track: '记账模式：每次调用先预留、按实际结算、多余退回；积分不足也不会拦截。',
  enforce: '积分不足时不会执行：每次调用先预留，按实际结算，多余的退回。',
  off: '积分记账已关闭。',
}



/**
 * Show balance, reservations, ledger entries and service status. Open from the account menu or use
 * CreditsButton as a separate trigger.
 */
export function CreditsPanel({ open = true, onEngineSettings, onClose }: { open?: boolean; onEngineSettings?: () => void; onClose?: () => void }) {
  const summary = useBillingStore((s) => s.summary)
  const ledger = useBillingStore((s) => s.ledger)
  const ledgerNext = useBillingStore((s) => s.ledgerNext)
  const status = useEngineStore((s) => s.status)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!open) return
    void useBillingStore.getState().loadSummary().catch(() => {})
    void useBillingStore.getState().loadLedger().catch(() => {})
  }, [open])

  const more = async () => {
    setBusy(true)
    try { await useBillingStore.getState().loadLedger(true) } finally { setBusy(false) }
  }

  const enforce = summary?.mode === 'enforce'
  const used = summary?.used_this_month ?? summary?.used_last_30d
  const low = enforce && (summary?.available ?? 0) < 0.5 * (summary?.credits_per_usd || 100)
  return (
    <>
      <div className="grid grid-cols-3 border-b border-line">
        {[
          enforce ? ['可用', summary?.available] : ['本月已用', used ?? 0],
          ['余额', summary?.balance],
          ['预留中', summary?.reserved],
        ].map(([k, v], i) => (
          <div key={k as string} className={cn('px-3.5 py-2.5', i > 0 && 'border-l border-line')}>
            <div className="text-[11px] text-mute">{k}</div>
            <div className={cn('mt-0.5 font-mono text-[16px] tracking-[-0.02em]', i === 0 && low && 'text-hot')}>{formatCredits(v as number)}</div>
          </div>
        ))}
      </div>
      <p className="border-b border-line px-3.5 py-2 text-xs leading-[1.6] text-mute">
        {MODE_NOTE[summary?.mode ?? 'track']}
        各模型与工具按平台公布的积分价格结算。
        {summary?.used_last_30d != null && ` 近 30 天用了 ${formatCredits(summary.used_last_30d)} 积分。`}
      </p>
      <div className="max-h-[240px] overflow-y-auto">
        {ledger.length === 0 && <div className="px-3.5 py-5 text-center text-xs text-mute"><AnimatedEmpty width={94} scene="history" />还没有积分记录</div>}
        {ledger.map((r) => {
          const sign = r.credits >= 0 ? '+' : '−'
          return (
            <div key={r.id} className="flex items-baseline gap-3 border-b border-line/70 px-3.5 py-2 last:border-b-0">
              <div className="min-w-0 flex-1">
                <div className="truncate text-xs">{r.label}</div>
                <div className="mono text-mute">{recordTime(r.created_at).slice(5)}</div>
              </div>
              <div className={cn('font-mono text-xs', sign === '+' ? 'text-ready' : r.kind === 'reserve' ? 'text-mute' : 'text-editor-text')}>
                {sign}{formatCredits(Math.abs(r.credits))}
              </div>
            </div>
          )
        })}
        {ledgerNext && (
          <div className="px-3.5 py-2">
            <Button variant="ghost" size="sm" className="w-full" disabled={busy} onClick={() => void more()}>{busy ? '加载中…' : '更早的记录'}</Button>
          </div>
        )}
      </div>
      <div className="flex items-center gap-2 border-t border-line px-3.5 py-2 text-xs text-mute">
        <span className={cn('size-1.5 rounded-full', status?.online ? (status.has_api_key ? 'bg-ready' : 'bg-hot') : 'bg-hot')} />
        {ENGINE_NAME} · {status && !status.has_api_key ? '暂不可用' : status?.online ? '在线' : '离线'}
        {onEngineSettings && (
          <button type="button" className="ml-auto font-[650] text-editor-text hover:underline" onClick={() => { onClose?.(); onEngineSettings() }}>积分与引擎</button>
        )}
      </div>
    </>
  )
}

/**
 * Open the credit panel. Show monthly usage in tracking mode or available credits when a limit applies.
 */
export function CreditsButton({ compact, onEngineSettings }: { compact?: boolean; onEngineSettings?: () => void }) {
  const summary = useBillingStore((s) => s.summary)
  const status = useEngineStore((s) => s.status)
  const [open, setOpen] = useState(false)

  useEffect(() => {
    if (!useBillingStore.getState().summary) void useBillingStore.getState().loadSummary().catch(() => {})
  }, [])

  // Tracking mode allows negative balances. Show monthly usage to avoid implying an overdue payment.
  const enforce = summary?.mode === 'enforce'
  const used = summary?.used_this_month ?? summary?.used_last_30d
  const low = enforce && (summary?.available ?? 0) < 0.5 * (summary?.credits_per_usd || 100)
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          title="积分明细"
          className={cn('flex items-center gap-1.5 whitespace-nowrap font-mono text-xs text-editor-text/80 hover:text-editor-text', compact && 'text-[11px]')}
        >
          <span className={cn('size-1.5 shrink-0 rounded-full', status?.online ? (status.has_api_key ? 'bg-ready' : 'bg-hot') : 'bg-hot')} />
          <span className="hidden font-sans text-mute sm:inline">{enforce ? '可用' : '本月已用'}</span>
          <span className={cn(low && 'text-hot')}>{formatCredits(enforce ? summary?.available : used ?? 0)}</span>
          <span className="hidden font-sans text-mute sm:inline">积分</span>
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" sideOffset={8} className="w-[min(340px,calc(100vw-24px))] p-0">
        <CreditsPanel open={open} onEngineSettings={onEngineSettings} onClose={() => setOpen(false)} />
      </PopoverContent>
    </Popover>
  )
}
