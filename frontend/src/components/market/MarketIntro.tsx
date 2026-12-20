import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { Check, ChevronLeft, ChevronRight, CopyPlus, Expand, WandSparkles } from 'lucide-react'
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '@/components/ui/dialog'
import { ApiOptions } from '@/views/AppIntroView'
import { marketTemplate } from '@/lib/marketBoard'
import { formSpecs } from '@/lib/marketKit'
import { trailApps } from './Trail'
import { EditPresets } from './EditPresets'
import '@/styles/marketIntro.css'

const guides: Record<string, [string, string, string, string]> = {
  story_frames: ['一段故事，可另加角色（模特库或照片）、场景和道具图', '1–6 张独立分镜', '设定主题和动作，再逐镜选择机位、焦距和光圈。共用图可以逐镜替换或停用。', '检查受影响的镜头和预计积分，再生成。结果中可以单独重做一镜。'],
  panorama: ['一张宽高比为 2:1 的 360° 等距柱状全景图', '1–6 张独立透视图，长边 1920 像素', '选择画幅和机位数。逐个切换机位，拖动画面调整方向，收窄水平视场可放大远处细节。', '点「导出机位」生成 PNG，或在画布把各机位接到分镜的场景参考。封面为全景概念示意。'],
  tone_curve: ['1–14 张照片', '逐张输出调色后的新图', '选择预设或拖动控制点。向上提亮，向下压暗，点击原图可对比。', '整组共用一条 RGB 曲线，按原尺寸输出，保留透明度。无需选择模型。'],
  text_to_image: ['一段画面描述', '1–5 张图片', '描述主体、构图、光线和风格，或为每一张分别写提示词。', '选择画面比例和分辨率，点击生成后可逐张查看、下载或继续编辑。'],
  single: ['原图，批量最多 14 张', '单图可加 8 张辅助参考，支持批量输出', '自定义编辑可直接填写要求，也可以选用下面的预设再修改。', '搭配试穿时可上传整套穿搭，或依次添加上装和下装。选「一人多套」可让同一人分别试穿最多 5 套衣服。人物和服装都能从灵感图库选取。'],
  wig_tryon: ['假发实拍图和模特正面照各 1 张，可选场景、姿势和服装参考图', '单套可先确认首图，批量最多 4 套、共 14 张', '场景、姿势和穿搭可分别用文字、图库或上传图片指定。', '每个场景直接参考定妆照、模特正面照和假发实拍图。'],
  outfit_series: ['同款服装实拍 1–3 张和一张模特正面照', '最多 4 套，每套 1–6 张，合计最多 14 张', '先选模特、场景和搭配，再复制一套，单独替换需要变化的素材。', '每套的后续镜头直接参考本套首图。示例为效果示意，细节以实际出图为准。'],
  garment_visual: ['1–8 张服装图，可选模特（模特库或照片）', '1、3、5 或 9 张上身图', '选择生成人物，或从模特库指定模特，补充动作、拍摄场景和风格。', '策划不同角度的构图，再根据相同的服装参考生成系列照片。'],
  garment_detail: ['1–8 张服装图，可选模特和尺码表', '3、5、9 或 14 屏，可拼长图', '选择拍摄风格、版型、材质和模特展示等屏型，按需加入上装或下装尺码表。', '可以先核对每屏文案，再统一字体风格，生成分屏和长图。'],
  product_poster: ['1–8 张产品图', '1、3 或 5 张海报', '可选商业产品、杂志画册或参考版式。使用参考版式时请另加风格图。', '确定画面风格与文案语言，查看不同海报构图。'],
  product_detail: ['1–8 张产品图、主标题', '3、5、9 或 14 屏，可拼长图', '从六种风格中选择一款，补充产品名、卖点和关键参数。', '按所选屏数规划内容，再分别生成画面。开启拼接后仍保留单屏图片。'],
  extreme_detail: ['1–8 张产品图，可选模特（模特库或照片）', '1–14 屏，保留单图并可拼接长图', '填写商品事实，按买家选购时的问题自动策划，或逐屏指定卖点、文案和素材。', '预览并确认文案，生成统一风格的分屏，可同步输出长图。'],
  product_main: ['1–6 张产品图，可选模特（模特库或照片）', '1、3、5、7 或 9 张主图', '选择目标平台，自由搭配封面、白底、细节与场景图。', '可以为每张图绑定商品和模特，确认文案后生成整套主图。'],
  clone_detail: ['1–6 张产品图、1–14 张版式参考', '每张参考图对应一张成品', '每张版式参考单独使用。第一张产品图决定主体，其余产品图补充细节。长图可先等分切片。', '选择国内平台、亚马逊 A+ 或指定文案。自动模式只改写版式中的文案，纯照片不加字。'],
  buyer_show: ['1–8 张产品图，可选模特库模特', '1、3 或 5 张生活场景图', '描述人物、光线和使用环境，选择随机场景或保持人物一致。', '生成生活化的展示效果。一致模式会将首图作为后续画面的参考。'],
  promo_banner: ['1–8 张产品图、核心卖点', '1–5 张独立推广图', '输入产品名后可先分析素材，提炼卖点并补充价格与促销活动。', '使用统一画幅，或开启「按投放用途组合」，按选择顺序为每种用途单独构图。'],
  sku: ['产品图、产品名、变体名称', '一张母版与各规格变体图', '新建母版或上传已有母版，注明固定内容和需要保留的版式。', '为各个规格添加名称、文案或专属图片，按顺序生成母版和变体。'],
}

