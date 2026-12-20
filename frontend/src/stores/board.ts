import { materializeStack, type ArtLayer, type LayerDocument } from '@/lib/layerStack'
import { CanvasFormatError, isEmptyBoard, readBoardDocument, repairBoardGraph } from '@/lib/boardDocument'
import { createFilm } from '@/lib/film'
import { useAuthStore } from './auth'
import { create } from 'zustand'
import { useRef } from 'react'
import { storyWiring } from '@/lib/storyFrames'
import { upgradeGarmentScreens } from '@/lib/garmentScreens'
import { checkpoint, readViewport, rememberViewport, removeDraft, type BoardDraft } from '@/lib/boardDrafts'
import { nanoid } from 'nanoid'
import http from '@/lib/http'
import * as projectsApi from '@/api/projects'
import { getTalent } from '@/api/talents'
import { clearUploadTask, revokePreview } from '@/lib/uploadPreview'
import type {
  BoardDoc, BoardElement, BoardViewport, PersistedElement,
} from '@/types/board'

const HISTORY_LIMIT = 60

type LabelKind = 'image' | 'video' | 'text'
const LABEL_PREFIX: Record<LabelKind, string> = { image: '图', video: '视频', text: '文本' }

interface CanvasPayload {
  revision?: string
  id: string
  canvas_json: Partial<BoardDoc> | Record<string, unknown> | null
}

export interface FocusRequest {
  ids: string[]
  onlyIfOffscreen: boolean
  nonce: number
}

function removeFromGraph(elements: BoardElement[], set_: Set<string>): BoardElement[] {
  return elements.filter((e) => !set_.has(e.id)).map(e => {
    if (e.kind === 'frame' && e.memberIds?.some(id => set_.has(id))) {
      return { ...e, memberIds: e.memberIds.filter(id => !set_.has(id)) }
    }
    if (e.kind !== 'op') return e
    const inputs = e.inputs.filter(i => !set_.has(i.fromOp ?? i.elementId))
    const outputIds = e.outputIds.filter(id => !set_.has(id))
    const lastRun = e.lastRun?.filter(id => !set_.has(id))
    // pick / lastRun can name a deleted element that was no longer an output.
    if (inputs.length === e.inputs.length && outputIds.length === e.outputIds.length &&
      !(e.pick && set_.has(e.pick)) && lastRun?.length === e.lastRun?.length) return e
    return { ...e, inputs, args: inputs.length === e.inputs.length ? e.args : storyWiring(e, inputs), outputIds,
      pick: e.pick && set_.has(e.pick) ? undefined : e.pick, lastRun }
  })
}

interface BoardState {
  projectId: string | null
  canvasId: string | null
  teamRole?: 'editor' | 'viewer'
  projectName: string
  coverUrl: string | null
  session: number
  saveFailed: boolean
  conflict: boolean
  draftScope: string | null
  draftFailed: boolean
  backup: () => BoardDraft | undefined
  saveCopy: (draft?: BoardDraft) => Promise<string>
  loading: boolean
  saving: boolean
  dirty: boolean
  formatRepair: BoardDoc | null
  elements: BoardElement[]
  selectedIds: string[]
  viewport: BoardViewport | null
  seq: Record<LabelKind, number>
  filmId?: string
  chat: unknown[] | null
  past: PersistedElement[][]
  future: PersistedElement[][]
  focusRequest: FocusRequest | null
  /** BoardCanvas maintains the visible center in canvas coordinates for unanchored elements. */
  viewCenter: { x: number; y: number }

  load: (projectId: string) => Promise<void>
  savedRevision: () => string | undefined
  save: (options?: { repairFormat?: boolean }) => Promise<void>
  /** Save completed results with a short debounce to minimize loss if the tab closes immediately. */
  saveSoon: () => void
  reset: () => void
  rename: (name: string) => Promise<void>
  setCover: (url: string) => void

