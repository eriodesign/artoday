import { useRef, useState, type ReactNode } from 'react'
import { ArrowLeftRight, Camera, Check, ChevronDown, CopyPlus, Images, PersonStanding, Plus, Shirt, Shuffle, Trash2, Upload, X } from 'lucide-react'
import { AssetPicker, assetToValue } from '@/components/library/AssetPicker'
import { ImageComparison } from '@/components/ui/ImageComparison'
import { imageSrc, originalImageSrc } from '@/lib/imageUrl'
import type { FlowValue } from '@/api/flows'
import type { Assets, Fields, MarketFormSpec } from '@/lib/marketKit'
import { nextWigScene, wigDirections, wigScene, wigZone, type WigDirection } from '@/lib/wigTryon'
import { useT } from '@/stores/locale'
import { WigCrop } from './WigCrop'
import { SchemaField } from './SchemaField'

type Props = {
  spec: MarketFormSpec
  f: Fields
  assets: Assets
  proof?: FlowValue
  isolated: boolean
  allowProof: boolean
  disabled: boolean
  changeReference: (zone: string, value?: FlowValue) => void
  uploadReference: (zone: string, file: File) => void
  replaceProduct: (value: FlowValue) => void
  revise: () => void
  set: (name: string, value: unknown) => void
  upload: (key: string, label: string, max: number, required: boolean) => ReactNode
}

const libraries = {
  wigSetting: { title: '场景库', icon: Images },
  wigPose: { title: '姿势库', icon: PersonStanding },
  wigOutfit: { title: '服装库', icon: Shirt },
}

export function DirectionReference({ role, zone, label, image, disabled, changeReference, uploadReference }:
  Pick<Props, 'disabled' | 'changeReference' | 'uploadReference'> & {
    role: WigDirection; zone: string; label: string; image?: FlowValue
  }) {
  const [open, setOpen] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const { title, icon: Icon } = libraries[role]
  return <div data-field={zone} className="mk-wig-source" onDragOver={e => e.preventDefault()} onDrop={e => {
    e.preventDefault()
    e.stopPropagation()
    if (!disabled && e.dataTransfer.files[0]) uploadReference(zone, e.dataTransfer.files[0])
  }}>
    <button type="button" className="mk-wig-library" data-library={role} disabled={disabled}
      title={title} onClick={() => setOpen(true)}>
      {image?.url ? <img src={imageSrc(image.url, 256, image.remote_url)} alt={label} /> : <Icon size={19} />}
      <span>{title}</span>
    </button>
    {image && <button type="button" className="mk-wig-clear" disabled={disabled} aria-label="移除" onClick={() => changeReference(zone)}>
      <X size={13} />
    </button>}
    <input ref={input} type="file" hidden accept="image/*" disabled={disabled} onChange={e => {
      const file = e.target.files?.[0]
      if (file) uploadReference(zone, file)
      e.target.value = ''
    }} />
    <button type="button" disabled={disabled} className="mk-wig-upload" onClick={() => input.current?.click()}>
      <Upload size={12} />上传图片
    </button>
    {open && <AssetPicker open startInGallery label={label} max={1} onOpenChange={setOpen}
      onPick={items => { if (items[0]) changeReference(zone, assetToValue(items[0])) }} />}
  </div>
}

