import { listLibrary, uploadToLibrary, type LibraryAsset } from '@/api/library'
import type { PendingForm } from '@/stores/studioUi'
import { normalizeMediaUrl } from './media'

export const collections = {
  real: '写实服装',
  anime: '动漫服装',
  portrait: '人物造型',
  pose: '姿势库',
  characters: '人物角色',
  faces: '人脸库',
  clothing: '精选服装',
  animals: '动物',
  scenes: '场景',
  props: '道具',
  creatures: '神兽生物',
  styles: '风格参考',
  hair: '动漫发型',
  sfx: '音效库',
  voices: '音色库',
}
export type Collection = keyof typeof collections

// Keep CDN keys and saved filenames stable as the navigation evolves.
export const referenceFamilies: { title: string; groups: Collection[] }[] = [
  { title: '服装', groups: ['real', 'anime', 'clothing'] },
  { title: '人物', groups: ['portrait', 'characters', 'faces', 'hair'] },
  { title: '姿势', groups: ['pose'] },
  { title: '场景', groups: ['scenes'] },
  { title: '道具', groups: ['props'] },
  { title: '动物与生物', groups: ['animals', 'creatures'] },
  { title: '风格', groups: ['styles'] },
  { title: '声音', groups: ['sfx', 'voices'] },
]

export const referenceLabels: Record<Collection, string> = {
  ...collections, real: '写实', anime: '二次元 · 动漫', clothing: '主题服装', portrait: '造型',
  characters: '角色', faces: '面孔', hair: '发型', sfx: '音效', voices: '音色',
}

export function referenceFamily(group: Collection) {
  return referenceFamilies.find(item => item.groups.includes(group))!
}

export const streetStyle = '街头潮流'
export function inClothingStyle(row: Reference, street: boolean) {
  return (row[1] === streetStyle) === street
}

export type CharacterView = 's' | 'p' | 'r' | 'e'
export const characterViews: Record<CharacterView, string> = {
  s: '立绘',
  p: '肖像',
  r: '三视图',
  e: '表情',
}

export const LOCAL_COLLECTIONS = new Set<Collection>(['real', 'anime', 'portrait', 'pose'])
export const AUDIO_COLLECTIONS = new Set<Collection>(['sfx', 'voices'])
export const PERSON_COLLECTIONS = new Set<Collection>(['portrait', 'characters', 'faces'])
export const OUTFIT_COLLECTIONS = new Set<Collection>(['real', 'anime', 'clothing'])

export const isSeedanceCollection = (group: Collection) => !LOCAL_COLLECTIONS.has(group)
export const isAudioCollection = (group: Collection) => AUDIO_COLLECTIONS.has(group)
export const isPersonCollection = (group: Collection) => PERSON_COLLECTIONS.has(group)
export const isOutfitCollection = (group: Collection) => OUTFIT_COLLECTIONS.has(group)
export const isStylingCollection = (group: Collection) => PERSON_COLLECTIONS.has(group) || OUTFIT_COLLECTIONS.has(group)
export const visualCollections = (Object.keys(collections) as Collection[]).filter(g => !AUDIO_COLLECTIONS.has(g))

// Hosted reference media (VITE_REFERENCES_CDN); defaults to files served from public/references/.
export const REFERENCES_CDN_BASE = (import.meta.env.VITE_REFERENCES_CDN || '/references/').replace(/\/+$/, '') + '/'
const SEEDANCE_MEDIA_BASE = REFERENCES_CDN_BASE + 'seedance/media/'
const SEEDANCE_THUMB_BASE = REFERENCES_CDN_BASE + 'seedance/thumbs/'

const SEEDANCE_PREFIXES: Record<string, string> = {
  's:': SEEDANCE_MEDIA_BASE + 'input/openapi/',
  't:': SEEDANCE_MEDIA_BASE + 'canvas/character-library/tapnow/',
  'i:': SEEDANCE_MEDIA_BASE + 'canvas/character-library/',
  'c:': SEEDANCE_MEDIA_BASE + 'characterPortraitLibrary/',
}

