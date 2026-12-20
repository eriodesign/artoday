import { useId, useState, type ReactNode } from 'react'
import { ChevronDown } from 'lucide-react'
import '@/styles/propertyChoice.css'

export type ChoiceDisplay =
  | { widget: 'ratio-grid'; columns: number; density?: 'compact'; primary?: readonly string[]; automatic?: string }
  | { widget: 'segmented' }

export function FrameIcon({ ratio, automatic }: { ratio: string; automatic: boolean }) {
  const [w, h] = automatic ? [4, 3] : ratio.split(':').map(Number)
  if (!(w > 0 && h > 0)) return null
  const scale = 26 / Math.max(w, h)
  return <svg width="30" height="30" viewBox="0 0 30 30" fill="none" aria-hidden="true">
    <rect x={15 - w * scale / 2} y={15 - h * scale / 2} width={w * scale} height={h * scale}
      rx="2.5" stroke="currentColor" strokeWidth="1.35" strokeDasharray={automatic ? '3 2' : undefined} />
  </svg>
}

export function ChoiceGrid({ columns, children }: { columns: number; children: ReactNode }) {
  return <div className="prop-options" style={{ gridTemplateColumns: 'repeat(' + columns + ', minmax(0,1fr))' }}>{children}</div>
}

export function RatioCard({ ratio, label, automatic = false }: { ratio: string; label: string; automatic?: boolean }) {
  return <span className="prop-card"><FrameIcon ratio={ratio} automatic={automatic} />{label}</span>
}

export function PropertyChoice<T extends string | number>({ display, label, options, value, change }: {
  display: ChoiceDisplay
  label: string
  options: readonly { value: T; label: string; disabled?: boolean }[]
  value: unknown
  change: (v: T) => void
}) {
  const group = useId()
  const [expanded, expand] = useState(false)
  const grid = display.widget === 'ratio-grid' ? display : null
  const first = grid?.primary?.flatMap((key) => options.filter((o) => o.value === key)) ?? options
  const rest = options.filter((o) => !first.includes(o))
  const showAll = expanded || !first.length || rest.some((o) => o.value === value)
  return <div role="radiogroup" aria-label={label} className="prop-choice nodrag" data-widget={display.widget} data-density={grid?.density}>
    <ChoiceGrid columns={grid?.columns ?? options.length}>
      {[...first, ...(showAll ? rest : [])].map((o) => (
        <label key={o.value} title={o.disabled ? o.label + ' · 不支持' : undefined}>
          <input type="radio" name={group} disabled={o.disabled} checked={value === o.value} onChange={() => change(o.value)} />
          {grid
            ? <RatioCard ratio={String(o.value)} label={o.label} automatic={o.value === grid.automatic} />
            : <span className="prop-card">{o.label}</span>}
        </label>
      ))}
    </ChoiceGrid>
    {!!rest.length && !!first.length && !rest.some((o) => o.value === value) &&
      <button className="prop-more" type="button" aria-expanded={showAll} onClick={() => expand(!expanded)}>
        {showAll ? '收起' : '更多'}<ChevronDown size={13} />
      </button>}
  </div>
}

export function PropertySwitch({ label, checked, change }: { label: string; checked: boolean; change: (v: boolean) => void }) {
  return <button type="button" role="switch" aria-checked={checked} className="prop-switch nodrag" onClick={() => change(!checked)}>
    {label}<span aria-hidden="true" />
  </button>
}
