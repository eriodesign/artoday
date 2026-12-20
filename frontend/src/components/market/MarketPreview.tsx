import { rendererFor } from '@/lib/marketRenderers'
import type { ReactNode } from 'react'
import { batch, editAction, outfitPreset, replacement } from '@/lib/marketFlow'
import { formSpecs, outfitComparison, type Assets, type Fields } from '@/lib/marketKit'
import { Cover } from './Trail'

export function MarketPreview({ id, f, assets, canvas, count, children }: {
  id: string; f: Fields; assets: Assets; canvas: boolean; count: number
  children: ReactNode
}) {
  const spec = formSpecs.get(id)!
  const editing = rendererFor(spec).directPrompt
  const tryOn = outfitPreset(spec, f)
  const paired = spec.renderer === 'editor' && batch(f) && !tryOn && f.singleBatchPairedMode &&
    (replacement(f) || (editAction(f) === 'custom' && f.singleBatchUseRefs && assets.aux?.length))
  const grouped = editing && editAction(f) === 'custom' && f.singlePromptMode === 'grouped'
  const showText = editing && editAction(f) === 'custom' && !grouped && f.prompt?.trim()
  const primary = assets.primary || []
  const aux = assets.aux || []
  const pairs = Math.max(primary.length, aux.length)
  let note: ReactNode

  if (tryOn) {
    const compare = outfitComparison(spec, f)
    const framing = spec.fields.find(field => field.n === 'outfitFraming')
    note = <section className="mk-summary">
      <div className="mk-row"><strong>搭配试穿</strong><span>{framing?.labels?.[f.outfitFraming]}</span></div>
      {compare ? <p>一人多套 · {aux.length ? '按所选顺序分别试穿 ' + aux.length + ' 套服装，每套出一张。' : '请添加服装图。'}</p>
        : aux.length > 2 ? <p>请只保留一套服装或两张上下装参考。</p>
        : primary.length > 1 && <p>每位人物分别试穿同一套衣服。</p>}
    </section>
  } else if (paired && pairs) {
    note = <section className="mk-summary">
      <div className="mk-row"><strong>一对一配对</strong><span>{Math.min(primary.length, aux.length)} / {pairs} 组</span></div>
      <p>同一编号的原图与替换图接入同一步。可用箭头调整替换图顺序。</p>
    </section>
  }

  const info = <>
    {note}
    {grouped && count > 0 && <section className="mk-summary mk-written">
      <div className="mk-row"><strong>逐张提示词</strong>
        <span>{f.singleGroupedPrompts.slice(0, count).filter((v: string) => v?.trim()).length} / {count} 已填写</span>
      </div>
      {Array.from({ length: count }, (_, i) => <div className="mk-script" key={i}>
        <b>{String(i + 1).padStart(2, '0')}</b><span>{f.singleGroupedPrompts[i] || '待填写'}</span>
      </div>)}
    </section>}
    {showText && <blockquote className="mk-written">{f.prompt}</blockquote>}
    {children}
  </>
  if (!canvas) return <>
    {!showText && !grouped && <div className={formSpecs.get(id)?.imageEdit ? 'mk-example mk-edit-example' : 'mk-example'}>
      <Cover pic={'/market/' + id + '-example.webp'} badge="应用示例" />
    </div>}
    {info}
  </>
  return <div className="mk-preview-info">{info}</div>
}
