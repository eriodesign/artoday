// Compare immutable JSON values. Ignore rotating signatures, never compare two
// different media by their filename alone.
type Draft = Record<string, any>
export const fileIdentity = (v: string) => v.replace(/^\/storage\/private\/team\/([^/]+)\/[^/]+\/\d+\/([^?]+)(?:\?.*)?$/, 'team-asset:$1/$2')
export function canonical(v: any): string {
  if (v === undefined) return 'undefined'
  if (v === null || typeof v !== 'object') return JSON.stringify(typeof v === 'string' ? fileIdentity(v) : v)
  if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']'
  return '{' + Object.keys(v).filter(k => v[k] !== undefined).sort().map(k => JSON.stringify(k) + ':' + canonical(v[k])).join(',') + '}'
}

export function suggestedTitle(label: string, draft: Draft) {
  const fields = draft.f || draft
  const hints = [fields.mainTitle, fields.productName, fields.title, fields.prompt, fields.story,
    draft.assets?.primary?.[0]?.label, draft.photos?.[0]?.label, draft.files?.image?.[0]?.label]
  const summary = hints.find(v => typeof v === 'string' && v.trim() && !/^(?:https?:|\/storage\/)/i.test(v.trim()))
  const text = summary?.trim().replace(/\s+/g, ' ')
  return text && text !== label ? Array.from(text).slice(0, 32).join('') + ' · ' + label : label
}

export function mergeDraft(base: Draft, local: Draft, remote: Draft, preference: 'mine' | 'theirs' = 'mine') {
  const conflicts: string[] = []
  const merge = (before: any, mine: any, theirs: any, path: string): any => {
    if (canonical(mine) === canonical(before) || canonical(mine) === canonical(theirs)) return theirs
    if (canonical(theirs) === canonical(before)) return mine
    if ([before ?? {}, mine, theirs].every(v => v !== null && typeof v === 'object' && !Array.isArray(v))) {
      const result: Draft = Object.create(null)
      for (const k of new Set([...Object.keys(before || {}), ...Object.keys(mine), ...Object.keys(theirs)])) {
        const value = merge(before?.[k], mine[k], theirs[k], path ? path + '.' + k : k)
        if (value !== undefined) result[k] = value
      }
      return result
    }
    if ([before ?? [], mine, theirs].every(Array.isArray)) {
      const start = before ?? []
      const additions = (a: any[]) => canonical(a.slice(0, start.length)) === canonical(start)
      if (additions(mine) && additions(theirs)) {
        const ids = new Set(theirs.map(canonical))
        return [...theirs, ...mine.slice(start.length).filter((v: any) => !ids.has(canonical(v)))]
      }
      if (start.length === mine.length && start.length === theirs.length) {
        return start.map((v: any, i: number) => merge(v, mine[i], theirs[i], path + '[' + i + ']'))
      }
    }
    conflicts.push(path)
    return preference === 'mine' ? mine : theirs
  }
  const draft = merge(base, local, remote, '')
  return { draft, conflicts }
}

export function changedFields(a: Draft, b: Draft): { key: string; before: any; after: any }[] {
  const items: { key: string; before: any; after: any }[] = []
  const walk = (before: any, after: any, key: string) => {
    if (canonical(before) === canonical(after)) return
    if ([before, after].every(v => v && typeof v === 'object' && !Array.isArray(v))) {
      for (const k of new Set([...Object.keys(before), ...Object.keys(after)])) walk(before[k], after[k], key ? key + '.' + k : k)
    } else items.push({ key, before, after })
  }
  walk(a, b, '')
  return items
}

const names: Record<string, string> = {
  assets: '素材', primary: '原图', aux: '参考图', photos: '实拍组图', files: '输入素材', prompt: '画面描述',
  mainTitle: '主标题', subTitle: '副标题', f: '应用参数', form: '表单', overrides: '节点参数', values: '输入',
  imageCount: '生成张数', aspectRatio: '画幅比例', modelId: '图像模型', resolution: '分辨率', style: '风格',
  confirmed: '确认文案', text: '文字', visual: '画面', phase: '生成阶段', frames: '分镜', title: '标题',
}
export function fieldName(path: string) {
  return path.replace(/^f\./, '').split('.').map(part => part.replace(/^([\w-]+)/, key => names[key] || key)
    .replace(/\[(\d+)\]/g, (_, i) => ' #' + (+i + 1))).join(' / ')
}
