import { DraftInput, DraftTextarea } from '@/components/ui/DraftField'
import { ChevronDown, LockKeyhole } from 'lucide-react'
import { useId } from 'react'
import { PropertyChoice, PropertySwitch, type ChoiceDisplay } from '@/components/ui/PropertyChoice'

type Value = string | number | boolean
type Field = {
  name: string
  label: string
  type: 'text' | 'textarea' | 'toggle' | 'choice' | 'select' | 'tiles' | 'count' | 'ratio'
  value: Value
  options?: [string | number, string][]
  columns?: number
  primary?: string[]
  display?: ChoiceDisplay
  rows?: number
  placeholder?: string
  change: (next: Value) => void
}

export function SchemaField({ name, label, type, value, options = [], primary, display, columns = 2, rows, placeholder, change }: Field) {
  const group = useId()
  if (type === 'toggle') return <div data-field={name}>
    <PropertySwitch label={label} checked={!!value} change={change} />
  </div>
  if (type === 'text' || type === 'textarea') {
    const input = { value: String(value), placeholder, onCommit: change }
    return <label className="mk-field" data-field={name}>{label}
      {type === 'textarea' ? <DraftTextarea rows={rows} {...input} /> : <DraftInput {...input} />}
    </label>
  }
  if (name === 'resolution' && options.length === 1) return <div className="prop-field" data-field={name}>{label}
    <output aria-label={label} className="flex h-9 items-center justify-center gap-1.5 rounded-lg bg-panel text-xs font-medium">
      <LockKeyhole size={13} aria-hidden="true" />{options[0][1]}
    </output>
  </div>
  if (type === 'count' && !options.length) return <div className="prop-field" data-field={name}>{label}
    <span className="flex h-9 items-center justify-center rounded-lg bg-panel text-xs">{value ? value + ' 张' : '按上传数量'}</span>
  </div>
  if (type === 'count' && display && primary?.length) {
    const presets = primary.flatMap(key => options.filter(([v]) => String(v) === key))
    const custom = !primary.includes(String(value))
    return <div className="prop-field" data-field={name}>{label}
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-stretch gap-2">
        <PropertyChoice label={label} display={display} value={value} change={change}
          options={presets.map(([value, label]) => ({ value, label }))} />
        <label className={'relative flex min-w-16 items-center justify-center gap-1 rounded-lg border px-2 text-xs focus-within:bg-mark/10 ' +
          (custom ? 'border-mark bg-lime/20' : 'border-line bg-panel')}>
          <span aria-hidden="true">{custom ? value : '自定义'}</span><ChevronDown size={12} aria-hidden />
          <select className="absolute inset-0 h-full w-full opacity-0" aria-label="自定义张数"
            value={value as number} onChange={e => change(Number(e.target.value))}>
            {options.map(([v, title]) => <option key={v} value={v}>{title}</option>)}
          </select>
        </label>
      </div>
    </div>
  }
  if (display) return <div className="prop-field" data-field={name}>{label}
    <PropertyChoice label={label} display={display.widget === 'ratio-grid' ? { ...display, primary } : display}
      options={options.map(([value, label]) => ({ value, label }))} value={value} change={change} />
  </div>
  if (type === 'select') {
    return <label className="mk-field" data-field={name}>{label}
      <select value={String(value)} onChange={(e) => change(options.find(([key]) => String(key) === e.target.value)![0])}>
        {options.map(([key, title]) => <option key={key} value={key}>{title}</option>)}
      </select>
    </label>
  }
  return <div className="mk-field" role="radiogroup" aria-label={label} data-field={name}>
    <span>{label}</span>
    <div className="mk-tiles" style={{ gridTemplateColumns: 'repeat(' + columns + ', minmax(0, 1fr))' }}>
      {options.map(([key, title]) => (
        <label key={key}>
          <input type="radio" className="sr-only" name={group} checked={value === key} onChange={() => change(key)} />
          <span>{title}</span>
        </label>
      ))}
    </div>
  </div>
}
