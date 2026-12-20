import { OP_BY_TOOL } from '@/lib/opNodes'
import type { Recipe } from '@/lib/recipes'
import { finalRefs } from '@/lib/templateApp'
import { APP_EXAMPLE_DATA, CONTACT_SHEET_DATA, GENERATED_EXAMPLES, HAND_PICKED_EXAMPLES } from '@/lib/recipeExamplesData'

/**
 * Show only real outputs from this template or its exact workflow. Examples live in recipeExamplesData.ts
 * and public/examples/. When no sample exists, diagram the specified count, ratio, sections, pages or
 * video.
 */

export interface RecipeExample {
  inputs: string[]
  outputs: string[]
}

export const RECIPE_EXAMPLES: Record<string, RecipeExample> = { ...GENERATED_EXAMPLES, ...HAND_PICKED_EXAMPLES }

/** Examples for dedicated apps. */
export const APP_EXAMPLES: Record<string, RecipeExample> = APP_EXAMPLE_DATA

/** Sign-in page samples include talent views, original photos and outputs. */
export const CONTACT_SHEET = CONTACT_SHEET_DATA

export type OutputKind = 'image' | 'long' | 'slides' | 'doc' | 'video' | 'text'

/** One output specification describes a count and ratio, plus the section count for long images. */
export interface OutputSpec {
  kind: OutputKind
  count: number
  /** Width divided by height. */
  aspect: number
  /** Number of sections in a long image. */
  sections?: number
  label: string
}

function ratio(v: unknown, fallback: number) {
  const m = typeof v === 'string' ? /^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/.exec(v) : null
  return m ? Number(m[1]) / Number(m[2]) : fallback
}

function num(v: unknown, fallback: number) {
  const n = Number(v)
  return Number.isFinite(n) && n > 0 ? n : fallback
}

function sliceCount(args: Record<string, unknown>) {
  return args.mode === 'grid2' ? 4 : args.mode === 'grid3' ? 9 : num(args.count, 6)
}

const ratioLabel = (a: number) => {
  const known: Array<[number, string]> = [[1, '1:1'], [3 / 4, '3:4'], [4 / 3, '4:3'], [9 / 16, '9:16'], [16 / 9, '16:9'], [2 / 3, '2:3'], [3 / 2, '3:2']]
  return known.find(([k]) => Math.abs(k - a) < 0.01)?.[1] ?? ''
}

/**
 * Infer outputs from terminal nodes and any form overrides in args. Account for stitched sections,
 * product screens, document pages, videos, square listings, image batches and one edit per input.
 */
export function recipeOutputs(recipe: Recipe, argsOf: (ref: string) => Record<string, any> = (ref) => recipe.nodes.find((n) => n.ref === ref)?.args ?? {}): OutputSpec[] {
  const byRef = new Map(recipe.nodes.map((n) => [n.ref, n]))
  const all = (ref: string) => ({ ...OP_BY_TOOL[byRef.get(ref)?.tool ?? '']?.defaults, ...argsOf(ref) })
  const upstreamCount = (ref: string): number => {
    const n = byRef.get(ref)
    for (const l of n?.links ?? []) {
      if (!l.from.startsWith('op:')) continue
      const up = byRef.get(l.from.slice(3))
      if (!up) continue
      const a = all(up.ref)
      if (up.tool === 'detail_page') return num(a.screens, 5)
      if (up.tool === 'slice_image') return sliceCount(a)
      if (up.tool === 'storyboard') return num(a.shots, 4)
      return upstreamCount(up.ref)
    }
    return 0
  }
  const specs: OutputSpec[] = []
  for (const ref of finalRefs(recipe)) {
    const n = byRef.get(ref)
    if (!n) continue
    const a = all(ref)
    switch (n.tool) {
      case 'stitch_images': {
        const sections = upstreamCount(ref) || 3
        const vertical = a.direction !== 'horizontal'
        specs.push({ kind: 'long', count: 1, aspect: vertical ? 1 / 4 : 4, sections, label: `${num(a.width, 750)} 宽长图 · ${sections} 屏` })
        break
      }
      case 'detail_page': {
        const c = num(a.screens, 5)
        specs.push({ kind: 'image', count: c, aspect: ratio(a.aspect_ratio, 3 / 4), label: `${c} 屏` })
        break
      }
      case 'compose_document': {
        const slides = a.format !== 'doc'
        const c = num(a.count, slides ? 6 : 5)
        specs.push({ kind: slides ? 'slides' : 'doc', count: c, aspect: slides ? ratio(a.aspect_ratio, 16 / 9) : 3 / 4, label: slides ? `${c} 页演示文稿` : `${c} 节图文文档` })
        break
      }
      case 'generate_video':
      case 'concat_video': {
        const secs = num(a.duration, 5)
        specs.push({ kind: 'video', count: 1, aspect: ratio(a.aspect_ratio, 16 / 9), label: n.tool === 'concat_video' ? '拼接成片' : `${secs} 秒视频` })
        break
      }
      case 'fit_canvas': {
        const w = num(a.width, 2000)
        const h = num(a.height, w)
        specs.push({ kind: 'image', count: 1, aspect: w / h, label: `${w}×${h}` })
        break
      }
      case 'storyboard': {
        const c = num(a.shots, 4)
        specs.push({ kind: 'image', count: c, aspect: ratio(a.aspect_ratio, 16 / 9), label: `${c} 个镜头` })
        break
      }
      case 'slice_image': {
        const c = sliceCount(a)
        const grid = a.mode === 'grid2' || a.mode === 'grid3'
        specs.push({ kind: 'image', count: c, aspect: grid ? 1 : 3, label: grid ? `${c} 张` : `${c} 段` })
        break
      }
      case 'generate_text':
      case 'analyze_image':
      case 'prompt_template':
        specs.push({ kind: 'text', count: 1, aspect: 3 / 4, label: '文案' })
        break
      default: {
        const c = n.tool === 'generate_image' ? num(a.count, 1) : 1
        // Batch image edits produce one result per input.
        const batch = n.links.some((l) => l.from.startsWith('in:') && OP_BY_TOOL[n.tool]?.inputs.find((p) => p.key === l.port)?.batch)
        specs.push({ kind: 'image', count: c, aspect: ratio(a.aspect_ratio, 3 / 4), label: batch ? '每张输入出 1 张' : '' })
      }
    }
  }
  // Combine identical parallel formats and fill in missing labels from the count and ratio.
  const merged: OutputSpec[] = []
  for (const s of specs) {
    const last = merged[merged.length - 1]
    if (last && last.kind === 'image' && s.kind === 'image' && !s.label && !last.label && Math.abs(last.aspect - s.aspect) < 0.01) last.count += s.count
    else merged.push({ ...s })
  }
  for (const s of merged) {
    if (s.kind === 'image' && !s.label) {
      const r = ratioLabel(s.aspect)
      s.label = `${s.count} 张${r ? ` ${r}` : ''}`
    }
  }
  return merged
}

/** Summarize image counts, ratios, long image widths and section counts in one line. */
export function outputsLabel(specs: OutputSpec[]) {
  return specs.map((s) => s.label).filter(Boolean).join(' + ')
}
