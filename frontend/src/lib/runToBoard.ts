import { defaultTextStyle } from './layers'
import { nanoid } from 'nanoid'
import * as projectsApi from '@/api/projects'
import http from '@/lib/http'
import { repairBoardGraph } from '@/lib/boardDocument'
import { OP_BY_TOOL, SECONDARY_TEXT, opSignature } from '@/lib/opNodes'
import { itemArgs, itemRow } from '@/lib/flowItem'
import { importTimelineCuts } from './timeline'
import { spokenText, spokenTimeline } from './spokenCaptions'
import type { SpeechCheckWord } from '@/api/videoAnalysis'
import { deliveryPlan, joinDurations, timelineArgs } from './viralDelivery'
import type { GraphNode } from './flowGraph'
import type { FlowItem, FlowRun, FlowValue } from '@/api/flows'
import type { BoardDoc, BoardElement, GenerationOp, ImageElement, OpElement, OpInput, TextElement, VideoElement } from '@/types/board'

/**
 * Rebuild a completed app item as a chain of canvas nodes with its server settings and outputs. Match
 * current input signatures so opening does not rerun the workflow. Later edits invalidate only affected
 * steps and dependents. The frontend owns the canvas document format.
 */

const STEP = 820
const ROW = 760
const OP_W = 300
const MEDIA_W = 320

const OP_OF_TOOL: Record<string, GenerationOp> = {
  edit_image: 'edit', generate_image: 'generate', composite: 'composite', place_on_screen: 'composite',
  key_mask: 'mask', mask_adjust: 'mask', mask_combine: 'mask', shape_mask: 'mask', generate_video: 'video', concat_video: 'concat',
  storyboard: 'storyboard', prompt_template: 'text', generate_text: 'text', analyze_image: 'analyze', analyze_video: 'analyze', talent_pack: 'talent', qa_check: 'qa',
}

/**
 * Create a canvas containing the item's workflow and return a URL with ?focus= pointing to its final
 * result.
 */
export async function openItemInCanvas(run: FlowRun, item: FlowItem, editFilm = false, words?: SpeechCheckWord[]): Promise<string> {
  const doc = buildBoardDoc(run, item, { editFilm, words })
  const editor = editFilm && doc.elements.find(el => el.kind === 'op' && el.args.delivery_edit)
  if (editFilm && !editor) throw new Error('视频素材已失效，请重新连接')
  const row = itemRow(run, item)
  const label = row ? `表格第 ${row} 行` : `第 ${item.index + 1} 张`
  const proj = await projectsApi.createProject({ name: `${run.title || '应用'} · ${label}` })
  // The backend never parses canvases. Only write a graph whose links resolve.
  const elements = repairBoardGraph(doc.elements)
  await http.post(`/projects/${proj.id}/canvas/save`, { canvas_json: { ...doc, elements } })
  if (editor) return `/projects/${proj.id}?video=timeline&timeline=${encodeURIComponent(editor.id)}`
  const focus = finalOutput(elements)
  return `/projects/${proj.id}/workflow` + (focus ? '?focus=' + encodeURIComponent(focus) : '')
}

// The result of the last step nothing else consumes: what the user opened the run for.
function finalOutput(elements: BoardElement[]) {
  const ops = elements.filter((e): e is OpElement => e.kind === 'op')
  const consumed = new Set(ops.flatMap((op) => op.inputs.flatMap((i) => i.fromOp ? [i.fromOp] : [])))
  return ops.filter((op) => !consumed.has(op.id) && op.outputIds.length).at(-1)?.outputIds.at(-1)
}

