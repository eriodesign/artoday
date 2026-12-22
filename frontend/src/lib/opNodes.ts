import { referenceScope } from './canvasReference'
import { storyOptics, storyOpticsArgs, storyRoles, storyWiring } from './storyFrames'
import { cameraArgs, cameraParams, defaultCamera, panoramaRatios } from './panorama'
import { curveArgs, curveKeys, curvePresets } from './toneCurve'
import { ratioGrid } from '@/schemas/ratio'
import {
  Blend, Braces, Clapperboard, Combine, Contrast, Crop, Film, Frame, Image as ImageIcon, LayoutList, ListVideo, PaintBucket, Pipette, Replace, Rows3, ScanSearch, Scale, ShieldCheck,
  Presentation, Scissors, SquareDashed, SquareStack, Type, UserRound, Wand2,
  Maximize2, Proportions, RotateCw, Droplets, SlidersHorizontal, SunMoon, Focus, Grid3X3, Sun, CircleDashed, Scan, ListOrdered, TextCursorInput, Merge, ListFilter,
} from 'lucide-react'
import { formSpecs, defaults, imageEditArgs, updateEditInstruction } from './marketKit'
import { updateInstructionLines } from './marketImageEdit'
import { lookFrame, lookKeys, lookRules, lookStyles, viewLabel, viewOptions } from './lookbook'
import { wigDirectionError, wigDirections, wigFrame, wigKeys, wigRules } from './wigTryon'
import { VIRAL_REFERENCE_LIMIT } from './viralDirection'
import { isHexColor } from './productColors'
import { BANANA_ASPECTS, VIDEO_ASPECTS, VIDEO_DURATIONS } from '@/lib/modelCaps'
import type { BoardElement, OpElement, OpInput } from '@/types/board'

/**
 * Each AI node maps to a backend tool. Ports define compatible assets and argument names. Parameters
 * define the controls on its card. Add an entry here to expose an existing tool.
 */

export type PortKind = 'image' | 'video' | 'text'

export const PORT_LABEL = { image: '图片', video: '视频', text: '文本', score: '评分', mask: '遮罩' } as const

// The same predicate drives the shelf, both directions of the cable menu and graph validation.
// A mask is an image payload. Scores are terminal and cannot feed a media input.
export function compatibleNodes(list: OpSpec[], direction: 'upstream' | 'downstream', kinds: PortKind[]): OpSpec[] {
  if (!kinds.length) return []
  return list.filter((spec) => direction === 'upstream'
    ? kinds.some((kind) => spec.output === kind)
    : kinds.some((kind) => spec.inputs.some((port) => port.accepts.includes(kind))))
}

// Mask files travel as images. Use the subtype for routing and suggestions
// so an uploaded grayscale image or a saved v1 graph is still compatible.
export function portOutput(spec: OpSpec, args = spec.defaults) {
  return spec.isMask?.(args) ? 'mask' : spec.output
}

export function isMaskSource(el?: BoardElement) {
  const spec = el?.kind === 'op' && opSpecFor(el)
  return el?.kind === 'op' && !!spec && portOutput(spec, el.args) === 'mask'
}

export function outputKind(el?: BoardElement): PortKind | null {
  return el?.kind === 'op' ? opOutputKind(el) : elementKind(el)
}

// Keep the secondary text channel in sync with flowrun/ports.go.
export const TEXT_ARGS = new Set(['prompt_in', 'texts', 'source_text'])
export const SECONDARY_TEXT = new Set(['talent_pack', 'compose_document', 'detail_page', 'storyboard'])

export function acceptsOutput(port: PortSpec, kind: PortKind, tool?: string): boolean {
  const output = tool && SECONDARY_TEXT.has(tool) && TEXT_ARGS.has(port.argKey) ? 'text' : kind
  return port.accepts.includes(output)
}

export interface PortSpec {
  key: string
  label: string
  accepts: PortKind[]
  mask?: boolean // White selects, black excludes. Also accepts uploaded grayscale images.
  multi?: boolean
  /** Run once per batch input, for example applying one hairstyle to several targets. */
  batch?: boolean
  /** Take every upstream output for candidate scoring regardless of the selected result. */
  allOutputs?: boolean
  /** Take the most recent upstream batch in order for video assembly. */
  runOutputs?: boolean
  /** A first-frame analysis also has a motion prompt for the video generator. */
  videoPrompt?: boolean
  /** Tool argument name. A prompt_in text port prepends its contents to the prompt. */
  argKey: string
}

/** Use when for conditional visibility and dyn for model-dependent choices resolved by OpNode. */
interface ParamBase {
  key: string
  label: string
  /** Show helper text below a control or to the right of a number field. */
  hint?: string
  when?: (args: Record<string, any>) => boolean
  display?: import('@/components/ui/PropertyChoice').ChoiceDisplay
  span?: 'half' | 'full'
  dyn?: 'image_aspect' | 'image_res' | 'video_res'
}

export type ParamSpec =
  | (ParamBase & { type: 'prompt'; placeholder?: string })
  | (ParamBase & { type: 'text'; placeholder?: string; color?: boolean })
  | (ParamBase & { type: 'select'; options: Array<{ value: string; label: string }> })
  | (ParamBase & { type: 'segment'; options: Array<{ value: string | number; label: string }> })
  | (ParamBase & { type: 'model'; modality: 'image' | 'video' | 'text' | 'vision' })
  | (ParamBase & { type: 'toggle' })
  | (ParamBase & { type: 'number'; min: number; max: number; step?: number; unit?: string })
  /** Choose a person from the library and store the talent ID. */
  | (ParamBase & { type: 'talent' })

/** Node groups in the order used by the Add node panel. */
export const OP_CATEGORIES = ['生成', '编辑', '模特与质检', '遮罩与合成', '文本', '视频', '工具'] as const
export type OpCategory = (typeof OP_CATEGORIES)[number]

export interface OpSpec {
  tool: string
  title: string
  desc: string
  icon: any
  category: OpCategory
  inputs: PortSpec[]
  params: ParamSpec[]
  defaults: Record<string, any>
  output: 'image' | 'video' | 'text' | 'score'
  isMask?: (args: OpElement['args']) => boolean
  promptField?: 'prompt' | 'question' | 'template' | 'brief'
  acceptsSkill?: boolean
  trackUpstream?: boolean
  timeline?: boolean
  // Resolve saved tool + args back to the same preset used by the inspector and runner.
  modeKey?: string
  variant?: (args: OpElement['args']) => OpSpec | undefined
  inspector?: 'panorama' | 'curves' | 'director' | 'story'
  compile?: (context: RunContext) => OpRun
  rewire?: (op: OpElement, port?: string, inputs?: OpInput[]) => OpElement['args']
  /** Run in the browser without a model request, for example video assembly. */
  local?: boolean
  /** Free operations such as local pixel processing and text concatenation. */
  free?: boolean
}

const opts = (list: Array<string | [string, string]>) => list.map((v) => (Array.isArray(v) ? { value: v[0], label: v[1] } : { value: v, label: v }))
const referenceRoles: ParamSpec = {
  key: 'reference_roles', label: '参考图用途（按连线顺序）', type: 'text', placeholder: 'product,scene,outfit,presenter',
}
const IMAGE_RATIOS = opts(BANANA_ASPECTS)
const VIDEO_RATIOS = opts(VIDEO_ASPECTS)
const AUTO = ['auto', '不变'] as [string, string]
const CAMERA_ANGLES = opts([AUTO, ['front', '正面平视'], ['three_quarter', '45° 侧'], ['side', '侧面'], ['high', '俯拍'], ['low', '仰拍'], ['top', '顶视平铺'], ['closeup', '特写'], ['wide', '远景']])
const LIGHTINGS = opts([AUTO, ['softbox', '柔光棚拍'], ['window', '窗边自然光'], ['golden', '黄金时刻'], ['backlight', '逆光轮廓'], ['dramatic', '戏剧侧光'], ['overcast', '阴天漫射'], ['neon', '城市夜光']])
const FOCUSES = opts([AUTO, ['shallow', '浅景深虚化'], ['deep', '全景清晰'], ['macro', '微距细节']])
const GRADES = opts([AUTO, ['clean', '清透商业'], ['film', '胶片'], ['muted', '高级灰'], ['warm', '暖调'], ['cool', '冷调'], ['bw', '黑白']])
export const VIDEO_CAMERAS = opts([['auto', '自动'], ['static', '固定机位'], ['push_in', '缓慢推近'], ['pull_out', '缓慢拉远'], ['pan', '横摇'], ['orbit', '环绕'], ['crane', '升降'], ['tracking', '跟拍'], ['handheld', '手持'], ['dolly_zoom', '希区柯克变焦'], ['aerial', '航拍']])
export const VIDEO_MOTIONS = opts([['auto', '自动'], ['subtle', '轻微'], ['medium', '适中'], ['strong', '强烈']])
const TRANSLATE_LANGS = opts([['', '不翻译（按指令改字）'], 'English', '中文（简体）', '中文（繁體）', '日本語', '한국어', 'Español', 'Français', 'Deutsch'])
export const VIDEO_LANGUAGES = opts([
  ['', '自动（跟随提示词）'],
  ['en', '英语'],
  ['zh', '中文'],
  ['ja', '日语'],
  ['ko', '韩语'],
  ['es', '西班牙语'],
  ['fr', '法语'],
  ['de', '德语'],
  ['th', '泰语'],
  ['vi', '越南语'],
  ['id', '印尼语'],
])
/** Typography presets from the server's text_style field. */
export const TEXT_STYLES = opts([['', '默认'], ['modern_sans', '现代通用黑'], ['luxury_serif', '轻奢衬线'], ['humanist_kai', '温润人文楷'], ['heavy_display', '强势标题黑'], ['logo', '品牌 Logo 感'], ['rounded', '圆润亲和体'], ['brush', '毛笔楷书感'], ['jp_mincho', '日系装饰明朝']])
const PLATFORMS = opts([['taobao', '淘宝 / 天猫'], ['jd', '京东'], ['amazon', '亚马逊'], ['xiaohongshu', '小红书']])
const isMode = (...modes: string[]) => (a: Record<string, any>) => modes.includes(String(a.mode || 'edit'))
const ASPECTS = [
  { value: 'hair', label: '发型' },
  { value: 'outfit', label: '服装' },
  { value: 'product', label: '商品' },
  { value: 'makeup', label: '妆容' },
  { value: 'background', label: '背景' },
  { value: 'style', label: '风格' },
  { value: 'custom', label: '自定义' },
]

