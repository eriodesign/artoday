import { styles, type Fields, type MarketFormSpec } from './marketKit'
import templates from './marketPrompts.json'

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
// Preserve the nine distinct shots in the desktop series. Short sets pick
// complementary shots, and long sets add details without duplicating a page.
const productShots = [
  '首屏卖点总览。主产品大图，品牌与标题清楚，核心卖点不超过三条',
  '真实使用特写。展示正确握持、触点、工作状态与自然比例',
  '解决方案。用场景解释一个需求和对应益处；有活动时仅在本屏展示活动信息',
  '产品细节。主视角配局部放大，标注对应结构和材质',
  '功能卖点矩阵。将已知功能分别对齐实拍局部，避免重复或虚构参数',
  '人物与产品。自然演示使用方式和真实尺寸关系，商品仍是画面主体',
  '场景一。适用环境的广角画面，侧重空间和产品比例',
  '场景二。改变机位，表现交互动作和关键功能',
  '场景三。生活化静物近景，克制收尾',
  '材质微距。清晰展示真实表面处理与边缘过渡',
  '工艺拆解。并置两处可见结构，禁止臆造内部构造',
  '规格参数。仅列用户给定的数据，标明单位；没有参数则展示实物比例',
  '产品侧面。还原外轮廓与厚度，不凭空添加不可见部件',
  '操作步骤。分解已知用法，动作顺序清晰，缺少说明时改为外观展示',
]
const garmentShots = [
  '品牌主视觉。清楚展示指定模特面部与穿搭，主体和主标题错开',
  '姿态海报。自然动作展示衣服垂坠，门襟和袖口无遮挡',
  '搭配推荐。主造型配局部小图，搭配说明遵守用户文案语言',
  '面料与结构。左侧大图，右侧上下两张特写，分别标注对应位置',
  '双全身。等比例展示正面与侧面，保持搭配和人物一致',
  '双半身。等比例并列，突出领口、肩线与袖型',
  '日常动作。抓拍人物行走时的自然褶皱与廓形',
  '机位变化。保持场景色调，换视角展示整体轮廓',
  '服装平铺。中性背景下展示单品全貌，禁止添加人物',
  '领口或腰头近景。真实表现收边、走线和五金',
  '袖口或裤脚近景。清楚还原目标部位的裁剪与材质',
  '侧面版型。自然站姿展示松量、长度与比例',
  '面料微距。保留真实纹理与光泽，不标注未知成分',
  '场景穿搭。人物、服装与配饰沿用全组设计，交代真实使用环境',
]
function sequence(shots: string[], count: number, sizeTable = false) {
  const indices = count === 3 ? [1, 2, shots === garmentShots ? 4 : 3]
    : count === 5 ? [1, 2, 3, 4, 9]
      : count === 14 ? [1, 2, 3, 4, 10, 11, 5, 6, 12, 13, 7, 8, 14, 9]
        : count === 9 ? [1, 2, 3, 4, 5, 6, 7, 8, 9]
          : Array.from({ length: Math.max(1, Math.min(shots.length, count)) }, (_, i) => i + 1)
  const list = indices.map((i) => shots[i - 1] ?? shots[0])
  if (sizeTable && list.length) list[list.length - 1] = '尺码表。完整排入用户提供的表头、单位和数据，不再叠加其他文案'
  return list.map((v, i) => (i + 1) + '. ' + v).join('\n')
}

export function planningTemplate(id: string, f: Fields, count: number): string {
  if (id === 'product_detail') {
    const style = (f.styleId in styles ? f.styleId : 'custom') as keyof typeof styles
    return [
      '电商产品详情页。先观察实物，整组保持同一商品、色彩体系、光源方向、网格与字号层级。不得发明参数、认证、对比数据、优惠或配件。',
      '详情风格：' + styles[style], templates[style],
      '按以下顺序设计，每个主题一屏。缺少数据的主题改用可见产品细节，不留空屏。', sequence(productShots, count),
      '活动信息只在有活动输入时放入第三屏。逐屏说明景别、主体位置、背景材质、图文占比、留白和可读对比度。不同屏展示不同信息，避免重复主标题。',
    ].join('\n')
  }
  if (id === 'garment_detail') return [
    templates.garment_detail, garmentStyles[f.garmentStyle] || garmentStyles.minimalist,
    f.garmentDetailScreenPlanMode === 'manual' ? '逐屏类型严格遵守用户配额。' : sequence(garmentShots, count, f.useSizeTable),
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
      templates.extreme_detail, structure, productGuidance(f),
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

function productGuidance(f: Fields) {
  const wig = f.category === '假发与发饰' || /假发|\bwigs?\b/i.test([f.mainTitle, f.productFacts, f.featureGroupText].join(' '))
  return wig ? '若商品是假发，发型、长度观感和发色只参考新商品。正面展示分缝和整体轮廓，局部可说明发根到发梢的色调、卷度和垂落位置。仅凭外观不能断定真人发、长度数值、帽围、蕾丝内网或卡扣。核对尺寸时可提示买家自行比对，不宣称普遍适配。' : ''
}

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
    templates.clone_detail, layout.guidance?.[f.referenceStyle] || layout.guidance?.[String(layout.d)], productGuidance(f),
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