export const referenceRoot = (group: Collection) =>
  REFERENCES_CDN_BASE + (group === 'pose' ? '8b6243fb/' : LOCAL_COLLECTIONS.has(group) ? '513f26a2/' : 'seedance/')

const referenceId = (group: Collection) => group === 'pose'
  ? /^(full_single|upper80v2|full_sexy|pair60)_P\d+_(front|diag|side|high|low)$/
  : LOCAL_COLLECTIONS.has(group) ? /^[a-zA-Z0-9-]+$/ : /^[a-zA-Z0-9_-]+$/

export type ReferenceExtra = {
  t?: string
  u?: string
  v?: Partial<Record<CharacterView, string>>
  d?: number
  en?: string
  ja?: string
  ko?: string
  fr?: string
  desc?: string
  prompt?: string
}

// Tuple order matches scripts/import-references.py & scripts/build-seedance-references.mjs.
// IDs are unique within a collection only.
export type Reference =
  | [id: string, category: string, title: string, keywords: string, section: string, width: number, height: number]
  | [id: string, category: string, title: string, keywords: string, section: string, width: number, height: number, extra: ReferenceExtra]

export function decodeReferenceUrl(token: string): string {
  if (!token) return ''
  for (const [prefix, full] of Object.entries(SEEDANCE_PREFIXES)) {
    if (token.startsWith(prefix)) return full + token.slice(prefix.length)
  }
  return token
}

function toThumbUrl(url: string): string {
  if (!url || !url.startsWith(SEEDANCE_MEDIA_BASE)) return url
  return SEEDANCE_THUMB_BASE + url.slice(SEEDANCE_MEDIA_BASE.length) + '.webp'
}

export async function loadReferences(group: Collection, signal?: AbortSignal): Promise<Reference[]> {
  const response = await fetch(referenceRoot(group) + group + '.json', { signal })
  if (!response.ok) throw new Error('图库暂不可用')
  const rows = await response.json()
  const valid = referenceId(group)
  const expectedLen = isSeedanceCollection(group) ? 8 : 7
  if (!Array.isArray(rows) || !rows.every(row =>
    Array.isArray(row) && row.length === expectedLen && typeof row[0] === 'string' && valid.test(row[0])
    && (expectedLen === 7 || (row[7] && typeof row[7] === 'object')),
  )) {
    throw new Error('图库数据不完整')
  }
  return rows
}

export function filterReferences(rows: Reference[], query: string, category: string, section: string, group?: Collection) {
  const trimmed = query.trim().toLowerCase()
  const terms = trimmed ? trimmed.split(/\s+/) : []
  const context = group ? [referenceFamily(group).title, referenceLabels[group], collections[group]] : []
  return rows.filter(row => {
    const [id, type, title, words, part, , , extra] = row
    if (category && type !== category || section && section !== part) return false
    if (!terms.length) return true
    const search = [...context, id, type, title, words, part, extra?.en, extra?.ja, extra?.ko, extra?.fr, extra?.desc, extra?.prompt]
      .filter(Boolean).join('').replace(/\s+/g, '').toLowerCase()
    return terms.every(word => search.includes(word))
  })
}

// Show a sample of each source on the first page. IDs overlap between
// catalogues, so keep each original tuple associated with its own collection.
export function blendReferences(groups: Collection[], lists: (Reference[] | undefined)[]) {
  const source = new Map<Reference, Collection>()
  const rows: Reference[] = []
  const length = Math.max(0, ...lists.map(list => list?.length || 0))
  for (let i = 0; i < length; i++) {
    lists.forEach((list, index) => {
      const row = list?.[i]
      if (row) {
        rows.push(row)
        source.set(row, groups[index])
      }
    })
  }
  return { rows, source }
}