export const OP_SPECS: OpSpec[] = [
  {
    tool: 'generate_image',
    promptField: 'prompt', acceptsSkill: true, trackUpstream: true, compile: compileImage,
    variant: args => formSpecs.get(args.market_app)?.renderer === 'story' ? storyShot : undefined,
    title: '生成图像',
    desc: '文生图 / 参考图生图 / 多图融合',
    icon: ImageIcon,
    category: '生成',
    inputs: [
      { key: 'refs', label: '参考图', accepts: ['image'], multi: true, argKey: 'reference_images' },
      { key: 'prompt_in', label: '提示词', accepts: ['text'], argKey: 'prompt_in' },
    ],
    params: [
      { key: 'prompt', label: '画面描述', type: 'prompt', placeholder: '描述画面：主体、构图、光线、风格…' },
      { ...referenceRoles, when: a => !!a.reference_roles },
      { key: 'raw', label: '原样发送提示词', type: 'toggle', hint: '不自动补充参考图说明；参考图按连接顺序是 image 1、image 2…' },
      { key: 'text', label: '画面文字（逐字渲染，可选）', type: 'text', placeholder: '例如：夏日限定 · 第二件半价' },
      { key: 'text_style', label: '文字风格', type: 'select', options: TEXT_STYLES },
      { key: 'model', label: '模型', type: 'model', modality: 'image' },
      { key: 'aspect_ratio', display: ratioGrid, label: '比例', type: 'select', options: [{ value: 'auto', label: '跟随参考图' }, ...IMAGE_RATIOS], dyn: 'image_aspect' },
      { key: 'resolution', label: '清晰度', type: 'segment', span: 'half', options: opts(['1K', '2K', '4K']), dyn: 'image_res' },
      { key: 'count', label: '张数', type: 'segment', span: 'half', options: [1, 2, 3, 4].map((n) => ({ value: n, label: `${n}` })) },
    ],
    defaults: { prompt: '', aspect_ratio: '3:4', resolution: '2K', count: 1 },
    output: 'image',
  },
  {
    tool: 'edit_image',
    acceptsSkill: true, variant: editVariant, rewire: rewireEdit,
    title: '编辑图像',
    desc: '指令改图、局部重绘、去背景、高清、扩图',
    icon: Wand2,
    category: '编辑',
    inputs: [
      { key: 'image', label: '原图', accepts: ['image'], batch: true, argKey: 'image' },
      { key: 'refs', label: '参考图', accepts: ['image'], multi: true, argKey: 'reference_images' },
      { key: 'mark', label: '标注图', accepts: ['image'], argKey: 'mark_image' },
      { key: 'prompt_in', label: '指令', accepts: ['text'], argKey: 'prompt_in' },
    ],
    params: [
      {
        key: 'mode', label: '方式', type: 'select', options: [
          { value: 'edit', label: '指令改图' },
          { value: 'inpaint', label: '局部重绘（需标注图）' },
          { value: 'remove_bg', label: '去背景（透明 PNG）' },
          { value: 'upscale', label: '高清放大' },
          { value: 'outpaint', label: '扩图' },
          { value: 'style_transfer', label: '风格迁移' },
          { value: 'variation', label: '变体' },
          { value: 'retext', label: '改文字 / 翻译文字' },
          { value: 'camera', label: '镜头光影' },
          { value: 'model_swap', label: '换模特（商品不变）' },
          { value: 'replace_product', label: '替换产品（连参考图）' },
          { value: 'replace_clothing', label: '替换服装（连参考图）' },
          { value: 'replace_person', label: '替换人物（连参考图）' },
          { value: 'replace_background', label: '替换背景' },
          { value: 'remove_object', label: '删除元素 / 去水印' },
          { value: 'add_object', label: '添加元素' },
          { value: 'copy_layout', label: '克隆版式（连参考图）' },
        ],
      },
      { key: 'subject', label: '保留主体', type: 'text', placeholder: '例如，左侧的手提包和肩带', when: isMode('remove_bg') },
      { key: 'model_desc', label: '新模特', type: 'text', placeholder: '例如：30 多岁的黑人女性，自然淡妆（也可连「参考图」指定人物）', when: isMode('model_swap') },
      { key: 'keep', label: '保持不变', type: 'select', options: opts([['hair_outfit', '头发 + 服装'], ['hair', '头发 / 假发'], ['outfit', '服装'], ['product', '手持商品']]), when: isMode('model_swap') },
      { key: 'lock', label: '像素锁定（商品直接用原图像素）', type: 'toggle', when: isMode('model_swap') },
      { key: 'keep_spec', label: '商品细节（自动生成，可修改）', type: 'prompt', placeholder: '运行后自动填入发色、发根、层次、卷度、面料…', when: isMode('model_swap') },
      { key: 'translate_to', label: '翻译为', type: 'select', options: TRANSLATE_LANGS, when: isMode('retext') },
      { key: 'layout_source', label: '版式来自', type: 'segment', options: [{ value: 'refs', label: '参考图' }, { value: 'image', label: '原图（逐张克隆）' }], hint: '「原图」= 连进原图的是要克隆的版式（如竞品详情页的每一段），参考图连你的商品', when: isMode('copy_layout') },
      { key: 'text', label: '画面文字（逐字渲染，可选）', type: 'text', placeholder: '新版式里要出现的标题 / 卖点', when: isMode('copy_layout') },
      { key: 'text_style', label: '文字风格', type: 'select', options: TEXT_STYLES, when: isMode('retext', 'copy_layout') },
      { key: 'aspect_ratio', display: ratioGrid, label: '扩到比例', type: 'select', options: IMAGE_RATIOS, dyn: 'image_aspect', when: isMode('outpaint') },
      { key: 'camera_angle', label: '角度', type: 'select', options: CAMERA_ANGLES, when: isMode('camera') },
      { key: 'lighting', label: '光线', type: 'select', options: LIGHTINGS, when: isMode('camera') },
      { key: 'focus', label: '景深', type: 'select', options: FOCUSES, when: isMode('camera') },
      { key: 'color_grade', label: '调色', type: 'select', options: GRADES, when: isMode('camera') },
      {
        key: 'instruction', label: '修改指令', type: 'prompt', when: (a) => a.mode !== 'model_swap',
        placeholder: '例如：背景换成纯白摄影棚，保留人物不变；删除元素写：去掉右下角水印；改文字写：把「新品」改成「限定」',
        hint: '替换产品 / 服装 / 人物、克隆版式：把要换上的东西或要模仿的版式连到「参考图」端口，指令可留空',
      },
      { key: 'raw', label: '原样发送指令', type: 'toggle', hint: '指令就是完整提示词：image 1 = 原图，之后按连接顺序是参考图', when: isMode('edit') },
      { key: 'model', label: '模型', type: 'model', modality: 'image' },
      {
        key: 'resolution', label: '清晰度', type: 'segment', options: [{ value: 'auto', label: '默认' }, ...opts(['1K', '2K', '4K'])], dyn: 'image_res',
        hint: '默认 = 偏好设置里的清晰度（高清放大默认 4K）',
      },
    ],
    defaults: { mode: 'edit', instruction: '', resolution: 'auto' },
    output: 'image',
  },
  {
    tool: 'reference_transfer',
    rewire: rewireTransfer,
    title: '参考迁移',
    desc: '把参考图的发型 / 服装 / 商品换到目标图',
    icon: Replace,
    category: '编辑',
    inputs: [
      { key: 'target', label: '目标图', accepts: ['image'], batch: true, argKey: 'target' },
      { key: 'reference', label: '参考图', accepts: ['image'], argKey: 'reference' },
    ],
    params: [
      { key: 'aspect', label: '迁移', type: 'segment', options: ASPECTS.slice(0, 4) },
      { key: 'instruction', label: '补充要求', type: 'prompt', placeholder: '例如：只换发型，脸、衣服、背景完全不变' },
      { key: 'model', label: '模型', type: 'model', modality: 'image' },
      { key: 'candidates', label: '张数', type: 'segment', options: [1, 2, 3, 4].map((n) => ({ value: n, label: `${n}` })) },
      { key: 'analyze', label: '首次运行时分析细节并裁剪参考', type: 'toggle' },
      { key: 'attribute_spec', label: '属性细节（自动生成，可修改；有内容时重跑不再分析）', type: 'prompt', placeholder: '运行后自动填入参考的发色、发根、长度、层次、卷度、发质…' },
    ],
    defaults: { aspect: 'hair', instruction: '', candidates: 1, analyze: true },
    output: 'image',
  },
  {
    tool: 'generate_video',
    promptField: 'prompt', acceptsSkill: true, trackUpstream: true, compile: compileVideo,
    title: '生成视频',
    desc: '文生视频、图生视频、首尾帧、参考视频复刻',
    icon: Film,
    category: '视频',
    inputs: [
      { key: 'first', label: '首帧', accepts: ['image'], batch: true, argKey: 'first_frame' },
      { key: 'last', label: '尾帧', accepts: ['image'], argKey: 'last_frame' },
      { key: 'refs', label: '角色 / 商品图', accepts: ['image'], multi: true, argKey: 'reference_images' },
      { key: 'ref_videos', label: '参考视频', accepts: ['video'], multi: true, argKey: 'reference_videos' },
      { key: 'prompt_in', label: '提示词', accepts: ['text'], argKey: 'prompt_in', videoPrompt: true },
    ],
    params: [
      { key: 'prompt', label: '镜头描述（分镜关键帧自带的运镜会拼在前面）', type: 'prompt', placeholder: '描述运镜、动作与氛围…' },
      { ...referenceRoles, when: a => !!a.reference_roles },
      { key: 'model', label: '模型', type: 'model', modality: 'video' },
      { key: 'camera', label: '运镜', type: 'select', options: VIDEO_CAMERAS },
      { key: 'motion', label: '动作幅度', type: 'segment', options: VIDEO_MOTIONS },
      { key: 'duration', label: '时长', type: 'select', options: VIDEO_DURATIONS.map((n) => ({ value: String(n), label: `${n} 秒` })) },
      { key: 'resolution', label: '分辨率', type: 'segment', options: opts(['480p', '720p', '768p', '1080p']), dyn: 'video_res' },
      { key: 'aspect_ratio', display: ratioGrid, label: '比例', type: 'select', options: VIDEO_RATIOS },
      { key: 'language', label: '口播语言', type: 'select', options: VIDEO_LANGUAGES },
      { key: 'generate_audio', label: '生成音频', type: 'toggle' },
    ],
    defaults: { prompt: '', duration: '5', resolution: '720p', aspect_ratio: '16:9', camera: 'auto', motion: 'auto', language: '', generate_audio: true },
    output: 'video',
  },
  {
    tool: 'analyze_video',
    promptField: 'brief', trackUpstream: true,
    title: '爆款视频拆解',
    desc: '拆解参考视频的爆款钩子、运镜与节奏，替换为你的商品与目标语言口播脚本',
    icon: ScanSearch,
    category: '视频',
    inputs: [
      { key: 'video', label: '参考视频', accepts: ['video'], argKey: 'video' },
      { key: 'refs', label: '商品 / 场景 / 服装 / 模特图', accepts: ['image'], multi: true, argKey: 'reference_images' },
      { key: 'prompt_in', label: '补充要求', accepts: ['text'], argKey: 'prompt_in' },
      { key: 'transcript', label: '原视频字幕', accepts: ['text'], argKey: 'source_text' },
    ],
    params: [
      { key: 'brief', label: '产品卖点与复刻要求', type: 'prompt', placeholder: '例如：突出无线便携与 3 秒出雾，目标受众为北美通勤女性' },
      referenceRoles,
      { key: 'direction', label: '拍摄要求与分镜', type: 'prompt' },
      { key: 'mode', label: '复刻方式', type: 'select', options: opts([['r2v', '视频直参考'], ['first_frame', '先生成首帧']]) },
      { key: 'language', label: '目标语言', type: 'select', options: VIDEO_LANGUAGES },
      { key: 'duration', label: '目标时长', type: 'select', options: VIDEO_DURATIONS.map((n) => ({ value: String(n), label: `${n} 秒` })) },
      { key: 'aspect_ratio', display: ratioGrid, label: '目标比例', type: 'select', options: VIDEO_RATIOS },
      { key: 'model', label: '视觉分析模型', type: 'model', modality: 'vision' },
    ],
    defaults: { brief: '', mode: 'r2v', language: 'en', duration: '10', aspect_ratio: '9:16' },
    output: 'text',
  },
  {
    tool: 'storyboard',
    promptField: 'brief',
    title: '分镜短片',
    desc: '一句创意 → 多镜头关键帧（角色 / 商品一致）',
    icon: Clapperboard,
    category: '视频',
    inputs: [
      { key: 'refs', label: '角色 / 商品', accepts: ['image'], multi: true, argKey: 'reference_images' },
      { key: 'prompt_in', label: '创意', accepts: ['text'], argKey: 'prompt_in' },
    ],
    params: [
      { key: 'brief', label: '短片创意', type: 'prompt', placeholder: '例如：一瓶冷萃咖啡从冰箱到通勤路上的清晨，治愈风，结尾产品特写' },
      { key: 'shots', label: '镜头数', type: 'segment', options: [2, 3, 4, 5, 6].map((n) => ({ value: n, label: `${n}` })) },
      { key: 'aspect_ratio', display: ratioGrid, label: '比例', type: 'select', options: VIDEO_RATIOS },
      { key: 'model', label: '关键帧模型', type: 'model', modality: 'image' },
      { key: 'text_model', label: '分镜规划模型', type: 'model', modality: 'text' },
    ],
    defaults: { brief: '', shots: 4, aspect_ratio: '16:9' },
    output: 'image',
  },
  {
    tool: 'concat_video',
    timeline: true, trackUpstream: true, compile: compileTimeline,
    variant: args => args.ugc_cutaway ? ugcMix : timelineMix,
    title: '视频剪辑',
    desc: '在时间线上剪辑多段视频（本地合成，不耗额度）',
    icon: ListVideo,
    category: '视频',
    local: true,
    free: true,
    inputs: [
      { key: 'clips', label: '视频片段', accepts: ['video'], multi: true, runOutputs: true, argKey: 'clips' },
      { key: 'soundtrack', label: '提取原声', accepts: ['video'], argKey: 'audio_source' },
    ],
    params: [
      { key: 'fps', label: '帧率', type: 'segment', options: [24, 25, 30].map((n) => ({ value: n, label: `${n}` })) },
    ],
    defaults: { fps: 30 },
    output: 'video',
  },
  {
    tool: 'split_layers',
    title: '拆分图层',
    desc: '干净背景 + 透明主体 + 可编辑文字',
    icon: SquareStack,
    category: '编辑',
    inputs: [{ key: 'image', label: '图片', accepts: ['image'], argKey: 'image' }],
    params: [
      { key: 'subject', label: '拆出主体（透明背景）', type: 'toggle' },
      { key: 'target', label: '指定主体（选填）', type: 'text', placeholder: '例如，左侧的橙色茶罐', when: (args) => args.subject !== false },
      { key: 'texts', label: '拆出文字（可编辑文字图层）', type: 'toggle' },
      { key: 'model', label: '模型', type: 'model', modality: 'image' },
    ],
    defaults: { subject: true, texts: true },
    output: 'image',
  },
  {
    tool: 'analyze_image',
    promptField: 'question',
    title: '图像解析',
    desc: '视觉问答：描述、反推提示词、自定义提问',
    icon: ScanSearch,
    category: '文本',
    inputs: [
      { key: 'image', label: '图片', accepts: ['image'], batch: true, argKey: 'image' },
      { key: 'refs', label: '补充参考图', accepts: ['image'], multi: true, argKey: 'reference_images' },
      { key: 'prompt_in', label: '提问', accepts: ['text'], argKey: 'prompt_in' },
    ],
    params: [
      {
        key: 'task', label: '任务', type: 'select', options: [
          { value: 'reverse_prompt', label: '反推提示词' },
          { value: 'describe', label: '内容描述' },
          { value: 'qa_audit', label: '商业质检' },
          { value: 'selling_points', label: '提炼卖点' },
        ],
      },
      { key: 'question', label: '自定义提问', hint: '填写后原样发给视觉模型，替代上面的任务', type: 'prompt', placeholder: '例如：用一段英文精确描述这顶假发的颜色、发根、层次、卷度和长度，只输出描述' },
      { key: 'model', label: '模型', type: 'model', modality: 'vision' },
    ],
    defaults: { task: 'reverse_prompt' },
    output: 'text',
  },
  {
    tool: 'generate_text',
    acceptsSkill: true,
    title: '撰写文案',
    desc: '文案、脚本、提示词',
    icon: Type,
    category: '文本',
    inputs: [{ key: 'source', label: '素材文本', accepts: ['text'], multi: true, argKey: 'source_text' }],
    params: [
      { key: 'instruction', label: '写作要求', type: 'prompt', placeholder: '例如：写一篇小红书种草笔记' },
      {
        key: 'style', label: '用途', type: 'select', options: [
          { value: 'general', label: '通用' },
          { value: 'xiaohongshu', label: '小红书' },
          { value: 'ecommerce', label: '电商' },
          { value: 'storyboard', label: '分镜脚本' },
          { value: 'drama', label: '视频短剧' },
          { value: 'ugc', label: 'UGC 商品视频' },
          { value: 'image_prompt', label: '生图提示词' },
          { value: 'slogan', label: 'Slogan' },
        ],
      },
      { key: 'model', label: '模型', type: 'model', modality: 'text' },
    ],
    defaults: { instruction: '', style: 'general' },
    output: 'text',
  },
  {
    tool: 'rank_candidates',
    title: '候选评分',
    desc: '一次调用对比多张候选并打分',
    icon: Scale,
    category: '工具',
    inputs: [
      { key: 'candidates', label: '候选图', accepts: ['image'], multi: true, allOutputs: true, argKey: 'candidates' },
      { key: 'reference', label: '参考标准', accepts: ['image'], argKey: 'reference' },
    ],
    params: [
      { key: 'aspect', label: '关注', type: 'select', options: ASPECTS },
      { key: 'criteria', label: '评判标准', type: 'text', placeholder: '可选，例如：发色与发根是否一致' },
    ],
    defaults: { aspect: 'custom' },
    output: 'score',
  },

  // Talent and quality checks.
  {
    tool: 'talent_pack',
    title: '模特',
    desc: '从模特库取身份包：正面基准 + 按目标照片角度挑的视图',
    icon: UserRound,
    category: '模特与质检',
    inputs: [{ key: 'match', label: '按这张图的角度', accepts: ['image'], argKey: 'match_image' }],
    params: [
      { key: 'talent_id', label: '模特', type: 'talent' },
      { key: 'max_views', label: '视图数', type: 'number', min: 1, max: 6, step: 1, hint: '正面基准 + 最匹配角度的视图，作为人物参考连给生成节点' },
    ],
    defaults: { max_views: 3 },
    output: 'image',
  },
  {
    tool: 'qa_check',
    title: '质量检测',
    desc: '身份一致 / 商品保真 / 真实感打分',
    icon: ShieldCheck,
    category: '模特与质检',
    inputs: [
      { key: 'image', label: '结果图', accepts: ['image'], batch: true, argKey: 'image' },
      { key: 'product', label: '原图（商品）', accepts: ['image'], argKey: 'product' },
      { key: 'refs', label: '模特参考', accepts: ['image'], multi: true, argKey: 'reference_images' },
    ],
    params: [
      { key: 'product_focus', label: '商品', type: 'select', options: opts([['hair / wig', '头发 / 假发'], ['outfit', '服装'], ['hair / wig and outfit', '头发 + 服装'], ['product', '手持商品']]) },
      { key: 'threshold', label: '及格线', type: 'number', min: 0, max: 10, step: 0.5, hint: '每一项都不低于它才算通过；背面照没有脸，身份分不计' },
      { key: 'criteria', label: '补充标准', type: 'text', placeholder: '可选，例如：发际线不能有接缝' },
    ],
    defaults: { product_focus: 'hair / wig', threshold: 6.5 },
    output: 'score',
  },

  // Local masks and compositing at no credit cost.
  {
    tool: 'key_mask',
    isMask: args => args.output !== 'cutout',
    free: true,
    title: '幕布转遮罩',
    desc: '纯色幕布（绿 / 蓝 / 白）上的主体 → 遮罩或透明抠图',
    icon: Pipette,
    category: '遮罩与合成',
    inputs: [{ key: 'image', label: '幕布图', accepts: ['image'], batch: true, argKey: 'image' }],
    params: [
      { key: 'output', label: '输出', type: 'segment', options: [{ value: 'mask', label: '遮罩（白 = 主体）' }, { value: 'cutout', label: '透明抠图' }] },
    ],
    defaults: { output: 'mask' },
    output: 'image',
  },
  {
    tool: 'mask_adjust',
    isMask: () => true,
    free: true,
    title: '遮罩调整',
    desc: '扩张 / 收缩、羽化、二值化、反相',
    icon: Contrast,
    category: '遮罩与合成',
    inputs: [{ key: 'image', label: '遮罩', mask: true, accepts: ['image'], batch: true, argKey: 'image' }],
    params: [
      { key: 'grow', label: '扩张', type: 'number', min: -300, max: 300, step: 1, unit: 'px', hint: '负数为收缩' },
      { key: 'feather', label: '羽化', type: 'number', min: 0, max: 200, step: 1, unit: 'px' },
      { key: 'threshold', label: '二值化', type: 'number', min: 0, max: 100, step: 5, unit: '%', hint: '0 = 保留软边' },
      { key: 'invert', label: '反相（选中 ↔ 未选中）', type: 'toggle' },
    ],
    defaults: { grow: 0, feather: 0, threshold: 0, invert: false },
    output: 'image',
  },
  {
    tool: 'shape_mask',
    isMask: () => true,
    free: true,
    title: '区域遮罩',
    desc: '按百分比框出矩形 / 椭圆区域当遮罩，可和其它遮罩相加相减',
    icon: SquareDashed,
    category: '遮罩与合成',
    inputs: [{ key: 'image', label: '图片', accepts: ['image'], batch: true, argKey: 'image' }],
    params: [
      { key: 'shape', label: '形状', type: 'segment', options: opts([['rect', '矩形'], ['ellipse', '椭圆']]) },
      { key: 'left', label: '左边', type: 'number', min: 0, max: 100, step: 1, unit: '%', hint: '区域左上角和宽高都按图片尺寸的百分比；连入的图片只决定遮罩尺寸' },
      { key: 'top', label: '上边', type: 'number', min: 0, max: 100, step: 1, unit: '%' },
      { key: 'width', label: '宽', type: 'number', min: 0, max: 100, step: 1, unit: '%' },
      { key: 'height', label: '高', type: 'number', min: 0, max: 100, step: 1, unit: '%' },
      { key: 'feather', label: '羽化', type: 'number', min: 0, max: 200, step: 1, unit: 'px' },
      { key: 'invert', label: '反相', type: 'toggle' },
    ],
    defaults: { shape: 'rect', left: 25, top: 25, width: 50, height: 50, feather: 0, invert: false },
    output: 'image',
  },
  {
    tool: 'mask_combine',
    isMask: () => true,
    free: true,
    title: '遮罩运算',
    desc: '两张遮罩相加、相交或相减',
    icon: Blend,
    category: '遮罩与合成',
    inputs: [
      { key: 'a', label: '遮罩 A', mask: true, accepts: ['image'], argKey: 'mask_a' },
      { key: 'b', label: '遮罩 B', mask: true, accepts: ['image'], argKey: 'mask_b' },
    ],
    params: [
      { key: 'mode', label: '运算', type: 'segment', options: [{ value: 'union', label: 'A + B' }, { value: 'intersect', label: 'A ∩ B' }, { value: 'subtract', label: 'A − B' }] },
    ],
    defaults: { mode: 'union' },
    output: 'image',
  },
  {
    tool: 'place_on_screen',
    modeKey: 'color',
    free: true,
    title: '放到幕布',
    desc: '只保留遮罩内的原图像素，其余涂成纯色',
    icon: PaintBucket,
    category: '遮罩与合成',
    inputs: [
      { key: 'image', label: '原图', accepts: ['image'], batch: true, argKey: 'image' },
      { key: 'mask', label: '遮罩', mask: true, accepts: ['image'], argKey: 'mask' },
    ],
    params: [
      { key: 'color', label: '幕布', type: 'segment', options: [{ value: 'transparent', label: '透明' }, { value: 'green', label: '绿' }, { value: 'blue', label: '蓝' }, { value: 'white', label: '白' }, { value: 'grey', label: '灰' }, { value: 'black', label: '黑' }] },
    ],
    defaults: { color: 'green' },
    output: 'image',
  },
  {
    tool: 'composite',
    free: true,
    title: '遮罩合成',
    desc: '把叠加图按遮罩贴到底图上（自动缩放对齐）',
    icon: Combine,
    category: '遮罩与合成',
    inputs: [
      { key: 'base', label: '底图', accepts: ['image'], batch: true, argKey: 'base' },
      { key: 'overlay', label: '叠加图', accepts: ['image'], argKey: 'overlay' },
      { key: 'mask', label: '遮罩', mask: true, accepts: ['image'], argKey: 'mask' },
    ],
    params: [
      { key: 'opacity', label: '不透明度', type: 'number', min: 0, max: 100, step: 5, unit: '%' },
      { key: 'align_min', label: '对齐校验', type: 'number', min: 0, max: 1, step: 0.05, hint: '0 = 不校验；底图和叠加图在遮罩区域的相似度低于它就报错' },
      {
        key: 'size', label: '输出尺寸', type: 'segment', options: opts([['base', '跟随底图'], ['overlay', '跟随叠加图']]),
        hint: '跟随叠加图 = 叠加图（原图）的像素原样保留、无损 PNG，底图按它缩放；生成结果通常比原图大',
      },
      { key: 'check_only', label: '只校验对齐（不合成）', type: 'toggle', hint: '例如重光后检查发型有没有变形：对齐度够就原样输出底图，不够就报错' },
    ],
    defaults: { opacity: 100, align_min: 0, size: 'base' },
    output: 'image',
  },

  // Tools.
  {
    tool: 'transform_image',
    modeKey: 'operation', isMask: args => ['alpha_mask', 'luma_mask', 'threshold'].includes(args.operation),
    free: true,
    title: '像素处理',
    desc: '裁剪、调色、透明边、色阶、锐化等本地像素操作',
    icon: Crop,
    category: '工具',
    inputs: [{ key: 'image', label: '图片', accepts: ['image'], batch: true, argKey: 'image' }],
    params: [
      {
        key: 'operation', label: '操作', type: 'select', options: [
          { value: 'resize', label: '缩放到指定尺寸' },
          { value: 'crop', label: '居中裁剪' },
          { value: 'rotate_flip', label: '旋转 / 翻转' },
          { value: 'blur', label: '模糊' },
          { value: 'color_adjust', label: '亮度 / 对比度 / 饱和度' },
          { value: 'invert', label: '反相' },
          { value: 'resize_fit', label: '等比缩放' },
          { value: 'levels', label: '色阶' },
          { value: 'panorama', label: '全景取景' },
          { value: 'curves', label: '曲线调色' },
          { value: 'grayscale', label: '黑白' },
          { value: 'threshold', label: '二值化' },
          { value: 'pixelate', label: '像素化' },
          { value: 'sharpen', label: '锐化' },
          { value: 'trim_alpha', label: '裁掉透明边' },
          { value: 'alpha_mask', label: '透明度转遮罩' },
          { value: 'luma_mask', label: '亮度转遮罩' },
        ],
      },
      { key: 'width', label: '宽', type: 'number', min: 1, max: 8192, step: 1, unit: 'px', when: (a) => ['resize', 'crop', 'resize_fit'].includes(a.operation) },
      { key: 'height', label: '高', type: 'number', min: 1, max: 8192, step: 1, unit: 'px', when: (a) => ['resize', 'crop', 'resize_fit'].includes(a.operation) },
      { key: 'rotate', label: '旋转', type: 'segment', options: [0, 90, 180, 270].map((n) => ({ value: n, label: `${n}°` })), when: (a) => a.operation === 'rotate_flip' },
      { key: 'flip_h', label: '水平翻转', type: 'toggle', when: (a) => a.operation === 'rotate_flip' },
      { key: 'flip_v', label: '垂直翻转', type: 'toggle', when: (a) => a.operation === 'rotate_flip' },
      { key: 'radius', label: '半径', type: 'number', min: 1, max: 12, step: 1, when: (a) => a.operation === 'blur' },
      { key: 'brightness', label: '亮度', type: 'number', min: -100, max: 100, step: 1, when: (a) => a.operation === 'color_adjust' },
      { key: 'contrast', label: '对比度', type: 'number', min: -100, max: 100, step: 1, when: (a) => a.operation === 'color_adjust' },
      { key: 'saturation', label: '饱和度', type: 'number', min: -100, max: 100, step: 1, when: (a) => a.operation === 'color_adjust' },
      { key: 'aspect_ratio', type: 'select', display: ratioGrid, label: '机位画幅',
        options: panoramaRatios.map(value => ({ value, label: value })), when: a => a.operation === 'panorama' },
      ...cameraParams.map((p): ParamSpec => ({
        ...p, type: 'number', step: 1, unit: '°', when: a => a.operation === 'panorama',
      })),
      ...curveKeys.map((key, i): ParamSpec => ({
        key, label: ['曲线黑场', '曲线阴影', '曲线中间调', '曲线高光', '曲线白场'][i],
        type: 'number', min: 0, max: 255, step: 1, when: a => a.operation === 'curves',
      })),
      { key: 'black_point', label: '黑场', type: 'number', min: 0, max: 254, step: 1, when: (a) => a.operation === 'levels' },
      { key: 'white_point', label: '白场', type: 'number', min: 1, max: 255, step: 1, when: (a) => a.operation === 'levels' },
      { key: 'gamma', label: '中间调', type: 'number', min: 0.1, max: 5, step: 0.1, when: (a) => a.operation === 'levels' },
      { key: 'block_size', label: '色块边长', type: 'number', min: 2, max: 256, step: 1, when: (a) => a.operation === 'pixelate' },
      { key: 'strength', label: '锐化强度', type: 'number', min: 0, max: 200, step: 1, when: (a) => a.operation === 'sharpen' },
      { key: 'threshold', label: '明暗阈值', type: 'number', min: 0, max: 255, step: 1, when: (a) => a.operation === 'threshold' },
      { key: 'alpha_threshold', label: '透明度阈值', type: 'number', min: 0, max: 254, step: 1, when: (a) => a.operation === 'trim_alpha' },
    ],
    defaults: { operation: 'resize', width: 1024, height: 1024, rotate: 0, radius: 4, brightness: 0, contrast: 0, saturation: 0, black_point: 12, white_point: 242, gamma: 1, block_size: 16, strength: 60, threshold: 128, alpha_threshold: 0 },
    output: 'image',
  },
  {
    tool: 'detail_page', promptField: 'prompt',
    title: '详情页',
    desc: '商品图 + 卖点 → 规划多屏详情（封面、卖点、材质、场景、规格）→ 逐屏出图，文字逐字渲染',
    icon: LayoutList,
    category: '生成',
    inputs: [
      { key: 'refs', label: '商品图', accepts: ['image'], multi: true, argKey: 'reference_images' },
      { key: 'prompt_in', label: '卖点文本', accepts: ['text'], argKey: 'prompt_in' },
    ],
    params: [
      { key: 'prompt', label: '商品信息与卖点', type: 'prompt', placeholder: '例如：真人发丝假发，蕾丝头套，自然发际线，可烫染；适合通勤和约会' },
      { key: 'kind', label: '类型', type: 'segment', options: [{ value: 'product', label: '产品详情' }, { value: 'garment', label: '服装详情' }, { value: 'extreme', label: '极致详情' }], hint: '服装详情带尺码表；极致详情强调材质、工艺特写和信息密度' },
      { key: 'screens', label: '屏数', type: 'number', min: 3, max: 8, step: 1 },
      { key: 'platform', label: '平台', type: 'select', options: PLATFORMS },
      { key: 'language', label: '文字语言', type: 'select', options: opts([['', '跟随平台'], '简体中文', 'English', '繁體中文', '日本語']) },
      { key: 'text_style', label: '文字风格', type: 'select', options: TEXT_STYLES },
      { key: 'aspect_ratio', display: ratioGrid, label: '每屏比例', type: 'select', options: IMAGE_RATIOS, dyn: 'image_aspect' },
      { key: 'model', label: '图像模型', type: 'model', modality: 'image' },
      { key: 'confirm_plan', label: '生成前确认文案', type: 'toggle', hint: '先只规划每屏的标题和文案（一次文本调用），在节点里改好、确认后才出图' },
    ],
    defaults: { prompt: '', kind: 'product', screens: 5, platform: 'taobao', language: '', text_style: '', aspect_ratio: '3:4' },
    output: 'image',
  },
  {
    tool: 'compose_document', promptField: 'prompt',
    title: '图文策划',
    desc: '一段简介 → 规划可编辑的演示文稿或图文文档（标题、要点、配图）→ 落成画板，可导出 PPTX / Word',
    icon: Presentation,
    category: '文本',
    inputs: [
      { key: 'refs', label: '商品 / 品牌图', accepts: ['image'], multi: true, argKey: 'reference_images' },
      { key: 'prompt_in', label: '资料文本', accepts: ['text'], argKey: 'prompt_in' },
    ],
    params: [
      { key: 'prompt', label: '简介', type: 'prompt', placeholder: '例如：新品发布会，波西米亚编发假发系列，3 个卖点、价格带、上市节奏' },
      { key: 'format', label: '类型', type: 'segment', options: [{ value: 'slides', label: '演示文稿' }, { value: 'doc', label: '文档' }] },
      { key: 'count', label: '页数 / 节数', type: 'number', min: 3, max: 12, step: 1, hint: '演示文稿 4–12 页，文档 3–10 节' },
      { key: 'style', label: '风格', type: 'select', options: opts([['business', '商务'], ['minimal', '极简'], ['editorial', '杂志'], ['ecommerce', '电商']]) },
      { key: 'language', label: '语言', type: 'select', options: opts(['简体中文', 'English', '繁體中文', '日本語']) },
      { key: 'with_images', label: '生成配图', type: 'toggle', hint: '每页 / 每节一张配图；关掉只出文字，几乎不耗额度' },
      { key: 'aspect_ratio', display: ratioGrid, label: '配图比例', type: 'select', options: IMAGE_RATIOS, dyn: 'image_aspect', when: (a) => a.with_images !== false },
      { key: 'model', label: '图像模型', type: 'model', modality: 'image', when: (a) => a.with_images !== false },
      { key: 'confirm_plan', label: '生成前确认文案', type: 'toggle', hint: '先只规划每页的标题和要点（一次文本调用），在节点里改好、确认后才出图' },
    ],
    defaults: { prompt: '', format: 'slides', count: 6, style: 'business', language: '简体中文', with_images: true, aspect_ratio: '16:9' },
    output: 'image',
  },
  {
    tool: 'stitch_images',
    title: '拼接长图',
    desc: '多张图按顺序拼成一张长图（详情页、对比图），统一宽度',
    icon: Rows3,
    category: '工具',
    inputs: [{ key: 'images', label: '图片（按连接顺序）', accepts: ['image'], multi: true, runOutputs: true, argKey: 'images' }],
    params: [
      { key: 'direction', label: '方向', type: 'segment', options: [{ value: 'vertical', label: '竖向' }, { value: 'horizontal', label: '横向' }] },
      { key: 'width', label: '宽度', type: 'number', min: 320, max: 2000, step: 10, unit: 'px', hint: '竖向拼接的统一宽度；淘宝详情 750、京东 790', when: (a) => a.direction !== 'horizontal' },
      { key: 'height', label: '高度', type: 'number', min: 320, max: 2000, step: 10, unit: 'px', when: (a) => a.direction === 'horizontal' },
      { key: 'gap', label: '间距', type: 'number', min: 0, max: 80, step: 2, unit: 'px' },
      { key: 'background', label: '底色', type: 'text', placeholder: '#FFFFFF' },
    ],
    defaults: { direction: 'vertical', width: 750, gap: 0, background: '#FFFFFF' },
    output: 'image',
    free: true,
  },
  {
    tool: 'slice_image',
    modeKey: 'mode',
    title: '切图',
    desc: '拆分四宫格、九宫格，或按空白、段数和高度切分长图',
    icon: Scissors,
    category: '工具',
    inputs: [{ key: 'image', label: '原图', accepts: ['image'], batch: true, argKey: 'image' }],
    params: [
      { key: 'mode', label: '切法', type: 'select', options: [
        { value: 'auto', label: '按空白分隔' }, { value: 'count', label: '等分' }, { value: 'height', label: '按高度' },
        { value: 'grid2', label: '四宫格 · 2 × 2' }, { value: 'grid3', label: '九宫格 · 3 × 3' },
      ] },
      { key: 'count', label: '段数', type: 'number', min: 2, max: 14, step: 1, when: (a) => a.mode === 'count' },
      { key: 'height', label: '每段高度', type: 'number', min: 200, max: 4000, step: 50, unit: 'px', when: (a) => a.mode === 'height' },
      { key: 'direction', label: '方向', type: 'segment', when: a => a.mode !== 'grid2' && a.mode !== 'grid3', options: [{ value: 'vertical', label: '上下切' }, { value: 'horizontal', label: '左右切' }] },
    ],
    defaults: { mode: 'auto', count: 4, height: 1200, direction: 'vertical' },
    output: 'image',
    free: true,
  },
  {
    tool: 'fit_canvas',
    title: '白底排版',
    desc: '把抠好的商品按比例居中放到纯色画布（亚马逊 / 淘宝白底主图），像素级确定',
    icon: Frame,
    category: '工具',
    inputs: [{ key: 'image', label: '商品图（透明 PNG 最好）', accepts: ['image'], batch: true, argKey: 'image' }],
    params: [
      { key: 'width', label: '宽', type: 'number', min: 200, max: 4000, step: 10, unit: 'px' },
      { key: 'height', label: '高', type: 'number', min: 200, max: 4000, step: 10, unit: 'px' },
      { key: 'fill', label: '商品占比', type: 'number', min: 0.3, max: 1, step: 0.05, hint: '商品长边占画布的比例；亚马逊要求约 0.85' },
      { key: 'align', label: '对齐', type: 'segment', options: [{ value: 'center', label: '居中' }, { value: 'bottom', label: '落地' }] },
      { key: 'background', label: '底色', type: 'text', placeholder: '#FFFFFF' },
    ],
    defaults: { width: 2000, height: 2000, fill: 0.85, align: 'center', background: '#FFFFFF' },
    output: 'image',
    free: true,
  },
  {
    tool: 'prompt_template',
    promptField: 'template', modeKey: 'text_mode', compile: compileText,
    title: '提示词模板',
    desc: '把连进来的文本按 {1} {2}… 填进模板；不接输入就是一段文本常量，可同时连给多个节点',
    icon: Braces,
    category: '文本',
    local: true,
    free: true,
    inputs: [{ key: 'texts', label: '文本', accepts: ['text'], multi: true, argKey: 'texts' }],
    params: [
      { key: 'text_mode', label: '处理方式', type: 'select', options: opts([
        ['template', '提示词模板'], ['join', '合并文本'], ['pick', '选择输入'], ['line', '按行提取'], ['replace', '查找替换'], ['director', '导演便签'],
      ]) },
      { key: 'separator', label: '分隔符', type: 'text', hint: '留空换行，可输入逗号或空格', when: (a) => a.text_mode === 'join' },
      { key: 'position', label: '序号', type: 'number', min: 1, max: 999, when: (a) => ['pick', 'line'].includes(a.text_mode) },
      { key: 'find_text', label: '查找', type: 'text', when: (a) => a.text_mode === 'replace' },
      { key: 'replacement', label: '替换为', type: 'text', hint: '留空即删除', when: (a) => a.text_mode === 'replace' },
      { key: 'template', label: '模板', when: (a) => !a.text_mode || a.text_mode === 'template', hint: '{1} = 第 1 段连入的文本，{2} = 第 2 段…', type: 'prompt', placeholder: '例如：A photo of {1}, wearing {2}, soft studio light' },
    ],
    defaults: { template: '', text_mode: 'template', position: 1 },
    output: 'text',
  },
]

