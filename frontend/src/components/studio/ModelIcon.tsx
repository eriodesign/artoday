import { Box, Layers3, Sparkles } from 'lucide-react'
import { brandFor } from '@/lib/brandMarks'
import { modelBrand } from '@/lib/models'

export function ModelIcon({ code, brand, size = 18 }: { code?: string; brand?: string; size?: number }) {
  const key = brand || (code ? modelBrand(code) : '自动')
  const mark = brandFor(code || '')?.mark ?? brandFor(key)?.mark
  const style = { flexShrink: 0, width: size, height: size }
  if (mark) return <img aria-hidden alt="" className="object-contain dark:rounded-sm dark:bg-white dark:p-px"
    src={'/model-brands/' + mark + '.svg'} style={style} />
  const Icon = key === '自动' ? Sparkles : key === '聚合模型' ? Layers3 : Box
  return <Icon aria-hidden style={style} color={key === '聚合模型' ? '#2f7ea3' : 'currentColor'} />
}
