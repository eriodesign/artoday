import { isRecipe, recipeConnectionError, type Recipe } from '@/lib/recipes'

// 应用 / 画布流程的 JSON（CLAUDE.md §35 T4）：导出后可以在别的账号「导入应用」，或在画布里导入成节点

/** 下载一个应用的 JSON（流程 + 表单配置），可以在别的账号「导入应用」 */
export function downloadRecipeJson(recipe: Recipe) {
  const { id: _id, templateId: _t, builtin: _b, ...body } = recipe
  const blob = new Blob([JSON.stringify({ format: 'creator.app', version: 1, app: body }, null, 2)], { type: 'application/json' })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = `${recipe.name.replace(/[\\/:*?"<>|]/g, '_')}.creator-app.json`
  a.click()
  window.setTimeout(() => URL.revokeObjectURL(a.href), 1000)
}

/** 解析导入的 JSON：接受 {format:'creator.app', app} 或直接的 Recipe */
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