export const OP_BY_TOOL: Record<string, OpSpec> = Object.fromEntries(OP_SPECS.map((s) => [s.tool, s]))

// The library exposes named presets, but documents and runs only use the native edit_image tool.
const editPresets = new Map<string, OpSpec>()
const single = formSpecs.get('single')!
const framing = single.fields.find(field => field.n === 'outfitFraming')!
const tryOnScene = single.fields.find(field => field.n === 'outfitScene')!
const tryOn: OpSpec = {
  ...OP_BY_TOOL.edit_image, compile: compileTryOn, title: single.presetArt!.outfit.title, icon: UserRound,
  desc: '人物搭配整套服装，或依次接入上装、下装。可选择全身、半身或保留原图取景。',
  inputs: OP_BY_TOOL.edit_image.inputs.filter(p => p.key !== 'mark').map(p =>
    p.key === 'image' ? { ...p, label: '试穿人物' } : p.key === 'refs' ? { ...p, label: '整套或上装、下装' } : p),
  defaults: {
    mode: 'edit', raw: true, market_app: 'single', market_framing: framing.d, market_refs: ['primary', 'aux'],
    market_top_keep: 100, market_bottom_keep: 100,
    instruction: single.editPresets![single.presetArt!.outfit.title], aspect_ratio: '3:4', resolution: '2K', count: 1,
  },
  params: [
    { key: 'market_framing', type: 'segment', label: framing.label!,
      options: framing.o!.map(value => ({ value, label: framing.labels![value] })) },
    { key: 'market_scene', type: 'segment', label: tryOnScene.label!, when: args => args.market_framing !== 'original',
      options: tryOnScene.o!.map(value => ({ value, label: tryOnScene.labels![value] })) },
    { key: 'market_top_keep', label: '上装 · 保留上方', type: 'number', min: 10, max: 100, unit: '%', hint: '两张服装图时生效。单品选 100%。' },
    { key: 'market_bottom_keep', label: '下装 · 保留下方', type: 'number', min: 10, max: 100, unit: '%', hint: '两张服装图时生效。单品选 100%。' },
    { key: 'aspect_ratio', display: ratioGrid, label: '画幅比例', type: 'select',
      options: single.ratios.map(value => ({ value, label: value === 'auto' ? '跟随原图' : value })) },
    ...OP_BY_TOOL.edit_image.params.filter(p => p.key === 'model' || p.key === 'resolution'),
    { key: 'instruction', type: 'prompt', label: '试穿要求', hint: '只接一张时使用整套或单品。两张时依次取上装、下装。' },
  ],
}
editPresets.set('market:outfit', tryOn)
const wigSpec = formSpecs.get('wig_tryon')!
for (const scene of [false, true]) {
  const edit = OP_BY_TOOL.edit_image
  const fields = scene ? ['texture', 'wigNotes', 'scenes', 'sceneNotes'] : ['texture', 'wigNotes', 'wardrobe', 'wigWardrobeNotes', 'studioGaze']
  const params = [...fields, ...wigDirections].map((name): ParamSpec => {
    const field = wigSpec.fields.find(item => item.n === name)!
    const key = 'market_fields.' + name
    const label = name === 'scenes' ? '拍摄场景' : field.label!
    return field.labels ? { key, label, type: 'select', options: Object.entries(field.labels).map(([value, label]) => ({ value, label })) }
      : { key, label, type: 'text', placeholder: field.placeholder,
        when: name === 'wigWardrobeNotes' ? args => args.market_fields?.wardrobe === 'reference'
          : !scene && name === 'wigOutfit' ? args => args.market_fields?.wardrobe === 'custom'
          : name === 'studioGaze' ? args => !args.market_fields?.wigPoseRef && !args.market_fields?.wigPose?.trim() : undefined }
  })
  for (const role of wigDirections) {
    if (!scene && role === 'wigOutfit') continue
    const label = wigSpec.fields.find(item => item.n === role)!.referenceLabel!
    params.push({ key: 'market_fields.' + role + 'Ref', type: 'toggle', label, hint: '在原有参考图后依次接入已启用的场景、姿势、服装图。' })
  }
  editPresets.set(scene ? 'market:wig_scene' : 'market:wig_tryon', {
    ...edit, title: scene ? '假发场景' : '假发定妆', icon: UserRound, compile: compileWig,
    desc: scene ? '定妆照接原图，参考图依次接模特正面照和假发实拍图。' : '假发实拍接原图，参考图先接模特正面照，再按需接服装图。',
    inputs: edit.inputs.filter(p => p.key !== 'mark').map(p => p.key === 'image'
      ? { ...p, label: scene ? '棚拍定妆' : '假发实拍图' }
      : p.key === 'refs' ? { ...p, label: scene ? '模特正面照、假发实拍图' : '模特正面照、可选服装图' } : p),
    defaults: wigFrame({ spec: wigSpec, f: defaults(wigSpec), i: scene ? 1 : 0 }).args,
    params: [...params, { key: 'aspect_ratio', display: ratioGrid, label: '画幅比例', type: 'select',
      options: wigSpec.ratios.map(value => ({ value, label: value })) },
      ...edit.params.filter(p => p.key === 'model' || p.key === 'resolution'),
      { key: 'instruction', type: 'prompt', label: '处理指令', hint: '调整选项时保留手写内容。清空可恢复默认指令。' }],
  })
}
const lookPreset = (app: string, next: boolean) => 'market:' + (app === wigSpec.id ? 'wig_series' : 'outfit_series') + (next ? '_shot' : '')
for (const spec of [wigSpec, formSpecs.get('outfit_series')!]) {
  const wig = spec === wigSpec
  const edit = OP_BY_TOOL.edit_image
  const texture = spec.fields.find(f => f.n === 'texture')
  for (const next of [false, true]) {
    const desc = next ? '原图接本套首图，依次参考模特、商品、场景、姿势和搭配。' : '原图接商品，依次参考模特、补充商品图、搭配、场景和姿势。'
    const params: ParamSpec[] = []
    if (next) params.push({ key: 'market_fields.continuity', label: '沿用首图', type: 'select',
      options: opts([['all', '人物、穿搭与场景'], ['look', '人物与穿搭']]) })
    if (texture) params.push({ key: 'market_fields.texture', label: texture.label!, type: 'select',
      options: texture.o!.map(value => ({ value, label: texture.labels![value] })) })
    else params.push({ key: 'market_fields.photos', label: '服装实拍图', type: 'select', options: opts(['1', '2', '3']) })
    params.push({ key: 'market_fields.style', label: '拍摄场景', type: 'select',
      options: Object.keys(lookStyles).map(value => ({ value, label: lookStyles[value][0] })) },
    { key: 'market_fields.view', label: '镜头构图', type: 'select',
      options: viewOptions(wig, false).map(value => ({ value, label: viewLabel(value) })) })
    for (const [key, label] of [['product', '款式细节'], ['styling', '穿搭与配饰'], ['setting', '场景与光线'], ['pose', '动作与神态']]) {
      params.push({ key: 'market_fields.' + key, label, type: 'text' })
    }
    for (const [key, label] of [['outfitRef', '搭配参考图'], ['settingRef', '场景参考图'], ['poseRef', '姿势参考图']]) {
      params.push({ key: 'market_fields.' + key, label, type: 'toggle', hint: desc })
    }
    editPresets.set(lookPreset(spec.id, next), {
      ...edit, title: wig ? next ? '假发套图跟拍' : '假发套图首图' : next ? '穿搭套图跟拍' : '穿搭套图首图',
      desc, icon: UserRound, compile: compileLook,
      inputs: edit.inputs.filter(p => p.key !== 'mark').map(p => p.key === 'image'
        ? { ...p, label: next ? '定妆首图' : spec.assets[0].label! }
        : p.key === 'refs' ? { ...p, label: next ? '模特与商品' : '模特正面照' } : p),
      defaults: lookFrame({ spec, f: defaults(spec), i: next ? 1 : 0 }).args,
      params: [...params, { key: 'aspect_ratio', display: ratioGrid, label: '画幅比例', type: 'select',
        options: spec.ratios.map(value => ({ value, label: value })) },
      ...edit.params.filter(p => p.key === 'model' || p.key === 'resolution'),
      { key: 'instruction', type: 'prompt', label: '处理指令', hint: '调整选项时保留手写内容。清空可恢复默认指令。' }],
    })
  }
}
const storyShot: OpSpec = {
  ...OP_BY_TOOL.generate_image, compile: compileStory, inspector: 'story',
  rewire: (op, port, inputs) => inputs && port === 'refs' ? storyWiring(op, inputs) : op.args,
  title: '分镜镜头', desc: '指定角色、场景和道具图，接入导演便签或编辑镜头描述',
  defaults: { ...OP_BY_TOOL.generate_image.defaults, raw: true, aspect_ratio: '16:9', market_app: 'story_frames', market_refs: [], ...storyOpticsArgs({}) },
  params: [
    ...OP_BY_TOOL.generate_image.params.filter(p => !['count', 'raw'].includes(p.key))
      .map((p): ParamSpec => p.key === 'resolution' ? { ...p, span: 'full' } : p),
    ...storyOptics.map((p): ParamSpec => ({ ...p, type: 'select', span: 'half' })),
  ],
}
editPresets.set('market:story_frames', storyShot)
for (const spec of formSpecs.values()) {
  if (!spec.imageEdit) continue
  const edit = OP_BY_TOOL.edit_image
  const params: ParamSpec[] = spec.fields.map((field): ParamSpec => {
    const key = 'market_fields.' + field.n
    const label = field.label || field.n
    if (field.o) {
      const options = field.o.map((value) => ({ value, label: field.labels?.[value] ?? value }))
      const dropdown = field.widget === 'select' || options.length > 5 || options.some((o) => o.label.length > 6)
      return { key, label, type: dropdown ? 'select' : 'segment', options }
    }
    if (field.widget === 'color') return { key, label, type: 'text', color: true }
    return { key, label, type: field.widget === 'textarea' ? 'prompt' : 'text', placeholder: field.placeholder }
  })
  editPresets.set('market:' + spec.id, {
    ...edit, title: spec.title, desc: spec.imageEdit.guide[1],
    inputs: edit.inputs.filter((p) => p.key === 'image'),
    defaults: imageEditArgs(spec, defaults(spec)),
    params: [...params, { key: 'aspect_ratio', display: ratioGrid, label: '输出比例', type: 'select',
      options: spec.ratios.map((value) => ({ value, label: value === 'auto' ? '跟随原图' : value })) }, ...edit.params.filter((p) => p.key === 'model' || p.key === 'resolution'),
      { key: 'instruction', type: 'prompt', label: '处理指令', hint: '调整选项时保留手写内容。清空可恢复默认指令。' }],
  })
}

