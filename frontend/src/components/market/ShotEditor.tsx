import { compactRatioGrid } from '@/schemas/ratio'
import { RatioPicker } from '@/components/ui/RatioPicker'
import { useState } from 'react'
import { useT } from '@/stores/locale'
import { VisionAction } from './VisionAction'
import { LetteringPicker } from './LetteringPicker'
import { supportsLettering } from '@/lib/displayLettering'
import { directions, layouts, needsModelFirst, purposesFor } from '@/lib/shotSpecs'
import { imageSrc } from '@/lib/imageUrl'
import type { Assets, Fields, MarketFormSpec } from '@/lib/marketKit'

type Props = {
  spec: MarketFormSpec
  f: Fields
  assets: Assets
  n: number
  set: (key: string, value: any) => void
}

export function ShotEditor({ spec, f, assets, n, set }: Props) {
  const t = useT()
  const [suggestions, suggest] = useState<string[]>([])
  const [dirOpen, setDirOpen] = useState(false)
  const modelFirst = needsModelFirst(spec.id, f, n)
  const purposes = purposesFor(spec.id)
  const change = (i: number, patch: Fields) => set('shots', Array.from({ length: n }, (_, j) =>
    i === j ? { ...f.shots?.[j], ...patch } : f.shots?.[j] || {}))
  return <div className="mk-shots" data-field="shots" data-app={spec.id}>
    {assets.reference?.map((v, i, list) => <label key={i}>
      <img src={imageSrc(v.url!, 128)} alt="" />参考 {i + 1}
      <select value={f.referenceRoles?.[i] || 'reference'} onChange={e => set('referenceRoles',
        list.map((_, j) => i === j ? e.target.value : f.referenceRoles?.[j] || 'reference'))}>
        {Object.entries(purposes).map(([k, label]) => <option key={k} value={k}>{t(label)}</option>)}
      </select>
    </label>)}
    {spec.id === 'product_detail' && !!assets.reference?.length && <p className="text-xs leading-relaxed text-mute">
      {t('品牌标识用于核对标志和字形。字体图仅在策划时分析笔画与字距，不会作为底图传给生图模型。')}
    </p>}
    {supportsLettering(spec.id, f) && !f.fontPresetEnabled &&
      <LetteringPicker value={f.detailLettering} onChange={value => set('detailLettering', value)} />}
    <details open={dirOpen} onToggle={(e) => setDirOpen(e.currentTarget.open)}>
      <summary>创意方向 · {f.customDirection ? '自定义' : f.direction || '跟随表单'}</summary>
      {dirOpen && !!assets.primary?.[0]?.url && <VisionAction title={suggestions.length ? '换一组方向' : '根据商品推荐方向'}
        images={assets.primary.slice(0, 1)}
        question={'识别商品外观，给出四种差异明显且可落地的商业摄影创意方向，分别包含风格、光线、镜头、构图，保留商品真实外观。不要虚构参数。只输出四行中文，每行不超过60字。避免重复 ' + suggestions.join('、')}
        apply={text => suggest(text.split('\n').filter(line => line.trim()).slice(0, 4))} />}
      {suggestions.map((text, i) => <button type="button" className="mk-secondary" key={i} onClick={() => set('customDirection', text)}>{text}</button>)}
      <textarea rows={2} className="mt-2 w-full rounded-md border border-line bg-transparent p-2" placeholder="自定义方向，填写后优先使用" value={f.customDirection || ''} onChange={e => set('customDirection', e.target.value)} />
      <div className="mk-directions">{Object.entries(directions).map(([key, text]) =>
        <button key={key} type="button" aria-pressed={key === f.direction} onClick={() => { set('customDirection', ''); set('direction', key === f.direction ? '' : key) }}>
          <strong>{key}</strong><small>{text}</small>
        </button>)}</div>
    </details>
    <details>
      <summary>逐图用途与画幅 · {n} 张</summary>
      {/* One left-aligned group that wraps. Two space-between rows pushed the presets to opposite edges. */}
      <div className="mk-presets" role="group" aria-label="图位预设">
        <button type="button" className="mk-secondary" onClick={() => set('shots', Array.from({ length: n }, (_, i) =>
          i === 0 ? { kind: modelFirst ? '模特展示' : '白底主图', ratio: modelFirst ? '3:4' : '1:1' } : { kind: ['使用场景', '卖点详情', '材质特写'][(i - 1) % 3], ratio: spec.ratios.includes('3:4') ? '3:4' : '' }))}>{modelFirst ? '模特' : '白底'} + 场景详情</button>
        <button type="button" className="mk-secondary" onClick={() => set('shots', Array.from({ length: n }, () => ({ kind: '横幅', ratio: '16:9' })))}>A+ 横幅组</button>
        <button type="button" className="mk-secondary" onClick={() => set('shots', Array.from({ length: n }, () => ({ kind: '使用场景', ratio: '1:1' })))}>多场景组</button>
        <button type="button" className="mk-reset" onClick={() => set('shots', [])}>重置图位</button>
      </div>
      {Array.from({ length: n }, (_, i) => <div className="mk-shot" key={i}>
        <span>第 {i + 1} 张</span>
        <select aria-label={'用途 ' + (i + 1)} value={f.shots?.[i]?.kind || ''} onChange={e => change(i, { kind: e.target.value })}>
          <option value="">跟随策划</option>{Object.keys(layouts).map(k => <option key={k} disabled={modelFirst && !i && ['白底主图', '材质特写'].includes(k)}>{k}</option>)}
        </select>
        <RatioPicker label={'画幅 ' + (i + 1)} value={f.shots?.[i]?.ratio || ''}
          display={{ ...compactRatioGrid, automatic: 'auto' }} className="flex-1 gap-1 px-2 text-xs"
          options={[{ value: '', label: '默认' }, ...spec.ratios.map(k => k === 'auto' ? { value: k, label: '跟随原图' } : k)]}
          onChange={ratio => change(i, { ratio })} />
      </div>)}
      <small>白底主图将忽略添加的文案与场景。</small>
    </details>
    {['garment_visual', 'product_detail'].includes(spec.id) && <label>
      <input type="checkbox" checked={!!f.reviewShots} onChange={e => set('reviewShots', e.target.checked)} />生成前确认文案与构图
    </label>}
  </div>
}
