import { isMediaPreset } from '@/lib/mediaRouting'
import { nodeDefaults } from './creationDefaults'
import { joinDurations, timelineArgs } from './viralDelivery'
import { importTimelineCuts } from './timeline'
import { toast } from '@/lib/toast'
import { useBoardStore } from '@/stores/board'
import { useStudioStore } from '@/stores/studio'
import { useStudioUi } from '@/stores/studioUi'
import { useEngineStore } from '@/stores/engine'
import { boundsOf, gridLayout, GAP, nearestRatioLabel, sizeForNatural } from '@/lib/boardLayout'
import { captureVideoFrame, downloadMedia, extFromUrl, uploadFile } from '@/lib/media'
import {
  OP_BY_TOOL, acceptsOutput, nodePreset, opSpecFor, connectInput, elementKind, invalidatedArgs, isMaskSource, opOutputKind, pickPort, pickedOutput, portAcceptsMany, wouldCycle, type PortKind,
} from '@/lib/opNodes'
import { OP_WIDTH } from '@/stores/studio'
import { placeRow, sizeForRatio } from '@/lib/boardLayout'
import { VIEW_META, type Talent, type TalentView } from '@/api/talents'
import { assignSlots, recipeFromOps, recipeSkill, type Recipe } from '@/lib/recipes'
import { useRecipeStore } from '@/stores/recipes'
import { useThemeStore } from '@/stores/theme'
import {
  alignPatches, composeLayers, defaultTextStyle, descendantIdsOf, distributePatches, effectiveHidden, effectiveLocked, elementsInFrame, frameOwnerMap, inFrame, type AlignMode,
} from '@/lib/layers'
import { presetArgsFor } from '@/lib/brandPreset'
import { defaultPreset, useBrandStore } from '@/stores/brand'
import type { BoardElement, FrameElement, ImageElement, OpElement, OpInput, TextElement, VideoElement } from '@/types/board'

function board() {
  return useBoardStore.getState()
}
function studio() {
  return useStudioStore.getState()
}

const getEl = (id: string) => board().get(id)

/** Use assets directly and resolve connected nodes to their selected outputs. */
function sourceOf(src: BoardElement | undefined): { kind: PortKind; input: (port: string) => OpInput } | null {
  if (!src) return null
  if (src.kind === 'op') {
    const kind = opOutputKind(src)
    return kind ? { kind, input: (port) => ({ port, elementId: pickedOutput(src, getEl) ?? '', fromOp: src.id }) } : null
  }
  const kind = elementKind(src)
  return kind ? { kind, input: (port) => ({ port, elementId: src.id }) } : null
}

function label(id: string) {
  return board().get(id)?.label ?? '素材'
}

function ratioOf(el: BoardElement | undefined): string {
  if (!el) return '16:9'
  if ((el.kind === 'image' || el.kind === 'video') && el.naturalW && el.naturalH) return nearestRatioLabel(el.naturalW, el.naturalH)
  return nearestRatioLabel(el.w, el.h)
}

/** First preferred image model. An empty value means automatic selection. */
function imageModel(): string | undefined {
  return studio().prefs.imageModels[0] || undefined
}

function videoModel(needEndFrame = false, needsT2V = false): string | undefined {
  const prefs = studio().prefs
  const models = useEngineStore.getState().models.filter((m) => m.modality === 'video')
  const preferred = prefs.videoModels.map((c) => models.find((m) => m.code === c)).filter(Boolean)
  const ok = preferred.find((m) => (!needEndFrame || m!.endFrame) && (!needsT2V || !m!.requiresImage))
  if (ok) return ok.code
  if (needEndFrame) return models.find((m) => m.endFrame)?.code
  return prefs.videoModels[0] || undefined
}

function instantiateRecipe(recipe: Recipe, slots: Record<string, string>, origin: { x: number; y: number }) {
  const st = board()
  const prefs = studio().prefs
  const idOf = new Map(recipe.nodes.map((n) => [n.ref, st.newId()]))
  const now = Date.now()
  return recipe.nodes.map((n): OpElement => {
    const spec = OP_BY_TOOL[n.tool]
    const skill = recipeSkill(recipe, n)
    const inputs: OpInput[] = []
    const needs: NonNullable<OpElement['needs']> = []
    for (const l of n.links) {
      const link = { port: l.port, ...(l.edit ? { edit: { ...l.edit } } : {}), ...(l.subtitle !== undefined ? { subtitle: l.subtitle } : {}) }
      if (l.from.startsWith('op:')) {
        const up = idOf.get(l.from.slice(3))
        if (up) inputs.push({ ...link, elementId: '', fromOp: up })
        continue
      }
      const elId = slots[l.from.slice(3)]
      const el = elId ? st.get(elId) : undefined
      if (!el) {
        const inp = recipe.inputs.find((i) => `in:${i.key}` === l.from)
        if (inp && !/可选/.test(inp.label) && !needs.some((x) => x.port === l.port && x.label === inp.label)) {
          needs.push({ port: l.port, label: inp.label, internal: [] })
        }
        continue
      }
      inputs.push(el.kind === 'op' ? { ...link, elementId: pickedOutput(el, getEl) ?? '', fromOp: el.id } : { ...link, elementId: el.id })
    }
    for (const x of needs) x.internal = inputs.filter((i) => i.port === x.port && i.fromOp).map((i) => i.fromOp!)
    return {
      id: idOf.get(n.ref)!,
      kind: 'op',
      tool: n.tool,
      ...(skill ? { skill: structuredClone(skill) } : {}),
      ...(needs.length ? { needs } : {}),
      ...(n.collapsed ? { collapsed: true } : {}),
      ...(n.drama ? { drama: structuredClone(n.drama) } : {}),
      ...(n.ugc ? { ugc: structuredClone(n.ugc) } : {}),
      ...(n.ugcRole ? { ugcRole: n.ugcRole } : {}),
      ...(n.note ? { note: n.note } : {}),
      ...(n.name ? { name: n.name } : {}),
      // Use presetArgsFor to replace only default values and pass the preferred tone to planning steps.
      // Presets carry the full editing configuration, including the input-derived aspect ratio.
      args: n.tool === 'edit_image' && n.args.market_fields ? structuredClone(n.args)
        : { ...presetArgsFor(n.tool, spec?.defaults ?? {}, defaultPreset(useBrandStore.getState().presets)?.metadata_json ?? undefined), ...(spec ? nodeDefaults(spec, prefs) : {}), ...timelineArgs(n) },
      inputs: n.tool === 'concat_video' ? importTimelineCuts(inputs, joinDurations(n.args)) : inputs,
      outputIds: [],
      status: 'idle',
      x: origin.x + n.dx,
      y: origin.y + n.dy,
      w: OP_WIDTH,
      h: 330,
      createdAt: now,
    }
  })
}

