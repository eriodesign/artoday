import type { FlowValue } from '@/api/flows'
import type { Talent } from '@/api/talents'
import type { PendingForm } from '@/stores/studioUi'
import { formSpecs } from './marketKit'
import { editorRoute } from './marketEditor'
import { modelZone, PACK_SIZE, talentFront, talentPack, talentPhoto } from './talentPack'

/**
 * 从模特库出发用一位模特（模特详情「用这位模特」、首页选了模特再填表）：
 * 有「模特参考」区的应用放身份包（假发试戴只用正面）；改人物照片的编辑工具放一张视图（试穿 / 换装优先全身，换姿势优先正面）。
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

/** 应用里有没有放人的「模特参考」区 */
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

/** 模特区的值：身份包，假发试戴只要正面。没有可用的视图返回 null */
export function talentZoneValues(id: string, t: Talent): Record<string, FlowValue[]> | null {
  if (!hasModelZone(id)) return null
  const pack = ['wig', 'lookbook'].includes(formSpecs.get(id)!.renderer ?? '') ? talentFront(t) : talentPack(t)
  return pack.length ? { model: pack } : null
}

/**
 * 画布里带进应用的素材：模特库的视图（带 talent_id）进「模特参考」区，每人最多 PACK_SIZE 张、按区里的人数上限取；
 * 其余照旧。没有模特区的应用原样返回。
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

/** 打开这个应用的表单并带上模特；这位模特没有合适的视图时返回 null（菜单里置灰） */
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
