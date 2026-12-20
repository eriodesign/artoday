import { isRecipe, recipeConnectionError, type Recipe } from '@/lib/recipes'

// Export app and workflow JSON for another account or import it as canvas nodes.

/** Download the workflow and form settings as app JSON for import under another account. */
export function downloadRecipeJson(recipe: Recipe) {
  const { id: _id, templateId: _t, builtin: _b, ...body } = recipe
  const blob = new Blob([JSON.stringify({ format: 'creator.app', version: 1, app: body }, null, 2)], { type: 'application/json' })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = `${recipe.name.replace(/[\\/:*?"<>|]/g, '_')}.creator-app.json`
  a.click()
  window.setTimeout(() => URL.revokeObjectURL(a.href), 1000)
}

/** Accept the creator.app envelope or a raw Recipe. */
export function parseRecipeJson(text: string): Recipe | null {
  try {
    const raw = JSON.parse(text)
    const r = raw?.format === 'creator.app' ? raw.app : raw
    if (!isRecipe(r)) return null
    if (recipeConnectionError(r)) return null
    return { ...(r as Recipe), id: 'import', builtin: false, templateId: undefined, name: String((r as Recipe).name || '导入的应用').slice(0, 80) }
  } catch {
    return null
  }
}
