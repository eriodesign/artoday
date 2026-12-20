import { newKey, teamGet, teamWrite, workPath, type CloudDraft, type WorkDraft, type WorkIdentity, type VersionDetail } from '@/api/work'
import { activeTeamId } from '@/stores/workspacePrefs'
import { canonical, mergeDraft, suggestedTitle } from './workDraft'

export function draftURL(work: string, instance: string, proposal: boolean, rendition?: string, app?: string) {
  const query = new URLSearchParams({ instance })
  if (app) query.set('app_id', app)
  if (proposal) query.set('proposal', '1')
  if (rendition) query.set('target_version', rendition)
  return workPath(work, '/draft?' + query)
}

export type EditorStatus = 'loading' | 'idle' | 'dirty' | 'saving' | 'saved' | 'conflict' | 'offline' | 'error'
export type EditorView = { status: EditorStatus; message?: string; lastSaved?: string; conflicts?: string[] }
export type EditorOptions = {
  uid: string; team: string; app: string; title: string; path: string; id: string; instance: string; proposal: boolean
  version: string; rendition?: string; initial: WorkDraft
  restore: (data: WorkDraft) => void
  notify: (view: EditorView) => void
  link: (id: string, instance: string) => void
}

const clean = (draft: WorkDraft): WorkDraft => JSON.parse(JSON.stringify(draft))
const present = (d: WorkDraft) => Object.keys(d).length > 0

// One save queue per mounted application. The base is the most recent server
// acknowledgement. Edits made during a request stay in the queue.
export class WorkEditor {
  id: string
  instance: string
  revision = 0
  ready = false
  dirty = false
  disposed = false
  options: EditorOptions
  private current: WorkDraft
  private base: WorkDraft
  private firstEdit = 0
  private timer?: number
  private pending?: Promise<void>
  private creating?: Promise<WorkIdentity>
  private conflict?: CloudDraft
  private conflictBase?: WorkDraft
  private preserve = false
  private request: string = newKey()
  private lastSaved?: string
  private lastSignature = ''
  private synced = ''
  private restoring = false

  constructor(options: EditorOptions) {
    this.options = options
    this.id = options.id
    this.instance = options.instance
    this.base = this.current = clean(options.initial)
    this.lastSignature = canonical(this.current)
    this.synced = this.lastSignature
  }
  get url() {
    return draftURL(this.id, this.instance, this.options.proposal, this.options.rendition, this.options.app)
  }
  get backup() {
    const o = this.options
    return 'artoday.work.draft.' + [o.uid, o.team, o.app, this.id || 'new', this.instance, o.proposal ? o.uid : 'main'].join('.') + (o.rendition ? '.redo.' + o.rendition : '')
  }
  get blocked() { return !!this.conflict }
  get snapshot() { return this.current }

