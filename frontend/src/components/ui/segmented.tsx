import { cn } from '@/lib/utils'

/**
 * 分段选择（设计稿 .tabs）：面板色的槽 + 细线，选中项是纸面小卡。
 * 页面里的筛选（最近更新 / 名称排序）、对话 / 属性、作品 / 流程、创作方式都用它；页面导航用顶栏的下划线。
 * `bare` = 没有外框（输入框里的「智能体 / 图像 / 视频」，设计稿 .mode-switch）。
 */
export function Segmented<T extends string>({
  value, options, onChange, size = 'md', bare, className, ...rest
}: {
  value: T | null
  options: ReadonlyArray<{ value: T; label: React.ReactNode; icon?: React.ReactNode; title?: string; disabled?: boolean }>
  onChange: (v: T) => void
  size?: 'sm' | 'md'
  bare?: boolean
  className?: string
  'aria-label': string
}) {
  return (
    <div
      role="radiogroup"
      aria-label={rest['aria-label']}
      className={cn(
        'inline-flex max-w-full shrink-0 flex-wrap items-center rounded-full bg-panel',
        bare ? 'gap-0 p-0.5' : 'gap-[3px] border border-line p-[3px]',
        className,
      )}
    >
      {options.map((o) => {
        const on = o.value === value
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={on}
            aria-pressed={on}
            title={o.title}
            disabled={o.disabled}
            onClick={() => onChange(o.value)}
            className={cn(
              'flex items-center gap-1.5 whitespace-nowrap rounded-full border border-transparent text-mute transition-colors hover:text-editor-text disabled:opacity-45 [&_svg]:size-3.5',
              size === 'sm' ? 'min-w-[39px] justify-center px-2 py-1 text-xs' : 'px-[9px] py-1 text-xs',
              on && 'shadow-[0_1px_5px_#0001] bg-sheet font-semibold text-editor-text',
            )}
          >
            {o.icon}{o.label}
          </button>
        )
      })}
    </div>
  )
}
