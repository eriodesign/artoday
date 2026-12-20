import { Link } from 'react-router-dom'
import { APP_NAME } from '@/lib/brand'
import { cn } from '@/lib/utils'

/** 品牌标（设计稿 .brandmark）：28px 青柠方块里的 A 形标 */
export function BrandMark({ size = 28, className }: { size?: number; className?: string }) {
  return (
    <span
      className={cn('grid shrink-0 place-items-center rounded-sm bg-lime text-lime-ink', className)}
      style={{ width: size, height: size }}
    >
      <svg width={Math.round(size * 0.68)} height={Math.round(size * 0.68)} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
        <path d="M1 20 9.7 3h6.2L7.2 20zm10.5-5.1L15 8l7.7 12h-7.1z" />
        <circle cx="21" cy="4" r="2" />
      </svg>
    </span>
  )
}

/** 字标（设计稿 .brand）：标 + 26px / 730 字重、-0.075em 字距的 Artoday */
export function Brand({ to = '/', size = 'md', className }: { to?: string | null; size?: 'md' | 'sm'; className?: string }) {
  const body = (
    <>
      <BrandMark size={size === 'sm' ? 24 : 28} />
      <span className={cn('font-[730] leading-none tracking-[-0.075em]', size === 'sm' ? 'text-[22px]' : 'text-[26px]')}>{APP_NAME}</span>
    </>
  )
  const cls = cn('inline-flex shrink-0 items-center gap-[9px] text-editor-text', className)
  return to ? <Link to={to} className={cls} aria-label={`${APP_NAME} 首页`}>{body}</Link> : <span className={cls}>{body}</span>
}

/** 智能体标（设计稿 .agent-mark）：深色方块里的青柠四芒星 */
export function AgentMark({ className }: { className?: string }) {
  return (
    <span className={cn('grid size-6 shrink-0 place-items-center rounded-sm bg-onyx text-lime', className)}>
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinejoin="round" aria-hidden="true">
        <path d="m12 3 2.4 6.5L21 12l-6.6 2.5L12 21l-2.4-6.5L3 12l6.6-2.5z" />
      </svg>
    </span>
  )
}
