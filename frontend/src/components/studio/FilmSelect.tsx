import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from '@/components/ui/select'
import { cn } from '@/lib/utils'

type Option = [key: string, name: string, disabled?: boolean]
type Props = {
  id?: string
  label: string
  value: string
  options: Option[]
  groups?: { label: string; options: Option[] }[]
  onChange: (value: string) => void
  disabled?: boolean
  className?: string
}

// Radix reserves the empty string for clearing. Prefix every value so a real
// asset ID cannot collide with the automatic / unassigned option.
function option([id, name, disabled]: Option) {
  return <SelectItem key={id} value={'v:' + id} disabled={disabled} className="break-words [overflow-wrap:anywhere]">{name}</SelectItem>
}

export function FilmSelect({ id, label, value, options, groups, onChange, disabled, className }: Props) {
  const selected = options.find(([key]) => key === value) ?? groups?.flatMap(g => g.options).find(([key]) => key === value)
  return <Select value={'v:' + value} onValueChange={key => onChange(key.slice(2))} disabled={disabled}>
    <SelectTrigger id={id} aria-label={label} title={selected?.[1] ?? label}
      className={cn('min-w-0 text-left [&>span]:block [&>span]:min-w-0 [&>span]:truncate [&>svg]:shrink-0', className)}>
      <SelectValue>{selected?.[1] || label}</SelectValue>
    </SelectTrigger>
    <SelectContent collisionPadding={10} sideOffset={4}
      className="pointer-events-auto z-[75] min-w-[max(8rem,var(--radix-select-trigger-width))] max-w-[min(26rem,calc(100vw-20px))] max-h-[min(22rem,var(--radix-select-content-available-height))] translate-y-0">
      {options.map(option)}
      {groups?.map(g => g.options.length > 0 && <SelectGroup key={g.label}>
        <SelectLabel>{g.label}</SelectLabel>
        {g.options.map(option)}
      </SelectGroup>)}
    </SelectContent>
  </Select>
}

export function InspectorSelect(props: Props) {
  return <div className="cut-field">
    <span className="cut-field-label">{props.label}</span>
    <FilmSelect className="cut-input" {...props} />
  </div>
}
