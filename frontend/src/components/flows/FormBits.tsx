import { DraftInput, DraftTextarea } from '@/components/ui/DraftField'
import { DisplayImage } from '@/components/ui/display-image'
import { imageSrc } from '@/lib/imageUrl'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ChevronDown, ChevronsUpDown, ImagePlus, Library, Link2, Loader2, Upload, UserRound, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { PropertyChoice } from '@/components/ui/PropertyChoice'
import { Switch } from '@/components/ui/switch'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { FormBlock, UploadZone } from '@/components/ui/cover'
import { ModelPicker } from '@/components/studio/ModelPicker'
import { dynOptions } from '@/components/studio/OpNode'
import { TalentPickerDialog } from '@/components/talents/TalentPicker'
import { AssetPicker, assetToValue } from '@/components/library/AssetPicker'
import type { FlowValue } from '@/api/flows'
import type { ParamSpec } from '@/lib/opNodes'
import type { TemplateSlot } from '@/lib/templateApp'
import { fetchLinkImport } from '@/lib/boardUpload'
import { findModel } from '@/lib/models'
import { cleanError } from '@/lib/brand'
import { toast } from '@/lib/toast'
import { cn } from '@/lib/utils'
import { useEngineStore } from '@/stores/engine'
import { useTalentStore } from '@/stores/talents'

/** 设计稿 .field（2026-12-11 更新）：字段底 + 字段细线、5px 圆角、13px / 500；表单里的紧凑字段 36px */
export const fieldCls = 'w-full rounded-md border border-field-line bg-field px-2 text-[13px] font-medium text-editor-text outline-none transition-colors focus:border-mark disabled:opacity-50'
export const textareaCls = 'w-full resize-y rounded-md border border-field-line bg-field px-2.5 py-2 text-[13px] leading-[1.55] text-editor-text outline-none transition-colors placeholder:text-faint focus:border-mark'

/** 原生下拉，样式是设计稿的 .field.fieldvalue（右边小箭头） */
export function FieldSelect({ value, onChange, options, className, disabled, ...rest }: {
  value: string
  onChange: (v: string) => void
  options: Array<{ value: string; label: string }>
  className?: string
  disabled?: boolean
  'aria-label'?: string
}) {
  return (
    <span className={cn('relative block min-w-0', className)}>
      <select
        aria-label={rest['aria-label']}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        className={cn(fieldCls, 'h-9 appearance-none truncate pr-7')}
      >
        {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
      <ChevronDown className="pointer-events-none absolute right-2 top-1/2 size-3.5 -translate-y-1/2 text-mute" aria-hidden />
    </span>
  )
}

/** 模特字段（设计稿 08 组图换模特「模特 Amara ▾」）：字段样式的按钮，点开是选择模特弹窗 */
export function TalentField({ value, onChange, className, previewFront }: {
  value?: string | number
  onChange: (id: string) => void
  className?: string
  previewFront?: boolean
}) {
  const list = useTalentStore((s) => s.list)
  const [open, setOpen] = useState(false)
  useEffect(() => { void useTalentStore.getState().load().catch(err => toast.error(cleanError(err?.message) || '请重新选择可用的模特')) }, [])
  const cur = value ? list.find((t) => t.id === String(value)) : undefined
  const front = previewFront && cur?.views?.front
  const preview = front || cur?.cover_url
  const useCover = !!cur && (preview === cur.cover_url || preview === cur.cover_display_url)
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className={cn(fieldCls, 'flex h-9 items-center gap-1.5 pr-2 text-left hover:border-mark', front && 'h-auto gap-3 py-2', className)}>
        {preview
          ? <DisplayImage original={useCover ? cur.cover_url : preview} displayUrl={useCover ? cur.cover_display_url : undefined}
              variant={front ? 256 : 128} alt="" className={cn('shrink-0', front ? 'h-24 w-[72px] rounded object-contain' : 'size-5 rounded-[3px] object-cover object-top')} />
          : <UserRound className="size-3.5 shrink-0 text-mute" aria-hidden />}
        <span className={cn('min-w-0 flex-1 truncate', !cur && 'font-normal text-faint')}>{cur ? cur.name : '选择模特'}</span>
        <ChevronsUpDown className="size-3.5 shrink-0 text-mute" aria-hidden />
      </button>
      <TalentPickerDialog open={open} onOpenChange={setOpen} selected={cur ? [cur.id] : []} onPick={(t) => onChange(t.id)} />
    </>
  )
}

/**
 * 一个参数的控件（和画布节点卡片同一份规格）。表单里统一成字段：分段 / 下拉都画成下拉（设计稿的 switch-fields），
 * 提示词是整行的文本框；`wide` 时分段选项不多的保留分段按钮（应用编辑器里改默认值用）。
 */
