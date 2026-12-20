import { isLookbook, lookCount } from './lookbook'
import { rendererFor, type RendererName } from './marketRenderers'
import { storyLabel } from './storyFrames'
import catalog from './capeApps.json'
import type { Recipe, TemplateCategory } from './recipes'
import type { FlowValue } from '@/api/flows'

export type Assets = Record<string, FlowValue[]>
export type Fields = Record<string, any>
export type Placement = { id: string; label: string; ratio: string; layout: string }
export interface MarketFormSpec {
  id: string
  renderer?: RendererName
  stageField?: string
  copyModeField?: string
  autoLanguageFrom?: string
  styleReferences?: boolean
  screenPrefix?: string
  screenTypes?: { label: string; max?: number; limitMessage?: string; kind?: string }[]
  planning?: true | { field: string; equals: string }
  placements?: Placement[]
  shotEditor?: boolean
  stitchControl?: { widget: 'toggle'; label: string }
  quickSetup?: { label: string; values: Fields }
  editPresets?: Record<string, string>
  presetArt?: Record<string, { title: string; values?: Fields }>
  group: string
  title: string
  assets: { zone: string; label?: string; max: number; required: boolean }[]
  imageEdit?: {
    recompose?: boolean
    preferredModel?: 'nano-banana-3'
    mode: 'edit' | 'remove_object' | 'upscale' | 'remove_bg'
    resolution: '2K' | '4K'
    instruction: string
    guide: [string, string, string, string]
  }
  fields: {
    n: string; t: string; d: unknown; angles?: string[]; o?: string[]; labels?: Record<string, string>; guidance?: Record<string, string>; hints?: Record<string, string>
    verifyInstruction?: boolean; validateOption?: true | string
    required?: boolean; differentFrom?: string; literal?: boolean; format?: 'hex'
    widget: string; referenceLabel?: string; columns?: number; label?: string; placeholder?: string; rows?: number
  }[]
  ratios: string[]
  counts: number[] | '=原图数' | '=参考图数' | '=变体数+1'
  defaultCount?: number
  controls: { key: 'aspectRatio' | 'resolution' | 'imageCount' | 'visualStyle'; label: string; type: 'ratio' | 'tiles' | 'count' | 'select'; primary?: string[]; labels?: Record<string, string>; display?: import('@/components/ui/PropertyChoice').ChoiceDisplay; span?: 'half' | 'full' }[]
}
const modules = import.meta.glob<MarketFormSpec>('../schemas/apps/*.json', { eager: true, import: 'default' })
const schemas = catalog.map(({ id }) => {
  const spec = modules['../schemas/apps/' + id + '.json']
  if (spec?.id !== id) throw new Error('应用配置缺失 ' + id)
  return spec
})
export const formSpecs = new Map(schemas.map((s) => [s.id, s]))
export const platforms = { taobao: '淘宝', pdd: '拼多多', jd: '京东', shop: '独立站', amazon: '亚马逊', xiaohongshu: '小红书', douyin: '抖音' }
export const styles = { minimalist: '极简高级', tech: '科技未来', nature: '自然有机', luxury: '轻奢质感', industrial: '工业硬朗', custom: '自定义' }
export const isDetail = (id: string) => !!formSpecs.get(id)?.stitchControl
export function plans(id: string, f: Fields) {
  const spec = formSpecs.get(id)
  const rule = spec?.planning
  return !!spec?.shotEditor || rule === true || (!!rule && f[rule.field] === rule.equals)
}

// The edit-capable catalogue entry, distinct from the text-to-image variant.
export const bananaEditModel = 'wavespeed-image-nano-banana-3'

export function defaults(spec: MarketFormSpec): Fields {
  return {
    ...Object.fromEntries(spec.fields.map((x) => [x.n, structuredClone(x.d)])),
    prompt: '', singlePromptMode: 'unified', singleGroupedPrompts: Array(14).fill(''), specifiedCopies: Array(14).fill(''),
    fontPresetId: 'modern_common_black', fontTextColor: '#222222', fontScalePercent: 100,
    aspectRatio: spec.ratios[0], resolution: spec.imageEdit?.resolution ?? '2K', imageCount: Array.isArray(spec.counts) ? spec.defaultCount ?? spec.counts[0] : 1,
    autoStitchLongImage: false, modelId: spec.imageEdit?.preferredModel === 'nano-banana-3' ? bananaEditModel : '', llmModelId: '', targetPlatform: 'taobao',
    topGarmentSizeTableHeaders: ['尺码', '衣长', '胸围', '肩宽', '袖长'],
    pantsGarmentSizeTableHeaders: ['尺码', '裤长', '腰围', '臀围', '脚口'],
    topGarmentSizeTableRows: [['', '', '', '', '']], pantsGarmentSizeTableRows: [['', '', '', '', '']],
  }
}

