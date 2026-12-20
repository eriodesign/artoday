import { OP_BY_TOOL, acceptsOutput, opSpecFor, opOutputKind, opTitle, resolveInput, type PortKind } from '@/lib/opNodes'
import type { BoardElement, OpElement } from '@/types/board'

/**
 * A recipe stores AI nodes, settings and connections with external inputs as slots. Assign selected
 * assets in order and wire internal ports to follow selected upstream outputs.
 */

export interface RecipeInput {
  key: string
  label: string
  kind: PortKind
  /** This slot accepts a character or presenter from the talent library. */
  person?: boolean
  /** Can stay empty: its links are dropped when nothing is bound (video entry dialog). */
  optional?: boolean
}

export interface RecipeLink {
  edit?: import('./timeline').ClipEdit
  subtitle?: string
  port: string
  /** in:<slot key> | op:<node ref> */
  from: string
}

export interface RecipeNode {
  skill?: OpElement['skill']
  collapsed?: boolean
  drama?: import('./drama').DramaDraft
  ugc?: import('./ugcVideo').UgcDraft
  ugcRole?: import('./ugcVideo').UgcRole
  ref: string
  tool: string
  /** Optional node name, defaulting to the type label. */
  name?: string
  args: Record<string, any>
  dx: number
  dy: number
  links: RecipeLink[]
  /** Display a Chinese explanation below the English prompt on the card. Exclude it from model requests. */
  note?: string
}

/** Template categories for common commerce tasks. */
export const TEMPLATE_CATEGORIES = ['基础创作', '商品视觉', '营销推广', '创意生图', '主图', '详情页', '海报推广', '模特与服装', '改图与批量', '视频', '演示与文档', '流程工具', '我的应用'] as const
export type TemplateCategory = (typeof TEMPLATE_CATEGORIES)[number]

export interface Recipe {
  id: string
  name: string
  desc: string
  category?: TemplateCategory
  builtin?: boolean
  marketForm?: boolean
  /** Server ID of a personal template. */
  templateId?: string
  skillSnapshot?: OpElement['skill']
  publication?: 'draft' | 'published'
  sourceAppId?: string
  /** Guidance after applying the recipe, such as unfilled parameters. */
  hint?: string
  /**
   * Reason this recipe requires the canvas, such as unsupported iteration over previous outputs. Omit it
   * from template forms.
   */
  canvasOnly?: string
  inputs: RecipeInput[]
  nodes: RecipeNode[]
  /**
   * Form settings from the app editor control visibility, labels, choices and required fields. Use
   * defaults where unspecified.
   */
  form?: RecipeFormConfig
}

export interface RecipeFormConfig {
  /** Keyed by nodeRef.parameterKey. */
  fields?: Record<string, { show?: boolean; label?: string; hint?: string; options?: string[]; required?: boolean }>
  /** Keyed by slot. */
  slots?: Record<string, { label?: string; hint?: string; optional?: boolean }>
  /** Keyed by the ref of the prompt template node that needs text. */
  texts?: Record<string, { label?: string; hint?: string; required?: boolean }>
}

/** Allow room for outputs between dependent nodes. */
const STEP = 820

/** Position of the second row in a two-row layout. */
const ROW = 760

const KEEP_ONLY_HAIR = 'Edit image 1 in place. Keep ONLY the hair (the wig) exactly as it is: same position, size, outline, colour and every strand. '
  + 'Replace everything else (face, skin, neck, body, clothing and background) with flat pure green #00FF00. '
  + 'Do not move, resize, restyle or recolour the hair. Same framing as image 1.'
const FILL_NEW_MODEL = 'Image 1 is image 2 with only the hair kept in place and everything else replaced by flat green. '
  + 'Repaint ALL the green areas to complete the photo: a new model ({1}) wearing this exact hair, '
  + 'with the same head angle, pose, body and hand positions, framing, background and lighting as image 2. '
  + 'Keep every non-green pixel exactly where it is and unchanged. Photorealistic, no text, no watermark.'
const KEEP_ONLY_PRODUCT = 'Edit image 1 in place. Keep ONLY the product exactly as it is: same position, size, outline, colours, logo and printed text. '
  + 'Replace everything else with flat pure green #00FF00. Do not move, resize or redraw the product. Same framing as image 1.'

