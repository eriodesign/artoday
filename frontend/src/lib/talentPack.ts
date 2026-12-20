import type { FlowValue } from '@/api/flows'
import { VIEW_META, type Talent, type TalentAsset, type TalentView } from '@/api/talents'

/**
 * Start each identity pack with the approved front view, then add informative face and body angles. The
 * talent:<id> group lets the backend identify the views as one person and include the identity
 * description.
 */
export const PACK_SIZE = 3
// For synthetic talent, prioritize a three-quarter view for face shape and a full-body view for clothing before additional angles.
const AI_ORDER: TalentView[] = ['3q_left', 'full_body', '3q_right', 'profile_left', 'profile_right', 'face_closeup', 'smile']
// For real people, prefer original photos to reduce drift across generations, matching pickTalentViews on the server.
const REAL_ORDER: TalentView[] = ['source_photo', ...AI_ORDER]

export const talentGroup = (id: string) => 'talent:' + id

export function talentFront(t: Talent) {
  return talentPack(t, 1).filter(v => v.view === 'front')
}

export function talentPack(t: Talent, size = PACK_SIZE): FlowValue[] {
  const usable = (t.assets ?? []).filter((a) => a.kind === 'image' && a.status === 'approved' && a.url && a.view !== 'back' && a.view !== 'consent_evidence')
  // Use original photos until a real person's front view has been chosen.
  const front = usable.find((a) => a.view === 'front' && a.is_canonical) ?? usable.find((a) => a.view === 'front') ?? usable.find((a) => a.is_canonical)
    ?? (t.source === 'real' ? usable.find((a) => a.view === 'source_photo') : undefined)
  if (!front) return []
  const picked: TalentAsset[] = [front]
  for (const view of t.source === 'real' ? REAL_ORDER : AI_ORDER) {
    for (const a of usable) {
      if (picked.length >= size) break
      if (a.view === view && !picked.includes(a) && (view === 'source_photo' || !picked.some((p) => p.view === view))) picked.push(a)
    }
  }
  return picked.map((a) => ({
    kind: 'image', url: a.url, width: a.width || undefined, height: a.height || undefined,
    label: `模特「${t.name}」· ${VIEW_META[a.view]?.label ?? a.view}`,
    talent_id: t.id, group: talentGroup(t.id), view: a.view, role: 'character',
  }))
}

/**
 * Single-image edits choose the first available preferred view. Fall back to an original photo for real
 * people and return null if none is available.
 */
export function talentPhoto(t: Talent, prefer: TalentView[]): FlowValue | null {
  const usable = (t.assets ?? []).filter((a) => a.kind === 'image' && a.status === 'approved' && a.url)
  const order: TalentView[] = t.source === 'real' ? [...prefer, 'source_photo'] : prefer
  const a = order.map((view) => usable.find((x) => x.view === view && x.is_canonical) ?? usable.find((x) => x.view === view)).find(Boolean)
  if (!a) return null
  return {
    kind: 'image', url: a.url, width: a.width || undefined, height: a.height || undefined,
    label: `模特「${t.name}」· ${VIEW_META[a.view]?.label ?? a.view}`, talent_id: t.id, group: talentGroup(t.id), view: a.view,
  }
}

/**
 * Person slots include app talent references and storyboard characters shared via model or scoped per
 * shot via model1, model2 and so on.
 */
export const modelZone = (zone: string) => /^model\d*$/.test(zone)

/** Group consecutive views of the same person. Count each standalone photo separately. */
export function people(values: FlowValue[] = []): FlowValue[][] {
  const out: FlowValue[][] = []
  for (const v of values) {
    const last = out[out.length - 1]
    if (v.group && last?.[0].group === v.group) last.push(v)
    else out.push([v])
  }
  return out
}

/** Label each person by library name or photo number for binding menus and planning notes. */
export function personLabel(person: FlowValue[], index: number) {
  const name = person[0]?.talent_id && /^模特「(.+?)」/.exec(person[0].label ?? '')?.[1]
  return name ? `模特「${name}」` : `模特图 ${index + 1}`
}
