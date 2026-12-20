import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Check, CornerDownRight, MessageSquare, RotateCcw, Send, X } from 'lucide-react'
import { useTeam, useTeamAction, useTeamQuery, workPath, teamWrite, type Anchor, type TeamGroups, type WorkDetail, type WorkNote, type WorkOutput } from '@/api/work'
import { Blank, canChange, Choices, Face, person, when, who } from './common'

const anchorNames: Record<Anchor['kind'], string> = {
  work: '整项工作', output: '当前结果', point: '标点', rect: '矩形', stroke: '画笔', time: '时间点', quote: '引用文字',
  node: '画布节点', row: '表格行', field: '应用参数',
}
const anchored = (a: Anchor) => {
  if (a.kind === 'time') return (a.start || 0).toFixed(1) + 's' + (a.end ? ' – ' + a.end.toFixed(1) + 's' : '')
  return anchorNames[a.kind] + (a.key ? ' · ' + a.key : '') + (a.quote ? ' “' + a.quote + '”' : '')
}

type Props = {
  work: WorkDetail; roster: TeamGroups; output?: WorkOutput; instance?: string; fields?: string[]; anchor?: Anchor
  version?: string; onSelect?: (note: WorkNote) => void; onPosted?: () => void; selected?: WorkOutput[]
}
export function discussionURL(work: string, output = '', offset = 0, open = false) {
  return workPath(work, '/comments?limit=100&offset=' + offset + (output ? '&output=' + output : '') + (open ? '&open=1' : ''))
}

