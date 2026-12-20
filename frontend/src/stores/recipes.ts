import { marketRecipes } from '@/lib/marketKit'
import { create } from 'zustand'
import { toast } from '@/lib/toast'
import { createTemplate, deleteTemplate, listTemplates, updateTemplate } from '@/api/templates'
import { isRecipe, type Recipe } from '@/lib/recipes'
import { useAuthStore } from '@/stores/auth'

const CATEGORY = 'board_recipe'

interface RecipeState {
  mine: Recipe[]
  loaded: boolean
  load: (force?: boolean) => Promise<void>
  save: (recipe: Recipe, note?: string) => Promise<Recipe | null>
  /** 改我的应用：每次保存记一版（CLAUDE.md §35 T1 / T4），返回版本号 */
  update: (recipe: Recipe, note?: string) => Promise<number | null>
  /** 内置应用不能直接改：复制一份成为我的应用 */
  copy: (recipe: Recipe) => Promise<Recipe | null>
  /** 本地替换（恢复版本后） */
  replace: (recipe: Recipe) => void
  remove: (recipe: Recipe) => Promise<void>
}

let recipePending: Promise<void> | undefined

/** 我的流程模板存在服务端模板表（category = board_recipe），内置模板在前端 */
export const useRecipeStore = create<RecipeState>((set, get) => ({
  mine: [],
  loaded: false,

  async load(force = false) {
    if (!force && get().loaded) return
    if (recipePending && !force) return recipePending
    const token = useAuthStore.getState().token
    let task: Promise<void> | undefined
    task = (async () => {
      try {
        const uid = useAuthStore.getState().user?.id
        const list = await listTemplates(CATEGORY)
        if (token !== useAuthStore.getState().token) return
        const mine: Recipe[] = []
        for (const t of list ?? []) {
          if (t.category !== CATEGORY || !isRecipe(t.workflow_json)) continue
          if (uid && t.author_id && t.author_id !== uid) continue
          const r = t.workflow_json as unknown as Recipe
          mine.push({ ...r, id: `tpl_${t.id}`, templateId: t.id, name: t.name, desc: t.description || r.desc, builtin: false, marketForm: false })
        }
        set({ mine, loaded: true })
      } catch {
        if (token === useAuthStore.getState().token) set({ loaded: true })
      } finally {
        if (recipePending === task) recipePending = undefined
      }
    })()
    recipePending = task
    return task
  },

  async save(recipe, note) {
    try {
      const body = { ...recipe, builtin: false, marketForm: false, templateId: undefined }
      const res = await createTemplate({ name: recipe.name, category: CATEGORY, description: recipe.desc, workflow_json: body, note })
      const saved = { ...body, id: `tpl_${res.id}`, templateId: res.id }
      set({ mine: [saved, ...get().mine] })
      toast.success(`已存为我的应用「${recipe.name}」`)
      return saved
    } catch {
      toast.error('保存应用失败')
      return null
    }
  },

  async update(recipe, note) {
    if (!recipe.templateId) return null
    try {
      const res = await updateTemplate(recipe.templateId, { name: recipe.name, description: recipe.desc, workflow_json: { ...recipe, builtin: false }, note })
      set({ mine: get().mine.map((r) => (r.templateId === recipe.templateId ? recipe : r)) })
      return res.version
    } catch {
      toast.error('保存失败')
      return null
    }
  },

  async copy(recipe) {
    return get().save({ ...recipe, name: `${recipe.name.replace(/（.*?）$/, '')}（我的版本）`, builtin: false }, `复制自「${recipe.name}」`)
  },

  replace(recipe) {
    set({ mine: get().mine.map((r) => (r.templateId === recipe.templateId ? recipe : r)) })
  },

  async remove(recipe) {
    if (!recipe.templateId) return
    try {
      await deleteTemplate(recipe.templateId)
      set({ mine: get().mine.filter((r) => r.id !== recipe.id) })
    } catch {
      toast.error('删除应用失败')
    }
  },
}))

useAuthStore.subscribe(({ token }, previous) => {
  if (token !== previous.token) {
    recipePending = undefined
    useRecipeStore.setState({ mine: [], loaded: false })
  }
})

export const allRecipes = (mine: Recipe[]) => [...marketRecipes, ...mine]
