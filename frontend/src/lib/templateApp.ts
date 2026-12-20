import { OP_BY_TOOL, type ParamSpec, type PortKind } from '@/lib/opNodes'
import { compileRecipe, type ServerGraph } from '@/lib/flowGraph'
import { cloneInputs, formSpecs } from './marketKit'
import { outfitInputs } from './lookbook'
import { wigInputs } from './wigTryon'
import type { FlowValue } from '@/api/flows'
import { prefillRecolor } from './productColors'
import type { Recipe } from '@/lib/recipes'

/**
 * 模板表单：任何能在服务端跑的流程模板都自动生成一张表单——「填表 → 开始生成」，
 * 背后仍是同一个模板编译成的服务端流程（关页不中断、逐项审核、zip 下载、在画布中打开）。
 * 表单只露出影响结果的少数参数：要填的文本（提示词模板节点）、张数 / 屏数、比例、清晰度、语言、字体、模型等；其余保持模板默认。
 */

/** 插槽怎么接素材：batch = 每张单独跑一项（批量），multi = 一项里用多张（参考图），single = 一张 */
export type SlotMode = 'batch' | 'multi' | 'single'

export interface TemplateSlot {
  key: string
  label: string
  kind: PortKind
  mode: SlotMode
  optional: boolean
  max: number
  hint?: string
}

export interface TemplateField {
  ref: string
  /** 节点名（表单分组标题） */
  node: string
  spec: ParamSpec
  /** 应用编辑器设成必填（文本类空着不让开始） */
  required?: boolean
}

export interface TemplateShape {
  slots: TemplateSlot[]
  /** 要用户填的文本：不接输入的「提示词模板」节点（模板里的文本常量） */
  texts: Array<{ ref: string; label: string; hint?: string; required?: boolean }>
  fields: TemplateField[]
  /** 不能在服务端跑时的原因 */
  blocked: string | null
}

// 表单里露出的参数（其余保持模板设定）；缓存类参数（分析结果、规划）永远不露出
const EXPOSE = new Set([
  'screens', 'count', 'shots', 'candidates', 'kind', 'platform', 'language', 'text_style', 'aspect_ratio', 'resolution',
  'format', 'style', 'with_images', 'duration', 'translate_to', 'camera', 'motion',
  // 本地免费节点里影响成品规格的
  'width', 'height', 'fill', 'background', 'direction', 'gap',
])
const TEXT_PORTS = new Set(['prompt_in', 'texts', 'source_text'])
const MAX_ITEMS = 12

function nodeName(recipe: Recipe, ref: string) {
  const n = recipe.nodes.find((x) => x.ref === ref)
  return n?.name || OP_BY_TOOL[n?.tool ?? '']?.title || ref
}

// 一次会产出多张的步骤：下游批量端口接它时要「逐张再跑一遍」，服务端流程还做不到（只会拿到第一张）
const MULTI_OUTPUT = new Set(['detail_page', 'slice_image', 'storyboard', 'compose_document'])

/** 有没有「上一步的多张产出 → 下一步逐张处理」：服务端流程不能对节点产出做 map，这类只能在画布里跑 */
function mapsOverOutputs(recipe: Recipe): boolean {
  const byRef = new Map(recipe.nodes.map((n) => [n.ref, n]))
  return recipe.nodes.some((n) => n.links.some((l) => {
    if (!l.from.startsWith('op:')) return false
    const port = OP_BY_TOOL[n.tool]?.inputs.find((p) => p.key === l.port)
    const up = byRef.get(l.from.slice(3))
    if (!port?.batch || !up) return false
    return MULTI_OUTPUT.has(up.tool) || (up.tool === 'generate_image' && Number(up.args.count ?? 1) > 1)
  }))
}