export const BUILTIN_RECIPES: Recipe[] = [
  {
    id: 'model_swap_locked',
    category: '模特与服装',
    name: '换模特 · 头发像素锁定（可拆解）',
    desc: '只留头发 → 转遮罩 → 放到幕布 → 补画新模特 → 收缩羽化遮罩 → 原图头发贴回',
    hint: '在「新模特」节点里写新模特的样子；想锁服装就把「只留头发」「补画新模特」提示词里的 hair 改成 outfit。每一步的结果都在画布上，改哪一步就只重跑哪一步和它的下游',
    builtin: true,
    inputs: [{ key: 'photo', label: '原图', kind: 'image' }],
    nodes: [
      { ref: 'n1', name: '只留头发', tool: 'edit_image', args: { mode: 'edit', raw: true, instruction: KEEP_ONLY_HAIR }, dx: 0, dy: 0, links: [{ port: 'image', from: 'in:photo' }] },
      { ref: 'n2', name: '头发遮罩', tool: 'key_mask', args: { output: 'mask' }, dx: STEP, dy: 0, links: [{ port: 'image', from: 'op:n1' }] },
      { ref: 'n3', name: '原图头发放到绿幕', tool: 'place_on_screen', args: { color: 'green' }, dx: STEP * 2, dy: 0, links: [{ port: 'image', from: 'in:photo' }, { port: 'mask', from: 'op:n2' }] },
      {
        ref: 'n4', name: '补画新模特', tool: 'edit_image', args: { mode: 'edit', raw: true, instruction: FILL_NEW_MODEL }, dx: STEP * 3, dy: 0,
        links: [{ port: 'image', from: 'op:n3' }, { port: 'refs', from: 'in:photo' }, { port: 'prompt_in', from: 'op:n0' }],
      },
      { ref: 'n0', name: '新模特', tool: 'prompt_template', args: { template: '30 多岁的黑人女性，自然淡妆' }, dx: STEP * 3, dy: ROW, links: [] },
      { ref: 'n5', name: '收缩羽化遮罩', tool: 'mask_adjust', args: { grow: -10, feather: 8, threshold: 0, invert: false }, dx: STEP * 2, dy: ROW, links: [{ port: 'image', from: 'op:n2' }] },
      {
        ref: 'n6', name: '贴回原图头发', tool: 'composite', args: { opacity: 100, align_min: 0.6, size: 'overlay' }, dx: STEP * 4, dy: 0,
        links: [{ port: 'base', from: 'op:n4' }, { port: 'overlay', from: 'in:photo' }, { port: 'mask', from: 'op:n5' }],
      },
    ],
  },
  {
    id: 'product_bg_locked',
    category: '改图与批量',
    name: '商品换背景 · 像素锁定（可拆解）',
    desc: '只留商品 → 转遮罩；原图换背景 → 收缩羽化遮罩 → 原图商品贴回',
    hint: '在「新背景」节点里写新背景；商品的文字、Logo 最后由原图像素贴回，不会被模型改写',
    builtin: true,
    inputs: [{ key: 'photo', label: '商品图', kind: 'image' }],
    nodes: [
      { ref: 'n1', name: '只留商品', tool: 'edit_image', args: { mode: 'edit', raw: true, instruction: KEEP_ONLY_PRODUCT }, dx: 0, dy: 0, links: [{ port: 'image', from: 'in:photo' }] },
      { ref: 'n2', name: '商品遮罩', tool: 'key_mask', args: { output: 'mask' }, dx: STEP, dy: 0, links: [{ port: 'image', from: 'op:n1' }] },
      { ref: 'n0', name: '新背景', tool: 'prompt_template', args: { template: '洒满晨光的大理石浴室台面' }, dx: 0, dy: ROW, links: [] },
      {
        ref: 'n3', name: '换背景', tool: 'edit_image',
        args: { mode: 'edit', instruction: '把背景换成{1}，商品的位置、大小、角度完全不变，补上自然的接触阴影' },
        dx: STEP, dy: ROW, links: [{ port: 'image', from: 'in:photo' }, { port: 'prompt_in', from: 'op:n0' }],
      },
      { ref: 'n4', name: '收缩羽化遮罩', tool: 'mask_adjust', args: { grow: -4, feather: 4, threshold: 0, invert: false }, dx: STEP * 2, dy: 0, links: [{ port: 'image', from: 'op:n2' }] },
      {
        ref: 'n5', name: '贴回原图商品', tool: 'composite', args: { opacity: 100, align_min: 0.5, size: 'overlay' }, dx: STEP * 3, dy: ROW / 2,
        links: [{ port: 'base', from: 'op:n3' }, { port: 'overlay', from: 'in:photo' }, { port: 'mask', from: 'op:n4' }],
      },
    ],
  },
  {
    id: 'reverse_rewrite',
    category: '流程工具',
    name: '反推 → 改写提示词 → 重新生成',
    desc: '视觉模型反推画面 → 模板里改风格 → 用改好的提示词生图',
    hint: '在「提示词模板」里改 {1} 前后的文字；生成节点打开了「原样发送」，模板输出就是模型收到的提示词',
    builtin: true,
    inputs: [{ key: 'image', label: '参考图', kind: 'image' }],
    nodes: [
      { ref: 'n1', name: '反推提示词', tool: 'analyze_image', args: { task: 'reverse_prompt' }, dx: 0, dy: 0, links: [{ port: 'image', from: 'in:image' }] },
      { ref: 'n2', name: '改写风格', tool: 'prompt_template', args: { template: '{1}\n\nRe-imagine it as a minimalist Japanese editorial photo, muted palette, soft window light.' }, dx: STEP, dy: 0, links: [{ port: 'texts', from: 'op:n1' }] },
      { ref: 'n3', tool: 'generate_image', args: { prompt: '', raw: true, aspect_ratio: '3:4', resolution: '2K', count: 1 }, dx: STEP * 2, dy: 0, links: [{ port: 'prompt_in', from: 'op:n2' }] },
    ],
  },
  {
    id: 'story_film',
    category: '视频',
    name: '分镜短片 · 一键成片',
    desc: '一句创意 → 角色一致的多镜头关键帧 → 逐镜头生成视频 → 拼接成片',
    hint: '先在「分镜短片」节点写一句创意；视频按镜头逐段生成，镜头越多费用越高',
    builtin: true,
    inputs: [{ key: 'cast', label: '角色 / 商品参考（可选）', kind: 'image', person: true }],
    nodes: [
      {
        ref: 'n1',
        tool: 'storyboard',
        args: { brief: '', shots: 3, aspect_ratio: '16:9' },
        dx: 0,
        dy: 0,
        links: [{ port: 'refs', from: 'in:cast' }],
      },
      {
        ref: 'n2',
        tool: 'generate_video',
        args: { prompt: 'cinematic, consistent characters and lighting', duration: '5', resolution: '720p', aspect_ratio: '16:9', camera: 'auto', motion: 'medium', generate_audio: false },
        dx: 0,
        dy: 760,
        links: [{ port: 'first', from: 'op:n1' }],
      },
      {
        ref: 'n3',
        tool: 'concat_video',
        args: { fps: 30 },
        dx: 0,
        dy: 1520,
        links: [{ port: 'clips', from: 'op:n2' }],
      },
    ],
  },
  {
    id: 'product_poster',
    category: '海报推广',
    name: '商品海报 · 文字逐字渲染',
    desc: '商品图 → 抠出透明商品 → 按卖点生成带标题文字的海报',
    hint: '在「生成图像」节点的「画面文字」里填标题 / 卖点，模型会逐字渲染',
    builtin: true,
    inputs: [{ key: 'product', label: '商品图', kind: 'image' }],
    nodes: [
      {
        ref: 'n1',
        tool: 'edit_image',
        args: { mode: 'remove_bg', instruction: '' },
        dx: 0,
        dy: 0,
        links: [{ port: 'image', from: 'in:product' }],
      },
      {
        ref: 'n2',
        tool: 'generate_image',
        args: { prompt: 'Premium commercial product poster: the product from the reference image as the hero, clean layout with generous negative space for the headline, soft studio lighting, refined colour palette', text: '', aspect_ratio: '3:4', resolution: '2K', count: 1 },
        dx: STEP,
        dy: 0,
        links: [{ port: 'refs', from: 'op:n1' }],
      },
    ],
  },
  {
    id: 'hair_hifi',
    category: '模特与服装',
    name: '换发型 · 高保真',
    desc: '目标照 + 发型参考 → 分析发质并迁移 → 4K 高清放大',
    builtin: true,
    inputs: [
      { key: 'target', label: '目标照', kind: 'image' },
      { key: 'reference', label: '发型参考', kind: 'image' },
    ],
    nodes: [
      {
        ref: 'n1',
        tool: 'reference_transfer',
        args: { aspect: 'hair', instruction: '只换发型，脸、妆容、衣服、背景完全不变', candidates: 1, analyze: true },
        dx: 0,
        dy: 0,
        links: [{ port: 'target', from: 'in:target' }, { port: 'reference', from: 'in:reference' }],
      },
      {
        ref: 'n2',
        tool: 'edit_image',
        args: { mode: 'upscale', resolution: '4K', instruction: '保持内容完全一致，增强发丝与皮肤的真实细节' },
        dx: STEP,
        dy: 0,
        links: [{ port: 'image', from: 'op:n1' }],
      },
    ],
  },
  {
    id: 'outfit_video',
    category: '视频',
    name: '模特换装 + 展示视频',
    desc: '模特图 + 服装参考 → 换装 → 9:16 走秀展示短视频',
    builtin: true,
    inputs: [
      { key: 'model', label: '模特图', kind: 'image' },
      { key: 'outfit', label: '服装参考', kind: 'image' },
    ],
    nodes: [
      {
        ref: 'n1',
        tool: 'reference_transfer',
        args: { aspect: 'outfit', instruction: '只换服装，人物、姿势、背景不变', candidates: 1, analyze: true },
        dx: 0,
        dy: 0,
        links: [{ port: 'target', from: 'in:model' }, { port: 'reference', from: 'in:outfit' }],
      },
      {
        ref: 'n2',
        tool: 'generate_video',
        args: { prompt: '模特自然转身展示服装，面料随动作轻微摆动，镜头缓慢推进，柔和棚拍光', duration: 5, aspect_ratio: '9:16', generate_audio: false },
        dx: STEP,
        dy: 0,
        links: [{ port: 'first', from: 'op:n1' }],
      },
    ],
  },
  {
    id: 'product_scene',
    category: '海报推广',
    name: '商品场景图 + 种草文案',
    desc: '商品图 → 生活方式场景图 → 提炼卖点 → 小红书文案',
    builtin: true,
    inputs: [{ key: 'product', label: '商品图', kind: 'image' }],
    nodes: [
      {
        ref: 'n1',
        tool: 'edit_image',
        args: { mode: 'edit', instruction: '保持商品外观、文字与比例完全不变，放进高级感生活方式场景，自然窗光，商业摄影质感' },
        dx: 0,
        dy: 0,
        links: [{ port: 'image', from: 'in:product' }],
      },
      {
        ref: 'n2',
        tool: 'analyze_image',
        args: { task: 'selling_points' },
        dx: STEP,
        dy: 0,
        links: [{ port: 'image', from: 'op:n1' }],
      },
      {
        ref: 'n3',
        tool: 'generate_text',
        args: { instruction: '根据卖点写一篇小红书种草笔记，口语化，带 emoji 和话题标签', style: 'xiaohongshu' },
        dx: STEP * 2 - 120,
        dy: 0,
        links: [{ port: 'source', from: 'op:n2' }],
      },
    ],
  },
  {
    id: 'pick_best',
    category: '流程工具',
    name: '多版对比挑最佳',
    desc: '一次生成 3 版 → 一次调用打分 → 最高分自动设为选用',
    hint: '在「生成图像」节点里改画面描述，再运行整条流程',
    builtin: true,
    inputs: [{ key: 'ref', label: '参考图（可选）', kind: 'image' }],
    nodes: [
      {
        ref: 'n1',
        tool: 'generate_image',
        args: { prompt: '电商主图：参考图里的商品原样不变，干净的浅色棚拍背景，柔和光线，商品居中、清晰', aspect_ratio: '1:1', count: 3 },
        dx: 0,
        dy: 0,
        links: [{ port: 'refs', from: 'in:ref' }],
      },
      {
        ref: 'n2',
        tool: 'rank_candidates',
        args: { aspect: 'custom', criteria: '' },
        dx: 0,
        dy: 440,
        links: [{ port: 'candidates', from: 'op:n1' }],
      },
    ],
  },
]


