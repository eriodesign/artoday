import { useState } from 'react'
import { Check, CheckCheck, RotateCcw, Send, Undo2 } from 'lucide-react'
import { teamWrite, useTeam, useTeamAction, useTeamQuery, workPath, type WorkDetail, type TeamGroups, type Round } from '@/api/work'
import { useT } from '@/stores/locale'
import { Blank, canChange, Modal, Thumb, when, who } from './common'

export function ReviewPanel({ work, roster, open }: { work: WorkDetail; roster: TeamGroups; open: (index: number) => void }) {
  const { uid } = useTeam()
  const t = useT()
  const url = workPath(work.id, '/reviews')
  const rounds = useTeamQuery<Round[]>(url)
  const { perform, busy } = useTeamAction()
  const [selected, select] = useState<string[]>([])
  const [reason, setReason] = useState('')
  const [note, setNote] = useState('')
  const [submit, ask] = useState<'done' | 'withdraw' | 'reject' | 'send' | 'approve'>()
  const leads = roster.links.filter(m => m.group_id === work.group_id && m.is_lead).map(m => m.user_id)
  const direct = roster.members.find(m => m.user_id === work.assignee_id)?.manager_id
  const allowed = roster.members.filter(m => m.role !== 'viewer' && m.user_id !== uid &&
    (work.permissions.manage || (work.reviewer_id === uid ? m.role === 'owner' : work.reviewer_id ? m.user_id === work.reviewer_id : m.role === 'owner' || m.user_id === direct || leads.includes(m.user_id))))
  const [selectedReviewer, pick] = useState('')
  const reviewer = allowed.find(m => m.user_id === selectedReviewer)?.user_id ||
    allowed.find(m => m.user_id === work.reviewer_id)?.user_id || allowed.find(m => m.user_id === direct)?.user_id ||
    allowed.find(m => leads.includes(m.user_id))?.user_id || allowed[0]?.user_id || ''
  const current = rounds.data?.find(r => r.status === 'pending')
  const pending = current?.items.filter(o => o.decision === 'pending').map(i => i.output_version_id) || []
  const reviewerNow = work.permissions.review && current && current.submitter_id !== uid
  const chosen = selected.filter(id => pending.includes(id))
  const owner = work.permissions.manage || work.assignee_id === uid
  const action = () => perform(async () => {
    const revision = work.revision
    if (submit === 'done' || submit === 'withdraw') {
      await teamWrite(workPath(work.id), { revision, status: submit === 'done' ? 'done' : 'active' }, 'PATCH')
    } else if (submit === 'send') await teamWrite(url, { revision, note, reviewer_id: reviewer })
    else if (current) await teamWrite(url + '/' + current.id + '/decisions', { items: chosen.map(output_version_id => ({
      output_version_id, decision: submit === 'reject' ? 'rejected' : 'approved', reason: submit === 'reject' ? reason : '',
    })) })
  }, () => { ask(undefined); setReason(''); setNote(''); select([]) })
  const labels = { send: '提交审核', done: '确认完成', withdraw: '撤回审核', reject: '退回修改', approve: '审核通过' }
  const reviewNames: Record<string, string> = { approved: '审核通过', rejected: '退回修改', pending: '待审核', withdrawn: '已撤回' }
  const awaiting = work.outputs.filter(o => o.decision !== 'approved')
  return <div className="tw-stack">
    <div className="tw-between tw-wrap">
      <div><h2>逐项审核</h2><small>{work.approved_count} / {work.output_count} 已通过</small></div>
      <div className="tw-line tw-wrap">
        {canChange(work) && work.permissions.edit && <>
          {!work.requires_review && owner && <button disabled={!work.output_count || busy} className="tw-btn tw-primary" onClick={() => ask('done')}><CheckCheck size={14} />自行完成</button>}
          <button disabled={!awaiting.length || busy} className={'tw-btn' + (work.requires_review ? ' tw-primary' : '')} onClick={() => ask('send')}>
            <Send size={14} />提交审核 {awaiting.length}</button></>}
        {current && owner && <button className="tw-btn" disabled={busy} onClick={() => ask('withdraw')}><Undo2 size={15} />撤回审核</button>}
      </div>
    </div>
    {current && <p>{who(roster, current.submitter_id)} → {who(roster, current.reviewer_id)} · {when(current.created_at)} {current.note}</p>}
    {current?.submitter_id === uid && <small>本人提交的工作需由其他审核人处理。</small>}
    {reviewerNow && <div className="tw-between tw-wrap tw-toolbar">
      <label className="tw-check"><input type="checkbox" checked={!!pending.length && pending.length === chosen.length} onChange={e => select(e.target.checked ? pending : [])} />全选待审 {pending.length}</label>
      <div className="tw-line">
        <button className="tw-btn" disabled={!chosen.length || busy} onClick={() => ask('reject')}><RotateCcw size={14} />退回 {chosen.length}</button>
        <button className="tw-btn tw-primary" disabled={!chosen.length || busy} onClick={() => ask('approve')}><Check size={14} />通过 {chosen.length}</button>
      </div>
    </div>}
    {!work.output_count && <Blank>请先生成或添加交付结果</Blank>}
    <div className="tw-review-list">{work.outputs.map((o, i) => {
      const id = o.output_version_id
      const result = rounds.data?.flatMap(r => r.items).find(a => a.output_version_id === id)
      return <div key={id} className="tw-review-item">
        {reviewerNow && <input type="checkbox" disabled={!pending.includes(id)} checked={chosen.includes(id)} aria-label={'#' + (i + 1)}
          onChange={e => select(e.target.checked ? [...chosen, id] : chosen.filter(x => x !== id))} />}
        <button className="tw-line tw-grow" onClick={() => open(i)}>
          <Thumb value={o.value} /><span data-i18n-skip className="tw-grow">#{i + 1} {o.value.label || o.value.text || o.value.kind}</span>
        </button>
        <small>{who(roster, o.creator_id)}</small>
        <span className={'tw-decision is-' + o.decision}>{o.decision === 'approved' ? '已通过' : o.decision === 'rejected' ? '需修改' : '待审核'}</span>
        {result?.reason && <p data-i18n-skip>{result.reason}</p>}
      </div>
    })}</div>
    {rounds.data?.map(r => <details key={r.id} className="tw-diff">
      <summary>{when(r.created_at)} · {reviewNames[r.status]} · {who(roster, r.submitter_id)} → {who(roster, r.reviewer_id)} · {r.items.length}</summary>
      {r.note && <p data-i18n-skip>{r.note}</p>}
      {r.items.map((v, i) => <p key={v.output_version_id}>#{i + 1} {reviewNames[v.decision]} {v.decider_id && who(roster, v.decider_id)} {v.reason}</p>)}
    </details>)}
    {rounds.isError && <Blank error>{rounds.error.message}</Blank>}
    {submit && <Modal title={labels[submit]} close={() => ask(undefined)}>
      <form className="tw-form" onSubmit={e => { e.preventDefault(); void action() }}>
        {submit === 'send' && <>
          <p>只送审未通过的结果 · {awaiting.length}</p>
          <label>审核人<select required value={reviewer} onChange={e => pick(e.target.value)}>
            {!allowed.length && <option value="">请先指定其他审核人</option>}
            {allowed.map(m => <option data-i18n-skip value={m.user_id} key={m.user_id}>{m.name}{m.user_id === direct ? ' · ' + t('直属主管') : ''}</option>)}</select></label>
          <label>送审说明<textarea rows={3} maxLength={500} value={note} onChange={e => setNote(e.target.value)} /></label></>}
        {submit === 'reject' && <label>退回原因<textarea rows={3} maxLength={500} value={reason} required onChange={e => setReason(e.target.value)} /></label>}
        {submit === 'approve' && <p>确认通过所选结果 · {chosen.length}</p>}
        {submit === 'withdraw' && <p>撤回后可继续编辑，已通过的结果将保留。</p>}
        {submit === 'done' && <p>将当前版本的全部结果保存为交付包。</p>}
        <div className="tw-actions"><button type="button" className="tw-btn" onClick={() => ask(undefined)}>取消</button>
          <button className="tw-btn tw-primary" disabled={busy || submit === 'send' && !reviewer}>{labels[submit]}</button></div>
      </form>
    </Modal>}
  </div>
}