  nextLabel: (kind: LabelKind) => string
  newId: () => string
  addElements: (els: BoardElement[], opts?: { select?: boolean; history?: boolean; relabel?: boolean }) => void
  updateElement: (id: string, patch: Partial<BoardElement>, opts?: { history?: boolean; derived?: boolean }) => void
  updateMany: (patches: Record<string, Partial<BoardElement>>, opts?: { history?: boolean }) => void
  replaceElement: (id: string, next: BoardElement[]) => void
  saveLayerStack: (doc: LayerDocument, layers: ArtLayer[]) => string | null
  removeElements: (ids: string[]) => void
  bringToFront: (ids: string[]) => void
  /**
   * Move layers to front, back or one step in either direction. Later array entries render above earlier
   * ones.
   */
  reorder: (ids: string[], where: 'front' | 'back' | 'forward' | 'backward') => void
  /** Move id above or below targetId when dragging layers. */
  moveLayer: (id: string, targetId: string, place: 'above' | 'below') => void
  setSelection: (ids: string[]) => void
  setViewport: (v: BoardViewport) => void
  setViewCenter: (p: { x: number; y: number }) => void
  setChat: (chat: unknown[]) => void
  commit: () => void
  undo: () => void
  redo: () => void
  focus: (ids: string[], onlyIfOffscreen?: boolean) => void
  get: (id: string | undefined | null) => BoardElement | undefined
}

function persisted(els: BoardElement[]): PersistedElement[] {
  return els.filter((e): e is PersistedElement => e.kind !== 'pending')
}

/** Shallowly compare patch fields against current values, using identity for parameter objects. */
function changes(el: BoardElement, patch: Partial<BoardElement>): boolean {
  const cur = el as unknown as Record<string, unknown>
  const next = patch as Record<string, unknown>
  for (const key in next) {
    if (cur[key] !== next[key]) return true
  }
  return false
}

function seqFromElements(els: BoardElement[]): Record<LabelKind, number> {
  const seq: Record<LabelKind, number> = { image: 0, video: 0, text: 0 }
  for (const el of els) {
    if (!el.label) continue
    for (const k of Object.keys(LABEL_PREFIX) as LabelKind[]) {
      const m = new RegExp(`^${LABEL_PREFIX[k]}(\\d+)$`).exec(el.label)
      if (m) seq[k] = Math.max(seq[k], Number(m[1]))
    }
  }
  return seq
}

let saveSoonTimer: number | null = null

const initial = {
  projectId: null,
  canvasId: null,
  teamRole: undefined,
  projectName: '',
  coverUrl: null,
  session: 0,
  saveFailed: false,
  conflict: false,
  draftScope: null,
  draftFailed: false,
  loading: false,
  saving: false,
  dirty: false,
  formatRepair: null,
  elements: [] as BoardElement[],
  selectedIds: [] as string[],
  viewport: null,
  seq: { image: 0, video: 0, text: 0 },
  filmId: undefined,
  chat: null,
  past: [] as PersistedElement[][],
  future: [] as PersistedElement[][],
  focusRequest: null,
  viewCenter: { x: 0, y: 0 },
}

// Refresh talent signatures before mounting image nodes. Resolving display
// URLs on read is not an edit and must not trigger an automatic canvas save.
async function signBoardImages(elements: BoardElement[]) {
  const paths = new Map<string, string>()
  for (const el of elements) {
    for (const url of ['url' in el && el.url, 'posterUrl' in el && el.posterUrl]) {
      if (typeof url !== 'string' || !url.includes('/storage/private/talents/')) continue
      try {
        const parsed = new URL(url, window.location.origin)
        if (parsed.searchParams.get('sig')) continue
        const path = parsed.pathname
        if (path.startsWith('/storage/private/talents/')) paths.set(url, path)
      } catch { /* skip malformed legacy paths */ }
    }
  }
  const unique = [...new Set(paths.values())]
  if (!unique.length) return
  const signed: Record<string, string> = {}
  for (let i = 0; i < unique.length; i += 200) {
    const res = await http.post<unknown, { urls: Record<string, string> }>('/storage/sign', { urls: unique.slice(i, i + 200) })
    Object.assign(signed, res.urls)
  }
  for (const el of elements) {
    if ('url' in el && el.url) el.url = signed[paths.get(el.url) ?? ''] || el.url
    if ('posterUrl' in el && el.posterUrl) el.posterUrl = signed[paths.get(el.posterUrl) ?? ''] || el.posterUrl
  }
}

