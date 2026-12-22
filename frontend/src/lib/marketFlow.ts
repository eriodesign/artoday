import { activeLooks, isLookbook, lookSlots, lookInputNumber } from './lookbook'
import { trimWigDrafts, wigReferenceSlots } from './wigTryon'
import { modelZone, people, personLabel } from './talentPack'
import { inputLinks as links, rendererFor, type MarketIssue } from './marketRenderers'
import { needsModelFirst, posterReferenceLabel, productOnlyShot, purposesFor, referenceRole, shotAt, shotBrief } from './shotSpecs'
import { frameZone, storyRoles } from './storyFrames'
import type { CreateFlowRun, FlowValue } from '@/api/flows'
import type { Recipe, RecipeLink, RecipeNode } from './recipes'
import { compileRecipe } from './flowGraph'
import { editorKey, editorRoute } from './marketEditor'
import { garmentArgs, garmentScreenRoles, isGarmentApp } from './garmentScreens'
import { fontPresets } from './fontPresets'
import templates from './marketPrompts.json'
import { detailCopyCheck, detailReferenceFrame, detailShotBrief, detailStyle, editorialDirection, productAnalysis } from './productDetail'
import { artworkDirection, referenceBrief } from './marketDirection'
import { letteringBrief, letteringStyle, supportsLettering } from './displayLettering'
import { cloneInstructions, detailLanguage, directArtwork, languageRule, planningTemplate } from './marketPlanning'
import {
  backgroundPreset, backgroundPrompt, batch, editAction, outfitComparison, outfitPreset, poseInstruction, posePreset, replacement,
  imageCount, isDetail, marketRecipes, plans, platforms, selectedPlacements, slotName,
  type Assets, type Fields, type MarketFormSpec,
} from './marketKit'

export type { MarketIssue } from './marketRenderers'
export const lines = (text: string = '') => text.split('\n').map((x) => x.trim()).filter(Boolean)
export const specified = (spec: MarketFormSpec, f: Fields) => !!spec.copyModeField && f[spec.copyModeField] === 'specified'
export const review = (spec: MarketFormSpec, f: Fields) =>
  (f.reviewShots || !!(spec.screenPrefix && f[spec.screenPrefix + 'CopyReviewEnabled'])) && !specified(spec, f)
export const sizeKey = (f: Fields) => (f.garmentSizeTableType === 'pants' ? 'pants' : 'top') + 'GarmentSizeTable'
export { batch, editAction, outfitPreset, posePreset, replacement, selectedEditPreset } from './marketKit'

// Only the gallery's standardized invisible mannequin shots have a predictable
// waistline. Never trim a user's separate garment uploads by default.
export function outfitRanges(f: Fields, clothes: FlowValue[]) {
  const gallery = (i: number) => clothes[i]?.label?.startsWith('写实服装-')
  return {
    outfitTopKeep: f.outfitTopKeep ?? (gallery(0) ? 30 : 100),
    outfitBottomKeep: f.outfitBottomKeep ?? (gallery(1) ? 73 : 100),
  }
}

export function inputLabel(spec: MarketFormSpec, f: Fields, zone: string, index = 0) {
  if (isLookbook(spec, f)) return lookSlots(spec, f).find(s => s.zone === zone)?.label || slotName(spec.id, zone)
  if (spec.renderer === 'wig' && zone.startsWith('wig')) {
    const slot = wigReferenceSlots(spec, f).find(s => s.zone === zone)
    if (slot) return slot.index + ' · ' + slot.label
  }
  if (zone === 'reference' && spec.id === 'product_poster' && f.posterStyle === 'fashion') return posterReferenceLabel(index)
  if (zone === 'aux' && posePreset(spec, f)) return '姿势参考图'
  if (zone === 'aux' && outfitComparison(spec, f)) return '服装参考 · 每张一套'
  if (outfitPreset(spec, f)) return zone === 'primary' ? '试穿人物照片' : '服装参考 · 整套或上装、下装'
  if (spec.renderer === 'editor' && !batch(f) && zone === 'aux') return '辅助参考图'
  return slotName(spec.id, zone)
}

export function slots(spec: MarketFormSpec, f: Fields) {
  if (isLookbook(spec, f)) return lookSlots(spec, f)
  const result = spec.assets.map((a) => ({ ...a }))
  if (spec.renderer === 'wig') {
    const base = result.filter(a => a.zone !== 'aux' || f.wardrobe === 'reference')
    return [...base.map(a => ({ ...a, required: true })), ...wigReferenceSlots(spec, f)]
  }
  if (spec.renderer === 'story') {
    const shots = f.frames.slice(0, f.imageCount)
    for (const { key } of storyRoles) {
      shots.forEach((frame: Fields, index: number) => {
        if (frame[key] === 'own') result.push({ zone: frameZone(frame, index, key), max: 1, required: true })
      })
    }
  }
  if (spec.renderer === 'editor') {
    result[0].max = batch(f) ? 14 : 1
    if (!batch(f)) result[1].max = 8
    result[1].required = replacement(f) || outfitPreset(spec, f)
    if (outfitPreset(spec, f)) result[1].max = outfitComparison(spec, f) ? 5 : 2
    if (!result[1].required && (!f.singleBatchUseRefs || editAction(f) !== 'custom')) result.pop()
  }
  if (spec.id === 'sku') {
    if (f.skuBaseMode === 'master') result[1].required = true
    else result.pop()
  }
  if (spec.id === 'garment_visual') {
    if (f.modelSource === 'generate') result.pop()
    else result[1].required = true
  }
  return result
}

export function validateMarket(spec: MarketFormSpec, f: Fields, assets: Assets) {
  return marketIssue(spec, f, assets)?.message || ''
}

