import { imageSrc } from '@/lib/imageUrl'
import { Link } from 'react-router-dom'
import { ArrowRight } from 'lucide-react'
import type { AppEntry } from '@/lib/appCatalog'
import { ExampleStrip } from '@/components/TemplateCard'
import { cn } from '@/lib/utils'

/**
 * Display a real output as the app cover. withInput adds the source thumbnail at the lower left.
 * Otherwise show an input and output diagram. Use className="h-full aspect-auto" when the parent sets the
 * height.
 */
export function AppCover({ app, className, small, withInput = true }: { app: AppEntry; className?: string; small?: boolean; withInput?: boolean }) {
  const ex = app.example
  const long = app.outputs[0]?.kind === 'long'
  if (!ex?.outputs.length) {
    return (
      <div className={cn('aspect-4/3 bg-panel', className)}>
        <ExampleStrip inputs={app.needs.map((n) => n.replace(/（.*?）/g, ''))} outputs={app.outputs} height={0} fill />
      </div>
    )
  }
  const outs = ex.outputs.slice(0, withInput ? 2 : 1)
  return (
    <div className={cn('relative aspect-4/3 overflow-hidden bg-panel', className)}>
      <div className={cn('grid h-full w-full gap-0.5', outs.length > 1 ? 'grid-cols-2' : 'grid-cols-1')}>
        {outs.map((u, i) => <img key={`${i}-${u}`} src={imageSrc(u, 480)} alt="" loading="lazy" draggable={false} className={cn('h-full w-full object-cover', long ? 'object-top' : 'object-[50%_30%]')} />)}
      </div>
      {withInput && ex.inputs[0] && (
        <span className={cn('absolute bottom-2 left-2 overflow-hidden rounded-xs border-2 border-sheet', small ? 'w-[24%]' : 'w-[22%]')}>
          <img src={imageSrc(ex.inputs[0], 128)} alt="原图" loading="lazy" className="block aspect-3/4 w-full object-cover" />
          {!small && <span className="absolute inset-x-0 bottom-0 bg-onyx/70 text-center text-[10px] leading-4 text-inverse">原图</span>}
        </span>
      )}
    </div>
  )
}

/** App card with a 174 px preview, title, arrow, summary and estimated credits. Opens the overview. */
export function AppCard({ app, to, onClick, imageHeight = 174 }: { app: AppEntry; to?: string; onClick?: () => void; imageHeight?: number }) {
  const body = (
    <>
      <div className="overflow-hidden bg-panel" style={{ height: imageHeight }}>
        <AppCover app={app} withInput={false} className="aspect-auto h-full" />
      </div>
      <div className="px-3 py-2.5">
        <div className="flex items-center justify-between gap-2">
          <h3 className="min-w-0 truncate text-[15px] font-bold">{app.title}</h3>
          <ArrowRight className="size-[14px] shrink-0" aria-hidden />
        </div>
        <p className="mb-px mt-1 flex items-baseline gap-2 text-xs text-mute">
          <span className="min-w-0 flex-1 truncate">{app.desc}</span>
          <span className="mono shrink-0 text-faint">{app.cost}</span>
        </p>
      </div>
    </>
  )
  const cls = 'group block min-w-0 overflow-hidden rounded-xl border border-line bg-sheet text-left text-editor-text transition-colors hover:border-mark'
  return to || !onClick
    ? <Link to={to ?? app.intro} className={cls}>{body}</Link>
    : <button type="button" onClick={onClick} className={cls}>{body}</button>
}