// Preserve user-written copy verbatim unless a field marker or an entire quoted list is recognized.
export function designCopyLines(copy: unknown): string[] {
  if (typeof copy !== 'string' || /^(本屏无文字|无|no text)[。.]?$/i.test(copy.trim())) return []
  return copy.split(/\n+|[；;](?=\s*(?:主标题|副标题|标签|补充文案))/).flatMap(raw => {
    const text = raw.trim()
    const field = text.match(/^(?:主标题|副标题|标签|补充文案)\s*(?:[：:]\s*|(?=[“「"]))(.*)$/)
    if (!field) return text ? [text] : []
    const content = field[1].trim()
    if (!content || /^无[。.]?$/.test(content)) return []
    const quote = /“([^”]+)”|「([^」]+)」|"([^"]+)"/g
    const values = [...content.matchAll(quote)]
    if (!values.length || content.replace(quote, '').replace(/[\s、，,。；;]+/g, '')) return [content]
    return values.map(m => m[1] || m[2] || m[3])
  })
}

// Both live previews and saved boards use the same argument-to-port mapping.
export function boardInputs(n: GraphNode, slotEls: Record<string, string[]>, opIds: Record<string, string>, outsOf: Record<string, string[]>) {
  const spec = OP_BY_TOOL[n.tool]
  const inputs: OpInput[] = []
  for (const i of n.inputs ?? []) {
    if (i.arg === 'audio_source' && n.args?.audio_mode !== 'source') continue
    const port = spec?.inputs.find((p) => p.argKey === i.arg)
    if (!port) continue
    if (i.from.startsWith('slot:')) {
      for (const elId of slotEls[i.from.slice(5)] ?? []) inputs.push({ port: port.key, elementId: elId })
    } else {
      const up = i.from.slice(5)
      inputs.push({ port: port.key, elementId: outsOf[up]?.[0] ?? '', fromOp: opIds[up] })
    }
  }
  return n.tool === 'concat_video' ? importTimelineCuts(inputs, joinDurations(n.args ?? {})) : inputs
}

export function buildBoardDoc(run: Pick<FlowRun, 'graph'> & Partial<Pick<FlowRun, 'meta'>>, item: Pick<FlowItem, 'inputs' | 'steps' | 'overrides'>, { draft = false, editFilm = false, words }: { draft?: boolean; editFilm?: boolean; words?: SpeechCheckWord[] } = {}): BoardDoc {
  const now = Date.now()
  const els: BoardElement[] = []
  const seq = { image: 0, video: 0, text: 0 }
  const nextLabel = (k: 'image' | 'video' | 'text') => `${k === 'image' ? '图' : k === 'video' ? '视频' : '文本'}${++seq[k]}`

  const mediaEl = (v: FlowValue, x: number, y: number, op: GenerationOp, toolName?: string, talent?: { id: string; view?: string; group?: string }): ImageElement | VideoElement | TextElement => {
    if (v.kind === 'text') {
      const t: TextElement = { id: nanoid(8), kind: 'text', text: v.text ?? '', label: nextLabel('text'), x, y, w: MEDIA_W, h: 220, tone: 'card', createdAt: now, meta: { op, toolName, createdAt: now } }
      return t
    }
    const w = v.width || 768, h = v.height || 1024
    const dispH = Math.round((MEDIA_W * h) / w)
    if (v.kind === 'video') {
      return { id: nanoid(8), kind: 'video', url: v.url!, posterUrl: v.poster_url, label: nextLabel('video'), x, y, w: MEDIA_W, h: dispH, naturalW: w, naturalH: h, createdAt: now, meta: { op, toolName, createdAt: now } }
    }
    return {
      id: nanoid(8), kind: 'image', url: v.url!, remoteUrl: v.remote_url, label: nextLabel('image'), x, y, w: MEDIA_W, h: dispH, naturalW: w, naturalH: h, createdAt: now,
      meta: { op, toolName, createdAt: now, ...(talent ? { talent } : {}) },
    }
  }

  const addMedia = (el: ReturnType<typeof mediaEl>, copy?: unknown, title?: string) => {
    const lines = designCopyLines(copy)
    if (el.kind !== 'image' || !lines.length) {
      els.push(el)
      return
    }
    const ids = [el.id]
    const { createdAt } = el
    els.push({ id: nanoid(8), kind: 'frame', title: title || '图文排版', x: el.x, y: el.y, w: el.w, h: el.h, memberIds: ids, createdAt })
    els.push(el)
    let top = el.y + 12
    for (const [index, text] of lines.entries()) {
      const size = index ? 13 : 22
      const h = Math.ceil(text.length / Math.floor((el.w - 30) / size)) * Math.ceil(size * 1.3)
      const id = nanoid(8)
      ids.push(id)
      els.push({ id, kind: 'text', tone: 'plain', text, label: nextLabel('text'), style: defaultTextStyle(false, { fontSize: size, fontWeight: index ? 500 : 700 }),
        x: el.x + 15, y: top, w: el.w - 30, h, createdAt })
      top += h + 5
    }
  }

  // Place external inputs in the leftmost column.
  const slotEls: Record<string, string[]> = {}
  let sy = 0
  const keys = new Set([...(run.graph.slots ?? []).map((slot) => slot.key), ...Object.keys(item.inputs ?? {})])
  for (const key of keys) {
    const vals = item.inputs?.[key] ?? []
    slotEls[key] = vals.filter((v) => v.url || v.text).map((v) => {
      const talent = v.talent_id ? { id: v.talent_id, view: v.view, group: v.group } : undefined
      const el = mediaEl(v, draft ? -540 : -STEP, sy, 'upload', undefined, talent)
      // Older viral runs saved the uncut duration only in their run metadata.
      if (key === 'ref_video' && el.kind === 'video') {
        const seconds = Number(run.meta?.viral_video?.clip_duration)
        if (Number.isFinite(seconds) && seconds > 0) el.duration = seconds
      }
      if (v.label) el.name = v.label
      el.createdAt = now - 2
      sy += el.h + 80
      const input = run.meta?.input
      const first = key === 'anchor_1' && run.meta?.phase === 'rest' && input?.layerCopy && input.shots?.[0]?.kind !== '白底主图'
      addMedia(el, first ? input.confirmed?.[0]?.copy : undefined, '第 1 张')
      return el.id
    })
  }

  // Assign columns by dependency depth and stack each column vertically.
  const nodes = run.graph.nodes
  const deps = (ref: string) => nodes.find((n) => n.ref === ref)?.inputs?.filter((i) => i.from.startsWith('node:')).map((i) => i.from.slice(5)) ?? []
  const depth: Record<string, number> = {}
  const depthOf = (ref: string, seen = new Set<string>()): number => {
    if (depth[ref] != null) return depth[ref]
    if (seen.has(ref)) return 0
    seen.add(ref)
    const d = deps(ref).reduce((m, r) => Math.max(m, depthOf(r, seen) + 1), 0)
    depth[ref] = d
    return d
  }
  nodes.forEach((n) => depthOf(n.ref))
  // Prioritize recent elements in the viewport. For long chains show the final result and its node first.
  const finals = new Set((run.graph.outputs?.final ?? '').split(',').map((s) => s.trim()))
  const steps = new Map((item.steps ?? []).map((s) => [s.ref, s]))
  // Size each column for its widest output batch, such as multiple talent views, to prevent overlap.
  const maxDepth = Math.max(0, ...Object.values(depth))
  const colX: number[] = []
  let cx = 0
  for (let d = 0; d <= maxDepth; d++) {
    colX[d] = cx
    const outs = Math.max(1, ...nodes.filter((n) => depth[n.ref] === d).map((n) => (steps.get(n.ref)?.outputs ?? []).length))
    cx += draft ? 540 : Math.max(STEP, OP_W + 40 + outs * (MEDIA_W + 24) + 120)
  }
  const rowAt: Record<number, number> = {}
  const opIds: Record<string, string> = {}
  const outsOf: Record<string, string[]> = {}
  const ops: OpElement[] = []

  for (const n of nodes) {
    const d = depth[n.ref] ?? 0
    const row = rowAt[d] ?? 0
    rowAt[d] = row + 1
    const x = colX[d] ?? d * STEP
    const y = row * (draft ? 178 : ROW)
    const step = steps.get(n.ref)
    const createdAt = draft ? now : now - (finals.has('node:' + n.ref) ? 0 : 1)
    const talentId = step?.result?.talent_id ? String(step.result.talent_id) : ''
    const outputs = (step?.outputs ?? []).map((v, i) => {
      const el = mediaEl(v, x + OP_W + 40 + i * (MEDIA_W + 24), y, OP_OF_TOOL[n.tool] ?? 'edit', n.tool,
        talentId ? { id: talentId, view: v.view, group: `talent:${talentId}` } : undefined)
      const shot = step?.result?.shots?.[i]
      if (el.kind === 'video') {
        const duration = Number(step?.result?.duration ?? step?.args?.duration ?? n.args?.duration)
        if (Number.isFinite(duration) && duration > 0) el.duration = duration
      }
      if (el.kind === 'image' && shot?.motion && el.meta) {
        el.meta.shot = { index: Number(shot.index) || i + 1, title: String(shot.title ?? ''), motion: String(shot.motion), duration: Number(shot.duration) || undefined }
        if (shot.title) el.name = `${el.meta.shot.index}. ${shot.title}`
      }
      el.createdAt = createdAt
      addMedia(el, n.args?.design_copy, n.name)
      return el.id
    })
    // Template and copy nodes produce only text.
    if (!outputs.length && step?.text) {
      const el = mediaEl({ kind: 'text', text: step.text }, x + OP_W + 40, y, 'text', n.tool)
      el.createdAt = createdAt
      els.push(el)
      outputs.push(el.id)
    }
    const id = nanoid(8)
    opIds[n.ref] = id
    outsOf[n.ref] = outputs
    ops.push({
      id, kind: 'op', tool: n.tool, name: n.name, args: timelineArgs({ tool: n.tool, args: itemArgs(n, item) }), skill: n.skill, inputs: [], outputIds: outputs, lastRun: outputs,
      ...(step?.text && SECONDARY_TEXT.has(n.tool) ? { outputText: step.text } : {}),
      ...(n.tool === 'analyze_video' && typeof step?.result?.video_prompt === 'string' ? { outputText: step.result.video_prompt } : {}),
      status: step?.status === 'done' ? 'success' : step?.status === 'failed' ? 'error' : 'idle', error: step?.error || undefined,
      costUsd: step?.cost_usd || undefined, summary: typeof step?.result?.summary === 'string' ? step.result.summary : undefined,
      x, y, w: OP_W, h: draft ? 106 : 330, createdAt,
    })
  }

  // Convert server argument names back to ports.
  for (const n of nodes) {
    const op = ops.find((o) => o.id === opIds[n.ref])!
    op.inputs = boardInputs({ ...n, args: op.args }, slotEls, opIds, outsOf)
  }
  els.push(...ops)
  // Keep the actual aligned frames and mix as a locked-in take. The original
  // generation graph stays beside it. Text edits never depend on a paid job.
  const film = editFilm && !draft && deliveryPlan(run, item)
  if (film) {
    const master = els.find(e => e.id === outsOf[film.final.ref]?.[0])
    if (master?.kind === 'video') {
      master.duration = film.duration
      const measured = words && spokenTimeline(film.shots, film.fps, words)
      const inputs = film.shots.map((shot, index) => {
        const segment = measured?.segments[index]
        const { start, end } = segment ?? shot
        const spokenWords = segment?.words
        return {
          port: 'clips', elementId: master.id, subtitle: spokenWords ? spokenText(spokenWords) : shot.speech,
          edit: { trimIn: start, sourceEnd: end, ...(spokenWords?.length && { spokenWords }) },
        }
      })
      els.push({
        kind: 'op', id: nanoid(8), tool: 'concat_video', status: 'idle', inputs, outputIds: [],
        args: { fps: film.fps, delivery_edit: true, hide_captions: !words, ...(words && { caption_style: 'highlight' }) }, createdAt: now,
        x: master.x + master.w + 100, y: master.y, w: OP_W, h: 330,
      })
    }
  }
  const byId = new Map(els.map((e) => [e.id, e]))
  const getEl = (id: string) => byId.get(id)
  for (const op of ops) {
    if (op.status !== 'success') continue
    op.runSig = opSignature(op, getEl)
    const sourceIds = [...new Set(op.inputs.map((i) => i.elementId).filter(Boolean))]
    for (const id of op.outputIds) {
      const el = getEl(id)
      if (el && 'meta' in el && el.meta) el.meta.sourceIds = sourceIds
    }
  }
  return { schema: 'creator.board', version: 1, elements: els as BoardDoc['elements'], seq, updatedAt: now }
}
