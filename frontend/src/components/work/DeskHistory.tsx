import { useDeferredValue, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { ArrowUpRight, History, MessageSquare, Search, X } from 'lucide-react'
import { teamWrite, useTeam, useTeamAction, useTeamQuery, workPath, type Campaign, type TeamGroups, type WorkDetail, type WorkOutput, type WorkStatus } from '@/api/work'
import type { FlowRunStatus } from '@/api/flows'
import { runStatusInfo } from '@/components/flows/RunParts'
import { trailApps } from '@/components/market/Trail'
import { Blank, Face, Loading, Modal, Paginator, person, RunMeter, Thumb, when, who } from './common'
import { ImageReview, ImageStrip, type Picture, type Tile } from './ImageReview'
import { OutputViewer } from './OutputViewer'
import type { Inspect } from './WorkspaceDesk'

type Task = {
  id: string; user_id: string; app_id: string; title: string; created_at: string; status: FlowRunStatus
  images?: Tile[]; preview?: string; result_count?: number; campaign_id?: string; work_id?: string; work_title?: string; work_status?: WorkStatus; project_id?: string; project_name?: string
  total: number; done_count: number; failed_count: number
}
type Preview = { status: FlowRunStatus; can_review_images?: boolean; user_id: string; title: string } & (
  { work_id: string; version_id?: string; outputs: (WorkOutput & Picture)[] } |
  { work_id?: null; can_import: boolean; outputs: Picture[] }
)
const limit = 20
const appName = (id: string) => id.startsWith('market:') ? trailApps.get(id.slice(7))?.title || '应用' :
  id.startsWith('media:') ? '媒体工具' : id.startsWith('tpl:') ? '自定义应用' :
    id.startsWith('talent:') ? '模特生成' : id === 'set-model-swap' ? '组图换模特' : '应用任务'
const statusName = (status: FlowRunStatus) => String(status) === 'awaiting_copy' ? '文案待确认' : runStatusInfo(status).label

export function DeskHistory({ roster, projects, inspect }: { roster: TeamGroups; projects: Campaign[]; inspect: Inspect }) {
  const { workspace } = useTeam()
  const [params, set] = useSearchParams()
  const get = (k: string) => params.get(k) || ''
  const [input, type] = useState('')
  const q = useDeferredValue(input.trim())
  const offset = Math.max(0, Number(get('offset')) || 0)
  const task = get('run')
  const update = (changes: Record<string, string>) => {
    const next = new URLSearchParams(window.location.search)
    if (!('run' in changes)) next.delete('offset')
    for (const [key, value] of Object.entries(changes)) if (value) next.set(key, value); else next.delete(key)
    set(next, { replace: true, preventScrollReset: true })
  }
  const query = new URLSearchParams({
    images: '1', q, state: get('state'), campaign: get('campaign_id'), work: get('work'), user: get('user'), app: get('app'),
    limit: String(limit), offset: String(offset),
  })
  const result = useTeamQuery<{ total: number; items: Task[] }>('/team/history?' + query, true, 15000)
  const data = result.data
  const open = (run: string, image = '') => update({ run, image })
  const close = () => open('')
  const openTask = (item: Task) => open(item.id, item.images?.find(i => i.state === 'changes')?.key || item.images?.[0]?.key)
  return <>
    <div className="desk-tools">
      <select value={get('state')} aria-label="任务状态" onChange={e => update({ state: e.target.value })}>
        <option value="">全部任务</option><option value="active">生成中</option><option value="done">已完成</option>
        <option value="changes">需修改</option><option value="attention">失败与待处理</option><option value="unlinked">未关联工作</option>
      </select>
      <select value={get('user')} aria-label="操作人" onChange={e => update({ user: e.target.value })}>
        <option value="">全部操作人</option>{roster.members.map(m => <option key={m.user_id} value={m.user_id} data-i18n-skip>{m.name}</option>)}
      </select>
      {!get('work') && <select value={get('campaign_id')} aria-label="业务项目" onChange={e => update({ campaign_id: e.target.value })}>
        <option value="">全部业务项目</option>{projects.map(p => <option key={p.id} data-i18n-skip value={p.id}>{p.name}</option>)}
      </select>}
      {get('work') && <button className="tw-btn" onClick={() => update({ work: '' })}>仅此工作<X size={14} /></button>}
      {get('app') && <button className="tw-btn" onClick={() => update({ app: '' })}>{appName(get('app'))}<X size={14} /></button>}
      <label className="tw-search"><Search size={15} /><input type="search" value={input} placeholder="搜索任务、工作或画布"
        onChange={e => { type(e.target.value); if (offset) update({ offset: '' }) }} /></label>
    </div>
    <section className="tw-box desk-list">
      <div className="tw-section-heading"><h2>{workspace.group_space ? '团队共享任务' : workspace.common ? '全员共享任务' : '任务历史'} <small>{data?.total ?? ''}</small></h2>
        <Link className="tw-link" to="/tasks">我的任务中心<ArrowUpRight size={14} /></Link>
      </div>
      {result.isError ? <Blank error action={<button className="tw-btn" onClick={() => result.refetch()}>重新加载</button>}>{result.error.message}</Blank>
        : !data ? <Loading /> : !data.items.length ? <Blank>{workspace.group_space ? '团队空间暂无共享任务，成员各自创建的任务请在对应工作空间查看' : '当前范围暂无任务'}</Blank> : data.items.map(item =>
          <div key={item.id} className="ir-task"><div className="desk-row">
            <button className="desk-main" onClick={() => openTask(item)}>
              {item.images?.length ? null : item.preview ? <Thumb value={{ kind: 'image', url: item.preview }} /> : <History size={19} />}
              <div><b data-i18n-skip>{item.title || appName(item.app_id)}</b>
                <small>{!!item.result_count && <>{item.result_count} 个结果 · </>}{item.work_title || item.project_name || projects.find(p => p.id === item.campaign_id)?.name || '独立任务'} · {when(item.created_at)}</small></div>
            </button>
            <button className="desk-app" onClick={() => update({ app: item.app_id })}>{appName(item.app_id)}</button>
            <span className="desk-owner" data-i18n-skip><Face member={person(roster, item.user_id)} />{who(roster, item.user_id)}</span>
            <span className="desk-status"><ReviewProgress task={item} /></span>
            <div className="desk-actions">
              {!item.images?.length && item.work_id && <button className="tw-link" onClick={() => inspect(item.work_id!, 'discussion')}><MessageSquare size={14} />批注</button>}
              {!item.images?.length && item.work_id && item.work_status === 'review' && <button className="tw-link" onClick={() => inspect(item.work_id!, 'review')}>审核</button>}
              <button className="tw-btn" onClick={() => openTask(item)}>{item.images?.length ? '查看图片' : '查看任务'}</button>
            </div>
          </div>
          {!!item.images?.length && <ImageStrip tiles={item.images} select={image => open(item.id, image)} />}
        </div>)}
      <Paginator limit={limit} total={data?.total || 0} offset={offset} set={n => update({ offset: String(n) })} />
    </section>
    {task && <TaskInspector key={task} id={task} selected={get('image')} select={key => open(task, key)} task={data?.items.find(t => t.id === task)} roster={roster} projects={projects}
      close={close} inspect={(id, tab) => { close(); inspect(id, tab) }} />}
  </>
}

function ReviewProgress({ task }: { task: Task }) {
  if (!task.images?.length || task.status !== 'done' || task.failed_count) return <>{statusName(task.status)}{task.total > 1 && <RunMeter {...task} />}</>
  const changes = task.images.filter(i => i.state === 'changes').length
  if (changes) return <span className="ir-decision" data-state="changes">{changes} 张需修改</span>
  const approved = task.images.filter(i => i.state === 'approved').length
  if (approved) return <span className="ir-decision" data-state="approved">{approved} / {task.images.length} 已通过</span>
  return <>{statusName(task.status)}</>
}

function TaskInspector({ id, task, inspect, projects, close, roster, selected, select }: {
  selected: string; select: (key: string) => void
  id: string; task?: Task; inspect: Inspect; projects: Campaign[]; close: () => void; roster: TeamGroups
}) {
  const { workspace } = useTeam()
  const { busy, perform } = useTeamAction()
  const path = '/team/history/' + id
  const { data, isError, error } = useTeamQuery<Preview>(path, true, 15000)
  const detail = useTeamQuery<WorkDetail>(workPath(data?.work_id || ''), !!data?.work_id)
  const [index, view] = useState(-1)
  const [campaign, group] = useState(task?.campaign_id || '')
  const [confirm, ask] = useState(false)
  const [all, showAll] = useState(false)
  const pictures: Picture[] = data?.outputs.filter(o => !!o.image_key) || []
  const linked = data?.work_id
  const add = () => {
    let work = ''
    void perform(async () => {
      work = (await teamWrite<{ id: string }>(path + '/work', { campaign_id: campaign || undefined })).id
    }, () => inspect(work, 'results'))
  }
  const save = data && 'can_import' in data && data.can_import
    ? <button className="tw-link" onClick={() => ask(true)}>另存为工作</button> : null
  return <Modal title={data?.title || task?.title || '任务结果'} wide close={close}>
    {isError ? <Blank error>{error.message}</Blank> : !data ? <Loading /> : <>
      {pictures.length > 0 && !all ? <ImageReview path={path} roster={roster} pictures={pictures} selected={selected} select={select}
        author={data.user_id} manager={!!data.can_review_images} linked={!!linked} tools={image => <>
          {data.outputs.length > pictures.length && <button className="tw-link" onClick={() => showAll(true)}>全部结果</button>}
          {linked && <button className="tw-link" disabled={!detail.data} onClick={() => view(data.outputs.findIndex(o => o.image_key === image.image_key))}>工作批注</button>}
          {linked && <button className="tw-link" onClick={() => inspect(linked, 'review')}>工作审核</button>}
          {task?.project_id && <Link to={'/projects/' + task.project_id + '/workflow'} className="tw-link">打开画布</Link>}
          {save}
        </>} /> : <>
      <div className="tw-between tw-wrap">
        <div className="tw-line tw-wrap"><span className="tw-tag">{statusName(data.status)}</span>
          {task && <small>{who(roster, task.user_id)} · {when(task.created_at)} · {appName(task.app_id)}</small>}
        </div>
        <div className="tw-line tw-wrap">
          {task?.project_id && <Link to={'/projects/' + task.project_id + '/workflow'} className="tw-btn">打开画布</Link>}
          {linked ? <>
            <button className="tw-btn" onClick={() => inspect(linked, 'discussion')}>工作批注</button>
            <button className="tw-btn tw-primary" onClick={() => inspect(linked, 'review')}>查看工作审核</button>
          </> : save}
        </div>
      </div>
      {!data.outputs.length ? <Blank>暂无可展示的任务结果</Blank> :
        <div className="desk-output">{data.outputs.map(({ value }, i) => <div key={i}>
          {value.kind === 'video' ? <video src={value.url} controls preload="metadata" /> :
            value.kind === 'image' ? <button onClick={() => { select(data.outputs[i].image_key || ''); showAll(false) }}><img loading="lazy" src={value.url} alt={'结果 ' + (i + 1)} /></button> :
              <p data-i18n-skip>{value.text || value.label}</p>}
          {linked && <button className="tw-btn" disabled={!detail.data} onClick={() => view(i)}>批注此结果</button>}
        </div>)}</div>}
      </>}
      {detail.isError && <Blank error>{detail.error.message}</Blank>}
      {data.work_id && detail.data && index >= 0 && data.outputs[index] && <OutputViewer work={detail.data} roster={roster} index={index}
        outputs={data.outputs} version={data.version_id} change={view} close={() => view(-1)} />}
      {confirm && <Modal title="将结果保存为工作" close={() => ask(false)}>
        <div className="tw-form">
          <p>这次任务的交付结果将保存到「{workspace.name}」，空间内所有成员都可以查看和批注。原始参数与扣费记录保持私有。</p>
          <label>业务项目<select value={campaign} onChange={e => group(e.target.value)}>
            <option value="">{projects.some(p => p.is_default) ? '使用团队默认项目' : '暂不归类'}</option>{projects.map(p => <option key={p.id} value={p.id} data-i18n-skip>{p.name}</option>)}
          </select></label>
          <button disabled={busy} className="tw-btn tw-primary" onClick={add}>确认创建工作</button>
        </div>
      </Modal>}
    </>}
  </Modal>
}