/**
 * Commerce templates use editable canvas nodes. Each step can run independently. Show cost estimates on
 * individual steps and Run All.
 */
const KEEP_PRODUCT = 'Keep the product from the reference image exactly: same shape, colours, logo, printed text and proportions. '
const MAIN_SHOTS: Array<[string, string, string]> = [
  ['m1', '封面主图', 'E-commerce cover main image, 1:1: the product as the hero, centred, filling about 70% of the frame, on a clean light studio background with a soft contact shadow, crisp commercial lighting. No text, no props. '],
  ['m2', '场景主图', 'E-commerce lifestyle main image, 1:1: the product in a realistic, tasteful usage scene that matches its category, natural light, shallow depth of field, the product clearly the subject. No text. '],
  ['m3', '卖点主图', 'E-commerce selling-point main image, 1:1: the product on the right two thirds, a clean area on the left for the headline, subtle graphic accents. Render this exact headline text: "{1}". '],
  ['m4', '细节主图', 'E-commerce detail main image, 1:1: an extreme close-up macro of the product showing material, texture and craftsmanship, studio lighting. No text. '],
]

export const COMMERCE_RECIPES: Recipe[] = [
  {
    id: 'text_image', category: '创意生图', name: '文字生图', builtin: true,
    desc: '写下主体、场景和光线，生成一张或多张原创画面。',
    inputs: [],
    nodes: [{ ref: 'g', tool: 'generate_image', args: { prompt: '', aspect_ratio: '3:4', count: 1, resolution: '2K' }, dx: 0, dy: 0, links: [] }],
  },
  {
    id: 'style_study', category: '创意生图', name: '参考风格生图', builtin: true,
    desc: '分别上传主体和风格参考图，用参考图的配色与光线重新表现主体。',
    inputs: [{ key: 'subject', label: '主体原图', kind: 'image' }, { key: 'style', label: '风格参考图', kind: 'image' }],
    form: { fields: { 'g.prompt': { show: true, label: '风格要求' } } },
    nodes: [{ ref: 'g', tool: 'generate_image', args: { raw: true, prompt: '以图 1 为唯一主体，保留形状、细节与标识。仅从图 2 提取光线、颜色和笔触，不引入图 2 的人物、商品和文字。', aspect_ratio: '3:4', count: 1 }, dx: 0, dy: 0,
      links: [{ port: 'refs', from: 'in:subject' }, { port: 'refs', from: 'in:style' }] }],
  },
  {
    id: 'concept_series', category: '创意生图', name: '概念图三稿', builtin: true,
    desc: '同一份创意简报，分别探索实景摄影、纸雕插画和微缩模型三种视觉方向。',
    inputs: [],
    form: { texts: { brief: { required: true, hint: '例如，雨后森林里的玻璃温室，温暖、安静，画面不加文字' } } },
    nodes: [
      { ref: 'brief', name: '创意简报', tool: 'prompt_template', args: { template: '' }, dx: 0, dy: 0, links: [] },
      ...['自然光实景摄影', '分层纸雕插画', '微缩模型摄影'].map((style, i) => ({
        ref: 'g' + i, name: style, tool: 'generate_image', args: { raw: true, prompt: '{1}。视觉风格采用' + style + '，保持主体与构图一致。', aspect_ratio: '3:4', count: 1 },
        dx: STEP, dy: i * ROW, links: [{ port: 'prompt_in', from: 'op:brief' }],
      })),
    ],
  },
  {
    id: 'text_video', category: '视频', name: '文字生视频', builtin: true,
    desc: '用一句镜头描述制作短片，设置运镜、时长和画幅。需选择支持文生视频的模型。',
    inputs: [],
    nodes: [{ ref: 'v', tool: 'generate_video', args: { prompt: '', duration: '5', aspect_ratio: '16:9', generate_audio: false }, dx: 0, dy: 0, links: [] }],
  },
  {
    id: 'photo_motion', category: '视频', name: '照片微动', builtin: true,
    desc: '以照片为首帧，固定机位，让光影、发丝或环境产生细微变化。',
    inputs: [{ key: 'photo', label: '首帧照片', kind: 'image' }],
    nodes: [{ ref: 'v', tool: 'generate_video', args: { prompt: '机位固定，主体外形与原图一致。柔和的光影掠过画面，环境轻微摆动，平稳收尾。', camera: 'static', motion: 'subtle', duration: '5', aspect_ratio: '9:16', generate_audio: false }, dx: 0, dy: 0, links: [{ port: 'first', from: 'in:photo' }] }],
  },
  {
    id: 'shot_plan', category: '视频', name: '短片分镜预演', builtin: true,
    desc: '先生成一组分镜关键帧，在画布上选定构图后，再决定哪些镜头需要做成视频。',
    canvasOnly: '分镜帧需在画布中逐张确认',
    inputs: [{ key: 'refs', label: '角色或商品图（可选）', kind: 'image' }],
    nodes: [{ ref: 'plan', tool: 'storyboard', args: { brief: '', shots: 4, aspect_ratio: '16:9' }, dx: 0, dy: 0, links: [{ port: 'refs', from: 'in:refs' }] }],
  },
  {
    id: 'main_image_set',
    category: '主图',
    name: '产品主图 · 4 张套图',
    desc: '商品图 → 封面、场景、卖点（带标题字）、细节特写四张 1:1 主图，商品原样不变',
    hint: '在「卖点文字」里写主图标题；四张主图各是一个节点，不满意哪张就只重跑哪张',
    builtin: true,
    inputs: [{ key: 'product', label: '商品图', kind: 'image' }],
    nodes: [
      // In testing, referencing the original product photo matched the cutout workflow with four calls instead of five.
      { ref: 't1', name: '卖点文字', tool: 'prompt_template', args: { template: '轻盈透气 · 一整天不闷热' }, dx: 0, dy: ROW, links: [] },
      ...MAIN_SHOTS.map(([ref, name, prompt], i) => ({
        ref, name, tool: 'generate_image',
        args: { prompt: KEEP_PRODUCT + prompt, raw: true, aspect_ratio: '1:1', resolution: '2K', count: 1 },
        dx: STEP * (1 + (i % 2)), dy: Math.floor(i / 2) * ROW,
        links: [{ port: 'refs', from: 'in:product' }, ...(ref === 'm3' ? [{ port: 'prompt_in', from: 'op:t1' }] : [])],
      })),
    ],
  },
  {
    id: 'white_main',
    category: '主图',
    name: '白底主图（亚马逊 / 淘宝）',
    desc: '商品图 → 抠图 → 按比例居中放到 2000×2000 纯白画布，商品占 85%（像素级确定，排版这步免费）',
    hint: '「白底排版」节点里可以改尺寸、占比和底色；落地商品（鞋、包）把对齐改成「落地」',
    builtin: true,
    inputs: [{ key: 'product', label: '商品图', kind: 'image' }],
    nodes: [
      { ref: 'c1', name: '抠出商品', tool: 'edit_image', args: { mode: 'remove_bg', instruction: '' }, dx: 0, dy: 0, links: [{ port: 'image', from: 'in:product' }] },
      { ref: 'f1', name: '白底排版', tool: 'fit_canvas', args: { width: 2000, height: 2000, fill: 0.85, align: 'center', background: '#FFFFFF' }, dx: STEP, dy: 0, links: [{ port: 'image', from: 'op:c1' }] },
    ],
  },
  {
    id: 'sku_layout',
    category: '主图',
    name: 'SKU 套版 · 统一母版',
    desc: '一张做好的母版 + 一组不同商品 / 颜色 → 每个商品套进同一个版式，风格统一',
    hint: '把所有 SKU 商品图都连到「套版」节点的原图端口，会逐张运行；母版连到参考图',
    builtin: true,
    inputs: [{ key: 'master', label: '母版（参考版式）', kind: 'image' }, { key: 'products', label: 'SKU 商品图', kind: 'image' }],
    nodes: [
      { ref: 'e1', name: '套版', tool: 'edit_image', args: { mode: 'copy_layout', instruction: '保持母版的版式、背景、光线、文字位置和配色，只把商品换成原图里的商品', text: '', text_style: '' }, dx: 0, dy: 0, links: [{ port: 'image', from: 'in:products' }, { port: 'refs', from: 'in:master' }] },
    ],
  },
  {
    id: 'promo_banner',
    category: '海报推广',
    name: '活动推广图',
    desc: '商品图 + 活动信息 → 抠图 → 带活动标题和利益点的推广图（文字逐字渲染）',
    hint: '在「活动信息」里写标题、时间、利益点；比例在生成节点里改（横幅 16:9、竖版 3:4、方图 1:1）',
    builtin: true,
    inputs: [{ key: 'product', label: '商品图', kind: 'image' }],
    nodes: [
      { ref: 'c1', name: '抠出商品', tool: 'edit_image', args: { mode: 'remove_bg', instruction: '' }, dx: 0, dy: 0, links: [{ port: 'image', from: 'in:product' }] },
      { ref: 't1', name: '活动信息', tool: 'prompt_template', args: { template: '双 11 狂欢 · 全场 5 折起 · 11.1–11.11' }, dx: 0, dy: ROW, links: [] },
      {
        ref: 'g1', name: '推广图', tool: 'generate_image',
        args: { prompt: KEEP_PRODUCT + 'Promotional sales banner for an e-commerce campaign: the product as the hero, bold festive but tasteful layout, strong typographic hierarchy. Render this exact text, nothing else: "{1}".', raw: true, aspect_ratio: '16:9', resolution: '2K', count: 1 },
        dx: STEP, dy: 0, links: [{ port: 'refs', from: 'op:c1' }, { port: 'prompt_in', from: 'op:t1' }],
      },
    ],
  },
  {
    id: 'buyer_show_random',
    category: '海报推广',
    name: '买家秀 · 随机',
    desc: '商品图 → 3 张像买家用手机随手拍的真实使用场景（不同的人、不同的家）',
    builtin: true,
    inputs: [{ key: 'product', label: '商品图', kind: 'image' }],
    nodes: [
      {
        ref: 'g1', name: '买家秀', tool: 'generate_image',
        args: { prompt: KEEP_PRODUCT + 'An authentic customer review photo taken with a smartphone at home: an ordinary person naturally using or holding the product, everyday lighting, slightly imperfect framing, no studio look, no text, no watermark.', raw: true, aspect_ratio: '3:4', resolution: '2K', count: 3 },
        dx: 0, dy: 0, links: [{ port: 'refs', from: 'in:product' }],
      },
    ],
  },
  {
    id: 'buyer_show_consistent',
    category: '模特与服装',
    name: '买家秀 · 同一位模特',
    desc: '模特库里的模特 + 商品图 → 3 张同一个人的手机实拍感买家秀',
    hint: '在「模特」节点里选一位模特',
    builtin: true,
    inputs: [{ key: 'product', label: '商品图', kind: 'image' }],
    nodes: [
      { ref: 't1', name: '模特', tool: 'talent_pack', args: { max_views: 2 }, dx: 0, dy: ROW, links: [] },
      {
        ref: 'g1', name: '买家秀', tool: 'generate_image',
        args: { prompt: KEEP_PRODUCT + 'The person is: {1}. An authentic customer review photo of this same person taken with a smartphone at home, naturally using or wearing the product, everyday lighting, no studio look, no text.', raw: true, aspect_ratio: '3:4', resolution: '2K', count: 3 },
        dx: STEP, dy: 0, links: [{ port: 'refs', from: 'in:product' }, { port: 'refs', from: 'op:t1' }, { port: 'prompt_in', from: 'op:t1' }],
      },
    ],
  },
  {
    id: 'garment_on_talent',
    category: '模特与服装',
    name: '服装上身 · 模特库模特',
    desc: '服装平铺 / 挂拍图 + 模特库模特 → 上身棚拍图（服装版型、颜色、印花不变）',
    hint: '在「模特」节点里选一位模特；想要户外场景就改生成节点的描述',
    builtin: true,
    inputs: [{ key: 'garment', label: '服装图', kind: 'image' }],
    nodes: [
      { ref: 't1', name: '模特', tool: 'talent_pack', args: { max_views: 3 }, dx: 0, dy: ROW, links: [] },
      {
        ref: 'g1', name: '上身图', tool: 'generate_image',
        args: { prompt: 'Image 1 is the garment. The model is: {1}. Fashion e-commerce photo of this model wearing exactly this garment (same cut, fit, colour, fabric texture, print and details), natural pose, full outfit visible, clean light grey studio background, soft key light. No text.', raw: true, aspect_ratio: '3:4', resolution: '2K', count: 2 },
        dx: STEP, dy: 0, links: [{ port: 'refs', from: 'in:garment' }, { port: 'refs', from: 'op:t1' }, { port: 'prompt_in', from: 'op:t1' }],
      },
    ],
  },
  {
    id: 'product_into_scene',
    category: '海报推广',
    name: '产品融图 · 放进指定场景',
    desc: '商品图 + 场景图 → 抠图 → 把商品自然地放进这个场景（比例、光影、阴影匹配）',
    builtin: true,
    inputs: [{ key: 'product', label: '商品图', kind: 'image' }, { key: 'scene', label: '场景图', kind: 'image' }],
    nodes: [
      { ref: 'c1', name: '抠出商品', tool: 'edit_image', args: { mode: 'remove_bg', instruction: '' }, dx: 0, dy: 0, links: [{ port: 'image', from: 'in:product' }] },
      {
        ref: 'g1', name: '融图', tool: 'generate_image',
        args: { prompt: 'Image 1 is the product, image 2 is the scene. Place exactly this product naturally into this scene: realistic scale and perspective, matching light direction, colour temperature and contact shadows. Keep the product unchanged and the scene recognisable. No text.', raw: true, aspect_ratio: 'auto', resolution: '2K', count: 1 },
        dx: STEP, dy: 0, links: [{ port: 'refs', from: 'op:c1' }, { port: 'refs', from: 'in:scene' }],
      },
    ],
  },
  {
    id: 'batch_translate',
    category: '改图与批量',
    name: '主图 / 详情图批量翻译',
    desc: '一组带中文的图 → 逐张把画面文字翻译成英文，排版和画面不变（换语言改节点参数）',
    hint: '把要翻译的图都连到「翻译」节点的原图端口，会逐张运行',
    builtin: true,
    inputs: [{ key: 'images', label: '要翻译的图', kind: 'image' }],
    nodes: [
      { ref: 'e1', name: '翻译', tool: 'edit_image', args: { mode: 'retext', translate_to: 'English', instruction: '' }, dx: 0, dy: 0, links: [{ port: 'image', from: 'in:images' }] },
    ],
  },
  {
    id: 'detail_product',
    category: '详情页',
    name: '产品详情页 · 拼成长图',
    desc: '商品图 + 卖点 → 规划 5 屏（封面、卖点、材质、场景、规格）→ 逐屏出图、文字逐字渲染 → 拼成 750 宽长图',
    hint: '在「卖点」里写商品信息；改了某一屏不满意，在「详情页」节点的产出里挑版本，拼接这步免费',
    builtin: true,
    inputs: [{ key: 'product', label: '商品图', kind: 'image' }],
    nodes: [
      { ref: 't1', name: '卖点', tool: 'prompt_template', args: { template: '真人发丝假发；蕾丝头套，发际线自然；可烫染；适合通勤和约会' }, dx: 0, dy: ROW, links: [] },
      { ref: 'd1', name: '详情页', tool: 'detail_page', args: { prompt: '', kind: 'product', screens: 5, platform: 'taobao', language: '', text_style: 'modern_sans', aspect_ratio: '3:4' }, dx: STEP, dy: 0, links: [{ port: 'refs', from: 'in:product' }, { port: 'prompt_in', from: 'op:t1' }] },
      { ref: 's1', name: '拼成长图', tool: 'stitch_images', args: { direction: 'vertical', width: 750, gap: 0, background: '#FFFFFF' }, dx: STEP * 2, dy: 0, links: [{ port: 'images', from: 'op:d1' }] },
    ],
  },
  {
    id: 'doc_slides',
    category: '演示与文档',
    name: '新品发布 · 演示文稿',
    desc: '一段简介（可接商品图）→ 规划 6 页演示文稿：封面、卖点、场景、规格、结尾 → 每页配图，落成可编辑画板，导出 PPTX',
    hint: '在「简介」里写清事实（卖点、价格、时间），不会凭空编数字；改字直接双击画板里的文字，顶栏「导出 → PPTX」',
    builtin: true,
    inputs: [{ key: 'product', label: '商品图（可选）', kind: 'image' }],
    nodes: [
      { ref: 't1', name: '简介', tool: 'prompt_template', args: { template: '波西米亚编发假发新品发布：真人发丝、免胶蕾丝、自然发际线；三个色号；面向 25–40 岁女性；12 月上市' }, dx: 0, dy: ROW, links: [] },
      { ref: 'c1', name: '演示文稿', tool: 'compose_document', args: { prompt: '', format: 'slides', count: 6, style: 'business', language: '简体中文', with_images: true, aspect_ratio: '16:9' }, dx: STEP, dy: 0, links: [{ port: 'refs', from: 'in:product' }, { port: 'prompt_in', from: 'op:t1' }] },
    ],
  },
  {
    id: 'doc_word',
    category: '演示与文档',
    name: '商品图文方案 · Word 文档',
    desc: '简介 → 5 节图文方案（背景、卖点、人群、渠道、排期），每节一张配图 → 落成竖版画板，导出 Word',
    hint: '只要文字时关掉「生成配图」，几乎不耗额度',
    builtin: true,
    inputs: [{ key: 'product', label: '商品图（可选）', kind: 'image' }],
    nodes: [
      { ref: 't1', name: '简介', tool: 'prompt_template', args: { template: '假发电商双 12 推广方案：主推波西米亚编发系列；预算 3 万；渠道：淘宝直通车、小红书种草、抖音短视频' }, dx: 0, dy: ROW, links: [] },
      { ref: 'c1', name: '图文文档', tool: 'compose_document', args: { prompt: '', format: 'doc', count: 5, style: 'minimal', language: '简体中文', with_images: true, aspect_ratio: '4:3' }, dx: STEP, dy: 0, links: [{ port: 'refs', from: 'in:product' }, { port: 'prompt_in', from: 'op:t1' }] },
    ],
  },
  {
    id: 'detail_garment',
    category: '详情页',
    name: '服装详情页',
    desc: '服装图 + 版型面料信息 → 6 屏（上身、版型、面料、细节、尺码表）→ 拼成长图',
    builtin: true,
    inputs: [{ key: 'garment', label: '服装图', kind: 'image' }],
    nodes: [
      { ref: 't1', name: '版型与面料', tool: 'prompt_template', args: { template: '宽松廓形针织开衫；70% 羊毛；S/M/L 三个尺码，衣长 58/60/62cm' }, dx: 0, dy: ROW, links: [] },
      { ref: 'd1', name: '服装详情', tool: 'detail_page', args: { prompt: '', kind: 'garment', screens: 6, platform: 'taobao', language: '', text_style: 'modern_sans', aspect_ratio: '3:4' }, dx: STEP, dy: 0, links: [{ port: 'refs', from: 'in:garment' }, { port: 'prompt_in', from: 'op:t1' }] },
      { ref: 's1', name: '拼成长图', tool: 'stitch_images', args: { direction: 'vertical', width: 750, gap: 0, background: '#FFFFFF' }, dx: STEP * 2, dy: 0, links: [{ port: 'images', from: 'op:d1' }] },
    ],
  },
  {
    id: 'detail_extreme',
    category: '详情页',
    name: '极致详情（材质工艺特写）',
    desc: '强调卖点、材质、工艺特写和信息密度的详情屏 → 拼成长图',
    builtin: true,
    inputs: [{ key: 'product', label: '商品图', kind: 'image' }],
    nodes: [
      { ref: 't1', name: '卖点与参数', tool: 'prompt_template', args: { template: '手工钩织蕾丝；0.08mm 超薄网底；100% 真人发丝；可承受 180°C 卷发棒' }, dx: 0, dy: ROW, links: [] },
      { ref: 'd1', name: '极致详情', tool: 'detail_page', args: { prompt: '', kind: 'extreme', screens: 5, platform: 'taobao', language: '', text_style: 'heavy_display', aspect_ratio: '3:4' }, dx: STEP, dy: 0, links: [{ port: 'refs', from: 'in:product' }, { port: 'prompt_in', from: 'op:t1' }] },
      { ref: 's1', name: '拼成长图', tool: 'stitch_images', args: { direction: 'vertical', width: 750, gap: 0, background: '#FFFFFF' }, dx: STEP * 2, dy: 0, links: [{ port: 'images', from: 'op:d1' }] },
    ],
  },
  {
    id: 'detail_english',
    category: '详情页',
    name: '详情页 · 中英双版本',
    desc: '先出中文详情页，再逐屏翻译成英文（排版不变），两版各拼一张长图',
    builtin: true,
    inputs: [{ key: 'product', label: '商品图', kind: 'image' }],
    nodes: [
      { ref: 't1', name: '卖点', tool: 'prompt_template', args: { template: '真人发丝假发；蕾丝头套，发际线自然；可烫染' }, dx: 0, dy: ROW, links: [] },
      { ref: 'd1', name: '中文详情', tool: 'detail_page', args: { prompt: '', kind: 'product', screens: 4, platform: 'taobao', language: '简体中文', text_style: 'modern_sans', aspect_ratio: '3:4' }, dx: STEP, dy: 0, links: [{ port: 'refs', from: 'in:product' }, { port: 'prompt_in', from: 'op:t1' }] },
      { ref: 's1', name: '中文长图', tool: 'stitch_images', args: { direction: 'vertical', width: 750, gap: 0, background: '#FFFFFF' }, dx: STEP * 2, dy: 0, links: [{ port: 'images', from: 'op:d1' }] },
      { ref: 'e1', name: '逐屏翻译', tool: 'edit_image', args: { mode: 'retext', translate_to: 'English', instruction: '' }, dx: STEP * 2, dy: ROW, links: [{ port: 'image', from: 'op:d1' }] },
      { ref: 's2', name: '英文长图', tool: 'stitch_images', args: { direction: 'vertical', width: 750, gap: 0, background: '#FFFFFF' }, dx: STEP * 3, dy: ROW, links: [{ port: 'images', from: 'op:e1' }] },
    ],
  },
  {
    id: 'universal_clone',
    category: '海报推广',
    name: '万能克隆 · 参考图风格延展',
    desc: '一张喜欢的参考图 + 你的商品 → 用参考图的版式、配色和氛围做你的商品图',
    hint: '「克隆」节点的「画面文字」可以写你自己的标题，会替换参考图里的文字',
    builtin: true,
    inputs: [{ key: 'reference', label: '参考图', kind: 'image' }, { key: 'product', label: '商品图', kind: 'image' }],
    nodes: [
      { ref: 'e1', name: '克隆', tool: 'edit_image', args: { mode: 'copy_layout', instruction: '', text: '', text_style: '' }, dx: 0, dy: 0, links: [{ port: 'image', from: 'in:product' }, { port: 'refs', from: 'in:reference' }] },
    ],
  },
  {
    id: 'clone_detail_page',
    category: '详情页',
    name: '万能克隆 · 整套竞品详情页',
    desc: '竞品详情长图 + 你的商品 → 按空白切成几段 → 每段用它的版式和配色重做成你的商品（文字换成你的）→ 拼回 750 宽长图',
    hint: '先看「切图」切得对不对（不对就改成等分 / 按高度）；每段克隆是一个批量节点，不满意哪段就在它的产出里重跑那张',
    builtin: true,
    canvasOnly: '要逐段处理切出来的多张图，只能在画布里运行',
    inputs: [{ key: 'page', label: '竞品详情长图', kind: 'image' }, { key: 'product', label: '商品真实图', kind: 'image' }],
    nodes: [
      { ref: 's1', name: '切成几段', tool: 'slice_image', args: { mode: 'auto', count: 6, direction: 'vertical' }, dx: 0, dy: 0, links: [{ port: 'image', from: 'in:page' }] },
      { ref: 'e1', name: '逐段克隆', tool: 'edit_image', args: { mode: 'copy_layout', layout_source: 'image', instruction: '', text: '', text_style: '' }, dx: STEP, dy: 0, links: [{ port: 'image', from: 'op:s1' }, { port: 'refs', from: 'in:product' }] },
      { ref: 'st', name: '拼回长图', tool: 'stitch_images', args: { direction: 'vertical', width: 750, gap: 0, background: '#FFFFFF' }, dx: STEP * 2, dy: 0, links: [{ port: 'images', from: 'op:e1' }] },
    ],
  },
  {
    id: 'swap_clothing',
    category: '模特与服装',
    name: '换装 · 保留模特',
    desc: '模特图 + 服装图 → 给模特换上这件衣服，脸、姿势、背景不变',
    builtin: true,
    inputs: [{ key: 'model', label: '模特图', kind: 'image' }, { key: 'garment', label: '服装图', kind: 'image' }],
    nodes: [
      { ref: 'e1', name: '换装', tool: 'edit_image', args: { mode: 'replace_clothing', instruction: '' }, dx: 0, dy: 0, links: [{ port: 'image', from: 'in:model' }, { port: 'refs', from: 'in:garment' }] },
    ],
  },
  {
    id: 'swap_product',
    category: '改图与批量',
    name: '替换产品 · 同一场景换商品',
    desc: '一张做好的场景图 + 新商品 → 场景、光线、构图不变，只换成新商品',
    builtin: true,
    inputs: [{ key: 'scene', label: '场景图', kind: 'image' }, { key: 'product', label: '新商品', kind: 'image' }],
    nodes: [
      { ref: 'e1', name: '替换产品', tool: 'edit_image', args: { mode: 'replace_product', instruction: '' }, dx: 0, dy: 0, links: [{ port: 'image', from: 'in:scene' }, { port: 'refs', from: 'in:product' }] },
    ],
  },
  {
    id: 'remove_watermark',
    category: '改图与批量',
    name: '去水印 / 删除元素',
    desc: '去掉水印、多余文字或杂物，自然补全；可以一次连多张',
    hint: '在节点的「修改指令」里写要去掉什么',
    builtin: true,
    inputs: [{ key: 'images', label: '图片', kind: 'image' }],
    nodes: [
      { ref: 'e1', name: '删除元素', tool: 'edit_image', args: { mode: 'remove_object', instruction: '去掉画面上的水印、平台标记和多余文字，自然补全背景，其余不变' }, dx: 0, dy: 0, links: [{ port: 'image', from: 'in:images' }] },
    ],
  },
  {
    id: 'replace_background',
    category: '改图与批量',
    name: '替换背景',
    desc: '写一句新背景，或连一张场景图作为背景参考；主体不变',
    hint: '要求商品文字 / Logo 一个像素都不变时，用「商品换背景 · 像素锁定」',
    builtin: true,
    inputs: [{ key: 'image', label: '原图', kind: 'image' }],
    nodes: [
      { ref: 'e1', name: '换背景', tool: 'edit_image', args: { mode: 'replace_background', instruction: '换成浅灰色无缝摄影棚背景，柔和地面阴影' }, dx: 0, dy: 0, links: [{ port: 'image', from: 'in:image' }] },
    ],
  },
  {
    id: 'batch_cutout',
    category: '改图与批量',
    name: '批量抠图（透明 PNG）',
    desc: '一组商品图逐张抠出主体，输出透明 PNG',
    builtin: true,
    inputs: [{ key: 'images', label: '商品图', kind: 'image' }],
    nodes: [
      { ref: 'e1', name: '抠图', tool: 'edit_image', args: { mode: 'remove_bg', instruction: '' }, dx: 0, dy: 0, links: [{ port: 'image', from: 'in:images' }] },
    ],
  },
  {
    id: 'batch_upscale',
    category: '改图与批量',
    name: '批量高清放大',
    desc: '一组图逐张高清重绘到 4K，细节增强、内容不变',
    builtin: true,
    inputs: [{ key: 'images', label: '图片', kind: 'image' }],
    nodes: [
      { ref: 'e1', name: '高清', tool: 'edit_image', args: { mode: 'upscale', resolution: '4K', instruction: '保持内容完全一致，增强材质和边缘细节' }, dx: 0, dy: 0, links: [{ port: 'image', from: 'in:images' }] },
    ],
  },
  {
    id: 'change_ratio',
    category: '改图与批量',
    name: '调整比例（扩图）',
    desc: '把图扩展到另一个比例（例如 1:1 主图扩成 9:16 竖版），自然补全画面',
    builtin: true,
    inputs: [{ key: 'image', label: '原图', kind: 'image' }],
    nodes: [
      { ref: 'e1', name: '扩图', tool: 'edit_image', args: { mode: 'outpaint', aspect_ratio: '9:16', instruction: '' }, dx: 0, dy: 0, links: [{ port: 'image', from: 'in:image' }] },
    ],
  },
  {
    id: 'product_video',
    category: '视频',
    name: '商品展示视频（首帧）',
    desc: '商品图作为首帧 → 5 秒展示短视频（缓慢环绕、柔和棚拍光）',
    builtin: true,
    inputs: [{ key: 'product', label: '商品图', kind: 'image' }],
    nodes: [
      { ref: 'v1', name: '展示视频', tool: 'generate_video', args: { prompt: 'Slow orbit around the product, soft studio lighting, subtle reflections, premium commercial feel. Keep the product unchanged.', duration: '5', resolution: '720p', aspect_ratio: '9:16', camera: 'orbit', motion: 'subtle', generate_audio: false }, dx: 0, dy: 0, links: [{ port: 'first', from: 'in:product' }] },
    ],
  },
  {
    id: 'first_last_video',
    category: '视频',
    name: '首尾帧视频',
    desc: '两张图分别作为首帧和尾帧 → 中间自然过渡的短视频（需支持首尾帧的视频模型）',
    builtin: true,
    inputs: [{ key: 'first', label: '首帧', kind: 'image' }, { key: 'last', label: '尾帧', kind: 'image' }],
    nodes: [
      { ref: 'v1', name: '首尾帧视频', tool: 'generate_video', args: { prompt: 'Smooth, natural transition from the first frame to the last frame.', duration: '5', resolution: '720p', aspect_ratio: '16:9', camera: 'auto', motion: 'medium', generate_audio: false }, dx: 0, dy: 0, links: [{ port: 'first', from: 'in:first' }, { port: 'last', from: 'in:last' }] },
    ],
  },
]


