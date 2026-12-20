import type { Talent } from '@/api/talents'
import type { Recipe } from '@/lib/recipes'
import { extractSocialVideoUrl } from '@/lib/viralVideo'
import type { StudioMode } from '@/stores/studio'

/**
 * Use local rules as the user types to identify a likely app, assets, specifications and submission mode
 * without a model call. Leave detailed planning to the agent.
 */

export interface IntentParams {
  count?: number
  /** Units include images, screens, pages, shots and sections. */
  countUnit?: string
  aspect?: string
  platform?: { value: string; label: string }
  language?: { value: string; label: string }
  resolution?: string
  duration?: number
}

export interface Suggestion {
  kind: 'recipe' | 'app'
  id: string
  recipe?: Recipe
  title: string
  /** Explain the recommendation with a matched term or the attachment count. */
  reason: string
  /** Whether the assets are sufficient to start. */
  ready: boolean
  /** Remaining requirements. */
  need: string[]
  score: number
}

export interface Intent {
  mode: StudioMode
  modeReason: string
  url?: string
  videoUrl?: string
  params: IntentParams
  talents: Talent[]
  suggestions: Suggestion[]
}

// Score specific template keyword matches higher, using the length of the matched term.
const RECIPE_KEYWORDS: Record<string, RegExp> = {
  text_to_image: /文字生图|文生图|文本生图/,
  single: /图片编辑|换装|换品|修图|替换|改图|翻译|调整比例/,
  product_main: /商品主图|产品主图|主图|套图|白底图/,
  wig_tryon: /假发(?:穿戴|试戴|上头|模特|组图|展示)|戴假发|wig[ -]?try[ -]?on/i,
  outfit_series: /服装穿搭|服饰套图|服装套图|穿搭套图|模特穿搭|look[ -]?book|outfit series/i,
  garment_visual: /服装视觉|服装上身|上身图/,
  product_detail: /详情页|详情图|商品详情|产品详情|长图/,
  garment_detail: /服装详情|尺码表|版型|面料/,
  extreme_detail: /极致详情|材质特写|材质工艺/,
  clone_detail: /万能克隆|克隆|仿照|同款风格|(?:亚马逊|Amazon)\s*A(?:\+|加|plus)/i,
  sku: /sku|套版|母版|多个颜色|多色/i,
  buyer_show: /买家秀/,
  text_image: /文生图|文字生图|文本生图/,
  text_video: /文生视频|文字生视频|文本生视频/,
  style_study: /风格迁移|参考风格|风格生图/,
  concept_series: /概念图|三种风格|三稿/,
  photo_motion: /照片微动|图生视频|让照片动起来/,
  shot_plan: /分镜预演|分镜关键帧/,
  white_main: /白底|亚马逊主图|amazon\s*主图|纯白背景|2000\s*[x×*]\s*2000/i,
  main_image_set: /主图套图|套图|电商主图|主图|首图|五图/,
  detail_product: /详情页|详情图|商品详情|产品详情|长图/,
  detail_garment: /服装详情|尺码表|版型|面料/,
  detail_extreme: /极致详情|工艺特写|材质特写|材质工艺/,
  detail_english: /中英|双语详情|英文详情/,
  clone_detail_page: /竞品详情|克隆.*详情|详情.*克隆|整套.*克隆/,
  universal_clone: /万能克隆|克隆|仿照|照着.*做|同款风格|参考图.*风格/,
  sku_layout: /sku|套版|母版|多个颜色|多色/i,
  product_poster: /海报/,
  promo_banner: /活动图|大促|双\s*1[12]|618|推广图|促销|banner/i,
  product_scene: /场景图|种草|生活方式/,
  buyer_show_random: /买家秀/,
  buyer_show_consistent: /买家秀.*(模特|同一)|同一.*买家秀/,
  product_into_scene: /融图|放进.*场景|放到.*场景|合成到.*场景/,
  garment_on_talent: /上身|平铺|挂拍|穿到模特/,
  swap_clothing: /换装|换衣服|换上.*(衣|裙|外套|服)/,
  model_swap_locked: /换模特|换个人|换成.*模特/,
  hair_hifi: /换发型|发型迁移/,
  swap_product: /替换产品|换成新商品|换产品/,
  remove_watermark: /去水印|水印|去文字|去掉.*(logo|文字|编号)|删除.*(文字|元素|杂物)/i,
  replace_background: /换背景|替换背景|改背景|背景换成/,
  product_bg_locked: /换背景.*(像素|不变|锁定)|商品不变.*背景/,
  batch_cutout: /抠图|透明\s*(png|底)|去背景|去底/i,
  product_retouch: /商品精修|产品精修|精修|去指纹|消除指纹|去反光|减弱反光|清除浮尘/,
  label_retype: /包装改字|标签改字|瓶身改字|(?:替换|修改|更换).{0,6}(包装|标签|瓶身).{0,3}(文字|文案)/,
  material_study: /材质试样|换材质|材质替换|(?:改成|换成|试试).{0,4}(拉丝黄铜|羊羔绒|鞍革|搪瓷)/,
  product_recolor: /商品改色|产品改色|改色|换色|更换颜色|换颜色|(?<!背景)(?:改成|改为|换成)\s*(?:#[0-9a-f]{6}|.{1,4}色)/i,
  garment_flatlay: /服装平铺|转平铺|做成平铺|平铺图|平铺照|去模特|去衣架/,
  panorama: /全景取景|全景图取景|全景机位|全景转透视/,
  tone_curve: /曲线调色|明暗曲线|批量调色/,
  story_frames: /分镜工作台|故事板|多镜头|分镜图/,
  sketch_render: /(?:草图|线稿|手绘|设计稿).*(?:渲染|上色|实物|效果图)|草图转图/,
  sticker_studio: /创意贴纸|(?:做|转|生成|变|画).*(?:贴纸|表情包|像素画)|模切贴纸/,
  product_views: /四视图|正侧背|(?:商品|产品|单品).*(?:多角度|四宫格|四个角度)/,
  batch_upscale: /高清增强|增强高清|图像增强|高清放大|放大|超分|变清晰|高清化/,
  change_ratio: /扩图|改比例|调整比例|扩展画面/,
  batch_translate: /翻译|多语言|translate/i,
  doc_slides: /ppt|演示文稿|幻灯片|发布会|keynote|slides?\b/i,
  doc_word: /word|图文方案|策划案|方案文档|docx/i,
  story_film: /分镜|短片|广告片|成片|tvc/i,
  product_video: /展示视频|商品视频|产品视频|环绕/,
  first_last_video: /首尾帧/,
  outfit_video: /走秀/,
  reverse_rewrite: /反推|改写提示词/,
  pick_best: /挑最佳|多版对比|选最好/,
}

const APP_KEYWORDS: Record<string, { title: string; re: RegExp; minImages: number }> = {
  'set-model-swap': { title: '组图换模特', re: /组图换模特|(一组|整组|多张|这组).*(换模特|换成.*模特)|换模特/, minImages: 1 },
  'viral-video': { title: 'TikTok 带货视频爆款复刻', re: /爆款复刻|复刻视频|同款视频|tiktok\s*带货|抖音带货|带货复刻|复刻爆款/i, minImages: 1 },
}

// Recommend by image count when there is no text.
const BY_IMAGES: Array<{ min: number; max: number; ids: string[] }> = [
  { min: 1, max: 1, ids: ['product_main', 'product_detail', 'single', 'product_poster'] },
  { min: 2, max: 2, ids: ['single', 'clone_detail', 'garment_visual', 'product_main'] },
  { min: 3, max: 99, ids: ['single', 'sku', 'product_detail', 'garment_detail'] },
]

const CN_NUM: Record<string, number> = { 一: 1, 两: 2, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 }
const PLATFORMS: Array<[RegExp, string, string]> = [
  [/淘宝|天猫/, 'taobao', '淘宝 / 天猫'],
  [/京东/, 'jd', '京东'],
  [/亚马逊|amazon/i, 'amazon', '亚马逊'],
  [/小红书/, 'xiaohongshu', '小红书'],
]
const LANGS: Array<[RegExp, string, string]> = [
  [/英文|英语|english/i, 'English', '英文'],
  [/日文|日语/, '日本語', '日文'],
  [/繁体|繁體/, '繁體中文', '繁体中文'],
]

export const URL_RE = /https?:\/\/[^\s，。]+/i

export function parseParams(text: string): IntentParams {
  const p: IntentParams = {}
  const c = /(\d{1,2}|[一两二三四五六七八九十])\s*(张|屏|页|个镜头|镜|节)/.exec(text)
  if (c) {
    p.count = CN_NUM[c[1]] ?? Number(c[1])
    p.countUnit = c[2] === '镜' || c[2] === '个镜头' ? '个镜头' : c[2]
  }
  const r = /(\d{1,2})\s*[:：]\s*(\d{1,2})/.exec(text)
  if (r) p.aspect = `${r[1]}:${r[2]}`
  else if (/竖版|竖屏|竖图/.test(text)) p.aspect = /视频|竖屏/.test(text) ? '9:16' : '3:4'
  else if (/横版|横屏|横图/.test(text)) p.aspect = '16:9'
  else if (/方图|正方形/.test(text)) p.aspect = '1:1'
  const pf = PLATFORMS.find(([re]) => re.test(text))
  if (pf) p.platform = { value: pf[1], label: pf[2] }
  const lg = LANGS.find(([re]) => re.test(text))
  if (lg) p.language = { value: lg[1], label: lg[2] }
  const res = /\b([248])\s*k\b/i.exec(text) ?? /([248])K/.exec(text)
  if (res) p.resolution = `${res[1]}K`
  const d = /(\d{1,2})\s*秒/.exec(text)
  if (d) p.duration = Number(d[1])
  return p
}

export function paramChips(p: IntentParams): string[] {
  return [
    p.count ? `${p.count} ${p.countUnit ?? '张'}` : '',
    p.aspect ?? '',
    p.platform?.label ?? '',
    p.language?.label ?? '',
    p.resolution ?? '',
    p.duration ? `${p.duration} 秒` : '',
  ].filter(Boolean)
}

function detectMode(text: string, images: number, videos = 0, hasVideoUrl = false): { mode: StudioMode; reason: string } {
  if (videos > 0 || hasVideoUrl) {
    return { mode: 'agent', reason: '智能体拆解参考视频并编排复刻步骤' }
  }
  const multi = /组|套|几张|多张|分镜|然后|再|并且|同时|整套|批量|一系列|详情|主图/.test(text)
  if (/视频|短片|动起来|运镜|走秀|转身|\d+\s*秒/.test(text) && !multi) return { mode: 'video', reason: '识别到视频' }
  if (!images && /^(画|生成|来)?一张/.test(text.trim()) && !multi) return { mode: 'image', reason: '一张图，直接生成' }
  return { mode: 'agent', reason: images ? '智能体按你的图规划步骤' : '智能体规划步骤、挑模型' }
}

function needsOf(r: Recipe, images: number, talents: number) {
  const req = r.inputs.filter((i) => i.kind === 'image' && !/可选/.test(i.label))
  const need = req.slice(images).map((i) => i.label)
  if (r.nodes.some((n) => n.tool === 'talent_pack') && !talents) need.push('模特')
  return need
}

/**
 * Detect intent from the text, image count, active talent filtered by the caller and available templates.
 */
export function analyzeIntent(text: string, images: number, talents: Talent[], recipes: Recipe[], pickedTalents = 0, videos = 0): Intent {
  const t = text.trim()
  const videoUrl = extractSocialVideoUrl(t)
  const rawUrl = URL_RE.exec(t)?.[0]
  const url = rawUrl && !(videoUrl && rawUrl.startsWith(videoUrl)) ? rawUrl : undefined
  const params = parseParams(t)
  const matchedTalents = talents.filter((x) => x.name.length >= 2 && t.toLowerCase().includes(x.name.toLowerCase()))
  const talentCount = matchedTalents.length + pickedTalents
  const { mode, reason } = detectMode(t, images, videos, !!videoUrl)
  // A product link counts as at least one image because import runs first.
  images = images + (url ? 1 : 0)
  const byId = new Map(recipes.map((r) => [r.id, r]))
  const out: Suggestion[] = []
  const push = (s: Suggestion) => {
    const cur = out.find((x) => x.id === s.id)
    if (cur) cur.score = Math.max(cur.score, s.score)
    else out.push(s)
  }
  if (videoUrl || videos > 0) {
    const need = images < 1 ? ['产品图'] : []
    push({
      kind: 'app',
      id: 'viral-video',
      title: 'TikTok 带货视频爆款复刻',
      reason: videoUrl ? '检测到参考视频链接' : `已添加 ${videos} 条参考视频`,
      need,
      ready: !need.length,
      score: 6.5,
    })
  }
  if (t) {
    for (const [id, re] of Object.entries(RECIPE_KEYWORDS)) {
      const r = byId.get(id)
      const m = r ? re.exec(t) : null
      if (!r || !m) continue
      const need = needsOf(r, images, talentCount)
      push({ kind: 'recipe', id, recipe: r, title: r.name, reason: `「${m[0]}」`, need, ready: !need.length, score: 3 + m[0].length / 2 + (need.length ? 0 : 1) })
    }
    for (const [id, a] of Object.entries(APP_KEYWORDS)) {
      const m = a.re.exec(t)
      if (!m) continue
      const need = id === 'viral-video'
        ? [images < 1 ? '产品图' : '', videos > 0 || videoUrl ? '' : '参考视频'].filter(Boolean)
        : [images < a.minImages ? '实拍组图' : '', talentCount || talents.length ? '' : '模特库里的模特'].filter(Boolean)
      push({ kind: 'app', id, title: a.title, reason: `「${m[0]}」`, need, ready: !need.length, score: 3.5 + m[0].length / 2 + (images >= 2 ? 1.5 : 0) })
    }
    // Match personal templates by terms in their names.
    for (const r of recipes) {
      if (r.builtin) continue
      const words = r.name.split(/[\s·（）()、，,]+/).filter((w) => w.length >= 2)
      const hit = words.find((w) => t.includes(w))
      if (!hit) continue
      const need = needsOf(r, images, talentCount)
      push({ kind: 'recipe', id: r.id, recipe: r, title: r.name, reason: `我的模板 ·「${hit}」`, need, ready: !need.length, score: 3 + hit.length / 2 })
    }
  } else if (images > 0) {
    const row = BY_IMAGES.find((b) => images >= b.min && images <= b.max)
    row?.ids.forEach((id, i) => {
      if (id in APP_KEYWORDS) {
        const need = talents.length ? [] : ['模特库里的模特']
        push({ kind: 'app', id, title: APP_KEYWORDS[id].title, reason: `你附了 ${images} 张图`, need, ready: !need.length, score: 5 - i * 0.5 })
        return
      }
      const r = byId.get(id)
      if (!r) return
      const need = needsOf(r, images, talentCount)
      push({ kind: 'recipe', id, recipe: r, title: r.name, reason: `你附了 ${images} 张图`, need, ready: !need.length, score: 5 - i * 0.5 })
    })
  }
  // Prefer a specific match such as a white-background listing over the generic listing category.
  out.sort((a, b) => b.score - a.score)
  return { mode, modeReason: reason, url, videoUrl, params, talents: matchedTalents, suggestions: out.slice(0, 4) }
}
