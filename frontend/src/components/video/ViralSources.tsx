import { useRef, useState } from 'react'
import {
  Box, CameraOff, Check, ChevronDown, Film, FolderOpen, Hand, Image, Loader2, Plus,
  ScanFace, Shirt, SlidersHorizontal, Sparkles, Trash2, Upload, UserRound, X, ZoomIn,
} from 'lucide-react'
import { AssetPicker, assetToValue } from '@/components/library/AssetPicker'
import { talentFace, TalentPickerDialog } from '@/components/talents/TalentPicker'
import { DisplayImage } from '@/components/ui/display-image'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import type { Talent } from '@/api/talents'
import { defaultViralDirection, type ViralDirection, type ViralProductImage, type ViralVideoRef } from '@/lib/viralVideo'
import { currentVideoFrame } from '@/lib/media'
import { toast } from '@/lib/toast'
import { useT } from '@/stores/locale'

const styles = { hook: '开场钩子', pace: '剪辑节奏', camera: '镜头运动', action: '演示动作', lighting: '光线色调' }
const defaultStyle = defaultViralDirection(10).style
const keys = Object.keys(styles) as Array<keyof typeof styles>

const sources = {
  product: { label: '商品', image: '产品图', icon: Box },
  productDetail: { label: '商品细节图', image: '商品细节图', icon: Box },
  portrait: { label: '模特', image: '模特参考图', icon: UserRound },
  scene: { label: '场景', image: '场景图', icon: Image },
  outfit: { label: '服装', image: '服装图', icon: Shirt },
}

export type ViralRole = keyof typeof sources

const roles = (Object.keys(sources) as ViralRole[]).filter(role => role !== 'productDetail')
const presenterChoices = [
  { value: 'auto', label: '自动选角', icon: Sparkles },
  { value: 'hands', label: '仅手部', icon: Hand },
  { value: 'none', label: '只拍商品', icon: CameraOff },
] as const

type Props = {
  advanced: boolean
  toggleAdvanced: () => void
  optionalProduct?: boolean
  menu: ViralRole | null
  setMenu: (role: ViralRole | null) => void
  clip: ViralVideoRef | null
  product: ViralProductImage | null
  talent?: Talent
  supporting?: Talent
  supportingId?: string
  chooseSupporting: (id?: string) => void
  direction: ViralDirection
  update: (patch: Partial<ViralDirection>) => void
  chooseTalent: (talent: Talent) => void
  pickImage: (role: ViralRole, value: ViralProductImage | null) => void
  upload: (role: ViralRole, file: File) => void
  busy: ViralRole | null
}

