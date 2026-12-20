import { people, personLabel } from '@/lib/talentPack'
import { rendererFor } from '@/lib/marketRenderers'
import { shotAt } from '@/lib/shotSpecs'
import { ScrubField } from '@/components/ui/ScrubField'
import { useT } from '@/stores/locale'
import { AnalysisButton } from './AnalysisButton'
import type { CreateFlowRun } from '@/api/flows'
import { DraftInput, DraftTextarea } from '@/components/ui/DraftField'
import { PromptLibrary } from '@/components/PromptLibrary'
import { BookOpen, CopyPlus } from 'lucide-react'
import { ColorField } from './ColorField'
import { EditPresets } from './EditPresets'
import { detailLanguage } from '@/lib/marketPlanning'
import { imageSrc } from '@/lib/imageUrl'
import { PropertySwitch } from '@/components/ui/PropertyChoice'
import { SchemaField } from './SchemaField'
import { Fragment, useMemo, useEffect, useRef, type ReactNode } from 'react'
import { drawFontCard, fontPresets } from '@/lib/fontPresets'
import { backgroundPreset, backgroundPrompt, formSpecs, posePrompt, type Assets, type Fields } from '@/lib/marketKit'
import { compileMarket, batch, editAction, outfitPreset, posePreset, replacement, selectedEditPreset, sizeKey, skuPlanningSelection, specified } from '@/lib/marketFlow'

type Props = {
  id: string
  isolated?: boolean
  f: Fields
  count: number
  assets: Assets
  set: (key: string, value: any) => void
  applyPreset: (patch: Fields) => void
  analysis: (stage: string, request: CreateFlowRun) => void
  upload: (key: string, label: string, max: number, required: boolean) => ReactNode
}

function FontCard({ f }: { f: Fields }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    if (ref.current) drawFontCard(ref.current, f.fontPresetId, f.fontTextColor, f.fontScalePercent)
  }, [f.fontPresetId, f.fontTextColor, f.fontScalePercent])
  return <canvas ref={ref} aria-label="字体参考卡" className="w-full rounded-md" />
}

// Keep the layout beside its copy. The no-text switch uses the same marker
// as the planner, so a translated UI label is never sent to the image model.
function PanelCopy({ index, layout, value, change }: {
  index: number; layout?: string; value: string; change: (text: string) => void
}) {
  const t = useT()
  const previous = useRef('')
  const noText = value === '本屏无文字'
  const title = t('第 ' + (index + 1) + ' 张文案')
  const thumbnail = layout && <img src={imageSrc(layout, 256)} alt={t('克隆参考图')} loading="lazy"
    className={'shrink-0 rounded-lg border border-line bg-panel object-contain ' + (noText ? 'size-10' : 'h-20 w-16')} />
  return <div className="mk-field" data-field={'specifiedCopies-' + index} role="group" aria-label={title}>
    <div className="mk-row flex-wrap">
      {noText && thumbnail}
      <span>{title}</span>
      <div className="ml-auto">
        <PropertySwitch label={t('不添加文字')} checked={noText} change={checked => {
          if (checked) previous.current = value
          change(checked ? '本屏无文字' : previous.current)
        }} />
      </div>
    </div>
    {!noText && <div className="flex items-start gap-2">
      {thumbnail}
      <DraftTextarea className="min-w-0 flex-1" aria-label={title} rows={3} value={value} onCommit={change} />
    </div>}
  </div>
}