export function marketIssue(spec: MarketFormSpec, f: Fields, assets: Assets, maxRefs?: number): MarketIssue | undefined {
  const id = spec.id
  const n = imageCount(id, f, assets)
  const missing = (values: string[]) => Array.from({ length: n }, (_, i) => values[i]).findIndex((v) => !v?.trim())
  const issue = (field: string, message: string, draftable = false) => ({ field, message, draftable })
  if (spec.placements && f.multiPlacement === true && (!n || n !== f.placements.length ||
    new Set(f.placements).size !== n || !Array.isArray(spec.counts) || !spec.counts.includes(n))) {
    return issue('placements', '请选择 1 至 5 个不同的投放用途')
  }
  const activeSlots = slots(spec, f)
  for (const slot of activeSlots) {
    // The talent library groups multiple views of one person. Talent slots count people.
    const person = modelZone(slot.zone)
    const size = person ? people(assets[slot.zone]).length : assets[slot.zone]?.length || 0
    const name = inputLabel(spec, f, slot.zone)
    if (!size && slot.required) return issue(slot.zone, '请添加' + name, true)
    if (size > slot.max) return issue(slot.zone, name + '最多 ' + slot.max + (person ? ' 位' : ' 张'))
  }
  const renderer = rendererFor(spec, f)
  if (renderer.independent) return renderer.independent.validate({ spec, f, n, assets, slots: activeSlots, maxRefs })
  if (spec.shotEditor) {
    if (needsModelFirst(id, f, n) && productOnlyShot(f, 0)) {
      return issue('shots', 'AI 模特需要先生成露脸的首图，请把白底图或特写安排在后续图位')
    }
    for (const zone of [...activeSlots.map(s => s.zone), 'reference']) {
      if (assets[zone]?.some(v => !v.url || v.kind !== 'image')) return issue(zone, '素材不可用，请重新选择')
    }
    for (let i = 0; i < n; i++) {
      const shot = shotAt(f, i)
      if (shot?.ratio && !spec.ratios.includes(shot.ratio)) return issue('shots', '请检查第 ' + (i + 1) + ' 张比例')
    }
  }
  if (isGarmentApp(id)) {
    const seen = new Set<string>()
    const roles: string[] = []
    for (const zone of [...activeSlots.map((s) => s.zone), 'reference']) {
      for (const image of assets[zone] || []) {
        if (!image.url) continue
        if (seen.has(image.url)) return issue(zone, '同一张图片被重复选用，请检查服装、模特和风格参考')
        seen.add(image.url)
        roles.push(zone)
      }
    }
    const required = Math.max(...Array.from({ length: n }, (_, i) =>
      productOnlyShot(f, i) ? assets.primary.length : garmentScreenRoles(i + 1, roles).length))
    if (maxRefs && !f.confirmed && required > maxRefs) {
      return issue('modelId', '每次生图最多需 ' + required + ' 张参考图，请更换模型或减少素材')
    }
  }
  if (!n || n > 14 || (!batch(f) && Array.isArray(spec.counts) && !spec.counts.includes(n))) return issue('imageCount', '请检查生成张数')
  if (renderer.directPrompt) {
    if (posePreset(spec, f) && f.singleBatchUseRefs && assets.aux?.length &&
      !spec.fields.find(field => field.n === 'poseFraming')?.o?.includes(f.poseFraming)) {
      return issue('poseFraming', '请选择人物取景')
    }
    if (outfitPreset(spec, f)) {
      if (f.outfitMode && !spec.fields.find(field => field.n === 'outfitMode')?.o?.includes(f.outfitMode)) {
        return issue('outfitMode', '请选择试穿方式')
      }
      if (!spec.fields.find(field => field.n === 'outfitFraming')?.o?.includes(f.outfitFraming)) {
        return issue('outfitFraming', '请选择试穿取景')
      }
      if (f.outfitFraming !== 'original' && f.outfitScene && !spec.fields.find(field => field.n === 'outfitScene')?.o?.includes(f.outfitScene)) {
        return issue('outfitScene', '请选择拍摄场景')
      }
      if ([...assets.primary, ...assets.aux].some(v => v.kind !== 'image' || !v.url)) {
        return issue('aux', '试穿素材不完整，请重新选择图片')
      }
      const people = new Set(assets.primary.map(photo => photo.url))
      const clothes = assets.aux.map(photo => photo.url)
      if (!outfitComparison(spec, f) && clothes.length === 2 && Object.values(outfitRanges(f, assets.aux)).some(v => !Number.isInteger(v) || v < 10 || v > 100)) {
        return issue('aux', '请将服装取用范围设在 10% 至 100% 之间')
      }
      if (new Set(clothes).size !== clothes.length || clothes.some(url => people.has(url))) {
        return issue('aux', '人物和服装请使用不同图片，服装图也不能重复')
      }
    }
    if (editAction(f) === 'custom') {
      if (f.singlePromptMode === 'grouped') {
        const index = missing(f.singleGroupedPrompts)
        if (index >= 0) return issue('singleGroupedPrompts-' + index, '请填写第 ' + (index + 1) + ' 张提示词', true)
      } else if (!f.prompt.trim()) return issue('prompt', spec.renderer === 'editor' ? '请填写处理要求' : '请填写画面描述', true)
    }
    if (!outfitPreset(spec, f) && batch(f) && f.singleBatchPairedMode && (replacement(f) || (editAction(f) === 'custom' && f.singleBatchUseRefs && assets.aux?.length)) && assets.primary.length !== assets.aux?.length) {
      return issue(assets.primary.length > assets.aux.length ? 'aux' : 'primary', '一对一配对需要相同数量的原图与替换图')
    }
    if (editAction(f) === 'translate' && !f.singleBatchTargetLanguage.trim()) return issue('singleBatchTargetLanguage', '请填写目标语言', true)
    if (editAction(f) === 'ratio' && f.aspectRatio === 'auto') return issue('aspectRatio', '请选择目标比例')
  }
  if (id === 'product_detail' && !f.mainTitle.trim()) return issue('mainTitle', '请填写主标题', true)
  if (id === 'product_detail' && !f.styleId) return issue('styleId', '请选择详情风格')
  if (id === 'product_poster' && f.posterStyle === 'fashion' && !assets.reference?.length) return issue('reference', '请添加一张版式参考图', true)
  if ((f.styleId === 'custom' || f.garmentStyle === 'custom') && !f.styleInput.trim()) return issue('styleInput', '请描述自定义风格', true)
  if (id === 'promo_banner' && !f.subTitle.trim()) return issue('subTitle', '请填写核心卖点', true)
  if (f.extremeDetailMode === 'manual' && !lines(f.featureGroupText).length) return issue('featureGroupText', '请逐行填写卖点')
  if (specified(spec, f)) {
    const index = missing(shotCopies(f, n))
    if (index >= 0) return issue('specifiedCopies-' + index, '请填写第 ' + (index + 1) + ' 张文案或选择不添加文字')
  }
  if (id === 'sku') {
    if (!f.skuProductName.trim()) return issue('skuProductName', '请填写产品名称', true)
    const index = f.skuVariants.findIndex((v: Fields) => !v.name.trim())
    if (index >= 0) return issue('variant-' + index, '请填写变体 ' + (index + 1) + ' 的名称', true)
  }
  if (f.useSizeTable && !f[sizeKey(f) + 'Rows'].some((row: string[]) => row.some((cell) => cell.trim()))) return issue('sizeTable', '请填写尺码表', true)
  const prefix = spec.screenPrefix
  if (prefix && f[prefix + 'ScreenPlanMode'] === 'manual') {
    const plan = f[prefix + 'ScreenTypePlan']
    if (screenTypes(spec, f).length !== n) return issue('screenPlan', '屏型配额合计应为 ' + n)
    const exceeded = spec.screenTypes?.find(({ max }, i) => max != null && Number(plan?.[i]) > max)
    if (exceeded) return issue('screenPlan', exceeded.limitMessage!)
  }
  if (prefix && f[prefix + 'BindingEnabled']) {
    for (const link of f[prefix + 'SlotBindings'].slice(0, n)) {
      const p = link?.primary ?? 0
      const m = link?.model ?? 0
      if (!Number.isInteger(p) || p < 0 || p > (assets.primary?.length || 0) || !Number.isInteger(m) || m < -1 || m > people(assets.model).length) {
        return issue(prefix + 'BindingEnabled', '绑定的图片已移除或无效，请重新选择')
      }
    }
  }
  if (f.confirmed && f.confirmed.length !== n) return issue('confirmed-0', '策划屏数和生成数量不一致，请重新策划')
  const emptyCopy = f.confirmed?.findIndex((s: Fields, i: number) => shotAt(f, i)?.kind !== '白底主图' && !s.copy.trim())
  if (emptyCopy >= 0) return issue('confirmed-' + emptyCopy, '请补齐第 ' + (emptyCopy + 1) + ' 屏文案，无文字可写「本屏无文字」')
}