export function referenceUrl(group: Collection, id: string, large = false, depth = false) {
  if (!referenceId(group).test(id)) throw new Error('无效的图库编号')
  const root = referenceRoot(group)
  if (group === 'pose') {
    return root + (large ? 'img/' : 'thumbs/') + (depth ? 'depth/' + id + '.webp' : id + (large ? '.png' : '.jpg'))
  }
  return root + (group === 'real' ? '' : group + '/') +
    (large && group !== 'portrait' ? 'img/' : 'thumbs/') + id + '.webp'
}

export function availableCharacterViews(row: Reference): CharacterView[] {
  const views = row[7]?.v
  if (!views) return []
  return (['s', 'p', 'r', 'e'] as CharacterView[]).filter(v => !!views[v])
}

export function referenceMediaUrl(
  group: Collection,
  row: Reference,
  options: { large?: boolean; depth?: boolean; view?: CharacterView } = {},
): string {
  const { large = false, depth = false, view = 's' } = options
  if (!isSeedanceCollection(group)) return referenceUrl(group, row[0], large, depth)
  const extra = row[7]
  if (!extra) return ''
  if (group === 'characters') {
    const views = extra.v || {}
    const token = views[view] || views.s || views.p || views.r || views.e || ''
    const url = decodeReferenceUrl(token)
    return large ? url : toThumbUrl(url)
  }
  if (isAudioCollection(group)) {
    return decodeReferenceUrl(extra.u || '')
  }
  if (large) {
    return decodeReferenceUrl(extra.u || extra.t || '')
  }
  if (extra.t) return decodeReferenceUrl(extra.t)
  return toThumbUrl(decodeReferenceUrl(extra.u || ''))
}

function extFromUrl(url: string, fallback: string) {
  const m = url.match(/\.([a-z0-9]{2,5})(?:$|\?)/i)
  if (!m) return fallback
  const e = m[1].toLowerCase()
  if (e === 'jpeg') return 'jpg'
  if (e === 'jpg' || e === 'png' || e === 'webp' || e === 'mp3') return e
  return fallback
}

export function referenceName(group: Collection, row: Reference, depth = false, view?: CharacterView) {
  const [id, category] = row
  if (group === 'pose') return depth ? '姿势深度图-' + id + '.webp' : '姿势白模-' + id + '.png'
  if (!isSeedanceCollection(group)) return collections[group] + '-' + category + '-' + id + '.webp'
  if (group === 'characters') {
    const active: CharacterView = view && row[7]?.v?.[view] ? view : (availableCharacterViews(row)[0] || 's')
    const url = referenceMediaUrl(group, row, { large: true, view: active })
    const ext = extFromUrl(url, 'png')
    return `${collections[group]}-${category}-${id}-${characterViews[active]}.${ext}`
  }
  const url = referenceMediaUrl(group, row, { large: true })
  const ext = extFromUrl(url, isAudioCollection(group) ? 'mp3' : 'jpg')
  return `${collections[group]}-${category}-${id}.${ext}`
}

// Some IDs in the two clothing catalogues describe different outfits.
export function matchingOutfit(row: Reference, other: Reference[]) {
  return other.find(([id, category, title, words]) =>
    id === row[0] && category === row[1] && title === row[2] && words === row[3] && !!words.trim())
}

export type LookReference = { group: Collection; row: Reference; view?: CharacterView }

// Keep only references while browsing. Full-size files are imported on confirmation.
export function toggleLook(items: LookReference[], group: Collection, row: Reference, view?: CharacterView) {
  const kept = items.filter(item => item.group !== group || item.row[0] !== row[0])
  if (kept.length !== items.length) return kept
  const clothes = items.filter(item => !isPersonCollection(item.group))
  if (isPersonCollection(group)) return [{ group, row, ...(view ? { view } : {}) }, ...clothes]
  if (clothes.length >= 5) return items
  return [...items, { group, row }]
}