export function templateShape(recipe: Recipe): TemplateShape {
  let blocked: string | null = recipe.canvasOnly ?? (mapsOverOutputs(recipe) ? '要逐张处理上一步的多张产出' : null)
  if (!blocked) {
    try {
      compileRecipe(recipe)
    } catch (e: any) {
      blocked = e?.message || '这个模板不能在服务端运行'
    }
  }
  const slots: TemplateSlot[] = recipe.inputs.map((inp) => {
    let mode: SlotMode = 'single'
    for (const n of recipe.nodes) {
      for (const l of n.links) {
        if (l.from !== `in:${inp.key}`) continue
        const port = OP_BY_TOOL[n.tool]?.inputs.find((p) => p.key === l.port)
        if (port?.batch) mode = 'batch'
        else if (port?.multi && mode !== 'batch') mode = 'multi'
      }
    }
    const cfg = recipe.form?.slots?.[inp.key]
    return {
      key: inp.key, label: cfg?.label?.trim() || inp.label.replace(/（可选）/, ''), kind: inp.kind, mode,
      optional: cfg?.optional ?? /可选/.test(inp.label), max: mode === 'batch' ? MAX_ITEMS : mode === 'multi' ? 8 : 1, hint: cfg?.hint,
    }
  })
  // 同一多图端口绑定多个不同用途的参考时，每个插槽只收一张，保持顺序。
  for (const slot of slots) {
    if (slot.mode === 'multi' && recipe.nodes.some((n) => n.links.some((l) =>
      l.from === `in:${slot.key}` && n.links.some((other) => other.port === l.port && other.from !== l.from && other.from.startsWith('in:'))
    ))) {
      slot.mode = 'single'
      slot.max = 1
    }
  }
  const texts = recipe.nodes
    .filter((n) => n.tool === 'prompt_template' && !n.links.length)
    .map((n) => {
      const cfg = recipe.form?.texts?.[n.ref]
      return { ref: n.ref, label: cfg?.label?.trim() || n.name || '文本', hint: cfg?.hint, required: cfg?.required }
    })
  const fields: TemplateField[] = []
  for (const c of formCandidates(recipe)) {
    const cfg = recipe.form?.fields?.[`${c.ref}.${c.spec.key}`]
    if (!(cfg?.show ?? c.byDefault)) continue
    let spec: ParamSpec = { ...c.spec, label: cfg?.label?.trim() || c.spec.label, hint: cfg?.hint ?? c.spec.hint } as ParamSpec
    // 可选项子集：只留编辑器里勾选的（一个都没勾 = 不限制）
    if (cfg?.options?.length && (spec.type === 'select' || spec.type === 'segment')) {
      const allowed = (spec.options as Array<{ value: string | number }>).filter((o) => cfg.options!.includes(String(o.value)))
      if (allowed.length) spec = { ...spec, options: allowed } as ParamSpec
    }
    fields.push({ ref: c.ref, node: c.node, spec, required: cfg?.required })
  }
  return { slots, texts, fields, blocked }
}

// 分析缓存、规划结果、改了会换掉整条链路语义的参数：编辑器里也不给露出
const NEVER_EXPOSE = new Set(['attribute_spec', 'keep_spec', 'reference_crop_url', 'plan', 'plan_key', 'raw', 'mode', 'check_only', 'analyze', 'confirm_plan'])

/**
 * 表单能露出的全部参数（应用编辑器列出来让作者勾选），byDefault = 没配置时露不露出：
 * 规格类参数、模特、调用模型的节点里的模型 / 没接文本输入的画面文字 / 非「原样发送」的提示词。
 */
