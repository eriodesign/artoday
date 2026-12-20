import { DisplayImage } from './display-image'
import { imageSrc } from '@/lib/imageUrl'
import type { ReactNode } from 'react'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { cn } from '@/lib/utils'

/**
 * A 545 px picker with 18 px padding, a 20 px heading, description and search bar with an optional
 * action. Follow with two columns of cards or one list of prompts.
 */
export function PickerDialog({ open, onOpenChange, title, desc, tools, footer, children, className, wide }: {
  open: boolean
  onOpenChange: (v: boolean) => void
  title: ReactNode
  desc?: ReactNode
  tools?: ReactNode
  footer?: ReactNode
  children: ReactNode
  className?: string
  /** Wider dialog for dense views such as asset management and spreadsheet batches. */
  wide?: boolean
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className={cn('flex max-h-[80dvh] flex-col gap-0 p-[18px]', wide ? 'max-w-[860px]' : 'max-w-[545px]', className)}>
        <DialogTitle className="pr-10 text-xl">{title}</DialogTitle>
        <DialogDescription className={cn('mt-[3px]', !desc && 'sr-only')}>{desc ?? title}</DialogDescription>
        {tools && <div className="mb-2.5 mt-3 flex items-center gap-[9px]">{tools}</div>}
        <div className={cn('-mx-1 min-h-0 flex-1 overflow-y-auto px-1 pb-0.5', !tools && 'mt-3')}>{children}</div>
        {footer && <div className="mt-3 flex items-center justify-between border-t border-line pt-2.5">{footer}</div>}
      </DialogContent>
    </Dialog>
  )
}

/**
 * Two-column picker cards with an off-white fill, thin border and 5 px radius. Show a 98 px image or 153
 * px talent portrait above the name and description.
 */
export function PickerCard({ image, displayUrl, imagePosition = 'center 28%', imageHeight = 98, title, meta, onClick, selected, badge, disabled }: {
  image?: string | null
  displayUrl?: string
  imagePosition?: string
  imageHeight?: number
  title: ReactNode
  meta?: ReactNode
  onClick?: () => void
  selected?: boolean
  badge?: ReactNode
  disabled?: boolean
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-pressed={selected}
      className={cn(
        'relative min-w-0 overflow-hidden rounded-md border border-line bg-canvas p-1.5 text-left transition-colors hover:border-mark disabled:opacity-50',
        selected && 'border-mark outline-2 outline-offset-1 outline-mark',
      )}
    >
      <div className="overflow-hidden rounded-[3px] bg-panel" style={{ height: imageHeight }}>
        {image && <DisplayImage original={image} displayUrl={displayUrl} variant={480} alt="" loading="lazy" draggable={false} className="block size-full object-cover" style={{ objectPosition: imagePosition }} />}
      </div>
      {badge && <span className="absolute left-3 top-3">{badge}</span>}
      <strong className="mt-0.5 block truncate pl-0.5 text-xs font-bold">{title}</strong>
      {meta && <small className="block truncate pl-0.5 text-[11px] text-mute">{meta}</small>}
    </button>
  )
}

/** Single-column prompt option. */
export function PromptOption({ title, body, onClick, actions }: { title: ReactNode; body?: ReactNode; onClick?: () => void; actions?: ReactNode }) {
  return (
    <div className="group relative grid gap-[3px] rounded-md border border-line bg-canvas p-[9px] transition-colors hover:border-mark">
      <button type="button" onClick={onClick} className="absolute inset-0 rounded-md" aria-label={typeof title === 'string' ? `插入 ${title}` : '插入'} />
      <strong className="pointer-events-none relative pr-14 text-[13px] font-bold">{title}</strong>
      {body && <span className="pointer-events-none relative line-clamp-2 text-xs text-mute">{body}</span>}
      {actions && <div className="absolute right-2 top-2 z-[1] flex gap-1 opacity-0 transition-opacity group-hover:opacity-100">{actions}</div>}
    </div>
  )
}

/** Compact asset rows in two columns with a 48 px preview, name and description. */
export function PickerRow({ image, imagePosition = 'center 30%', title, meta, onClick, selected, badge, disabled }: {
  image?: string | null
  imagePosition?: string
  title: ReactNode
  meta?: ReactNode
  onClick?: () => void
  selected?: boolean
  badge?: ReactNode
  disabled?: boolean
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-pressed={selected}
      className={cn(
        'relative grid min-w-0 grid-cols-[48px_minmax(0,1fr)] grid-rows-[auto_auto] content-center gap-x-[7px] rounded-md border border-field-line bg-field px-2 py-1.5 text-left transition-colors hover:border-mark disabled:opacity-50',
        selected && 'border-mark outline-2 outline-offset-1 outline-mark',
      )}
    >
      <span className="row-span-2 size-12 overflow-hidden rounded-[3px] bg-panel">
        {image && <img src={imageSrc(image, 128)} alt="" loading="lazy" draggable={false} className="block size-full object-cover" style={{ objectPosition: imagePosition }} />}
      </span>
      <strong className="self-end truncate text-xs font-bold">{title}</strong>
      {meta && <small className="self-start truncate text-[11px] text-mute">{meta}</small>}
      {badge && <span className="absolute right-1.5 top-1.5">{badge}</span>}
    </button>
  )
}
