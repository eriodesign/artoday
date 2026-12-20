import { AppActions } from './AppPins'
import { CanvasLaunch } from './CanvasLaunch'
import { Link } from 'react-router-dom'
import { Workflow } from 'lucide-react'
import { formSpecs } from '@/lib/marketKit'
import type { AppEntry } from '@/lib/appCatalog'
import { Cover, TileInfo, trailApps } from './Trail'

export function MarketAppCard({ app }: { app: AppEntry }) {
  const entry = trailApps.get(app.id)
  const title = entry?.title ?? app.title
  const spec = formSpecs.get(app.id)
  const limit = spec?.imageEdit && spec.assets.find((slot) => slot.zone === 'primary')?.max
  const summary = limit ? '1–' + limit + ' 张' : app.outputsText
  const source = entry ?? trailApps.get(app.recipe?.sourceAppId ?? '')
  const badge =
    app.recipe?.publication === 'draft'
      ? '草稿'
      : app.recipe?.publication === 'published'
        ? '已发布'
        : app.canvasOnly && '画布专用'
  return (
    <div data-app-card className="card-holder">
      <Link to={app.intro} className="tile">
        {source ? (
          <Cover pic={source.picture} badge={badge} />
        ) : (
          <div className="cover blank">
            <Workflow size={32} />
          </div>
        )}
        <TileInfo title={title} sub={(entry?.category ?? app.category) + ' · ' + summary} />
      </Link>
      {entry && <CanvasLaunch compact id={app.id} title={title} />}
      <AppActions id={app.id} title={title} />
    </div>
  )
}