export function FormParam({ spec, value, args, onChange }: { spec: ParamSpec; value: any; args: Record<string, any>; onChange: (v: any) => void }) {
  const models = useEngineStore((s) => s.models)
  const model = findModel(models, args.model)
  switch (spec.type) {
    case 'prompt':
      return <DraftTextarea value={value ?? ''} onCommit={onChange} rows={3} placeholder={spec.placeholder} className={cn(textareaCls, 'min-h-[58px]')} />
    case 'text':
      return <DraftInput value={value ?? ''} onCommit={onChange} placeholder={spec.placeholder} className={cn(fieldCls, 'h-9 placeholder:font-normal placeholder:text-faint')} />
    case 'number':
      return (
        <span className="flex items-center gap-1.5">
          <input type="number" min={spec.min} max={spec.max} step={spec.step ?? 1} value={value ?? ''}
            onChange={(e) => onChange(e.target.value === '' ? undefined : Math.min(spec.max, Math.max(spec.min, Number(e.target.value))))}
            className={cn(fieldCls, 'h-9 min-w-0 flex-1')} />
          {spec.unit && <span className="shrink-0 text-xs text-mute">{spec.unit}</span>}
        </span>
      )
    case 'toggle':
      return <span className="flex h-9 items-center"><Switch checked={!!value} onChange={onChange} label={<span className="text-xs font-normal text-mute">{value ? '开' : '关'}</span>} /></span>
    case 'talent':
      return <TalentField value={value} onChange={onChange} />
    case 'model':
      return (
        <ModelPicker modalities={[spec.modality]} value={value ? [value] : []} onChange={(c) => onChange(c[0] || undefined)} side="bottom" autoLabel="默认模型"
          className={cn(fieldCls, 'h-9 max-w-none justify-between gap-1.5 font-medium hover:bg-field hover:border-mark')} />
      )
    case 'segment':
    case 'select': {
      const dyn = dynOptions(spec, model)
      if (spec.display || spec.type === 'segment') {
        const choices = dyn
          ? [...spec.options.filter((o) => o.value === 'auto'), ...dyn.map((v) => ({ value: v, label: v }))]
          : spec.options
        return <PropertyChoice<string | number> label={spec.label} value={value ?? ''}
          display={spec.display ?? { widget: 'segmented' }}
          options={value == null ? [{ value: '', label: '默认' }, ...choices] : choices}
          change={(v) => onChange(v === '' ? undefined : v)} />
      }
      const options = dyn ? dyn.map((v) => ({ value: v, label: v === 'auto' ? '自动' : v })) : spec.options.map((o) => ({ value: String(o.value), label: o.label || '默认' }))
      return (
        <FieldSelect aria-label={spec.label} value={value == null ? '' : String(value)} options={value == null && !options.some((o) => o.value === '') ? [{ value: '', label: '默认' }, ...options] : options}
          onChange={(v) => onChange(v === '' ? undefined : typeof spec.options[0]?.value === 'number' ? Number(v) : v)} />
      )
    }
    default:
      return null
  }
}

/** 上传区里的小缩略图（可移除）：最多显示 6 张，其余 +N */
function SlotThumbs({ values, onRemove, max = 6 }: { values: FlowValue[]; onRemove: (i: number) => void; max?: number }) {
  const shown = values.slice(0, max)
  return (
    <div className="flex max-w-full flex-wrap items-center gap-1">
      {shown.map((v, i) => (
        <span key={`${v.url}-${i}`} data-slot-item className="group relative block size-[62px] overflow-hidden rounded-sm border border-line bg-panel">
          {v.kind === 'video'
            ? <video src={v.url} muted preload="metadata" className="size-full object-cover" />
            : <img src={imageSrc(v.url, 128, v.remote_url)} alt="" className="size-full object-cover object-[50%_28%]" />}
          {values.length > 1 && <span className="mono absolute left-0.5 top-0.5 rounded-[2px] bg-sheet/90 px-0.5 text-[9px] text-mute">{String(i + 1).padStart(2, '0')}</span>}
          <button type="button" aria-label="移除" onClick={() => onRemove(i)}
            className="absolute right-0.5 top-0.5 grid size-5 place-items-center rounded-[3px] border border-line bg-sheet text-editor-text group-hover:grid [@media(hover:none)]:grid">
            <X className="size-2.5" />
          </button>
        </span>
      ))}
      {values.length > max && <span className="mono px-1 text-[11px] text-mute">+{values.length - max}</span>}
    </div>
  )
}

export function slotDesc(slot: TemplateSlot) {
  if (slot.hint) return `${slot.hint} · 最多 ${slot.max} 张`
  return slot.max > 1 ? `最多 ${slot.max} 张` : slot.kind === 'video' ? '一段视频' : '一张图片'
}

/**
 * 素材插槽（设计稿 .form-block + .upload-zone）：标题 + 必填 / 选填，上传区里是已放入的缩略图（或「添加 xx」），右边 上传 / 素材库。
 * 拖入文件也行；`exampleTag` 时标题写「示例已填入」。
 */