// Presets change the initial operation only. The graph always stores the real tool,
// with its ordinary, editable parameters. It never needs a special preset runner.
const localPresets = new Map<string, OpSpec>()
function localPreset(tool: string, mode: string, title: string, icon: OpSpec['icon'], desc: string,
  overrides: OpElement['args'] = {}, inspector?: OpSpec['inspector']) {
  const base = OP_BY_TOOL[tool]
  if (!base?.modeKey) throw new Error('Missing preset key for ' + tool)
  const defaults = { ...base.defaults, [base.modeKey]: mode, ...overrides }
  localPresets.set(tool + ':' + mode, { ...base, title, icon, desc, defaults, inspector })
}

localPreset('transform_image', 'alpha_mask', '透明度转遮罩', SquareDashed, '提取 PNG 透明通道，保留半透明发丝和边缘')
for (const [mode, title, count] of [['grid2', '拆四宫格', 4], ['grid3', '拆九宫格', 9]] as const) {
  localPreset('slice_image', mode, title, Grid3X3, '将等分拼图从左到右逐行拆为 ' + count + ' 张独立 PNG，保留原始像素', { count })
}
localPreset('transform_image', 'luma_mask', '亮度转遮罩', Contrast, '按明暗制作灰度遮罩，透明区域为黑色')
const screen = OP_BY_TOOL.place_on_screen
localPresets.set('place_on_screen:transparent', {
  ...screen, defaults: { color: 'transparent' }, icon: Scissors, title: '应用遮罩',
  desc: '按遮罩裁出透明 PNG，保留原始色彩和柔和边缘',
})

