import { useBoardStore } from '@/stores/board'
import { useStudioStore } from '@/stores/studio'
import { emitBoardChoreography, snapshotBoard, type ChoreographyAgent } from './agentChoreography'
import { canvasEdit } from './canvasEdit'
import { canvasFulfill } from './canvasExternalRun'
import { FILM_COMMANDS, canvasFilm } from './canvasFilm'
import { canvasMedia } from './canvasMedia'
import { startMockCanvasRun } from './canvasMockRun'
import { nodeDefaults } from './creationDefaults'
import { OP_BY_TOOL } from './opNodes'
import type { BoardElement, OpElement } from '@/types/board'

const CHOREOGRAPHY_SKIP = new Set([
  'canvas_inspect',
  'canvas_catalog',
  'canvas_search',
  'film_inspect',
  'video_measure_curve',
  'motion_templates',
])

// A chain of awaited edits can run entirely in microtasks. Give React Flow a
// task boundary before its nested store updates reach React's depth limit.
const WRITES_PER_TURN = 8
let writeTurn: { session: number; count: number; end: Promise<void> } | undefined

function beginWriteTurn(session: number) {
  const end = new Promise<void>(resolve => setTimeout(resolve, 0))
  const turn = { session, count: 0, end }
  void end.then(() => {
    if (writeTurn === turn) writeTurn = undefined
  })
  return turn
}

function field(value: unknown, limit: number) {
  if (typeof value !== 'string' || value.length > limit) throw new Error('内容格式不正确')
  return value
}

// During a lazy route transition the previous board can still be mounted.
export function onCanvasRoute(projectId: string) {
  return window.location.pathname.split('/').slice(1, 3).join('/') === 'projects/' + projectId
}

// Only expose explicit fields. Never serialize the board, auth state or signed media URLs.
function checkedBoard(session: number, args: Record<string, unknown>) {
  const b = useBoardStore.getState()
  if (b.session !== session || !b.projectId || !onCanvasRoute(b.projectId) || !b.canvasId || b.loading || b.teamRole === 'viewer' || b.conflict) throw new Error('当前画布不可用，请先打开可编辑的画布并解决保存冲突。')
  if (args.projectId !== undefined && args.projectId !== b.projectId) throw new Error('目标和当前画布不一致，请先确认项目。')
  return b
}

export async function canvasCommand(session: number, name: string, args: Record<string, unknown>,
  ensureActive: () => void, onRun?: (finished: Promise<boolean>) => void, agent?: ChoreographyAgent) {
  let b = checkedBoard(session, args)
  const write = !CHOREOGRAPHY_SKIP.has(name) && !(name === 'canvas_fulfill' && args.action === 'progress')
  if (write) {
    while (writeTurn?.session === session && writeTurn.count >= WRITES_PER_TURN) {
      await writeTurn.end
      ensureActive()
      b = checkedBoard(session, args)
    }
    if (writeTurn?.session !== session) writeTurn = beginWriteTurn(session)
    writeTurn.count++
  }
  const before = write ? snapshotBoard(b.elements) : null
  const result = await runCanvasCommand(session, b, name, args, ensureActive, onRun, agent)
  if (before) {
    try {
      emitBoardChoreography(before, useBoardStore.getState().elements, name, args, agent)
    } catch { /* Never let visual choreography interrupt an MCP command. */ }
  }
  return result
}

