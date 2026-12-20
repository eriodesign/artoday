import { useEffect, useRef, useState } from 'react'
import { Check, Columns2, ExternalLink, Image, Sparkle, Trash2, Upload, X } from 'lucide-react'
import { type TalentAsset, type TalentView, VIEW_META } from '@/api/talents'
import { ViewGuide } from './ViewGuide'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { DisplayImage } from '@/components/ui/display-image'
import { ScoreChip } from '@/components/flows/RunParts'
import { useConfirm } from '@/components/ui/confirm'
import { useT } from '@/stores/locale'
import { formatCost } from '@/lib/models'

const names: Partial<Record<TalentView, string>> = {
  front: '正面基准', '3q_left': '左前侧', '3q_right': '右前侧',
}
export const viewName = (view: TalentView) => names[view] ?? VIEW_META[view].label

export function activePhoto(photos: TalentAsset[], view: TalentView) {
  const approved = photos.filter((a) => a.view === view && a.status === 'approved' && a.kind === 'image')
  return approved.find((a) => a.is_canonical) ?? approved[0]
}

export function photoStatus(photo: TalentAsset, current?: TalentAsset) {
  if (photo.view === 'source_photo') return '原始照片'
  if (photo.id === current?.id) return photo.view === 'front' ? '当前基准' : '当前'
  return photo.status === 'candidate' ? '待审核' : photo.status === 'approved' ? '已通过' : '已驳回'
}

export function PhotoStrip({ photos, selected, current, onSelect }: {
  photos: TalentAsset[]
  selected: TalentAsset
  current?: TalentAsset
  onSelect: (photo: TalentAsset) => void
}) {
  const tr = useT()
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const strip = ref.current
    const item = strip?.querySelector<HTMLElement>('[aria-pressed=true]')
    if (strip && item && strip.scrollWidth > strip.clientWidth) {
      strip.scrollLeft = item.offsetLeft - (strip.clientWidth - item.clientWidth) / 2
    }
  }, [selected.id, photos.length])
  return (
    <div className="td-strip" ref={ref}>
      {photos.map((p) => {
        const label = tr(photoStatus(p, current)) + ' · v' + p.version
        return <button key={p.id} type="button" aria-pressed={p.id === selected.id} aria-label={label} title={label} onClick={() => onSelect(p)}>
          <DisplayImage original={p.url} displayUrl={p.display_url} variant={128} alt="" loading="lazy" />
          {p.id === current?.id && <Check size={14} />}
        </button>
      })}
    </div>
  )
}

function Original({ photo, current }: { photo: TalentAsset; current?: TalentAsset }) {
  const tr = useT()
  const [loadedURL, setLoadedURL] = useState('')
  const label = tr(photoStatus(photo, current)) + ' · v' + photo.version
  return (
    <figure className="td-original">
      <DisplayImage original={photo.url} displayUrl={photo.display_url} alt={label} onLoad={(e) => setLoadedURL(e.currentTarget.currentSrc)} />
      <figcaption>{label}</figcaption>
      {loadedURL && <a href={loadedURL} target="_blank" rel="noopener" title={tr('查看原图')} aria-label={tr('查看原图') + ' v' + photo.version}><ExternalLink size={16} /></a>}
    </figure>
  )
}

export function VersionDialog({ view, real, photos, current, initial, compare, specVersion, busy, canGenerate, canEdit, cost,
  onClose, onUpload, onGenerate, onApprove, onReject, onDelete }: {
  view: TalentView
  real: boolean
  photos: TalentAsset[]
  current?: TalentAsset
  initial?: TalentAsset
  compare: boolean
  specVersion: number
  busy: boolean
  canEdit: boolean
  canGenerate: boolean
  cost: string
  onClose: () => void
  onUpload: () => void
  onGenerate: () => void
  onApprove: (p: TalentAsset) => void
  onReject: (p: TalentAsset) => void
  onDelete: (p: TalentAsset) => void
}) {
  const tr = useT()
  const [ask, confirmation] = useConfirm()
  const [pair, setPair] = useState(compare)
  const [picked, setPicked] = useState(initial?.id)
  const reference = current ?? photos[0]
  const comparing = pair && photos.length > 1
  const options = comparing ? photos.filter((p) => p.id !== reference.id) : photos
  const selected = options.find((p) => p.id === picked) ?? options[0]
  const canChange = selected && selected.id !== current?.id
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="td-dialog" data-pair={comparing} data-empty={!selected} onKeyDown={(e) => {
        if (options.length < 2 || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return
        e.preventDefault()
        const index = options.indexOf(selected) + (e.key === 'ArrowRight' ? 1 : -1)
        setPicked(options[(index + options.length) % options.length].id)
      }}>
        <header>
          <DialogTitle>{viewName(view)}</DialogTitle>
          <DialogDescription>{VIEW_META[view].hint}</DialogDescription>
          {photos.length > 1 && <Button size="sm" variant="outline" onClick={() => { setPicked(selected.id); setPair(!comparing) }}>
            {comparing ? <Image /> : <Columns2 />}{comparing ? '单张查看' : '比较版本'}
          </Button>}
        </header>
        {selected ? <>
          <div className="td-stage">
            {comparing && <Original key={reference.id} photo={reference} current={current} />}
            <Original key={selected.id} photo={selected} current={current} />
          </div>
          <div className="td-review">
            {photos.length > 1 && <PhotoStrip photos={photos} selected={selected} current={current} onSelect={(p) => {
              if (p.id === reference.id) setPair(false)
              setPicked(p.id)
            }} />}
            <div className="td-meta">
              {selected.width > 0 && <span>{selected.width} × {selected.height}</span>}
              {selected.cost_usd > 0 && <span>{formatCost(selected.cost_usd)}</span>}
              {selected.spec_version < specVersion && <span className="text-hot">旧描述</span>}
              {selected.qa && <><ScoreChip label="身份" value={selected.qa.identity} /><ScoreChip label="真实感" value={selected.qa.realism} /></>}
            </div>
            {selected.qa?.summary && <p>{selected.qa.summary}</p>}
          </div>
        </> : <div className="td-empty">
          <ViewGuide view={view} />
          <p>{VIEW_META[view].hint}</p>
          {!canGenerate && <p>先设定正面基准</p>}
        </div>}
        <footer>
          <Button variant={selected ? 'outline' : 'default'} disabled={busy || !canGenerate} onClick={onGenerate}>
            <Sparkle />{selected ? real && view === 'front' ? tr('按基准再生成') : '再生成一张' : '生成'} · {cost}
          </Button>
          <Button variant="outline" disabled={!canEdit || busy} onClick={onUpload}><Upload />上传</Button>
          {canChange && <div className="td-actions">
            <Button variant="ghost" size="icon" aria-label={tr('删除')} title={tr('删除')} disabled={busy || !canEdit} onClick={async () => {
              if (await ask({ title: tr('删除此版本？'), description: tr('删除后无法恢复。'), confirm: tr('删除'), danger: true })) onDelete(selected)
            }}><Trash2 /></Button>
            {selected.status !== 'rejected' && <Button variant="ghost" disabled={busy || !canEdit} onClick={() => onReject(selected)}><X />驳回</Button>}
            <Button disabled={busy || !canEdit} onClick={() => onApprove(selected)}><Check />{view === 'front' ? '设为基准' : '用这张'}</Button>
          </div>}
        </footer>
      </DialogContent>
      {confirmation}
    </Dialog>
  )
}