localPreset('transform_image', 'resize_fit', '等比缩放', Maximize2, '在指定宽高内等比缩放，不拉伸主体')
localPreset('prompt_template', 'director', '导演便签', Braces, '单独开关光线、构图和情绪，连接多个镜头共用', { light: '侧窗柔光，保留阴影细节', composition: '三分构图，主体右侧留白', mood: '温暖、松弛' }, 'director')
localPreset('transform_image', 'panorama', '全景取景', Scan, '从 2:1 全景图中提取一个透视机位，可继续接入分镜', cameraArgs(defaultCamera, panoramaRatios[0]), 'panorama')
localPreset('transform_image', 'curves', '曲线调色', SlidersHorizontal, '拖动五个控制点，为一组照片统一明暗', curveArgs(curvePresets.通透), 'curves')
localPreset('transform_image', 'levels', '色阶', SlidersHorizontal, '控制黑白场和中间调，修正灰雾与曝光')
localPreset('transform_image', 'grayscale', '黑白', SunMoon, '转为灰度图，保留原有透明度')
localPreset('transform_image', 'threshold', '二值化', CircleDashed, '按明暗阈值分离黑白，制作高对比遮罩')
localPreset('transform_image', 'pixelate', '像素化', Grid3X3, '将画面归并为规则马赛克色块')
localPreset('transform_image', 'sharpen', '锐化', Focus, '增强相邻像素间的细节和边缘')
localPreset('transform_image', 'trim_alpha', '裁掉透明边', Scan, '按透明度裁掉抠图周围的空白')
localPreset('transform_image', 'resize', '改变尺寸', Proportions, '缩放到固定宽高，匹配目标版式')
localPreset('transform_image', 'crop', '居中裁剪', Crop, '按像素从画面中心裁出指定区域')
localPreset('transform_image', 'rotate_flip', '旋转翻转', RotateCw, '旋转 90° 或水平、垂直镜像', { rotate: 90 })
localPreset('transform_image', 'color_adjust', '调色', Sun, '调整亮度、对比度和饱和度', { contrast: 10 })
localPreset('transform_image', 'blur', '模糊', Droplets, '柔化图像细节')
localPreset('transform_image', 'invert', '反相', Contrast, '反转颜色或黑白遮罩')
localPreset('prompt_template', 'join', '合并文本', Merge, '按连线顺序用自定义分隔符合并')
localPreset('prompt_template', 'pick', '选择输入', ListOrdered, '保留所有连线，按序号切换输入文案')
localPreset('prompt_template', 'line', '按行提取', ListFilter, '按序号取出一行，跳过空白行')
localPreset('prompt_template', 'replace', '查找替换', TextCursorInput, '批量替换提示词中的关键词或清除冗余文字')

export const NODE_LIBRARY = [
  ...OP_SPECS,
  ...Array.from(editPresets, ([tool, preset]) => ({ ...preset, tool })),
  ...Array.from(localPresets, ([tool, preset]) => ({ ...preset, tool })),
]

export function nodePreset(key: string) {
  return editPresets.get(key) ?? localPresets.get(key)
}

type NodeConfig = Pick<OpElement, 'tool' | 'args'>

// The browser also accepts inserts and mixes the soundtrack on a separate track.
const timelineMix: OpSpec = {
  ...OP_BY_TOOL.concat_video,
  inputs: [
    OP_BY_TOOL.concat_video.inputs[0],
    { key: 'cutaway', label: '画面覆盖', accepts: ['video'], multi: true, argKey: 'cutaway' },
    { key: 'soundtrack', label: '提取原声', accepts: ['video'], argKey: 'soundtrack' },
  ],
}
const ugcMix: OpSpec = {
  ...OP_BY_TOOL.concat_video,
  inputs: [
    { ...OP_BY_TOOL.concat_video.inputs[0], runOutputs: false },
    ...timelineMix.inputs.slice(1),
  ],
}