/**
 * Keep a Chinese explanation beside each built-in English prompt for display only. The default structured
 * instructions stay in English. Users can rewrite them in Chinese.
 */
const NODE_NOTES: Record<string, string> = {
  'model_swap_locked.n1': '只保留头发（假发）原样不动，脸、身体、衣服和背景全部换成纯绿色，下一步把它抠成头发遮罩。',
  'model_swap_locked.n4': '在绿色区域补画一位新模特（{1} = 「新模特」里写的描述）戴着这顶头发，头的角度、姿势、手、构图、背景和光线都和原图一样。',
  'product_bg_locked.n1': '只保留商品原样不动，其余全部换成纯绿色，下一步把它抠成商品遮罩。',
  'reverse_rewrite.n3': '直接用上一步改写好的提示词生图（{1} = 改写结果），不再补充别的说明。',
  'main_image_set.m1': '封面主图：参考图里的商品原样不变，居中占画面约 70%，浅色棚拍背景加柔和投影，不加文字。',
  'main_image_set.m2': '场景主图：商品原样不变，放进合适的真实使用场景，自然光、浅景深，不加文字。',
  'main_image_set.m3': '卖点主图：商品原样不变放在右侧，左侧留白逐字写标题（{1} = 「卖点文字」）。',
  'main_image_set.m4': '细节主图：商品材质、纹理和做工的微距特写，棚拍光，不加文字。',
  'promo_banner.g1': '活动推广图：商品原样不变做主角，节日感但干净的版式，逐字写「活动信息」里的文字。',
  'buyer_show_random.g1': '买家秀：商品原样不变，像普通人在家用手机随手拍的真实使用照片。',
  'buyer_show_consistent.g1': '买家秀：商品原样不变，同一位模特（{1} = 模特身份描述）在家用手机拍的真实使用照片。',
  'garment_on_talent.g1': '图 1 是服装：让模特（{1} = 模特身份描述）原样穿上这件衣服，版型、颜色、面料、印花不变，浅灰棚拍背景，不加文字。',
  'product_into_scene.g1': '图 1 是商品、图 2 是场景：把这件商品原样自然地放进场景，比例、光影和投影都要匹配。',
}
for (const r of [...BUILTIN_RECIPES, ...COMMERCE_RECIPES]) for (const n of r.nodes) n.note ??= NODE_NOTES[`${r.id}.${n.ref}`]