export const studioActions = {
  /**
   * Add key views with a shared talent ID and return their reference names. Default to the person role so
   * the server can combine the views and load the identity description.
   */
  addTalentToBoard(t: Talent, views: TalentView[] = ['front', '3q_left', 'profile_left', '3q_right', 'profile_right'], origin?: { x: number; y: number }): string[] {
    const st = board()
    let picked = views.filter((v) => t.views?.[v]).slice(0, 3)
    // Use original photos as identity references until standard views are available.
    if (!picked.length && t.views?.source_photo) picked = ['source_photo']
    if (!picked.length) {
      toast.message(`模特「${t.name}」还没有通过的视图`)
      return []
    }
    const sizes = picked.map(() => sizeForRatio(3 / 4, 'image'))
    const pos = placeRow(st.elements, sizes, { origin: origin ?? st.viewCenter })
    const now = Date.now()
    const els: ImageElement[] = picked.map((v, i) => ({
      id: st.newId(),
      kind: 'image',
      url: t.views[v]!,
      x: pos[i].x,
      y: pos[i].y,
      w: sizes[i].w,
      h: sizes[i].h,
      label: st.nextLabel('image'),
      name: `${t.name} · ${VIEW_META[v].label}`,
      meta: { op: 'talent', talent: { id: t.id, view: v, group: `talent:${t.id}` }, createdAt: now },
      createdAt: now,
    }))
    st.addElements(els)
    st.saveSoon()
    return els.map((e) => e.label!)
  },

  /** Create a canvas AI node and optionally attach assets to matching ports in order. */
  createOp(tool: string, opts: { inputIds?: string[]; port?: string; at?: { x: number; y: number }; select?: boolean } = {}): string | undefined {
    const preset = nodePreset(tool)
    const spec = preset ?? OP_BY_TOOL[tool]
    if (!spec) return undefined
    const st = board()
    const prefs = studio().prefs
    const inherited = nodeDefaults(spec, prefs)
    const op: OpElement = {
      id: st.newId(),
      kind: 'op',
      tool: spec.tool,
      // Apply brand defaults for destination, language, typography, resolution, talent and tone only to unchanged parameters.
      ...(preset && (preset.defaults.market_app === 'wig_tryon' || preset.defaults.market_fields?.lookbook) ? { needs: preset.inputs.filter(p => p.key === 'image' || p.key === 'refs')
        .map(p => ({ port: p.key, label: p.label, internal: [] })) } : preset?.defaults.market_framing ? { needs: [
        { port: 'image', label: '试穿人物照片', internal: [] }, { port: 'refs', label: '服装参考', internal: [] },
      ] } : preset?.defaults.market_fields ? { needs: [{ port: 'image', label: '待处理原图', internal: [] }] } : {}),
      args: preset
        ? preset.defaults.market_fields || preset.defaults.market_framing || preset.defaults.market_app === 'story_frames'
          ? { ...structuredClone(preset.defaults), ...(!preset.defaults.model && !isMediaPreset(preset.defaults.market_app) && inherited.model && { model: inherited.model }), ...(inherited.resolution && { resolution: inherited.resolution }) }
          : structuredClone(preset.defaults)
        : { ...presetArgsFor(tool, spec.defaults, defaultPreset(useBrandStore.getState().presets)?.metadata_json ?? undefined), ...inherited },
      inputs: [],
      outputIds: [],
      status: 'idle',
      x: 0,
      y: 0,
      w: OP_WIDTH,
      h: 330,
      createdAt: Date.now(),
    }
    const inputEls: BoardElement[] = []
    for (const id of opts.inputIds ?? []) {
      const el = st.get(id)
      const src = sourceOf(el)
      if (!el || !src) continue
      const port = opts.port ? spec.inputs.find((p) => p.key === opts.port) : pickPort(op, src.kind, isMaskSource(el))
      if (!port || !acceptsOutput(port, src.kind, el.kind === 'op' ? el.tool : undefined)) continue
      if (!portAcceptsMany(port)) op.inputs = op.inputs.filter((i) => i.port !== port.key)
      op.inputs.push(src.input(port.key))
      inputEls.push(el)
    }
    if (!preset && tool === 'generate_image' && !inherited.aspect_ratio && op.inputs.some(i => i.port === 'refs')) {
      op.args.aspect_ratio = 'auto'
    }
    const pos = opts.at
      ? { x: Math.round(opts.at.x), y: Math.round(opts.at.y - 40) }
      : placeRow(st.elements, [{ w: op.w, h: op.h }], { anchor: boundsOf(inputEls), origin: st.viewCenter })[0]
    op.x = pos.x
    op.y = pos.y
    st.addElements([op], { select: opts.select ?? true })
    if (opts.select !== false) st.focus([...inputEls.map((el) => el.id), op.id], true)
    return op.id
  },

  /**
   * Lay out the recipe, assign selected assets to its slots and connect its internal dependencies. Return
   * the new node IDs without executing and offer a single action to run the workflow.
   */
  /**
   * Arrange workflow elements from left to right, placing results beside their steps and aligning sources
   * to the first consumer. Preserve artboards, their contents and unrelated assets. Use measured
   * dimensions from sizeOf and keep the change undoable.
   */
  tidyFlow(sizeOf: (id: string) => { w: number; h: number } | undefined, scope?: Set<string>): number {
    const st = board()
    const owners = frameOwnerMap(st.elements)
    const all = st.elements.filter(e => (!scope || scope.has(e.id)) && !effectiveHidden(e, owners) &&
      !effectiveLocked(e, owners) && !owners.has(e.id) && e.kind !== 'pending')
    const frames = all.filter((e) => e.kind === 'frame')
    const inAnyFrame = (e: BoardElement) => frames.some((f) => f.id !== e.id && e.x >= f.x && e.y >= f.y && e.x + e.w <= f.x + f.w && e.y + e.h <= f.y + f.h)
    const ops = all.filter((e): e is OpElement => e.kind === 'op')
    if (!ops.length) return 0
    const byId = new Map(all.map((e) => [e.id, e]))
    const producer = new Map<string, OpElement>()
    for (const o of ops) for (const id of o.outputIds) if (byId.has(id)) producer.set(id, o)
    const upOps = (o: OpElement) => o.inputs
      .map((i) => (i.fromOp ? byId.get(i.fromOp) : i.elementId ? producer.get(i.elementId) : undefined))
      .filter((x): x is OpElement => !!x && x.kind === 'op' && x.id !== o.id)
    const rank = new Map<string, number>()
    const rankOf = (o: OpElement, stack = new Set<string>()): number => {
      if (rank.has(o.id)) return rank.get(o.id)!
      if (stack.has(o.id)) return 0
      stack.add(o.id)
      const ups = upOps(o)
      const r = ups.length ? Math.max(...ups.map((u) => rankOf(u, stack))) + 1 : 0
      rank.set(o.id, r)
      return r
    }
    ops.forEach((o) => rankOf(o))
    // Column zero holds sources. Step r goes at 2r + 1 and its outputs at 2r + 2.
    const cols = new Map<number, string[]>()
    const placed = new Set<string>()
    const put = (c: number, id: string) => {
      if (placed.has(id)) return
      placed.add(id)
      if (!cols.has(c)) cols.set(c, [])
      cols.get(c)!.push(id)
    }
    const byY = (a: string, b: string) => (byId.get(a)!.y - byId.get(b)!.y) || (byId.get(a)!.x - byId.get(b)!.x)
    const orderedOps = [...ops].sort((a, b) => (rank.get(a.id)! - rank.get(b.id)!) || (a.y - b.y))
    for (const o of orderedOps) {
      for (const i of o.inputs) {
        if (i.fromOp || !i.elementId || producer.has(i.elementId)) continue
        const el = byId.get(i.elementId)
        if (el && !inAnyFrame(el)) put(0, el.id)
      }
    }
    for (const o of orderedOps) {
      put(2 * rank.get(o.id)! + 1, o.id)
      for (const id of o.outputIds) { const el = byId.get(id); if (el && !inAnyFrame(el)) put(2 * rank.get(o.id)! + 2, id) }
    }
    const moved = [...cols.values()].flat()
    if (!moved.length) return 0
    const size = (id: string) => sizeOf(id) ?? { w: byId.get(id)!.w, h: byId.get(id)!.h }
    const ox = Math.min(...moved.map((id) => byId.get(id)!.x))
    const oy = Math.min(...moved.map((id) => byId.get(id)!.y))
    const GAP_X = 96
    const GAP_Y = 40
    const patches: Record<string, Partial<BoardElement>> = {}
    const top = new Map<string, number>()
    let x = ox
    for (const c of [...cols.keys()].sort((a, b) => a - b)) {
      const ids = cols.get(c)!
      // Top-align each output group to its producer and each source to its first consumer after ordering by dependency.
      if (c > 0 && c % 2 === 1) ids.sort((a, b) => byY(a, b))
      let y = oy
      for (const id of ids) {
        const anchor = c % 2 === 0 && c > 0 ? producer.get(id) : undefined
        if (anchor && top.has(anchor.id)) y = Math.max(y, top.get(anchor.id)!)
        patches[id] = { x: Math.round(x), y: Math.round(y) }
        top.set(id, y)
        y += size(id).h + GAP_Y
      }
      x += Math.max(...ids.map((id) => size(id).w)) + GAP_X
    }
    st.updateMany(patches, { history: true })
    st.saveSoon()
    st.focus(moved)
    return moved.length
  },

  /** Bind a different primary asset per film, with a single undo entry and no implicit execution. */
  applyVideoBatch(recipe: Recipe, bindings: Record<string, string>[], key: string) {
    const st = board()
    const root = recipe.nodes.filter(node => node.tool === 'concat_video').at(-1)
    if (!root || !bindings.length || st.teamRole === 'viewer' || !st.projectId) return []
    const w = Math.max(...recipe.nodes.map(n => n.dx)) + OP_WIDTH
    const h = Math.max(...recipe.nodes.map(n => n.dy)) + 440
    const rects = bindings.map(() => ({ x: 0, y: 0, w, h }))
    const positions = gridLayout(rects)
    const area = boundsOf(positions.map(p => ({ ...p, w, h })))!
    const [origin] = placeRow(st.elements, [area], { origin: st.viewCenter })
    const finals: string[] = []
    const all = bindings.flatMap((slots, i) => {
      const ops = instantiateRecipe(recipe, slots, { x: origin.x + positions[i].x, y: origin.y + positions[i].y })
      const film = ops[recipe.nodes.indexOf(root)]
      const asset = st.get(slots[key])
      const label = asset?.kind === 'image' || asset?.kind === 'video' ? asset.name || asset.label : undefined
      film.name = (film.name || recipe.name) + ' · ' + (label || String(i + 1))
      film.collapsed = true
      finals.push(film.id)
      return ops
    })
    st.addElements(all)
    st.setSelection(finals)
    st.focus(finals, true)
    return finals
  },

  applyRecipe(recipe: Recipe, opts: { slotIds?: Record<string, string>; inputIds?: string[]; at?: { x: number; y: number } } = {}): string[] {
    const st = board()
    if (recipe.builtin && recipe.marketForm) {
      useStudioUi.setState({ marketDialog: { id: recipe.id, inputs: opts.inputIds ?? [] } })
      return []
    }
    const inputEls = (opts.inputIds ?? []).map((id) => st.get(id)).filter(Boolean) as BoardElement[]
    const slots = opts.slotIds ?? assignSlots(recipe, inputEls)
    const w = Math.max(...recipe.nodes.map((n) => n.dx)) + OP_WIDTH
    const h = Math.max(...recipe.nodes.map((n) => n.dy)) + 330
    const origin = opts.at
      ? { x: Math.round(opts.at.x), y: Math.round(opts.at.y - 40) }
      : placeRow(st.elements, [{ w, h }], { anchor: boundsOf(inputEls), origin: st.viewCenter })[0]
    const ops = instantiateRecipe(recipe, slots, origin)
    st.addElements(ops, { select: true })
    st.focus(ops.map((o) => o.id), true)
    const missing = recipe.inputs.filter((i) => !slots[i.key] && !/可选/.test(i.label)).map((i) => i.label)
    const ids = ops.map((o) => o.id)
    if (recipe.id === 'drama_scene' || ops.some(o => o.tool === 'concat_video') && opts.slotIds) return ids
    toast.success(`已添加流程「${recipe.name}」`, {
      description: missing.length ? `还需连接：${missing.join('、')}` : recipe.hint ?? '检查参数后可直接运行整条流程',
      action: missing.length || ops.some(o => o.ugcRole) ? undefined : { label: '运行整条流程', onClick: () => void studio().runOps(ids) },
    })
    return ids
  },

  /** Save selected nodes as a personal workflow template. */
  async saveRecipe(opIds: string[], name: string) {
    const ops = opIds.map((id) => board().get(id)).filter((e): e is OpElement => e?.kind === 'op')
    const recipe = recipeFromOps(ops, getEl, name)
    if (!recipe) return false
    return useRecipeStore.getState().save(recipe)
  },

  /**
   * Connect an asset or upstream node. Replace a single-value connection and append to multi-value or
   * batch ports.
   */
  connect(opId: string, sourceId: string, portKey?: string, history = true): boolean {
    const st = board()
    const owners = frameOwnerMap(st.elements)
    const op = st.get(opId)
    const srcEl = st.get(sourceId)
    if (op?.kind !== 'op' || !srcEl || srcEl.id === op.id || effectiveLocked(op, owners) || effectiveHidden(op, owners) || effectiveHidden(srcEl, owners)) return false
    const src = sourceOf(srcEl)
    if (!src) {
      toast.message('这个节点不产出素材，不能连到其他节点')
      return false
    }
    if (wouldCycle(op.id, srcEl.id, st.elements)) {
      toast.message('不能形成循环连接')
      return false
    }
    const spec = opSpecFor(op)
    const port = portKey ? spec?.inputs.find((p) => p.key === portKey) : pickPort(op, src.kind, isMaskSource(srcEl))
    if (!port || !acceptsOutput(port, src.kind, srcEl.kind === 'op' ? srcEl.tool : undefined)) {
      toast.message(`「${port?.label ?? '这个端口'}」不接受${src.kind === 'image' ? '图片' : src.kind === 'video' ? '视频' : '文本'}`)
      return false
    }
    const input = src.input(port.key)
    const same = (i: OpInput) => i.port === port.key && (input.fromOp ? i.fromOp === input.fromOp : !i.fromOp && i.elementId === input.elementId)
    if (op.inputs.some(same)) return true
    st.updateElement(op.id, connectInput(op, input, portAcceptsMany(port)), { history })
    return true
  },

  /** Ports own input edges. Producing nodes own output edges. Preserve the assets at both ends. */
  disconnect(opId: string, link: OpInput | string) {
    const st = board()
    const op = st.get(opId)
    if (op?.kind !== 'op' || effectiveLocked(op, frameOwnerMap(st.elements))) return
    if (typeof link === 'string') {
      if (!op.outputIds.includes(link)) return
      st.updateElement(op.id, {
        outputIds: op.outputIds.filter(id => id !== link),
        lastRun: op.lastRun?.filter(id => id !== link),
        pick: op.pick === link ? undefined : op.pick,
      }, { history: true })
      return
    }
    const index = op.inputs.findIndex(i => i.port === link.port && i.slot === link.slot &&
      i.elementId === link.elementId && i.fromOp === link.fromOp)
    if (index < 0) return
    const inputs = op.inputs.filter((_, n) => n !== index)
    st.updateElement(op.id, { inputs, args: invalidatedArgs(op, link.port, inputs) }, { history: true })
  },

  /** Swap the target and reference images for reference transfer. */
  swapTransfer(opId: string) {
    const op = board().get(opId)
    if (op?.kind !== 'op' || op.tool !== 'reference_transfer') return
    const inputs = op.inputs.map((i) => (i.port === 'target' ? { ...i, port: 'reference' } : i.port === 'reference' ? { ...i, port: 'target' } : i))
    board().updateElement(op.id, { inputs, args: invalidatedArgs(op) } as Partial<BoardElement>, { history: true })
  },

  /** Use this selected node output for downstream connections. */
  pickOutput(opId: string, elementId: string) {
    const op = board().get(opId)
    if (op?.kind !== 'op' || !op.outputIds.includes(elementId)) return
    board().updateElement(op.id, { pick: elementId } as Partial<BoardElement>, { history: true })
    board().saveSoon()
  },

  branchImage(op: OpElement) {
    const st = board()
    const id = st.newId()
    const pos = placeRow(st.elements, [{ w: op.w, h: op.h }], { origin: { x: op.x, y: op.y + op.h + GAP } })[0]
    const branch: OpElement = {
      id, kind: 'op', tool: op.tool, name: (op.name || '图像') + ' · 新版', ...pos,
      w: op.w, h: op.h, args: structuredClone(op.args), inputs: structuredClone(op.inputs),
      needs: structuredClone(op.needs), skill: structuredClone(op.skill), note: op.note,
      outputIds: [], status: 'idle', createdAt: Date.now(),
    }
    st.addElements([branch], { select: true })
    st.focus([id], true)
    useStudioUi.getState().setPanelTab('inspect')
  },

  editImage(id: string, instruction: string, model?: string) {
    void studio().runTool('edit_image', { image: id, mode: 'edit', instruction, model: model ?? imageModel() }, {
      summary: `修改 @${label(id)}：${instruction}`,
      anchorId: id,
    })
  },

  inpaint(id: string, markUrl: string, instruction: string, model?: string) {
    void studio().runTool('edit_image', { image: id, mode: 'inpaint', mark_image: markUrl, instruction, model: model ?? imageModel() }, {
      summary: `局部重绘 @${label(id)}：${instruction}`,
      anchorId: id,
    })
  },

  outpaint(id: string, ratio: string) {
    void studio().runTool('edit_image', { image: id, mode: 'outpaint', aspect_ratio: ratio, model: imageModel() }, {
      summary: `把 @${label(id)} 扩展为 ${ratio}`,
      anchorId: id,
    })
  },

  removeBg(id: string) {
    void studio().runTool('edit_image', { image: id, mode: 'remove_bg', media_tool: 'cutout' }, { summary: `去除 @${label(id)} 的背景`, anchorId: id })
  },

  upscale(id: string) {
    void studio().runTool('edit_image', { image: id, mode: 'upscale', resolution: '4K', media_tool: 'upscale' }, { summary: `高清放大 @${label(id)}`, anchorId: id })
  },

  variation(id: string) {
    void studio().runTool('edit_image', { image: id, mode: 'variation', model: imageModel() }, { summary: `基于 @${label(id)} 生成变体`, anchorId: id })
  },

  imageToVideo(id: string, prompt: string, model?: string) {
    const prefs = studio().prefs
    void studio().runTool('generate_video', {
      prompt: prompt || 'Natural cinematic motion, subtle camera movement, keep the subject consistent',
      first_frame: id,
      aspect_ratio: ratioOf(board().get(id)),
      duration: prefs.duration,
      resolution: prefs.videoResolution,
      generate_audio: prefs.generateAudio,
      model: model ?? videoModel(),
      op: 'video',
    }, { summary: `让 @${label(id)} 动起来${prompt ? `：${prompt}` : ''}`, anchorId: id })
  },

  transition(firstId: string, lastId: string, prompt: string) {
    const prefs = studio().prefs
    const model = videoModel(true)
    if (!model) {
      toast.error('当前没有支持首尾帧的视频模型')
      return
    }
    void studio().runTool('generate_video', {
      prompt: prompt || 'Smooth cinematic transition from the first frame to the last frame',
      first_frame: firstId,
      last_frame: lastId,
      aspect_ratio: ratioOf(board().get(firstId)),
      duration: prefs.duration,
      resolution: prefs.videoResolution,
      generate_audio: prefs.generateAudio,
      model,
      op: 'transition',
    }, { summary: `用 @${label(firstId)} → @${label(lastId)} 生成首尾帧视频${prompt ? `：${prompt}` : ''}`, anchorId: lastId, refIds: [firstId, lastId] })
  },

  reversePrompt(id: string) {
    void studio().runTool('analyze_image', { image: id, task: 'reverse_prompt' }, { summary: `反推 @${label(id)} 的提示词`, anchorId: id })
  },

  async extendVideo(id: string, prompt: string) {
    const el = board().get(id) as VideoElement | undefined
    if (!el || el.kind !== 'video') return
    const tid = toast.loading('正在截取尾帧…')
    try {
      const { blob } = await captureVideoFrame(el.url, 'last')
      const asset = await uploadFile(blob, board().projectId, `${el.label ?? 'video'}-last.jpg`)
      toast.dismiss(tid)
      const prefs = studio().prefs
      void studio().runTool('generate_video', {
        prompt: prompt || el.meta?.prompt || 'Continue the motion naturally from this frame',
        first_frame: asset.url,
        aspect_ratio: ratioOf(el),
        duration: prefs.duration,
        resolution: prefs.videoResolution,
        generate_audio: prefs.generateAudio,
        model: el.meta?.model || videoModel(),
        op: 'extend',
      }, { summary: `延长 @${el.label}${prompt ? `：${prompt}` : ''}`, anchorId: id, refIds: [id] })
    } catch (err: any) {
      toast.error(err?.message || '截帧失败', { id: tid })
    }
  },

  async captureFrame(id: string, at: 'first' | 'last' | number) {
    const el = board().get(id) as VideoElement | undefined
    if (!el || el.kind !== 'video') return
    const tid = toast.loading('正在截帧…')
    try {
      const { blob, w, h } = await captureVideoFrame(el.url, at)
      const asset = await uploadFile(blob, board().projectId, `${el.label ?? 'video'}-frame.jpg`)
      const st = board()
      const size = sizeForNatural(w, h, 'image')
      const img: ImageElement = {
        id: st.newId(),
        kind: 'image',
        url: asset.url,
        naturalW: w,
        naturalH: h,
        x: el.x + el.w + GAP,
        y: el.y,
        w: size.w,
        h: size.h,
        label: st.nextLabel('image'),
        meta: { op: 'frame', sourceIds: [id], createdAt: Date.now() },
        createdAt: Date.now(),
      }
      st.addElements([img], { select: true })
      toast.success(`已截取为 ${img.label}`, { id: tid })
    } catch (err: any) {
      toast.error(err?.message || '截帧失败', { id: tid })
    }
  },

  regenerate(id: string) {
    const el = board().get(id)
    const meta = el && 'meta' in el ? el.meta : undefined
    if (!meta?.toolName || !meta.args) {
      toast.message('这个素材没有可复用的生成参数')
      return
    }
    void studio().runTool(meta.toolName, meta.args, { summary: `重新生成 @${label(id)}`, anchorId: id })
  },

  /** Restore an element's generation settings into the composer. */
  reuseParams(id: string) {
    const el = board().get(id)
    const meta = el && 'meta' in el ? el.meta : undefined
    if (!meta) return
    const st = studio()
    const isVideo = el?.kind === 'video'
    st.setMode(isVideo ? 'video' : 'image')
    if (meta.model) st.setPrefs(isVideo ? { videoModels: [meta.model] } : { imageModels: [meta.model] })
    if (meta.aspectRatio) st.setPrefs(isVideo ? { videoAspect: meta.aspectRatio } : { aspectRatio: meta.aspectRatio })
    st.setDraft(meta.userPrompt || meta.prompt || '')
    useStudioUi.getState().focusComposer()
  },

  reference(ids: string[]) {
    studio().pin(ids)
    useStudioUi.getState().focusComposer()
  },

  useTextAsPrompt(id: string) {
    const el = board().get(id)
    if (el?.kind !== 'text') return
    studio().setDraft(el.text)
    useStudioUi.getState().focusComposer()
  },

  arrange(ids: string[]) {
    const els = ids.map((id) => board().get(id)).filter((e): e is BoardElement => !!e && e.kind !== 'pending' && e.kind !== 'frame')
    const pos = gridLayout(els)
    const patches: Record<string, Partial<BoardElement>> = {}
    els.forEach((e, i) => { patches[e.id] = pos[i] })
    board().updateMany(patches, { history: true })
  },

  group(ids: string[]) {
    const st = board()
    const owners = frameOwnerMap(st.elements)
    const selected = new Set(ids)
    const els = st.elements.filter((e) => selected.has(e.id) && !effectiveLocked(e, owners) && e.kind !== 'pending' && e.kind !== 'frame')
    if (!els.length) return
    if (st.elements.some((e) => e.kind === 'frame' && e.memberIds?.some((id) => selected.has(id)))) {
      toast.message('请先解组，再重新编组')
      return
    }
    const b = boundsOf(els)
    if (!b) return
    const pad = 16
    const frame: FrameElement = {
      id: st.newId(),
      kind: 'frame',
      title: `编组 ${st.elements.filter((e) => e.kind === 'frame' && e.memberIds).length + 1}`,
      memberIds: els.map((el) => el.id),
      x: b.x - pad,
      y: b.y - pad,
      w: b.w + pad * 2,
      h: b.h + pad * 2,
      createdAt: Date.now(),
    }
    st.addElements([frame], { select: true })
  },

  ungroup(ids: string[]) {
    const st = board()
    const selected = new Set(ids)
    const groups = st.elements.filter((el): el is FrameElement =>
      el.kind === 'frame' && !el.locked && !!el.memberIds &&
      (selected.has(el.id) || el.memberIds.some((id) => selected.has(id))))
    if (!groups.length) return
    const members = new Set(groups.flatMap((g) => g.memberIds ?? []))
    st.removeElements(groups.map((g) => g.id))
    st.setSelection(st.elements.filter((el) => members.has(el.id)).map((el) => el.id))
  },

  async download(ids: string[]) {
    for (const id of ids) {
      const el = board().get(id)
      if (!el || (el.kind !== 'image' && el.kind !== 'video')) continue
      await downloadMedia(el.url, `${el.label ?? el.id}.${extFromUrl(el.url, el.kind === 'video' ? 'mp4' : 'png')}`)
    }
  },

  async copyPrompt(id: string) {
    const el = board().get(id)
    const text = el?.kind === 'text' ? el.text : el && 'meta' in el ? (el.meta?.prompt ?? '') : ''
    if (!text) {
      toast.message('没有可复制的提示词')
      return
    }
    await navigator.clipboard.writeText(text).catch(() => {})
    toast.success('已复制')
  },

  addText(text = '', title = '便签', at?: { x: number; y: number }) {
    const st = board()
    const c = at ?? st.viewCenter
    const el: BoardElement = {
      id: st.newId(),
      kind: 'text',
      text,
      title,
      tone: title === '输入文本' ? 'card' : 'note',
      x: c.x - 160,
      y: c.y - 80,
      w: 320,
      h: 160,
      label: st.nextLabel('text'),
      createdAt: Date.now(),
    }
    st.addElements([el], { select: true })
    if (!text) useStudioUi.getState().setEditingText(el.id)
    st.focus([el.id], true)
    return el.id
  },

  /** Center a text layer in the viewport and begin editing it. */
  addDesignText(at?: { x: number; y: number }) {
    const st = board()
    const c = at ?? st.viewCenter
    const el: TextElement = {
      id: st.newId(),
      kind: 'text',
      tone: 'plain',
      text: '输入文字',
      style: defaultTextStyle(useThemeStore.getState().resolved === 'dark'),
      x: Math.round(c.x - 160),
      y: Math.round(c.y - 40),
      w: 320,
      h: 80,
      label: st.nextLabel('text'),
      createdAt: Date.now(),
    }
    st.addElements([el], { select: true })
    useStudioUi.getState().setEditingText(el.id)
  },

  /** Update position, size, rotation, opacity or text styles across a selection. */
  setLayerProps(ids: string[], patch: Partial<BoardElement> | ((el: BoardElement) => Partial<BoardElement>), history = true) {
    const patches: Record<string, Partial<BoardElement>> = {}
    for (const id of ids) {
      const el = board().get(id)
      if (el && el.kind !== 'pending') patches[id] = typeof patch === 'function' ? patch(el) : patch
    }
    board().updateMany(patches, { history })
  },

  toggleLock(ids: string[]) {
    const st = board()
    const owners = frameOwnerMap(st.elements)
    const els = ids.map((id) => st.get(id)).filter(Boolean) as BoardElement[]
    if (!els.length) return
    const lock = !els.every((e) => e.locked)
    studioActions.setLayerProps(ids, { locked: lock })
    if (lock) {
      const affected = new Set(ids)
      for (const el of els) {
        if (el.kind === 'frame') descendantIdsOf(el.id, owners).forEach((id) => affected.add(id))
      }
      st.setSelection(st.selectedIds.filter((id) => !affected.has(id)))
    }
  },

  toggleHidden(ids: string[]) {
    const st = board()
    const owners = frameOwnerMap(st.elements)
    const els = ids.map((id) => st.get(id)).filter(Boolean) as BoardElement[]
    if (!els.length) return
    const hide = !els.every((e) => e.hidden)
    studioActions.setLayerProps(ids, { hidden: hide })
    if (hide) {
      const affected = new Set(ids)
      for (const el of els) {
        if (el.kind === 'frame') descendantIdsOf(el.id, owners).forEach((id) => affected.add(id))
      }
      st.setSelection(st.selectedIds.filter((id) => !affected.has(id)))
    }
  },

  /** Align a selection to its bounds or a single element to its artboard. */
  align(ids: string[], mode: AlignMode) {
    const st = board()
    const owners = frameOwnerMap(st.elements)
    const els = ids.map((id) => st.get(id)).filter((e): e is BoardElement => !!e && e.kind !== 'pending' && !effectiveLocked(e, owners))
    if (!els.length) return
    let container = null
    if (els.length === 1) {
      const e = els[0]
      container = st.elements.find((f) => f.kind === 'frame' && f.id !== e.id && inFrame(e, f)) ?? null
      if (!container) {
        toast.message('单个图层只能在画板里对齐，可多选后对齐')
        return
      }
    }
    st.updateMany(alignPatches(els, mode, container), { history: true })
  },

  distribute(ids: string[], axis: 'h' | 'v') {
    const st = board()
    const owners = frameOwnerMap(st.elements)
    const els = ids.map((id) => st.get(id)).filter((e): e is BoardElement => !!e && e.kind !== 'pending' && !effectiveLocked(e, owners))
    st.updateMany(distributePatches(els, axis), { history: true })
  },

  /**
   * Composite in layer order regardless of selection order. A single selected artboard clips its contents
   * to its bounds.
   */
  layerScope(ids: string[]) {
    const set = new Set(ids)
    const els = board().elements.filter((e) => set.has(e.id))
    if (els.length === 1 && els[0].kind === 'frame') {
      const f = els[0]
      return { els: elementsInFrame(f, board().elements), clip: f, background: f.fill, name: f.title }
    }
    return { els: els.filter((e) => e.kind !== 'frame'), clip: null, background: undefined, name: '合并图层' }
  },

  /** Create a merged image to the right of the selection while retaining all original layers. */
  async flatten(ids: string[]) {
    const scope = studioActions.layerScope(ids)
    const tid = toast.loading('正在合并图层…')
    try {
      const { blob, w, h, box } = await composeLayers(scope.els, { clip: scope.clip, background: scope.background })
      const asset = await uploadFile(blob, board().projectId, `${scope.name}.png`)
      const st = board()
      const sources = scope.els.filter((e) => !e.hidden).map((e) => e.id)
      const [pos] = placeRow(st.elements, [{ w: box.w, h: box.h }], { anchor: box, origin: st.viewCenter })
      const img: ImageElement = {
        id: st.newId(),
        kind: 'image',
        url: asset.url,
        naturalW: w,
        naturalH: h,
        x: pos.x,
        y: pos.y,
        w: Math.round(box.w),
        h: Math.round(box.h),
        label: st.nextLabel('image'),
        name: scope.name,
        meta: { op: 'flatten', sourceIds: sources, transparent: !scope.background, createdAt: Date.now() },
        createdAt: Date.now(),
      }
      st.addElements([img], { select: true })
      st.saveSoon()
      toast.success(`已合并为 ${img.label}`, { id: tid })
    } catch (err: any) {
      toast.error(err?.message || '合并失败', { id: tid })
    }
  },

  /** Export a selected artboard or composite multiple layers into a PNG. */
  async exportPng(ids: string[]) {
    const scope = studioActions.layerScope(ids)
    const tid = toast.loading('正在导出…')
    try {
      const { blob } = await composeLayers(scope.els, { clip: scope.clip, background: scope.background })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `${scope.name}.png`
      a.click()
      window.setTimeout(() => URL.revokeObjectURL(url), 2000)
      toast.success('已导出 PNG', { id: tid })
    } catch (err: any) {
      toast.error(err?.message || '导出失败', { id: tid })
    }
  },

  /** Export one page per artboard with editable native text in PPTX or Word. */
  async exportOffice(kind: 'pptx' | 'docx', ids: string[]) {
    const tid = toast.loading(kind === 'pptx' ? '正在导出 PPTX…' : '正在导出 Word…')
    try {
      const { pagesFor, exportPptx, exportDocx } = await import('@/lib/office')
      const pages = pagesFor(ids, board().elements)
      const name = board().projectName || '导出'
      if (kind === 'pptx') await exportPptx(pages, name)
      else await exportDocx(pages, name)
      toast.success(kind === 'pptx' ? `已导出 PPTX（${pages.length} 页，文字可编辑）` : `已导出 Word（${pages.length} 节）`, { id: tid })
    } catch (err: any) {
      toast.error(err?.message || '导出失败', { id: tid })
    }
  },

  /** Export one PSD layer per element for extracted layers or artboard designs. */
  async exportPsd(ids: string[]) {
    const scope = studioActions.layerScope(ids)
    const tid = toast.loading('正在导出 PSD…')
    try {
      const { exportPsd } = await import('@/lib/psd')
      await exportPsd(scope.els, { clip: scope.clip, background: scope.background, name: scope.name })
      toast.success('已导出 PSD（每个元素一层）', { id: tid })
    } catch (err: any) {
      toast.error(err?.message || '导出失败', { id: tid })
    }
  },

  /** Use AI to separate a clean background, a transparent subject and editable text. */
  splitLayers(id: string) {
    useStudioUi.setState({ layerIds: [id] })
  },

  /** Edit or translate text in the image with precise typography. */
  retext(id: string, edits: Array<{ from: string; to: string }>, translateTo?: string, model?: string) {
    const changes = edits.filter((e) => e.from.trim() && e.from !== e.to)
    const desc = translateTo ? `翻译为${translateTo}` : changes.map((e) => `「${e.from}」→「${e.to || '删除'}」`).join('，')
    void studio().runTool('edit_image', {
      image: id, mode: 'retext', text_edits: changes, translate_to: translateTo || undefined, model: model ?? imageModel(),
    }, { summary: `改 @${label(id)} 的文字：${desc}`, anchorId: id })
  },

  /** Adjust angle, lighting, depth of field and color in the same scene. */
  cameraEdit(id: string, opts: { camera_angle?: string; lighting?: string; focus?: string; color_grade?: string }, summary: string) {
    void studio().runTool('edit_image', { image: id, mode: 'camera', ...opts, model: imageModel() }, { summary: `@${label(id)} ${summary}`, anchorId: id })
  },

  addFrame() {
    const st = board()
    const c = st.viewCenter
    const el: FrameElement = {
      id: st.newId(),
      kind: 'frame',
      title: `画板 ${st.elements.filter((e) => e.kind === 'frame').length + 1}`,
      x: c.x - 400,
      y: c.y - 300,
      w: 800,
      h: 600,
      createdAt: Date.now(),
    }
    st.addElements([el], { select: true })
  },
}
