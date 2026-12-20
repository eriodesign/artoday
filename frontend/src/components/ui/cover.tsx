import { useGenerationImage } from './useGenerationImage'
import { GenerationLoading } from '@/components/ui/GenerationLoading'
import { AnimatedEmpty } from '@/components/AnimatedEmpty'
import { displayWidth, imageSrc } from '@/lib/imageUrl'
import { Fragment, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { ChevronRight, House } from 'lucide-react'
import { cn } from '@/lib/utils'

/**
 * Detail and form pages share a wrapper, breadcrumbs, header and two-column grid of paper panels with an
 * 8 px radius.
 */

/** Container up to 1530 px wide with 26/54/42 px padding, reduced to 22/16 px on small screens. */
export function CoverWrap({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn('mx-auto max-w-[1460px] px-4 pb-11 pt-[34px] sm:px-[26px] xl:px-11', className)}>{children}</div>
}

/**
 * Breadcrumbs start with a home icon and bold the final item. Entries without a destination are plain
 * text.
 */
export function Crumb({ items, className }: { items: Array<{ label: ReactNode; to?: string }>; className?: string }) {
  return (
    <nav aria-label="面包屑" className={cn('mb-[11px] flex flex-wrap items-center gap-[7px] text-xs text-mute', className)}>
      <House className="size-[13px] shrink-0" aria-hidden />
      {items.map((it, i) => {
        const last = i === items.length - 1
        return (
          <Fragment key={i}>
            {i > 0 && <ChevronRight className="size-3 shrink-0" aria-hidden />}
            {last ? <b className="font-[650] text-editor-text">{it.label}</b>
              : it.to ? <Link to={it.to} className="hover:underline">{it.label}</Link>
              : <span>{it.label}</span>}
          </Fragment>
        )
      })}
    </nav>
  )
}

/** Align actions to the bottom of the 39 px title with a 13 px description. */
export function CoverHead({ title, desc, actions, className }: { title: ReactNode; desc?: ReactNode; actions?: ReactNode; className?: string }) {
  return (
    <div className={cn('mb-[17px] flex flex-wrap items-end justify-between gap-[14px]', className)}>
      <div className="min-w-0">
        <h1 className="text-[28px] font-semibold leading-[1.35] tracking-[-1px]">{title}</h1>
        {desc && <p className="mt-[7px] text-[13px] text-mute">{desc}</p>}
      </div>
      {actions && <div className="flex flex-wrap gap-1.5">{actions}</div>}
    </div>
  )
}

/**
 * Use 1.5fr and 1fr columns with a 328 px sidebar minimum. Narrow and wide sidebars use 365 and 428 px.
 * Collapse below 950 px.
 */
export function AppGrid({ variant = 'default', children, className }: { variant?: 'default' | 'narrow' | 'wide'; children: ReactNode; className?: string }) {
  return (
    <div
      className={cn(
        'grid grid-cols-1 items-start gap-[15px]',
        variant === 'narrow' ? 'min-[59.375rem]:grid-cols-[minmax(0,1fr)_365px]'
          : variant === 'wide' ? 'min-[59.375rem]:grid-cols-[minmax(0,1fr)_428px]'
          : 'min-[59.375rem]:grid-cols-[minmax(0,1.5fr)_minmax(328px,1fr)]',
        className,
      )}
    >
      {children}
    </div>
  )
}

/** Stack panels in a column with 10 px gaps. */
export function PanelStack({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn('flex min-w-0 flex-col gap-2.5', className)}>{children}</div>
}

/** Panel with a paper background, thin border, 8 px radius and optional 14 px padding. */
export function CoverPanel({ pad, children, className, ...rest }: { pad?: boolean; children: ReactNode; className?: string; 'data-name'?: string }) {
  return (
    <section className={cn('min-w-0 overflow-hidden rounded-[15px] border border-line bg-sheet', pad && 'p-[14px]', className)} data-name={rest['data-name']}>
      {children}
    </section>
  )
}

/** Panel header with a 16 px title, actions on the right and a divider below. */
export function PanelHead({ title, right, className }: { title: ReactNode; right?: ReactNode; className?: string }) {
  return (
    <div className={cn('flex min-h-[47px] items-center justify-between gap-[7px] border-b border-line px-[13px] py-[11px]', className)}>
      <h2 className="min-w-0 truncate text-base font-bold tracking-[-0.035em]">{title}</h2>
      {right && <div className="flex shrink-0 items-center gap-1.5">{right}</div>}
    </div>
  )
}

/** Title inside a padded panel. */
export function PanelTitle({ children, right, className }: { children: ReactNode; right?: ReactNode; className?: string }) {
  return (
    <div className={cn('mb-[7px] flex items-center justify-between gap-2', className)}>
      <h2 className="text-base font-bold tracking-[-0.035em]">{children}</h2>
      {right}
    </div>
  )
}

/** Key-value table with an 81 px label column and 13 px text. */
export function KV({ rows, className }: { rows: Array<[ReactNode, ReactNode]>; className?: string }) {
  return (
    <dl className={cn('my-3 grid grid-cols-[81px_1fr] gap-x-2 gap-y-[7px] text-[13px]', className)}>
      {rows.map(([k, v], i) => (
        <Fragment key={i}>
          <dt className="text-mute">{k}</dt>
          <dd className="m-0 min-w-0">{v}</dd>
        </Fragment>
      ))}
    </dl>
  )
}

/** Horizontal action group. */
export function CoverActions({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn('mt-3 flex flex-wrap gap-1.5', className)}>{children}</div>
}

/** Workflow step chip with a monospaced number and name. */
export function StepChips({ steps, className, onStep }: { steps: ReactNode[]; className?: string; onStep?: (i: number) => void }) {
  return (
    <div className={cn('flex flex-wrap gap-[5px]', className)}>
      {steps.map((s, i) => {
        const body = <><i className="font-mono text-[10px] not-italic text-mute">{String(i + 1).padStart(2, '0')}</i>{s}</>
        const cls = 'inline-flex items-center gap-1 rounded-[3px] border border-line bg-field px-1.5 py-1 text-[11px]'
        return onStep
          ? <button key={i} type="button" className={cn(cls, 'hover:border-mark')} onClick={() => onStep(i)}>{body}</button>
          : <span key={i} className={cls}>{body}</span>
      })}
    </div>
  )
}

/** Form section with a 13 px title, right-aligned hint and a divider between sections. */
export function FormBlock({ title, right, children, className, ...rest }: { title?: ReactNode; right?: ReactNode; children: ReactNode; className?: string; 'data-name'?: string }) {
  return (
    <section className={cn('grid gap-2 border-b border-line px-[13px] py-3 last:border-b-0', className)} data-name={rest['data-name']}>
      {(title || right) && (
        <div className="flex items-center justify-between gap-[9px]">
          {title && <h3 className="text-[13px] font-[680]">{title}</h3>}
          {right && <span className="text-xs text-mute">{right}</span>}
        </div>
      )}
      {children}
    </section>
  )
}

/** Field label above the input in 12 px type at weight 610. */
export function FieldLabel({ label, hint, children, className, full, grouped }: { grouped?: boolean; label: ReactNode; hint?: ReactNode; children: ReactNode; className?: string; full?: boolean }) {
  const Wrapper = grouped ? 'div' : 'label'
  return (
    <Wrapper className={cn('grid min-w-0 gap-1 text-xs font-[610]', full && 'col-span-full', className)}>
      <span className="flex min-w-0 items-center justify-between gap-1.5">
        <span className="min-w-0">{label}</span>
        {hint && <span className="shrink-0 whitespace-nowrap font-normal text-mute">{hint}</span>}
      </span>
      {children}
    </Wrapper>
  )
}

/** Accept dropped, pasted and keyboard-selected files. */
export function UploadZone({ thumbs, title, desc, actions, className, onDrop, dragging, onBrowse, ...rest }: {
  thumbs?: ReactNode
  title: ReactNode
  desc?: ReactNode
  actions?: ReactNode
  className?: string
  onDrop?: (files: FileList) => void
  onBrowse?: () => void
  dragging?: boolean
  onDragOver?: (e: React.DragEvent) => void
  onDragLeave?: (e: React.DragEvent) => void
}) {
  return (
    <div
      className={cn(
        'flex min-h-[136px] flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-field-line bg-field px-3 py-4 transition-colors focus-within:border-mark',
        onBrowse && 'cursor-pointer hover:border-mark',
        dragging && 'border-mark bg-lime/10',
        className,
      )}
      tabIndex={onBrowse ? 0 : undefined}
      onClick={(e) => { if (!(e.target as HTMLElement).closest('button, a, input, [data-slot-item]')) onBrowse?.() }}
      onKeyDown={(e) => {
        if (onBrowse && e.target === e.currentTarget && ['Enter', ' '].includes(e.key)) { e.preventDefault(); onBrowse() }
      }}
      onPaste={(e) => {
        if (onBrowse && onDrop && e.clipboardData.files.length) { e.preventDefault(); e.stopPropagation(); onDrop(e.clipboardData.files) }
      }}
      onDragOver={(e) => { if (onDrop) { e.preventDefault(); rest.onDragOver?.(e) } }}
      onDragLeave={rest.onDragLeave}
      onDrop={(e) => { if (onDrop && e.dataTransfer.files.length) { e.preventDefault(); onDrop(e.dataTransfer.files) } }}
    >
      <div className="flex w-full min-w-0 flex-col items-center gap-2 text-center">
        {thumbs}
        <div className="min-w-0">
          <b className="block truncate text-[13px] font-[650]">{title}</b>
          {desc && <p className="mt-[3px] text-xs text-mute">{desc}</p>}
        </div>
      </div>
      {actions && <div className="flex flex-wrap items-center justify-center gap-2">{actions}</div>}
    </div>
  )
}

/** Outlined thumbnail with a 4 px radius and a default size of 46 px. */
export function Thumb({ src, size = 46, className, alt = '' }: { src: string; size?: number; className?: string; alt?: string }) {
  return (
    <img src={imageSrc(src, displayWidth(size))} alt={alt} draggable={false} loading="lazy" className={cn('shrink-0 rounded-sm border border-line object-cover object-[50%_28%]', className)} style={{ width: size, height: size }} />
  )
}

/** Three-column field group. */
export function SwitchFields({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn('grid grid-cols-1 items-end gap-[7px] sm:grid-cols-2 lg:grid-cols-3', className)}>{children}</div>
}

/** Collapsible group with a top border and bold summary. */
export function FormCollapse({ summary, children, defaultOpen, className }: { summary: ReactNode; children: ReactNode; defaultOpen?: boolean; className?: string }) {
  return (
    <details className={cn('group border-t border-line py-2 text-xs last:pb-0', className)} open={defaultOpen}>
      <summary className="flex cursor-pointer list-none items-center gap-1.5 font-[670] [&::-webkit-details-marker]:hidden">
        <span className="inline-block text-[9px] transition-transform group-open:rotate-90" aria-hidden>▶</span>{summary}
      </summary>
      <div className="mt-2">{children}</div>
    </details>
  )
}

/** Submission bar with an estimate on the left and actions on the right. */
export function SubmitBar({ title, caption, children, className }: { title?: ReactNode; caption?: ReactNode; children?: ReactNode; className?: string }) {
  return (
    <div className={cn('flex flex-wrap items-center justify-between gap-[7px] bg-recess px-[13px] py-2.5', className)}>
      <div className="min-w-0">
        {title && <b className="block text-[15px] font-bold tracking-[-0.02em]">{title}</b>}
        {caption && <div className="mt-1.5 text-xs text-mute">{caption}</div>}
      </div>
      <div className="flex flex-wrap items-center gap-[9px]">{children}</div>
    </div>
  )
}

/** History rows are 30 px high with thin dividers. */
export function HistoryRow({ icon, label, meta, end, onClick, className }: { icon?: ReactNode; label: ReactNode; meta?: ReactNode; end?: ReactNode; onClick?: () => void; className?: string }) {
  const body = (
    <>
      {icon && <span className="flex shrink-0 text-mute [&_svg]:size-[14px]">{icon}</span>}
      <b className="min-w-0 truncate font-[650]">{label}</b>
      {meta && <span className="min-w-0 truncate text-mute">{meta}</span>}
      {end && <span className="ml-auto shrink-0">{end}</span>}
    </>
  )
  const cls = cn('flex min-h-[30px] w-full items-center gap-2 border-b border-line py-1 text-left text-xs last:border-b-0', className)
  return onClick ? <button type="button" className={cn(cls, 'hover:text-mark')} onClick={onClick}>{body}</button> : <div className={cls}>{body}</div>
}

export function HistoryList({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn('grid gap-1', className)}>{children}</div>
}

/** Asset cells start at 105 px with a 76 px preview, name and description. */
export function AssetSquares({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn('grid max-w-[1030px] grid-cols-[repeat(auto-fill,minmax(105px,1fr))] gap-[9px]', className)}>{children}</div>
}

export function AssetCell({ src, generating, columns, title, meta, onClick, selected, actions, badge, className }: {
  src?: string | null
  columns?: number
  generating?: boolean
  title: ReactNode
  meta?: ReactNode
  onClick?: () => void
  selected?: boolean
  actions?: ReactNode
  badge?: ReactNode
  className?: string
}) {
  const preview = src && imageSrc(src, columns ? 256 : displayWidth(160))
  const candidates = columns && src && preview && src !== preview
    ? ([128, 256, 480] as const).map((w) => imageSrc(src, w) + ' ' + w + 'w').join(', ')
    : undefined
  const body = (
    <>
      <span className="relative mb-1.5 block aspect-square w-full overflow-hidden rounded-[3px] bg-panel">
        {generating && !preview && <GenerationLoading compact />}
        {preview && <img src={preview} srcSet={candidates}
          sizes={candidates ? '(max-width: 700px) 45vw, (max-width: 1050px) 29vw, ' + (columns === 6 ? '14vw' : '21vw') : undefined}
          alt="" loading="lazy" decoding="async"  draggable={false} className="block size-full object-cover object-[50%_30%]" />}
        {badge && <span className="absolute left-1 top-1">{badge}</span>}
      </span>
      <strong className="block max-w-full truncate text-xs font-bold">{title}</strong>
      {meta && <span className="block max-w-full truncate text-[10px] text-mute">{meta}</span>}
    </>
  )
  const cls = cn(
    'group relative flex min-w-0 flex-col items-start rounded-md border border-field-line bg-field p-[7px] text-left transition-colors',
    onClick && 'hover:border-mark',
    selected && 'border-mark outline-2 outline-offset-1 outline-mark',
    className,
  )
  return (
    <div className={cls}>
      {onClick ? <button type="button" onClick={onClick} className="absolute inset-0 rounded-md" aria-label={typeof title === 'string' ? title : undefined} aria-pressed={selected} /> : null}
      <span className="pointer-events-none contents">{body}</span>
      {actions && <span className="absolute right-1.5 top-1.5 z-[1] opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100">{actions}</span>}
    </div>
  )
}

/** Four columns of square outputs with titles and status below. */
export function ResultGrid({ children, className, cols = 4 }: { children: ReactNode; className?: string; cols?: number }) {
  return <div className={cn('grid grid-cols-2 gap-2 p-2.5 md:grid-cols-[repeat(var(--cols),minmax(0,1fr))]', className)} style={{ ['--cols' as string]: cols }}>{children}</div>
}

export function ResultItem({ src, featured, generating, videoSrc, onVideoPlay, state, title, end, onClick, className, children }: {
  featured?: boolean
  generating?: boolean
  videoSrc?: string
  onVideoPlay?: (video: HTMLVideoElement) => void
  src?: string | null
  /** Placeholder for generating, queued or failed outputs. */
  state?: ReactNode
  title: ReactNode
  end?: ReactNode
  onClick?: () => void
  className?: string
  children?: ReactNode
}) {
  const result = useGenerationImage(src || undefined, !!generating)
  return (
    <div className={cn('min-w-0 overflow-hidden rounded-md border border-line', className)}>
      {videoSrc ? (
        <video controls playsInline preload="metadata" src={videoSrc} poster={src ? imageSrc(src, 480) : undefined}
          aria-label={typeof title === 'string' ? title : '成品视频'}
          onPlay={(event) => {
            onClick?.()
            onVideoPlay?.(event.currentTarget)
          }} onFocus={onClick} onClick={onClick}
          className="block aspect-video max-h-[65vh] w-full bg-black object-contain" />
      ) : src
        ? <button type="button" onClick={onClick} className={cn('relative block w-full', featured && 'cursor-zoom-in')}>
            <img src={imageSrc(src, featured ? 1280 : 480)} alt="" loading="lazy"
              onLoad={event => { if (result.reveal) void result.decode(event.currentTarget) }} onError={result.finish}
              className={featured ? 'block object-contain' : 'block aspect-square w-full object-cover object-[center_30%]'} />
            {result.reveal && <GenerationLoading className="generation-overlay" label="正在加载图片" transition={result.transition} />}
          </button>
        : generating ? <GenerationLoading className="output-loading aspect-square" />
        : <div className="output-loading grid aspect-square place-content-center justify-items-center gap-2 bg-recess text-xs text-mute [&_svg]:size-4">{state}</div>}
      <div className={featured ? 'sr-only' : 'flex items-center justify-between gap-0.5 p-1.5 text-xs'}>
        <span className="min-w-0 truncate font-[650]">{title}</span>
        {end}
      </div>
      {children}
    </div>
  )
}

/** Example comparison with the input on the left, an arrow and the output on the right. */
export function ExampleGrid({ inputs, outputs, inputLabel = '输入示例', outputLabel = '输出示例', className }: {
  inputs: ReactNode
  outputs: ReactNode
  inputLabel?: ReactNode
  outputLabel?: ReactNode
  className?: string
}) {
  return (
    <div className={cn('grid grid-cols-1 items-center gap-2 p-[13px] sm:grid-cols-[minmax(0,1fr)_26px_minmax(0,2.25fr)]', className)}>
      <div className="min-w-0">
        <h3 className="pb-1.5 text-xs font-[650] text-mute">{inputLabel}</h3>
        {inputs}
      </div>
      <div className="hidden place-content-center text-mute sm:grid" aria-hidden>
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round"><path d="M4 12h15m-6-6 6 6-6 6" /></svg>
      </div>
      <div className="min-w-0">
        <h3 className="pb-1.5 text-xs font-[650] text-mute">{outputLabel}</h3>
        {outputs}
      </div>
    </div>
  )
}

/**
 * Show square images with captions in cols columns. single fits a full image at 344 px high and long
 * shows the top 384 px.
 */
export function ExampleImages({ items, cols = 1, variant = 'grid', imgClassName, className }: {
  items: Array<{ src: string; caption?: ReactNode; position?: string }>
  cols?: number
  variant?: 'grid' | 'single' | 'long'
  imgClassName?: string
  className?: string
}) {
  return (
    <div className={cn('grid gap-[5px]', className)} style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}>
      {items.map((it, i) => (
        <figure key={i} className="m-0 min-w-0 overflow-hidden rounded-md border border-line bg-recess">
          <img
            src={imageSrc(it.src, 800)}
            alt=""
            loading="lazy"
            draggable={false}
            className={cn(
              'block w-full',
              variant === 'single' ? 'h-[344px] object-contain'
                : variant === 'long' ? 'h-[384px] object-cover object-top'
                : 'aspect-square h-auto object-cover',
              imgClassName,
            )}
            style={variant === 'grid' ? { objectPosition: it.position ?? '50% 26%' } : undefined}
          />
          <figcaption className="min-h-[23px] px-1.5 py-1 text-[11px] text-mute">{it.caption}</figcaption>
        </figure>
      ))}
    </div>
  )
}

