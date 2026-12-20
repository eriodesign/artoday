import type { Fields, MarketFormSpec } from '@/lib/marketKit'
import { SchemaField } from './SchemaField'
import { FrameIcon } from '@/components/ui/PropertyChoice'

export function PlacementPicker({ spec, f, set }: {
  spec: MarketFormSpec
  f: Fields
  set: (field: string, value: unknown) => void
}) {
  const mode = spec.fields.find(field => field.n === 'multiPlacement')!
  const field = spec.fields.find(field => field.widget === 'placements')!
  const choices: string[] = Array.isArray(f.placements) ? f.placements : []
  const limit = Array.isArray(spec.counts) ? Math.max(...spec.counts) : 1
  return <div className="mk-placements">
    <SchemaField type="toggle" name={mode.n} label={mode.label!} value={f[mode.n]} change={value => set(mode.n, value)} />
    {f[mode.n] && <div data-field={field.n} role="group" aria-label={field.label}>
      <div className="mk-row"><small>按选择顺序出图，每种用途 1 张</small><small>{choices.length} / {limit}</small></div>
      <div className="mk-placements-grid">
        {spec.placements!.map(item => {
          const index = choices.indexOf(item.id)
          const active = index >= 0
          return <button key={item.id} type="button" aria-pressed={active} title={item.layout}
            disabled={active ? choices.length === 1 : choices.length >= limit}
            onClick={() => set(field.n, active ? choices.filter(id => id !== item.id) : [...choices, item.id])}>
            <FrameIcon ratio={item.ratio} automatic={false} />
            <span>{item.label}<small>{item.ratio}</small></span>
            <b aria-hidden="true">{active ? index + 1 : ''}</b>
          </button>
        })}
      </div>
    </div>}
  </div>
}
