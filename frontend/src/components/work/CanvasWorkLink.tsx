import { useEffect, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { ClipboardList, ExternalLink, Plus, Save } from 'lucide-react'
import { useBoardStore } from '@/stores/board'
import { toast } from '@/lib/toast'
import { appWorkURL, newKey, teamWrite, usePresence, useTeam, useTeamAction, useTeamQuery, workPath,
  type WorkDetail, type TeamGroups, type WorkList, type WorkNote, type WorkIdentity } from '@/api/work'
import { canChange, Modal, State } from './common'
import { Discussion } from './Discussion'

export function CanvasWorkLink() {
  const { team } = useTeam()
  const project = useBoardStore(s => s.projectId)
  const canvas = useBoardStore(s => s.canvasId)
  if (!team || !project || !canvas) return null
  return <LinkDialog key={team + project + canvas} project={project} canvas={canvas} />
}

function LinkDialog({ project, canvas }: { project: string; canvas: string }) {
  const { workspace } = useTeam()
  const name = useBoardStore(s => s.projectName)
  const node = useBoardStore(s => s.selectedIds[0])
  const dirty = useBoardStore(s => s.dirty)
  const [params, set] = useSearchParams()
  const [open, show] = useState(!!params.get('note'))
  const [search, query] = useState('')
  const [target, choose] = useState('')
  const request = useRef(newKey())
  const { busy, perform } = useTeamAction()
  const editable = workspace.role !== 'viewer'
  const { data: links } = useTeamQuery<WorkList>('/works?project_id=' + project + '&limit=100')
  const id = params.get('work') || (links?.total === 1 ? links.items[0].id : '')
  const { data: work } = useTeamQuery<WorkDetail>(workPath(id), !!links && !!id)
  const instance = work?.instances.find(i => i.project_id === project)
  const { data: roster } = useTeamQuery<TeamGroups>('/team/groups', !!links && open)
  const { data: choices } = useTeamQuery<WorkList>('/works?editable=1&q=' + encodeURIComponent(search), !!links && open && editable)
  usePresence(instance ? id : undefined, instance?.id, dirty)
  const focus = (key: string) => {
    const state = useBoardStore.getState()
    if (!state.elements.some(el => el.id === key)) return toast.message('画布中已找不到此节点')
    state.setSelection([key])
    state.focus([key])
  }
  const key = params.get('focus')
  useEffect(() => { if (instance && key) focus(key) }, [key, instance?.id])
  if (!links) return null
  const select = (work: string, instance = '') => {
    const next = new URLSearchParams(params)
    next.set('work', work)
    if (instance) next.set('instance', instance)
    else next.delete('instance')
    next.delete('focus')
    next.delete('note')
    set(next, { replace: true })
  }
  const link = () => perform(async () => {
    const instance = { app_id: 'canvas', project_id: project, app_path: '/projects/' + project + '/workflow', label: name }
    if (target) {
      const result = await teamWrite<{ id: string }>(workPath(target, '/instances'), instance)
      select(target, result.id)
    } else {
      const created = await teamWrite<WorkIdentity>('/works', { title: name, client_request_id: request.current, instance })
      request.current = newKey()
      select(created.id, created.instance_id)
    }
    choose('')
    query('')
    toast.success('已关联画布')
  })
  const checkpoint = () => perform(async () => {
    const board = useBoardStore.getState()
    await board.save()
    const latest = useBoardStore.getState()
    if (latest.session !== board.session || latest.conflict || latest.dirty || !latest.savedRevision()) throw new Error('请先保存当前画布')
    await teamWrite(workPath(id, '/canvas-snapshots'), {
      instance_id: instance?.id, canvas_id: canvas, revision: work?.revision, base_revision: latest.savedRevision(),
    })
    toast.success('已记录画布快照')
  })
  const locate = (note: WorkNote) => {
    if (note.anchor.instance_id === instance?.id && note.anchor.kind === 'node' && note.anchor.key) {
      show(false)
      focus(note.anchor.key)
    } else if (work) {
      const other = work.instances.find(i => i.id === note.anchor.instance_id)
      window.location.assign(other ? appWorkURL(id, other, { note: note.id, focus: note.anchor.key || '' }) : workPath(id, '?tab=discussion&note=' + note.id))
    }
  }
  return <>
    <button type="button" aria-label="团队工作" title={instance ? work?.title : '关联团队工作'} onClick={() => show(true)}
      className="inline-flex h-8 items-center gap-1 rounded-md px-2 text-xs hover:bg-panel">
      <ClipboardList size={16} /><span className="hidden xl:inline">团队工作</span>{!!links.total && <span>{links.total}</span>}
    </button>
    {open && <Modal title="团队工作" close={() => show(false)}>
      <div className="tw-stack">
        {!!links.total && <select aria-label="已关联的工作" value={id} onChange={e => select(e.target.value)}>
          <option disabled value="">已关联的工作</option>
          {links.items.map(w => <option data-i18n-skip value={w.id} key={w.id}>{w.title}</option>)}
        </select>}
        {editable && <details open={!links.total}>
          <summary>关联到工作</summary>
          <div className="tw-form mt-3">
            <input type="search" placeholder="搜索标题或需求" value={search} onChange={e => { query(e.target.value); choose('') }} />
            <select value={target} aria-label="选择工作" onChange={e => choose(e.target.value)}>
              <option value="">新建工作 · {name}</option>
              {choices?.items.filter(w => !links.items.some(l => l.id === w.id)).map(w => <option data-i18n-skip key={w.id} value={w.id}>{w.title}</option>)}
            </select>
            <button className="tw-btn" onClick={link} disabled={busy}><Plus size={14} />{target ? '关联画布' : '新建并关联'}</button>
          </div>
        </details>}
        {!editable && !links.total && <p>此画布尚未关联工作</p>}
        {work && instance && <div className="tw-stack">
          <div className="tw-between tw-wrap">
            <Link className="tw-link" to={workPath(id)}><ExternalLink size={15} />{work.title}</Link>
            <State status={work.status} />
            {work.permissions.edit && canChange(work) && <button className="tw-btn tw-small" disabled={busy} onClick={checkpoint}><Save size={14} />记录画布快照</button>}
          </div>
          {roster && <Discussion key={work.id} work={work} roster={roster} instance={instance.id}
            anchor={node ? { kind: 'node', key: node, instance_id: instance.id } : undefined} onSelect={locate} />}
        </div>}
      </div>
    </Modal>}
  </>
}