/** Exclude cached analysis tied to the assets of a prior run from saved templates. */
const VOLATILE_ARGS = new Set(['attribute_spec', 'preserve_spec', 'ignore', 'reference_crop_url', 'cache_ref', 'cache_target'])

/** Save selected nodes with their internal connections and convert external assets or nodes into slots. */
export function recipeFromOps(ops: OpElement[], getEl: (id: string) => BoardElement | undefined, name: string): Recipe | null {
  if (!ops.length) return null
  const refOf = new Map(ops.map((op, i) => [op.id, `n${i + 1}`]))
  const minX = Math.min(...ops.map((o) => o.x))
  const minY = Math.min(...ops.map((o) => o.y))
  const inputs: RecipeInput[] = []
  const slotOf = new Map<string, string>()
  const nodes: RecipeNode[] = ops.map((op) => {
    const spec = opSpecFor(op)
    const links: RecipeLink[] = []
    for (const i of op.inputs) {
      if (i.fromOp && refOf.has(i.fromOp)) {
        links.push({ port: i.port, ...(i.edit ? { edit: { ...i.edit } } : {}), ...(i.subtitle !== undefined ? { subtitle: i.subtitle } : {}), from: `op:${refOf.get(i.fromOp)}` })
        continue
      }
      const port = spec?.inputs.find((p) => p.key === i.port)
      // Keep a single slot for a batch port. Connect one item when applying the template and allow more later.
      if (port?.batch && links.some((l) => l.port === i.port)) continue
      const sourceKey = i.fromOp ?? i.elementId
      let slot = slotOf.get(sourceKey)
      if (!slot) {
        const src = getEl(sourceKey)
        const kind = src?.kind === 'op' ? opOutputKind(src) : (resolveInput(i, port, getEl).map((id) => getEl(id)?.kind)[0] as PortKind | undefined)
        slot = `s${inputs.length + 1}`
        slotOf.set(sourceKey, slot)
        const label = op.ugcRole && i.port === 'refs'
          ? op.ugcRole === 'pair' && links.some(l => l.port === 'refs') ? '出镜人参考图' : '商品原图'
          : port?.label ?? '素材'
        inputs.push({ key: slot, label, kind: kind ?? port?.accepts[0] ?? 'image' })
      }
      links.push({ port: i.port, ...(i.edit ? { edit: { ...i.edit } } : {}), ...(i.subtitle !== undefined ? { subtitle: i.subtitle } : {}), from: `in:${slot}` })
    }
    // Preserve an empty preset's image port when saving a workflow before adding photos.
    if (op.tool === 'edit_image' && op.args.market_fields && !links.some((l) => l.port === 'image')) {
      const key = 's' + (inputs.length + 1)
      inputs.push({ key, label: '待处理原图', kind: 'image' })
      links.push({ port: 'image', from: 'in:' + key })
    }
    return {
      ref: refOf.get(op.id)!,
      ...(spec?.acceptsSkill && op.skill ? { skill: structuredClone(op.skill) } : {}),
      tool: op.tool,
      ...(op.name ? { name: op.name } : {}),
      ...(op.collapsed ? { collapsed: true } : {}),
      ...(op.drama ? { drama: structuredClone(op.drama) } : {}),
      ...(op.ugc ? { ugc: structuredClone(op.ugc) } : {}),
      ...(op.ugcRole ? { ugcRole: op.ugcRole } : {}),
      args: Object.fromEntries(Object.entries(op.args).filter(([k]) => !VOLATILE_ARGS.has(k))),
      dx: Math.round(op.x - minX),
      dy: Math.round(op.y - minY),
      links,
    }
  })
  const titles = ops.map((o) => opTitle(o))
  return {
    id: `mine_${Date.now()}`,
    name: name.trim() || titles.join(' → '),
    desc: titles.join(' → '),
    inputs,
    nodes,
  }
}

