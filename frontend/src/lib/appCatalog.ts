import type { Recipe, TemplateCategory } from '@/lib/recipes'
import { formSpecs } from '@/lib/marketKit'
import { OP_BY_TOOL } from '@/lib/opNodes'
import { APP_EXAMPLES, RECIPE_EXAMPLES, outputsLabel, recipeOutputs, type OutputSpec, type RecipeExample } from '@/lib/recipeExamples'
import { costLabel, estimateTool } from '@/lib/cost'
import { templateShape } from '@/lib/templateApp'

/**
 * The catalog presents reusable workflow recipes and custom tools as apps. Recipes can run on the server
 * or open for step-by-step editing. Each app links to /apps/:id before its form.
 */
export interface AppEntry {
  id: string
  kind: 'recipe' | 'custom'
  recipe?: Recipe
  title: string
  desc: string
  category: TemplateCategory
  cost: string
  /** Required assets. */
  needs: string[]
  outputs: OutputSpec[]
  outputsText: string
  example?: RecipeExample
  steps: Array<{ name: string; free: boolean }>
  intro: string
  /** Form entry point, omitted for templates that require the canvas. */
  run?: string
  /** Whether the workflow can open for step-by-step canvas editing. */
  canvas: boolean
  minutes: number
  /** Why this template requires the canvas. */
  canvasOnly?: string
}

export const APP_CATEGORIES: TemplateCategory[] = ['创意生图', '主图', '详情页', '模特与服装', '海报推广', '改图与批量', '视频', '演示与文档', '流程工具', '我的应用']

/** Use the group to describe the intended audience on the overview page. */
export const CATEGORY_FIT: Record<string, string> = {
  创意生图: '从文字或参考图探索构图、风格和概念方案',
  主图: '新品上架、平台主图规范（白底 / 1:1 套图）',
  详情页: '新品详情页、详情改版、多平台多语言',
  模特与服装: '换模特、换装、上身图、同一位模特出整组',
  海报推广: '活动推广、种草、投放素材',
  改图与批量: '批量修图：去水印、抠图、换背景、高清、改比例、翻译',
  视频: '商品展示短视频、模特展示',
  演示与文档: '新品发布、方案汇报，导出可编辑 PPT / Word',
  流程工具: '想自己改流程时的起点',
  我的应用: '你在画布里存下来的流程',
}

function recipeMinutes(r: Recipe) {
  let m = 0
  for (const n of r.nodes) {
    const spec = OP_BY_TOOL[n.tool]
    if (spec?.free || spec?.local) continue
    m += n.tool === 'generate_video' ? 3 : n.tool === 'detail_page' || n.tool === 'compose_document' || n.tool === 'storyboard' ? 2 : 0.6
  }
  return Math.max(1, Math.round(m))
}

function recipeCostLabel(r: Recipe) {
  let usd = 0
  let calls = 0
  const spec = r.marketForm ? formSpecs.get(r.id) : undefined
  const defaultImages = spec
    ? (spec.defaultCount ?? (spec.id === 'product_detail' ? 9 : Array.isArray(spec.counts) ? spec.counts[0] : spec.id === 'sku' ? 2 : 1))
    : 1
  for (const n of r.nodes) {
    const mult = spec && ['generate_image', 'edit_image'].includes(n.tool) ? defaultImages : 1
    const c = estimateTool(n.tool, n.args, mult, true)
    usd += c.usd
    calls += c.calls
  }
  return costLabel({ usd, calls })
}

export function recipeEntry(r: Recipe): AppEntry {
  const shape = templateShape(r)
  const outputs = recipeOutputs(r)
  const category = (r.builtin ? r.category ?? '流程工具' : '我的应用') as TemplateCategory
  return {
    id: r.id,
    kind: 'recipe',
    recipe: r,
    title: r.name,
    desc: r.desc,
    category,
    cost: recipeCostLabel(r),
    needs: [
      ...shape.slots.map((i) => i.label + (i.optional ? '（可选）' : '')),
      ...shape.texts.filter((i) => i.required).map((i) => i.label),
      ...shape.fields.filter((f) => f.spec.type === 'talent').map(() => '模特库人物'),
    ],
    outputs,
    outputsText: r.id === 'story_frames' ? '1–6 张独立分镜'
      : r.id === 'panorama' ? '1–6 张透视图'
      : r.id === 'tone_curve' ? '1–14 张原尺寸图片'
      : !r.marketForm ? outputsLabel(outputs)
      : r.id === 'extreme_detail' ? '1–14 屏，保留单图并可拼接长图'
      : r.id === 'clone_detail' ? '每张参考图对应一张成品'
      : formSpecs.get(r.id)?.imageEdit?.guide[1] ?? (['product_detail', 'garment_detail'].includes(r.id) ? '3–14 屏详情' : r.id === 'sku' ? '母版与变体' : '图片'),
    example: r.marketForm ? { inputs: [], outputs: ['/market/' + r.id + '-example-sm.webp'] } : RECIPE_EXAMPLES[r.id],
    steps: r.nodes.filter((n) => n.tool !== 'prompt_template' || !n.links.length).map((n) => ({
      name: n.tool === 'prompt_template' && !n.links.length ? `填写${n.name || '文字'}` : n.name || OP_BY_TOOL[n.tool]?.title || n.ref,
      free: !!OP_BY_TOOL[n.tool]?.free || n.tool === 'prompt_template',
    })),
    intro: `/apps/${encodeURIComponent(r.id)}`,
    run: shape.blocked ? undefined : `/apps/t/${encodeURIComponent(r.id)}`,
    canvas: true,
    minutes: recipeMinutes(r),
    canvasOnly: shape.blocked ?? undefined,
  }
}

