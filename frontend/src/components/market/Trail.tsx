import { DraftInput } from '@/components/ui/DraftField'
import { useState, type CSSProperties, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { ArrowUpRight, Search } from 'lucide-react'
import { CUSTOM_APPS } from '@/lib/appCatalog'
import catalog from '@/lib/capeApps.json'

export const trailApps = new Map(catalog.map((a) => [a.id, a]))
export const starters = ['product_main', 'garment_visual', 'product_poster', 'single'].map(
  (id) => trailApps.get(id)!,
)

export function TrailLogo() {
  return (
    <Link className="logo" to="/">
      <span className="mark">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
          <path d="M1 20 9.7 3h6.2L7.2 20zm10.5-5.1L15 8l7.7 12h-7.1z" />
          <circle cx="21" cy="4" r="2" />
        </svg>
      </span>
      Artoday
    </Link>
  )
}

export function Photo({ pic }: { pic: number | string }) {
  if (typeof pic === 'string') return <img src={pic.startsWith('/') ? pic : '/trail/' + pic + '.jpg'} alt="" loading="lazy" decoding="async" />
  return (
    <span
      className="photo"
      style={{ '--pos': (pic % 3) * 50 + '% ' + Math.floor(pic / 3) * 100 + '%' } as CSSProperties}
    />
  )
}

export function Cover({ pic, square, badge }: { pic: string | number; square?: boolean; badge?: ReactNode }) {
  return (
    <div className={square ? 'cover square' : 'cover'}>
      <Photo pic={pic} />
      {badge && <span className="flag">{badge}</span>}
    </div>
  )
}

export function TileInfo({ title, sub }: { title: string; sub: string }) {
  return (
    <div className="info">
      <div className="between">
        <b>{title}</b>
        <ArrowUpRight size={15} />
      </div>
      <small>{sub}</small>
    </div>
  )
}

export function TrailTitle({ title, sub, children }: { title: string; sub?: string; children?: ReactNode }) {
  return (
    <div className="between trail-title">
      <div>
        <h1>{title}</h1>
        {sub && <small>{sub}</small>}
      </div>
      {children}
    </div>
  )
}

export function AppHeading({ id, title, run, form }: { id: string; title: string; run?: string; form?: boolean }) {
  const entry = trailApps.get(id)
  const custom = !entry ? CUSTOM_APPS.find((c) => c.id === id) : undefined
  const sub = entry
    ? entry.category + '　/　Artoday 内置应用'
    : custom
      ? custom.category + '　/　Artoday 专项应用'
      : '我的应用'
  return (
    <TrailTitle title={entry?.title ?? custom?.title ?? title} sub={sub}>
      <div className="tabs">
        <Link className={form ? '' : 'active'} to={'/apps/' + encodeURIComponent(id)}>
          应用详情
        </Link>
        {run && (
          <Link className={form ? 'active' : ''} to={run}>
            参数表单
          </Link>
        )}
      </div>
    </TrailTitle>
  )
}

export function TrailGallery({ id }: { id: string }) {
  const app = trailApps.get(id)
  const [idx, setIdx] = useState(0)
  if (!app) return null
  const pics = [app.picture, '/market/' + id + '-example-sm.webp']
  const selected = pics[idx]
  return (
    <div className="col">
      <Cover pic={typeof selected === 'string' ? selected.replace('-sm.webp', '.webp') : selected} badge="素材示例" />
      <div className="strip">
        {pics.map((pic, i) => (
          <button
            type="button"
            key={pic}
            aria-label={'预览素材 ' + (i + 1)}
            aria-pressed={i === idx}
            className={'cover ' + (i === idx ? 'previewOn' : '')}
            onClick={() => setIdx(i)}
          >
            <Photo pic={pic} />
          </button>
        ))}
      </div>
    </div>
  )
}

export function initials(name: string) {
  const parts = name.trim().split(/\s+/)
  return (parts.length > 1 ? parts[0][0] + parts.at(-1)![0] : name.slice(0, 2)).toUpperCase()
}

export function TrailSearch({ label, value, change }: { label: string; value: string; change: (q: string) => void }) {
  return (
    <label className="row search">
      <Search size={16} />
      <DraftInput delay={260}
        aria-label={label}
        type="search"
        value={value}
        placeholder={label}
        onCommit={change}
      />
    </label>
  )
}

export function TrailTabs<T extends string | number | boolean>({
  label,
  value,
  change,
  items,
  className = '',
  disabled,
}: {
  label: string
  value: T | null
  change: (key: T) => void
  items: [key: T, content: ReactNode, title?: string][]
  className?: string
  disabled?: boolean | ((key: T) => boolean)
}) {
  return (
    <div role="group" aria-label={label} className={`tabs trail-tabs ${className}`}>
      {items.map(([key, text, title]) => (
        <button
          key={String(key)}
          type="button"
          title={title}
          aria-label={title}
          aria-pressed={key === value}
          disabled={typeof disabled === 'function' ? disabled(key) : disabled}
          onClick={({ currentTarget }) => {
            const group = currentTarget.parentElement!
            if (group.scrollWidth > group.clientWidth) {
              currentTarget.scrollIntoView({ block: 'nearest', inline: 'nearest' })
            }
            change(key)
          }}
        >
          {text}
        </button>
      ))}
    </div>
  )
}
