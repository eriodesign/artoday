import { useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { Archive, ArrowLeft, ArrowUpRight, CalendarClock, Check, ChevronRight, CircleAlert, Download, FilePlus, GitBranch, Images, MessageSquare, Pencil, Plus, RefreshCw, RotateCcw } from 'lucide-react'
import { appWorkURL, teamGet, teamRequest, teamWrite, usePresence, useTeam, useTeamAction, useTeamQuery, workPath,
  type Campaign, type CloudDraft, type TeamGroups, type VersionDetail, type WorkDetail, type WorkEvent, type WorkNote, type WorkOutput } from '@/api/work'
import { AssetPicker } from '@/components/library/AssetPicker'
import type { LibraryAsset } from '@/api/library'
import http from '@/lib/http'
import { AddApp, WorkForm } from './WorkForm'
import { Blank, canChange, events, Face, Loading, Modal, person, RunMeter, State, when, who } from './common'
import { Discussion } from './Discussion'
import { OutputViewer, redoURL } from './OutputViewer'
import { TeamFiles } from './TeamFiles'
import { ReviewPanel } from './ReviewPanel'
import { Versions } from './Versions'

const tabs = { results: '结果', discussion: '批注', versions: '版本', review: '审核', files: '素材', runs: '生成记录', events: '操作记录' }
type Tab = keyof typeof tabs
type Inspector = { tab?: 'results' | 'discussion' | 'review'; close: () => void }
export function WorkView({ id, roster, inspector }: { id: string; roster: TeamGroups; inspector?: Inspector }) {
  const { data, isError, error } = useTeamQuery<WorkDetail>(workPath(id), true, 30000)
  usePresence(data?.id)
  if (isError) return <Blank error action={<Link to="/workspace" className="tw-btn">返回工作列表</Link>}>{error.message}</Blank>
  if (!data) return <Loading />
  return <Detail work={data} roster={roster} inspector={inspector} />
}
function Detail({ work, roster, inspector }: { work: WorkDetail; roster: TeamGroups; inspector?: Inspector }) {
  const { uid } = useTeam()
  const [params, set] = useSearchParams()
  const [localTab, choose] = useState<string | undefined>(inspector?.tab)
  const selected = (inspector ? localTab : params.get('tab')) || (work.status === 'review' ? 'review' : 'results')
  const switchTab = (tab: string) => inspector ? choose(tab) : set({ tab }, { replace: true })
  const tab: Tab = Object.hasOwn(tabs, selected) ? selected as Tab : 'results'
  const [modal, ask] = useState<'edit' | 'app' | 'block' | 'deliverable' | 'archive' | 'reopen' | 'remove'>()
  const [blocker, reason] = useState(work.blocker)
  const [index, show] = useState(-1)
  const [note, focus] = useState<WorkNote>()
  const [marked, mark] = useState<string[]>([])
  const [annotate, annotateBatch] = useState<WorkOutput[]>()
  const [viewing, pin] = useState<{ version?: string; outputs: WorkOutput[] }>()
  const { perform, busy } = useTeamAction()
  const { data: campaigns } = useTeamQuery<Campaign[]>('/campaigns', !!work.campaign_id)
  const { data: timeline } = useTeamQuery<WorkEvent[]>(workPath(work.id, '/events?limit=100'), tab === 'events')
  const snapshot = useTeamQuery<VersionDetail>(workPath(work.id, '/versions/' + note?.version_id), !!note?.version_id && note.version_id !== work.head_id)
  const owner = work.permissions.manage || work.assignee_id === uid
  const editable = work.permissions.edit && canChange(work)
  const proposal = !work.permissions.edit && canChange(work) && work.permissions.propose
  const group = roster.groups.find(g => g.id === work.group_id)
  const project = campaigns?.find(c => c.id === work.campaign_id)
  const members = [work.assignee_id, ...work.participants.map(m => m.user_id)]
  const close = () => ask(undefined)
  const status = (value: string) => perform(() => teamWrite(workPath(work.id),
    { revision: work.revision, status: value, blocker: value === 'blocked' ? blocker.trim() : '' }, 'PATCH'), close)
  const preview = (i: number) => {
    focus(undefined)
    pin(i < 0 ? undefined : { version: work.head_id, outputs: work.outputs })
    show(i)
  }
  const goto = (n: WorkNote) => {
    if (!n.output_version_id) {
      const app = work.instances.find(a => a.id === n.anchor.instance_id)
      if (app) window.location.assign(appWorkURL(work.id, app, { focus: n.anchor.key || '', note: n.id }))
      return
    }
    focus(n)
    pin({ version: n.version_id, outputs: work.outputs })
    show(work.outputs.findIndex(o => o.output_version_id === n.output_version_id))
  }
  const prior = note?.version_id && note.version_id !== work.head_id && snapshot.data
  const pinned = viewing && viewing.version !== work.head_id ? viewing : undefined
  const visible = prior ? prior.outputs : pinned?.outputs || work.outputs
  const shown = prior ? prior.outputs.findIndex(o => o.output_version_id === note?.output_version_id) : index
  const download = () => perform(async () => {
    const file = await http.get<any, Blob>(workPath(work.id, '/delivery/download'), { ...teamRequest(), responseType: 'blob', timeout: 120000 })
    const url = URL.createObjectURL(file)
    const a = document.createElement('a')
    a.download = work.title + '.zip'
    a.href = url
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 60000)
  })
  const choices = work.outputs.filter(o => marked.includes(o.output_version_id))
  const stale = choices.length !== marked.length
  const remove = () => perform(async () => {
    const instance = choices[0].instance_id
    const draft = await teamGet<CloudDraft>(workPath(work.id, '/draft?instance=' + instance))
    await teamWrite(workPath(work.id, '/versions'), { revision: work.revision, instance_id: instance,
      draft_revision: draft.revision, remove_output_version_ids: marked })
  }, () => { mark([]); close() })
  return <>
    {!inspector && <Link className="tw-back" to="/workspace"><ArrowLeft size={15} />全部工作</Link>}
    <div className="tw-page-heading tw-detail-head">
      <div className="tw-grow">
        <div className="tw-line tw-wrap"><State status={work.status} />{group && <small data-i18n-skip>{group.name}</small>}{project && <Link data-i18n-skip className="tw-link" to={'/campaigns/' + project.id}>{project.name}</Link>}
          {!!work.requires_review && <span className="tw-tag">需要审核</span>}{work.priority === 'urgent' && <em>紧急</em>}</div>
        <h1 data-i18n-skip>{work.title}</h1>
        <div className="tw-line tw-wrap tw-metadata">
          {members.map((id,i) => <Link key={id} className="tw-owner" to={'/team/members/' + id}>
            <Face member={person(roster, id)} />{who(roster, id)} {!i && <small>负责人</small>}</Link>)}
          {work.due_at && <small><CalendarClock size={14} />{when(work.due_at)}</small>}
          <small>{work.saved_at ? '最近保存' : '最近更新'} {when(work.saved_at || work.updated_at)}</small>
        </div>
      </div>
      <div className="tw-line tw-wrap tw-work-actions">
        {editable && <>
          <button className="tw-btn" onClick={() => ask('edit')}><Pencil size={15} />编辑工作</button>
          {work.status === 'blocked' || work.status === 'todo'
            ? <button className="tw-btn" disabled={busy} onClick={() => status('active')}>{work.status === 'todo' ? '开始工作' : '解除受阻'}</button>
            : <button className="tw-btn" onClick={() => ask('block')}><CircleAlert size={15} />报告受阻</button>}
          {tab !== 'review' && <button className="tw-btn tw-primary" onClick={() => switchTab('review')}>
            {work.requires_review ? '提交审核' : '完成或送审'}</button>}
        </>}
        {work.delivery_id && <button className="tw-btn tw-primary" onClick={download} disabled={busy}><Download size={15} />下载交付包</button>}
        {owner && ['done', 'archived'].includes(work.status) &&
          <button className="tw-btn" onClick={() => ask('reopen')}><RotateCcw size={15} />重新打开</button>}
        {owner && work.status === 'done' && <button className="tw-btn" onClick={() => ask('archive')}><Archive size={15} />归档</button>}
      </div>
    </div>
    {work.status === 'blocked' && <div data-i18n-skip className="tw-warning"><CircleAlert size={16} />{work.blocker}</div>}
    {work.brief && <p data-i18n-skip className="tw-brief">{work.brief}</p>}
    <div className="tw-instances">
      {work.instances.map(i => i.app_id === 'run-result'
        ? <Link key={i.id} className="tw-instance" to={i.app_path} onClick={inspector?.close}><Images size={18} />查看原任务<ArrowUpRight size={16} /></Link>
        : <Link key={i.id} className="tw-instance" to={appWorkURL(work.id, i, { proposal: proposal && !i.project_id ? '1' : '' })}>
        {proposal && !i.project_id ? <GitBranch size={18} /> : <Images size={18} />}
        <div className="tw-grow"><b>{i.label}</b><small>{i.project_id ? '打开画布' : proposal ? '另做提案' : editable ? '继续编辑' : '查看应用参数'}</small></div>
        <ArrowUpRight size={16} /></Link>)}
      {editable && <button className="tw-instance tw-new" onClick={() => ask('app')}><Plus size={16} />关联应用</button>}
    </div>
    <div className="tw-work-layout">
      <section className="tw-box tw-tab-body">
        <div className="tw-tabs tw-tab-nav">
          {Object.entries(tabs).map(([id, text]) => <button key={id} aria-pressed={tab === id} onClick={() => switchTab(id)}>
            {text}{id === 'discussion' && !!work.unresolved && ' ' + work.unresolved}{id === 'results' && !!work.output_count && ' ' + work.output_count}</button>)}
        </div>
        {tab === 'results' && <>
          <div className="tw-between tw-wrap tw-toolbar">
            <h2>当前结果 <small>{work.outputs.length}</small></h2>
            <div className="tw-line tw-wrap">
              {stale && <button className="tw-btn tw-small" onClick={() => mark([])}>结果已更新，重新选择</button>}
              {editable && !!choices.length && !stale && <button className="tw-btn tw-small" onClick={() => ask('remove')}>移出所选</button>}
              {!!choices.length && !stale && <button className="tw-btn tw-small" onClick={() => annotateBatch(choices)}><MessageSquare size={14} />批注所选 {choices.length}</button>}
              {editable && !!work.instances.length && <button className="tw-btn tw-small" onClick={() => ask('deliverable')}><FilePlus size={14} />添加结果</button>}
            </div>
          </div>
          {work.run_status === 'awaiting_copy' && <Link className="tw-progress" to={'/apps/runs/' + work.run_id}>文案待确认<ChevronRight size={14} /></Link>}
          {['running', 'queued'].includes(work.run_status || '') && <Link className="tw-progress" to={'/apps/runs/' + work.run_id}>正在生成<RunMeter {...work} /><ChevronRight size={14} /></Link>}
          {!work.outputs.length && <Blank>打开应用开始创作，生成结果会保存在这里。</Blank>}
          <div className="tw-output-grid">{work.outputs.map((o, i) => {
            const v = o.value
            const redo = redoURL(work, o)
            return <div className="tw-result" key={o.output_version_id}>
              <button className="tw-output" aria-label={'#' + (i + 1)} onClick={() => preview(i)}>
                {v.kind === 'image' ? <img loading="lazy" src={v.url} alt={v.label || ''} /> : v.kind === 'video'
                  ? <video src={v.url} poster={v.poster_url} preload="metadata" /> : <span data-i18n-skip>{v.text}</span>}
              </button>
              <input aria-label={'选择 #' + (i + 1)} type="checkbox" checked={marked.includes(o.output_version_id)}
                onChange={e => mark(e.target.checked ? [...marked, o.output_version_id] : marked.filter(id => id !== o.output_version_id))} />
              <div className="tw-between"><small>#{i + 1} · {who(roster, o.creator_id)}</small>
                {o.decision !== 'pending' && <span className={'tw-decision is-' + o.decision}>{o.decision === 'approved' ? '已通过' : '需修改'}</span>}
                {redo && <Link className="tw-icon" title="只重做这一项" aria-label={'只重做这一项 #' + (i + 1)} to={redo}><RefreshCw size={14} /></Link>}
              </div>
            </div>
          })}</div>
        </>}
        {tab === 'discussion' && <Discussion work={work} roster={roster} onSelect={goto} />}
        {tab === 'versions' && <Versions work={work} roster={roster} />}
        {tab === 'review' && <ReviewPanel key={work.revision} work={work} roster={roster} open={preview} />}
        {tab === 'files' && <TeamFiles work={work.id} editable={editable} />}
        {tab === 'runs' && (!work.runs.length ? <Blank>暂无生成记录</Blank> : work.runs.map(r => <Link className="tw-project" key={r.id} to={'/apps/runs/' + r.id}>
          <Face member={person(roster, r.user_id)} /><div className="tw-grow"><b data-i18n-skip>{r.title}</b>
            <small>{who(roster, r.user_id)} · {when(r.created_at)}</small></div>{String(r.status) === 'awaiting_copy' ? <small>文案待确认</small> : <RunMeter {...r} />}<ChevronRight size={14} /></Link>))}
        {tab === 'events' && timeline?.map(e => <div key={e.id} className="tw-project">
          <Face member={person(roster, e.actor_id)} /><div className="tw-grow"><b>{who(roster, e.actor_id)} · {events[e.kind] || e.kind}</b>
            {e.agent && <small>{e.agent}</small>}{e.detail && <p data-i18n-skip>{e.detail}</p>}</div><small>{when(e.created_at)}</small></div>)}
      </section>
      {tab !== 'discussion' && <aside className="tw-box tw-side-discuss">
        <h2><MessageSquare size={16} />批注</h2>
        <Discussion work={work} roster={roster} onSelect={goto} />
      </aside>}
    </div>
    {modal === 'app' && <AddApp work={work} close={close} />}
    {modal === 'edit' && <WorkForm work={work} roster={roster} close={close} />}
    {modal === 'deliverable' && <AddOutput work={work} close={close} />}
    {modal === 'block' && <Modal title="报告受阻" close={close}>
      <div className="tw-form"><label>受阻原因<textarea rows={3} autoFocus maxLength={500} value={blocker} onChange={e => reason(e.target.value)} /></label>
        <button className="tw-btn tw-primary" disabled={busy || !blocker.trim()} onClick={() => status('blocked')}>确认</button></div>
    </Modal>}
    {(modal === 'archive' || modal === 'reopen') && <Modal title={modal === 'archive' ? '归档' : '重新打开'} close={close}>
      <p data-i18n-skip>{work.title}</p><div className="tw-actions"><button className="tw-btn" onClick={close}>取消</button>
        <button className="tw-btn tw-primary" disabled={busy} onClick={() => status(modal === 'archive' ? 'archived' : 'active')}>确认</button></div>
    </Modal>}
    {modal === 'remove' && <Modal title="移出所选" close={close}>
      <p>从当前交付中移出 {marked.length} 项，历史版本和批注将保留。</p>
      <div className="tw-actions"><button className="tw-btn" onClick={close}>取消</button>
        <button className="tw-btn tw-primary" disabled={busy || stale || !choices.length} onClick={remove}>{stale ? '结果已更新，重新选择' : '移出所选'}</button></div>
    </Modal>}
    {annotate && <Modal title="批注所选" close={() => annotateBatch(undefined)}>
      <Discussion work={work} roster={roster} selected={annotate} onPosted={() => { mark([]); annotateBatch(undefined) }} />
    </Modal>}
    {shown >= 0 && visible[shown] && <OutputViewer key={visible[shown].output_version_id} work={work} roster={roster} index={shown}
      version={prior ? prior.id : pinned?.version} outputs={visible} initial={note} close={() => preview(-1)}
      change={i => { if (prior) pin({ version: prior.id, outputs: prior.outputs }); focus(undefined); show(i) }} />}
  </>
}

