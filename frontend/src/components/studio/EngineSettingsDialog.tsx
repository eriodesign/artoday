import { useEffect, type ReactNode } from 'react'
import { CheckCircle2, Loader2, RefreshCw, WifiOff } from 'lucide-react'
import { Link } from 'react-router-dom'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { useEngineStore } from '@/stores/engine'
import { useBillingStore } from '@/stores/billing'
import { ENGINE_NAME } from '@/lib/brand'
import { formatCredits } from '@/components/CreditsButton'
import { Button } from '@/components/ui/button'

type Props = { open: boolean; onOpenChange: (v: boolean) => void; children?: ReactNode }

export function EngineSettingsDialog({ open, onOpenChange, children }: Props) {
  const status = useEngineStore((s) => s.status)
  const loading = useEngineStore((s) => s.loading)
  const summary = useBillingStore((s) => s.summary)
  const refresh = () => {
    void useEngineStore.getState().load(true).catch(() => {})
    void useBillingStore.getState().loadSummary().catch(() => {})
  }
  useEffect(() => {
    if (open) refresh()
  }, [open])
  const ready = status?.online && status.has_api_key
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {children && <DialogTrigger asChild>{children}</DialogTrigger>}
      <DialogContent className="max-w-[438px] gap-4">
        <DialogHeader>
          <DialogTitle>积分与引擎</DialogTitle>
          <DialogDescription>平台统一提供模型。生成前预留积分，完成后按实际用量结算，未用积分自动退回。</DialogDescription>
        </DialogHeader>
        <div className="rounded-lg border border-line bg-panel p-4">
          <div className="flex items-center gap-2 text-[13px] font-semibold">
            {ready ? <CheckCircle2 className="size-4 text-ready" /> : <WifiOff className="size-4 text-mute" />}
            {ENGINE_NAME} · {ready ? '在线' : loading ? '检查中' : '暂不可用'}
            <button type="button" disabled={loading} onClick={refresh} className="ml-auto grid size-7 place-items-center rounded-md hover:bg-sheet" aria-label="更新积分和引擎状态">
              {loading ? <Loader2 className="size-4 animate-spin" /> : <RefreshCw className="size-4" />}
            </button>
          </div>
          <div className="mt-4 grid grid-cols-3 gap-2">
            {[['可用积分', formatCredits(summary?.available)], ['预留积分', formatCredits(summary?.reserved)], ['可用模型', ready ? status.total_models : '—']].map(([label, value]) => (
              <div key={label}>
                <div className="text-xs text-mute">{label}</div>
                <div className="mt-1 text-lg font-semibold tabular-nums">{value}</div>
              </div>
            ))}
          </div>
        </div>
        {!ready && !loading && <p className="text-xs text-mute">引擎服务暂不可用，请稍后再试或联系平台管理员。</p>}
        <div className="flex justify-end gap-2">
          <Button asChild variant="outline"><Link to="/settings/ledger" onClick={() => onOpenChange(false)}>积分明细</Link></Button>
          <Button asChild><Link to="/settings/topup" onClick={() => onOpenChange(false)}>购买积分</Link></Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
