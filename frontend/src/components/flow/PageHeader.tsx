import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { cn } from '@/lib/utils'

/**
 * 平台页面容器（设计稿 .workspace）：最宽 1530，左右 55px（手机 16px），上 30 下 48。
 */
export function Workspace({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn('mx-auto max-w-[1460px] px-4 pb-11 pt-[34px] sm:px-[26px] xl:px-11', className)}>{children}</div>
}

/**
 * 页头（设计稿 .workspace h1）：40px 粗体紧字距标题 + 一行 14px 说明，右边一个主操作。
 * crumbs 只在二级页面用（介绍页、运行页），写在标题上方。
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

/** 列表工具条（设计稿 .list-toolbar）：一条细线下，左边筛选、右边搜索 / 次要操作 */
export function ListToolbar({ left, right, className }: { left?: ReactNode; right?: ReactNode; className?: string }) {
  return (
    <div className={cn('mb-[13px] mt-[23px] flex flex-wrap items-center justify-between gap-[9px] border-t border-line pt-[13px]', className)}>
      <div className="flex min-w-0 flex-wrap items-center gap-[9px]">{left}</div>
      {right && <div className="flex flex-wrap items-center gap-[9px]">{right}</div>}
    </div>
  )
}
