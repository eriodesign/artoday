import { useId, useState } from 'react'
import { ChevronDown } from 'lucide-react'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { PropertyChoice, type ChoiceDisplay } from '@/components/ui/PropertyChoice'
import { compactRatioGrid } from '@/schemas/ratio'
import { cn } from '@/lib/utils'

type RatioProps = {
  label: string
  value: string
  options: readonly (string | { value: string; label: string; disabled?: boolean })[]
  display?: Extract<ChoiceDisplay, { widget: 'ratio-grid' }>
  onChange: (value: string) => void
}

export function RatioCards({ label, value, options, display = compactRatioGrid, onChange }: RatioProps) {
  return <PropertyChoice label={label} display={display} value={value} change={onChange}
    options={options.map(o => typeof o === 'string' ? { value: o, label: o } : o)} />
}

/** Reuse the same aspect ratio cards when a compact toolbar or per-image control expands. */
export function RatioPicker({ className, showLabel, ...props }: RatioProps & { className?: string; showLabel?: boolean }) {
  const valueId = useId()
  const [open, setOpen] = useState(false)
  const { label, value, options } = props
  const current = options.find(o => (typeof o === 'string' ? o : o.value) === value)
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button type="button" aria-label={label} aria-describedby={valueId} className={cn(
          'native nodrag inline-flex h-[34px] min-w-0 items-center justify-between gap-2 rounded-lg border border-line bg-sheet! px-2.5 text-[13px] text-editor-text hover:border-mark',
          className,
        )}>
          {showLabel && <span className="text-mute">{label}</span>}
          <span id={valueId} className="truncate">{typeof current === 'object' ? current.label : current || value || '选择比例'}</span>
          <ChevronDown className="size-3.5 shrink-0 text-mute" />
        </button>
      </PopoverTrigger>
      <PopoverContent collisionPadding={10} className="ratio-popover nodrag nopan nowheel z-[150] max-h-[var(--radix-popover-content-available-height)] max-w-[calc(100vw-20px)] overflow-y-auto p-3">
        <div className="mb-2 text-xs font-semibold">{label}</div>
        <RatioCards {...props} onChange={next => {
          props.onChange(next)
          setOpen(false)
        }} />
      </PopoverContent>
    </Popover>
  )
}
