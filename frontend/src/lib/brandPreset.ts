import type { BrandPresetValues } from '@/api/brandKits'
import { OP_BY_TOOL } from '@/lib/opNodes'
import type { Recipe } from '@/lib/recipes'
import type { TemplateShape } from '@/lib/templateApp'

// Apply brand presets to form parameters.
// Only fill unset or default parameters. Preserve an explicitly English template when the preset language is Chinese.

const PLANNERS = new Set(['detail_page', 'compose_document', 'storyboard'])
const KEYS: Array<keyof BrandPresetValues & string> = ['platform', 'language', 'text_style', 'resolution']

const optionValues = (spec: { options?: Array<{ value: string }> }) => spec.options?.map((o) => o.value)

export function applyBrandPreset(recipe: Recipe, shape: TemplateShape, preset: BrandPresetValues, current: Record<string, Record<string, any>>) {
  const overrides: Record<string, Record<string, any>> = {}
  const applied: string[] = []
  const set = (ref: string, key: string, v: any) => { overrides[ref] = { ...overrides[ref], [key]: v } }
  for (const f of shape.fields) {
    const node = recipe.nodes.find((n) => n.ref === f.ref)
    if (!node || current[f.ref]?.[f.spec.key] !== undefined) continue
    const defaults = OP_BY_TOOL[node.tool]?.defaults ?? {}
    const chosen = node.args?.[f.spec.key]
    const deliberate = chosen !== undefined && chosen !== '' && chosen !== defaults[f.spec.key]
    if (f.spec.type === 'talent') {
      if (preset.talent_id && !chosen) { set(f.ref, f.spec.key, preset.talent_id); applied.push(`${f.ref}.${f.spec.key}`) }
      continue
    }
    const key = f.spec.key as (typeof KEYS)[number]
    if (!KEYS.includes(key) || deliberate) continue
    const v = preset[key]
    if (!v) continue
    const opts = optionValues(f.spec as any)
    if (opts && !opts.includes(String(v))) continue
    set(f.ref, f.spec.key, v)
    applied.push(`${f.ref}.${f.spec.key}`)
  }
  // Apply tone directly to planning steps because it has no form field.
  if (preset.tone?.trim()) {
    for (const n of recipe.nodes) if (PLANNERS.has(n.tool)) set(n.ref, 'brand_tone', preset.tone.trim())
  }
  return { overrides, applied }
}

/** Apply presets only to default values when creating a single canvas node. */
export function presetArgsFor(tool: string, args: Record<string, any>, preset: BrandPresetValues | undefined) {
  if (!preset) return args
  const spec = OP_BY_TOOL[tool]
  if (!spec) return args
  const next = { ...args }
  for (const p of spec.params ?? []) {
    const key = p.key as (typeof KEYS)[number]
    if (!KEYS.includes(key)) continue
    const v = preset[key]
    const opts = optionValues(p as any)
    if (!v || (opts && !opts.includes(String(v)))) continue
    if (next[key] === undefined || next[key] === '' || next[key] === spec.defaults?.[key]) next[key] = v
  }
  if (PLANNERS.has(tool) && preset.tone?.trim() && !next.brand_tone) next.brand_tone = preset.tone.trim()
  if (tool === 'talent_pack' && preset.talent_id && !next.talent_id) next.talent_id = preset.talent_id
  return next
}