export function ViralSources({ advanced, toggleAdvanced, optionalProduct, menu, setMenu, clip, product, talent, supporting, supportingId, chooseSupporting, direction, update, chooseTalent, pickImage, upload, busy }: Props) {
  const [castOpen, setCastOpen] = useState(false)
  const t = useT()
  const [library, setLibrary] = useState<{ role: ViralRole; gallery: boolean }>()
  const [talents, setTalents] = useState(false)
  const [frameRole, setFrameRole] = useState<ViralRole>()
  const [zoom, setZoom] = useState<{ url: string; name: string }>()
  const fileRef = useRef<HTMLInputElement>(null)
  const target = useRef<ViralRole>('product')
  const noOutfit = ['hands', 'none'].includes(direction.presenter)
  const { style } = direction
  const showStyle = !direction.director && !optionalProduct && (advanced || style.length !== defaultStyle.length || defaultStyle.some(key => !style.includes(key)))
  const showExtras = advanced || !!optionalProduct || !!(direction.scene || direction.outfit || direction.sceneText || direction.outfitText)
  const change = (style: ViralDirection['style']) => update({ style, ...(!style.includes('pace') ? { followSource: false } : {}) })
  const openFile = (role: ViralRole) => {
    setMenu(null)
    target.current = role
    fileRef.current?.click()
  }

  return <section>
    <div className="viral-heading">
      <h2>{t('画面来源')}</h2>
      {optionalProduct ? <span className="viral-note">{t('可选')}</span> : <div className="flex flex-wrap items-center gap-2">
        <span className="viral-director-hint viral-note">{advanced ? t('服装和场景可用图片或文字指定。')
          : [t('场景'), t('服装'), t('语气与口音')].join(' · ')}</span>
        <button type="button" className="viral-director" aria-expanded={advanced} onClick={toggleAdvanced}>
          <SlidersHorizontal size={14} />{t('导演设置')}<ChevronDown size={14} className={advanced ? 'rotate-180' : ''} />
        </button>
      </div>}
    </div>
    <div className="viral-cards" data-compact={!showExtras}>
      {roles.map(role => {
        if (!showExtras && (role === 'scene' || role === 'outfit')) return null
        const { label, icon: Icon } = sources[role]
        const disabled = role === 'outfit' && noOutfit
        const image = role === 'product' ? product : role === 'portrait'
          ? direction.presenter === 'image' ? direction.portrait
            : direction.presenter === 'talent' && talent && talentFace(talent)
              ? { url: talentFace(talent), name: talent.name } : null
          : disabled ? null : direction[role]
        const textKey = role === 'scene' ? 'sceneText' : role === 'outfit' ? 'outfitText' : null
        const description = textKey && !disabled ? direction[textKey] : ''
        const fallback = role === 'portrait' && direction.presenter === 'talent' && !talent ? '需重新选择模特'
          : optionalProduct && !disabled ? '保留原片' : role === 'product' ? '上传产品图' : role === 'scene' ? '自动布景'
          : role === 'outfit' ? disabled ? '无需服装' : '自动搭配'
          : presenterChoices.find(c => c.value === direction.presenter)?.label ?? '需重新选择模特'
        const caption = description.trim() || image?.name || t(fallback)
        const configured = !!(image || description.trim() || (role === 'portrait' && direction.presenter !== 'auto'))
        const startLibrary = (gallery: boolean) => {
          setMenu(null)
          setLibrary({ role, gallery })
        }
        return <div className="viral-source" key={role} data-role={role} data-disabled={disabled} onDragOver={e => e.preventDefault()}
          onDrop={e => {
            e.preventDefault()
            e.stopPropagation()
            const file = e.dataTransfer.files[0]
            if (file && !disabled && !busy) upload(role, file)
          }}>
          <Popover open={menu === role} onOpenChange={open => setMenu(open ? role : null)}>
            <PopoverTrigger asChild>
              <button type="button" className="viral-source-button" disabled={disabled || !!busy} title={caption}
                aria-label={t(label) + ' · ' + caption}>
                <span className="viral-thumb" data-filled={!!image} data-configured={configured}>
                  {busy === role ? <Loader2 className="animate-spin" /> : image
                    ? <DisplayImage alt={image.name} original={image.url} variant={480}
                        displayUrl={role === 'portrait' && direction.presenter === 'talent' && talent?.cover_url ? talent.cover_display_url : undefined} />
                    : <Icon size={31} strokeWidth={1.45} />}
                  {!image && !disabled && <span className="viral-corner">{configured ? <Check /> : <Plus />}</span>}
                </span>
                <span className="viral-source-label">{t(label)}{role === 'product' && !optionalProduct && <span className="text-hot" aria-label={t('必选')}>*</span>}
                  {!disabled && <ChevronDown size={14} className="ml-auto text-mute" />}</span>
                <span className="viral-caption">{busy === role ? t('上传中…') : caption}</span>
              </button>
            </PopoverTrigger>
            <PopoverContent align="start" collisionPadding={12} className="viral-source-menu">
              {role === 'portrait' && <button type="button" onClick={() => { setMenu(null); setTalents(true) }}>
                <ScanFace />{t('模特库')}{direction.presenter === 'talent' && <Check className="ml-auto" />}
              </button>}
              <button type="button" onClick={() => openFile(role)}><Upload />{t('上传图片')}</button>
              <button type="button" onClick={() => startLibrary(false)}><FolderOpen />{t('素材库')}</button>
              {role === 'product' && image && <>
                <hr />
                <button type="button" onClick={() => openFile('productDetail')}><Plus />{t('商品细节图')} · {t('上传图片')}</button>
                <button type="button" onClick={() => { setMenu(null); setLibrary({ role: 'productDetail', gallery: false }) }}>
                  <FolderOpen />{t('商品细节图')} · {t('素材库')}
                </button>
              </>}
              {textKey && <button type="button" onClick={() => startLibrary(true)}><Image />{t('灵感图库')}</button>}
              {clip && <button type="button" onClick={() => { setMenu(null); setFrameRole(role) }}>
                <Film />{t('从参考视频取帧')}
              </button>}
              {role === 'portrait' && !optionalProduct && <>
                <hr />
                {presenterChoices.map(option => <button type="button" key={option.value}
                  aria-pressed={direction.presenter === option.value}
                  onClick={() => { update({ presenter: option.value }); setMenu(null) }}>
                  <option.icon />{t(option.label)}{direction.presenter === option.value && <Check className="ml-auto" />}
                </button>)}
              </>}
              {textKey && <label>
                {t(image ? '补充描述' : '使用描述')}
                <textarea rows={2} value={description} placeholder={t(role === 'scene' ? '例如，窗边的浅色木桌' : '例如，白衬衫配牛仔裤')}
                  maxLength={320} onChange={e => update({ [textKey]: e.target.value })} />
              </label>}
              {configured && <button type="button" onClick={() => {
                pickImage(role, null)
                if (textKey) update({ [textKey]: '' })
                setMenu(null)
              }}><Trash2 />{t('清除设置')}</button>}
              {textKey && <button type="button" className="viral-done" onClick={() => setMenu(null)}><Check />{t('完成')}</button>}
            </PopoverContent>
          </Popover>
          {role === 'product' && product && !direction.productDetail && (
            <button type="button" className="viral-inline mt-2" disabled={!!busy} onClick={() => openFile('productDetail')}>
              <Plus size={14} />{t('商品细节图')}
            </button>
          )}
          {role === 'product' && direction.productDetail && <div className="mt-1 flex items-center gap-1 text-xs text-mute">
            <button type="button" className="flex min-w-0 items-center gap-1" onClick={() => setZoom(direction.productDetail!)}>
              <img className="size-6 rounded object-cover" alt="" src={direction.productDetail.url} />
              <span className="truncate">{t('商品细节图')}</span>
            </button>
            <button type="button" aria-label={t('移除') + ' ' + t('商品细节图')} onClick={() => pickImage('productDetail', null)}><X size={14} /></button>
          </div>}
          {image && !busy && <>
            <button className="viral-corner" type="button" aria-label={t('移除') + ' ' + t(label)} onClick={() => pickImage(role, null)}><X /></button>
            <button className="viral-corner viral-zoom" type="button" aria-label={t('查看大图') + ' ' + t(label)} onClick={() => setZoom(image)}><ZoomIn /></button>
          </>}
        </div>
      })}
    </div>
    {(talent || (direction.presenter === 'image' && direction.portrait?.url)) && <div className="mt-2 flex flex-wrap items-center gap-2">
      <button type="button" className="viral-inline max-w-full" onClick={() => setCastOpen(true)}
        aria-label={supportingId ? t('更换配角') : t('添加配角')}>
        {supporting && <DisplayImage original={talentFace(supporting)} displayUrl={supporting.cover_display_url}
          variant={128} alt="" className="size-6 shrink-0 rounded-full object-cover" />}
        {supportingId ? <>
          <span className="truncate">{t('配角')} · {supporting?.name || t('请重新选择配角')}</span><ChevronDown size={14} />
        </> : <><Plus size={14} />{t('添加配角')}</>}
      </button>
      {supportingId && <button type="button" className="viral-inline p-1" onClick={() => chooseSupporting()}
        aria-label={t('移除配角')}><X size={15} /></button>}
      <TalentPickerDialog open={castOpen} onOpenChange={setCastOpen}
        selected={supportingId ? [supportingId] : []} desc={t('主角和配角请选择不同的模特')}
        onPick={actor => {
          if (actor.id === talent?.id) return toast.error(t('主角和配角请选择不同的模特'))
          chooseSupporting(actor.id)
        }} />
    </div>}
    {noOutfit && <p className="viral-note mt-2">{t('仅保留手部或不出镜时，服装设置不参与生成。')}</p>}
    {showStyle && <div className="mt-4">
      <h3 className="text-sm font-semibold">{t('沿用哪些风格')}</h3>
      <div className="viral-styles" role="group" aria-label={t('沿用哪些风格')}>
        {keys.map(key => {
          const on = style.includes(key)
          return <button key={key} type="button" aria-pressed={on} onClick={() => change(on ? style.filter(k => k !== key) : [...style, key])}>
            {on ? <Check size={13} strokeWidth={2.4} /> : <Plus size={13} />}{t(styles[key])}
          </button>
        })}
      </div>
      {!style.length && <p className="text-xs text-hot mt-2" role="alert">{t('请至少选择一项参考风格')}</p>}
    </div>}
    <input type="file" hidden ref={fileRef} accept="image/*" onChange={e => {
      const file = e.target.files?.[0]
      if (file) upload(target.current, file)
      e.target.value = ''
    }} />
    {library && <AssetPicker open max={1} startInGallery={library.gallery} label={sources[library.role].image}
      onOpenChange={open => { if (!open) setLibrary(undefined) }}
      onPick={items => {
        if (!items[0]) return
        const item = assetToValue(items[0])
        if (item.url) pickImage(library.role, { url: item.url, name: item.label || t(sources[library.role].image), width: item.width, height: item.height })
      }} />}
    <TalentPickerDialog open={talents} onOpenChange={setTalents} onPick={actor => {
      if (actor.id === supportingId) return toast.error(t('主角和配角请选择不同的模特'))
      chooseTalent(actor)
    }} selected={talent ? [talent.id] : []} />
    {frameRole && clip && <FramePicker role={frameRole} clip={clip} close={() => setFrameRole(undefined)} upload={upload} />}
    <Dialog open={!!zoom} onOpenChange={open => { if (!open) setZoom(undefined) }}>
      <DialogContent className="native max-w-2xl">
        <DialogTitle className="truncate pr-6">{zoom?.name}</DialogTitle>
        {zoom && <DisplayImage className="mx-auto max-h-[72dvh] max-w-full object-contain" original={zoom.url} alt={zoom.name} />}
      </DialogContent>
    </Dialog>
  </section>
}