/** Draw placeholders from output specifications when no real sample exists. */
export function Blueprint({ items, cols = 1, caption, className }: { items: Array<{ icon?: ReactNode; label: ReactNode }>; cols?: number; caption?: ReactNode; className?: string }) {
  return (
    <div className={className}>
      <div className="grid gap-2 rounded-md border border-line bg-recess p-2.5" style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}>
        {items.map((it, i) => (
          <i key={i} className="grid h-[150px] content-center justify-items-center gap-1.5 rounded-sm border border-line bg-[linear-gradient(145deg,rgb(var(--c-field)),rgb(var(--c-editor-surface-2)))] text-xs not-italic text-mute [&_svg]:size-4">
            {it.icon}<span>{it.label}</span>
          </i>
        ))}
      </div>
      {caption && <p className="mt-1.5 text-xs text-mute">{caption}</p>}
    </div>
  )
}

/** Use a dashed box and icon to describe a missing example input. */
export function EmptyMini({ icon, children, className }: { icon?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <div className={cn('grid aspect-[1.2] place-content-center justify-items-center gap-[5px] rounded-md border border-dashed border-line px-3 text-center text-xs text-mute', className)}>
      <AnimatedEmpty width={74} />{children}
    </div>
  )
}

/** A 12 px note with a recessed background and 2 px accent on the left. */
export function DocNote({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn('mt-2.5 border-l-2 border-focus bg-recess px-2.5 py-[9px] text-xs text-mute', className)}>{children}</div>
}

