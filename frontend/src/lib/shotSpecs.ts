import { formSpecs, type Fields } from './marketKit'

const purposes = {
  reference: '风格', pose: '姿势', scene: '场景', lighting: '光影', layout: '排版',
}
const detailArt = { ...purposes, wordmark: '品牌标识' }
const detailAnalysis = { ...detailArt, typography: '字体' }

// A type specimen is evidence for planning, never an image-to-image source.
export function purposesFor(app: string, planning = true): Record<string, string> {
  if (app !== 'product_detail') return purposes
  return planning ? detailAnalysis : detailArt
}
export const posterReferenceLabel = (index: number) => index === 0 ? '版式参考图' : '色彩与光线'
export const directions = {
  极简棚拍: '浅灰无缝背景，柔和侧光，正面平视，突出轮廓和真实材质',
  城市通勤: '城市建筑背景，自然日光，平视抓拍，突出日常使用',
  户外自然: '山野自然背景，侧逆光，中远景与质地特写交替',
  杂志大片: '克制的纯色布景，戏剧性光影，不对称构图，突出品牌质感',
}
export const layouts = {
  白底主图: '仅商品居中，纯白背景，无人物、道具或添加文字，保留商品原生标识。忽略其他场景及排版要求。',
  使用场景: '还原商品的实际使用方式、所需环境与真实比例。保持指定场景，切换能看清不同动作或结果的机位。',
  模特展示: '由指定模特展示穿搭，完整展示服装轮廓。',
  卖点详情: '实物细节与对应卖点逐一对齐。',
  材质特写: '仅展示真实材质纹理和工艺，不出现人物。',
  横幅: '横向构图，主体与文案分区，留出安全边距。',
}
export function needsModelFirst(id: string, f: Fields, count: number) {
  return id === 'garment_visual' && count > 1 && f.modelSource === 'generate'
}

// Explicit shot settings take precedence over the expanded manual quota.
const typedPlans = [...formSpecs.values()].filter(spec => spec.screenTypes?.some(type => type.kind))
export function shotAt(f: Fields, index: number) {
  const shot = f.shots?.[index]
  if (shot?.kind) return shot
  for (const { screenPrefix, screenTypes } of typedPlans) {
    const plan = f[screenPrefix + 'ScreenTypePlan']
    if (f[screenPrefix + 'ScreenPlanMode'] !== 'manual' || !Array.isArray(plan)) continue
    let end = 0
    for (const [i, type] of screenTypes!.entries()) {
      end += Number(plan[i]) || 0
      if (index < end) return type.kind ? { ...shot, kind: type.kind } : shot
    }
  }
  return shot
}

export function productOnlyShot(f: Fields, index: number) {
  return ['白底主图', '材质特写'].includes(shotAt(f, index)?.kind)
}
export function referenceRole(f: Fields, key: string, app: string) {
  const role = f.referenceRoles?.[Number(key.slice(10)) - 1]
  return key.startsWith('reference_') && Object.hasOwn(purposesFor(app), role) ? role : key.split('_')[0]
}
export function shotBrief(f: Fields, index?: number, garment = false) {
  const shot = index == null ? null : shotAt(f, index)
  const kind = shot?.kind as keyof typeof layouts
  const style = f.direction as keyof typeof directions
  return [
    '只使用用户明确提供的数据、材质成分、认证和促销信息。无法核实的参数、功效及承诺一律省略。',
    kind !== '白底主图' && kind !== '材质特写' && (f.customDirection?.trim() || Object.hasOwn(directions, style)) && '优先创意方向：' + (f.customDirection?.trim() || directions[style]),
    Object.hasOwn(layouts, kind) && '本张图位优先：' + (kind === '模特展示' && !garment
      ? '指定模特真实使用商品，动作和视线指向操作目标。看得清人与商品的比例、接触点和用途。'
      : layouts[kind]),
    shot?.ratio && '本张最终画幅：' + shot.ratio,
  ].filter(Boolean).join('\n')
}
