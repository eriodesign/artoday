import { OP_BY_TOOL, type ParamSpec, type PortKind } from '@/lib/opNodes'
import { compileRecipe, type ServerGraph } from '@/lib/flowGraph'
import { cloneInputs, formSpecs } from './marketKit'
import { outfitInputs } from './lookbook'
import { wigInputs } from './wigTryon'
import type { FlowValue } from '@/api/flows'
import { prefillRecolor } from './productColors'
import type { Recipe } from '@/lib/recipes'

/**
 * Build a form for each server-compatible recipe. Expose key inputs such as text, counts, ratio,
 * resolution, language, typeface and model. Keep remaining defaults. Server runs survive closing the page
 * and support review, ZIP download and canvas editing.
 */

/**
 * A batch slot runs one item per image. A multi slot uses multiple references in one item. A single slot
 * takes one image.
 */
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
  /** Node name used as a form section heading. */
  node: string
  spec: ParamSpec
  /** The app editor marks this field as required. Empty required text prevents execution. */
  required?: boolean
}

export interface TemplateShape {
  slots: TemplateSlot[]
  /** Unconnected prompt template nodes provide text fields for the user. */
  texts: Array<{ ref: string; label: string; hint?: string; required?: boolean }>
  fields: TemplateField[]
  /** Reason server execution is unavailable. */
  blocked: string | null
}

// Expose selected parameters and keep template defaults for the rest. Always hide cached analysis and plans.
const EXPOSE = new Set([
  'screens', 'count', 'shots', 'candidates', 'kind', 'platform', 'language', 'text_style', 'aspect_ratio', 'resolution',
  'format', 'style', 'with_images', 'duration', 'translate_to', 'camera', 'motion',
  // Local settings that affect the final output format.
  'width', 'height', 'fill', 'background', 'direction', 'gap',
])
const TEXT_PORTS = new Set(['prompt_in', 'texts', 'source_text'])
const MAX_ITEMS = 12

function nodeName(recipe: Recipe, ref: string) {
  const n = recipe.nodes.find((x) => x.ref === ref)
  return n?.name || OP_BY_TOOL[n?.tool ?? '']?.title || ref
}

// A downstream batch port needs to iterate over multiple upstream outputs. Server runs currently take only the first.
const MULTI_OUTPUT = new Set(['detail_page', 'slice_image', 'storyboard', 'compose_document'])

/**
 * Detect per-output iteration between steps. These recipes require the canvas because server graphs
 * cannot map over node outputs.
 */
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
  // When multiple reference roles share one image port, accept one image per slot and retain order.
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
    // Keep only options selected by the editor. An empty selection leaves all options available.
    if (cfg?.options?.length && (spec.type === 'select' || spec.type === 'segment')) {
      const allowed = (spec.options as Array<{ value: string | number }>).filter((o) => cfg.options!.includes(String(o.value)))
      if (allowed.length) spec = { ...spec, options: allowed } as ParamSpec
    }
    fields.push({ ref: c.ref, node: c.node, spec, required: cfg?.required })
  }
  return { slots, texts, fields, blocked }
}

// Hide cached analyses, saved plans and settings that change the meaning of the workflow even in the app editor.
const NEVER_EXPOSE = new Set(['attribute_spec', 'keep_spec', 'reference_crop_url', 'plan', 'plan_key', 'raw', 'mode', 'check_only', 'analyze', 'confirm_plan'])

/**
 * List controls the author can expose. byDefault selects the initial set, including format, talent,
 * model, unconnected image text and prompts that allow rewriting.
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
    // Verbatim nodes have carefully authored prompts, often in English. Expose image text and keep those prompts hidden by default.
    const expert = !!n.args.raw
    const args = { ...spec.defaults, ...n.args }
    for (const p of spec.params) {
      // Show only controls relevant to the current mode. For example, background removal has no talent description.
      if (NEVER_EXPOSE.has(p.key) || (p.when && !p.when(args))) continue
      const byDefault = EXPOSE.has(p.key) || p.type === 'talent'
        // Model nodes expose model choice, image text when unconnected and editable prompts when the node allows rewriting.
        || (!spec.free && (p.type === 'model' || (p.type === 'text' && !fedText) || (p.type === 'prompt' && !fedText && !expert)))
      out.push({ ref: n.ref, node: nodeName(recipe, n.ref), spec: p, byDefault })
    }
  }
  return out
}

/** Combine template defaults, node settings and form overrides. */
export function nodeArgs(recipe: Recipe, ref: string, overrides: Record<string, Record<string, any>>) {
  const n = recipe.nodes.find((x) => x.ref === ref)
  if (!n) return {}
  return { ...OP_BY_TOOL[n.tool]?.defaults, ...n.args, ...overrides[ref] }
}

/**
 * Treat all unconsumed nodes as final outputs in template order. The server accepts multiple
 * comma-separated node refs in outputs.final and concatenates results in that order.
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

/**
 * Use a subset of parseParams from lib/intent.ts for home page settings to avoid a circular dependency.
 */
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
 * Prefill the template from home. Distribute photos in order or put them all in a single slot. Use the
 * first text field for meaningful content. Apply valid format, destination, language, resolution and
 * duration choices and fill the talent parameter.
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
  // For labeled selling points, use only the value after the colon in any text field.
  // Send unlabeled sentences only to planning steps as briefs. Keep them out of fields that render literal text.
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
