import { createProject } from '@/api/projects'
import http from '@/lib/http'
import { useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { ArrowUpRight, Check, GitBranch, History, RotateCcw } from 'lucide-react'
import { appWorkURL, teamGet, teamWrite, useTeamAction, useTeamQuery, workPath, type CloudDraft, type TeamGroups, type VersionDetail, type WorkDetail, type WorkVersion, type WorkOutput } from '@/api/work'
import { changedFields, fieldName } from '@/lib/workDraft'
import { Blank, canChange, Loading, Modal, Thumb, when, who } from './common'
import { OutputViewer } from './OutputViewer'

const kinds: Record<string, string> = {
  removed: '移出结果', canvas: '画布快照', backup: '草稿备份', imported: '从个人空间复制', checkpoint: '手动保存', submitted: '生成前快照', generated: '生成结果', proposal: '提案', proposal_run: '提案快照', adopted: '采纳版本',
}
function Slot({ output }: { output?: WorkOutput }) {
  if (!output) return <span>—</span>
  const v = output.value
  return v.kind === 'image' ? <img loading="lazy" src={v.url} alt={v.label || ''} /> :
    v.kind === 'video' ? <video src={v.url} controls /> : <p data-i18n-skip>{v.text}</p>
}
function Compare({ before, after }: { before?: WorkOutput; after?: WorkOutput }) {
  const [split, change] = useState(50)
  if (before?.value.kind !== 'image' || after?.value.kind !== 'image') return <div className="tw-two tw-before-after">
    <div><small>当前版本</small><Slot output={before} /></div>
    <div><small>所选版本</small><Slot output={after} /></div></div>
  return <div className="tw-compare">
    <div><Slot output={before} /></div>
    <div style={{ clipPath: 'inset(0 0 0 ' + split + '%)' }}><Slot output={after} /></div>
    <span style={{ left: split + '%' }} />
    <b>当前版本</b><b>所选版本</b>
    <input type="range" min={0} max={100} aria-label="拖动对比" value={split} onChange={e => change(+e.target.value)} />
  </div>
}

function fieldText(value: unknown): string {
  if (value === undefined || value === null) return '—'
  if (Array.isArray(value)) return value.map(fieldText).join('、') || '—'
  if (typeof value === 'object') {
    const v = value as Record<string, unknown>
    if (v.kind === 'image' || v.kind === 'video') return String(v.label || v.kind)
    return JSON.stringify(value, (_, x) => typeof x === 'string' && x.startsWith('/storage/') ? '…' : x)
  }
  return String(value)
}

export function Versions({ work, roster }: { work: WorkDetail; roster: TeamGroups }) {
  const [params, set] = useSearchParams()
  const [offset, page] = useState(0)
  const list = useTeamQuery<WorkVersion[]>(workPath(work.id, '/versions?limit=40&offset=' + offset))
  const [selected, select] = useState<string[]>([])
  const [compare, pick] = useState('')
  const [preview, open] = useState(-1)
  const [confirm, ask] = useState<'all' | 'some' | 'form'>()
  const { perform, busy } = useTeamAction()
  const source = params.get('version') || list.data?.find(v => v.id !== work.head_id && !['submitted', 'proposal_run'].includes(v.kind))?.id || list.data?.[0]?.id
  const version = useTeamQuery<VersionDetail>(workPath(work.id, '/versions/' + source), !!source)
  const v = version.data
  const instance = work.instances.find(i => i.id === v?.instance_id)
  const currentDraft = useTeamQuery<CloudDraft>(workPath(work.id, '/draft?instance=' + instance?.id), !!instance)
  const diff = v && currentDraft.data ? changedFields(currentDraft.data.draft, v.draft) : []
  const changed = v?.outputs.filter(after => !work.outputs.some(before => before.output_version_id === after.output_version_id)) || []
  const removed = v ? work.outputs.filter(o => !v.outputs.some(other => other.id === o.id)) : []
  const active = v?.outputs.find(o => o.id === compare) || changed[0] || v?.outputs[0]
  const copyCanvas = () => perform(async () => {
    if (!v || v.kind !== 'canvas') return
    const { canvas_json } = await teamGet<{ canvas_json: unknown }>(workPath(work.id, '/versions/' + v.id + '/canvas'))
    const project = await createProject({ name: (instance?.label || work.title).slice(0, 102) + ' · 副本' })
    const path = '/projects/' + project.id + '/canvas'
    const canvas = await http.get<unknown, { id: string; revision: string }>(path)
    await http.post(path + '/save', { canvas_id: canvas.id, base_revision: canvas.revision, canvas_json })
    window.location.assign('/projects/' + project.id + '/workflow')
  })
  const adopt = () => perform(async () => {
    if (!v || !confirm || !currentDraft.data) return
    await teamWrite(workPath(work.id, '/versions/' + v.id + '/adopt'), {
      revision: work.revision, draft_revision: currentDraft.data.revision, all: confirm === 'all',
      include_draft: confirm !== 'some', output_ids: confirm === 'some' ? selected : [],
    })
  }, () => { ask(undefined); select([]); set({ tab: 'results' }) })
  if (list.isError) return <Blank error>{list.error.message}</Blank>
  if (!list.data) return <Loading />
  if (!list.data.length) return <Blank>在应用内保存版本或生成结果后，可在这里对比。</Blank>
  return <div className="tw-history">
    <div className="tw-version-list">{list.data.map(item => (
      <button key={item.id} aria-pressed={item.id === source} onClick={() => {
        pick(''); select([]); set({ tab: 'versions', version: item.id }, { replace: true })
      }}>
        {item.kind === 'proposal' ? <GitBranch size={15} /> : <History size={15} />}
        <span className="tw-grow"><b>{kinds[item.kind]} {work.head_id === item.id && <span className="tw-tag">当前</span>}</b>
          <small>{who(roster, item.creator_id)} · {when(item.created_at)}</small>
          {item.note && <span data-i18n-skip>{item.note}</span>}</span>
      </button>
    ))}
      {(offset || list.data.length >= 40) ? <div className="tw-pages">
        <button className="tw-btn" disabled={!offset} onClick={() => page(offset - 40)}>上一页</button>
        <button className="tw-btn" disabled={list.data.length < 40} onClick={() => page(offset + 40)}>下一页</button>
      </div> : null}
    </div>
    {version.isError ? <Blank error>{version.error.message}</Blank> : !v ? <Loading /> : <section className="tw-stack tw-version-detail">
      <div className="tw-between tw-wrap"><h2>{kinds[v.kind]} · {who(roster, v.creator_id)}</h2>
        {v.kind === 'canvas' && roster.role === 'owner' && <button className="tw-btn" onClick={copyCanvas} disabled={busy}>打开为画布副本<ArrowUpRight size={14} /></button>}
        {instance && !instance.project_id && <Link className="tw-btn" to={appWorkURL(work.id, instance, { version: v.id })}>查看应用参数<ArrowUpRight size={14} /></Link>}</div>
      {diff.length > 0 && <details className="tw-diff" open={diff.length < 5}>
        <summary>参数变化 · {diff.length}</summary>
        {diff.map(d => <div key={d.key}><b>{fieldName(d.key)}</b><span data-i18n-skip>{fieldText(d.before)}</span><span>→</span><span data-i18n-skip>{fieldText(d.after)}</span></div>)}
      </details>}
      {!!removed.length && <p className="tw-warning">整体恢复后将移除的结果 · {removed.length}</p>}
      {active && <Compare before={work.outputs.find(o => o.id === active.id)} after={active} />}
      <div className="tw-version-slots">{v.outputs.map((o, i) => <div className="tw-line" key={o.id}>
        {changed.includes(o) && <input type="checkbox" aria-label={'#' + (i + 1)} checked={selected.includes(o.id)}
          onChange={e => select(e.target.checked ? [...selected, o.id] : selected.filter(k => k !== o.id))} />}
        <button onClick={() => pick(o.id)} aria-pressed={o === active}><Thumb value={o.value} />#{i + 1}</button>
        <button className="tw-icon" aria-label="查看结果" onClick={() => open(i)}><ArrowUpRight size={14} /></button>
      </div>)}</div>
      {work.permissions.edit && canChange(work) && v.id !== work.head_id && <div className="tw-actions">
        {!instance?.project_id && diff.length > 0 && <button className="tw-btn" onClick={() => ask('form')}>只采纳参数</button>}
        {!instance?.project_id && <button className="tw-btn" onClick={() => ask('all')}><RotateCcw size={14} />恢复整个版本</button>}
        {!!changed.length && <button className="tw-btn tw-primary" disabled={!selected.length} onClick={() => ask('some')}><Check size={14} />采纳所选 {selected.length}</button>}
      </div>}
      {confirm && <Modal title={confirm === 'all' ? '恢复整个版本' : confirm === 'form' ? '只采纳参数' : '采纳所选'} close={() => ask(undefined)}>
        <p>{confirm === 'all' ? '当前参数和全部结果会替换为所选版本。' : confirm === 'form' ? '仅替换应用草稿，保留当前结果。' : '只替换勾选的结果，保留当前参数和其他结果。'}历史版本会保留。</p>
        <div className="tw-actions"><button className="tw-btn" onClick={() => ask(undefined)}>取消</button>
          <button className="tw-btn tw-primary" disabled={busy || !currentDraft.data} onClick={adopt}>确认</button></div>
      </Modal>}
      {preview >= 0 && v.outputs[preview] && <OutputViewer key={preview} work={work} roster={roster} outputs={v.outputs} version={v.id} index={preview} close={() => open(-1)} change={open} />}
    </section>}
  </div>
}