  private state(status: EditorStatus, message?: string, conflicts?: string[]) {
    if (!this.disposed) this.options.notify({ status, lastSaved: this.lastSaved, message, conflicts })
  }
  private store() {
    try {
      if (this.dirty) localStorage.setItem(this.backup, JSON.stringify({ draft: this.current, base: this.base, request: this.request }))
      else localStorage.removeItem(this.backup)
    } catch { /* Private browsing may block persistence. Keep the in-memory copy. */ }
  }
  private restore(draft: WorkDraft) {
    this.current = draft
    this.lastSignature = canonical(draft)
    this.restoring = true
    if (!this.disposed) this.options.restore(clean(draft))
  }
  private accept(d: CloudDraft) {
    this.revision = d.revision
    this.base = d.draft
    this.synced = canonical(d.draft)
    this.lastSaved = d.updated_at
  }
  async load() {
    this.ready = false
    this.state('loading')
    const o = this.options
    try {
      if (this.id) {
        if (!this.instance) throw new Error('请从工作详情重新打开应用')
        const d = await teamGet<CloudDraft>(this.url, o.team)
        if (this.disposed) return
        this.accept(d)
        if (o.version) {
          const v = await teamGet<VersionDetail>(workPath(this.id, '/versions/' + o.version), o.team)
          if (v.instance_id !== this.instance) throw new Error('应用版本不匹配')
          this.restore(v.draft)
        } else if (present(d.draft)) this.restore(d.draft)
        else this.synced = this.lastSignature
      }
      if (this.disposed) return
      this.ready = true
      let saved: { draft: WorkDraft; base: WorkDraft; request: string } | undefined
      try { saved = JSON.parse(localStorage.getItem(this.backup) || 'null') } catch { /* Ignore corrupt local drafts. */ }
      if (saved?.draft && saved?.base && !o.version) {
        this.request = saved.request || this.request
        const merged = mergeDraft(saved.base, saved.draft, this.base)
        this.restore(merged.draft)
        this.dirty = true
        if (merged.conflicts.length) {
          this.conflictBase = saved.base
          this.conflict = { revision: this.revision, draft: this.base, author_id: '', updated_at: this.lastSaved }
          this.state('conflict', undefined, merged.conflicts)
        } else this.queue()
      } else this.state(this.lastSaved ? 'saved' : 'idle')
    } catch (error) { this.failure(error) }
  }
  private failure(error: unknown) {
    const e = error as Error & { status?: number }
    this.state(!navigator.onLine || e.status === 0 ? 'offline' : 'error', e.message)
  }
  change(data: WorkDraft, touched: boolean) {
    if (!this.ready || this.disposed || this.options.version) return
    const signature = canonical(data)
    if (this.restoring) {
      this.restoring = false
      // A form can apply defaults or normalize old schema values on restore.
      if (!touched && !this.dirty) {
        this.current = clean(data)
        this.synced = this.lastSignature = signature
        return
      }
    }
    if (signature === this.lastSignature) return
    this.current = clean(data)
    this.lastSignature = signature
    if (!touched && !this.dirty) {
      this.synced = signature
      return
    }
    this.dirty = signature !== this.synced || !!this.pending
    this.store()
    if (this.blocked) return
    if (this.dirty) this.queue()
    else this.state(this.lastSaved ? 'saved' : 'idle')
  }
  private queue() {
    this.state('dirty')
    clearTimeout(this.timer)
    if (!this.firstEdit) this.firstEdit = Date.now()
    this.timer = window.setTimeout(() => void this.flush().catch(() => {}), Math.max(0, Math.min(1000, this.firstEdit + 10000 - Date.now())))
  }
  private async ensureWork() {
    if (this.id) return
    const { team, title, path, app } = this.options
    const key = this.backup
    this.creating ??= teamWrite<WorkIdentity>('/works', {
      title: suggestedTitle(title, this.current), client_request_id: this.request, instance: { app_id: app, app_path: path, label: title },
    }, 'POST', team)
    try {
      const work = await this.creating
      this.id = work.id
      this.instance = work.instance_id
      this.store()
      try { localStorage.removeItem(key) } catch { /* No storage. */ }
      if (!this.disposed) this.options.link(this.id, this.instance)
    } finally { this.creating = undefined }
  }
  async flush(force = false): Promise<void> {
    if (!this.ready || this.blocked || this.options.version) throw new Error('请先确认当前草稿')
    clearTimeout(this.timer)
    this.firstEdit = 0
    if (this.pending) {
      await this.pending
      if (this.dirty) await this.flush()
      return
    }
    if (force && (!this.id || !this.revision)) this.dirty = true
    if (!this.dirty) return
    const save = async () => {
      this.state('saving')
      await this.ensureWork()
      if (!this.instance) throw new Error('请从工作详情重新打开应用')
      for (let attempt = 0; attempt < 4; attempt++) {
        const draft = this.current
        try {
          const d = await teamWrite<CloudDraft>(this.url, { base_revision: this.revision, draft, preserve_previous: this.preserve }, 'PUT', this.options.team)
          this.preserve = false
          this.accept(d)
          this.dirty = this.current !== draft && this.lastSignature !== this.synced
          this.store()
          if (!this.dirty) {
            this.synced = this.lastSignature
            this.state('saved')
            return
          }
        } catch (error) {
          const { status, data } = error as { status?: number; data?: CloudDraft }
          if (status !== 409 || !data?.draft) throw error
          const merged = mergeDraft(this.base, this.current, data.draft)
          this.restore(merged.draft)
          if (merged.conflicts.length) {
            this.conflictBase = this.base
            this.conflict = data
            this.store()
            this.state('conflict', undefined, merged.conflicts)
            throw new Error('草稿存在冲突')
          }
          this.accept(data)
        }
      }
      this.queue()
      throw new Error('编辑频繁，请稍后重试')
    }
    this.pending = save()
    try { await this.pending } catch (error) {
      if (!this.blocked) this.failure(error)
      throw error
    } finally { this.pending = undefined }
  }
  async resolve(choice: 'mine' | 'theirs' | 'proposal') {
    const d = this.conflict
    if (!d) return
    if (choice === 'proposal') {
      const otherURL = this.url + '&proposal=1'
      const other = await teamGet<CloudDraft>(otherURL, this.options.team)
      let proposal = this.current
      if (other.revision) {
        const merged = mergeDraft(this.conflictBase || this.base, this.current, other.draft)
        proposal = merged.draft
        if (merged.conflicts.length) throw new Error('已有提案草稿，请先保存提案版本')
      }
      const saved = await teamWrite<CloudDraft>(otherURL, { base_revision: other.revision, draft: proposal }, 'PUT', this.options.team)
      const detail = await teamGet<WorkIdentity>(workPath(this.id), this.options.team)
      await teamWrite(workPath(this.id, '/versions'), {
        instance_id: this.instance, revision: detail.revision, draft_revision: saved.revision, proposal: true,
        target_version_id: this.options.rendition || undefined,
      }, 'POST', this.options.team)
    }
    const resolved = choice === 'proposal' ? d.draft
      : mergeDraft(this.conflictBase || this.base, this.current, d.draft, choice).draft
    this.accept(d)
    this.conflict = undefined
    this.conflictBase = undefined
    this.restore(resolved)
    this.dirty = this.lastSignature !== this.synced
    this.preserve = this.dirty && choice === 'mine'
    this.store()
    if (this.dirty) await this.flush()
    else this.state('saved')
  }
  remote(d: CloudDraft) {
    if (!this.ready || this.disposed || this.options.version || this.pending || this.dirty ||
      this.blocked || d.revision < this.revision || !d.revision && !this.options.rendition) return
    if (d.revision === this.revision && this.lastSaved === d.updated_at && JSON.stringify(d.draft) === JSON.stringify(this.base)) return
    this.accept(d)
    this.restore(d.draft)
    this.state('saved')
  }
  close() {
    this.disposed = true
    clearTimeout(this.timer)
    if (this.ready && this.dirty && !this.blocked && (activeTeamId() === this.options.team || !this.id)) {
      void this.flush().catch(() => {})
    }
  }
}