/** Assign selected assets to matching template slots in order. */
export function assignSlots(recipe: Recipe, elements: BoardElement[]): Record<string, string> {
  const used = new Set<string>()
  const out: Record<string, string> = {}
  for (const slot of recipe.inputs) {
    const el = elements.find((e) => !used.has(e.id) && (e.kind === 'op' ? opOutputKind(e) : e.kind) === slot.kind)
    if (!el) continue
    used.add(el.id)
    out[slot.key] = el.id
  }
  return out
}

// Nodes with a pinned version take precedence over the app-wide default.
export function recipeSkill(recipe: Recipe, node: RecipeNode) {
  if (!opSpecFor(node)?.acceptsSkill) return
  return node.skill ?? recipe.skillSnapshot
}

function validSkill(skill: Recipe['skillSnapshot']) {
  return skill == null || (typeof skill.slug === 'string' && Number.isInteger(skill.version)
    && typeof skill.instructions === 'string' && skill.instructions.trim().length > 0)
}

export function isRecipe(v: unknown): v is Omit<Recipe, 'id'> {
  const r = v as Recipe
  return !!r && validSkill(r.skillSnapshot) && Array.isArray(r.nodes) && Array.isArray(r.inputs)
    && r.nodes.every((n) => typeof n?.tool === 'string' && Array.isArray(n.links) && validSkill(n.skill))
}