export function selectedPlacements(spec: MarketFormSpec, f: Fields): Placement[] {
  const items = spec.placements
  if (!items || f.multiPlacement !== true || !Array.isArray(f.placements)) return []
  return f.placements.flatMap((id: string) => items.find(item => item.id === id) ?? [])
}

export const batch = (f: Fields) => f.singleEditSubMode === 'batch'
export const editAction = (f: Fields) => batch(f) ? f.action : 'custom'
export const replacement = (f: Fields) => ['replace_product', 'replace_clothing'].includes(editAction(f))
const legacyOutfit = new Set([
  '原图只提供人物身份、身材和姿态。第一张辅助图为上装，如有第二张辅助图则仅取下装。忽略服装图上的人物与背景。保留衣物剪裁、颜色与细节，按原人物身材自然穿着。',
  '原图只提供人物身份、身材和姿态。一张服装参考图时还原整套穿搭或图中单品，未指定的衣物沿用原图。两张时仅取第一张的上装和第二张的下装。忽略服装图上的人物和背景。保留剪裁、颜色、纹理和印花，按原人物身材自然穿着。',
])
const oldPose = '锁定同一人物身份、五官、发型和服装结构，保持场景与光线，仅将姿势改为自然侧身行走。'
const oldGalleryPose = '仅参考辅助图中的身体姿势和朝向。保留原图人物的身份、五官、发型、服装、背景和光线，忽略参考图中的材质与颜色。'

export function posePreset(spec: MarketFormSpec, f: Fields) {
  return spec.renderer === 'editor' && selectedEditPreset(spec, f) === 'pose' &&
    f.singlePromptMode !== 'grouped' && editAction(f) === 'custom'
}

export function backgroundPreset(spec: MarketFormSpec, f: Fields) {
  return spec.renderer === 'editor' && selectedEditPreset(spec, f) === 'background' &&
    f.singlePromptMode !== 'grouped' && editAction(f) === 'custom'
}

export function backgroundPrompt(spec: MarketFormSpec, f: Fields, hasScene: boolean) {
  const studio = spec.editPresets![spec.presetArt!.background.title]
  const scene = '仅用第一张辅助图的环境替换背景。保持原图主体的身份、轮廓、位置、材质、颜色与细节，按新环境匹配透视、光向、边缘反射和接触阴影。不要引入背景图中的人、商品或文字。'
  return [studio, scene].includes(f.prompt) ? hasScene ? scene : studio : f.prompt
}

// Keep the editable default and the submitted prompt in sync when a pose is added or removed.
export function posePrompt(spec: MarketFormSpec, f: Fields, hasPose: boolean) {
  const current = spec.editPresets![spec.presetArt!.pose.title]
  if (![oldPose, oldGalleryPose, current].includes(f.prompt)) return f.prompt
  return hasPose ? current : oldPose
}

export function poseInstruction(spec: MarketFormSpec, f: Fields, reference?: FlowValue) {
  const prompt = posePrompt(spec, f, !!reference)
  if (!reference) return prompt
  const field = spec.fields.find(x => x.n === 'poseFraming')!
  const framing = field.o?.includes(f.poseFraming) ? f.poseFraming : String(field.d)
  let guidance = field.guidance![framing]
  // The gallery encodes framing in the stable pose ID, for both models and depth maps.
  // Resolve each pair independently. Other uploads rely on the visible crop of image 2.
  if (framing === 'reference') {
    const group = /^姿势(?:白模|深度图)-(full_single|full_sexy|upper80v2)_P\d+_/.exec(reference.label ?? '')?.[1]
    if (group === 'upper80v2') guidance = '图2为半身姿势图，匹配图2的拍摄视角、人物占比和裁切范围。'
    else if (group) guidance = '图2为全身姿势图，匹配图2的拍摄视角和人物占比。' + field.guidance!.full
  }
  return [
    prompt,
    '图2只决定姿势，包括头部朝向、四肢关节位置、重心与透视。不要采用图2的背景、场景、光线和人物长相；白模、深度图只取姿势。',
    guidance,
    ...(framing === 'original' ? [] : ['允许改变图1构图，根据新取景自然补全画外的身体、衣着和环境，保持同一人物，背景沿用图1的场景。']),
  ].join('\n')
}

