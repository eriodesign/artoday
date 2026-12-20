import { cn } from '@/lib/utils'

/** 开关（影棚）：小号胶囊，开 = 墨黑。label / description 放在右侧 */
export function Switch({ checked, onChange, label, description, disabled, className }: {
  checked: boolean
  onChange: (v: boolean) => void
  label?: React.ReactNode
  description?: React.ReactNode
  disabled?: boolean
  className?: string
}) {
  return (
    <label className={cn('flex cursor-pointer items-start gap-3', disabled && 'cursor-not-allowed opacity-50', className)}>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={cn('relative mt-0.5 h-[18px] w-8 shrink-0 rounded-full transition-colors', checked ? 'bg-mark' : 'bg-line')}
      >
        <span className={cn('absolute left-0.5 top-0.5 size-3.5 rounded-full bg-sheet shadow-[0_1px_2px_rgb(0_0_0/0.2)] transition-transform', checked && 'translate-x-3.5')} />
      </button>
      {(label || description) && (
        <span className="min-w-0">
          {label && <span className="block text-[13px] font-[650] leading-5">{label}</span>}
          {description && <span className="block text-xs leading-5 text-editor-muted">{description}</span>}
        </span>
      )}
    </label>
  )
}

/** 勾选框：原生 checkbox（样式在 global.css）+ 文字 */
export function Check({ checked, onChange, label, description, className }: {
  checked: boolean
  onChange: (v: boolean) => void
  label: React.ReactNode
  description?: React.ReactNode
  className?: string
}) {
  return (
    <label className={cn('flex cursor-pointer items-start gap-2.5', className)}>
      <input type="checkbox" className="mt-[3px]" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span className="min-w-0">
        <span className="block text-[13px] leading-5">{label}</span>
        {description && <span className="block text-xs leading-5 text-editor-muted">{description}</span>}
      </span>
    </label>
  )
}