/**
 * Older canvases store numeric talent IDs in node parameters and meta.talent. On open, resolve owned
 * profiles by numeric ID and save their public IDs so they match the picker.
 */
async function migrateTalentIds(elements: BoardElement[], session: number) {
  const legacy = new Set<string>()
  const isLegacy = (v: unknown) => (typeof v === 'number' || (typeof v === 'string' && /^\d+$/.test(v))) && String(v) !== '0'
  for (const e of elements) {
    if (e.kind === 'op' && isLegacy(e.args?.talent_id)) legacy.add(String(e.args.talent_id))
    const t = (e as any).meta?.talent
    if (t && isLegacy(t.id)) legacy.add(String(t.id))
  }
  if (!legacy.size) return
  const map: Record<string, string> = {}
  await Promise.all([...legacy].map(async (id) => {
    try { map[id] = (await getTalent(id)).id } catch { /* Leave deleted or unowned profiles unchanged. */ }
  }))
  if (!Object.keys(map).length) return
  const st = useBoardStore.getState()
  if (st.session !== session) return
  for (const e of st.elements) {
    if (e.kind === 'op' && map[String(e.args?.talent_id)]) st.updateElement(e.id, { args: { ...e.args, talent_id: map[String(e.args.talent_id)] } } as Partial<BoardElement>)
    const meta = (e as any).meta
    const t = meta?.talent
    if (t && map[String(t.id)]) {
      const pid = map[String(t.id)]
      st.updateElement(e.id, { meta: { ...meta, talent: { ...t, id: pid, group: `talent:${pid}` } } } as Partial<BoardElement>)
    }
  }
  st.saveSoon()
}

export function snapshot(s: BoardState): BoardDoc {
  return {
    schema: 'creator.board', version: 1,
    elements: persisted(s.elements),
    viewport: s.viewport ?? undefined,
    chat: s.chat ?? undefined,
    seq: s.seq,
    updatedAt: Date.now(),
  }
}