function AddOutput({ work, close }: { work: WorkDetail; close: () => void }) {
  const [files, choose] = useState<LibraryAsset[]>([])
  const [text, type] = useState('')
  const [picker, pick] = useState(false)
  const [instance, select] = useState(work.instances[0].id)
  const [target, change] = useState('')
  const { perform, busy } = useTeamAction()
  const submit = () => perform(async () => {
    const draft = await teamGet<CloudDraft>(workPath(work.id, '/draft?instance=' + instance))
    const outputs: { kind: string; label?: string; url?: string; text?: string; target_output_id?: string }[] =
      files.map(f => ({ kind: f.type, url: f.url, label: f.name }))
    if (text.trim()) outputs.push({ kind: 'text', text })
    if (target && outputs.length === 1) outputs[0].target_output_id = target
    await teamWrite(workPath(work.id, '/versions'), { revision: work.revision, instance_id: instance, draft_revision: draft.revision, outputs })
  }, close)
  return <Modal title="添加结果" close={close}>
    <div className="tw-form">
      <label>应用<select value={instance} onChange={e => { select(e.target.value); change('') }}>
        {work.instances.map(a => <option key={a.id} value={a.id}>{a.label}</option>)}</select></label>
      <label>交付文字<textarea value={text} rows={4} onChange={e => type(e.target.value)} /></label>
      <button className="tw-btn" onClick={() => pick(true)}><Images size={15} />从素材库选择 {files.length || ''}</button>
      {files.length + Number(!!text.trim()) === 1 && <label>替换结果<select value={target} onChange={e => change(e.target.value)}>
        <option value="">新增</option>{work.outputs.map((o, i) => o.instance_id === instance && <option key={o.id} value={o.id}>#{i + 1} {o.value.label}</option>)}</select></label>}
      <small>此素材将对团队成员可见，可在其他工作中使用。</small>
      <button className="tw-btn tw-primary" disabled={busy || !files.length && !text.trim()} onClick={submit}>保存版本</button>
    </div>
    <AssetPicker open={picker} onOpenChange={pick} max={20} onPick={choose} />
  </Modal>
}
