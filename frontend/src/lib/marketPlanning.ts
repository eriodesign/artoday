import type { Fields, MarketFormSpec } from './marketKit'
import templates from './marketPrompts.json'
import { productDetailPlan } from './productDetail'

// Implement the desktop client's composition choices without the original
// hard-coded nine-section output contract. One formatter owns the count.
const garmentStyles: Record<string, string> = {
  minimalist: '极简高级。浅灰或米白背景，柔和侧光、克制留白与清晰轮廓；大图展示版型，细节用对齐的小图。',
  fashion: '时尚潮流。城市街景与硬质背景，方向性光线、低机位和动态步态；用大小错落的画面组织全身与局部。',
  nature: '自然外拍。选择与穿着季节相符的真实外景，漫射日光、真实肤色，利用步行和倚靠展现面料垂坠感。',
  selfie: '轻奢自拍。干净室内、窗边柔光、镜中或手持视角。手机不挡脸和服装结构，避免镜像文字和重复肢体。',
  film: '复古颗粒。暖调胶片、低饱和环境、轻微颗粒和自然阴影。保持服装本色和纹理清晰，文字区域不加颗粒。',
  custom: '按用户描述确定光线、地点、人物造型和排版。将同一组风格约束逐屏写入场景层。',
}
function garmentSequence(count: number, sizeTable = false) {
  return [
    '从本款可观察到的轮廓、面料表现和关键结构出发，推断试穿时最值得验证的地方，按重要性安排取景。先让人认清款式，再用不同动作与局部证据回答余下的问题。只拍实物有的部位，避免固定顺序套用或补造背面。',
    sizeTable && '第' + count + '屏为尺码表，完整排入用户提供的表头、单位和数据，不再叠加其他文案。',
  ].filter(Boolean).join('\n')
}

export function planningTemplate(id: string, f: Fields, count: number): string {
  if (id === 'product_detail') return productDetailPlan(f, count)
  if (id === 'garment_detail') return [
    templates.garment_detail, garmentStyles[f.garmentStyle] || garmentStyles.minimalist,
    f.garmentDetailScreenPlanMode === 'manual' ? '逐屏类型严格遵守用户配额。' : garmentSequence(count, f.useSizeTable),
  ].join('\n')
  if (id === 'product_poster' && f.posterStyle === 'lookbook') {
    return '拍摄杂志画册内页。真实商品为核心，一张大幅全景搭配一张局部近景与一至两张微距细节。保持同一款式、颜色和光线，按网格形成紧凑的编辑排版。主副标题作为小字号页眉，仅使用用户文字，不添加虚构品牌、页码或折扣。'
  }
  if (id === 'product_poster' && f.posterStyle === 'fashion') {
    return '按版式底稿严格原位换品。保留原图分区、图文占比、主体位置与相对尺度、留白、背景、光线、裁切、前后景层次和标题层级。原图为手持或使用演示时保留手势与接触关系，按新商品实际尺寸调整握法。原图有前景重复陈列、色块标签、曲排或页脚则在原位置换成新商品和对应用户文案。移除旧商品、品牌、水印、旧字和标记。不得改成独立静物摄影，不额外增加放大框或拼贴。'
  }
  let text = templates[id as keyof typeof templates] || ''
  if (id === 'sku') return text + (f.skuKeepLayout
    ? '各款严格继承母版版式、底框、字号、对齐与光影，只替换指定商品和可变文字。'
    : '各款允许重新排版，只保留固定内容与品牌风格。')
  if (id === 'buyer_show') {
    text = text.replace(f.buyerShowMode === 'consistent' ? /^随机买家秀：.*$/m : /^一致性买家秀：.*$/m, '')
  }
  if (id === 'extreme_detail') {
    const manual = f.extremeDetailScreenPlanMode === 'manual'
    const structure = manual ? '逐屏类型和数量严格按用户配额执行；每一屏选择与该类型对应的不同证据。'
      : count === 1 ? '仅一屏：以最有辨识度的整体画面回答最重要的一个选购问题。'
        : count === 2 ? '首屏用整体画面识别商品，末屏放大最值得核对的一个细节。'
          : '第1屏展示整体识别点和实际状态。' +
            (count === 3 ? '第2屏以不同机位或局部对照解释最关键的可见差异。'
              : '第2至' + (count - 1) + '屏按选购优先级选择不同的细节、使用情境或核对步骤，每屏都要有新增信息。') +
            '第' + count + '屏用可见实物关系帮助买家完成购买前核对。'
    return [
      templates.extreme_detail, structure, productGuidance,
      f.extremeDetailMode === 'manual' && '按用户卖点清单分配证据，相关卖点可合并，不要跨屏重复。',
      f.targetPlatform === 'amazon' && amazonCopy,
    ].filter(Boolean).join('\n')
  }
  return text
}