export function formCandidates(recipe: Recipe): Array<{ ref: string; node: string; spec: ParamSpec; byDefault: boolean }> {
  const out: Array<{ ref: string; node: string; spec: ParamSpec; byDefault: boolean }> = []
  for (const n of recipe.nodes) {
    const spec = OP_BY_TOOL[n.tool]
    if (!spec || n.tool === 'prompt_template') continue
    const fedText = n.links.some((l) => {
      const port = spec.inputs.find((p) => p.key === l.port)
      return port && TEXT_PORTS.has(port.argKey)
    })
    // 「原样发送」的节点是模板精心写好的专业提示词（多为英文）：表单里默认不露出提示词，只露出画面文字等
    const expert = !!n.args.raw
    const args = { ...spec.defaults, ...n.args }
    for (const p of spec.params) {
      // 只对这一步当前方式有意义的参数（例如「换模特」的模特描述不出现在「去背景」步骤里）
      if (NEVER_EXPOSE.has(p.key) || (p.when && !p.when(args))) continue
      const byDefault = EXPOSE.has(p.key) || p.type === 'talent'
        // 调用模型的节点：模型、没有接文本输入时的画面文字，以及非「原样发送」节点的提示词
        || (!spec.free && (p.type === 'model' || (p.type === 'text' && !fedText) || (p.type === 'prompt' && !fedText && !expert)))
      out.push({ ref: n.ref, node: nodeName(recipe, n.ref), spec: p, byDefault })
    }
  }
  return out
}

/** 当前参数（模板默认 + 节点设定 + 表单改动） */
export function nodeArgs(recipe: Recipe, ref: string, overrides: Record<string, Record<string, any>>) {
  const n = recipe.nodes.find((x) => x.ref === ref)
  if (!n) return {}
  return { ...OP_BY_TOOL[n.tool]?.defaults, ...n.args, ...overrides[ref] }
}

/**
 * 成品 = 没被别的步骤用掉的节点（模板的终点），按模板顺序；主图套图这类并列的几张都算。
 * 服务端 `outputs.final` 支持逗号分隔多个节点，结果按顺序拼在一起。
 */
export function finalRefs(recipe: Recipe): string[] {
  const used = new Set(recipe.nodes.flatMap((n) => n.links.filter((l) => l.from.startsWith('op:')).map((l) => l.from.slice(3))))
  const skip = new Set(['prompt_template', 'qa_check', 'rank_candidates'])
  const sinks = recipe.nodes.filter((n) => !used.has(n.ref) && !skip.has(n.tool)).map((n) => n.ref)
  if (sinks.length) return sinks
  const last = [...recipe.nodes].reverse().find((n) => !skip.has(n.tool)) ?? recipe.nodes[recipe.nodes.length - 1]
  return last ? [last.ref] : []
}

export function compileTemplateApp(
  recipe: Recipe,
  overrides: Record<string, Record<string, any>>,
  batchSlots: string[],
  defaultModel?: (m: 'image' | 'video' | 'text' | 'vision') => string | undefined,
): ServerGraph {
  const modified: Recipe = {
    ...recipe,
    nodes: recipe.nodes.map((n) => (overrides[n.ref] ? { ...n, args: { ...n.args, ...overrides[n.ref] } } : n)),
  }
  const fin = finalRefs(recipe)
  return compileRecipe(modified, { fanout: batchSlots, outputs: fin.length ? { final: fin.map((r) => `node:${r}`).join(',') } : undefined, defaultModel })
}

export const templateAppId = (recipeId: string) => `tpl:${recipeId}`

/** 首页「智能开始」识别到的规格（`lib/intent.ts parseParams` 的子集，避免循环依赖） */
export interface PrefillParams {
  count?: number
  aspect?: string
  platform?: { value: string }
  language?: { value: string }
  resolution?: string
  duration?: number
}

