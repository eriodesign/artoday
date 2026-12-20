import type { FlowValue } from '@/api/flows'
import type { Assets, Fields, MarketFormSpec } from './marketKit'
import type { RecipeNode } from './recipes'
import schema from '../schemas/apps/outfit_series.json'

export const lookStyles: Record<string, string[]> = schema.lookbook.styles
const allViews: Record<string, string[]> = schema.lookbook.views
export const lookRoles = ['primary', 'model', 'aux', 'place'] as const
export type LookRole = typeof lookRoles[number]
export type Shot = { id: number; view: string; pose?: string; ratio?: string }
export type Look = {
  id: number; name?: string; style: string; own: LookRole[]; shots: Shot[]
  product?: string; texture?: string; styling?: string; setting?: string
  // A remake can bring its parent photo from the original run.
  anchor?: 'look' | 'all'
}
export const isLookbook = (spec: MarketFormSpec, f: Fields) =>
  spec.renderer === 'lookbook' || (spec.renderer === 'wig' && f.seriesMode === true)

export function lookCount(f: Fields) {
  return Array.isArray(f?.looks) ? f.looks.reduce((n: number, l: Look) => n + (Array.isArray(l?.shots) ? l.shots.length : 0), 0) : 0
}

// A single-set user may have switched away from a clothing photo without
// deleting it. Keep it in the draft, never activate it merely by changing modes.
export function switchWigPlan(f: Fields, assets: Assets, seriesMode: boolean) {
  const next: Fields = { ...f, seriesMode }
  const values: Assets = { ...assets, aux: assets.wigAlternate ?? [], wigAlternate: assets.aux ?? [] }
  if (seriesMode && !assets.wigAlternate && !f.looks[0].texture) {
    const base: Look = { ...f.looks[0], product: f.wigNotes, texture: f.texture, setting: f.wigSetting?.studio,
      styling: f.wardrobe === 'custom' ? f.wigOutfit?.studio : f.wardrobe === 'reference' ? f.wigWardrobeNotes :
        f.wardrobe === 'ivory' ? '米白罗纹背心' : '' }
    base.shots = base.shots.map((s, i) => i === 0 ? { ...s, pose: f.wigPose?.studio } : s)
    next.looks = [base, ...f.looks.slice(1)]
    if (f.wardrobe === 'reference') values.aux = assets.aux ?? []
    values.place = assets.wigSettingstudio ?? []
    values[poseZone(base, base.shots[0])] = assets.wigPosestudio ?? []
  }
  next.imageCount = seriesMode ? lookCount(next) : f.scenes.length + 1
  return { f: next, assets: values }
}

export function outfitInputs(values: FlowValue[]): Assets {
  const front = values.find(v => v.talent_id && v.view === 'front')
  const photos = values.filter(v => !v.talent_id)
  // With an identified talent every untagged image is a garment angle.
  return { primary: front ? photos.slice(0, 3) : [...photos.slice(0, 1), ...photos.slice(2, 4)], model: front ? [front] : photos.slice(1, 2) }
}

export const viewLabel = (view: string) => allViews[view]?.[0] || '自由构图'
const portraitViews = ['front', 'portrait', 'angle', 'walk', 'seated']
export const viewOptions = (wig: boolean, first: boolean) => Object.keys(allViews)
  .filter(v => !(wig ? ['fit', 'detail'] : ['roots', 'ends']).includes(v))
  .filter(v => !first || portraitViews.includes(v))

export function lookZone(look: Look, role: LookRole) {
  return look.id !== 1 && look.own.includes(role) ? role + look.id : role
}
export const poseZone = (look: Look, shot: Shot) => 'lookPose' + look.id + shot.id
export const owns = (look: Look, role: LookRole) => look.id === 1 || look.own.includes(role)
export const lookSource = (looks: Look[], look: Look, role: LookRole) => owns(look, role) ? look : looks[0]

