import { plannedOps } from './runModels'
import { imageRoute, mediaPrice } from '@/lib/mediaRouting'
import { useEngineStore } from '@/stores/engine'
import { useStudioStore } from '@/stores/studio'
import { billableUsd, findModel, quoteModel, formatCost, type ModelOption } from '@/lib/models'
import { OP_BY_TOOL, fixedVideoReference, isStale, needsRun, resolvedPortIds, upstreamOpIds, type GetEl } from '@/lib/opNodes'
import type { BoardElement, OpElement } from '@/types/board'

/**
 * 运行前的费用预估（CLAUDE.md §26「费用透明」）：节点「运行」按钮、选中工具条的一键操作、输入框发送、流程「运行全部」、
 * 智能体的执行前确认都用这一份。价格来自引擎模型目录（每次调用的标价）；没指定模型时按偏好设置 / 引擎默认模型算。
 * 这是预估：实际按引擎结算，结果卡片和节点上显示实际花费。
 */

type Modality = 'image' | 'video' | 'text' | 'vision'

/** 目录里没有价格时的保守估计（每次调用） */
const FALLBACK: Record<Modality, number> = { image: 0.045, video: 0.98, text: 0.01, vision: 0.01 }

function defaultModel(models: ModelOption[], modality: Modality): ModelOption | undefined {
  const prefs = useStudioStore.getState().prefs
  const code = modality === 'image' ? prefs.imageModels[0] : modality === 'video' ? prefs.videoModels[0] : modality === 'vision' ? prefs.visionModel : prefs.textModel
  return findModel(models, code) ?? models.find((m) => m.modality === modality && m.isDefault)
}

/** 一次调用的价格 */
export function callPrice(modality: Modality, code?: string, models = useEngineStore.getState().models, resolution?: string, seconds=5, references=0, refVideoSeconds=0): number {
  const list=models.filter(m=>m.modality===modality || (modality==='vision' && m.modality==='text' && m.vision))
  const m = findModel(list, code) ?? defaultModel(list, modality)
  const price=m?quoteModel(m,resolution,seconds,references,refVideoSeconds):0
  return price>0?price:FALLBACK[modality]*(modality==='video'?seconds/5:1)
}

export interface Cost {
  usd: number
  /** 模型调用次数（0 = 本地处理，不花钱） */
  calls: number
}

const ZERO: Cost = { usd: 0, calls: 0 }

/**
 * 一个工具调用一次（items = 批量端口上的素材张数）要花多少。
 * firstRun：参考迁移 / 换模特第一次要多做一次分析（之后缓存在节点参数里）。
 */
export function estimateTool(tool: string, args: Record<string, any>, items = 1, firstRun = true): Cost {
  const spec = OP_BY_TOOL[tool]
  if (spec?.free || spec?.local) return ZERO
  const n = Math.max(1, items)
  const route = tool === 'edit_image' && imageRoute(args)
  if (route) {
    const price = mediaPrice(useEngineStore.getState().media, route, args)
    return { usd: (price ?? NaN) * n, calls: n }
  }
  const refs = (args.reference_images?.length || 0) + (args.reference_image || args.image_url || args.image || tool === 'edit_image' ? 1 : 0)
  const img = () => callPrice('image', args.model, undefined, args.resolution, 5, refs)
  const vis = () => callPrice('vision', (tool==='analyze_image'||tool==='analyze_video')?args.model:args.vision_model)
  const txt = () => {
    if (refs && (tool === 'detail_page' || tool === 'compose_document')) {
      const code = args.text_model || useStudioStore.getState().prefs.visionModel
      const model = findModel(useEngineStore.getState().models, code)
      return callPrice(model?.modality === 'text' && model.vision ? 'text' : 'vision', code)
    }
    return callPrice('text', tool === 'generate_text' ? args.model : args.text_model)
  }
  let usd = 0
  let calls = 0
  switch (tool) {
    case 'generate_image': {
      const c = Math.min(4, Math.max(1, Number(args.count) || 1))
      usd = img() * c * n; calls = c * n; break
    }
    case 'edit_image': {
      if (args.mode === 'model_swap') {
        // 第一次：识别商品 + 抠遮罩 + 补画（两次改图）；关闭像素锁定或遮罩缓存后只补画一次
        const singlePass = args.lock === false || !!args.lock_mask_url || !firstRun
        usd = (img() * (singlePass ? 1 : 2) + (args.keep_spec ? 0 : vis())) * n; calls = (singlePass ? 1 : 2) * n
      } else { usd = img() * n; calls = n }
      break
    }
    case 'reference_transfer': {
      const c = Math.min(4, Math.max(1, Number(args.candidates) || 1))
      const analysis = firstRun && !args.attribute_spec ? vis() : 0
      usd = analysis + img() * c * n; calls = c * n; break
    }
    case 'generate_video': {
      const sec = Math.max(4, Number(args.duration) || 5)
      let refSec = Math.max(0, Number(args.reference_video_seconds) || 0)
      if (args.reference_roles) {
        const models = useEngineStore.getState().models
        const model = findModel(models, args.model) ?? defaultModel(models, 'video')
        const span = args.reference_end == null
          ? fixedVideoReference(args).reference_video_seconds
          : Math.round((Number(args.reference_end) - Number(args.reference_start)) * 1e6) / 1e6
        refSec = Math.min(15, model?.maxReferenceVideoSeconds || 15, Math.ceil(span))
      }
      usd = callPrice('video', args.model, undefined, args.resolution, sec, 0, refSec) * n; calls = n; break
    }
    case 'storyboard': {
      const shots = Math.min(6, Math.max(2, Number(args.shots) || 4))
      usd = txt() + img() * shots; calls = shots + 1; break
    }
    case 'detail_page': {
      // 生成前确认文案：第一次只规划文案；已有确认过的文案时只出图（屏数以文案为准）
      if (args.confirm_plan && !args.plan) { usd = txt(); calls = 1; break }
      const planned = Array.isArray(args.plan?.screens) ? args.plan.screens.length : 0
      const screens = planned || Math.max(1, Number(args.screens) || 5)
      usd = (args.plan ? 0 : txt()) + img() * screens; calls = screens; break
    }
    case 'compose_document': {
      if (args.confirm_plan && !args.plan) { usd = txt(); calls = 1; break }
      const planned = args.plan?.slides ?? args.plan?.sections
      const count = Array.isArray(planned) ? planned.length : Math.max(1, Number(args.count) || 6)
      const imgs = args.with_images === false ? 0 : count
      usd = (args.plan ? 0 : txt()) + img() * imgs; calls = Math.max(1, imgs); break
    }
    case 'split_layers':
      calls = args.subject === false ? 1 : 2; usd = vis() + img() * calls; break
    case 'analyze_image': case 'analyze_video': case 'qa_check': case 'talent_pack': case 'rank_candidates':
      usd = vis() * n; calls = n; break
    case 'generate_text':
      usd = txt() * n; calls = n; break
    default:
      usd = img() * n; calls = n
  }
  return { usd, calls }
}

