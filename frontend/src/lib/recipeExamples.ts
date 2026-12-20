import { OP_BY_TOOL } from '@/lib/opNodes'
import type { Recipe } from '@/lib/recipes'
import { finalRefs } from '@/lib/templateApp'
import { APP_EXAMPLE_DATA, CONTACT_SHEET_DATA, GENERATED_EXAMPLES, HAND_PICKED_EXAMPLES } from '@/lib/recipeExamplesData'

/**
 * 模板卡片的示例与「将产出」示意（界面打磨 P2 / P4）。
 *
 * 示例图只用**这个模板（或同一条链路）真实跑出来的结果**（数据在 recipeExamplesData.ts，图在 `public/examples/`）。
 * 没有真实示例的模板不配图，画一个按成品规格（张数、比例、长图屏数、页数、视频）推导出来的示意，不拿别的结果冒充。
 */

export interface RecipeExample {
  inputs: string[]
  outputs: string[]
}

export const RECIPE_EXAMPLES: Record<string, RecipeExample> = { ...GENERATED_EXAMPLES, ...HAND_PICKED_EXAMPLES }

/** 封装好的应用（不是画布模板）的示例 */
export const APP_EXAMPLES: Record<string, RecipeExample> = APP_EXAMPLE_DATA

/** 登录页印样：模特视图、实拍、成品 */
export const CONTACT_SHEET = CONTACT_SHEET_DATA

export type OutputKind = 'image' | 'long' | 'slides' | 'doc' | 'video' | 'text'

/** 成品的一种规格：几张、什么比例；长图带屏数 */
export interface OutputSpec {
  kind: OutputKind
  count: number
  /** 宽 / 高 */
  aspect: number
  /** 长图的屏数 */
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
 * 从模板的终点节点推导成品规格（`args` 可传表单里改过的参数）：
 * 拼接 → 长图（屏数取上游详情页 / 切图）；详情页 → N 屏；图文策划 → N 页；视频；白底排版 → 方图；生图 → 张数 × 比例；改图 → 每张输入一张。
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
        // 批量端口上的改图：每张输入出一张
        const batch = n.links.some((l) => l.from.startsWith('in:') && OP_BY_TOOL[n.tool]?.inputs.find((p) => p.key === l.port)?.batch)
        specs.push({ kind: 'image', count: c, aspect: ratio(a.aspect_ratio, 3 / 4), label: batch ? '每张输入出 1 张' : '' })
      }
    }
  }
  // 并列的同规格成品合并（主图套图 = 4 张 1:1）；没写规格说明的按「N 张 比例」补上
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

/** 一句话的成品说明：「4 张 1:1」「750 宽长图 · 5 屏 + 4 张 3:4」 */
export function outputsLabel(specs: OutputSpec[]) {
  return specs.map((s) => s.label).filter(Boolean).join(' + ')
}