export const useBoardStore = create<BoardState>((set, get) => {
  // Serialize snapshots per project. An old request may finish after navigation but must leave the new session alone.
  const writes = new Map<string, Promise<void>>()

  // Queued writes retain their session object and read the version returned by the preceding save.
  let editor: { id: string; revision?: string; failed?: BoardDoc } = { id: nanoid() }
  function backup(s: BoardState, doc: BoardDoc) {
    if (!s.draftScope) return
    return checkpoint(s.draftScope, editor.id, doc, () => {
      if (get().session === s.session) set({ draftFailed: true })
    })
  }

  // The elements array is immutable. Build its index once for batch lookups.
  let indexed: BoardElement[] | undefined
  let byId = new Map<string, BoardElement>()

  function pushHistory() {
    const snap = persisted(get().elements)
    set((s) => ({ past: [...s.past.slice(-HISTORY_LIMIT + 1), snap], future: [] }))
  }

  return {
    ...initial,

    async load(projectId) {
      get().reset()
      const session = get().session
      set({ projectId, loading: true })
      try {
        const pending = writes.get(projectId)
        if (pending) await pending.catch(() => {})
        if (get().session !== session) return
        const [project, canvas] = await Promise.all([
          projectsApi.getProject(projectId),
          http.get<CanvasPayload, CanvasPayload>(`/projects/${projectId}/canvas`),
        ])
        if (get().session !== session) return
        const raw = canvas.canvas_json
        const doc = readBoardDocument(raw)
        // New canvases contain {}. Prevent blank documents from overwriting incompatible existing formats.
        if (!canvas.id || (!doc && !isEmptyBoard(raw))) {
          throw new CanvasFormatError(raw, project.team_role ? undefined : canvas.id)
        }
        let elements = ((doc?.elements ?? []) as BoardElement[]).map((e) => {
          if (e.kind !== 'op') return { ...e }
          const job = e.nodeJob
          const valid = (id: unknown) => typeof id === 'string' && /^[a-zA-Z0-9_-]{10,64}$/.test(id)
          if (job && (job.opId !== e.id || !valid(job.id) || !Array.isArray(job.calls) ||
            !job.calls.length || !job.calls.every(c => valid(c?.id)))) {
            return { ...e, nodeJob: undefined, status: 'idle' as const, progress: 0, statusText: undefined }
          }
          if (e.status !== 'running') return { ...e }
          if (e.nodeJob) return { ...e, statusText: '正在同步后台任务…' }
          // Legacy or browser-only operations have no receipt to reconnect to.
          return { ...e, status: 'idle' as const, error: undefined, statusText: '未关联后台任务', progress: 0 }
        })
        // Promote legacy singleton plans once. Never re-run a recipe during load.
        if (doc?.episode && !elements.some(e => e.kind === 'film')) {
          const legacyId = 'el_film_' + canvas.id
          elements.push(createFilm(elements.some(e => e.id === legacyId) ? get().newId() : legacyId, doc.episode, elements))
        }
        upgradeGarmentScreens(elements)
        // Drop dangling links in memory only. The next real edit saves the repaired graph.
        elements = repairBoardGraph(elements)
        await signBoardImages(elements).catch(() => {})
        if (get().session !== session) return
        editor = { id: nanoid(), revision: canvas.revision }
        const actor = project.team_role ? useAuthStore.getState().user?.id : project.user_id
        const draftScope = actor && project.team_role !== 'viewer' ? JSON.stringify([actor, project.id, canvas.id]) : null
        const derived = seqFromElements(elements)
        set({
          teamRole: project.team_role,
          projectName: project.name,
          coverUrl: project.cover_url ?? null,
          canvasId: canvas.id,
          formatRepair: doc !== raw && project.team_role !== 'viewer' ? doc : null,
          draftScope,
          elements,
          viewport: readViewport(draftScope) ?? doc?.viewport ?? null,
          chat: Array.isArray(doc?.chat) ? doc!.chat! : null,
          seq: {
            image: Math.max(derived.image, doc?.seq?.image ?? 0),
            video: Math.max(derived.video, doc?.seq?.video ?? 0),
            text: Math.max(derived.text, doc?.seq?.text ?? 0),
          },
          loading: false,
          dirty: false,
        })
        // Defer migrations that trigger a save until the format has been confirmed.
        if (!project.team_role && doc === raw) void migrateTalentIds(elements, session)
      } catch (err) {
        if (get().session !== session) return
        set({ loading: false, projectId: null })
        throw err
      }
    },

    savedRevision: () => editor.revision,
    async save(options) {
      const s = get()
      const { projectId, session } = s
      if (s.teamRole === 'viewer' || !projectId || !s.canvasId || s.loading) return
      const previous = writes.get(projectId)
      // On explicit format repair, preserve even offscreen node sizes and unsigned
      // asset URLs. An intervening real edit always takes precedence.
      const repair = !s.dirty && options?.repairFormat && !previous ? s.formatRepair : null
      if (!s.dirty && !repair) return previous
      const doc = repair ?? snapshot(s)
      // After a lost response, reuse the complete snapshot and timestamp for unchanged content so the server recognizes retries.
      const failed = editor.failed
      const saved = failed && failed.chat === doc.chat && failed.viewport === doc.viewport && failed.seq === doc.seq &&
        failed.elements.length === doc.elements.length && failed.elements.every((el, i) => el === doc.elements[i]) ? failed : doc
      const draft = repair ? undefined : backup(s, saved)
      if (s.conflict) throw new Error('画布已在其他位置更新，请另存为副本')
      const owner = editor
      const write = async () => {
        const send = async (snapshot: BoardDoc) => {
          const result = await http.post<unknown, { revision?: string }>(`/projects/${projectId}/canvas/save`, {
            canvas_id: s.canvasId,
            base_revision: owner.revision,
            canvas_json: snapshot,
          }, { adapter: 'fetch', fetchOptions: { priority: 'high' } })
          if (result?.revision) owner.revision = result.revision
        }
        // A lost acknowledgement may already have advanced the server revision.
        // Replay that exact guarded snapshot before sending any newer edits.
        if (owner.failed && owner.revision && owner.failed !== saved) {
          await send(owner.failed)
          owner.failed = undefined
        }
        try {
          await send(saved)
          owner.failed = undefined
        } catch (e) {
          const status = (e as { status?: number })?.status
          if (e instanceof Error && e.message !== 'canvas_conflict' && (!status || status >= 500)) owner.failed = saved
          else owner.failed = undefined
          throw e
        }
        if (draft) void removeDraft(draft).catch(() => {})
      }
      // Each snapshot is complete, so a failed save does not block the next one.
      const request = previous ? previous.then(write, write) : write()
      writes.set(projectId, request)
      set({ saving: true, dirty: false, saveFailed: false })
      try {
        await request
        if (s.formatRepair && get().session === session) set({ formatRepair: null })
      } catch (err) {
        if (get().session === session && writes.get(projectId) === request) {
          set({ dirty: !repair || get().dirty, saveFailed: !repair, conflict: err instanceof Error && err.message === 'canvas_conflict' })
        }
        throw err
      } finally {
        if (writes.get(projectId) === request) {
          writes.delete(projectId)
          if (get().session === session) set({ saving: false })
        }
      }
    },

    backup() {
      const s = get()
      if (s.dirty && s.draftScope) return backup(s, snapshot(s))
    },

    async saveCopy(draft) {
      const s = get()
      if (!s.projectId || (draft && draft.scope !== s.draftScope)) throw new Error('项目已切换')
      const doc = draft?.doc ?? snapshot(s)
      const saved = draft ?? backup(s, doc)
      const copy = await projectsApi.createProject({ name: s.projectName.slice(0, 110) + ' (恢复副本)' })
      await http.post(`/projects/${copy.id}/canvas/save`, { canvas_json: doc })
      if (saved) void removeDraft(saved).catch(() => {})
      const cur = get()
      if (!draft && cur.session === s.session && cur.elements === s.elements && cur.chat === s.chat && cur.seq === s.seq) {
        set({ dirty: false, saveFailed: false })
      }
      return copy.id
    },

    saveSoon() {
      if (saveSoonTimer) window.clearTimeout(saveSoonTimer)
      saveSoonTimer = window.setTimeout(() => {
        saveSoonTimer = null
        const st = get()
        if (st.conflict) return
        if (st.saving) {
          // Retry after the active save to persist the latest changes.
          st.saveSoon()
          return
        }
        if (st.dirty) void st.save().catch(() => {})
      }, 400)
    },

    reset() {
      if (saveSoonTimer) window.clearTimeout(saveSoonTimer)
      saveSoonTimer = null
      editor = { id: nanoid() }
      indexed = undefined
      byId.clear()
      set({ ...initial, session: get().session + 1 })
    },

    async rename(name) {
      const pid = get().projectId
      const trimmed = name.trim()
      if (pid == null || !trimmed) return
      set({ projectName: trimmed })
      await projectsApi.updateProject(pid, { name: trimmed })
    },

    setCover(url) {
      const pid = get().projectId
      if (pid == null || get().coverUrl) return
      set({ coverUrl: url })
      projectsApi.updateProject(pid, { cover_url: url } as any).catch(() => {})
    },

    nextLabel(kind) {
      const n = get().seq[kind] + 1
      set((s) => ({ seq: { ...s.seq, [kind]: n }, dirty: true }))
      return `${LABEL_PREFIX[kind]}${n}`
    },

    newId() {
      return `el_${nanoid(8)}`
    },

    addElements(els, opts = {}) {
      if (els.length === 0) return
      if (opts.history !== false && els.some((e) => e.kind !== 'pending')) pushHistory()
      set((s) => {
        // Allocate all reference names in the same update, even for a large paste.
        const seq = opts.relabel ? { ...s.seq } : s.seq
        const added = opts.relabel ? els.map(el => {
          if (el.kind !== 'image' && el.kind !== 'video' && el.kind !== 'text') return el
          return { ...el, label: LABEL_PREFIX[el.kind] + ++seq[el.kind] }
        }) : els
        return {
          seq,
          elements: [...s.elements, ...added],
          dirty: s.dirty || els.some((e) => e.kind !== 'pending'),
          selectedIds: opts.select ? els.map((e) => e.id) : s.selectedIds,
        }
      })
    },

    updateElement(id, patch, opts = {}) {
      // Reuse the array for duplicate progress events and unchanged parameters to avoid rerenders and full saves.
      const current = get().get(id)
      if (!current || !changes(current, patch)) return
      if (opts.history) pushHistory()
      set((s) => ({
        elements: s.elements.map((e) => (e.id === id ? ({ ...e, ...patch } as BoardElement) : e)),
        dirty: s.dirty || (!opts.derived && current.kind !== 'pending'),
      }))
    },

    updateMany(patches, opts = {}) {
      const ids = Object.keys(patches).filter((id) => {
        const el = get().get(id)
        return !!el && changes(el, patches[id])
      })
      if (ids.length === 0) return
      if (opts.history) pushHistory()
      const live = new Set(ids)
      set((s) => ({
        elements: s.elements.map((e) => (live.has(e.id) ? ({ ...e, ...patches[e.id] } as BoardElement) : e)),
        dirty: true,
      }))
    },

    replaceElement(id, next) {
      if (next.some((e) => e.kind !== 'pending')) pushHistory()
      set((s) => {
        const idx = s.elements.findIndex((e) => e.id === id)
        const elements = [...s.elements]
        if (idx >= 0) elements.splice(idx, 1, ...next)
        else elements.push(...next)
        return {
          elements,
          dirty: true,
          selectedIds: s.selectedIds.includes(id)
            ? [...s.selectedIds.filter((x) => x !== id), ...next.map((e) => e.id)]
            : s.selectedIds,
        }
      })
    },

    saveLayerStack(doc, layers) {
      const { elements } = get()
      // A generation may finish while the editor is open. Never restore an old whole-board snapshot.
      if (!layers.length || doc.before.some(el => get().get(el.id) !== el)) return null
      const { stack, members } = materializeStack(doc, layers, elements)
      const previous = new Set(doc.before.map(el => el.id))
      const keep = new Set([stack.id, ...stack.memberIds!])
      const deleted = new Set([...previous].filter(id => !keep.has(id)))
      const retained = deleted.size ? removeFromGraph(elements, deleted) : elements
      const index = retained.findIndex(el => el.id === stack.id)
      const seq = { ...get().seq }
      const added = members.map(el => el.label ? el : { ...el, label: LABEL_PREFIX[el.kind] + ++seq[el.kind] })
      const next = retained.filter(el => !previous.has(el.id))
      const at = index < 0 ? next.length : retained.slice(0, index).filter(el => !previous.has(el.id)).length
      next.splice(at, 0, stack, ...added)
      pushHistory()
      set({ elements: next, seq, selectedIds: [stack.id], dirty: true })
      get().saveSoon()
      get().focus([stack.id], true)
      return stack.id
    },

    removeElements(ids) {
      if (ids.length === 0) return
      const set_ = new Set(ids)
      for (const el of get().elements) {
        if (set_.has(el.id) && el.kind === 'pending' && el.taskId === 'upload') {
          clearUploadTask(el.id)
          revokePreview(el.previewUrl)
        }
      }
      if (get().elements.some((e) => set_.has(e.id) && e.kind !== 'pending')) pushHistory()
      set((s) => ({
        elements: removeFromGraph(s.elements, set_),
        selectedIds: s.selectedIds.filter((x) => !set_.has(x)),
        dirty: true,
      }))
    },

    bringToFront(ids) {
      const set_ = new Set(ids)
      set((s) => ({
        elements: [...s.elements.filter((e) => !set_.has(e.id)), ...s.elements.filter((e) => set_.has(e.id))],
        dirty: true,
      }))
    },

    reorder(ids, where) {
      const sel = new Set(ids)
      const els = get().elements
      if (!els.some((e) => sel.has(e.id))) return
      let next: BoardElement[]
      if (where === 'front') next = [...els.filter((e) => !sel.has(e.id)), ...els.filter((e) => sel.has(e.id))]
      else if (where === 'back') next = [...els.filter((e) => sel.has(e.id)), ...els.filter((e) => !sel.has(e.id))]
      else {
        next = [...els]
        // Move upward from the top down and downward from the bottom up to preserve relative order within the selection.
        const order = where === 'forward' ? [...next.keys()].reverse() : [...next.keys()]
        for (const i of order) {
          if (!sel.has(next[i].id)) continue
          const j = where === 'forward' ? i + 1 : i - 1
          if (j < 0 || j >= next.length || sel.has(next[j].id)) continue
          ;[next[i], next[j]] = [next[j], next[i]]
        }
      }
      // Skip unchanged ordering to preserve the redo stack.
      if (next.every((e, i) => e === els[i])) return
      pushHistory()
      set({ elements: next, dirty: true })
    },

    moveLayer(id, targetId, place) {
      if (id === targetId) return
      const els = get().elements
      const el = els.find((e) => e.id === id)
      if (!el) return
      const rest = els.filter((e) => e.id !== id)
      const ti = rest.findIndex((e) => e.id === targetId)
      if (ti < 0) return
      rest.splice(place === 'above' ? ti + 1 : ti, 0, el)
      if (rest.every((e, i) => e === els[i])) return
      pushHistory()
      set({ elements: rest, dirty: true })
    },

    setSelection(ids) {
      const cur = get().selectedIds
      if (cur.length === ids.length && cur.every((x, i) => x === ids[i])) return
      set({ selectedIds: ids })
    },

    setViewport(v) {
      const prev = get().viewport
      if (prev && prev.x === v.x && prev.y === v.y && prev.zoom === v.zoom) return
      rememberViewport(get().draftScope, v)
      set({ viewport: v })
    },

    setViewCenter(p) {
      const prev = get().viewCenter
      if (prev.x !== p.x || prev.y !== p.y) set({ viewCenter: p })
    },

    setChat(chat) {
      set({ chat, dirty: true })
    },

    commit() {
      pushHistory()
    },

    undo() {
      const { past, elements } = get()
      if (past.length === 0) return
      const prev = past[past.length - 1]
      const pending = elements.filter((e) => e.kind === 'pending')
      const remaining = new Set([...prev, ...pending].map((e) => e.id))
      set((s) => ({
        past: s.past.slice(0, -1),
        future: [persisted(elements), ...s.future].slice(0, HISTORY_LIMIT),
        elements: [...prev, ...pending],
        selectedIds: s.selectedIds.filter((id) => remaining.has(id)),
        dirty: true,
      }))
    },

    redo() {
      const { future, elements } = get()
      if (future.length === 0) return
      const next = future[0]
      const pending = elements.filter((e) => e.kind === 'pending')
      const remaining = new Set([...next, ...pending].map((e) => e.id))
      set((s) => ({
        future: s.future.slice(1),
        past: [...s.past, persisted(elements)].slice(-HISTORY_LIMIT),
        elements: [...next, ...pending],
        selectedIds: s.selectedIds.filter((id) => remaining.has(id)),
        dirty: true,
      }))
    },

    focus(ids, onlyIfOffscreen = false) {
      set({ focusRequest: { ids, onlyIfOffscreen, nonce: Date.now() } })
    },

    get(id) {
      if (!id) return undefined
      const elements = get().elements
      if (elements !== indexed) {
        indexed = elements
        byId = new Map(elements.map((el) => [el.id, el]))
      }
      return byId.get(id)
    },
  }
})

/**
 * Reuse the previous derived value when equal returns true. Direct subscriptions to elements would
 * rerender on unrelated changes such as progress events.
 */
export function useBoardValue<T>(selector: (s: BoardState) => T, equal: (a: T, b: T) => boolean): T {
  const prev = useRef<{ value: T } | null>(null)
  return useBoardStore((s) => {
    const next = selector(s)
    if (prev.current && equal(prev.current.value, next)) return prev.current.value
    prev.current = { value: next }
    return next
  })
}

/** Both arrays contain the same references in the same order. */
export function sameItems<T>(a: readonly T[], b: readonly T[]): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i])
}
