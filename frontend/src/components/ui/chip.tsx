import * as React from 'react'
import { cn } from '@/lib/utils'

/**
 * 小标签（设计稿 .chip）：细线、4px 圆角、11px / 620。
 * live = 青柠底（执行中），fail = 赭色字（需处理），ready = 绿字（完成），panel = 面板底（引用、工具记录）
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
