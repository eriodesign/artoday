import * as React from 'react'
import { cn } from '@/lib/utils'

/**
 * Outlined chip with a 4 px radius and 11 px type at weight 620. Use lime for live work, ochre for
 * failures, green for completion and a panel background for references.
 */
export function Chip({
  tone = 'default', className, children, ...rest
}: React.HTMLAttributes<HTMLSpanElement> & { tone?: 'default' | 'live' | 'fail' | 'ready' | 'panel' }) {
  return (
    <span
      className={cn(
        'inline-flex w-fit max-w-full shrink-0 items-center gap-[5px] whitespace-nowrap rounded-sm border px-[7px] py-[3px] text-[11px] font-[620] leading-[17px] [&_svg]:size-3',
        tone === 'live' ? 'border-transparent bg-lime text-[#263416]'
          : tone === 'fail' ? 'border-line text-hot'
          : tone === 'ready' ? 'border-line text-ready'
          : tone === 'panel' ? 'border-line bg-panel text-mute'
          : 'border-line text-mute',
        className,
      )}
      {...rest}
    >
      {children}
    </span>
  )
}