export function CreationFields({ id, f, count, assets, set, upload, analysis, applyPreset, isolated }: Props) {
  const t = useT()
  const spec = formSpecs.get(id)!
  const p = spec.screenPrefix
  const customCopy = specified(spec, f)
  const fields = spec.fields
  const byName = useMemo(() => new Map(fields.map(field => [field.n, field])), [fields])
  const fieldFor = (key: string) => byName.get(key)
  const stages = spec.stageField ? fieldFor(spec.stageField)?.o : undefined
  const copyMode = spec.copyModeField && fieldFor(spec.copyModeField)
  const byLayout = spec.counts === '=参考图数'
  const byVariant = spec.counts === '=变体数+1'
  const pose = posePreset(spec, f)
  const hasRefs = !!(f.singleBatchUseRefs && assets.aux?.length)
  const singlePrompt = pose ? posePrompt(spec, f, hasRefs) : backgroundPreset(spec, f) ? backgroundPrompt(spec, f, hasRefs) : f.prompt
  const text = (key: string, label: string, rows = 1, hint = '') => {
    const field = fieldFor(key)
    return <SchemaField name={key} label={field?.required ? t(field.label ?? label) + ' *' : field?.label ?? label} type={field?.widget === 'textarea' || rows > 1 ? 'textarea' : 'text'}
      rows={field?.rows ?? rows} placeholder={field?.placeholder ?? hint} value={f[key] ?? ''} change={(v) => set(key, v)} />
  }
  const select = (key: string, label?: string, opts?: Record<string, string>) => {
    const field = fieldFor(key)
    const widget = field?.widget
    const options: [string, string][] = opts ? Object.entries(opts)
      : (field?.o || []).map((v) => [v, spec.autoLanguageFrom && key === 'outputLanguage' && !v
        ? detailLanguage(spec, f) === '英文' ? '自动 · 英文' : '自动 · 中文'
        : field?.labels?.[v] || v])
    if (!options.length) throw new Error('应用缺少选项配置 ' + id + '/' + key)
    return <SchemaField name={key} label={field?.label || label || key}
      type={widget === 'choice' || widget === 'tiles' ? widget : 'select'} columns={field?.columns}
      options={options} value={f[key] ?? ''} change={(v) => set(key, v)} />
  }
  const toggle = (key: string, label: string) => {
    const field = fieldFor(key)
    if (field?.widget !== 'toggle') return null
    return <SchemaField name={key} label={field.label ?? label} type={field.widget} value={!!f[key]} change={(v) => set(key, v)} />
  }
  const changeAt = (key: string, i: number, value: any) => {
    const data = [...(f[key] ?? [])]
    data[i] = value
    set(key, data)
  }
  const promptBox = (name: string, title: string, value: string, change: (text: string) => void, rows = 3, placeholder?: string) => (
    <div key={name} className="mk-field" data-field={name}>
      <div className="mk-row">
        <label htmlFor={'mk-' + name}>{title}</label>
        <PromptLibrary current={value} onInsert={(v) => change(value.trim() ? value.trimEnd() + '\n' + v : v)}
          trigger={(open) => <button className="mk-prompt-link" type="button" onClick={open}><BookOpen size={14} />提示词库</button>} />
      </div>
      <DraftTextarea id={'mk-' + name} rows={rows} value={value} placeholder={placeholder} onCommit={(nextText) => change(nextText)} />
    </div>
  )
  const description = fields.find((field) => field.n === 'prompt')
  const prompts = (key: string) => <>
    {Array.from({ length: count }, (_, i) => {
      const name = key + '-' + i
      const value = f[key][i] ?? ''
      if (key === 'specifiedCopies' && shotAt(f, i)?.kind === '白底主图') return <small key={i}>第 {i + 1} 张 · 白底主图，无添加文字</small>
      if (key === 'specifiedCopies') {
        const layout = byLayout ? assets.aux?.[i]?.url : undefined
        return <PanelCopy key={name + (layout || '')} index={i} layout={layout} value={value} change={v => changeAt(key, i, v)} />
      }
      return promptBox(name, '第 ' + (i + 1) + ' 张提示词', value, (next) => changeAt(key, i, next))
    })}
    {key === 'singleGroupedPrompts' && count > 1 && f[key][0]?.trim() && Array.from({ length: count }, (_, i) => !f[key][i]?.trim()).some(Boolean) &&
      <button type="button" className="mk-secondary" onClick={() => {
        const data = [...f[key]]
        for (let i = 1; i < count; i++) if (!data[i]?.trim()) data[i] = data[0]
        set(key, data)
      }}><CopyPlus size={15} />用第 1 张提示词补齐空白项</button>}
  </>
  const variants: Fields[] = f.skuVariants ?? []
  const textOnly = byVariant && skuPlanningSelection(variants.filter(v => assets[v.id]?.length), f.skuBaseMode === 'master').overflow
  const table = sizeKey(f)
  const headers: string[] = f[table + 'Headers']
  const rows: string[][] = f[table + 'Rows']
  const bindingKey = p + 'SlotBindings'
  const planKey = p + 'ScreenTypePlan'
  const buttons = (stage: string, title: string) => <MarketAnalysis {...{ id, f, assets, analysis, stage, title }} />
  if (spec.imageEdit) return <>{fields.map((field) => (
    field.widget === 'color'
      ? <div key={field.n} className="mk-field" data-field={field.n}>
          <span>{field.label}</span>
          <ColorField label={field.label || field.n} value={f[field.n]} change={(v) => set(field.n, v)} />
        </div>
      : <Fragment key={field.n}>
          {field.o ? select(field.n) : text(field.n, field.label || field.n)}
          {field.n === 'cleaning' && f.cleaning === 'smooth' && <EditPresets spec={spec} previewOnly />}
        </Fragment>
  ))}</>
  if (rendererFor(spec).directPrompt) return <>
    {spec.renderer === 'editor' && !isolated && select('singleEditSubMode')}
    {spec.renderer === 'editor' && !batch(f) && !outfitPreset(spec, f) && toggle('singleBatchUseRefs', '添加辅助参考图')}
    {batch(f) && <>
      {!isolated && select('action')}
      {f.action === 'custom' && !outfitPreset(spec, f) && toggle('singleBatchUseRefs', '携带替换图')}
      {!outfitPreset(spec, f) && (replacement(f) || (f.action === 'custom' && f.singleBatchUseRefs)) && toggle('singleBatchPairedMode', '原图与替换图按编号一对一配对')}
      {f.action === 'translate' && text('singleBatchTargetLanguage', '目标语言 *', 1, '例如 English')}
    </>}
    {editAction(f) === 'custom' && <>
      {!isolated && select('singlePromptMode')}
      {!isolated && spec.editPresets && f.singlePromptMode !== 'grouped' && <details open><summary>编辑预设 · 选用后可修改提示词</summary>
        <EditPresets spec={spec} selectedKey={selectedEditPreset(spec, f)} apply={applyPreset} />
      </details>}
      {outfitPreset(spec, f) && <div>
        {select('outfitFraming')}
        <small className="text-mute">{fields.find(field => field.n === 'outfitFraming')?.guidance?.[f.outfitFraming]}</small>
      </div>}
      {outfitPreset(spec, f) && f.outfitFraming !== 'original' && select('outfitScene')}
      {f.singlePromptMode === 'grouped' ? prompts('singleGroupedPrompts')
        : promptBox('prompt', description?.label || '提示词', singlePrompt, (v) => set('prompt', v), description?.rows, description?.placeholder)}
    </>}
    {batch(f) && text('singleBatchExtraPrompt', '补充要求', 4)}
  </>
  if (byVariant) return <>
    {select('skuBaseMode')}
    {text('skuProductName', '产品名称 *')}
    {buttons('product_analysis', '分析产品')}
    {text('skuCopy', '母版文案', 3)}
    {text('skuSpecs', '规格参数', 3, '每行一项')}
    {f.skuBaseMode === 'master' && buttons('master_analysis', '分析母版')}
    {text('skuFixedContent', '固定内容', 2, 'Logo、底框、水印等')}
    {toggle('skuKeepLayout', '变体继承母版版式')}
    {variants.map((v, i) => (
      <section key={v.id} className="mk-section">
        <div className="mk-row"><strong>变体 {i + 1}</strong>
          {variants.length > 1 && <button type="button" onClick={() => set('skuVariants', variants.filter((x) => x !== v))}>移除变体</button>}
        </div>
        <label className="mk-field" data-field={'variant-' + i}>名称 *<DraftInput value={v.name} onCommit={(nextText) => changeAt('skuVariants', i, { ...v, name: nextText })} /></label>
        <label className="mk-field">变体文案<DraftTextarea rows={2} value={v.copy} onCommit={(nextText) => changeAt('skuVariants', i, { ...v, copy: nextText })} /></label>
        {upload(v.id, '变体图片', 1, false)}
        {textOnly && textOnly.includes(v) && <small className="text-mute" role="status">
          {t('策划最多看 12 张图。该款按文字策划，出图时仍使用这张图。')}
        </small>}
      </section>
    ))}
    <button type="button" className="mk-secondary" disabled={variants.length >= 13} onClick={() => set('skuVariants', [...variants, { id: crypto.randomUUID(), name: '', copy: '', assetIds: [] }])}>添加变体</button>
    {buttons('variant_comparison', '对比变体')}
    {text('skuVariantCopy', '分析补充', 2)}
  </>
  return <>
    {fieldFor('modelSource') && <>
      {select('modelSource')}
      {text('modelAction', '动作方向', 1, '坐姿、动态运动、局部手部')}
      {text('scene', '拍摄场景')}
    </>}
    {['styleId', 'garmentStyle', 'posterStyle'].map(key => fieldFor(key) && <Fragment key={key}>{select(key)}</Fragment>)}
    {byLayout && copyMode && <div className="grid gap-2">
      {select(copyMode.n)}
      <small className="text-mute">{copyMode.hints?.[f[copyMode.n]]}</small>
    </div>}
    {fieldFor('buyerShowMode') && select('buyerShowMode')}
    {!fieldFor('buyerShowMode') && !customCopy && text('mainTitle', '主标题')}
    {stages?.includes('analysis') && buttons('analysis', '智能分析并填写')}
    {fieldFor('subTitle') && text('subTitle', '副标题')}
    {stages?.includes('selling_point') && buttons('selling_point', '提炼卖点')}
    {fieldFor('priceTag') && <>
      {text('priceTag', '价格标签')}
      {text('promotion', '促销活动')}
      {text('festival', '节日 / 主题')}
      {text('featureGroupText', '其他元素', 2, '每行一项')}
    </>}
    {fieldFor('productName') && text('productName', '品牌 / 产品名')}
    {fieldFor('ingredients') && text('ingredients', '成分 / 材质 / 参数', 2)}
    {fieldFor('activity') && text('activity', '活动 / 促销')}
    {fieldFor('referenceStyle') && select('referenceStyle')}
    {fieldFor('targetPlatform') && select('targetPlatform')}
    {fieldFor('category') && select('category')}
    {!byLayout && copyMode && select(copyMode.n)}
    {f.extremeDetailMode === 'manual' && fieldFor('featureGroupText') && text('featureGroupText', '卖点清单 *', 4, '每行一个卖点')}
    {fieldFor('productFacts') && !customCopy && f.extremeDetailMode !== 'manual' && text('productFacts', '已确认的商品特点')}
    {customCopy && prompts('specifiedCopies')}
    {(!f.styleId || f.styleId === 'custom') && text('styleInput', '视觉风格需求', 4, '例如自然光、浅色背景，突出材质和使用场景')}
    {!customCopy && select('outputLanguage')}
    {p && !customCopy && toggle(p + 'CopyReviewEnabled', '生成前确认文案')}
    {p && select(p + 'ScreenPlanMode')}
    {p && f[p + 'ScreenPlanMode'] === 'manual' && <div className="mk-grid" data-field="screenPlan">
      <div className="mk-row mk-quota"><span>已分配屏数</span><strong>{f[planKey].reduce((sum: number, v: number) => sum + (v || 0), 0)} / {count}</strong></div>
      {spec.screenTypes?.map(({ label, max }, i) => <label key={label} className="mk-field">{label}
        <input type="number" min={0} max={max ?? count} value={f[planKey][i] ?? 0}
          onChange={(e) => changeAt(planKey, i, Math.min(Number(e.target.max), Math.max(0, Math.floor(Number(e.target.value)))))} />
      </label>)}
    </div>}
    {fieldFor('useSizeTable') && <>
      {toggle('useSizeTable', '加入尺码表')}
      {f.useSizeTable && <>
        {select('garmentSizeTableType')}
        <div className="mk-table" data-field="sizeTable">
          {headers.map((h, i) => <DraftInput key={i} aria-label={'表头 ' + (i + 1)} value={h} onCommit={(nextText) => changeAt(table + 'Headers', i, nextText)} />)}
          {rows.map((row, i) => row.map((v, j) => <DraftInput key={i + '-' + j} aria-label={headers[j] + (i + 1)} value={v}
            onCommit={(nextText) => changeAt(table + 'Rows', i, row.map((cell, k) => k === j ? nextText : cell))} />))}
        </div>
        <div className="mk-row">
          <button type="button" onClick={() => set(table + 'Rows', [...rows, headers.map(() => '')])}>添加一行</button>
          {rows.length > 1 && <button type="button" onClick={() => set(table + 'Rows', rows.slice(0, -1))}>删除末行</button>}
        </div>
      </>}
    </>}
    {p && toggle(p + 'BindingEnabled', '逐张绑定商品与模特')}
    {p && f[p + 'BindingEnabled'] && Array.from({ length: count }, (_, i) => (
      <div className="mk-row" key={i}>第 {i + 1} 张
        {['primary', 'model'].map((zone) => {
          const label = zone === 'primary' ? '商品' : '模特'
          const row = f[bindingKey][i]
          return <select key={zone} aria-label={'第' + (i + 1) + '张' + label} value={row?.[zone] ?? 0}
            onChange={(e) => changeAt(bindingKey, i, { ...row, [zone]: Number(e.target.value) })}>
            <option value={0}>自动选{label}</option>
            {zone === 'model' && <option value={-1}>不要人物</option>}
            {zone === 'model'
              ? people(assets.model).map((person, j) => <option key={j} value={j + 1}>{personLabel(person, j)}</option>)
              : assets[zone]?.map((_, j) => <option key={j} value={j + 1}>{label}图 {j + 1}</option>)}
          </select>
        })}
      </div>
    ))}
    {p && toggle('fontPresetEnabled', '指定字体风格')}
    {f.fontPresetEnabled && <>
      {select('fontPresetId', '字体预设', Object.fromEntries(fontPresets.map((x) => [x.id, x.name])))}
      <label className="mk-row">文字颜色<input type="color" value={f.fontTextColor} onChange={(e) => set('fontTextColor', e.target.value)} /></label>
      <ScrubField label="字号" min={50} max={150} value={f.fontScalePercent} suffix="%"
        onChange={percent => set('fontScalePercent', percent)} />
      <FontCard f={f} />
    </>}
  </>
}

function MarketAnalysis({ id, f, assets, analysis, stage, title }: Pick<Props, 'id' | 'f' | 'assets' | 'analysis'> & { stage: string; title: string }) {
  const hint = !assets.primary?.length ? '请先上传产品图' : stage === 'master_analysis' && !assets.aux?.length ? '请先添加母版' : undefined
  const request = useMemo(() => hint ? undefined : compileMarket(formSpecs.get(id)!, f, assets, stage).request,
    [id, f, assets, stage, hint])
  return <AnalysisButton title={title} request={request} model={f.llmModelId} hint={hint} onRun={body => analysis(stage, body)} />
}
