import type { ReactNode } from 'react'

/** Section header below a divider with a 21 px title, description and actions on the right. */
export function SectionHead({ title, meta, children, className }: { title: ReactNode; meta?: ReactNode; children?: ReactNode; className?: string }) {
  return (
    <div className={`flex flex-wrap items-center gap-x-2.5 gap-y-2 border-t border-line pb-2.5 pt-4 ${className ?? ''}`}>
      <h2 className="text-[21px] font-bold leading-[1.2] tracking-[-0.045em]">{title}</h2>
      {meta && <span className="text-xs text-mute">{meta}</span>}
      {children && <div className="ml-auto flex flex-wrap items-center gap-1.5">{children}</div>}
    </div>
  )
}
