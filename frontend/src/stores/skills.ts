import { useAuthStore } from './auth'
import { create } from 'zustand'
import * as api from '@/api/skills'
import type { Skill, SkillCategoryOption, SkillScope, SkillUpsertPayload } from '@/api/skills'

const DEFAULT_CATEGORIES: SkillCategoryOption[] = [
  { key: 'ecommerce', label: '电商视觉' },
  { key: 'fashion', label: '服装棚拍' },
  { key: 'video', label: '短视频' },
  { key: 'film', label: '影视制作' },
  { key: 'design', label: '品牌设计' },
  { key: 'photography', label: '摄影提示词' },
  { key: 'copywriting', label: '文案策划' },
  { key: 'workflow', label: '工作流' },
  { key: 'general', label: '通用' },
]

const MAX_SELECTED_SKILLS = 5

interface SkillsState {
  items: Skill[]
  categories: SkillCategoryOption[]
  isAdmin: boolean
  loaded: boolean
  loading: boolean
  /** Skill IDs explicitly attached to the current canvas composer. */
  selectedIds: string[]

  load: (force?: boolean, includeDisabled?: boolean) => Promise<void>
  toggleSelect: (id: string) => void
  selectSkill: (id: string) => void
  deselectSkill: (id: string) => void
  setSelectedIds: (ids: string[]) => void
  clearSelected: () => void

  toggleEnabled: (skill: Skill) => Promise<Skill>
  togglePinned: (skill: Skill) => Promise<Skill>
  saveSkill: (scope: SkillScope, id: string | null, payload: SkillUpsertPayload) => Promise<Skill>
  removeSkill: (skill: Skill) => Promise<void>
  fork: (id: string) => Promise<Skill>
  importMarkdown: (payload: { markdown: string; scope?: SkillScope; slug?: string }) => Promise<Skill>
}

export const useSkillsStore = create<SkillsState>((set, get) => {
  const upsertItem = (sk: Skill) => {
    set((s) => {
      const exists = s.items.some((x) => x.id === sk.id)
      const items = exists ? s.items.map((x) => (x.id === sk.id ? sk : x)) : [sk, ...s.items]
      return { items }
    })
  }

  return {
    items: [],
    categories: DEFAULT_CATEGORIES,
    isAdmin: false,
    loaded: false,
    loading: false,
    selectedIds: [],

    async load(force = false, includeDisabled = true) {
      if (get().loading) return
      if (get().loaded && !force) return
      const token = useAuthStore.getState().token
      set({ loading: true })
      try {
        const res = await api.listSkills({ include_disabled: includeDisabled })
        if (token !== useAuthStore.getState().token) return
        const items = Array.isArray(res.items) ? res.items : []
        const categories = res.categories?.length ? [...res.categories] : [...DEFAULT_CATEGORIES]
        // A catalog migration can reach the database before all API replicas reload.
        for (const option of DEFAULT_CATEGORIES) {
          if (items.some(s => s.category === option.key) && !categories.some(c => c.key === option.key)) {
            categories.push(option)
          }
        }
        const validSet = new Set(items.filter((x) => x.enabled && x.global_enabled).map((x) => x.id))
        set((s) => ({
          items,
          isAdmin: !!res.is_admin,
          categories,
          loaded: true,
          selectedIds: s.selectedIds.filter((id) => validSet.has(id)),
        }))
      } finally {
        if (token === useAuthStore.getState().token) set({ loading: false })
      }
    },

    toggleSelect(id) {
      set((s) => {
        if (s.selectedIds.includes(id)) {
          return { selectedIds: s.selectedIds.filter((x) => x !== id) }
        }
        if (s.selectedIds.length >= MAX_SELECTED_SKILLS) {
          return s
        }
        return { selectedIds: [...s.selectedIds, id] }
      })
    },

    selectSkill(id) {
      set((s) => {
        if (s.selectedIds.includes(id) || s.selectedIds.length >= MAX_SELECTED_SKILLS) return s
        return { selectedIds: [...s.selectedIds, id] }
      })
    },

    deselectSkill(id) {
      set((s) => ({ selectedIds: s.selectedIds.filter((x) => x !== id) }))
    },

    setSelectedIds(ids) {
      set({ selectedIds: Array.from(new Set(ids)).slice(0, MAX_SELECTED_SKILLS) })
    },

    clearSelected() {
      set({ selectedIds: [] })
    },

    async toggleEnabled(skill) {
      const updated = await api.updateSkillPreference(skill.id, { enabled: !skill.enabled })
      upsertItem(updated)
      if (!updated.enabled) {
        set((s) => ({ selectedIds: s.selectedIds.filter((x) => x !== updated.id) }))
      }
      return updated
    },

    async togglePinned(skill) {
      const updated = await api.updateSkillPreference(skill.id, { pinned: !skill.pinned })
      upsertItem(updated)
      return updated
    },

    async saveSkill(scope, id, payload) {
      const saved = scope === 'system'
        ? (id ? await api.updateAdminSkill(id, payload) : await api.createAdminSkill(payload))
        : (id ? await api.updateSkill(id, payload) : await api.createSkill(payload))
      upsertItem(saved)
      if (!saved.enabled || !saved.global_enabled) {
        set((s) => ({ selectedIds: s.selectedIds.filter((x) => x !== saved.id) }))
      }
      return saved
    },

    async removeSkill(skill) {
      if (skill.scope === 'system') await api.deleteAdminSkill(skill.id)
      else await api.deleteSkill(skill.id)
      set((s) => ({
        items: s.items.filter((x) => x.id !== skill.id),
        selectedIds: s.selectedIds.filter((x) => x !== skill.id),
      }))
    },

    async fork(id) {
      const created = await api.forkSkill(id)
      upsertItem(created)
      return created
    },

    async importMarkdown(payload) {
      const created = await api.importSkill(payload)
      upsertItem(created)
      return created
    },
  }
})

export function categoryLabel(key: string, categories?: SkillCategoryOption[]): string {
  const list = categories?.length ? categories : DEFAULT_CATEGORIES
  return list.find((c) => c.key === key)?.label ?? '通用'
}

useAuthStore.subscribe(({ token }, previous) => {
  if (token !== previous.token) useSkillsStore.setState({ items: [], isAdmin: false, loaded: false, loading: false, selectedIds: [], categories: DEFAULT_CATEGORIES })
})
