import { ScrubField } from '@/components/ui/ScrubField'
import { ArrowLeftRight } from 'lucide-react'
import type { FlowValue } from '@/api/flows'
import { imageSrc } from '@/lib/imageUrl'
import { outfitRanges } from '@/lib/marketFlow'
import { formSpecs, type Fields } from '@/lib/marketKit'

export function OutfitRanges({ clothes, f, set, swap, busy }: {
  clothes: FlowValue[]
  f: Fields
  set: (name: string, value: number) => void
  swap: () => void
  busy: boolean
}) {
  const ranges = outfitRanges(f, clothes)
  const fields = formSpecs.get('single')!.fields
  return <div className="mk-ranges">
    <div className="mk-row">
      <strong>服装取用范围</strong>
      <button type="button" className="mk-prompt-link" disabled={busy} onClick={swap}>
        <ArrowLeftRight size={14} />交换上下装
      </button>
    </div>
    <div className="mk-range-pair">
      {(['outfitTopKeep', 'outfitBottomKeep'] as const).map((key, i) => {
        const file = clothes[i]
        const keep = ranges[key]
        const label = fields.find(field => field.n === key)?.label ?? (i ? '下装参考' : '上装参考')
        return <div key={key}>
          <span className="mk-range-photo">
            <img src={imageSrc(file.url, 256, file.remote_url)} alt={i ? '下装参考' : '上装参考'} />
            {keep < 100 && <span style={{ height: (100 - keep) + '%' }} data-side={i ? 'top' : 'bottom'} />}
          </span>
          <ScrubField compact label={label} min={10} max={100} value={keep} suffix="%" disabled={busy}
            onChange={percent => set(key, percent)} />
        </div>
      })}
    </div>
    <p>仅将亮区送入模型。拖动滑块排除其他衣物，单品图可保留 100%。</p>
  </div>
}
