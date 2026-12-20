import { useEngineStore } from '@/stores/engine'
import { callPrice } from '@/lib/cost'
import { ScanSearch, Sparkles, Zap, RefreshCw } from 'lucide-react'
import { useFlowEstimate } from '@/components/flows/useFlowEstimate'
import type { CreateFlowRun } from '@/api/flows'
import { formatCredits } from '@/components/CreditsButton'
import { formatCost } from '@/lib/models'

const empty = {}
export function AnalysisButton({ title, request, onRun, busy, hint, model }: {
  title: string
  request?: CreateFlowRun
  onRun: (request: CreateFlowRun) => void
  busy?: boolean
  hint?: string
  model?: string
}) {
  const { estimate, estErr, retry } = useFlowEstimate(request?.app_id || '', request?.graph ?? null,
    request?.bindings ?? empty, !!request, request?.meta)
  const models = useEngineStore(s => s.models)
  const Icon = estErr ? RefreshCw : title.includes('分析') ? ScanSearch : Sparkles
  const cost = estimate?.credits != null ? formatCredits(estimate.credits) + ' 积分' : formatCost(estimate?.total_usd)
  return <button type="button" className="mk-secondary mk-analysis" title={estErr || hint}
    disabled={busy || !request || (!estimate && !estErr)}
    onClick={() => estErr ? retry() : request && estimate && onRun(request)}>
    <Icon size={16} aria-hidden />
    {busy ? '正在分析…' : title}
    <span aria-live="polite">{estimate && <Zap size={12} aria-hidden />}
      {estErr ? '重新估价' : estimate ? '预计 ' + cost : request ? '估价中…' : models.length ? '≈ ' + formatCost(callPrice('vision', model, models)) : hint}</span>
  </button>
}