/** Code block. */
export function FauxCode({ children, className }: { children: ReactNode; className?: string }) {
  return <pre className={cn('m-0 overflow-x-auto whitespace-pre-wrap rounded-md border border-field-line bg-recess p-3 font-mono text-xs leading-[1.6] text-editor-text [overflow-wrap:anywhere]', className)}>{children}</pre>
}

/** Three columns of catalog links with 36 px previews, names and short descriptions. */
export function CatalogLinks({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn('grid grid-cols-1 gap-[7px] sm:grid-cols-2 min-[59.375rem]:grid-cols-3', className)}>{children}</div>
}

export function CatalogTile({ thumb, icon, title, meta, onClick, href, className, actions }: {
  thumb?: string | null
  icon?: ReactNode
  title: ReactNode
  meta?: ReactNode
  onClick?: () => void
  href?: string
  className?: string
  actions?: ReactNode
}) {
  const body = (
    <>
      {thumb
        ? <img src={imageSrc(thumb, 128)} alt="" loading="lazy" draggable={false} className="size-9 shrink-0 rounded-sm border border-line object-cover object-[50%_28%]" />
        : <span className="grid size-9 shrink-0 place-items-center rounded-sm border border-line bg-panel text-mark [&_svg]:size-[15px]">{icon}</span>}
      <span className="min-w-0 flex-1">
        <strong className="block truncate text-xs font-bold">{title}</strong>
        {meta && <small className="block truncate text-[10px] text-mute">{meta}</small>}
      </span>
      {actions}
    </>
  )
  const cls = cn('group flex min-w-0 items-center gap-[7px] rounded-md border border-field-line bg-field px-2 py-1.5 text-left transition-colors hover:border-mark', className)
  if (href) return <Link to={href} className={cls} onClick={onClick}>{body}</Link>
  return <button type="button" className={cls} onClick={onClick}>{body}</button>
}