function FramePicker({ clip, role, close, upload }: {
  clip: ViralVideoRef
  role: ViralRole
  close: () => void
  upload: Props['upload']
}) {
  const t = useT()
  const player = useRef<HTMLVideoElement>(null)
  const [ready, setReady] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState(false)
  const useFrame = async () => {
    const video = player.current
    if (!video || video.seeking || !ready || saving) return
    video.pause()
    setSaving(true)
    try {
      const time = video.currentTime.toFixed(2)
      const frame = await currentVideoFrame(video)
      upload(role, new File([frame], t('参考帧') + ' ' + time + 's.jpg', { type: frame.type }))
      close()
    } catch {
      setSaving(false)
      setError(true)
    }
  }
  return <Dialog open onOpenChange={open => { if (!open && !saving) close() }}>
    <DialogContent className="native max-h-[92dvh] grid-cols-[minmax(0,1fr)] overflow-y-auto">
      <DialogHeader>
        <DialogTitle className="pr-7">{t('选取参考帧')} · {t(sources[role].label)}</DialogTitle>
        <DialogDescription>{t('暂停在要使用的画面，当前帧只用于所选来源。')}</DialogDescription>
      </DialogHeader>
      <video ref={player} controls muted playsInline preload="auto" crossOrigin="anonymous" src={clip.url}
        className="h-[min(53dvh,520px)] w-full rounded-xl bg-black object-contain"
        onLoadedData={() => setReady(true)} onError={() => setError(true)}
        onSeeking={() => setReady(false)} onSeeked={() => setReady(true)} />
      {error ? <p role="alert" className="text-sm text-hot">{t('截取失败，请上传截图或换用本地视频')}</p>
        : <p className="text-xs text-mute">{t('仅使用已获授权的素材。')}</p>}
      <DialogFooter className="flex-wrap">
        <Button variant="outline" disabled={saving} onClick={close}>{t('取消')}</Button>
        <Button disabled={!ready || saving || error} onClick={useFrame}>
          {saving ? <Loader2 size={15} className="animate-spin" /> : <Check size={15} />}{t('使用当前帧')}
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
}
