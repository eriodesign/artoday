import { cn } from '@/lib/utils'

/**
 * Segmented controls for sorting, panel tabs, canvas modes and creation modes. Highlight the selected
 * card on a panel surface. bare omits the frame. Use an underline for page navigation.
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