export function tryOnSelection(person: LibraryAsset | undefined, clothes: LibraryAsset[]): PendingForm {
  const photo = (asset: LibraryAsset) => ({
    kind: 'image' as const, url: normalizeMediaUrl(asset.url), label: asset.name,
    width: asset.width ?? undefined, height: asset.height ?? undefined,
  })
  return {
    recipeId: 'single', from: '灵感图库',
    overrides: { image: { editPreset: 'outfit', aspect_ratio: '3:4',
      ...(clothes.length > 1 ? { outfitMode: 'compare', outfitScene: 'studio' } : {}),
    } },
    values: {
      ...(person ? { primary: [photo(person)] } : {}),
      ...(clothes.length ? { aux: clothes.map(photo) } : {}),
    },
  }
}

export function tryOnForm(group: Collection, asset: LibraryAsset) {
  return isPersonCollection(group) ? tryOnSelection(asset, []) : tryOnSelection(undefined, [asset])
}

export function poseForm(asset: LibraryAsset): PendingForm {
  return {
    recipeId: 'single', from: '姿势库',
    values: { aux: [{ kind: 'image', url: normalizeMediaUrl(asset.url), label: asset.name,
      width: asset.width ?? undefined, height: asset.height ?? undefined }] },
    overrides: { image: { editPreset: 'pose', poseFraming: 'reference' } },
  }
}

export function matchesReference(item: LibraryAsset, name: string) {
  return item.name === name || !!item.tags?.split(' ').includes(name.replace(/\.\w+$/, ''))
}

function extFromImageMime(mime: string): string {
  const clean = mime.toLowerCase().split(';')[0].trim()
  if (clean === 'image/png') return 'png'
  if (clean === 'image/jpeg' || clean === 'image/jpg') return 'jpg'
  if (clean === 'image/webp') return 'webp'
  return ''
}

export function buildReferenceTags(group: Collection, key: string, row: Reference, maxRunes = 420): string {
  const label = group === 'clothing' && inClothingStyle(row, true) ? streetStyle : referenceLabels[group]
  const section = row[4] === 'face' ? '面部特写' : row[4] === 'styling' ? '整体造型' : row[4]
  const tokens = [key, referenceFamily(group).title, ...label.split(' · '), row[1], section, ...row[2].split(/\s+/), ...row[3].split(/\s+/)]
  const seen = new Set<string>()
  let result = ''
  for (const raw of tokens) {
    const token = raw.trim()
    if (!token || token === '·' || seen.has(token)) continue
    seen.add(token)
    const next = result ? result + ' ' + token : token
    if ([...next].length > maxRunes) break
    result = next
  }
  return result || key
}

export async function saveReference(group: Collection, row: Reference, depth = false, view?: CharacterView) {
  const name = referenceName(group, row, depth, view)
  const key = name.replace(/\.\w+$/, '')
  const { items } = await listLibrary({ scope: 'photos', type: isAudioCollection(group) ? 'audio' : 'image', q: key, limit: 10 })
  const previous = items.find(item => matchesReference(item, name) && item.url)
  if (previous) return previous
  const url = referenceMediaUrl(group, row, { large: true, depth, view })
  if (!url) throw new Error('无法读取素材')
  const res = await fetch(url, { referrerPolicy: 'no-referrer' })
  if (!res.ok) throw new Error('无法读取素材')
  const file = await res.blob()
  const ext = isAudioCollection(group) && /^(audio\/(mpeg|mp3)|application\/octet-stream)/.test(file.type)
    ? 'mp3' : isAudioCollection(group) ? '' : extFromImageMime(file.type)
  if (!file.size || !ext) throw new Error('无法读取素材')
  const uploadName = `${key}.${ext}`
  const tags = buildReferenceTags(group, key, row)
  return uploadToLibrary(file, uploadName, '灵感图库', tags)
}