function editVariant(args: OpElement['args']) {
  if (args.market_framing && formSpecs.get(args.market_app)?.renderer === 'editor') return tryOn
  if (!args.market_fields) return
  if (args.market_fields.lookbook) return editPresets.get(lookPreset(args.market_app, args.market_fields.continuity !== 'none'))
  if (args.market_app === wigSpec.id && args.market_fields.scenes) return editPresets.get('market:wig_scene')
  const preset = editPresets.get('market:' + args.market_app)
  if (preset?.tool === 'edit_image' && preset.defaults.mode === args.mode) return preset
}

export function opSpecFor({ tool, args }: NodeConfig): OpSpec {
  const spec = OP_BY_TOOL[tool]
  if (spec?.modeKey) return localPresets.get(tool + ':' + args[spec.modeKey]) ?? spec
  return spec?.variant?.(args) ?? spec
}

export function nodeParamValue(args: Record<string, any>, key: string) {
  if (args.mode === 'model_swap' && key === 'keep' && !args.keep) return 'hair_outfit'
  if (args.mode === 'model_swap' && key === 'lock' && args.lock === undefined) return true
  if (args.market_framing && key === 'market_scene') return args.market_scene ?? tryOnScene.d
  if (key === 'aspect_ratio' && args.market_fields && !args.aspect_ratio) return 'auto'
  if (args.market_framing && (key === 'market_top_keep' || key === 'market_bottom_keep')) return args[key] ?? 100
  return key.startsWith('market_fields.') ? args.market_fields?.[key.slice('market_fields.'.length)] : args[key]
}

// Store the editable selection and the executable instruction together. No form state is needed to rerun.
export function patchNodeArgs(op: NodeConfig, patch: Record<string, any>) {
  const args = { ...op.args }
  const spec = formSpecs.get(args.market_app)
  const fields = { ...args.market_fields }
  let changed = false
  for (const [key, value] of Object.entries(patch)) {
    if (!key.startsWith('market_fields.')) {
      if (key === 'aspect_ratio' && value === 'auto' && spec?.imageEdit) {
        delete args.aspect_ratio
        continue
      }
      if (op.tool === 'edit_image' && key === 'mode' && args.mode === 'outpaint' && value !== 'outpaint' && !args.market_app) {
        delete args.aspect_ratio
      }
      args[key] = value
      if (op.tool === 'edit_image' && key === 'mode' && value === 'model_swap') {
        if (!args.keep) args.keep = 'hair_outfit'
        if (args.lock === undefined) args.lock = true
      }
      continue
    }
    const name = key.slice('market_fields.'.length)
    if (args.market_fields?.lookbook) {
      if (name !== 'lookbook' && Object.hasOwn(fields, name) && typeof fields[name] === typeof value) {
        fields[name] = value
        changed = true
      }
      continue
    }
    if (spec?.renderer === 'wig' && args.market_fields && typeof value === 'boolean' &&
      wigDirections.some(role => name === role + 'Ref' && (role !== 'wigOutfit' || fields.scenes))) {
      if (value) fields[name] = true
      else delete fields[name]
      changed = true
      continue
    }
    const field = spec?.fields.find((item) => item.n === name)
    if (!field || !args.market_fields || (field.o && !field.o.includes(value))) continue
    if (spec?.renderer === 'wig') {
      const legacyStudio = (name === 'studioGaze' || name === 'wigWardrobeNotes') && Object.hasOwn(fields, 'wardrobe')
      if ((!legacyStudio && !wigDirections.some(key => key === name) && !Object.hasOwn(fields, name)) || typeof value !== 'string' ||
        (field.labels && !Object.hasOwn(field.labels, value))) continue
    }
    if (field.widget === 'color' && !isHexColor(value)) continue
    fields[name] = value
    changed = true
  }
  if (spec && args.market_fields?.lookbook && (changed || Object.hasOwn(patch, 'instruction'))) {
    const before = lookRules(spec, args.market_fields)
    const after = lookRules(spec, fields)
    const manual = args.instruction?.trim() && args.instruction !== before.filter(Boolean).join('\n')
    return { ...args, market_fields: fields, market_refs: lookKeys(fields),
      instruction: manual ? updateInstructionLines(args.instruction, before, after) : after.filter(Boolean).join('\n') }
  }
  if (spec?.renderer === 'wig' && args.market_fields && (changed || Object.hasOwn(patch, 'instruction'))) {
    if (!fields.scenes && fields.wardrobe !== 'custom') delete fields.wigOutfit
    if (fields.wardrobe !== 'reference') delete fields.wigWardrobeNotes
    const before = wigRules(spec, args.market_fields)
    const after = wigRules(spec, fields)
    const manual = args.instruction?.trim() && args.instruction !== before.filter(Boolean).join('\n')
    return { ...args, market_fields: fields, market_refs: wigKeys(fields, args.market_refs?.[0] === 'anchor_1'),
      instruction: manual ? updateInstructionLines(args.instruction, before, after) : after.filter(Boolean).join('\n') }
  }
  if (spec?.imageEdit && args.market_fields && (changed || Object.hasOwn(patch, 'instruction'))) {
    const generated = imageEditArgs(spec, { ...fields, resolution: args.resolution, modelId: args.model, aspectRatio: args.aspect_ratio })
    const custom = Object.hasOwn(patch, 'instruction') || args.custom_instruction
    const instruction = custom && args.instruction?.trim()
      ? updateEditInstruction(spec, args.instruction, args.market_fields, fields) : generated.instruction
    delete args.subject
    delete args.custom_instruction
    return { ...args, ...generated, ...(instruction && instruction !== generated.instruction ? { custom_instruction: true, instruction } : {}) }
  }
  return args
}

/** Use the user's custom node name when present and the node type otherwise. Double-click to rename. */
export function opTitle(op: Pick<OpElement, 'tool' | 'args' | 'name'>): string {
  return op.name?.trim() || opKindTitle(op)
}

/** Node type label, specialized by edit mode for image editing. */
export function opKindTitle(op: Pick<OpElement, 'tool' | 'args'>): string {
  const spec = opSpecFor(op)
  if (op.tool === 'edit_image') {
    const mode = spec?.params.find((p) => p.key === 'mode')
    const opt = mode?.type === 'select' ? mode.options.find((o) => o.value === (op.args.mode || 'edit')) : undefined
    if (opt) return opt.label.replace(/（.*）$/, '')
  }
  return spec?.title ?? op.tool
}

/**
 * Convert tool arguments that refer to assets into port connections when creating a node. Keep them out
 * of node parameters.
 */
const REF_ARG_KEYS = new Set(['match_image', 'product', 'image', 'image_url', 'target', 'targets', 'reference', 'reference_images', 'reference_image', 'first_frame', 'last_frame', 'mark_image', 'style_image', 'candidates', 'source_text', 'mask', 'mask_a', 'mask_b', 'base', 'overlay', 'texts'])

/**
 * Insert connected text into numbered placeholders such as {1} and {2}. Prepend it if no placeholders
 * exist. Share this logic across prompt templates, prompts and instructions.
 */
export function fillTemplate(template: string, texts: string[]): string {
  const tpl = template ?? ''
  if (/\{\d+\}/.test(tpl)) return tpl.replace(/\{(\d+)\}/g, (m, n) => texts[Number(n) - 1] ?? m)
  return [texts.join('\n'), tpl].filter((t) => t.trim()).join('\n')
}

// Keep in sync with flowrun.renderText. These operations are deterministic and never call a model.
export const directorNotes = [['light', '光线'], ['composition', '构图'], ['mood', '情绪']] as const

export function renderText(args: Record<string, any>, inputs: string[]): { text: string; error?: string } {
  const texts = inputs.filter((s) => s.trim())
  const mode = args.text_mode || 'template'
  const fail = (error: string) => ({ text: '', error })
  if (mode === 'template') return { text: fillTemplate(String(args.template ?? ''), texts) }
  if (mode === 'director') {
    for (const [key, label] of directorNotes) {
      const value = String(args[key] ?? '').trim()
      if (value && args[key + '_off'] !== true) texts.push(label + '：' + value)
    }
    return texts.length ? { text: texts.join('\n') } : fail('请启用至少一条导演便签或接入文本')
  }
  if (!texts.length) return fail('请先接入文本')
  const combined = texts.join('\n')
  if (mode === 'line' || mode === 'pick') {
    const parts = mode === 'line' ? combined.split(/\r?\n/).map((s) => s.trim()).filter(Boolean) : texts
    const n = Number(args.position ?? 1)
    if (!Number.isInteger(n) || n < 1 || n > 999 || n > parts.length) return fail('序号超出范围，当前共有 ' + parts.length + ' 项')
    return { text: parts[n - 1] }
  }
  if (mode === 'join') return { text: texts.join(String(args.separator || '\n')) }
  if (mode === 'replace') {
    const find = String(args.find_text ?? '')
    const replacement = String(args.replacement ?? '')
    if (!find) return fail('请填写要查找的文字')
    const pieces = combined.split(find)
    if (combined.length + (pieces.length - 1) * (replacement.length - find.length) > 262144) return fail('替换后的文本过长')
    return { text: pieces.join(replacement) }
  }
  return fail('未知的文本处理方式')
}

/** Destination parameter for a text port. */
export function promptKey(tool: string, args: Record<string, any>): string {
  if (tool === 'edit_image' && args.mode === 'model_swap' && !args.market_app) return 'model_desc'
  return OP_BY_TOOL[tool]?.promptField ?? ('prompt' in args ? 'prompt' : 'instruction')
}

export function splitToolArgs(tool: string, args: Record<string, any>): Record<string, any> {
  const spec = OP_BY_TOOL[tool]
  const out: Record<string, any> = {}
  for (const [k, v] of Object.entries(args)) {
    if (REF_ARG_KEYS.has(k)) continue
    if (['source_node_key', 'user_prompt', 'canvas_reference', 'canvas_target'].includes(k)) continue
    if (tool === 'generate_video' && ['reference_videos', 'reference_video', 'end_image', 'end_image_url', 'source_image'].includes(k)) continue
    out[k] = v
  }
  return spec ? { ...spec.defaults, ...out } : out
}

export function elementKind(el: BoardElement | undefined): PortKind | null {
  if (!el) return null
  if (el.kind === 'image' || el.kind === 'video' || el.kind === 'text') return el.kind
  return null
}

export type GetEl = (id: string) => BoardElement | undefined

/** Surviving node outputs in generation order. */
export function opOutputs(op: OpElement, getEl: GetEl): string[] {
  return op.outputIds.filter((id) => {
    const el = getEl(id)
    return !!el && el.kind !== 'pending'
  })
}

/** Use the selected output downstream, falling back to the latest. */
export function pickedOutput(op: OpElement, getEl: GetEl): string | undefined {
  const outs = opOutputs(op, getEl)
  return op.pick && outs.includes(op.pick) ? op.pick : outs[outs.length - 1]
}

/** Downstream asset type. Scoring nodes have no asset output. */
export function opOutputKind(op: OpElement | undefined): PortKind | null {
  const out = op ? OP_BY_TOOL[op.tool]?.output : undefined
  return out === 'image' || out === 'video' || out === 'text' ? out : null
}

/**
 * Resolve each port to actual assets. Scoring uses all upstream results. Batch ports follow the last
 * batch unless the user made a selection. Other ports take the selected or latest result.
 */
export function resolveInput(input: OpInput, port: PortSpec | undefined, getEl: GetEl): string[] {
  if (input.fromOp) {
    const up = getEl(input.fromOp)
    if (up?.kind === 'op') {
      if (port?.videoPrompt && up.tool === 'analyze_video' && up.args.mode === 'first_frame' && up.outputText) return [up.id]
      if (port && TEXT_ARGS.has(port.argKey) && SECONDARY_TEXT.has(up.tool)) {
        if (up.outputText) return [up.id]
        const id = pickedOutput(up, getEl)
        return id && getEl(id)?.kind === 'text' ? [id] : []
      }
      const outs = opOutputs(up, getEl)
      if (port?.allOutputs) return outs.slice(-8)
      const batch = (up.lastRun ?? []).filter((id) => outs.includes(id))
      if (up.tool === 'talent_pack' && port?.multi && !up.pick && batch.length) return batch
      // A scripted clip is one shot. A multi-model comparison offers alternative takes.
      if (port?.runOutputs && input.subtitle === undefined) return batch.length ? batch : outs.slice(-1)
      if (port?.batch && batch.length > 1 && !(up.pick && outs.includes(up.pick))) return batch
      const id = pickedOutput(up, getEl)
      return id ? [id] : []
    }
  }
  return input.elementId && getEl(input.elementId) ? [input.elementId] : []
}

// Follow clip identity, including a newly generated take, rather than the visible row number.
export function clipSubtitles(inputs: OpInput[], getEl: GetEl): Map<string, string> {
  const byId = new Map<string, string>()
  const port = OP_BY_TOOL.concat_video.inputs[0]
  for (const input of inputs) {
    if (input.port !== port.key || !input.subtitle) continue
    for (const id of resolveInput(input, port, getEl)) byId.set(id, input.subtitle)
  }
  return byId
}

export function resolvedPortIds(op: OpElement, port: PortSpec, getEl: GetEl): string[] {
  const ids: string[] = []
  const keepDuplicates = OP_BY_TOOL[op.tool]?.timeline
  for (const i of op.inputs) {
    if (i.port !== port.key) continue
    for (const id of resolveInput(i, port, getEl)) if (keepDuplicates || !ids.includes(id)) ids.push(id)
  }
  return ids
}

