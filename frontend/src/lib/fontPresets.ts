export const fontPresets = [
  {
    'id': 'modern_common_black',
    'name': '现代通用黑',
    'promptHint': '现代、干净、清晰的无衬线标题风格，字形端正，笔画利落，适合电商主标题与信息排版。'
  },
  {
    'id': 'luxury_serif',
    'name': '轻奢衬线',
    'promptHint': '轻奢、高级、带有精致品牌感的衬线标题风格，字形优雅，层级分明，适合品质型画面。'
  },
  {
    'id': 'gentle_handwritten',
    'name': '温润人文楷',
    'promptHint': '温润、规整、带有人文气质的楷体标题风格，亲和但不松散，适合生活方式、文化感和柔和内容型画面。'
  },
  {
    'id': 'thorn_rose',
    'name': '强势标题黑',
    'promptHint': '强势、醒目、带海报张力的中文标题风格，字形厚重明确，适合活动、促销、快消与大字主标题场景。'
  },
  {
    'id': 'logo_decorative',
    'name': '品牌 Logo 感',
    'promptHint': '有品牌标志感和海报识别度的标题风格，字面张力强，适合强调主标题存在感。'
  },
  {
    'id': 'butter_pop',
    'name': '圆润亲和体',
    'promptHint': '常见圆体风格的中文标题，圆润、轻松、亲和，识别稳定，适合零食、母婴、日用和年轻化商品氛围。'
  },
  {
    'id': 'brush_kai',
    'name': '毛笔楷书感',
    'promptHint': '带毛笔楷书感的中文标题风格，笔画有手写温度，适合中式、文化、自然调性画面。'
  },
  {
    'id': 'kaisei_decol',
    'name': '日系装饰明朝',
    'promptHint': '带日系装饰气质的衬线标题风格，个性鲜明，适合包装感和内容型视觉标题。'
  }
]

export function drawFontCard(canvas: HTMLCanvasElement, id: string, color: string, scale: number) {
  const preset = fontPresets.find((p) => p.id === id) ?? fontPresets[0]
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  canvas.width = 1080
  canvas.height = 360
  const font = ['brush_kai', 'gentle_handwritten'].includes(id) ? 'KaiTi, STKaiti, serif'
    : ['luxury_serif', 'kaisei_decol', 'logo_decorative'].includes(id) ? 'Songti SC, serif' : 'sans-serif'
  const rgb = color.slice(1).match(/../g)?.map((x) => parseInt(x, 16)) ?? [0, 0, 0]
  ctx.fillStyle = rgb[0] * .299 + rgb[1] * .587 + rgb[2] * .114 > 155 ? '#242421' : '#f4f3ed'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.fillStyle = color
  ctx.font = (id === 'thorn_rose' ? '900 ' : '600 ') + 0.92 * scale + 'px ' + font
  ctx.fillText('细节之美', 64, 178)
  ctx.font = '40px ' + font
  ctx.fillText(preset.name + '   /   Artoday', 68, 275)
}