// A direct image node has no copywriter step. Separate printable strings
// from visual direction and never ask the image model to output a plan.
export function directArtwork(id: string, f: Fields, template: string) {
  const banner = id === 'promo_banner'
  const photo = id === 'buyer_show'
  const lines: string[] = photo ? [] : banner
    ? [f.mainTitle, f.priceTag, f.subTitle, f.promotion]
    : [f.mainTitle, f.productName, f.subTitle, f.ingredients, f.activity]
  const copy = [...new Set(lines.flatMap(s => (s || '').split('\n')).map(s => s.trim()).filter(Boolean))]
  return [
    template,
    f.styleInput && '视觉要求（不印出说明）：' + f.styleInput,
    banner && f.festival && '节日氛围（只用于布景和色彩）：' + f.festival,
    banner && f.featureGroup.length > 0 && '其他视觉元素（不印出说明）：' + f.featureGroup.join('、'),
    photo && f.productName && '拍摄商品（仅供识别）：' + f.productName,
    photo ? '除商品原生标识和用户明确要求的文字外，不叠加任何文案。'
      : copy.length ? [
        '【本张唯一可见文案】', ...copy,
        f.outputLanguage ? visibleLanguage(f.outputLanguage) + '仅翻译上述文字，商标、型号、数字、单位、价格和标点保持原样。' : '逐字保留原文、语言、数字、标点和大小写。',
        '每条仅出现一次，不增删文案，不印出说明、字段名、参考图旧字。保留商品自身标识。',
      ].join('\n') : '本张无叠加文字。只保留商品自身标识，不抄参考图上的文字或虚构卖点。',
  ].filter(Boolean).join('\n')
}

function visibleLanguage(language: string) {
  const target = language === '中英' ? '中英双语，中文为主，英文为辅' : language
  return '可见文案使用' + target + '。'
}

export function languageRule(language: string) {
  if (!language) return ''
  return visibleLanguage(language) + '策划时翻译用户提供的文案，保留商标、型号、单位、数字与商品原生标识。字段名和分屏标记始终使用指定的中文格式。'
}

const productGuidance = '区分图上看得到的外观与需要资料证实的性能。只从当前商品图和用户事实判断形状、颜色、比例、接触方式与使用状态。不要凭照片推断内部构造、精确尺寸、成分或适用范围。'


const amazonCopy = '按 Amazon A+ 商品说明撰写。用中性、可验证的短标题和说明，禁止价格、折扣、限时、排名、比较竞品、绝对化承诺、未经证实的功效或认证，不虚构评价或引导下单。'

export function detailLanguage(spec: MarketFormSpec, f: Fields) {
  if (!spec.autoLanguageFrom) return ''
  return f[spec.autoLanguageFrom] === 'amazon' ? '英文' : '中文'
}

// Clone runs directly on the image node. Each node receives exactly one layout
// and the same product set, never the other layouts or their copy.
export function cloneInstructions(spec: MarketFormSpec, f: Fields) {
  const layout = spec.fields.find(field => field.n === 'referenceStyle')!
  const literal = f.cloneMode === 'specified'
  const reflow = f.referenceStyle === '重新组织布局'
  return [
    templates.clone_detail, layout.guidance?.[f.referenceStyle] || layout.guidance?.[String(layout.d)], productGuidance,
    '核对图1的主光方向、高光宽度、投影边缘与遮挡顺序。按新商品材质重建反射、接触阴影与投影，调整手势、倒影和局部放大内容。识别原排版中展示字的骨架、开口、字距与正文的反差，用新文案重绘，不能用原商标充当标题。',
    f.styleInput?.trim() && '全组视觉要求：' + f.styleInput.trim() + '。氛围、光线、色调与人物造型优先遵循该要求，保持商品本色。这些说明不作为画面文案。',
    literal ? '仅排印本张最终确认文案，逐字保留原文和换行，沿用图1的文字层级与对齐方式。不翻译、不补写。指定无文字时去掉全部外加文案。' : [
      f.cloneMode === 'amazon' ? amazonCopy : '为国内电商详情页撰写自然简短的产品说明。不要照搬营销承诺或促销角标。',
      visibleLanguage(f.outputLanguage || detailLanguage(spec, f)),
      '检查图1画面中独立于商品的印刷文案。若为纯照片、只有包装印字、品牌标识或水印，则维持无外加文案。若有海报文字，必须把新文案清晰地印在成图上。保留文字的版面功能，不得交付无字照片。',
      reflow ? '按新的网格安排标题、标签和说明，保持信息层级清晰。' :
        '逐一对应标题、副标题、色块标签、沿轮廓曲排的短句和页脚小字，保留各自的文字位置、行数、字号层级、字体风格、颜色、底色和对齐。按原空间缩短新句，文字不可压住主体。',
      '没有填写名称或卖点时，用图2可见的商品类别作标题，以色彩、造型、图案或结构写短句代替旧卖点。每处只写一个不同的具体特征，优先具体名词。没有依据时，不宣称舒适、适合所有人或有其他款式。不得因缺少营销资料而删掉标题或清空文字区。',
      f.mainTitle?.trim() && '产品名称（仅用于识别商品，不强制印出）：' + f.mainTitle.trim(),
      f.productFacts?.trim() && '用户确认的商品特点（优先于推测，每张只选与当前区域对应的事实）：\n' + f.productFacts.trim(),
    ].filter(Boolean).join('\n'),
  ].filter(Boolean).join('\n')
}