export function selectedEditPreset(spec: MarketFormSpec, f: Fields) {
  if (f.editPreset === 'custom' || Object.hasOwn(spec.presetArt ?? {}, f.editPreset)) return f.editPreset as string
  // Earlier runs and shortcuts stored only the instruction.
  if (spec.renderer === 'editor' && [oldPose, oldGalleryPose].includes(f.prompt)) return 'pose'
  if (spec.renderer === 'editor' && legacyOutfit.has(f.prompt)) return 'outfit'
  return Object.entries(spec.presetArt ?? {}).find(([, item]) => f.prompt && f.prompt === spec.editPresets?.[item.title])?.[0] ?? 'custom'
}
export function outfitPreset(spec: MarketFormSpec, f: Fields) {
  return spec.renderer === 'editor' && selectedEditPreset(spec, f) === 'outfit' &&
    f.singlePromptMode !== 'grouped' && editAction(f) === 'custom'
}

export function outfitComparison(spec: MarketFormSpec, f: Fields) {
  return f.outfitMode === 'compare' && !batch(f) && outfitPreset(spec, f)
}

// The desktop workflow and the image-node inputs are both layout first.
// Keep all imports visible so an over-limit selection can be corrected.
export function cloneInputs<T>(images: T[]) {
  return { aux: images.slice(0, 1), primary: images.slice(1) }
}

export function imageCount(id: string, f: Fields, assets: Assets): number {
  const spec = formSpecs.get(id)
  if (spec && isLookbook(spec, f)) return lookCount(f)
  if (spec?.renderer === 'wig') return Array.isArray(f.scenes) ? 1 + f.scenes.length : 0
  if (spec?.placements && f.multiPlacement === true) return selectedPlacements(spec, f).length
  if (spec?.counts === '=原图数') return assets.primary?.length || 0
  if (spec?.counts === '=参考图数' || (spec && outfitComparison(spec, f))) return assets.aux?.length || 0
  if (spec?.counts === '=变体数+1') return f.skuVariants.length + 1
  if (spec?.renderer === 'editor' && batch(f)) return assets.primary?.length || 0
  return Number(f.imageCount)
}

export function slotName(id: string, zone: string) {
  const spec = formSpecs.get(id)
  if (spec?.renderer === 'story') return storyLabel(zone)
  if (spec?.renderer === 'panorama') return '全景图 · 2:1'
  if (spec?.renderer === 'curves') return '待调色照片'
  const label = spec?.assets.find(slot => slot.zone === zone)?.label
  if (label) return label
  if (zone === 'model') return '模特参考'
  if (zone === 'reference') return '风格参考'
  if (zone === 'aux') return '替换图'
  if (spec?.imageEdit) return '待处理原图'
  return spec?.renderer === 'editor' ? '待编辑图片' : '产品图'
}

export { editFieldIssue, imageEditArgs, updateEditInstruction } from './marketImageEdit'

// Editable starting graphs for the app editor. The shared form expands these
// into the exact number of screens and concrete image slots before execution.
export function marketRecipe(app: typeof catalog[number]): Recipe {
  const spec = formSpecs.get(app.id)!
  const renderer = rendererFor(spec)
  const fields = defaults(spec)
  const inputs = spec.assets.map((a) => ({
    key: a.zone, label: slotName(app.id, a.zone) + (a.required ? '' : '（可选）'), kind: 'image' as const,
  }))
  const plan = plans(app.id, fields)
  return {
    id: app.id, name: app.title, desc: app.brief, category: app.category as TemplateCategory,
    builtin: true, marketForm: true, inputs,
    nodes: [
      ...(plan ? [{ ref: 'plan', tool: 'analyze_image', name: '视觉策划', args: { question: app.brief }, dx: 0, dy: 0, links: [{ port: 'image', from: 'in:primary' }] }] : []),
      { ref: 'image', tool: renderer.tool, name: app.title, dx: plan ? 820 : 0, dy: 0,
        args: renderer.seed(spec, fields, plan),
        links: [...inputs.map((a) => ({ port: renderer.tool !== 'generate_image' && a.key === 'primary' ? 'image' : 'refs', from: 'in:' + a.key })),
          ...(plan ? [{ port: 'prompt_in', from: 'op:plan' }] : [])] },
    ],
  }
}

export const marketRecipes = catalog.map(marketRecipe)
