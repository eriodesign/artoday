import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { cn } from '@/lib/utils'

/**
 * Workspace container up to 1530 px wide with 55 px side gutters (16 px on mobile) and 30 px top and 48
 * px bottom spacing.
 */
export function Workspace({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn('mx-auto max-w-[1460px] px-4 pb-11 pt-[34px] sm:px-[26px] xl:px-11', className)}>{children}</div>
}

/**
 * Page header with a bold 40 px title, 14 px subtitle and a primary action on the right. Secondary pages
 * can add breadcrumbs above the title.
 */
export function PageHeader({ crumbs, eyebrow, title, desc, actions, children }: {
  crumbs?: Array<{ label: string; to?: string }>
  eyebrow?: ReactNode
  title: ReactNode
  desc?: ReactNode
  actions?: ReactNode
  children?: ReactNode
}) {
  return (
    <div>
      {crumbs && (
        <div className="mb-3 flex flex-wrap items-center gap-1.5 text-xs text-mute">
          {crumbs.map((c, i) => (
            <span key={i} className="flex items-center gap-1.5">
              {i > 0 && <span className="text-faint">/</span>}
              {c.to ? <Link to={c.to} className="hover:text-editor-text">{c.label}</Link> : <span>{c.label}</span>}
            </span>
          ))}
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-4">
        <div className="min-w-0 flex-1">
          {eyebrow && <div className="mb-2 flex items-center gap-2 text-xs text-mute">{eyebrow}</div>}
          <h1 className="mb-1.5 text-[28px] font-semibold leading-[1.35] tracking-[-1px]">{title}</h1>
          {desc && <p className="max-w-[680px] text-sm text-mute">{desc}</p>}
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </div>
      {children}
    </div>
  )
}

/** List toolbar below a divider with filters on the left and search or secondary actions on the right. */
export function ListToolbar({ left, right, className }: { left?: ReactNode; right?: ReactNode; className?: string }) {
  return (
    <div className={cn('mb-[13px] mt-[23px] flex flex-wrap items-center justify-between gap-[9px] border-t border-line pt-[13px]', className)}>
      <div className="flex min-w-0 flex-wrap items-center gap-[9px]">{left}</div>
      {right && <div className="flex flex-wrap items-center gap-[9px]">{right}</div>}
    </div>
  )
}