// Store only active choices in requests. The live draft retains disabled overrides.
export function activeLooks(looks: Look[], wig: boolean): Look[] {
  return looks.map(l => ({
    id: l.id, name: l.name?.trim() || '', own: [...l.own], shots: l.shots.map(s => ({ id: s.id, view: s.view, pose: s.pose?.trim() || '', ratio: s.ratio || '' })),
    ...(l.anchor ? { anchor: l.anchor } : {}),
    ...(owns(l, 'primary') ? { product: l.product?.trim() || '', ...(wig ? { texture: l.texture || 'auto' } : {}) } : {}),
    ...(owns(l, 'aux') ? { styling: l.styling?.trim() || '' } : {}),
    style: owns(l, 'place') ? l.style : looks[0].style,
    ...(owns(l, 'place') ? { setting: l.setting?.trim() || '' } : {}),
  }))
}

// Display numbers follow the current order. Bindings use stable IDs, so
// moving a shot never silently exchanges two pose references.
export function lookInputNumber(looks: Look[], zone: string) {
  const id = (i: number) => String(i + 1).padStart(2, '0')
  for (const [i, look] of looks.entries()) {
    const j = look.shots.findIndex(s => poseZone(look, s) === zone)
    if (j !== -1) return id(i) + '.' + id(j)
    if (lookRoles.some(k => lookZone(look, k) === zone)) return id(i)
  }
  return ''
}

export function lookSlots(spec: MarketFormSpec, f: Fields): MarketFormSpec['assets'] {
  if (!Array.isArray(f.looks)) return []
  const result: MarketFormSpec['assets'] = []
  for (const look of f.looks as Look[]) {
    if (!Array.isArray(look?.own) || !Array.isArray(look.shots)) continue
    for (const role of lookRoles) {
      if (!owns(look, role)) continue
      const slot = spec.assets.find(a => a.zone === role)
      result.push({ zone: lookZone(look, role), label: slot?.label || '场景参考图', required: !!slot?.required, max: slot?.max ?? 1 })
    }
    for (const shot of look.shots) {
      if (shot) result.push({ zone: poseZone(look, shot), label: '姿势参考图', required: false, max: 1 })
    }
    if (look.anchor) result.push({ zone: 'lookAnchor', label: '定妆首图', required: true, max: 1 })
  }
  return result
}

export function validateLooks({ spec, f, assets, n, slots }: {
  spec: MarketFormSpec; f: Fields; assets: Assets; n: number; slots: MarketFormSpec['assets']
}) {
  const invalid = { field: 'looks', message: '请检查套数、镜头和参考图设置' }
  const wig = spec.renderer === 'wig'
  const list: Look[] = f.looks
  const validIDs = (values: { id: number }[], limit: number) => values.length && values.length <= limit &&
    new Set(values.map(v => v?.id)).size === values.length && values.every(v => Number.isInteger(v?.id) && v.id >= 1 && v.id <= limit)
  const text = (s?: string) => s === undefined || (typeof s === 'string' && s.length <= 500)
  if (!Array.isArray(list) || !validIDs(list, 4) || list[0].id !== 1 || n < 1 || n > 14 ||
    !spec.ratios.includes(f.aspectRatio)) return invalid
  for (const { zone } of slots) {
    const files = assets[zone] || []
    if (zone.startsWith('model')) {
      if (files.length !== 1 || (files[0].talent_id && files[0].view !== 'front')) {
        return { field: zone, message: '请选择一张已确认的模特正面照' }
      }
    } else if (files.some(v => v.talent_id)) return invalid
  }
  for (const l of list) {
    if (!text(l.name) || (l.name?.length ?? 0) > 40 || !Array.isArray(l.own) || new Set(l.own).size !== l.own.length || l.own.some(k => !lookRoles.includes(k)) ||
      (l.id === 1 && l.own.length) || !Array.isArray(l.shots) || !validIDs(l.shots, 6) ||
      (l.anchor !== undefined && (list.length !== 1 || !['all', 'look'].includes(l.anchor)))) return invalid
    if (owns(l, 'primary') && (!text(l.product) || (wig && !spec.fields.find(v => v.n === 'texture')!.o!.includes(l.texture ?? 'auto')))) return invalid
    if (owns(l, 'aux') && !text(l.styling)) return invalid
    if (owns(l, 'place')) {
      if (!text(l.setting) || !Object.hasOwn(lookStyles, l.style)) return invalid
      if (l.style === 'custom' && !l.setting?.trim() && !assets[lookZone(l, 'place')]?.length) {
        return { field: lookZone(l, 'place'), message: '请描述场景或添加场景参考图', draftable: true }
      }
    }
    for (const [j, s] of l.shots.entries()) {
      if (!viewOptions(wig, !j && l.shots.length > 1).includes(s.view) || !text(s.pose) ||
        (s.ratio !== undefined && s.ratio !== '' && !spec.ratios.includes(s.ratio))) return invalid
    }
  }
}

