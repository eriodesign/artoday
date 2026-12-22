import type { Fields } from './marketKit'

// These describe drawing techniques, not font files or category defaults.
// The sample glyphs live only in the picker and never enter a model request.
export const letteringStyles = [
  { id: 'open', label: '几何断笔', rule: '把字标画成一组分离的精密线段，字形宽扁，发丝般的等宽单线，不用常规黑体或宋体。方折改成同半径的小圆弧，横竖交会前提笔，空出几倍笔宽的明显缺口，斜线同角度削切。保留辨读关键笔画。短字标逐字隔开，字与字之间的空白接近一个字宽。整行四周留出大量空气。' },
  { id: 'contrast', label: '高反差宋体', rule: '窄长字面，细横粗竖，细线转折处有精确的三角顿角。撇捺先蓄力再收成极尖的笔锋，疏朗排列，保留纤细横线的清晰度。' },
  { id: 'speed', label: '斜切黑体', rule: '低重心、粗壮扁宽字面，整行统一前倾，沿共同斜轴削去端点。压缩字距而不粘连，用伸出的长横和斜切的空隙带动阅读方向。' },
  { id: 'ribbon', label: '连笔线条', rule: '流畅的单线骨架，笔锋在字内回环蓄势，上一字的收笔以自然细线连入下一字起笔。交叠处保留透气的字腔，避免多余花饰。' },
  { id: 'carved', label: '阴刻印面', rule: '把文字作为实色印面内的镂空。部件顺势延伸，疏密均衡，笔画切口带少许刀刻起伏。只有原标题入印，不加落款、图章或认证字样。' },
  { id: 'soft', label: '浑圆粗体', rule: '丰满的圆头笔画，柔和鼓起的外沿配合饱满字腔，重心略有高低，保持字间留白。让笔画本身形成轮廓，不套描边或卡通贴纸。' },
  { id: 'pixel', label: '像素点阵', rule: '用同一方形网格逐笔搭字。直线对齐格线，斜线用等节奏阶梯，留出方形字腔，保持整体辨读。背景不铺网格。' },
  { id: 'brush', label: '飞白行书', rule: '从真实运笔出发，起笔顿挫，转折厚重，长笔顺势提起露出飞白和锋尖。字势相互承接，疏密有别，避免给印刷体套粗糙纹理。' },
] as const

export function letteringStyle(value: unknown) {
  return letteringStyles.find(style => style.id === value)
}

// Layout replacements and photo-only jobs must not acquire a headline.
export function supportsLettering(id: string, f: Fields) {
  if (id === 'product_poster') return !['fashion', 'lookbook'].includes(f.posterStyle)
  return ['product_detail', 'product_main', 'extreme_detail', 'garment_detail', 'promo_banner'].includes(id)
}

export function letteringBrief(f: Fields, phase: 'plan' | 'render' | 'direct' = 'plan') {
  const rendering = phase !== 'plan'
  if (f.fontPresetEnabled || (rendering && f.layerCopy)) return ''
  const selected = letteringStyle(f.detailLettering)
  if (!selected && phase === 'render') return ''
  return [
    '只处理本来允许出现的创意标题。实物印字、原品牌标识和用户限定的原文不可改写。无字时跳过。不要把造字说明印进图里。',
    selected ? '用户指定的标题造字方向：' + selected.label + '。' + selected.rule
      : '有字体或风格样本时优先解读样本中展示字的独特笔法。没有指定字形时，试想几种骨架、粗细对比、接笔和留白完全不同的方案，按本次主张、文字系统和缩小后的辨认度选择，也可以原创其他手法。不要靠产品类别套用固定字体。',
    !selected && '可自由组合或舍弃的造字灵感：' + letteringStyles.map(s => s.label).join('、') + '。不得把选项写进文案。',
    !rendering && '只交付胜出的做法。针对实际标题中的字，说明共用的造字规则和有辨识度的笔画变化。小字单独排印，不沿用装饰笔法。',
  ].filter(Boolean).join('\n')
}
