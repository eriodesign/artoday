import type { Fields } from './marketKit'
import { letteringBrief, supportsLettering } from './displayLettering'

// Each pass sees the actual sources. Keep the role-specific directive in the
// render request too, so a vague intermediate summary cannot erase the brief.
export function referenceBrief(roles: string[], rendering = false, text = true) {
  const style = roles.includes('reference')
  const layout = roles.includes('layout')
  const light = roles.includes('lighting')
  if (!style && !layout && !light) return ''
  return [
    rendering ? '对照本屏实际接入的参考图完成' + (text ? '摄影与排印' : '摄影') + '，用户指定的图位和已确认设计优先。' : '直接看参考原图，逐项核对下列关系。用户指定的创意和各图用途优先于参考，前一轮摘要没有提到的特征也要核对。',
    style && '风格参考决定画面的表现力度。主视觉重建参考的镜头高度、前后透视、视觉重心和虚实层次。先看商品哪些面朝向镜头、哪些几乎看不见，再以本品特征重新构图。仅沿用配色不算匹配。',
    (style || light) && '从' + (light ? '光影' : '风格') + '参考读出明暗交界在哪里、光源相对主体的方位、软硬、亮部面积和轮廓变化。以同等视觉分量重建光场，保留反差与戏剧强度。认真对照参考中主体自身的曝光。光从哪一边擦过表面，哪里形成窄而亮的反射，哪里大面积压暗？让环境光切实改变受光面、背光面和投影。若参考是强逆光，按最亮的区域曝光，允许前景深黑，边缘高光从亮区溢出，正面克制补光，绝不能只在平光商品背后贴一团光晕。',
    !text && layout && '仅借鉴排版参考的主体比例、重心、留白和前后景遮挡。',
    text && (style || layout) && '从' + (layout ? '排版' : '风格') + '参考读出视线先后、画面与字的穿插、留白形状和字阶反差。有字时先认清哪一行是独特的展示字标，哪一行是强信息标题，保留各自的视觉角色、字面比例、笔画构造和疏密。给新字标设计一套能被认出的造字规则，贯穿整行的骨架、笔端、开口和负空间。缩小也要看出设计，不能只换字重和字距，不能退回默认印刷体加个小装饰。专门的字体要求优先。',
    rendering && text && (style || layout) && '如本屏指定创意字标，按原创标志逐笔绘制矢量轮廓。开口要能看到背景穿过，斜角、弧度和笔画间隙要在缩略图上看得出。专门设计的笔画只用于展示字，品名、信息标题与小字各自独立排印。不可修改用户的原标志。',
    '只转译对应的设计手法。不要挪用参考中的商品外形、标识、文案、性能图表或数据，不复刻整幅构图。',
  ].filter(Boolean).join('\n')
}

// Select a communication goal by workflow. The source material determines
// the product, art direction, point of view and level of detail.
const goals: Record<string, string> = {
  product_main: '以搜索列表缩略图检验可读性。遮住字后也能辨认商品和本张独有的卖点。以轮廓、视角与明暗分出主次，少用贴片。平台、白底图与禁字要求优先。',
  extreme_detail: '让买家能用眼睛核对本屏的结论。先找到能说明差异的实物位置，再决定放大、并置或用实际动作验证。标注准确落在证据上，没有依据就不画图表。标题给出判断，说明补足判断所需的条件，不复述标题。',
  garment_detail: '以实拍可见的剪裁与穿着效果回答选购问题。动作引起的拉力、褶皱与垂落应能在结构近景中找到原因。特写与全身图的细节位置一致。尺码表只排原始数据，表头与数字保持清晰。',
  garment_visual: '把人物放进有实际动机的瞬间。按姿势校验重心、关节和服装受力，动作中保留能辨认版型的轮廓。让环境光照到人物和衣料，接触处有可信阴影。同组保持人物、搭配和比例，不照搬首张姿势。',
  product_poster: '先从实物造型、目标受众和主张中找出一个有辨识度的画面构想。用透视、光线或空间关系把主张拍出来。让已有标题顺应轮廓与负空间，字与摄影共用视觉重心。避免一侧贴商品照、一侧放文字框。',
  promo_banner: '按投放画幅重新取景。先找出第一眼该读到的商品与利益点，再为已提供的价格、条件和日期安排次序。改变画幅时重排字行与光线走向，保护裁切安全区，保持商品比例。创意笔法仅用于主标题，数字、单位、限制条件独立清晰。',
}

export function artworkDirection(id: string, f: Fields, roles: string[], phase: 'plan' | 'render' | 'direct', allowTitle = true) {
  const planning = phase === 'plan'
  if (id === 'buyer_show') return [
    planning && '同一人物在同一环境里完成一件真实的事。按动作进展选择各张独有的瞬间，每张写清拍摄者的位置、人物正在做什么和商品所处状态。',
    '先弄清商品怎么用、和什么一起用。保留必要的配套物和生活痕迹。人入镜时对准操作目标，核对左右朝向、握持部位、遮挡和相对大小。光线来自现场，取景要符合拍摄者当时能站的位置。',
    roles.includes('reference') && '只借用参考中可信的现场光向、取景距离和空间关系，保留手机拍摄质感。不照搬身份、广告排版或文案。',
  ].filter(Boolean).join('\n')
  const goal = goals[id]
  if (!goal) return ''
  const title = supportsLettering(id, f)
  if (id === 'product_poster' && !title) return ''
  const text = title && allowTitle && !f.fontPresetEnabled && !(phase === 'render' && f.layerCopy)
  return [
    planning && '结合用户需求和商品图判断商品类型、实际用途、受众与选购顾虑。比较不同视觉表达，选能解释实物特点、符合参考气质的一种。只将结论写入各屏指定层次。图位及素材绑定优先，白底、纯局部和表格不用海报构图。',
    goal,
    planning && '多张时逐张核对新增信息。去掉标题仍能看出各张回答的问题不同。按证据改变景别、视点、动作与文字密度，保持色调和版面秩序。避免同一商品照反复换背景。',
    roles.includes('scene') && '场景参考只决定环境、空间纵深和尺度，商品按真实用途融入现场。',
    roles.includes('pose') && '姿势参考只借用动作和视角，按本品结构校正接触点与遮挡，不改变人物身份。',
    referenceBrief(roles, !planning, text),
    text && letteringBrief(f, phase),
  ].filter(Boolean).join('\n')
}