export interface OpRun {
  error?: string
  args: Record<string, any>
  refIds: string[]
  /** Assets corresponding to the current batch item. */
  batchId?: string
}

/**
 * Assemble arguments from parameters and connected ports. Image ports use element IDs resolved via
 * references. Prepend text to prompts or instructions and expand batch inputs into separate runs.
 */
export function buildOpRuns(op: OpElement, getEl: GetEl): OpRun[] {
  const spec = opSpecFor(op)
  if (!spec) return [{ args: { ...op.args }, refIds: [] }]
  const resolved: Record<string, string[]> = {}
  for (const port of spec.inputs) resolved[port.key] = resolvedPortIds(op, port, getEl)
  // Validate each wire before batch expansion. Filtering missing outputs would
  // otherwise turn a failed upstream step into a paid run with a different brief.
  if (!op.args.market_app && !op.args.reference_roles && !op.ugcRole &&
      ['generate_image', 'edit_image', 'generate_video', 'generate_text', 'detail_page', 'compose_document'].includes(op.tool)) {
    for (const input of op.inputs) {
      const port = spec.inputs.find(p => p.key === input.port)
      if (!port) continue
      const ids = resolveInput(input, port, getEl)
      if (!ids.length || ids.some(id => {
        const el = getEl(id)
        if (TEXT_ARGS.has(port.argKey)) {
          return !(el?.kind === 'text' ? el.text : el?.kind === 'op' ? el.outputText : '')?.trim()
        }
        const kind = elementKind(el)
        return !kind || !port.accepts.includes(kind)
      })) {
        const error = port.key === 'refs' ? '请检查参考图连线' : '连线没有有效内容，请检查上游节点或重新连接素材'
        return [{ args: { ...op.args }, refIds: [], error }]
      }
    }
  }
  const batchPort = spec.inputs.find((p) => p.batch && resolved[p.key].length > 1)
  if (!batchPort) return [assembleRun(op, spec, resolved, getEl)]
  return resolved[batchPort.key].map((id) => ({ ...assembleRun(op, spec, { ...resolved, [batchPort.key]: [id] }, getEl), batchId: id }))
}

// A single-node rerun bypasses the final join's graph checks. Match the actual
// selected video and both edit points before paying for a different take.
function videoReferenceError(op: OpElement, plan: OpElement | undefined, resolved: Record<string, string[]>, getEl: GetEl) {
  const hasRange = (args: OpElement['args']) => 'reference_start' in args || 'reference_end' in args
  const segmented = hasRange(op.args) || (plan && hasRange(plan.args))
  const analyzing = op.tool === 'analyze_video'
  const analysis = analyzing ? op : plan
  if (!segmented && (!analysis?.args.reference_roles || analysis.args.mode === 'first_frame')) return
  if (segmented) {
    if (!analysis || analysis.args.mode === 'first_frame' || (!analyzing && op.inputs.filter(i => i.port === 'prompt_in').length !== 1)) {
      return '原速复刻的参考区间与生成片段不一致，请重新编排'
    }
    const seconds = (value: unknown) => typeof value === 'number' || (typeof value === 'string' && value.trim()) ? Number(value) : NaN
    for (const args of [op.args, analysis.args]) {
      const start = seconds(args.reference_start)
      const span = seconds(args.reference_end) - start
      const duration = seconds(args.duration)
      if (!(start >= 0 && span >= 1.999999 && span <= 15.150001 && Number.isInteger(duration) &&
          duration >= 4 && duration <= 15 && span <= duration + 0.150001)) {
        return '参考视频区间无效，请检查起止时间和模型时长上限'
      }
    }
    if (['reference_start', 'reference_end'].some(key => Math.round(op.args[key] * 1000) !== Math.round(analysis.args[key] * 1000))) {
      return '原速复刻的参考区间与生成片段不一致，请重新编排'
    }
  }
  const ids = analyzing ? resolved.video : resolved.ref_videos
  if (ids.length !== 1 || getEl(ids[0])?.kind !== 'video') return '请先连接或选择一条参考视频'
  if (plan) {
    const source = resolvedPortIds(plan, OP_BY_TOOL.analyze_video.inputs.find(p => p.key === 'video')!, getEl)
    if (source.length !== 1 || source[0] !== ids[0] || resolved.first.length || resolved.last.length) {
      return '视频素材已失效，请重新连接'
    }
  }
}

function assembleRun(op: OpElement, spec: OpSpec, resolved: Record<string, string[]>, getEl: GetEl): OpRun {
  const args: Record<string, any> = { ...op.args }
  const refIds: string[] = []
  const texts: string[] = []
  for (const port of spec.inputs) {
    const ids = resolved[port.key] ?? []
    if (ids.length === 0) continue
    if (TEXT_ARGS.has(port.argKey)) {
      const values = ids.map(id => {
        const el = getEl(id)
        return el?.kind === 'text' ? el.text : el?.kind === 'op' ? el.outputText ?? '' : ''
      })
      if (port.argKey === 'source_text') args.source_text = values.filter(Boolean).join('\n\n')
      else texts.push(...values)
      continue
    }
    refIds.push(...ids)
    args[port.argKey] = port.multi ? ids : ids[0]
  }
  if (spec.tool === 'analyze_video' || spec.tool === 'generate_image' || spec.tool === 'generate_video') {
    // A manually wired canvas must bind the same ordered sources to analysis
    // and generation. Otherwise a changed wire can silently swap two roles.
    const link = op.inputs.find(i => i.port === 'prompt_in' && i.fromOp)
    const upstream = link?.fromOp ? getEl(link.fromOp) : undefined
    const analysis = upstream?.kind === 'op' && upstream.tool === 'analyze_video' ? upstream : undefined
    const mismatch = { args, refIds, error: '参考图连线与用途不一致，请检查顺序' }
    if (spec.tool === 'generate_video' && analysis &&
        (analysis.args.reference_roles || 'reference_start' in args) && Number(analysis.args.duration) > 0 && Number(args.duration) > 0 &&
        Number(analysis.args.duration) !== Number(args.duration)) {
      return { args, refIds, error: '请将拆解节点的目标时长与视频时长设为一致' }
    }
    if (spec.tool === 'generate_video' || spec.tool === 'analyze_video') {
      const error = videoReferenceError(op, spec.tool === 'generate_video' ? analysis : undefined, resolved, getEl)
      if (error) return { args, refIds, error }
    }
    if (spec.tool === 'analyze_video' && args.reference_roles && Number(args.duration) > 0) {
      // Source-matched shots cover the exact cut, even when the provider renders a longer take.
      const last = [...String(args.direction || '').matchAll(/^Shot \d+ \[\d+(?:\.\d+)?-(\d+(?:\.\d+)?)s\]/gm)].at(-1)
      const target = args.reference_end == null ? Number(args.duration) : Number(args.reference_end) - Number(args.reference_start)
      if (last && Math.round(Number(last[1]) * 1000) !== Math.round(target * 1000)) {
        return { args, refIds, error: '请调整镜头时长，使总和等于成片时长' }
      }
    }
    if (analysis?.args.reference_roles &&
        (spec.tool === 'generate_image' || (spec.tool === 'generate_video' && analysis.args.mode !== 'first_frame'))) {
      const refs = resolvedPortIds(analysis, OP_BY_TOOL.analyze_video.inputs.find(p => p.key === 'refs')!, getEl)
      if (refs.length !== resolved.refs.length || refs.some((id, index) => id !== resolved.refs[index])) return mismatch
      if (args.reference_roles && args.reference_roles !== analysis.args.reference_roles) return mismatch
      args.reference_roles = analysis.args.reference_roles
    }
    if (args.reference_roles) {
      const roles = String(args.reference_roles).split(',').map(s => s.trim())
      const wires = op.inputs.filter(i => i.port === 'refs')
      if (wires.length !== roles.length) return mismatch
      const port = spec.inputs.find(p => p.key === 'refs')
      const expanded = wires.flatMap((input, i) => {
        const ids = resolveInput(input, port, getEl)
        const up = input.fromOp && getEl(input.fromOp)
        if (ids.length > 1 && roles[i] === 'presenter' && up && up.kind === 'op' && up.tool === 'talent_pack') {
          return ids.map(() => roles[i])
        }
        return [roles[i]]
      })
      if (expanded.length !== resolved.refs.length || expanded.length > VIRAL_REFERENCE_LIMIT || roles[0] !== 'product' ||
          roles.some((role, i) => roles.indexOf(role) < i && (roles[i - 1] !== role || !['product', 'presenter'].includes(role))) ||
          roles.length > VIRAL_REFERENCE_LIMIT || roles.some(role => !['product', 'look', 'continuity', 'scene', 'outfit', 'presenter', 'supporting'].includes(role)) ||
          roles.some((role, i) => ['look', 'continuity'].includes(role) && (roles[i - 1] !== 'product' || op.tool === 'generate_image')) ||
          (roles.includes('supporting') && (roles.at(-1) !== 'supporting' || roles.at(-2) !== 'presenter'))) return mismatch
      args.reference_roles = expanded.join(',')
    }
  }
  return (spec.compile ?? compilePrompt)({ op, spec, resolved, getEl, args, texts, refIds })
}

// Only args is a working copy. Keep the saved node untouched during previews and estimates.
interface RunContext {
  op: OpElement
  spec: OpSpec
  resolved: Record<string, string[]>
  getEl: GetEl
  args: OpElement['args']
  texts: string[]
  refIds: string[]
}

function compilePrompt({ op, spec, args, texts, refIds }: RunContext): OpRun {
  if (texts.length) {
    const key = promptKey(op.tool, args)
    const template = String(args[key] ?? '')
    // Match flowrun.buildArgs. Later markers in user copy are literal text.
    const handoff = args.market_app === 'product_detail' && (args.detail_review === true || args.market_stage === 'detail_direction')
    args[key] = handoff && texts.length === 1 && template.includes('{1}')
      ? template.replace('{1}', () => texts[0])
      : fillTemplate(template, texts)
  }
  if (op.skill?.instructions && spec.acceptsSkill) {
    const key = promptKey(op.tool, args)
    args[key] = [String(args[key] ?? ''), op.skill.instructions].join('\n\n').trim()
  }
  return { args, refIds: Array.from(new Set(refIds)) }
}

function compileText({ args, texts, resolved }: RunContext): OpRun {
  const { text, error } = renderText(args, texts)
  return { args: { ...args, template: text }, refIds: resolved.texts ?? [], ...(error ? { error } : {}) }
}

// Only the generic image node owns this policy. Presets, storyboards and
// video keyframes already bind their references to specific roles.
export function canvasImageReference(op: OpElement) {
  return op.tool === 'generate_image' && !op.ugcRole && !op.args.market_app &&
    !op.args.market_screen && !op.args.reference_roles && !op.args.media_tool
}

function compileImage(ctx: RunContext): OpRun {
  const { op, args, refIds, resolved } = ctx
  if (op.ugcRole) {
    const pair = op.ugcRole === 'pair' || op.ugcRole === 'continuity'
    if (resolved.refs.length !== (pair ? 2 : 1)) return { args, refIds, error: '请检查商品和人物参考图的连线' }
  }
  const run = compilePrompt(ctx)
  if (canvasImageReference(op)) {
    // Recompute at submission so rewiring and retries cannot reuse a stale binding.
    delete args.canvas_reference
    delete args.canvas_target
    delete args.reference_scope
    if (op.inputs.some(i => i.port === 'refs')) {
      if (!resolved.refs.length) return { ...run, error: '请检查参考图连线' }
      args.canvas_reference = true
      if (resolved.refs.length === 1 && !args.raw) {
        args.canvas_target = referenceScope(String(args.prompt ?? ''), op.args.reference_scope)
      }
    }
  }
  return run
}

function compileStory(ctx: RunContext): OpRun {
  const run = compileImage(ctx)
  if (run.error) return run
  const { args, refIds } = ctx
  const roles = args.market_refs ?? []
  if (refIds.length > 3 || roles.length !== refIds.length || new Set(roles).size !== roles.length ||
    roles.some((role: string) => !storyRoles.some(r => r.role === role))) {
    return { args, refIds, error: '请为参考图指定不同用途，角色、场景和道具各一张' }
  }
  return run
}

function compileLook(ctx: RunContext): OpRun {
  const { args, refIds, resolved, spec } = ctx
  const f = args.market_fields
  const keys = lookKeys(f)
  if (resolved.image.length !== 1 || resolved.refs.length !== keys.length - 1 || new Set(refIds).size !== keys.length) {
    return { args, refIds, error: spec.desc }
  }
  if (f.style === 'custom' && !f.settingRef && !f.setting?.trim()) return { args, refIds, error: '请描述场景或添加场景参考图' }
  if (['setting', 'product', 'pose', 'styling'].some(key => f[key]?.length > 500)) return { args, refIds, error: '每项描述最多 500 字' }
  args.market_refs = keys
  return compilePrompt(ctx)
}

function compileWig(ctx: RunContext): OpRun {
  const { args, refIds, resolved } = ctx
  const fields = args.market_fields
  const keys = wigKeys(fields, args.market_refs?.[0] === 'anchor_1')
  if (!resolved.image.length || resolved.refs.length !== keys.length - 1 || new Set(refIds).size !== keys.length) {
    if (wigDirections.some(role => fields[role + 'Ref'])) return { args, refIds, error: '在原有参考图后依次接入已启用的场景、姿势、服装图。' }
    return { args, refIds, error: fields.scenes ? '定妆照接原图，参考图依次接模特正面照和假发实拍图。' : '假发实拍接原图，参考图先接模特正面照，再按需接服装图。' }
  }
  if (fields.wigNotes.length > 500) return { args, refIds, error: '款式细节最多 500 字' }
  const error = wigDirectionError(fields)
  if (error) return { args, refIds, error }
  args.market_refs = keys
  return compilePrompt(ctx)
}

