import type { AppEntry } from '@/lib/appCatalog'
import type { OutputSpec } from '@/lib/recipeExamples'
import { finalRefs } from '@/lib/templateApp'
import type { Recipe } from '@/lib/recipes'

/**
 * Use the top 384 px of a long example, fit one full image or show several as two columns of squares.
 * Fall back to a blueprint if no sample exists.
 */
export type ExampleLayout = 'long' | 'single' | 'grid' | 'blueprint'

export function exampleLayout(outputs: OutputSpec[], exampleOutputs: string[] | undefined): ExampleLayout {
  if (!exampleOutputs?.length) return 'blueprint'
  if (outputs[0]?.kind === 'long') return 'long'
  return exampleOutputs.length === 1 ? 'single' : 'grid'
}

/** Label the first two input examples as references and number subsequent samples. */
export function inputCaption(i: number) {
  return i === 0 ? '参考图' : i === 1 ? '第二张参考图' : `示例 ${i + 1}`
}

/** Use terminal node names when their count matches the outputs. Otherwise number the samples. */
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

/** Output specification badge in the upper right of the overview preview. */
export function specChip(app: AppEntry) {
  return app.outputsText || app.outputs.map((o) => o.label).join(' + ')
}

/** Use the first output format for the blueprint label. */
export function blueprintLabel(outputs: OutputSpec[], fallback = '成品') {
  return outputs[0]?.label || fallback
}

/** Explain why the app requires the canvas and direct users there. */
export function canvasOnlyNote(reason: string | undefined) {
  if (!reason) return ''
  const r = reason.replace(/[。，,\s]+$/, '')
  return `${r}，请在画布中打开。`
}
