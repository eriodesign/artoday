export const swatches = [
  ['炭黑', '#292B2F'], ['米白', '#F1EBDD'], ['棕褐', '#925D3D'], ['酒红', '#932C40'],
  ['柑橘橙', '#E9692C'], ['雾粉', '#E8B6BC'], ['苔绿', '#637749'], ['钴蓝', '#264DCB'],
]

export const isHexColor = (v: unknown): boolean => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v)

const targets: Record<string, string> = {
  ...Object.fromEntries(swatches),
  红色: '#D62626', 蓝色: '#264DCB', 绿色: '#228B44', 黄色: '#F9CD28',
  粉色: '#E8B6BC', 橙色: '#E9692C', 黑色: '#171717', 白色: '#FFFFFF',
}

// Keep the target in one editable field so subsequent choices don't conflict with the original brief.
export function prefillRecolor(text: string) {
  const match = /(?:改成|改为|换成|换为|目标色[：:]?)\s*(#[0-9a-f]{6}(?![0-9a-f])|[\u4e00-\u9fff]{2,4})/i.exec(text)
  const token = match?.[1] ?? text.match(/#[0-9a-f]{6}(?![0-9a-f])/i)?.[0]
  if (!token) return
  const name = isHexColor(token) ? token : Object.keys(targets).find((key) => token.startsWith(key))
  if (!name) return
  const start = match ? match.index + match[0].length - token.length : text.indexOf(name)
  const end = start + name.length
  return {
    targetColor: targets[name] ?? name.toUpperCase(),
    instruction: text.slice(0, start) + '所选颜色' + text.slice(end).replace(/^色/, ''),
  }
}