type IntroProps = {
  id: string
  mode: string
  cost: string
  canCopy: boolean
  setupActive?: boolean
  applyPreset?: (patch: Record<string, unknown>) => void
}

export function MarketIntro({ id, mode, cost, canCopy, setupActive, applyPreset }: IntroProps) {
  const app = trailApps.get(id)!
  const spec = formSpecs.get(id)!
  const { imageEdit: edit, quickSetup } = spec
  const [needed, outputs, step1, step2] = edit?.guide ?? guides[id] ?? ['请按右侧表单准备素材', '按参数输出成图', '在右侧表单填写参数并查看实时预估。', '提交后可在任务中心查看进度与成品。']
  const apiRecipe = useMemo(() => {
    try {
      const r = marketTemplate(id).recipe
      return r.nodes.length ? r : null
    } catch {
      return null
    }
  }, [id])
  const [selected, setSelected] = useState(0)
  const [zoom, setZoom] = useState(false)
  const pictures = ['cover', 'example'].map((kind) => '/market/' + id + '-' + kind)
  const caption = app.title + ' · 示例 ' + (selected + 1)
  const flip = () => setSelected((n) => 1 - n)
  return <div className="mi-page">
    <div className="mi-body">
      <section aria-label="应用示例">
        <div className="mi-photo">
          <button type="button" onClick={() => setZoom(true)} aria-label="放大示例"><img src={pictures[selected] + '.webp'} alt={caption} /><Expand size={17} /></button>
          <button type="button" className="mi-prev" onClick={flip} aria-label="上一张"><ChevronLeft size={18} /></button>
          <button type="button" className="mi-next" onClick={flip} aria-label="下一张"><ChevronRight size={18} /></button>
        </div>
        <div className="mi-strip">
          {pictures.map((url, i) => <button type="button" key={url} aria-pressed={selected === i} onClick={() => setSelected(i)}><img src={url + '-sm.webp'} alt={'示例 ' + (i + 1)} /></button>)}
          <span>{edit?.mode === 'remove_bg' ? '透明背景示意' : id === 'product_views' ? '四格概念示意' : edit || id === 'tone_curve' ? '前后对比示意' : '效果示例'}　{selected + 1} / 2</span>
        </div>
      </section>
      <section className="mi-info">
        <h2>使用说明</h2>
        <dl>
          <dt>准备素材</dt><dd>{needed}</dd>
          <dt>输出内容</dt><dd>{outputs}</dd>
          <dt>运行方式</dt><dd>{mode}</dd>
          <dt>预计用量</dt><dd aria-live="polite">{cost}</dd>
        </dl>
        <ol><li>{step1}</li><li>{step2}</li></ol>
        {applyPreset && quickSetup && <button type="button" aria-pressed={setupActive} className="mk-primary mt-5 w-full" onClick={() => applyPreset(quickSetup.values)}>
          {setupActive ? <Check size={16} /> : <WandSparkles size={15} />}{quickSetup.label}
        </button>}
        {canCopy && <Link className="mk-secondary mi-copy" to={'/apps/new?from=' + encodeURIComponent(id)}>
          <CopyPlus size={15} />复制到我的应用
        </Link>}
        {apiRecipe && <div className="mi-api mt-3"><ApiOptions recipe={apiRecipe} /></div>}
      </section>
    </div>
    {applyPreset && spec.presetArt && <section className="mi-presets">
      <h2>试试这些编辑效果</h2>
      <EditPresets spec={spec} apply={applyPreset} />
    </section>}
    <Dialog open={zoom} onOpenChange={setZoom}>
      <DialogContent className="max-w-[min(92vw,1150px)]">
        <DialogTitle>{caption}</DialogTitle>
        <DialogDescription className="sr-only">应用示例大图</DialogDescription>
        <img className="max-h-[75dvh] w-full rounded-lg object-contain" alt={caption} src={pictures[selected] + '.webp'} />
      </DialogContent>
    </Dialog>
  </div>
}
