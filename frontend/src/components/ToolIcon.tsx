import {
  ImagePlus, Video, type LucideIcon,
  Scissors, Square, Palette, Scan, ScanSearch, DropletOff, Eraser, Brush,
  RemoveFormatting, Languages, Shirt, Mountain, MonitorUp, Film, Clapperboard, VideoOff,
} from 'lucide-react'

export const toolDesign: Record<string, [LucideIcon, string]> = {
  cutout: [Scissors, '自动分离主体，生成透明背景图片。'],
  white: [Square, '将商品背景替换为纯白色。'],
  color: [Palette, '选择背景色，统一商品图的底色。'],
  standard: [Scan, '调整尺寸与四周留白，统一主图规格。'],
  upscale: [ScanSearch, '放大图片，增强纹理与细节。'],
  watermark: [DropletOff, '自动识别叠加水印。指定区域请用「精准消除」。'],
  erase: [Eraser, '涂抹需要移除的区域，补全周围背景。'],
  fill: [Brush, '涂抹要修改的区域，描述新的画面。'],
  remove_text: [RemoveFormatting, '清除画面文字并修复背景。'],
  translate: [Languages, '翻译图片文字，保留原有排版。'],
  try_on: [Shirt, '上传人物照片和服饰图，预览上身效果。'],
  scene: [Mountain, '描述新场景，为商品替换拍摄环境。'],
  video_upscale: [MonitorUp, '提升视频分辨率，增强画面细节。'],
  video_watermark: [Film, '自动移除视频中的叠加水印。'],
  video_background: [Clapperboard, '分离视频主体，可上传图片替换背景。'],
  video_erase: [VideoOff, '描述要从视频中移除的对象及位置。'],
}

export function ToolIcon({ id }: { id: string }) {
  const Icon = toolDesign[id]?.[0] ?? (id.startsWith('video_') ? Video : ImagePlus)
  return <Icon size={17} aria-hidden />
}
