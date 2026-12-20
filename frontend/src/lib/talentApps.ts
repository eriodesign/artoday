import type { FlowValue } from '@/api/flows'
import type { Talent } from '@/api/talents'
import type { PendingForm } from '@/stores/studioUi'
import { formSpecs } from './marketKit'
import { editorRoute } from './marketEditor'
import { modelZone, PACK_SIZE, talentFront, talentPack, talentPhoto } from './talentPack'

/**
 * Prefill a talent pack when starting from a library profile or home selection. Use just the front view
 * for wigs. For single-photo editing, prefer full body for outfits and front for poses.
 */
export interface TalentApp {
  key: string
  title: string
  to: string
  kind: 'set' | 'zone' | 'photo'
}

const PHOTO_EDITS = [
  { key: 'outfit', prefer: ['full_body', 'front'] },
  { key: 'pose', prefer: ['front', 'full_body'] },
  { key: 'batch-replace-clothing', prefer: ['full_body', 'front'] },
] as const

/** Whether the app includes a talent reference slot. */
export const hasModelZone = (id: string) => !!formSpecs.get(id)?.assets.some((a) => modelZone(a.zone))

export function talentApps(): TalentApp[] {
  const zones = [...formSpecs.values()].filter((s) => hasModelZone(s.id))
  return [
    { key: 'set-model-swap', title: '组图换模特', to: '/apps/set-model-swap/run', kind: 'set' },
    ...zones.map((s) => ({ key: s.id, title: s.title, to: '/apps/t/' + s.id, kind: 'zone' as const })),
    ...PHOTO_EDITS.flatMap(({ key }) => {
      const route = editorRoute(key)
      return route ? [{ key, title: route.title, to: '/apps/edit/' + key, kind: 'photo' as const }] : []
    }),
  ]
}

/** Return an identity pack, only a front view for wigs, or null when no usable view exists. */
export function talentZoneValues(id: string, t: Talent): Record<string, FlowValue[]> | null {
  if (!hasModelZone(id)) return null
  const pack = ['wig', 'lookbook'].includes(formSpecs.get(id)!.renderer ?? '') ? talentFront(t) : talentPack(t)
  return pack.length ? { model: pack } : null
}

/**
 * Route canvas assets with talent_id to the app's person slot. Respect its person limit and PACK_SIZE per
 * person. Leave other assets and apps without such a slot unchanged.
 */
export function splitTalentInputs(id: string, values: FlowValue[]): { people: FlowValue[]; rest: FlowValue[] } {
  const zone = formSpecs.get(id)?.assets.find((a) => modelZone(a.zone))
  if (!zone) return { people: [], rest: values }
  const groups = new Map<string, FlowValue[]>()
  for (const v of values) {
    if (!v.talent_id) continue
    const key = v.group || 'talent:' + v.talent_id
    groups.set(key, [...(groups.get(key) ?? []), v])
  }
  const people = [...groups.values()].slice(0, zone.max).flatMap((g) => g.slice(0, PACK_SIZE))
  return { people, rest: values.filter((v) => !v.talent_id) }
}

/**
 * Open the form with the selected person. Return null to disable the action when suitable views are
 * unavailable.
 */
export function talentForm(app: TalentApp, t: Talent): PendingForm | null {
  if (app.kind === 'set') return null
  if (app.kind === 'zone') {
    const values = talentZoneValues(app.key, t)
    return values && { recipeId: app.key, values, overrides: {}, from: '模特库' }
  }
  const edit = PHOTO_EDITS.find((e) => e.key === app.key)!
  const photo = talentPhoto(t, [...edit.prefer])
  return photo && { recipeId: 'single', values: { primary: [photo] }, overrides: {}, from: '模特库' }
}
