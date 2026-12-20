import { useBoardStore } from '@/stores/board'
import { useStudioStore } from '@/stores/studio'
import type { BoardElement, OpElement } from '@/types/board'
import { nodeDefaults } from './creationDefaults'
import { NODE_LIBRARY, acceptsOutput, invalidatedArgs, nodePreset, opSpecFor, outputKind, patchNodeArgs, portAcceptsMany, wouldCycle } from './opNodes'
import { frameOwnerMap, layerName } from './layers'

type Args = Record<string, unknown>

// A lock protects a layer from every edit, the agent's included. Only an explicit
// unlock of the layer itself passes, the same as in the layers panel.
function guardLocked(els: BoardElement[], unlocking = false) {
  const owners = frameOwnerMap(useBoardStore.getState().elements)
  for (const el of els) {
    if (owners.get(el.id)?.locked) throw new Error(`「${layerName(el)}」所在的编组或画板已锁定，请先解锁`)
    if (el.locked && !unlocking) throw new Error(`「${layerName(el)}」已锁定，请先解锁（canvas_update 传 locked: false）`)
  }
}

function specFor(tool: unknown) {
  const spec = NODE_LIBRARY.find(s => s.tool === tool)
  if (!spec) throw new Error('未知节点，请用 canvas_catalog 查询')
  return nodePreset(spec.tool) ?? spec
}

function editOp(op: OpElement, args: Args) {
  const b = useBoardStore.getState()
  const spec = opSpecFor(op)
  const params = args.params ?? {}
  for (const [key, value] of Object.entries(params)) {
    const p = spec.params.find(p => p.key === key)
    if (!p) throw new Error('未知参数 ' + key)
    const valid = p.type === 'toggle' ? typeof value === 'boolean'
      : p.type === 'number' ? typeof value === 'number' && value >= p.min && value <= p.max
      : p.type === 'select' || p.type === 'segment' ? p.options.some(o => o.value === value)
      : typeof value === 'string'
    if (!valid) throw new Error('参数值不正确 ' + key)
  }
  const inputs = [...op.inputs]
  if (args.inputs !== undefined) {
    if (!Array.isArray(args.inputs)) throw new Error('连线必须是数组')
    inputs.length = 0
    for (const { port, id } of args.inputs) {
      const source = b.get(id)
      const kind = outputKind(source)
      const entry = spec.inputs.find(p => p.key === port)
      if (!source || !kind || !entry || !acceptsOutput(entry, kind, source.kind === 'op' ? source.tool : undefined)) throw new Error('不兼容的输入端口或图层 ' + port)
      if (wouldCycle(op.id, id, b.elements)) throw new Error('连线不能形成循环')
      if (!portAcceptsMany(entry) && inputs.some(i => i.port === port)) throw new Error('该端口只接受一个输入')
      inputs.push(source.kind === 'op' ? { port, fromOp: id, elementId: '' } : { port, elementId: id })
    }
  }
  let current = op
  if (args.inputs !== undefined) {
    for (const { key } of spec.inputs) {
      const links = (list: OpElement['inputs']) => list.filter(i => i.port === key).map(i => i.fromOp ?? i.elementId)
      if (JSON.stringify(links(op.inputs)) !== JSON.stringify(links(inputs))) {
        current = { ...current, args: invalidatedArgs(current, key, inputs) }
      }
    }
  }
  return { ...op, args: patchNodeArgs(current, params), inputs }
}

export function canvasEdit(name: string, args: Args) {
  const b = useBoardStore.getState()
  if (name === 'canvas_catalog') {
    if (!args.tool) return NODE_LIBRARY.map(({ tool, title, output }) => ({ tool, title, output }))
    const { inputs, params, output } = specFor(args.tool)
    return { inputs, params, output }
  }
  if (name === 'canvas_undo') {
    if (!(args.redo ? b.future : b.past).length) throw new Error('没有可恢复的编辑')
    if (args.redo) b.redo()
    else b.undo()
    return { restored: true }
  }
  const get = (id: string) => {
    const e = b.get(id)
    if (!e) throw new Error('图层不存在 ' + id)
    return e
  }
  if (name === 'canvas_add' || name === 'canvas_update') {
    let el: BoardElement
    if (name === 'canvas_update') {
      el = get(String(args.id))
      if (el.kind === 'pending' || (el.kind === 'op' && el.status === 'running')) throw new Error('请等待任务完成')
      guardLocked([el], args.locked === false)
    } else {
      const base = { id: b.newId(), createdAt: Date.now(), w: 320, h: 256,
        x: b.elements.reduce((x, e) => Math.max(x, e.x + e.w + 80), b.viewCenter.x - 160), y: b.viewCenter.y - 128 }
      if (args.kind === 'text') el = { ...base, kind: 'text', title: '', text: '', label: b.nextLabel('text'), tone: 'card' }
      else if (args.kind === 'frame') el = { ...base, kind: 'frame', title: '画板', w: 960, h: 720 }
      else if (args.kind === 'op') {
        const spec = specFor(args.tool)
        el = { ...base, kind: 'op', tool: spec.tool, inputs: [], outputIds: [], status: 'idle',
          args: { ...spec.defaults, ...nodeDefaults(spec, useStudioStore.getState().prefs) } }
      } else throw new Error('未知图层类型')
    }
    if (args.params || args.inputs) {
      if (el.kind !== 'op') throw new Error('仅节点支持参数和连线')
      el = editOp(el, args)
    }
    if (typeof args.text === 'string' && el.kind === 'text') el = { ...el, text: args.text }
    if (typeof args.title === 'string' && (el.kind === 'frame' || el.kind === 'text')) el = { ...el, title: args.title }
    for (const k of ['x', 'y', 'w', 'h'] as const) {
      const v = args[k]
      if (v !== undefined) {
        if (typeof v !== 'number' || !Number.isFinite(v) || ((k === 'w' || k === 'h') && v <= 0)) throw new Error('位置或尺寸无效')
        el = { ...el, [k]: v }
      }
    }
    if (typeof args.name === 'string') el = { ...el, name: args.name }
    for (const k of ['hidden', 'locked'] as const) if (typeof args[k] === 'boolean') el = { ...el, [k]: args[k] }
    if (name === 'canvas_add') {
      b.addElements([el], { select: true })
      b.focus([el.id])
    } else b.updateElement(el.id, el, { history: true })
    return { id: el.id }
  }
  if (!Array.isArray(args.ids) || !args.ids.length) throw new Error('请选择图层')
  const ids = [...new Set<string>(args.ids)]
  const selected = ids.map(get)
  if (name === 'canvas_select') {
    b.setSelection(ids)
    b.focus(ids)
  } else if (name === 'canvas_reorder') {
    const where = args.where
    if (where !== 'front' && where !== 'back' && where !== 'forward' && where !== 'backward') throw new Error('未知顺序')
    guardLocked(selected)
    b.reorder(ids, where)
  } else if (name === 'canvas_delete') {
    if (selected.some(e => e.kind === 'pending' || (e.kind === 'op' && e.status === 'running'))) throw new Error('请等待任务完成')
    guardLocked(selected)
    b.removeElements(ids)
  } else throw new Error('未知画布操作')
  return { ids }
}