export function WigEditor({ disabled, changeReference, uploadReference, spec, f, assets, proof, isolated, allowProof, replaceProduct, revise, set, upload }: Props) {
  const t = useT()
  const [comparing, compare] = useState(false)
  const field = (name: string) => spec.fields.find(item => item.n === name)!
  const slot = (zone: string) => upload(zone, spec.assets.find(a => a.zone === zone)!.label!, 1, true)
  const choice = (name: string, type: 'select' | 'choice') => {
    const { label, o, labels } = field(name)
    return <SchemaField {...{ name, type }} label={label!} value={f[name]} columns={field(name).columns}
      options={o!.map(key => [key, labels![key]])} change={value => set(name, value)} />
  }
  const scenes: string[] = f.scenes
  const sceneField = field('scenes')
  const labels = sceneField.labels!
  const notes = field('sceneNotes')
  const max = Array.isArray(spec.counts) ? Math.max(...spec.counts) - 1 : 0
  const customFirst = f.wigSetting?.studio || assets.wigSettingstudio?.length
  const customPose = f.wigPose?.studio?.trim() || assets.wigPosestudio?.length
  const references = proof ? [
    { label: '假发实拍图', file: assets.primary?.[0] },
    { label: customFirst ? '定妆首图' : '棚拍定妆', file: proof },
    { label: '模特正面照', file: assets.model?.[0] },
    { label: '服装参考图', file: f.wardrobe === 'reference' ? assets.aux?.[0] : undefined },
  ].flatMap(({ label, file }, index) => file?.url ? [{ label, url: file.url, remoteUrl: file.remote_url, id: String(index) }] : []) : []
  const write = (key: string, name: string, value: string) => set(name, { ...f[name], [key]: value })
  const remove = (key: string) => set('scenes', scenes.filter(s => s !== key))
  const add = (source?: string) => {
    if (scenes.length >= max) return
    const key = nextWigScene(scenes, source ? wigScene(source) : 'custom')
    if (source) {
      for (const name of [...wigDirections, 'sceneNotes']) write(key, name, f[name]?.[source] || '')
    } else {
      const pick = (name: string, exclude: string[] = []) => {
        const ideas = field(name).hints!
        const options = Object.keys(ideas).filter(id => !exclude.includes(id))
        const id = options[Math.floor(Math.random() * options.length)]
        write(key, name, t(ideas[id]))
        return id
      }
      // Only constrain generated suggestions. Manual choices remain independent.
      const setting = pick('wigSetting')
      const outfit = pick('wigOutfit', setting === 'snow' ? ['silk', 'floral'] : [])
      const exclude = setting === 'train' ? ['walk', 'dance', 'pocket'] : []
      if (['silk', 'floral', 'knit'].includes(outfit)) exclude.push('pocket', 'sleeve')
      pick('wigPose', exclude)
      write(key, 'sceneNotes', '')
    }
    for (const role of wigDirections) {
      changeReference(wigZone(key, role), source ? assets[wigZone(source, role)]?.[0] : undefined)
    }
    set('scenes', [...scenes, key])
    requestAnimationFrame(() => document.getElementById('wig-shot-' + key)?.scrollIntoView({ block: 'nearest' }))
  }
  const direction = (key: string, name: typeof wigDirections[number]) => {
    const { label, placeholder, hints, referenceLabel } = field(name)
    const id = 'wig-' + key + '-' + name
    const zone = wigZone(key, name)
    const image = assets[zone]?.[0]
    const textOnly = zone === 'aux' && f.wardrobe !== 'reference'
    const refine = zone === 'aux' && !textOnly
    const update = (value: string) => refine ? set('wigWardrobeNotes', value) : write(key, name, value)
    return <div key={name} data-field={name} className="mk-field mk-wig-direction">
      <div className="mk-row">
        <label htmlFor={id}>{label}</label>
        <select aria-label={t(label!) + ' · ' + t('选灵感')} value="" onChange={e => update(e.target.value)}>
          <option value="" disabled>{t('选灵感')}</option>
          {Object.values(hints!).map(idea => <option key={idea} value={t(idea)}>{t(idea)}</option>)}
        </select>
      </div>
      <div className="flex gap-2">
        {!textOnly && <DirectionReference {...{ disabled, changeReference, uploadReference, image, zone }}
          role={name} label={referenceLabel!} />}
        <textarea id={id} rows={2} className="flex-1" maxLength={500} value={refine ? f.wigWardrobeNotes ?? '' : f[name]?.[key] ?? ''}
          placeholder={!textOnly && image ? '可补充想调整的细节' : key !== 'studio' && name === 'wigOutfit' ? '留空沿用定妆照，填写则只换这一张' : placeholder}
          onChange={e => update(e.target.value)} />
      </div>
    </div>
  }
  const thumbnails = (key: string) => wigDirections.map(role => {
    const image = assets[wigZone(key, role)]?.[0]
    if (!image?.url || (key === 'studio' && role === 'wigOutfit')) return null
    return <img key={role} className="size-7 rounded border border-field-line object-cover" alt={field(role).referenceLabel}
      src={imageSrc(image.url, 128, image.remote_url)} />
  })
  const preview = (key: string) => wigDirections.map(name => f[name]?.[key]?.trim()).filter(Boolean).join(' · ')
  return <>
    {proof ? <div className="mk-field mk-proof">
      <strong>{customFirst ? '定妆首图' : isolated ? '沿用棚拍定妆照' : '核对棚拍定妆照'}</strong>
      <div className="grid grid-cols-2 items-center gap-2">
        {references.slice(0, 2).map(file => <a key={file.id} href={originalImageSrc(file.url)} target="_blank" rel="noreferrer" className="grid gap-1 text-center text-xs text-mute">
          <img src={imageSrc(file.url, 800, file.remoteUrl)} alt={file.label} />
          <span>{file.label}</span>
        </a>)}
      </div>
      <small className="text-mute">先核对分缝、发际线、发量和长度，再放大看眼神、肤质和服装配饰。</small>
      <div className="mk-inline">
        <button type="button" className="mk-secondary" onClick={() => compare(true)}><ArrowLeftRight size={14} />图片对比</button>
        {!isolated && <button type="button" className="mk-secondary" onClick={revise}>修改要求，重新定妆</button>}
      </div>
      {comparing && <ImageComparison images={references} close={() => compare(false)} />}
    </div> : <>
      <div className="space-y-1.5">
        {slot('primary')}
        {assets.primary?.[0]?.url && <WigCrop key={assets.primary[0].url} source={assets.primary[0]} change={replaceProduct} />}
        <small className="text-mute">只放一款假发，保留发顶到发尾，拼图请先裁成单张。</small>
      </div>
      {slot('model')}
      {choice('texture', 'select')}
      <label className="mk-field" data-field="wigNotes">{field('wigNotes').label}
        <textarea rows={2} maxLength={500} value={f.wigNotes} placeholder={field('wigNotes').placeholder} onChange={e => set('wigNotes', e.target.value)} />
      </label>
      {choice('wardrobe', 'choice')}
      {['custom', 'reference'].includes(f.wardrobe) && direction('studio', 'wigOutfit')}
      {!customPose && <div className="grid gap-1.5">
        {choice('studioGaze', 'choice')}
        {!customFirst && <small className="text-mute">{field('studioGaze').hints?.[f.studioGaze]}</small>}
      </div>}
      <details className="mk-wig-note group rounded-lg border border-field-line" data-shot="studio" open>
        <summary className="items-center gap-2 px-3 py-2 text-xs">
          <Camera size={15} /><strong className="flex-1">首图场景与姿势</strong>
          {thumbnails('studio')}
          {(f.wigSetting?.studio || f.wigPose?.studio) && <Check size={14} />}
          <ChevronDown size={14} className="group-open:rotate-180" />
        </summary>
        <div className="grid gap-3 p-3 pt-1">
          <small className="text-mute">可直接写描述，也可从图库选图或上传，再用文字微调。</small>
          {direction('studio', 'wigSetting')}
          {direction('studio', 'wigPose')}
        </div>
      </details>
    </>}
    {(!isolated || proof) && <div className="grid gap-2.5" data-field="scenes">
      {!isolated && <>
        <div className="mk-row"><strong>{sceneField.label}</strong><small className="text-mute">{scenes.length} / {max}</small></div>
        <div className="grid grid-cols-3 gap-1.5" role="group" aria-label={sceneField.label}>
          {Object.entries(labels).map(([key, title]) => {
            const index = scenes.indexOf(key)
            const on = index >= 0
            return <button key={key} data-scene={key} type="button" aria-pressed={on}
              disabled={on ? !!proof && scenes.length === 1 : scenes.length >= max} onClick={() => on ? remove(key) : set('scenes', [...scenes, key])}
              className={'flex min-h-10 min-w-0 items-center justify-center gap-1 rounded-lg border px-1.5 py-1.5 text-xs font-medium disabled:cursor-default ' +
                (on ? 'border-mark bg-mark/10' : 'border-field-line bg-field hover:border-mark disabled:opacity-45')}>
              {on ? <span className="font-semibold tabular-nums">{index + 2}</span> : <Plus size={12} className="shrink-0" />}
              <span className="min-w-0 [overflow-wrap:anywhere]">{title}</span>
            </button>
          })}
        </div>
        <button type="button" data-add-idea disabled={scenes.length >= max} className="mk-secondary justify-center" onClick={() => add()}>
          <Shuffle size={14} />随机搭配新镜头
        </button>
        <small className="text-mute">展开镜头可改场景、姿势和穿搭。留空沿用预设和整组穿搭。</small>
        {scenes.some(key => wigScene(key) === 'back') && <small className="text-mute">实拍图未展示的背面细节由模型推测。</small>}
      </>}
      {scenes.map((key, i) => {
        const base = wigScene(key)
        const custom = base === 'custom'
        const draft = preview(key) || (custom && f.sceneNotes?.[key])
        const description = draft || (!assets[wigZone(key, 'wigPose')]?.length && !assets[wigZone(key, 'wigSetting')]?.length && sceneField.hints?.[base])
        return <details key={key} id={'wig-shot-' + key} data-shot={key} open={isolated || custom || key !== base || undefined}
          className="mk-wig-note group rounded-lg border border-field-line">
          <summary className="flex-col gap-1 px-3 py-2 text-xs">
            <span className="flex items-center gap-2">
              {!isolated && <span className="text-mute tabular-nums">{i + 2}</span>}
              <strong className="flex-1">{labels[base]}</strong>
              {thumbnails(key)}
              <span className="text-mute">调整镜头</span>
              <ChevronDown size={14} className="shrink-0 group-open:rotate-180" />
            </span>
            {description && <span data-i18n-skip={draft ? true : undefined} className="line-clamp-2 text-mute">{description}</span>}
          </summary>
          <div className="grid gap-3 p-3 pt-1">
            {wigDirections.map(name => direction(key, name))}
            <label className="mk-field" data-field="sceneNotes">{notes.label}
              <textarea maxLength={500} rows={2} placeholder={notes.placeholder} value={f.sceneNotes?.[key] ?? ''}
                onChange={e => write(key, 'sceneNotes', e.target.value)} />
            </label>
            {!isolated && <div className="mk-inline">
              <button type="button" data-copy-shot disabled={scenes.length >= max} className="mk-secondary" onClick={() => add(key)}>
                <CopyPlus size={14} />复制镜头
              </button>
              <button type="button" data-remove-shot disabled={!!proof && scenes.length === 1} className="mk-secondary" onClick={() => remove(key)}>
                <Trash2 size={14} />移除镜头
              </button>
            </div>}
          </div>
        </details>
      })}
    </div>}
    {allowProof && !proof && scenes.length > 0 && <div className="grid gap-1.5">
      <SchemaField name="proofFirst" type="toggle" label={customFirst ? '先确认定妆首图' : field('proofFirst').label!} value={f.proofFirst} change={value => set('proofFirst', value)} />
      <small className="text-mute">{f.proofFirst ? '本次只生成并计费一张，确认后再生成其余场景。' : '定妆照完成后自动生成所选场景，整组一起估价。'}</small>
    </div>}
  </>
}
