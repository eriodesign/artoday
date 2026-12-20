import type { FlowRunSummary } from '@/api/flows'
import { editorCategory } from './market'
import { batch, editAction, formSpecs, outfitComparison, selectedEditPreset, type Fields } from './marketKit'
import { currentLocale, t } from '@/stores/locale'

// These are addresses for the editor's tools. The saved graph still uses
// market:single, so old runs and canvas nodes keep the same execution contract.
const spec = formSpecs.get('single')!
const routes = new Map<string, { title: string; fields: Fields }>()
for (const multi of [false, true]) {
  const add = (name: string, title: string, patch: Fields = {}) => {
    routes.set((multi ? 'batch-' : '') + name, {
      title: (multi ? '批量' : '') + title,
      fields: { singleEditSubMode: multi ? 'batch' : 'normal', action: 'custom', editPreset: 'custom',
        singlePromptMode: 'unified', outfitMode: 'mix', ...patch },
    })
  }
  add('custom', '自定义编辑')
  add('grouped', '逐张编辑', { singlePromptMode: 'grouped' })
  for (const [key, preset] of Object.entries(spec.presetArt ?? {})) {
    const prompt = spec.editPresets?.[preset.title]
    if (!prompt) continue
    const patch = { editPreset: key, prompt, ...preset.values }
    add(key, preset.title, patch)
    if (key === 'outfit' && !multi) add('outfit-compare', '一人多套', { ...patch, outfitMode: 'compare', aspectRatio: '3:4', outfitScene: 'studio' })
  }
  if (multi) {
    const action = spec.fields.find(field => field.n === 'action')!
    // Open ready to run: a ratio change and a translation need a target, preselect a common one.
    const targets: Fields = { ratio: { aspectRatio: '1:1' }, translate: { singleBatchTargetLanguage: '英文' } }
    for (const key of action.o ?? []) {
      if (key !== 'custom') add(key.replaceAll('_', '-'), action.labels![key], { action: key, ...targets[key] })
    }
  }
}

export const editorShortcuts = Array.from(routes, ([key, { title }]) => ({
  key, title, to: '/apps/edit/' + key,
}))

// The catalogue, command palette and deep links share a single set of routes.
// A batch-only tool keeps its own card. Paired tools share art, never a URL or a favourite.
const baseKey = (key: string) => key.replace(/^batch-/, '')
const aliases: Record<string, string> = {
  custom: '图片编辑 自由改图 指令改图',
  grouped: '逐张改图 多图分别编辑',
  ghost: '去模特 立体服装', extract: '印花提取 图案提取', pattern: '印花改色 图案变体',
  pose: '换动作 换姿势', background: '换背景 换场景', outfit: '试衣 换装',
  'outfit-compare': '搭配对比 多套试穿 试衣', 'replace-product': '替换商品 换产品',
  'replace-clothing': '替换服装 换衣服', ratio: '改尺寸 改比例', translate: '多语言 图片翻译',
}

export function editorAliasesFor(key: string) {
  return aliases[baseKey(key)] ?? ''
}

export function matchingEditors(query: string) {
  const terms = query.trim().toLowerCase().split(/\s+/)
  if (!terms[0]) return []
  const localized = currentLocale() !== 'zh'
  return editorShortcuts.filter(({ key, title }) => {
    const mode = key.startsWith('batch-') ? '批量' : '单张'
    const tokens = [
      editorCategory,
      localized ? t(editorCategory) : '',
      title,
      localized ? t(title) : '',
      mode,
      localized ? t(mode) : '',
      aliases[baseKey(key)],
    ].join(' ').toLowerCase()
    return terms.every(term => tokens.includes(term))
  })
}

export function editorGroups(query: string, saved?: string[]) {
  const items = query.trim() ? matchingEditors(query) : editorShortcuts
  const groups = new Map<string, typeof editorShortcuts>()
  for (const item of items) {
    if (saved && !saved.includes(item.to)) continue
    const key = baseKey(item.key)
    const links = groups.get(key) ?? []
    links.push(item)
    groups.set(key, links)
  }
  return Array.from(groups, ([key, links]) => ({
    key, links, title: links[0].title,
    picture: '/market/presets/' + key + '-cover-sm.webp',
  }))
}

export function editorRoute(key: string) {
  return routes.get(key)
}

export function editorKey(f: Fields) {
  if (outfitComparison(spec, f)) return 'outfit-compare'
  const action = editAction(f) || 'custom'
  const name = typeof action === 'string' && action !== 'custom' ? action.replaceAll('_', '-')
    : f.singlePromptMode === 'grouped' ? 'grouped' : selectedEditPreset(spec, f)
  const key = (batch(f) ? 'batch-' : '') + name
  return routes.has(key) ? key : 'custom'
}

export function marketPath(id: string, fields?: Fields) {
  if (id === 'single' && fields) return '/apps/edit/' + editorKey(fields)
  return '/apps/t/' + encodeURIComponent(id)
}

// Run lists deliberately omit form snapshots. Keep links precise for new
// jobs, and let legacy URLs resolve from the detail on first open.
export function marketRunPath(run: FlowRunSummary) {
  if (!run.app_id?.startsWith('market:')) return '/apps/runs/' + encodeURIComponent(run.id)
  const id = run.app_id.slice('market:'.length)
  const key = run.meta?.editor
  if (id === 'single' && editorRoute(key)) return '/apps/edit/' + key
  return marketPath(id, run.meta?.input)
}

export function editImagePath(source: string, step: string) {
  return '/apps/edit/custom?' + new URLSearchParams({ source, step })
}

// A blank entry can still offer the legacy custom draft for manual recovery.
export function editorDraftScope(feature: string | undefined, source: string, entryRun?: string | null) {
  const scope = source || (entryRun ? JSON.stringify(['result', entryRun]) : '')
  return feature && feature !== 'custom' ? JSON.stringify(['edit', feature, scope]) : scope
}
