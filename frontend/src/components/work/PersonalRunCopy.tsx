import { useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { CopyPlus } from 'lucide-react'
import { toast } from '@/lib/toast'
import type { FlowRun } from '@/api/flows'
import { newKey, teamWrite, useTeam, useTeamQuery, workPath, type WorkDraft, type WorkIdentity } from '@/api/work'
import { switchWorkspace, useWorkspaceDirectory } from '@/stores/workspacePrefs'
import { taskInputs } from '@/lib/taskOrigin'
import { marketPath } from '@/lib/marketEditor'
import { formSpecs } from '@/lib/marketKit'
import { restoreMarketRun } from '@/lib/marketSession'
import { Modal } from './common'
import { ConfirmTemplate, type PublishedApp } from './TeamTemplate'

function snapshot(run: FlowRun): { draft: WorkDraft; path: string } {
  const id = run.app_id.split(':')[1]
  if (run.app_id.startsWith('market:')) {
    const spec = formSpecs.get(id)
    if (!spec) throw new Error('无法恢复原应用')
    const draft = restoreMarketRun(spec, run)
    return { draft, path: marketPath(id, draft.f) }
  }
  const values = taskInputs(run)
  if (run.app_id === 'set-model-swap') {
    const { mode, lock, accessories } = run.meta || {}
    return { draft: { photos: values.photo, form: { mode, lock, accessories, talentId: '' } }, path: '/apps/set-model-swap/run' }
  }
  if (run.app_id.startsWith('media:')) {
    const args = run.graph.nodes[0]?.args || {}
    return { draft: { files: values, prompt: args.prompt, language: args.target_language, color: args.color,
      side: args.side, padding: args.padding, resolution: args.resolution, duration: args.duration, aspect: args.output_aspect },
    path: '/apps/tools?tool=' + id }
  }
  const overrides = Object.fromEntries(run.graph.nodes.map(n => [n.ref, n.args || {}]))
  return { draft: { values, overrides }, path: '/apps/t/' + encodeURIComponent(id) }
}

export function PersonalRunCopy({ run }: { run: FlowRun }) {
  const { uid, workspace } = useTeam()
  const { list } = useWorkspaceDirectory()
  const teams = list.filter(s => s.collaboration && s.role !== 'viewer')
  const [open, show] = useState(false)
  const [busy, wait] = useState(false)
  const [selected, pick] = useState('')
  const [title, rename] = useState(run.title)
  const token = useRef(newKey())
  const navigate = useNavigate()
  const ownApp = run.app_id.startsWith('tpl:tpl_')
  const teamId = (teams.find(t => t.id === selected) || teams[0])?.id
  const { data: apps } = useTeamQuery<PublishedApp[]>('/team/templates', !!teamId && open && ownApp, 0, teamId)
  const template = apps?.find(a => 'tpl:tpl_' + a.id === run.app_id)
  if (workspace.id || run.work_id || !teams.length || run.status !== 'done' || !run.items.some(i => i.final?.length)
    || !/^(market:|tpl:|media:|set-model-swap$)/.test(run.app_id) || run.app_id.startsWith('tpl:shared_')
    || run.app_id.startsWith('market:') && run.meta?.stage !== 'image') return null
  const team = teams.find(t => t.id === selected) || teams[0]
  const copy = async () => {
    if (busy || !team.id) return
    wait(true)
    try {
      const { draft, path } = snapshot(run)
      const result = await teamWrite<WorkIdentity>('/works', {
        title: title.trim(), client_request_id: token.current,
        instance: { app_id: run.app_id, app_path: path, template_version: template?.version, label: run.meta?.recipe_name || run.title },
        import_run_id: run.id, import_draft: draft,
      }, 'POST', team.id)
      show(false)
      switchWorkspace(navigate, uid, team, '已复制到团队工作空间', workPath(result.id))
    } catch (e: any) { toast.error(e.message || '复制失败') }
    finally { wait(false) }
  }
  return <>
    <button className="mk-secondary inline-flex items-center gap-1" type="button" onClick={() => show(true)}><CopyPlus size={15} />复制到团队</button>
    {open && <Modal title="复制到团队" close={() => { if (!busy) show(false) }}>
      <form className="tw-form" onSubmit={e => { e.preventDefault(); void copy() }}>
        <label>团队工作空间<select value={team.id} onChange={e => pick(e.target.value)}>{teams.map(s => <option data-i18n-skip key={s.id} value={s.id}>{s.name}</option>)}</select></label>
        <label>工作标题<input required maxLength={191} value={title} onChange={e => rename(e.target.value)} /></label>
        <p>团队全员将能查看本次应用参数、输入素材和生成结果。个人原件和费用记录保留在个人空间。</p>
        {run.app_id === 'set-model-swap' && <p>团队成员需要重新选择自己有权使用的模特。</p>}
        {ownApp && (template ? <ConfirmTemplate app={template} /> : <p>请先在个人空间发布自己的应用版本</p>)}
        <label className="tw-check" key={team.id}><input type="checkbox" required />我已确认素材可在此团队共享</label>
        <button className="tw-btn tw-primary" disabled={busy || !title.trim() || ownApp && !template}>复制并打开</button>
      </form>
    </Modal>}
  </>
}