// Slot names distinguish sets. Native nodes use positional roles so a manually
// wired node and an imported workflow run the exact same image edit.
export function lookKeys(fields: Fields) {
  const keys = fields.continuity === 'none' ? ['primary_1', 'model_1'] : ['anchor', 'model_1', 'primary_1']
  for (let i = 2; i <= Math.min(3, Number(fields.photos)); i++) keys.push('primary_' + i)
  if (fields.outfitRef && fields.continuity === 'none') keys.push('aux_1')
  if (fields.settingRef) keys.push('wigSetting')
  if (fields.poseRef) keys.push('wigPose')
  if (fields.outfitRef && fields.continuity !== 'none') keys.push('wigOutfit')
  return keys
}

export function lookRules(spec: MarketFormSpec, v: Fields): string[] {
  const wig = spec.renderer === 'wig'
  const keys = lookKeys(v)
  const num = (role: string) => keys.indexOf(role) + 1
  const products = keys.flatMap((k, i) => k.startsWith('primary_') ? [i + 1] : []).join(', ')
  const outfit = num('aux_1') || num('wigOutfit')
  const texture = wig && spec.fields.find(x => x.n === 'texture')?.guidance?.[v.texture]
  return [
    'One real photograph of one adult wearing the exact featured product. No collage, labels, beauty filters, added words or extra people.',
    allViews[v.view]?.[1] || '',
    v.continuity === 'none' ? '' : 'Image 1 is the continuity reference. Keep the same person, makeup, body proportions, worn product, styling and accessories. Change the camera and moment. ' +
      (v.continuity === 'all' ? 'Preserve the set, light direction, color and time of day, accounting for the new viewpoint.' : 'Replace the entire setting and relight for this new location.'),
    'Image 2 alone establishes identity. Preserve age, asymmetry, features, skin tone and natural facial proportions. Ignore all other faces, poses and clothing unless explicitly assigned.',
    !v.pose && !v.poseRef && !['back', 'detail', 'roots', 'ends', 'fit'].includes(v.view) ? (
      v.view === 'walk' ? 'Catch a glance across the street just as a companion calls out. No staged stride.' :
      v.view === 'angle' ? 'A hint of a smile pulls one cheek as the subject listens to someone beside the photographer. Eyes move before the chin.' :
      v.view === 'seated' ? 'Let one shoulder drop on a slow exhale as the subject is about to reply to a friend.' :
      'Relaxed shoulders, natural gaze just beside the lens, lips at rest. Allow subtle asymmetry, no mannequin stare.'
    ) : '',
    wig ? 'Image ' + products + ' supplies only the wig. Match part, density, length against body landmarks, color, ends and hairline. Let strands cast fine shadows on skin and settle against the clothes. Ignore the wearer, face and outfit in this image.'
      : 'Product reference image(s) ' + products + ' show the SAME garment. Preserve the exact cut, fabric, color, seam lines, closures, pocket count, print scale and hem length. Reconstruct the fit on this body, no mannequin. Prefer actual garment photos over any conflicting styling.',
    texture || '',
    v.product ? 'Product details: ' + v.product : '',
    outfit ? 'Image ' + outfit + (wig ? ' determines clothing and accessories only. Reproduce all layers, edges and fastenings.' : ' supplies complementary pieces and accessories only. Never replace or cover the featured garment.') :
      !v.styling && v.continuity === 'none' ? (wig ? 'Keep clothing from image 2, or use a plain cotton top if unseen.' : 'Use restrained supporting pieces that let the garment read clearly.') : '',
    v.styling ? 'Styling: ' + v.styling : '',
    v.settingRef ? 'Image ' + num('wigSetting') + ' establishes the physical space, light and palette only. Remove pictured people. Match the perspective and contact shadows.' : lookStyles[v.style]?.[1] || '',
    v.setting ? 'Location and lighting specifics take priority: ' + v.setting : '',
    v.poseRef ? 'Image ' + num('wigPose') + ' supplies only the pose and weight distribution. Adapt to the requested crop. Ignore its identity, outfit and background.' : '',
    v.pose ? 'Direction for this exposure: ' + v.pose : '',
    'Believable balance and cloth tension. When visible, eyes focus at a real distance, the mouth and cheeks move together. Subtle skin variation, a little movement, real falloff and shadows. No HDR or plastic gloss.',
  ]
}

