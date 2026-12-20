import { AnimatedEmpty } from '@/components/AnimatedEmpty'
import { imageSrc } from '@/lib/imageUrl'
import type { ReactNode } from 'react'
import { ArrowRight } from 'lucide-react'
import { cn } from '@/lib/utils'

/**
 * 作品卡（设计稿 .itemcard）：上面一张照片（默认 174px 高），下面标题 + 箭头、一行 12px 说明。
 * 项目、应用、素材、模特都用它；`imageHeight` 跟着页面改（素材分组里是 139px）。
 */
export function ItemCard({
  image, imageAlt = '', imagePosition = '50% 30%', imageHeight = 174, media, title, meta, onClick, href, actions, className, selected, ...rest
}: {
  image?: string | null
  imageAlt?: string
  imagePosition?: string
  imageHeight?: number
  /** 自定义媒体区（视频、示意图、空状态），代替 image */
  media?: ReactNode
  title: ReactNode
  meta?: ReactNode
  onClick?: () => void
  href?: string
  /** 浮在照片右上角的操作（悬停出现） */
  actions?: ReactNode
  className?: string
  selected?: boolean
  'data-testid'?: string
}) {
  const body = (
    <>
      <div className="relative overflow-hidden bg-panel" style={{ height: imageHeight }}>
        {media ?? (image
          ? <img src={imageSrc(image, 480)} alt={imageAlt} loading="lazy" className="block size-full object-cover" style={{ objectPosition: imagePosition }} draggable={false} />
          : null)}
        {actions && <div className="absolute right-2 top-2 z-[2] flex gap-1 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100">{actions}</div>}
      </div>
      <div className="px-3 py-2.5">
        <div className="flex items-center justify-between gap-2">
          <h3 className="min-w-0 truncate text-[15px] font-bold leading-[1.5]">{title}</h3>
          <ArrowRight className="size-[14px] shrink-0 text-editor-text" aria-hidden />
        </div>
        {meta && <p className="mb-px mt-1 truncate text-xs text-mute">{meta}</p>}
      </div>
    </>
  )
  const cls = cn(
    'group relative block min-w-0 overflow-hidden rounded-xl border border-line bg-sheet text-left text-editor-text transition-colors hover:border-mark',
    selected && 'outline-2 outline-offset-2 outline-mark',
    className,
  )
  if (href) return <a href={href} className={cls} onClick={onClick} data-testid={rest['data-testid']}>{body}</a>
  if (onClick) {
    return (
      <div
        role="button"
        tabIndex={0}
        className={cn(cls, 'cursor-pointer')}
        onClick={onClick}
        onKeyDown={(e) => { if ((e.key === 'Enter' || e.key === ' ') && e.target === e.currentTarget) { e.preventDefault(); onClick() } }}
        data-testid={rest['data-testid']}
      >
        {body}
      </div>
    )
  }
  return <article className={cls} data-testid={rest['data-testid']}>{body}</article>
}

/** 四列卡片网格（设计稿 .cards）：12px 间距；窄屏两列 / 一列 */
export function CardGrid({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn('grid grid-cols-1 gap-3 min-[480px]:grid-cols-2 lg:grid-cols-4', className)}>{children}</div>
}

/**
 * 焦点位（设计稿 .spot）：面板色底，左边大标题 + 说明 + 深色按钮，右边三张照片（190px 高）。
 * 应用页放主推应用，模特库放最近的模特。
 */
export function Spot({ title, desc, action, images, imagePosition = 'center 30%', className }: {
  title: ReactNode
  desc?: ReactNode
  action?: ReactNode
  images: Array<{ src: string; alt?: string }>
  imagePosition?: string
  className?: string
}) {
  return (
    <section className={cn('mb-[15px] grid min-h-[195px] overflow-hidden rounded-xl border border-line bg-panel md:grid-cols-[1fr_1.25fr]', className)}>
      <div className="self-center p-[22px]">
        <h2 className="text-[29px] font-bold leading-[1.2] tracking-[-0.055em]">{title}</h2>
        {desc && <p className="mb-[13px] mt-[5px] text-[13px] text-mute">{desc}</p>}
        {action}
      </div>
      <div className="grid grid-cols-3 gap-1 p-[5px]">
        {images.slice(0, 3).map((im, i) => (
          <img key={i} src={imageSrc(im.src, 480)} alt={im.alt ?? ''} loading="lazy" draggable={false} className="block h-[150px] w-full rounded-[3px] object-cover sm:h-[190px]" style={{ objectPosition: imagePosition }} />
        ))}
      </div>
    </section>
  )
}

/** 分组架（设计稿 .shelf）：面板色底的一组卡片，标题在左上、标签在右上 */
export function Shelf({ title, tag, children, className, ...rest }: { title: ReactNode; tag?: ReactNode; children: ReactNode; className?: string; 'data-testid'?: string }) {
  return (
    <section className={cn('mb-3.5 rounded-xl border border-line bg-panel p-3', className)} data-testid={rest['data-testid']}>
      <div className="mb-2.5 flex items-center justify-between gap-[9px]">
        <h2 className="min-w-0 truncate text-[21px] font-bold leading-[1.2] tracking-[-0.045em]">{title}</h2>
        {tag}
      </div>
      {children}
    </section>
  )
}

/** 空状态：一块虚线框，一句话 + 一个操作 */
export function EmptyBlock({ title, desc, action, className }: { title: ReactNode; desc?: ReactNode; action?: ReactNode; className?: string }) {
  return (
    <div className={cn('flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-line bg-sheet px-6 py-14 text-center', className)}>
      <AnimatedEmpty />
      <div className="text-[15px] font-bold">{title}</div>
      {desc && <p className="max-w-[420px] text-[13px] text-mute">{desc}</p>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  )
}
