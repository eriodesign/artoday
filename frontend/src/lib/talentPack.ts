import type { FlowValue } from '@/api/flows'
import { VIEW_META, type Talent, type TalentAsset, type TalentView } from '@/api/talents'

/**
 * 模特库的模特在应用里是一组视图（身份包），不是一张图：正面基准在前，再补最能说明长相和身形的角度。
 * 同一组的图片带同一个 group（talent:<id>），后端据此在提示词里写明「这几张是同一个人」并带上身份描述。
 */
export const PACK_SIZE = 3
// AI 模特：一个 3/4 侧补脸型，全身补身形（服装类最需要），再往后是其它角度
const AI_ORDER: TalentView[] = ['3q_left', 'full_body', '3q_right', 'profile_left', 'profile_right', 'face_closeup', 'smile']
// 真人模特：原始照片不会像生成视图那样每轮漂一点，排在生成视图前面（和后端 pickTalentViews 一致）
const REAL_ORDER: TalentView[] = ['source_photo', ...AI_ORDER]

export const talentGroup = (id: string) => 'talent:' + id

export function talentFront(t: Talent) {
  return talentPack(t, 1).filter(v => v.view === 'front')
}

export function talentPack(t: Talent, size = PACK_SIZE): FlowValue[] {
  const usable = (t.assets ?? []).filter((a) => a.kind === 'image' && a.status === 'approved' && a.url && a.view !== 'back' && a.view !== 'consent_evidence')
  // 真人模特还没选正面时，原始照片就是最可靠的身份参考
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
 * 改人物照片的应用（搭配试穿、换姿势、换装）只有一张底图：按 prefer 的顺序取一张视图，
 * 真人模特都没有时用原始照片。没有可用的返回 null。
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

/** 人物参考区：应用的「模特参考」和分镜的「角色」（共用 model，或镜头自己的 model1、model2…） */
export const modelZone = (zone: string) => /^model\d*$/.test(zone)

/** 按人分组：同一位模特的连续视图是一个人，其余每张照片各算一个人 */
export function people(values: FlowValue[] = []): FlowValue[][] {
  const out: FlowValue[][] = []
  for (const v of values) {
    const last = out[out.length - 1]
    if (v.group && last?.[0].group === v.group) last.push(v)
    else out.push([v])
  }
  return out
}

/** 「模特「Amara」」或「模特图 2」：绑定下拉和策划说明用 */
export function personLabel(person: FlowValue[], index: number) {
  const name = person[0]?.talent_id && /^模特「(.+?)」/.exec(person[0].label ?? '')?.[1]
  return name ? `模特「${name}」` : `模特图 ${index + 1}`
}