/** Custom apps with dedicated implementations. */
export const CUSTOM_APPS: AppEntry[] = [
  {
    id: 'set-model-swap',
    kind: 'custom',
    title: '组图换模特',
    desc: '一组实拍商品图换成模特库里的同一位模特：头发和服装像素锁定，只重画脸、皮肤和手，逐张质检，整组再检查是不是同一个人、同一身衣服。',
    category: '模特与服装',
    cost: '每张约 10 积分',
    needs: ['实拍组图（1–12 张，同一位模特的不同角度）', '模特库里的模特'],
    outputs: [{ kind: 'image', count: 1, aspect: 3 / 4, label: '每张实拍出 1 张' }],
    outputsText: '每张实拍出 1 张，尺寸和原图一样',
    example: APP_EXAMPLES['set-model-swap'],
    steps: ['模特身份包', '只留商品', '幕布转遮罩', '补画新模特', '原图商品贴回', '质检'].map((name, i) => ({ name, free: i === 2 || i === 4 })),
    intro: '/apps/set-model-swap',
    run: '/apps/set-model-swap/run',
    canvas: false,
    minutes: 2,
  },
  {
    id: 'viral-video',
    kind: 'custom',
    title: 'TikTok 带货视频爆款复刻',
    desc: '按参考视频的风格拍摄，用自己的商品、模特、场景和服装，逐镜调整动作与口播。',
    category: '视频',
    cost: '约 25 积分起',
    needs: ['参考视频（社区模板 / 链接解析 / 视频库 / 本地上传）', '产品图（1 张）'],
    outputs: [{ kind: 'video', count: 1, aspect: 9 / 16, label: '1 条带货短视频 MP4' }],
    outputsText: '原创同款带货短视频 MP4（含目标语言口播）',
    steps: [
      { name: '爆款拆解与脚本', free: false },
      { name: '复刻同款视频', free: false },
    ],
    intro: '/apps/viral-video',
    run: '/apps/viral-video',
    canvas: true,
    minutes: 3,
  },
  {
    id: 'talent-views',
    kind: 'custom',
    title: '模特多视图与视频',
    desc: '一句话生成 AI 模特，或给签约模特建档：正面基准、9 个标准视图、360° 转身和动作视频，每张都做身份一致性质检。换模特、组图、视频都用这一位。',
    category: '模特与服装',
    cost: '8 个视图约 36 积分',
    needs: ['一句话描述，或签约模特的照片（需要肖像授权）'],
    outputs: [{ kind: 'image', count: 3, aspect: 3 / 4, label: '9 个视图 + 视频' }],
    outputsText: '正面基准 + 9 个标准视图，可选 360° 转身视频',
    example: APP_EXAMPLES.talents,
    steps: ['写身份描述', '4 张正面候选', '9 个标准视图', '身份质检', '转身视频（可选）'].map((name) => ({ name, free: false })),
    intro: '/apps/talent-views',
    run: '/talents?new=1',
    canvas: false,
    minutes: 3,
  },
]

export function appCatalog(recipes: Recipe[]): AppEntry[] {
  return recipes.map(recipeEntry)
}

export function findApp(recipes: Recipe[], id: string): AppEntry | undefined {
  return CUSTOM_APPS.find((a) => a.id === id) ?? (recipes.find((r) => r.id === id) ? recipeEntry(recipes.find((r) => r.id === id)!) : undefined)
}

/** Six frequently used apps on the home page. */
export const HOME_APPS = ['text_to_image', 'single', 'garment_visual', 'product_main', 'product_detail', 'sku']