// Reuse the same setup when Smart Start opens the standalone form or the
// canvas dialog. Only accept options actually offered by the app schema.
export function detailPrefill(id: string, text: string, params: PrefillParams) {
  if (id === 'outfit_series') {
    const spec = formSpecs.get(id)!
    const looks = structuredClone(spec.fields.find(x => x.n === 'looks')!.d) as import('./lookbook').Look[]
    if (text.trim()) looks[0].product = text.trim()
    return { looks, ...(params.aspect && spec.ratios.includes(params.aspect) ? { aspectRatio: params.aspect } : {}),
      ...(params.resolution && ['2K', '4K'].includes(params.resolution) ? { resolution: params.resolution } : {}) }
  }
  if (id === 'wig_tryon') {
    const spec = formSpecs.get(id)!
    const options = spec.fields.find(field => field.n === 'scenes')!.labels!
    const count = params.count && Array.isArray(spec.counts) && spec.counts.includes(params.count) ? params.count : 0
    return {
      ...(text.trim() ? { wigNotes: text.trim() } : {}),
      ...(params.aspect && spec.ratios.includes(params.aspect) ? { aspectRatio: params.aspect } : {}),
      ...(params.resolution && ['2K', '4K'].includes(params.resolution) ? { resolution: params.resolution } : {}),
      ...(count ? { scenes: Object.keys(options).slice(0, count - 1), imageCount: count } : {}),
    }
  }
  if (id !== 'clone_detail' && id !== 'extreme_detail') return
  const spec = formSpecs.get(id)!
  const opts: Record<string, string | number> = {}
  const field = (key: string, value?: string) => {
    if (value && spec.fields.find(f => f.n === key)?.o?.includes(value)) opts[key] = value
  }
  if (id === 'clone_detail') {
    if (params.platform?.value === 'amazon') opts.cloneMode = 'amazon'
  } else {
    field('targetPlatform', params.platform?.value)
    if (params.count && Array.isArray(spec.counts) && spec.counts.includes(params.count)) opts.imageCount = params.count
  }
  if (params.aspect && spec.ratios.includes(params.aspect)) opts.aspectRatio = params.aspect
  if (params.resolution && ['2K', '4K'].includes(params.resolution)) opts.resolution = params.resolution
  const language = /中英双语|中英文/.test(text) ? '中英' : /中文|汉语/.test(text) ? '中文'
    : params.language?.value === 'English' ? '英文' : params.language?.value === '日本語' ? '日语'
      : /西班牙语|西语/.test(text) ? '西班牙语' : /韩语|韩文/.test(text) ? '韩语'
        : /法语|法文/.test(text) ? '法语' : /德语|德文/.test(text) ? '德语' : undefined
  field('outputLanguage', language)
  if (text) opts.styleInput = text
  return opts
}

function optionValues(spec: ParamSpec): string[] | null {
  return 'options' in spec && Array.isArray(spec.options) ? spec.options.map((o) => String(o.value)) : null
}

/**
 * 把首页带来的素材、文字和规格填进模板表单（界面打磨 · 智能开始）：
 * 图片按顺序放进图片插槽（只有一个插槽就全放进去）；有实质内容的文字填进第一个要填的文本（卖点 / 简介…）；
 * 张数 / 屏数 / 页数、比例、平台、语言、清晰度、时长只在选项合法时才填。模特填进「模特」参数。
 */
