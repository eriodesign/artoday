import type { AppEntry } from '@/lib/appCatalog'
import type { OutputSpec } from '@/lib/recipeExamples'
import { finalRefs } from '@/lib/templateApp'
import type { Recipe } from '@/lib/recipes'

/**
 * 应用详情 / 应用表单页的示例怎么摆（设计稿 2026-12-11「应用详情」「应用表单」）：
 * 有真实示例时，长图 = long（384px 从顶部裁），只有一张 = single（完整显示），多张 = 两列方图；没有示例画示意（blueprint）。
 */
export type ExampleLayout = 'long' | 'single' | 'grid' | 'blueprint'

export function exampleLayout(outputs: OutputSpec[], exampleOutputs: string[] | undefined): ExampleLayout {
  if (!exampleOutputs?.length) return 'blueprint'
  if (outputs[0]?.kind === 'long') return 'long'
  return exampleOutputs.length === 1 ? 'single' : 'grid'
}

/** 输入示例的图注：参考图、第二张参考图，之后是示例 N */
export function inputCaption(i: number) {
  return i === 0 ? '参考图' : i === 1 ? '第二张参考图' : `示例 ${i + 1}`
}

/** 输出示例的图注：成品数等于终点节点数时用节点名（主图套图：封面 / 场景 / 卖点 / 细节），否则示例 N */
export function outputCaptions(recipe: Recipe | undefined, count: number): string[] {
  if (recipe && count > 1) {
    const refs = finalRefs(recipe)
    if (refs.length === count) {
      const names = refs.map((r) => recipe.nodes.find((n) => n.ref === r)?.name ?? '')
      if (names.every(Boolean)) return names.map((n) => n.replace(/主图$/, '') || n)
    }
  }
  return Array.from({ length: count }, (_, i) => `示例 ${i + 1}`)
}

/** 详情页「看看输出」右上角的规格标签 */
export function specChip(app: AppEntry) {
  return app.outputsText || app.outputs.map((o) => o.label).join(' + ')
}

/** 示意格（blueprint）的标签：用第一种成品规格 */
export function blueprintLabel(outputs: OutputSpec[], fallback = '成品') {
  return outputs[0]?.label || fallback
}

/** 只能在画布里运行的提示（设计稿 .doc-note）：原因 + 「请在画布中打开」 */
export function canvasOnlyNote(reason: string | undefined) {
  if (!reason) return ''
  const r = reason.replace(/[。，,\s]+$/, '')
  return `${r}，请在画布中打开。`
}