export function Discussion({ work, roster, output, instance, fields, anchor, version, onSelect, onPosted, selected = [] }: Props) {
  const { uid } = useTeam()
  const { perform, busy } = useTeamAction()
  const [params] = useSearchParams()
  const [text, setText] = useState('')
  const [reply, setReply] = useState<WorkNote>()
  const [required, must] = useState(false)
  const [assigned, assign] = useState('')
  const [mentions, mention] = useState<string[]>([])
  const [kind, choose] = useState<Anchor['kind']>('work')
  const [key, locate] = useState('')
  const [openOnly, filter] = useState(false)
  const [offset, page] = useState(0)
  const id = params.get('note')
  const base = workPath(work.id, '/comments')
  const { data = [], isError, error } = useTeamQuery<WorkNote[]>(discussionURL(work.id, output?.output_version_id, offset, openOnly))
  const numberOf = (note: WorkNote) => work.outputs.findIndex(o => o.output_version_id === note.output_version_id) + 1
  const visible = data.filter(n => !n.parent_id && (!openOnly || n.status !== 'resolved') &&
    (!output || n.output_version_id === output.output_version_id))
  const important = (work.permissions.review || work.assignee_id === uid) && !['done', 'archived'].includes(work.status)
  const inst = instance || work.instance_id
  const reference: Anchor = anchor || (output || selected.length ? { kind: 'output' } : kind === 'work'
    ? { kind: 'work' } : { kind, key, instance_id: inst })
  const submit = () => perform(async () => {
    await teamWrite(base, {
      body: text, parent_id: reply?.id, version_id: version || work.head_id, output_version_id: output?.output_version_id,
      output_version_ids: !reply && selected.length ? selected.map(o => o.output_version_id) : undefined,
      required: !reply && required, anchor: reference, assignee_id: assigned, mentions,
    })
  }, () => {
    setText('')
    setReply(undefined)
    mention([])
    assign('')
    must(false)
    locate('')
    choose('work')
    onPosted?.()
  })
  useEffect(() => {
    if (id && data.find(n => n.id === id)) document.getElementById('note-' + id)?.scrollIntoView({ block: 'nearest' })
  }, [id, data.length])
  return <div className="tw-discussion">
    <form className="tw-form tw-compose" onSubmit={e => { e.preventDefault(); void submit() }}>
      {reply ? <div className="tw-between"><small>回复 {who(roster, reply.creator_id)}</small>
        <button type="button" className="tw-icon" aria-label="取消回复" onClick={() => setReply(undefined)}><X size={14} /></button></div>
        : output || anchor || !!selected.length ? <small>{anchored(reference)}{selected.length > 0 && ' · ' + selected.length}</small>
          : inst && <div className="tw-line">
            <select aria-label="批注位置" value={kind} onChange={e => { choose(e.target.value as Anchor['kind']); locate('') }}>
              {(['work', 'field', 'row', 'node'] as const).map(k => <option key={k} value={k}>{anchorNames[k]}</option>)}</select>
            {kind !== 'work' && <input aria-label="定位" list="tw-note-fields" required value={key} onChange={e => locate(e.target.value)} placeholder={kind === 'row' ? '行号' : '参数名或节点 ID'} />}
            <datalist id="tw-note-fields">{fields?.map(k => <option key={k} value={k} />)}</datalist>
          </div>}
      <textarea className="tw-text" rows={3} required maxLength={2000} value={text} placeholder="写下批注或修改建议" onChange={e => setText(e.target.value)} />
      <div className="tw-between tw-wrap"><details className="tw-mentions">
        <summary>@ 提及 {mentions.length || ''}</summary>
        <Choices selected={mentions} members={roster.members.filter(m => m.user_id !== uid)} onChange={mention} />
      </details>
        {!reply && <select aria-label="指派处理人" value={assigned} onChange={e => assign(e.target.value)}>
          <option value="">指派处理人</option>
          {roster.members.filter(m => m.role !== 'viewer').map(m => <option data-i18n-skip key={m.user_id} value={m.user_id}>{m.name}</option>)}
        </select>}
      </div>
      <div className="tw-between">
        {important && !reply && <label className="tw-check"><input type="checkbox" checked={required} onChange={e => must(e.target.checked)} />必须解决</label>}
        <span className="tw-space" />
        <button className="tw-btn tw-primary tw-small" disabled={!text.trim() || busy}><Send size={13} />发送</button>
      </div>
    </form>
    <div className="tw-section-heading"><b>讨论 {visible.length}</b>
      <label className="tw-check"><input type="checkbox" checked={openOnly} onChange={e => { filter(e.target.checked); page(0) }} />仅未解决</label></div>
    {isError ? <Blank error>{error.message}</Blank> : !visible.length && <Blank>暂无批注</Blank>}
    {visible.map(n => {
      const replies = data.filter(r => r.parent_id === n.id).reverse()
      const allow = work.permissions.edit || work.permissions.review || !n.required && n.creator_id === uid || n.assignee_id === uid
      const change = (status: string) => perform(() => teamWrite(base + '/' + n.id, { status }, 'PATCH'))
      const resolved = n.status === 'resolved'
      return <article className={'tw-note' + (resolved ? ' is-resolved' : '')} key={n.id} id={'note-' + n.id}>
        <div className="tw-line"><Face member={person(roster, n.creator_id)} /><b data-i18n-skip>{who(roster, n.creator_id)}</b><small>{when(n.created_at)}</small>
          <span className="tw-space" />{!!n.required && <em>必须解决</em>}</div>
        <button className="tw-anchor" disabled={!onSelect} onClick={() => onSelect?.(n)}>
          {numberOf(n) > 0 ? '#' + numberOf(n) + ' · ' : n.output_version_id ? '历史版本 · ' : ''}{anchored(n.anchor)}
        </button>
        <p data-i18n-skip>{n.mentions.map(m => <strong key={m}>@{who(roster, m)} </strong>)}{n.body}</p>
        {n.assignee_id && <small>处理人 · {who(roster, n.assignee_id)}</small>}
        {replies.map(r => <p data-i18n-skip key={r.id} className="tw-reply" id={'note-' + r.id}>
          <CornerDownRight size={12} /><b data-i18n-skip>{who(roster, r.creator_id)}</b> {r.body}</p>)}
        <div className="tw-line tw-note-actions">
          <button className="tw-link" onClick={() => { setReply(n); document.querySelector<HTMLTextAreaElement>('.tw-compose textarea')?.focus() }}>
            <MessageSquare size={13} />回复</button>
          {n.status === 'working' && <small>处理中</small>}
          {allow && n.status === 'open' && <button className="tw-link" disabled={busy} onClick={() => change('working')}>开始处理</button>}
          {allow && (!resolved || canChange(work)) && <button className="tw-link" disabled={busy} onClick={() => change(resolved ? 'open' : 'resolved')}>
            {resolved ? <><RotateCcw size={13} />重新打开</> : <><Check size={13} />解决</>}
          </button>}
          {resolved && <small>已解决</small>}
        </div>
      </article>
    })}
    {(offset > 0 || visible.length >= 100) && <div className="tw-pages">
      <button className="tw-btn" disabled={!offset} onClick={() => page(offset - 100)}>上一页</button>
      <button className="tw-btn" disabled={visible.length < 100} onClick={() => page(offset + 100)}>下一页</button>
    </div>}
  </div>
}