/**
 * 和后端 agent/video_lines.go 一致：没有首帧时，只能图生视频的模型（WaveSpeed 线路、映射到它的默认模型）
 * 会换成能文生视频的同家族模型，估价也按换后的模型算。
 */
export function textVideoModel(models: ModelOption[], code?: string): string | undefined {
  const video = models.filter((m) => m.modality === 'video')
  const current = findModel(video, code) ?? defaultModel(video, 'video')
  if (!current?.capabilities || current.capabilities.includes('t2v')) return code
  const family = (m: ModelOption) => m.family ?? /-video-([a-z]+)/.exec(m.code)?.[1]
  const usable = video.filter((m) => m.capabilities?.includes('t2v'))
  return (usable.find((m) => family(m) === family(current)) ?? usable[0])?.code ?? code
}

/** 一个节点运行一次：批量端口按连入的素材张数算 */
export function estimateOp(op: OpElement, getEl: GetEl): Cost {
  const spec = OP_BY_TOOL[op.tool]
  if (!spec) return ZERO
  const batch = spec.inputs.find((p) => p.batch)
  const items = batch ? Math.max(1, resolvedPortIds(op, batch, getEl).length) : 1
  const refs = spec.inputs.find((p) => p.argKey === 'reference_images')
  let args = refs ? { ...op.args, reference_images: resolvedPortIds(op, refs, getEl) } : op.args
  // A wired port counts even before its upstream has produced anything (a keyframe still to run).
  const wired = (argKey: string) => op.inputs.some((i) => spec.inputs.find((p) => p.key === i.port)?.argKey === argKey)
  if (op.tool === 'generate_video' && !op.args.first_frame && !wired('first_frame') && !wired('reference_videos')) {
    args = { ...args, model: textVideoModel(useEngineStore.getState().models, op.args.model) }
  }
  if (op.tool === 'generate_video' && args.reference_roles && args.reference_end == null) {
    const port = spec.inputs.find(p => p.argKey === 'reference_videos')
    const id = port && resolvedPortIds(op, port, getEl)[0]
    if (id) args = { ...args, ...fixedVideoReference(args, getEl(id)) }
  }
  // buildOpRuns submits a separate job for each batch input. Multiple outputs
  // inside one job share a settlement, so only round after estimating that job.
  const unit = estimateTool(op.tool, args, 1, op.status !== 'success' || isStale(op, getEl))
  return { usd: billableUsd(unit.usd) * items, calls: unit.calls * items }
}

/** 运行这个节点（会连带跑需要跑的上游）一共要花多少；ups = 连带的上游步数 */
export function estimateOpRun(op: OpElement, getEl: GetEl): Cost & { ups: number } {
  const seen = new Set<string>()
  let usd = 0
  let calls = 0
  let ups = 0
  const visit = (o: OpElement, self: boolean) => {
    if (seen.has(o.id)) return
    seen.add(o.id)
    for (const u of upstreamOpIds(o, getEl)) {
      const up = getEl(u)
      if (up?.kind === 'op' && needsRun(up, getEl)) { visit(up, false); ups++ }
    }
    const c = estimateOp(o, getEl)
    usd += c.usd; calls += c.calls
    void self
  }
  visit(op, true)
  return { usd, calls, ups }
}

/** 流程「运行全部」：只算需要跑的节点（没成功过 / 改过参数 / 没产出），已是最新的不重跑 */
export function estimateFlow(elements: BoardElement[], targets?: Set<string>): Cost & { toRun: OpElement[]; upToDate: number } {
  const byId = new Map(elements.map((e) => [e.id, e]))
  const getEl: GetEl = (x) => byId.get(x)
  const ops = elements.filter((e): e is OpElement => e.kind === 'op' && (!targets || targets.has(e.id)))
  const pending = ops.filter((o) => needsRun(o, getEl))
  // Live inputs can come from shared producers outside the current view.
  const toRun = targets ? plannedOps(elements, pending.map(o => o.id)) : pending
  let usd = 0
  let calls = 0
  for (const o of toRun) { const c = estimateOp(o, getEl); usd += c.usd; calls += c.calls }
  return { usd, calls, toRun, upToDate: ops.length - pending.length }
}

/** 「≈ 5 积分」；本地处理返回「免费」 */
export function costLabel(c: Cost, prefix = '≈ '): string {
  if (!Number.isFinite(c.usd)) return '待估价'
  if (c.calls === 0) return '免费'
  return `${prefix}${formatCost(c.usd)}`
}
