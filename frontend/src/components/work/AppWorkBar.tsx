import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { Check, Cloud, CloudOff, ExternalLink, GitBranch, History, Loader2, MessageSquare, Save, Users, X } from 'lucide-react'
import { toast } from '@/lib/toast'
import { fieldName } from '@/lib/workDraft'
import { draftURL, WorkEditor, type EditorView } from '@/lib/workEditor'
import { bindWorkApp } from '@/lib/workBinding'
import { workPath, useTeam, useTeamAction, useTeamQuery, usePresence, teamGet, teamWrite, type WorkDetail, type CloudDraft, type WorkDraft, type TeamGroups, type Presence } from '@/api/work'
import { recordTime } from '@/stores/workspacePrefs'
import { Discussion } from './Discussion'

type Props = { app: string; title: string; path: string; data: WorkDraft; restore: (v: WorkDraft) => void; disabled?: boolean; onLock: (locked: boolean) => void }
export function AppWorkBar(props: Props) {
  const { team } = useTeam()
  useLayoutEffect(() => {
    if (!team || props.disabled) props.onLock(false)
  }, [team, props.disabled, props.onLock])
  if (!team || props.disabled) return null
  return <ConnectedEditor key={team + props.app} {...props} />
}
function ConnectedEditor({ app, title, path, data, restore, onLock }: Props) {
  const { uid, team, workspace } = useTeam()
  const [params, setParams] = useSearchParams()
  const navigate = useNavigate()
  const work = params.get('work') || ''
  const instance = params.get('instance') || ''
  const version = params.get('version') || ''
  const proposal = params.get('proposal') === '1'
  const target = params.get('target') || ''
  const parent = params.get('parent') || ''
  const rendition = target ? params.get('rendition') || '' : ''
  const defaults = useRef(data)
  const [container, setContainer] = useState<HTMLElement | null>(null)
  const [view, setView] = useState<EditorView>({ status: work ? 'loading' : 'idle' })
  const [notes, showNotes] = useState(params.has('note'))
  const [editing, setEditing] = useState(false)
  const current = useRef<WorkEditor | undefined>(undefined)
  const touched = useRef(false)
  const latest = useRef({ restore, data, params, title, path })
  latest.current = { restore, data, params, title, path }
  const { data: detail, isError } = useTeamQuery<WorkDetail>(workPath(work), !!work)
  const { data: roster } = useTeamQuery<TeamGroups>('/team/groups', !!work)
  const { data: activity } = useTeamQuery<Presence[]>(workPath(work, '/presence'), !!work, 30000)
  const { data: live } = useTeamQuery<CloudDraft>(draftURL(work, instance, proposal, rendition, app), !!work && !!instance && !version, 30000)
  const peers = [...new Set(activity?.filter(p => p.work_id === work && p.user_id !== uid && p.state !== 'away').map(p => p.user_id))]
  const { perform, busy, refresh } = useTeamAction()
  const mismatch = !!detail && !detail.instances.some(i => i.id === instance && i.app_id === app)
  const locked = mismatch || !!version || !!target && (!rendition || !detail?.outputs.some(o => o.id === target && o.output_version_id === rendition)) || workspace.role === 'viewer' || !!work && (!detail || ['review', 'done', 'archived'].includes(detail.status)
    || !(proposal ? detail.permissions.propose : detail.permissions.edit))
  const readonly = useRef(locked)
  const waiting = !!work && (view.status === 'loading' || view.status === 'conflict' || !current.current?.ready)
  readonly.current = locked || waiting
  useLayoutEffect(() => { onLock(locked || waiting) }, [locked, waiting, onLock])
  const focus = params.get('focus')
  useEffect(() => {
    if (!focus || waiting) return
    showNotes(true)
    const field = document.querySelector<HTMLElement>('[data-field="' + CSS.escape(focus) + '"]')
    if (!field) return
    field.closest('details')?.setAttribute('open', '')
    field.scrollIntoView({ block: 'center' })
    field.classList.add('mk-attention')
    return () => field.classList.remove('mk-attention')
  }, [focus, waiting])
  usePresence(detail?.id, instance, editing && !locked)

  useLayoutEffect(() => {
    setContainer(document.getElementById('team-application-tools'))
    let timeout = 0
    const touch = (e: Event) => {
      const elem = e.target as HTMLElement
      if (readonly.current || elem.closest?.('#team-application-tools, .workspace-root > .menu, .workspace-root > .shell > header')) return
      touched.current = true
      setEditing(true)
      clearTimeout(timeout)
      timeout = window.setTimeout(() => setEditing(false), 60000)
    }
    for (const ev of ['input', 'pointerdown', 'drop', 'paste']) document.addEventListener(ev, touch, true)
    const online = () => {
      const e = current.current
      if (e?.dirty) void e.flush().catch(() => {})
      else if (e && !e.ready) void e.load()
    }
    const save = () => {
      const e = current.current
      if (e?.dirty && !e.blocked) void e.flush().catch(() => {})
    }
    window.addEventListener('online', online)
    window.addEventListener('pagehide', save)
    document.addEventListener('visibilitychange', save)
    return () => {
      clearTimeout(timeout)
      for (const ev of ['input', 'pointerdown', 'drop', 'paste']) document.removeEventListener(ev, touch, true)
      window.removeEventListener('online', online)
      window.removeEventListener('pagehide', save)
      document.removeEventListener('visibilitychange', save)
      current.current?.close()
    }
  }, [])

  useLayoutEffect(() => {
    const previous = current.current
    if (!previous?.disposed && previous?.id === work && previous.instance === instance &&
      previous.options.proposal === proposal && previous.options.version === version && previous.options.rendition === rendition) return
    previous?.close()
    touched.current = false
    const editor = new WorkEditor({
      uid, team, app, path, title, id: work, instance, proposal, version, rendition, initial: data,
      restore: value => { touched.current = false; latest.current.restore(value) },
      notify: setView,
      link: (id, inst) => {
        const next = new URLSearchParams(latest.current.params)
        next.set('work', id)
        next.set('instance', inst)
        setParams(next, { replace: true, preventScrollReset: true })
        void refresh()
      },
    })
    current.current = editor
    if (previous?.options.rendition && !rendition) latest.current.restore(defaults.current)
    void editor.load()
  }, [uid, team, app, work, instance, proposal, version, rendition])

  useLayoutEffect(() => {
    const editor = current.current
    if (!editor) return
    editor.options.title = title
    editor.options.path = path
    if (!locked) editor.change(data, touched.current)
  })
  useEffect(() => { if (live) current.current?.remote(live) }, [live])
  useLayoutEffect(() => bindWorkApp(team, app, async (body, quote) => {
    const editor = current.current
    if (!editor || editor.disposed || readonly.current && !quote) throw new Error('当前工作只读，请先另做提案')
    if (!quote) await editor.flush(true)
    if (!editor.id) return body
    const auxiliary = app !== body.app_id
    return {
      ...body, work_id: editor.id, instance_id: editor.instance, draft_revision: editor.revision,
      proposal, target_version_id: auxiliary ? undefined : rendition || undefined, target_output_id: auxiliary ? undefined : target || undefined, parent_run_id: auxiliary ? undefined : parent || undefined,
    }
  }), [team, app, proposal, parent, target, rendition])
  const checkpoint = () => perform(async () => {
    const editor = current.current!
    await editor.flush(true)
    const info = await teamGet<WorkDetail>(workPath(editor.id))
    await teamWrite(workPath(editor.id, '/versions'), {
      instance_id: editor.instance, draft_revision: editor.revision, revision: info.revision, proposal, target_version_id: rendition || undefined,
    })
    toast.success(proposal ? '提案已提交' : '版本已保存')
  })
  const retry = () => {
    const e = current.current
    if (e?.ready) void e.flush().catch(() => {})
    else void e?.load()
  }
  const status = { idle: '首次编辑后团队可见', loading: '正在加载…', saving: '正在保存…', saved: '已保存', dirty: '待保存',
    offline: '离线，等待同步', conflict: '草稿存在冲突', error: '未能保存' }[view.status]
  if (!container) return null
  return createPortal(<div className="tw tw-app-tools">
    <div className="tw-appbar">
      {work ? <Link data-i18n-skip={detail?.title ? true : undefined} className="tw-app-title" to={workPath(work)} title={detail?.title}><ExternalLink size={14} />{detail?.title || '工作详情'}</Link>
        : <Link to="/workspace" className="tw-app-title"><Users size={15} />{workspace.name}</Link>}
      {proposal && <span className="tw-tag"><GitBranch size={13} />我的提案</span>}
      {target && <button type="button" className="tw-tag" title="取消单项重做" onClick={() => {
        const next = new URLSearchParams(params)
        next.delete('target')
        next.delete('rendition')
        next.delete('parent')
        setParams(next, { replace: true })
      }}>只重做这一项 <X size={13} /></button>}
      <span role="status" className="tw-app-status" title={view.message || (view.lastSaved ? recordTime(view.lastSaved, undefined, true) : '')}>
        {view.status === 'error' || view.status === 'offline' ? <CloudOff size={14} /> : view.status === 'saving' ? <Loader2 className="animate-spin" size={14} /> : view.status === 'saved' ? <Check size={14} /> : <Cloud size={14} />}
        {isError || mismatch ? '工作不可用' : locked && (detail || workspace.role === 'viewer') ? '只读' : status}
      </span>
      <span className="tw-space" />
      {peers.length > 0 && <small className="tw-peers">{peers.map(id => roster?.members.find(m => m.user_id === id)?.name).join('、')} · 在线</small>}
      {!locked && <small className="tw-payer">生成扣本人积分</small>}
      {locked && !mismatch && !proposal && !version && detail?.permissions.propose && !detail.permissions.edit && !['done', 'archived', 'review'].includes(detail.status) &&
        <button className="tw-btn tw-small tw-primary" onClick={() => {
          const next = new URLSearchParams(params)
          next.set('proposal', '1')
          setParams(next)
        }}><GitBranch size={13} />另做提案</button>}
      {work && <button className="tw-btn tw-small" onClick={() => showNotes(v => !v)}><MessageSquare size={14} />批注 {detail?.unresolved || ''}</button>}
      {work && <Link className="tw-btn tw-small" to={workPath(work, '?tab=versions')}><History size={14} />版本</Link>}
      {!locked && <button type="button" className="tw-btn tw-small" disabled={busy || view.status === 'conflict' || view.status === 'loading'} onClick={checkpoint}>
        <Save size={14} />{proposal ? '提交提案' : '保存版本'}</button>}
      {work && !locked && !proposal && <button className="tw-btn tw-small tw-primary" disabled={busy || waiting}
        onClick={() => perform(() => current.current!.flush(), () => navigate(workPath(work, '?tab=review')))}>{detail?.requires_review ? '送审' : '完成'}</button>}
    </div>
    {(view.status === 'error' || view.status === 'offline') && <div className="tw-warning">{view.status === 'offline' ? status : view.message || status}<button className="tw-btn tw-small" onClick={retry}>重试</button></div>}
    {view.status === 'conflict' && <div className="tw-warning" role="alert">
      <strong>草稿存在冲突</strong><span>{view.conflicts?.map(fieldName).join('、')}</span>
      <button className="tw-btn" disabled={busy} onClick={() => perform(() => current.current!.resolve('theirs'))}>使用云端版本</button>
      <button className="tw-btn" disabled={busy} onClick={() => perform(() => current.current!.resolve('mine'))}>保留我的修改</button>
      {!proposal && <button className="tw-btn" disabled={busy} onClick={() => perform(() => current.current!.resolve('proposal'))}>另做提案</button>}
    </div>}
    {notes && detail && roster && <aside className="tw-drawer">
      <div className="tw-section-heading"><strong>批注</strong><button className="tw-icon" aria-label="关闭" onClick={() => showNotes(false)}><X size={18} /></button></div>
      <Discussion work={detail} roster={roster} instance={instance} fields={Object.keys(data.f || data.overrides || data)} />
    </aside>}
  </div>, container)
}