export function prefillTemplate(
  recipe: Recipe,
  images: Array<{ url: string; width?: number; height?: number; label?: string }>,
  text: string,
  params: PrefillParams,
  talentId?: string,
  front?: FlowValue,
) {
  const shape = templateShape(recipe)
  const values: Record<string, Array<{ kind: 'image' | 'text'; url?: string; width?: number; height?: number; label?: string; text?: string }>> = {}
  const detail = recipe.marketForm && detailPrefill(recipe.id, text, params)
  if (detail) {
    const photos = images.map(image => ({ ...image, kind: 'image' as const }))
    if (recipe.id === 'outfit_series') Object.assign(values, outfitInputs(front ? [...photos, front] : photos))
    else if (recipe.id === 'wig_tryon') {
      const inputs = wigInputs(front ? [...photos, front] : photos)
      Object.assign(values, inputs)
      if (inputs.aux.length) Object.assign(detail, { wardrobe: 'reference' })
    } else Object.assign(values, recipe.id === 'clone_detail' ? cloneInputs(photos) : { primary: photos })
    // A count is a number of panels, not the per-node number of candidates.
    return { values, overrides: { image: { detail } } as Record<string, Record<string, any>> }
  }
  const imageSlots = shape.slots.filter((s) => s.kind === 'image')
  const queue = [...images]
  imageSlots.forEach((slot, i) => {
    if (!queue.length) return
    const last = i === imageSlots.length - 1
    const take = imageSlots.length === 1 || last ? slot.max : 1
    values[slot.key] = queue.splice(0, take).map((im) => ({ kind: 'image', url: im.url, width: im.width, height: im.height, label: im.label }))
  })
  const overrides: Record<string, Record<string, any>> = {}
  const set = (ref: string, key: string, v: any) => { overrides[ref] = { ...overrides[ref], [key]: v } }
  // 「…卖点：A、B、C」这类写法只取冒号后面的内容，可以填进任何要填的文本；
  // 没写冒号时整句只填给「规划类」步骤（详情页、图文策划、分镜、写文案）当简介——画面文字这类会逐字画到图上的不填
  const t0 = shape.texts[0]
  const labeled = /(?:卖点|简介|商品信息|产品信息|文案|活动信息|参数)\s*[:：]\s*([\s\S]{4,})$/.exec(text)?.[1]?.trim()
  const PLANNERS = new Set(['detail_page', 'compose_document', 'storyboard', 'generate_text'])
  const feedsPlanner = !!t0 && recipe.nodes.some((n) => PLANNERS.has(n.tool) && n.links.some((l) => l.from === `op:${t0.ref}`))
  if (t0 && labeled) set(t0.ref, 'template', labeled)
  else if (t0 && feedsPlanner && text.length >= 10) set(t0.ref, 'template', text)
  for (const f of shape.fields) {
    const { key } = f.spec
    const opts = optionValues(f.spec)
    const ok = (v: string) => !opts || opts.includes(v)
    if ((key === 'count' || key === 'screens' || key === 'shots') && params.count) {
      if (f.spec.type === 'number') set(f.ref, key, Math.min(f.spec.max, Math.max(f.spec.min, params.count)))
      else if (ok(String(params.count))) set(f.ref, key, params.count)
    } else if (key === 'aspect_ratio' && params.aspect && ok(params.aspect)) set(f.ref, key, params.aspect)
    else if (key === 'platform' && params.platform && ok(params.platform.value)) set(f.ref, key, params.platform.value)
    else if ((key === 'language' || key === 'translate_to') && params.language && ok(params.language.value)) set(f.ref, key, params.language.value)
    else if (key === 'resolution' && params.resolution && ok(params.resolution)) set(f.ref, key, params.resolution)
    else if (key === 'duration' && params.duration && ok(String(params.duration))) set(f.ref, key, String(params.duration))
  }
  if (recipe.marketForm) {
    const spec = formSpecs.get(recipe.id)
    if (spec?.imageEdit) {
      if (params.resolution && ['1K', '2K', '4K'].includes(params.resolution)) set('image', 'resolution', params.resolution)
      const color = recipe.id === 'product_recolor' ? prefillRecolor(text) : undefined
      if (color) set('image', 'targetColor', color.targetColor)
      if (text) set('image', 'instruction', color?.instruction ?? text)
    } else if (text) set('image', 'prompt', text)
    if (recipe.id !== 'text_to_image') {
      const max = spec?.assets.find((slot) => slot.zone === 'primary')?.max ?? 8
      values.primary = images.slice(0, max).map((v) => ({ ...v, kind: 'image' }))
      delete values.model
      delete values.aux
    }
  }
  if (text && (recipe.id === 'text_image' || recipe.id === 'text_video')) set(recipe.nodes[0].ref, 'prompt', text)
  if (text && recipe.id === 'concept_series') set('brief', 'template', text)
  if (talentId) for (const n of recipe.nodes) if (n.tool === 'talent_pack') set(n.ref, 'talent_id', talentId)
  return { values, overrides }
}