function shotCopies(f: Fields, n: number) {
  return Array.from({ length: n }, (_, i) => shotAt(f, i)?.kind === '白底主图' ? '本屏无文字' : String(f.specifiedCopies?.[i] ?? ''))
}

function screenTypes(spec: MarketFormSpec, f: Fields) {
  const plan = f[spec.screenPrefix! + 'ScreenTypePlan']
  return (spec.screenTypes ?? []).flatMap(({ label }, i) => Array(Math.max(0, Math.min(14, Math.floor(Number(plan?.[i]) || 0)))).fill(label))
}

const noVisibleCopy = /^(?:本屏无文字|无文字|无|no text)[。！!.,，\s]*$/i

export function parseScreens(text: string, count: number) {
  const cn = ['', '一', '二', '三', '四', '五', '六', '七', '八', '九', '十', '十一', '十二', '十三', '十四']
  // Mirror agent.screenHeading, including numbered copy headings from native desktop plans.
  const marks = [...text.matchAll(/(?:#{1,6}[ \t]*|\*\*)?(?:【第\s*(\d+|[一二三四五六七八九十]+)\s*[屏张][^】]*】|主文案\s*(\d+|[一二三四五六七八九十]+)[ \t]*(?:[:：｜|—-]|\r?\n)|屏幕定位[：:\s]*[“"]?(\d+|[一二三四五六七八九十]+)\s*[-—])(?:\*\*)?/g)]
  const parts = new Map<number, string>()
  marks.forEach((m, i) => {
    const label = m[1] || m[2] || m[3]
    const screen = Number(label) || cn.indexOf(label)
    parts.set(screen, parts.has(screen) ? '' : text.slice(m.index! + m[0].length, marks[i + 1]?.index).trim())
  })
  return Array.from({ length: count }, (_, i) => {
    // A planner may emit a standalone Markdown heading instead of a colon.
    // Normalize just the four structural labels, never the copy itself.
    let body = (parts.get(i + 1) || (count === 1 && !marks.length ? text : ''))
      .replace(/^[ \t]*(?:#{1,6}[ \t]+)?(?:\*\*)?(文案层|字体层|场景层|内容层)[ \t]*(?:[：:]\*\*|\*\*[：:]?|[：:]|(?=\r?$))[ \t]*/gm, '$1：')
    // Mirror screenLayers. A multiline overlay is a fallback for a missing
    // copy layer, never a second set of instructions for the image model.
    const visualLayer = /(?:字体|场景|内容)层\s*[:：]/
    const overlay = /^[ \t]*(?:#{1,6}[ \t]+)?(?:\*\*)?VISIBLE_TEXT_OVERLAY[ \t]*(?:[：:]\*\*|\*\*[：:]?|[：:])?[ \t]*/im.exec(body)
    let copy = ''
    if (overlay) {
      const rest = body.slice(overlay.index + overlay[0].length)
      const end = rest.search(/(?:文案|字体|场景|内容)层\s*[:：]/)
      copy = rest.slice(0, end < 0 ? undefined : end).trim()
      body = body.slice(0, overlay.index) + (end < 0 ? '' : rest.slice(end))
    }
    const layer = /文案层\s*[:：]/.exec(body)
    if (layer) {
      const rest = body.slice(layer.index + layer[0].length)
      const end = rest.search(visualLayer)
      copy = rest.slice(0, end < 0 ? undefined : end).trim() || copy
      body = body.slice(0, layer.index) + (end < 0 ? '' : rest.slice(end))
    }
    const visual = body.search(visualLayer)
    if (!layer && !overlay) copy = body.slice(0, visual < 0 ? undefined : visual).trim()
    const cleaned = copy.replace(/(?:主标题|副标题|标签|补充文案)[ \t]*[：:][ \t]*(?:本屏无文字|无文字|无|no text)[ \t]*(?:[；;。！!.\r\n]|$)/gi, '')
    if (cleaned !== copy) copy = cleaned.replace(/^[\s；;。]+|[\s；;。]+$/g, '') || '本屏无文字'
    const noText = noVisibleCopy.test(copy)
    return {
      copy: noText ? '本屏无文字' : copy,
      visual: visual < 0 ? '' : body.slice(visual).trim(),
    }
  })
}

// The planner needs one original and, when uploaded, one master. Count only
// variants that actually have a photo. Each renderer still gets its own file.
export function skuPlanningSelection<T>(photos: T[], uploadedMaster: boolean) {
  const available = 12 - Number(uploadedMaster)
  const visible = photos.slice(0, available - 1)
  return { visible, overflow: photos.slice(visible.length), primaryCount: available - visible.length }
}

function brief(spec: MarketFormSpec, f: Fields, n: number, plannerRefs: string[], labels: Record<string, string> = {}) {
  const { id } = spec
  if (id === 'clone_detail') {
    return { direct: cloneInstructions(spec, f), common: '', render: '', planning: '' }
  }
  const template = planningTemplate(id, f, n)
  const extreme = id === 'extreme_detail'
  const language = specified(spec, f) ? '' : f.outputLanguage || detailLanguage(spec, f)
  const detail = id === 'product_detail'
  const fields = {
    主标题: extreme ? undefined : f.mainTitle, 产品名称或主标题: extreme ? f.mainTitle : undefined,
    商品或品牌: f.skuProductName || f.productName, [detail ? '详情文案 / 卖点' : '副标题或卖点']: f.subTitle,
    视觉需求: !f.styleId || f.styleId === 'custom' ? f.styleInput : undefined,
    材质参数: f.ingredients, 活动场景: f.activity, 人物来源: f.modelSource === 'generate' ? 'AI 生成人物' : f.modelSource === 'upload' ? '使用上传模特' : undefined,
    动作: f.modelAction, 场景: f.scene, 输出语言: language, 价格标签: f.priceTag, 促销活动: f.promotion,
    节日主题: f.festival, 商品事实: f.productFacts, 补充信息: f.featureGroup.join('；'), 品类: f.category,
    目标平台: spec.fields.some(field => field.n === 'targetPlatform') ? platforms[f.targetPlatform as keyof typeof platforms] : undefined,
    买家秀: f.buyerShowMode === 'consistent' ? '同一人物、环境与产品' : f.buyerShowMode ? '不同真实用户随机场景' : '',
    母版文案: f.skuCopy, 规格: f.skuSpecs, 固定内容: f.skuFixedContent,
    变体: f.skuVariants?.map((v: Fields) => v.name + ' ' + v.copy).join('；'), 分析补充: f.skuVariantCopy,
    逐屏类型: spec.screenPrefix && f[spec.screenPrefix + 'ScreenPlanMode'] === 'manual' ? screenTypes(spec, f).join(' → ') : '',
    尺码表: f.useSizeTable ? [f[sizeKey(f) + 'Headers'], ...f[sizeKey(f) + 'Rows']].map((r) => r.join(' | ')).join('\n') : '',
  }
  const order = plannerRefs.map(key => {
    const [zone, number] = key.split('_')
    if (zone.startsWith('variant')) return '变体图：' + f.skuVariants[Number(zone.slice(7))].name
    // Label library talent with the person's name and the view.
    if (modelZone(zone) && labels[key]?.startsWith('模特「')) return labels[key]
    const purpose = referenceRole(f, key, id)
    const name = zone === 'reference' && purpose !== 'reference' ? purposesFor(id)[purpose] + '参考' : slotName(id, zone)
    return name + number
  })
  const info = Object.entries(fields).filter(([, value]) => value).map(([k, v]) => k + '：' + v)
  const preset = fontPresets.find((p) => p.id === f.fontPresetId) || fontPresets[0]
  const font = f.fontPresetEnabled ? [
    '【字体风格优先级 P0】', '本次任务全部文字必须优先遵守以下字体规范；不要把本段说明或参考卡示例文字写入画面。',
    '字体预设：' + preset.name + '。' + preset.promptHint, '文字颜色：' + f.fontTextColor + '；字号基准：' + f.fontScalePercent + '%。',
    marketRecipes.find((r) => r.id === id)!.name + '的所有标题、卖点、参数必须继承本规范。若其他提示词与字体规范冲突，以本字体规范为准；所有文字必须清晰、可读、无乱码。',
  ].join('\n') : ''
  const bindings = spec.screenPrefix && f[spec.screenPrefix + 'BindingInstruction']
  const textOnlyVariants = id === 'sku' && ['image', 'variant_comparison'].includes(f.skuStage)
    ? f.skuVariants.flatMap((v: Fields, i: number) => v.assetIds.length && !plannerRefs.includes(v.assetIds[0]) ? ['第' + (i + 1) + '款「' + v.name + '」'] : [])
    : []
  const common = ['【用户输入信息】', ...info, detail && '【用户输入结束】', languageRule(language), font, bindings,
    id === 'sku' && '输入图片顺序：' + order.join('、'),
    textOnlyVariants.length && '本次只按文字策划的款式：' + textOnlyVariants.join('、') + '。不得描述未见的图片细节。各款出图时会单独接入自己的图片。',
    id === 'sku' && '未提供对应变体图时，只按卡片文字说明差异，不推测未见细节或挪用其他款图片。',
  ].filter(Boolean).join('\n')
  const layout = extreme
    ? '仅输出 ' + n + ' 段，编号从1连续到' + n + '。每段以【第 N 屏 · 名称】开始。以下四层各起一行，以中文冒号分隔：文案层、字体层、场景层、内容层。文案层仅逐行列出最终可见文字，无字写「本屏无文字」。不要重复输出文案清单、解释或总结。'
    : '本次任务以以下格式为准，严格按顺序输出 ' + n + ' 段，每段以【第 N 屏 · 名称】开始，依次包含文案层：主标题、副标题、标签、补充文案（或本屏无文字），字体层：，场景层：，内容层：，VISIBLE_TEXT_OVERLAY。不要解释。'
  const garment = isGarmentApp(id)
  const briefData = [id === 'sku' ? '' : '输入图片顺序：' + order.join('、'), '本次张数：' + n, common].join('\n')
  // Keep the original brief after the draft and editorial rules, without a second poster template.
  const planning = detail ? [template, briefData] : [template, briefData, layout]
  if (!detail && plans(id, f)) {
    const roles = plannerRefs.map(key => referenceRole(f, key, id))
    const direction = artworkDirection(id, f, roles, 'plan')
    if (direction) planning.push(direction)
  }
  if (specified(spec, f)) planning.push('用户已指定逐张文案，仅按各屏原文安排留白，不得改写、调换或补写。', ...f.specifiedCopies.slice(0, n).map((copy: string, i: number) => '第' + (i + 1) + '屏原文：' + copy))
  if (id === 'sku') planning.push('首屏为母版，随后严格按照变体卡片的顺序逐一生成。不得混用不同变体的参考图、规格和文字。')
  if (id === 'buyer_show' && !f.styleInput?.trim()) planning.push('商品名只用于识别实物，所有屏的文案层写「本屏无文字」。保留商品原生标识。')
  if (!detail && plans(id, f)) planning.push('每段可独立生图。逐段写明主体、视角、位置、背景、光线与排版。禁止只写同上或沿用上屏。文案层只列本屏可见文字，每行一条。没有文字时明确写本屏无文字。')
  if (!garment && plans(id, f)) planning.push('图号只用于策划判断，输出时使用素材用途描述，避免重排后用错图片。')
  if (garment) {
    if (id === 'garment_visual') {
      if (!productOnlyShot(f, 0)) planning.push('首图清楚展示模特脸部与上身穿搭。')
      planning.push('人物出镜时每张完整描述同一套穿搭，按本屏要求改变动作与场景。未提供画面文案时，所有屏的文案层都写「本屏无文字」，禁止自拟商品名。')
    } else {
      if (f.useSizeTable) planning.push('尺码表所在屏的文案层须逐行完整写出用户提供的表头和数据，保持行列顺序。')
      planning.push('逐屏单独确定主标题，不要把商品名重复放到所有屏。文案层按主标题、副标题、标签、补充文案逐行列出原文，每条标签独立一行。场景层和内容层只描述画面及排版，不要重复文案。细节特写只拍指定部位，不露出人脸。')
    }
  }
  // The planner decides which product facts and copy belong on each screen.
  const render = [font,
    extreme && '把本屏作为一张独立详情图排版，主图和局部取自同一商品，特写与标注逐一对应。遵循本屏的景别、图文比例、留白、字体与色彩，不绘制设计说明、图号、色值或字段名。人物出现时保持身份一致，穿戴商品的颜色与形态服从产品图。',
    !detail && fields.视觉需求 && '视觉需求：' + fields.视觉需求].filter(Boolean).join('\n')
  return { common, render, planning: planning.join('\n'), direct: directArtwork(id, f, template), briefData }
}

function marketArgs(id: string, keys: string[]) {
  const roles = keys.map((key) => key.startsWith('variant') ? 'variant' : key.split('_')[0])
  return { market_app: id, ...(isGarmentApp(id) ? garmentArgs(id, roles) : { market_refs: roles }) }
}

export function compileMarket(spec: MarketFormSpec, fields: Fields, assets: Assets, stage = 'image', phase?: 'first' | FlowValue) {
  const id = spec.id
  const n = imageCount(id, fields, assets)
  const placements = selectedPlacements(spec, fields)
  const f: Fields = { ...fields, imageCount: n, imageSize: fields.resolution, featureGroup: lines(fields.featureGroupText) }
  if (!supportsLettering(id, f) || !letteringStyle(f.detailLettering)) delete f.detailLettering
  // Keep draft values when switching modes, but never submit an inactive
  // copy source or let a hidden field count as a verified product fact.
  if (spec.copyModeField) {
    if (f.extremeDetailMode !== 'manual') {
      delete f.featureGroupText
      f.featureGroup = []
    }
    if (specified(spec, f)) {
      f.outputLanguage = ''
      delete f.mainTitle
      delete f.productFacts
      f.specifiedCopies = id === 'clone_detail' ? f.specifiedCopies?.slice(0, n) : shotCopies(fields, n)
    } else delete f.specifiedCopies
    if (f.extremeDetailMode === 'manual') delete f.productFacts
  }
  const tryOn = outfitPreset(spec, f)
  const posterLayout = id === 'product_poster' && f.posterStyle === 'fashion'
  const pose = posePreset(spec, f)
  const background = backgroundPreset(spec, f)
  const compare = outfitComparison(spec, f)
  if (tryOn) Object.assign(f, spec.presetArt?.outfit.values, { editPreset: 'outfit' })
  if (!pose) delete f.poseFraming
  if (!compare) delete f.outfitMode
  if (!tryOn || f.outfitFraming === 'original' || f.outfitScene === 'auto') delete f.outfitScene
  const splitOutfit = tryOn && !compare && assets.aux?.length === 2
  if (splitOutfit) Object.assign(f, outfitRanges(f, assets.aux))
  else {
    delete f.outfitTopKeep
    delete f.outfitBottomKeep
  }
  const first = phase === 'first'
  const rest = phase && phase !== 'first' ? phase : undefined
  const lookbook = isLookbook(spec, f)
  const wig = spec.renderer === 'wig' && !lookbook
  if (lookbook) {
    f.looks = activeLooks(f.looks, spec.renderer === 'wig')
    if (spec.renderer === 'wig') {
      for (const field of spec.fields) {
        if (field.n !== 'seriesMode' && field.n !== 'looks') delete f[field.n]
      }
    }
  } else if (wig) {
    delete f.looks
    delete f.seriesMode
    trimWigDrafts(f)
  }
  if (phase && (stage !== 'image' || n < 2 || (!wig && (!spec.shotEditor || !f.confirmed)))) throw new Error('需要先确认整套策划')
  if (first || n < 2) f.autoStitchLongImage = false
  const prefix = spec.screenPrefix
  const bindings: Record<string, FlowValue[]> = {}
  const inputs: Recipe['inputs'] = []
  const role = (zone: string, values: FlowValue[] = []) => {
    // Number people across library entries that may contain multiple views.
    const personOf = modelZone(zone) ? people(values).flatMap((p, j) => p.map(() => j)) : []
    return values.map((v, i) => {
      const key = zone + '_' + (i + 1)
      const purpose = referenceRole(f, key, id)
      const label = zone.startsWith('variant') ? '变体图 ' + (Number(zone.slice(7)) + 1)
        : zone === 'reference' && posterLayout ? posterReferenceLabel(i)
        : purpose === 'wordmark' || purpose === 'typography' ? purposesFor(id)[purpose] + '参考 ' + (i + 1)
          : modelZone(zone) && v.talent_id && v.label ? v.label
            : wig && zone.startsWith('wig') ? inputLabel(spec, f, zone)
              : inputLabel(spec, f, zone) + ((modelZone(zone) ? personOf[i] : i) + 1)
      const number = lookbook ? lookInputNumber(f.looks, zone) : ''
      inputs.push({ key, kind: 'image', label: number ? number + ' · ' + label : label })
      bindings[key] = [v]
      return key
    })
  }
  const renderer = rendererFor(spec, f)
  const story = spec.renderer === 'story'
  const sequence = renderer.independent?.sequence
  if (sequence) f[sequence] = f[sequence].slice(0, n)
  const active = (zone: string) => !story || f.frames.some((frame: Fields, i: number) =>
    storyRoles.some(({ key }) => frameZone(frame, i, key) === zone))
  const zones = Object.fromEntries(slots(spec, f).filter(s => active(s.zone)).map((s) => [s.zone, role(s.zone, assets[s.zone])]))
  const { primary = [], model = [], aux = [] } = zones
  // A per-shot binding selects one person with all their library views.
  const persons = people(assets.model)
  const personKeys: string[][] = []
  for (let k = 0, j = 0; j < persons.length; k += persons[j].length, j++) personKeys.push(model.slice(k, k + persons[j].length))
  const reference = role('reference', spec.styleReferences ? assets.reference : [])
  if (rest) {
    inputs.push({ key: 'anchor_1', kind: 'image', label: '已确认首图' })
    bindings.anchor_1 = [rest]
  }
  const argsFor = (keys: string[]) => ({
    ...marketArgs(id, keys),
    ...(spec.shotEditor ? { market_refs: keys.map(key => referenceRole(f, key, id)) } : {}),
  })
  f.assetRoles = { primary, model, auxiliary: aux, reference }
  if (lookbook) for (const [zone, keys] of Object.entries(zones)) {
    if (!['model', 'primary', 'aux'].includes(zone) && keys.length) f.assetRoles[zone] = keys
  }
  if (wig) for (const [zone, keys] of Object.entries(zones)) {
    if (zone.startsWith('wig') && keys.length) f.assetRoles[zone] = keys
  }
  if (story) for (const [zone, keys] of Object.entries(zones)) {
    if (/\d$/.test(zone)) f.assetRoles[zone] = keys
  }
  if (id === 'garment_visual') {
    f.garmentVisualModelRefCount = model.length
    f.garmentVisualClothingRefCount = primary.length
  }
  f.referenceImages = reference.map((key) => bindings[key][0].url)
  if (id === 'sku') {
    f.generationMode = f.skuBaseMode
    f.skuName = f.productName = f.skuProductName
    f.skuSpecifications = lines(f.skuSpecs)
    f.skuMasterAssetIds = aux
    f.fixedContent = f.skuFixedContent
    f.skuVariants = f.skuVariants.map((v: Fields, i: number) => ({ ...v, assetIds: role('variant' + i, assets[v.id]) }))
  }
  if (spec.stageField) f[spec.stageField] = stage
  if (spec.placements) {
    f.sellingPoints = f.subTitle
    if (!placements.length) delete f.placements
  }
  if (id === 'buyer_show') f.mainTitle = ''
  if (spec.renderer === 'editor') f.action = f.singleBatchAction = editAction(f)
  if (renderer.directPrompt) f.singleBatchCount = n
  else f.prompt = ''
  // Keep specimen images in the brief and history but never in the renderer.
  const renderRefs = reference.filter(key => referenceRole(f, key, id) !== 'typography')
  const rules = Array.from({ length: n }, (_, i) => {
    const binding = prefix && f[prefix + 'BindingEnabled'] && f[prefix + 'SlotBindings'][i]
    const product = binding?.primary || 0
    const productOnly = Boolean(spec.shotEditor && productOnlyShot(f, i))
    const person = productOnly ? -1 : binding?.model || 0
    return {
      products: product ? [primary[product - 1]] : primary,
      models: person < 0 ? [] : person ? personKeys[person - 1] ?? [] : model,
      productOnly,
      excludePeople: person < 0,
      styleRefs: productOnly ? [] : person < 0 ? renderRefs.filter(key => referenceRole(f, key, id) !== 'pose') : renderRefs,
      note: product || person ? '第' + (i + 1) + '张：' + (product ? '优先使用产品图' + product : '沿用产品') + (person < 0 ? '，本张不要使用模特图，不出现人物' : person ? '，只允许' + (persons[person - 1]?.[0]?.talent_id ? personLabel(persons[person - 1], person - 1) : inputLabel(spec, f, 'model') + person) : '') : '',
    }
  })
  if (prefix && !f[prefix + 'BindingEnabled']) delete f[prefix + 'BindingInstruction']
  if (prefix && f[prefix + 'BindingEnabled']) {
    f[prefix + 'BindingInstruction'] = ['【详情素材绑定】', '用户对部分详情位做了手动素材绑定。你在规划逐张详情提示词时，必须严格遵守以下约束：',
      ...rules.map((r) => r.note).filter(Boolean), '执行规则：',
      '1. 产品图决定这一张详情图展示哪个产品颜色/款式/型号/组合，不可擅自换成别的上传产品图。',
      '2. 模特图只用于锁定人物身份、脸部和人物气质，不得改变产品颜色、款式、结构和组合。',
      '3. 若某张写了“不要使用模特图”，该张提示词中不要主动安排人物出镜。',
      '4. 未出现在以上列表中的详情图，继续按默认参考图逻辑规划。'].join('\n')
  }
  // Build the planner's legend from the actual connections. At the vision
  // limit keep one product view and the master, then prioritize distinct SKUs.
  const variants = inputs.filter(a => a.key.startsWith('variant')).map(a => a.key)
  const skuPhotos = skuPlanningSelection(variants, aux.length > 0)
  const plannerRefs = id !== 'sku' ? [...primary, ...model, ...aux, ...reference]
    : stage === 'master_analysis' ? aux : stage === 'product_analysis' ? primary
      : [...primary.slice(0, skuPhotos.primaryCount), ...aux, ...skuPhotos.visible]
  // Resolve the frame once for the briefing, canvas and all render paths.
  // Keep the original auto selection in metadata so a new reference can reflow it.
  const frame = f.aspectRatio === 'auto' && !f.detailUseProductRatio ? detailReferenceFrame(spec, f, assets) : undefined
  const defaultRatio = frame?.ratio ?? f.aspectRatio
  const { common, render, planning, direct, briefData } = renderer.independent
    ? { common: '', render: '', planning: '', direct: '' }
    : brief(spec, f, n, plannerRefs, Object.fromEntries(inputs.map((input) => [input.key, input.label ?? ''])))
  const nodes: RecipeNode[] = []
  const analyze = stage !== 'image'
  const plan = plans(id, f) && !f.confirmed
  const analysisQuestions: Record<string, string> = {
    analysis: '请逐行输出 产品名称、视觉风格、核心卖点、节日主题、价格标签、促销活动、其他元素，每行字段名：值。缺失价格和活动填空，不虚构。',
    selling_point: '只输出可证实的核心卖点，每行一条。',
    product_analysis: '分析产品，逐行输出 产品名称、母版文案、规格参数，每行字段名：值。',
    master_analysis: '归纳母版必须保留的排版、Logo、底框、固定文字，只输出固定内容。',
    variant_comparison: '比较不同规格的外观和文案差异，只输出变体建议。',
  }
  if (plan || analyze) {
    const refs = plannerRefs
    const photos = [...links(refs.slice(0, 1), 'image'), ...links(refs.slice(1))]
    const detail = id === 'product_detail' && (stage === 'image' || stage === 'review')
    const controls = spec.shotEditor ? (detail ? detailStyle(f) : shotBrief(f)) + rules.map((_, i) => {
      const shot = shotAt(f, i)
      const ratio = detail && shot?.ratio === 'auto' ? '跟随商品原图比例' : shot?.ratio
      return shot?.kind || ratio ? '\n第' + (i + 1) + '屏优先要求：' + [shot?.kind, ratio, shot?.kind === '白底主图' && '本屏无文字'].filter(Boolean).join('，') : ''
    }).join('') : ''
    const instructions = detail ? [
      '默认画幅：' + (defaultRatio === 'auto' ? '跟随商品原图比例' : defaultRatio), controls,
      referenceBrief(refs.map(key => referenceRole(f, key, id)), false, !f.fontPresetEnabled),
      letteringBrief(f),
      renderRefs.length < reference.length && '字体参考仅用于分析。提取文字的笔画粗细对比、字面宽窄、字距与中外文大小关系。将可用特征写进每个有字画面的字体层，落到本屏的字号比例、颜色和对齐位置。另做构图和文案，不沿用原稿的版面、背景、标题或品牌。用户指定的字体与原文优先。生图时看不到字体参考，不用图号代替描述。',
      renderRefs.some(key => referenceRole(f, key, id) === 'wordmark') && '品牌标识是用户提供的字标或图形原稿，只用于核对品牌。保持原字形和比例，不以相似字体重排。将品牌标识和可编辑的标题分开处理。仅在指定位置使用，不必每屏重复，不从标识图推断商品事实。',
    ].filter(Boolean).join('\n') : controls
    if (detail) {
      const args = { model: f.llmModelId, task: 'custom', ...argsFor(refs), screen_count: n }
      const brief = [briefData, instructions].join('\n')
      nodes.push({
        ref: 'research', name: '商品与需求分析', tool: 'analyze_image', dx: 0, dy: 0,
        args: { ...args, market_stage: 'detail_research', question: [brief, productAnalysis].join('\n') },
        links: photos,
      }, {
        ref: 'direction', name: '美术指导与分镜', tool: 'analyze_image', dx: 820, dy: 0,
        args: { ...args, market_stage: 'detail_direction', question: ['【商品分析摘要】\n{1}\n【摘要结束】', editorialDirection, brief, detailCopyCheck].join('\n') },
        links: [...photos, { port: 'prompt_in', from: 'op:research' }],
      })
    }
    nodes.push({ ref: 'plan', name: detail ? '审稿与逐屏定稿' : analyze && stage !== 'review' ? '智能分析' : '逐屏策划', tool: 'analyze_image', dx: nodes.length * 820, dy: 0,
      args: { model: f.llmModelId, task: 'custom', question: analysisQuestions[stage] ? common + '\n' + analysisQuestions[stage]
        : [detail && '【待审设计草案】\n{1}\n【草案结束】', planning, instructions].filter(Boolean).join('\n'),
        ...argsFor(refs),
        ...(detail ? { detail_review: true, detail_shots: rules.map((_, i) => shotAt(f, i)?.kind || '') } : {}),
        ...(spec.shotEditor && !specified(spec, f) ? { verified_facts: [f.mainTitle, f.subTitle, f.ingredients, f.activity,
          f.productName, f.productFacts, f.featureGroupText,
          f.priceTag, f.promotion,
          ...(f.useSizeTable ? f[sizeKey(f) + 'Rows'].flat() : [])].filter(Boolean).join('\n') } : {}),
        market_stage: stage, screen_count: n, product_title: f.mainTitle || f.skuProductName || f.productName || '' },
      links: detail ? [...photos, { port: 'prompt_in', from: 'op:direction' }] : photos })
  }
  const renderX = nodes.length * 820
  const finals: string[] = []
  if (!analyze) for (let i = 0; i < n; i++) {
    if (first && i > 0 || rest && i === 0) continue
    const ref = 'screen' + (i + 1)
    finals.push('node:' + ref)
    if (renderer.independent) {
      const { name, links, args } = renderer.independent.frame({ spec, f, zones, i, rest: !!rest })
      const parent = links.find(link => link.from.startsWith('op:screen'))?.from.slice(3)
      const dx = parent ? (nodes.find(node => node.ref === parent)?.dx ?? 0) + 820 : 0
      nodes.push({ ref, name, tool: renderer.tool, dx, dy: (wig && i ? i - 1 : i) * 690, links, args })
      continue
    }
    const rule = rules[i]
    const edit = renderer.tool === 'edit_image'
    const action = editAction(f)
    const requirements: Record<string, string> = {
      replace_clothing: '仅替换图1人物所穿的对应服装。保持图1人物的脸、发型、体型、动作、场景、光影和未指定的衣物。按衣物参考还原版型、领口、材质、长度和图案，衣褶随原动作自然变化。',
      replace_product: '在图1原位置完整换品。保留原构图、版面文字、背景、演示动作、前后景与遮挡关系。各处旧商品及其特写、包装标识、倒影均替换为新商品。按真实尺寸调整握法、接触阴影和透视，不把图1的旧商品外观与新款混合，不改成独立静物照。',
      translate: '将图片所有可见文案翻译为' + f.singleBatchTargetLanguage + '，保持原有排版、商标和图片。',
      ratio: '重构为 ' + f.aspectRatio + ' 比例，保持主体完整，合理扩展背景。',
    }
    const user = f.singlePromptMode === 'grouped' ? f.singleGroupedPrompts[i] : f.prompt
    let prompt = plan ? '{1}\n【本次生成要求】\n' + render + '\n只渲染第' + (i + 1) + '屏。' : direct
    let refs = [...rule.products, ...rule.models, ...rule.styleRefs]
    const connections: RecipeLink[] = []
    if (plan) connections.push({ port: 'prompt_in', from: 'op:plan' })
    if (renderer.directPrompt) {
      prompt = action === 'custom' ? user : requirements[action]
      if (!edit && f.visualStyle) prompt += '\n视觉风格：' + f.visualStyle
      if (edit) {
        connections.push(...links([primary[batch(f) ? i : 0]], 'image'))
        refs = compare || (batch(f) && f.singleBatchPairedMode && aux.length) ? [aux[i]] : aux
        if (pose) prompt = poseInstruction(spec, f, bindings[refs[0]]?.[0])
        if (background) prompt = backgroundPrompt(spec, f, !!refs.length)
        if (batch(f) && f.singleBatchExtraPrompt) prompt += '\n' + f.singleBatchExtraPrompt
      }
    }
    if (id === 'clone_detail') refs = [aux[i], ...primary]
    let layout = posterLayout ? 'reference' : ''
    if (id === 'sku') {
      const variant = f.skuVariants[i - 1]
      refs = variant?.assetIds.length ? variant.assetIds : primary
      if (aux.length && (!i || f.skuKeepLayout)) {
        layout = 'aux'
        refs = [...aux, ...refs]
      } else if (i && f.skuKeepLayout) {
        layout = 'anchor'
        connections.push({ port: 'refs', from: 'op:screen1' })
      }
      prompt += i ? '\n本张商品规格：' + variant.name + (f.skuKeepLayout ? '。继承母版版式。' : '。允许重新排版。') : '\n制作母版。'
      if (i && !variant.assetIds.length) prompt += '\n只在原款基础上改变本张规格指定的属性，其余外观保持不变。'
      if (f.skuFixedContent) prompt += '\n固定内容：' + f.skuFixedContent
    }
    if (id === 'buyer_show' && f.buyerShowMode === 'consistent' && i) {
      connections.push({ port: 'refs', from: 'op:screen1' })
      prompt += '\n第一张为本组首图，保持同一人物身份和场景，改变视角与动作。'
    }
    const placement = placements[i]
    if (placement) {
      prompt += '\n【单张投放要求】' + placement.label + '，画幅 ' + placement.ratio + '。' + placement.layout +
        '\n只交付一张独立成品。用途名称、比例和排版指令不得出现在画面中。仅排版用户提供的文案，未提供的价格和活动信息直接省略。'
    } else if (!plan && !renderer.directPrompt && id !== 'clone_detail' && !f.confirmed && n > 1) {
      prompt += '\n生成第 ' + (i + 1) + ' 张独立成品，不拼图。'
      if (posterLayout) prompt += '沿用同一底稿的位置与构图，只微调光影与质感。'
      else if (id === 'buyer_show') {
        prompt += '将商品的实际使用过程按先后分为' + n + '个可拍瞬间，仅拍第' + (i + 1) + '个瞬间，动作与取景符合用户要求。'
      } else if (id === 'promo_banner' || (id === 'product_poster' && f.posterStyle !== 'lookbook')) {
        prompt += '在用户限定的构图与风格内，根据实物特点构想' + n + '种有不同视觉焦点的单幅方案，按取景范围从宽到紧排序，只画第' + (i + 1) + '种，不画编号。'
      }
    }
    if (f.confirmed) prompt = f.confirmed[i].visual + '\n' + render
    const shot = spec.shotEditor ? shotAt(f, i) : undefined
    const lockedCopy = f.confirmed ? f.confirmed[i].copy : specified(spec, f) ? f.specifiedCopies[i] : undefined
    const allowTitle = lockedCopy === undefined || (!!lockedCopy?.trim() && !noVisibleCopy.test(lockedCopy.trim()))
    if (id === 'product_detail') {
      prompt += '\n' + detailShotBrief(f, i, !!f.confirmed, refs.map(key => referenceRole(f, key, id)), allowTitle)
      const ratio = shot?.ratio || defaultRatio
      if (ratio !== 'auto') prompt += '\n本张最终画幅：' + ratio
    } else {
      if (spec.shotEditor) prompt += '\n' + shotBrief(f, i, isGarmentApp(id))
      if (!rule.productOnly) {
        const standalone = !plan && !f.confirmed
        const roles = rule.styleRefs.map(key => referenceRole(f, key, id))
        const direction = artworkDirection(id, f, roles, standalone ? 'direct' : 'render', standalone ? !!f.mainTitle?.trim() : allowTitle)
        // Keep copy locks last and the planner placeholder first.
        if (direction) prompt = standalone ? direction + '\n' + prompt : prompt + '\n' + direction
      }
    }
    if (rule.excludePeople) prompt += '\n本屏不出现人物，不继承其他屏中的模特。'
    const skuCopy = id === 'sku' ? (i ? [f.skuVariants[i - 1].name, f.skuVariants[i - 1].copy].filter(Boolean).join('\n')
      : f.skuCopy?.trim() || [f.skuProductName, f.skuSpecs].filter(Boolean).join('\n')) : ''
    if (f.confirmed && f.layerCopy && shot?.kind !== '白底主图') {
      prompt += '\n画面上方预留干净的排版区域。仅生成无字底图。\n【用户最终确认文案｜最高优先级】\n本屏无文字'
    } else if (shot?.kind === '白底主图') {
      prompt = (plan ? '{1}\n【本次生成要求】\n' : '') + '【白底主图】\n' + shotBrief(f, i) +
        '\n【用户最终确认文案｜最高优先级】\n本屏无文字'
    } else if (plan && id === 'buyer_show' && !f.styleInput?.trim()) {
      prompt += '\n【用户最终确认文案｜最高优先级】\n本屏无文字'
    } else if (specified(spec, f) || f.confirmed || skuCopy) {
      const copy = lockedCopy ?? skuCopy
      prompt += '\n【用户最终确认文案｜最高优先级】\n' + copy + '\n完整文案清单：' + templates.review
    }
    const roles = isGarmentApp(id) ? garmentScreenRoles(i + 1, refs.map((key) => key.split('_')[0])) : undefined
    const imageLinks = links(refs.filter(Boolean))
    if (!rule.excludePeople && (rest || roles?.includes('anchor'))) imageLinks.push({ port: 'refs', from: rest ? 'in:anchor_1' : 'op:screen1' })
    const nodeLinks = [...connections, ...imageLinks]
    const sources = nodeLinks.filter((link) => link.port === 'image' || link.port === 'refs')
      .map((link) => link.from === 'op:screen1' ? 'anchor' : link.from.slice(3))
    const name = compare ? '试穿 · 第 ' + (i + 1) + ' 套' : id === 'sku' ? (i ? f.skuVariants[i - 1].name : '母版') : '第 ' + (i + 1) + ' 张'
    nodes.push({ ref, name: placement?.label || name,
      tool: renderer.tool, dx: renderX + (nodeLinks.some((c) => c.from === 'op:screen1') ? 820 : 0), dy: i * 690,
      links: nodeLinks,
      args: { model: f.modelId, aspect_ratio: placement?.ratio || shot?.ratio || defaultRatio, resolution: f.resolution, count: 1,
        ...(edit ? { mode: 'edit', raw: true, instruction: prompt } : { prompt, raw: true }),
        ...argsFor(sources),
        ...(layout ? { market_layout: layout } : {}),
        ...(rule.excludePeople ? { market_shot: rule.productOnly ? 'product_only' : 'no_model' } : {}),
        ...(pose && refs.length ? { market_refs: ['primary', 'pose', ...refs.slice(1).map(() => 'aux')] } : {}),
        ...(background && refs.length ? { market_refs: ['primary', ...refs.map(() => 'scene')] } : {}),
        ...(edit && replacement(f) ? { market_refs: ['primary', ...refs.map(() => action === 'replace_product' ? 'product' : 'clothing')] } : {}),
        ...(tryOn ? { market_framing: f.outfitFraming } : {}),
        ...(tryOn && f.outfitScene ? { market_scene: f.outfitScene } : {}),
        ...(splitOutfit ? { market_top_keep: f.outfitTopKeep, market_bottom_keep: f.outfitBottomKeep } : {}),
        ...(placement ? { market_placement: placement.id } : {}),
        ...(f.confirmed && f.layerCopy && shot?.kind !== '白底主图' ? { design_copy: f.confirmed[i].copy } : {}),
        ...(plan || f.confirmed ? { market_screen: i + 1 } : {}) } })
  }
  if (isDetail(id) && f.autoStitchLongImage && !analyze) {
    nodes.push({ ref: 'long', name: '拼接长图', tool: 'stitch_images', args: { direction: 'vertical', width: 1080 },
      dx: Math.max(...nodes.map((node) => node.dx)) + 820, dy: 0, links: [...(rest ? ['in:anchor_1'] : []), ...finals].map((key) => ({ port: 'images', from: key.replace('node:', 'op:') })) })
    finals.push('node:long')
  }
  const base = marketRecipes.find((r) => r.id === id)!
  const recipe: Recipe = { ...base, marketForm: false, inputs, nodes }
  const graph = compileRecipe(recipe, { outputs: { final: analyze ? 'node:plan' : finals.join(',') } })
  const editor = spec.renderer === 'editor' ? editorKey(f) : ''
  const title = editor && editor !== 'custom' ? editorRoute(editor)?.title : undefined
  const request: CreateFlowRun = { app_id: 'market:' + id, title: compare ? '搭配试穿 · ' + n + ' 套' : title || base.name, graph, bindings,
    meta: { workflow: id, stage, ...(editor ? { editor } : {}), ...(phase ? { phase: first ? 'first' : 'rest' } : {}), input: f, modelId: f.modelId, llmModelId: f.llmModelId } }
  if (first && fields.autoStitchLongImage) request.meta!.stitchAfterProof = true
  return { recipe, request }
}

// Validate the compiled inputs, including upstream results. A multi-shot
// batch can legitimately reuse an asset across different shots.
export function checkMarketInputs(request: CreateFlowRun, maxRefs?: number): MarketIssue | undefined {
  for (const node of request.graph.nodes) {
    if (node.tool === 'stitch_images') continue
    const inputs = node.inputs.filter((v) => v.arg === 'image' || v.arg === 'reference_images')
    if (maxRefs && node.tool !== 'analyze_image' && inputs.length > maxRefs) {
      return { field: 'modelId', message: node.name + '需要 ' + inputs.length + ' 张参考图，当前模型最多支持 ' + maxRefs + ' 张' }
    }
    const seen = new Set<string>()
    for (const input of inputs) {
      if (!input.from.startsWith('slot:')) continue
      const key = input.from.slice(5)
      const url = request.bindings[key]?.[0]?.url
      if (!url) continue
      if (seen.has(url)) return { field: key.split('_')[0], message: node.name + '重复使用了同一张图片，请检查素材' }
      seen.add(url)
    }
  }
}
