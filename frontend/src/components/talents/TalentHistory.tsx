import { ArrowUpRight, Film, History, Images, ScanFace } from 'lucide-react'
import { Link } from 'react-router-dom'
import type { FlowRunSummary } from '@/api/flows'
import { PACK_VIEWS, type TalentAsset } from '@/api/talents'
import { formatCredits } from '@/components/CreditsButton'
import { isActive, RunStatusBadge } from '@/components/flows/RunParts'
import { formatCost } from '@/lib/models'
import { recordTime } from '@/stores/workspacePrefs'

export function TalentHistory({ runs, done, turntable, motion }: {
  runs: FlowRunSummary[]
  done: number
  turntable?: TalentAsset
  motion?: TalentAsset
}) {
  const videoState = (kind: 'turntable' | 'motion', video?: TalentAsset) => {
    if (runs.some(r => isActive(r.status) && r.meta?.video_kind === kind)) return '生成中'
    if (video?.status === 'candidate') return '待审核'
    return video?.status === 'approved' ? '已生成' : '待生成'
  }
  return <div className="td-history">
    <dl className="td-overview">
      <div><dt>标准视图</dt><dd>{done} / {PACK_VIEWS.length}</dd></div>
      <div><dt>转身视频</dt><dd>{videoState('turntable', turntable)}</dd></div>
      <div><dt>动作片段</dt><dd>{videoState('motion', motion)}</dd></div>
    </dl>
    <div className="td-info-heading">
      <h2>最近任务</h2>
      <span>{runs.length}</span>
    </div>
    {runs.length === 0 && <p className="td-empty"><History size={25} />暂无生成记录</p>}
    {runs.map(run => {
      const Icon = run.meta?.kind === 'video' ? Film : run.meta?.kind === 'candidates' ? ScanFace : Images
      const title = run.title.replace(/^模特「.*?」\s*·\s*/, '')
      return <Link key={run.id} to={'/apps/runs/' + run.id} className="td-run">
        <span className="td-run-icon"><Icon size={18} /></span>
        <div>
          <strong>{title}</strong>
          <time dateTime={run.created_at}>{recordTime(run.created_at)}</time>
        </div>
        <span className="td-run-cost">{isActive(run.status) && run.total > 0
          ? run.done_count + ' / ' + run.total
          : run.credits ? formatCredits(run.credits.charged) + ' 积分' : formatCost(run.cost_usd)}</span>
        <RunStatusBadge status={run.status} />
        <ArrowUpRight size={15} />
      </Link>
    })}
  </div>
}