export function lookPosition(looks: Look[], i: number) {
  let start = 0
  for (const [group, look] of looks.entries()) {
    if (i < start + look.shots.length) {
      const j = i - start
      // A styling or subject override must never be contaminated by a previous outfit.
      const parent = j ? start : group && !look.own.some(k => k !== 'place') &&
        portraitViews.includes(looks[0].shots[0].view) ? 0 : -1
      const continuity = (!j && look.anchor) || (parent < 0 ? 'none' : !j && look.own.includes('place') ? 'look' : 'all')
      return { group, look, shot: look.shots[j], j, parent, continuity }
    }
    start += look.shots.length
  }
  throw new Error('请检查套数、镜头和参考图设置')
}

export function lookFrame({ spec, f, zones = {}, i }: { spec: MarketFormSpec; f: Fields; zones?: Record<string, string[]>; i: number }): Pick<RecipeNode, 'name' | 'links' | 'args'> {
  const { group, look, shot, j, parent, continuity } = lookPosition(f.looks, i)
  const product = lookSource(f.looks, look, 'primary')
  const styling = lookSource(f.looks, look, 'aux')
  const setting = lookSource(f.looks, look, 'place')
  const primary = lookZone(look, 'primary')
  const aux = lookZone(look, 'aux')
  const place = lookZone(look, 'place')
  const pose = poseZone(look, shot)
  const fields = {
    lookbook: true, continuity, style: setting.style, view: shot.view,
    photos: String(zones[primary]?.length || 1), product: product.product || '',
    ...(spec.renderer === 'wig' ? { texture: product.texture || 'auto' } : {}),
    styling: styling.styling || '', setting: setting.setting || '', pose: shot.pose || '',
    outfitRef: !!zones[aux]?.length, settingRef: !!zones[place]?.length, poseRef: !!zones[pose]?.length,
  }
  const roles = lookKeys(fields)
  const from: Record<string, string> = {
    anchor: !j && look.anchor ? 'in:lookAnchor_1' : 'op:screen' + (parent + 1),
    model_1: 'in:' + lookZone(look, 'model') + '_1', aux_1: 'in:' + aux + '_1',
    wigSetting: 'in:' + place + '_1', wigPose: 'in:' + pose + '_1', wigOutfit: 'in:' + aux + '_1',
  }
  return {
    name: String(group + 1).padStart(2, '0') + '.' + String(j + 1).padStart(2, '0') + ' · ' + (look.name ? look.name + ' · ' : '') + viewLabel(shot.view),
    links: roles.map((key, index) => ({ port: index ? 'refs' : 'image', from: from[key] || 'in:' + primary + key.slice(7) })),
    args: { market_app: spec.id, market_fields: fields, market_refs: roles, mode: 'edit', raw: true, count: 1,
      model: f.modelId, resolution: f.resolution, aspect_ratio: shot.ratio || f.aspectRatio, instruction: lookRules(spec, fields).filter(Boolean).join('\n') },
  }
}
