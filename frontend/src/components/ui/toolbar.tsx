import * as React from 'react'
import { Slot } from '@radix-ui/react-slot'
import { cn } from '@/lib/utils'

/**
 * 浮动工具条（设计稿 .dock）：纸面 + 1px 细线、6px 圆角、4px 内边距，按钮之间 2px。
 * 按钮 32px；选中项是面板色底 + 深橄榄图标。常用操作带 12px 文字，其余只放图标并给 aria-label。
 */
export function Toolbar({ className, vertical, ...rest }: React.HTMLAttributes<HTMLDivElement> & { vertical?: boolean }) {
  return (
    <div
      role="toolbar"
      aria-orientation={vertical ? 'vertical' : 'horizontal'}
      className={cn(
        'flex gap-0.5 rounded-lg border border-line bg-sheet p-1 text-editor-text',
        'shadow-[0_1px_2px_rgb(16_20_12/0.05)]',
        vertical ? 'flex-col items-stretch' : 'items-center',
        className,
      )}
      {...rest}
    />
  )
}

type ButtonProps = React.ButtonHTMLAttributes<HTMLButtonElement> & {
  /** 无障碍名称 + 悬停提示；showLabel 时也是可见文字 */
  label: string
  showLabel?: boolean
  active?: boolean
  danger?: boolean
  asChild?: boolean
  /** 文字后面的补充（例如等宽的预计费用） */
  suffix?: React.ReactNode
}

export const ToolbarButton = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ label, showLabel, active, danger, asChild, suffix, className, children, title, ...rest }, ref) => {
    const Comp = asChild ? Slot : 'button'
    return (
      <Comp
        ref={ref}
        type={asChild ? undefined : 'button'}
        aria-label={label}
        aria-pressed={active || undefined}
        title={title ?? label}
        className={cn(
          'flex h-8 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-md text-xs font-[650] transition-colors',
          'text-editor-text hover:bg-panel disabled:pointer-events-none disabled:opacity-35 data-[state=open]:bg-panel',
          '[&_svg]:size-[15px] [&_svg]:shrink-0',
          showLabel ? 'px-2' : 'w-8',
          active && 'bg-panel text-mark',
          danger && 'hover:text-hot',
          className,
        )}
        {...rest}
      >
        {asChild ? children : <>{children}{showLabel && <span>{label}</span>}{suffix}</>}
      </Comp>
    )
  },
)
ToolbarButton.displayName = 'ToolbarButton'

export function ToolbarSeparator({ vertical }: { vertical?: boolean }) {
  return <div aria-hidden className={vertical ? 'mx-auto my-1 h-px w-5 bg-line' : 'mx-[3px] h-5 w-px shrink-0 bg-line'} />
}

export function ToolbarText({ className, ...rest }: React.HTMLAttributes<HTMLSpanElement>) {
  return <span className={cn('flex h-8 shrink-0 items-center gap-1.5 px-1.5 text-[11px] text-mute [&_svg]:size-3.5', className)} {...rest} />
}