// Validate imported data before it reaches the board. Never silently drop an
// unknown port, or let an indirect cycle hang the workflow scheduler.
export function recipeConnectionError(r: Pick<Recipe, 'inputs' | 'nodes'>): string | undefined {
  const nodes = new Map(r.nodes.map((n) => [n.ref, n]))
  const slots = new Map(r.inputs.map((i) => [i.key, i.kind]))
  if (nodes.size !== r.nodes.length || slots.size !== r.inputs.length) return '存在重复的节点或输入标识'
  const deps = new Map<string, string[]>()
  for (const node of r.nodes) {
    if (!Object.hasOwn(OP_BY_TOOL, node.tool) || !node.ref) return '流程包含未知节点'
    const spec = opSpecFor({ tool: node.tool, args: node.args ?? {} })
    const upstream: string[] = []
    for (const link of node.links) {
      const port = spec.inputs.find((p) => p.key === link.port)
      const ref = link.from.slice(3)
      const source = link.from.startsWith('op:') ? nodes.get(ref) : undefined
      const kind = source ? OP_BY_TOOL[source.tool]?.output : link.from.startsWith('in:') ? slots.get(ref) : undefined
      if (!port || !kind || kind === 'score' || !acceptsOutput(port, kind, source?.tool)) return (node.name || spec.title) + ' 的输入类型或来源不匹配'
      if (source) upstream.push(ref)
    }
    deps.set(node.ref, upstream)
  }
  const seen = new Set<string>()
  const visiting = new Set<string>()
  const cyclic = (id: string): boolean => {
    if (visiting.has(id)) return true
    if (seen.has(id)) return false
    visiting.add(id)
    if (deps.get(id)?.some(cyclic)) return true
    visiting.delete(id)
    seen.add(id)
    return false
  }
  if (Array.from(nodes.keys()).some(cyclic)) return '流程中存在循环连接'
}