export function SlotBlock({ slot, values, uploading, onAdd, onRemove, onPick, onText, exampleTag, extra, moreActions, title: heading, desc }: {
  slot: TemplateSlot
  values: FlowValue[]
  uploading: boolean
  onAdd: (f: FileList | File[]) => void
  onRemove: (i: number) => void
  onPick: (values: FlowValue[]) => void
  onText?: (text: string) => void
  exampleTag?: boolean
  extra?: ReactNode
  /** 和「选择图片 / 素材库」并排的按钮（模特区的「模特库」） */
  moreActions?: ReactNode
  /** 上传区里的标题，不传按已添加张数写 */
  title?: string
  /** 标题下的说明，不传按张数上限写 */
  desc?: string
}) {
  const ref = useRef<HTMLInputElement>(null)
  const [picking, setPicking] = useState(false)
  const [drag, setDrag] = useState(false)
  if (slot.kind === 'text') {
    return (
      <FormBlock title={slot.label} right={slot.optional ? '选填' : '必填'} data-name={slot.label}>
        <DraftTextarea rows={3} value={values[0]?.text ?? ''} onCommit={(v) => onText?.(v)} className={cn(textareaCls, 'min-h-[58px]')} />
      </FormBlock>
    )
  }
  const full = values.length >= slot.max
  const title = heading ?? (values.length ? (exampleTag ? '示例已填入' : `已添加 ${values.length} ${slot.kind === 'video' ? '段' : '张'}`) : slot.kind === 'video' ? '拖入视频，或点击选择' : '拖入、粘贴或选择图片')
  return (
    <FormBlock title={slot.label} right={slot.optional ? '选填' : '必填'} data-name={slot.label}>
      <input ref={ref} type="file" hidden multiple={slot.max > 1} accept={slot.kind === 'video' ? 'video/*' : 'image/*'}
        onChange={(e) => { if (e.target.files) onAdd(e.target.files); e.target.value = '' }} />
      <AssetPicker open={picking} onOpenChange={setPicking} max={Math.max(1, slot.max - values.length)} label={slot.label} onPick={(a) => onPick(a.map(assetToValue))} />
      <UploadZone
        dragging={drag}
        onBrowse={full || uploading ? undefined : () => ref.current?.click()}
        onDragOver={() => setDrag(true)}
        onDragLeave={() => setDrag(false)}
        onDrop={(f) => { setDrag(false); if (!full && !uploading) onAdd(f) }}
        thumbs={values.length
          ? <SlotThumbs values={values} onRemove={onRemove} max={slot.max} />
          : uploading ? <Loader2 className="size-[15px] animate-spin text-mute" /> : <ImagePlus className="size-[25px] shrink-0 text-mark" aria-hidden />}
        title={uploading ? '正在上传…' : title}
        desc={desc ?? slotDesc(slot)}
        actions={(
          <>
            <Button type="button" variant="outline" disabled={full || uploading} onClick={() => ref.current?.click()}><Upload />{slot.kind === 'video' ? '选择视频' : '选择图片'}</Button>
            {slot.kind === 'image' && <Button type="button" variant="outline" disabled={full || uploading} onClick={() => setPicking(true)}><Library />素材库</Button>}
            {moreActions}
          </>
        )}
      />
      {extra}
    </FormBlock>
  )
}

/** 从商品链接导入（设计稿表单面板头部的「从链接导入」）：抓商品页的图，放进第一个图片上传框 */
export function LinkImportButton({ onImages, disabled }: { onImages: (vals: FlowValue[], title: string) => void; disabled?: boolean }) {
  const [open, setOpen] = useState(false)
  const [url, setUrl] = useState('')
  const [busy, setBusy] = useState(false)
  const go = async () => {
    if (!url.trim()) return
    setBusy(true)
    try {
      const res = await fetchLinkImport(url.trim())
      onImages(res.images.map((im, i) => ({ kind: 'image' as const, url: im.url, width: im.width, height: im.height, label: `${res.title || '商品图'} ${i + 1}` })), res.title)
      setOpen(false)
      setUrl('')
    } catch (err: any) {
      toast.error(cleanError(err?.response?.data?.data?.message || err?.message) || '导入失败')
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <Button type="button" variant="outline" disabled={disabled} onClick={() => setOpen(true)}><Link2 />从链接导入</Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-[460px]">
          <DialogTitle>从链接导入</DialogTitle>
          <DialogDescription>粘贴商品页链接（独立站、Shopify 等），商品图会放进上传框并存进素材库。淘宝 / 京东请用素材页的收藏夹导入。</DialogDescription>
          <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); void go() }}>
            <Input autoFocus value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://…" className="min-w-0 flex-1" />
            <Button type="submit" disabled={busy || !url.trim()}>{busy && <Loader2 className="animate-spin" />}导入</Button>
          </form>
        </DialogContent>
      </Dialog>
    </>
  )
}
