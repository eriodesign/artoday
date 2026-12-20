import { ScrubField } from '@/components/ui/ScrubField'
import { Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import type { FilmLayer } from '@/lib/film/layers'
import { LOOP_DEFAULTS, type LoopPreset } from '@/lib/film/loop'
import { useT } from '@/stores/locale'
import { DraftInput } from './DraftField'
import { InspectorSelect } from './FilmSelect'

export function FilmLayerEditor({ layers = [], length, change, selected, onSelect: setSelected }: {
  layers?: FilmLayer[]; length: number; change: (next: FilmLayer[]) => void
  selected: number; onSelect: (index: number) => void
}) {
  const t = useT()
  const index = Math.min(selected, layers.length - 1)
  const layer = layers[index]
  function update(patch: Partial<FilmLayer>) {
    if ('to' in patch || 'exit' in patch) patch.exitAfter = undefined
    change(layers.map((l, i) => index === i ? { ...l, ...patch } : l))
  }
  function add(style: FilmLayer['style']) {
    const caption = style === 'caption'
    const label = style === 'label'
    const counter = style === 'counter'
    change([...layers, {
      style, from: 0, to: length,
      text: style === 'sticker' ? '✨' : counter ? '100%' : t(style === 'price' ? '价格' : style === 'label' ? '标签' : style === 'caption' ? '字幕' : '标题'),
      x: 50, y: caption ? 82 : counter ? 42 : label || style === 'price' ? 72 : 14, color: style === 'price' ? '#d8ff54' : '#ffffff',
      size: style === 'sticker' ? 14 : counter ? 11 : caption ? 4.6 : label ? 4.2 : 7,
      motion: style === 'title' || caption ? 'slide' : counter ? 'scale-in' : 'pop', direction: 'up',
    }])
    setSelected(layers.length)
  }
  return <section className="cut-form-section space-y-2 text-xs">
    <div className="cut-sec-head"><h3>{t('图层')}</h3><span className="cut-meta">{layers.length} / 8</span></div>
    <div className="grid grid-cols-3 gap-1.5">
      {(['title', 'price', 'sticker', 'label', 'caption', 'counter'] as const).map((style, i) =>
        <Button type="button" key={style} size="xs" variant="outline" className="min-w-0 px-1" disabled={layers.length >= 8}
          onClick={() => add(style)}><span className="truncate">+ {t(['标题', '价格牌', '贴纸', '标签', '字幕卡', '数字动画'][i])}</span></Button>)}
    </div>
    {layers.map((l, i) => <button type="button" key={i} aria-pressed={i === index} onClick={() => setSelected(i)}
      className="relative block h-7 w-full overflow-hidden rounded-md border border-transparent bg-panel text-left aria-pressed:border-mark">
      <span className={'absolute inset-y-0 ' + (i === index ? 'bg-lime/40' : 'bg-mute/10')}
        style={{ left: Math.max(0, l.from / length * 100) + '%', right: Math.max(0, (1 - l.to / length) * 100) + '%' }} />
      <span className="relative block truncate px-2">{i + 1} · {l.text}</span>
    </button>)}
    {layer && <>
      <div className="flex items-center gap-2">
        <DraftInput key={index} className="cut-input flex-1" maxLength={96} delay={150}
          aria-label={t('图层文字')} placeholder={t('图层文字')} value={layer.text}
          onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) e.currentTarget.blur() }}
          onCommit={text => update({ text })} />
        <input className="size-7" type="color" aria-label={t('颜色')} value={layer.color} onChange={e => update({ color: e.target.value })} />
        <Button type="button" size="xs" variant="ghost" aria-label={t('删除图层')} onClick={() => {
          setSelected(Math.max(0, Math.min(index, layers.length - 2)))
          change(layers.filter((_, i) => i !== index))
        }}><Trash2 /></Button>
      </div>
      <div className="cut-form-grid">
        {(['from', 'to', 'x', 'y', 'size'] as const).map((key, i) => {
          const min = [0, Math.max(0, layer.from) + .01, 0, 0, 2][i]
          const max = [Math.max(0, Math.min(length, layer.to) - .01), length, 100, 100, 24][i]
          return <ScrubField key={key} compact label={[t('开始'), t('结束'), 'X', 'Y', t('字号')][i]}
            min={min} max={max} step={i < 2 ? .01 : key === 'size' ? .1 : 1} suffix={i < 2 ? 's' : '%'}
            value={+Math.min(max, Math.max(0, layer[key])).toFixed(2)} onChange={value => update({ [key]: value })} />
        })}
      </div>
      <div className="cut-form-grid">
        <InspectorSelect label={t('入场动画')} value={layer.motion === 'rise' ? 'slide' : layer.motion}
          options={[['still', t('静止')], ['fade', t('淡入')], ['pop', t('弹出')], ['scale-in', t('缩放进入')], ['slide', t('滑动')], ['wipe', t('擦除显现')], ['type', t('逐字打字')], ['blur', t('模糊聚焦')]]}
          onChange={v => update({ motion: v as FilmLayer['motion'] })} />
        <InspectorSelect label={t('出场动画')} value={layer.exit ?? 'none'}
          options={[['none', t('无')], ['fade', t('淡出')], ['pop', t('缩小弹出')], ['scale-in', t('缩放退出')], ['slide', t('滑动离开')], ['wipe', t('擦除收起')], ['type', t('逐字收起')], ['blur', t('模糊消散')]]}
          onChange={v => update({ exit: v === 'none' ? undefined : v as FilmLayer['exit'] })} />
        {(layer.motion === 'slide' || layer.motion === 'rise' || layer.motion === 'wipe' || layer.exit === 'slide' || layer.exit === 'wipe') && <InspectorSelect label={t('方向')} value={layer.direction ?? (layer.motion === 'wipe' || layer.exit === 'wipe' ? 'right' : 'up')}
          options={[['left', t('向左')], ['right', t('向右')], ['up', t('向上')], ['down', t('向下')]]}
          onChange={v => update({ direction: v as FilmLayer['direction'] })} />}
        <InspectorSelect label={t('循环动效')} value={layer.loop ?? ''}
          options={[['', t('无')], ['pulse', t('脉冲缩放')], ['float', t('悬浮')], ['sway', t('摇摆')], ['blink', t('闪烁')], ['spin', t('旋转')]]}
          onChange={v => update({ loop: v ? v as LoopPreset : undefined, loopAmount: undefined })} />
      </div>
      {layer.loop && <>
        <ScrubField compact label={t('循环周期')} min={.4} max={4} step={.1} suffix="s"
          value={layer.loopPeriod ?? 1.2} onChange={loopPeriod => update({ loopPeriod })} />
        <ScrubField compact label={t('循环幅度')} min={0} max={layer.loop === 'blink' ? 1 : 2} step={.05} suffix="×"
          value={+((layer.loopAmount ?? LOOP_DEFAULTS[layer.loop]) / LOOP_DEFAULTS[layer.loop]).toFixed(2)}
          onChange={value => update({ loopAmount: value * LOOP_DEFAULTS[layer.loop!] })} />
      </>}
    </>}
  </section>
}
