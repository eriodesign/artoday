import * as React from 'react'
import { Slot } from '@radix-ui/react-slot'
import { cn } from '@/lib/utils'

/**
 * Floating toolbar with 32 px buttons and 2 px gaps. Highlight selected actions in olive. Label common
 * actions and provide accessible names for icon buttons.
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
  /** Accessible name and tooltip, also visible when showLabel is enabled. */
  label: string
  showLabel?: boolean
  active?: boolean
  danger?: boolean
  asChild?: boolean
  /** Optional suffix such as a monospaced cost estimate. */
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