async function runCanvasCommand(session: number, b: ReturnType<typeof checkedBoard>, name: string, args: Record<string, unknown>,
  ensureActive: () => void, onRun?: (finished: Promise<boolean>) => void, agent?: ChoreographyAgent) {
  const check = () => {
    ensureActive()
    checkedBoard(session, args)
  }
  if (['canvas_import', 'canvas_search', 'canvas_upload'].includes(name)) return canvasMedia(name, args, check, session, agent)
  if ((FILM_COMMANDS as readonly string[]).includes(name)) return canvasFilm(name, args, check, onRun)
  if (name === 'canvas_fulfill') return canvasFulfill(session, args, check, onRun, agent)
  if (name === 'canvas_run') {
    const id = field(args.id, 128)
    if (args.mock === true) {
      const { finished } = startMockCanvasRun(session, id, check, {
        durationMs: typeof args.mockDurationMs === 'number' ? args.mockDurationMs : undefined,
        text: typeof args.mockText === 'string' ? args.mockText : undefined,
        fail: args.mockFail === true,
      })
      onRun?.(finished)
      return { started: true, id, mock: true, poll: 'canvas_inspect' }
    }
    const { finished } = await useStudioStore.getState().startCanvasRun(id, check)
    onRun?.(finished)
    return { started: true, id, poll: 'canvas_inspect' }
  }
  if (name === 'canvas_inspect') {
    const offset = Number(args.offset) || 0
    return { projectId: b.projectId, name: b.projectName, total: b.elements.length, layers: b.elements.slice(offset, offset + 100).map(e => ({
      id: e.id, kind: e.kind, label: e.label, name: e.name, selected: b.selectedIds.includes(e.id),
      x: e.x, y: e.y, w: e.w, h: e.h, locked: e.locked, hidden: e.hidden,
      ...(e.kind === 'text' && { title: e.title, text: e.text.slice(0, 1500) }),
      ...(e.kind === 'frame' && { title: e.title, members: e.memberIds }),
      ...(e.kind === 'pending' && { opId: e.opId, mediaKind: e.mediaKind, status: e.status, progress: e.progress, statusText: e.statusText, title: e.title }),
      ...(e.kind === 'op' && { tool: e.tool, status: e.status, progress: e.progress, statusText: e.statusText, summary: e.summary, awaiting: e.awaiting, failed: !!e.error, inputs: e.inputs, outputs: e.outputIds }),
      ...(e.kind === 'film' && {
        title: e.plan.title,
        episodeName: e.plan.episodeName,
        episodes: 1 + (e.chapters?.length ?? 0),
        scenes: e.plan.scenes.length,
        shots: e.plan.scenes.reduce((n, s) => n + s.shots.length, 0),
        castCount: e.plan.cast.length,
        setsCount: e.plan.sets.length,
        ratio: e.plan.ratio,
        language: e.plan.language,
        audio: e.plan.audio,
        dubbing: !!e.plan.dubbing,
        dubbingLipsync: !!e.plan.dubbingLipsync,
        masterId: e.plan.master?.id,
        open: b.filmId === e.id,
      }),
    })) }
  }
  if (name === 'canvas_arrange') {
    const cols = Number(args.columns)
    if (!Number.isInteger(cols) || cols < 1 || cols > 8) throw new Error('列数应为 1 到 8')
    const items = b.selectedIds.map(id => b.get(id)!)
    if (items.length < 2 || items.some(e => !e || e.locked || e.hidden || !['image', 'text'].includes(e.kind)
      || b.elements.some(f => f.kind === 'frame' && f.memberIds?.includes(e.id)))) throw new Error('请选择至少两个未锁定、未编组的图片或文本')
    const w = Math.max(...items.map(e => e.w)) + 32
    const h = Math.max(...items.map(e => e.h)) + 32
    const x = Math.min(...items.map(e => e.x))
    const y = Math.min(...items.map(e => e.y))
    b.updateMany(Object.fromEntries(items.map((e, i) => [e.id, { x: x + i % cols * w, y: y + Math.floor(i / cols) * h }])), { history: true })
    return { arranged: items.length }
  }
  const x = b.elements.reduce((right, e) => Math.max(right, e.x + e.w + 80), b.viewCenter.x - 150)
  const y = b.viewCenter.y - 130
  const createdAt = Date.now()
  const added: BoardElement[] = []
  if (name === 'canvas_notes') {
    if (!Array.isArray(args.notes) || !args.notes.length || args.notes.length > 24) throw new Error('支持 1 到 24 张便签')
    const notes = args.notes.map(n => ({ title: field(n.title, 80), text: field(n.text, 4000) }))
    notes.forEach((note, i) => added.push({ ...note, id: b.newId(), kind: 'text', label: b.nextLabel('text'),
      tone: 'note', x: x + i % 3 * 352, y: y + Math.floor(i / 3) * 288, w: 320, h: 256, createdAt }))
  } else if (name === 'canvas_workflow') {
    const image = b.get(field(args.imageId, 128))
    if (image?.kind !== 'image' || image.hidden) throw new Error('请指定画布上可见的图片')
    function add(tool: string, args: OpElement['args'], inputs: OpElement['inputs']) {
      const spec = OP_BY_TOOL[tool]
      const id = b.newId()
      added.push({ id, kind: 'op', tool, inputs, outputIds: [], status: 'idle', createdAt,
        x: x + added.length * 400, y, w: 300, h: 330,
        args: { ...spec.defaults, ...nodeDefaults(spec, useStudioStore.getState().prefs), ...args } })
      return id
    }
    const analyze = add('analyze_image', { task: 'describe' }, [{ port: 'image', elementId: image.id }])
    const copy = add('generate_text', { instruction: '根据原图特征写一段可直接用于生图的提示词，只输出提示词。要求：' + field(args.brief, 3000) },
      [{ port: 'source', elementId: '', fromOp: analyze }])
    const render = add('generate_image', {}, [{ port: 'refs', elementId: image.id }, { port: 'prompt_in', elementId: '', fromOp: copy }])
    if (args.motion) add('generate_video', { prompt: field(args.motion, 1500) }, [{ port: 'first', elementId: '', fromOp: render }])
  } else return canvasEdit(name, args)
  b.addElements(added, { select: true })
  const ids = added.map(e => e.id)
  b.focus(ids)
  return { added: ids, draft: true }
}