function compileTryOn(ctx: RunContext): OpRun {
  const { args, refIds, resolved } = ctx
  const clothes = resolved.refs
  const fail = (error: string) => ({ args, refIds, error })
  if (!resolved.image.length) return fail('请接入试穿人物照片')
  if (!clothes.length || clothes.length > 2) return fail('请接入一套服装，或按顺序接入上装和下装')
  if (args.market_framing === 'original' || args.market_scene === 'auto') delete args.market_scene
  if (args.market_scene && !tryOnScene.o!.includes(args.market_scene)) return fail('请选择拍摄场景')
  if (new Set(refIds).size !== refIds.length) return fail('试穿人物、上装和下装需要不同的图片')
  if (clothes.length === 2 && ['market_top_keep', 'market_bottom_keep'].some(key => {
    const v = nodeParamValue(args, key)
    return !Number.isInteger(v) || v < 10 || v > 100
  })) return fail('请将服装取用范围设在 10% 至 100% 之间')
  // The user may add or remove a garment after opening the form on the board.
  args.market_refs = ['primary', ...clothes.map(() => 'aux')]
  if (clothes.length === 1) {
    delete args.market_top_keep
    delete args.market_bottom_keep
  }
  return compilePrompt(ctx)
}

function compileTimeline(ctx: RunContext): OpRun {
  const { op, args, refIds, resolved, spec, getEl } = ctx
  if (!resolved.clips.length || (op.args.ugc_cutaway && !resolved.cutaway.length)) {
    return { args, refIds, error: op.args.ugc_cutaway ? '请连接商品特写' : '请添加视频片段' }
  }
  if (op.inputs.some(input => !resolveInput(input, spec.inputs.find(port => port.key === input.port), getEl).length)
    || refIds.some(id => getEl(id)?.kind !== 'video') || resolved.soundtrack.length > 1) {
    return { args, refIds, error: '视频素材已失效，请重新连接' }
  }
  // Preserve the scalar output of existing single-insert projects.
  if (resolved.cutaway.length === 1) args.cutaway = resolved.cutaway[0]
  return compilePrompt(ctx)
}

// Used by both canvas pricing and submission. Imported projects may have no
// media metadata, so preserve the original duration saved with the recipe.
export function fixedVideoReference(args: OpElement['args'], video?: BoardElement) {
  const target = Math.min(15, Math.max(4, Number(args.duration) || 5))
  const source = (video?.kind === 'video' && video.duration) || Number(args.reference_source_seconds)
  return {
    ...(source > 0 ? { reference_source_seconds: source } : {}),
    reference_video_seconds: Math.min(target, Math.max(2, source || Number(args.reference_video_seconds) || target)),
  }
}

function compileVideo(ctx: RunContext): OpRun {
  const { op, args, refIds, resolved, getEl } = ctx
  if (op.ugcRole && (resolved.first.length !== 1 || op.reviewedFrameId !== resolved.first[0])) {
    return { args, refIds, error: '请先在 UGC 中核对首帧' }
  }
  const run = compilePrompt(ctx)
  if (!args.market_app && !args.reference_roles && resolved.last.length && (!resolved.first.length || resolved.ref_videos.length)) {
    return { ...run, error: '尾帧需要搭配首帧使用，不能同时连接参考视频' }
  }
  // Motion is prepended after merging upstream text and the attached skill.
  const first = getEl(String(args.first_frame ?? ''))
  const shot = first && 'meta' in first ? first.meta?.shot : undefined
  if (shot?.motion) args.prompt = [shot.motion, String(args.prompt ?? '')].filter((t) => t.trim()).join('. ')
  if (args.duration != null) args.duration = Number(args.duration) || 5
  if (args.reference_roles && args.reference_end == null && resolved.ref_videos.length === 1) {
    Object.assign(args, fixedVideoReference(args, getEl(resolved.ref_videos[0])))
  }
  return run
}

// Preview pending notes without running a node or modifying the downstream prompt.
// Use the ordinary input ordering, placeholders and skill merge for the last step.
export function directorPreview(op: OpElement, getEl: GetEl) {
  const spec = opSpecFor(op)
  if (spec?.inspector === 'director') {
    const run = buildOpRuns(op, getEl)[0]
    return run.error || String(run.args.template)
  }
  if (!spec?.acceptsSkill) return
  const projected = new Map<string, BoardElement>()
  for (const id of upstreamOpIds(op, getEl)) {
    const note = getEl(id)
    if (note?.kind !== 'op' || opSpecFor(note)?.inspector !== 'director') continue
    const run = buildOpRuns(note, getEl)[0]
    if (run.error) return run.error
    const output = id + ':preview'
    projected.set(output, { ...note, id: output, kind: 'text', text: run.args.template })
    projected.set(id, { ...note, outputIds: [output], pick: output })
  }
  if (!projected.size) return
  const run = buildOpRuns(op, id => projected.get(id) ?? getEl(id))[0]
  return String(run.args[promptKey(op.tool, run.args)] || '')
}

function stableJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableJson).join(',')}]`
  if (v && typeof v === 'object') {
    return `{${Object.keys(v as object).sort().map((k) => `${JSON.stringify(k)}:${stableJson((v as any)[k])}`).join(',')}}`
  }
  return JSON.stringify(v ?? null)
}

/** Sign the resolved inputs and parameters to detect changes since the last successful run. */
export function opSignature(op: OpElement, getEl: GetEl): string {
  const spec = opSpecFor(op)
  // Text cards are edited in place. Keying only by ID would silently skip changed prompts.
  const inputs = spec ? spec.inputs.map((p) => resolvedPortIds(op, p, getEl).map((id) => {
    const el = getEl(id)
    return el?.kind === 'text' ? [id, el.text] : el?.kind === 'op' ? [id, el.outputText] : id
  })) : []
  const captions = spec?.timeline && op.inputs.some(i => i.subtitle)
    ? op.inputs.map(i => i.subtitle ?? '') : undefined
  // Append optional tracks without invalidating older projects that never used them.
  if (op.tool === 'analyze_video' && !inputs.at(-1)?.length) inputs.pop()
  if (spec?.timeline) {
    while (inputs.length > (op.args.ugc_cutaway ? 2 : 1) && !inputs.at(-1)?.length) inputs.pop()
  }
  const edits = spec?.timeline && op.inputs.some(i => i.edit)
    ? op.inputs.map(i => i.edit ?? null) : undefined
  return stableJson({ i: inputs, a: op.args, ...(edits ? { edits } : {}), ...(captions ? { captions } : {}), ...(op.skill ? { skill: op.skill } : {}) })
}

export function isStale(op: OpElement, getEl: GetEl): boolean {
  return op.status === 'success' && !!op.runSig && op.runSig !== opSignature(op, getEl)
}

/** Run prerequisites that have never succeeded, have changed parameters or have no usable output. */
export function needsRun(op: OpElement, getEl: GetEl): boolean {
  const changed = (o: OpElement) => o.status !== 'success' || isStale(o, getEl)
    || (opOutputKind(o) !== null && !pickedOutput(o, getEl))
  if (changed(op)) return true
  // The selected video ID is unchanged until a revised upstream shot has actually run.
  // Cost estimation, run preparation and direct canvas runs must agree on that dependency.
  if (!OP_BY_TOOL[op.tool]?.trackUpstream) return false
  const seen = new Set([op.id])
  const queue = [op]
  for (const step of queue) for (const link of step.inputs) {
    if (!link.fromOp || seen.has(link.fromOp)) continue
    seen.add(link.fromOp)
    const parent = getEl(link.fromOp)
    if (parent?.kind !== 'op' || changed(parent)) return true
    queue.push(parent)
  }
  return false
}

export function upstreamOpIds(op: OpElement, getEl: GetEl): string[] {
  const ids: string[] = []
  for (const i of op.inputs) if (i.fromOp && getEl(i.fromOp)?.kind === 'op' && !ids.includes(i.fromOp)) ids.push(i.fromOp)
  return ids
}

/**
 * Subscribe the card only to its own node, upstream nodes reached via fromOp and their inputs and
 * outputs. These determine dirty state, prerequisite count, pricing, selection and composite shots.
 */
export function opDependencies(op: OpElement, getEl: GetEl): (BoardElement | undefined)[] {
  const deps: (BoardElement | undefined)[] = [getEl(op.id)]
  const seen = new Set([op.id])
  const queue = [op]
  for (const o of queue) {
    for (const id of o.outputIds) deps.push(getEl(id))
    for (const i of o.inputs) {
      if (i.elementId) deps.push(getEl(i.elementId))
      if (!i.fromOp || seen.has(i.fromOp)) continue
      seen.add(i.fromOp)
      const up = getEl(i.fromOp)
      deps.push(up)
      if (up?.kind === 'op') queue.push(up)
    }
  }
  return deps
}

export function downstreamOpIds(opId: string, elements: BoardElement[]): string[] {
  return elements.filter((e): e is OpElement => e.kind === 'op' && e.inputs.some((i) => i.fromOp === opId)).map((e) => e.id)
}

/** Check for a cycle by tracing inputs and outputs upstream from source to find targetOp. */
export function wouldCycle(targetOpId: string, sourceId: string, elements: BoardElement[]): boolean {
  const byId = new Map(elements.map((e) => [e.id, e]))
  const producer = new Map<string, string>()
  for (const e of elements) if (e.kind === 'op') for (const o of e.outputIds) producer.set(o, e.id)
  const seen = new Set<string>()
  const stack = [sourceId]
  while (stack.length) {
    const id = stack.pop()!
    if (id === targetOpId) return true
    if (seen.has(id)) continue
    seen.add(id)
    const el = byId.get(id)
    if (el?.kind === 'op') {
      for (const i of el.inputs) stack.push(i.fromOp ?? i.elementId)
    } else if (producer.has(id)) {
      stack.push(producer.get(id)!)
    }
  }
  return false
}

export function invalidatedArgs(op: OpElement, port?: string, inputs?: OpInput[]): OpElement['args'] {
  return opSpecFor(op)?.rewire?.(op, port, inputs) ?? op.args
}

function rewireEdit(op: OpElement, port?: string) {
  // Product descriptions and locked masks belong to the original image. Discard them when it changes.
  if (!port || port === 'image') {
    return Object.fromEntries(Object.entries(op.args).filter(([k]) => k !== 'keep_spec' && k !== 'lock_mask_url'))
  }
  if (op.args.market_framing && port === 'refs') return { ...op.args, market_top_keep: 100, market_bottom_keep: 100 }
  return op.args
}

// Changing the reference invalidates the full analysis. Changing the target invalidates only target-specific notes.
function rewireTransfer(op: OpElement, port?: string) {
  const drop = port === 'target' ? ['preserve_spec', 'cache_target'] : ['attribute_spec', 'preserve_spec', 'ignore', 'reference_crop_url', 'cache_ref', 'cache_target']
  return Object.fromEntries(Object.entries(op.args).filter(([k]) => !drop.includes(k)))
}

/**
 * Prefer a matching free or multi-value port. Next append to a batch port. Replace the first compatible
 * connection only as a last resort.
 */
export function pickPort(op: OpElement, kind: PortKind, mask = false): PortSpec | undefined {
  const spec = opSpecFor(op)
  if (!spec) return undefined
  const compatible = spec.inputs.filter((p) => p.accepts.includes(kind))
  const masks = mask ? compatible.filter((p) => p.mask) : []
  const ok = masks.length ? masks : compatible
  return ok.find((p) => p.multi || !op.inputs.some((i) => i.port === p.key))
    ?? ok.find((p) => p.batch)
    ?? ok[0]
}

/** Whether the port accepts multiple or batched connections. */
export function portAcceptsMany(port: PortSpec): boolean {
  return !!(port.multi || port.batch)
}


/**
 * A required OpElement.needs slot is filled only by an external connection. A try-on reference port may
 * have an internal talent connection and still require a garment.
 */
export function unmetNeeds(op: OpElement): NonNullable<OpElement['needs']> {
  if (!op.needs?.length) return []
  return op.needs.filter((n) => !op.inputs.some((i) => i.port === n.port && (i.elementId || i.fromOp) &&
    (n.slot ? n.slot === i.slot : !(i.fromOp && n.internal.includes(i.fromOp)))))
}

// Manual connections and shared uploads must keep reference images in prompt order.
export function connectInput(op: OpElement, input: OpInput, many: boolean, slot?: string) {
  const inputs = many ? [...op.inputs] : op.inputs.filter((i) => i.port !== input.port)
  const needs = many ? unmetNeeds(op) : op.needs ?? []
  const need = needs.find((n) => n.port === input.port && n.slot && (!slot || slot === n.slot))
  if (need) {
    // Indices include missing slots. Filling the model before the garment
    // must still place both before an already connected first result.
    const index = need.index
    const at = index == null ? inputs.length : index - unmetNeeds(op).filter((n) => n.index != null && n.index < index).length
    inputs.splice(at, 0, { ...input, slot: need.slot })
  } else inputs.push(input)
  return { inputs, args: invalidatedArgs(op, input.port, inputs) }
}
