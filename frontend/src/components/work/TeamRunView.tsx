import { useState } from 'react'
import { Link } from 'react-router-dom'
import { cancelFlowRun, resumeFlowRun, type FlowRun } from '@/api/flows'
import { appWorkURL, useTeamQuery, workPath, type WorkDetail, type WorkVersion } from '@/api/work'
import { runStatusInfo } from '@/components/flows/RunParts'
import { formatCost } from '@/lib/models'
import { cleanError } from '@/lib/brand'
import { toast } from '@/lib/toast'
import { RunMeter, Thumb, when } from './common'

export function TeamRunView({ run, refresh }: { run: FlowRun; refresh: () => unknown }) {
  const [busy, setBusy] = useState(false)
  const path = workPath(run.work_id!)
  const { data: work } = useTeamQuery<WorkDetail>(path)
  const { data: versions } = useTeamQuery<WorkVersion[]>(path + '/versions')
  const app = work?.instances.find(i => i.id === run.instance_id)
  const active = ['running', 'queued'].includes(run.status)
  const result = versions?.find(v => v.run_id === run.id && ['generated', 'proposal'].includes(v.kind))
  const resume = !run.done_count && ['interrupted', 'budget', 'failed'].includes(run.status)
  const cap = run.status === 'budget' ? Number(Math.max(run.max_cost_usd * 1.5, run.cost_usd + 0.5).toFixed(2)) : undefined
  const action = async () => {
    setBusy(true)
    try {
      if (active) await cancelFlowRun(run.id)
      else await resumeFlowRun(run.id, cap)
      await refresh()
    } catch (err: any) { toast.error(cleanError(err?.message) || '操作失败') }
    finally { setBusy(false) }
  }
  return <div className="tw tw-page">
    <div className="tw-section-heading">
      <Link to={path} className="tw-btn">← {work?.title || '工作详情'}</Link>
      <Link to={path + '?tab=runs'} className="tw-btn">生成记录</Link>
    </div>
    <section className="tw-box tw-stack mt-4">
      <div className="tw-section-heading"><h2 data-i18n-skip>{run.title}</h2>
        <span className="tw-tag">{runStatusInfo(run.status).label}</span></div>
      <small>{when(run.created_at)}{run.own_run ? ' · ' + formatCost(run.cost_usd) : ''}</small>
      <RunMeter {...run} />
      {run.error && <p className="tw-warning">{cleanError(run.error)}</p>}
      {result?.kind === 'proposal' && <div className="tw-warning">结果已保留为提案，可在版本中对比和采纳。</div>}
      <div className="tw-actions">
        {app && <Link className="tw-btn tw-primary" to={appWorkURL(run.work_id!, app, {
          proposal: work?.permissions.propose && !work.permissions.edit ? '1' : '',
          run: app.app_id.startsWith('market:') && run.meta?.stage === 'image' ? run.id : '',
        })}>打开应用</Link>}
        <Link className="tw-btn" to={path + '?tab=versions&version=' + (result?.id || run.work_version_id)}>查看版本</Link>
        {run.own_run && (active || resume) && <button className="tw-btn" disabled={busy} onClick={action}>
          {active ? '停止运行' : cap ? '提高上限继续' + ' · ' + formatCost(cap) : '继续运行'}</button>}
      </div>
      {run.items.map(item => <div key={item.index} className="tw-project">
        <span>{item.index + 1}</span>
        {item.final?.map((v, i) => v.url ? <a key={i} href={v.url} target="_blank" rel="noreferrer"><Thumb value={v} title={v.label || run.title} /></a> :
          <p data-i18n-skip className="whitespace-pre-wrap" key={i}>{v.text}</p>)}
        {!item.final?.length && <span>{item.error ? cleanError(item.error) : item.steps?.at(-1)?.text || runStatusInfo(run.status).label}</span>}
      </div>)}
    </section>
  </div>
}
