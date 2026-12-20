import { Fragment, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link, Navigate, useLocation, useSearchParams } from 'react-router-dom'
import { Loader2 } from 'lucide-react'
import { getFlowRun, type FlowRun } from '@/api/flows'
import { useTeam } from '@/api/work'
import { validRunKey } from '@/lib/taskOrigin'
import { marketPath } from '@/lib/marketEditor'

export function hasFinishedFilm(run: FlowRun) {
  return run.status === 'done' && run.items[0]?.final?.some(v => v.kind === 'video' && v.url)
}

export function RestoreError({ id, retry }: { id: string; retry?: () => void }) {
  return <div className="mk-reuse-state">
    <p role="alert">未能读取原任务的参数或素材</p>
    {retry && <button className="mk-secondary" onClick={retry}>重新读取</button>}
    {validRunKey(id) && <Link to={'/apps/runs/' + id}>返回原任务</Link>}
    <Link to="/tasks">任务中心</Link>
  </div>
}

// Wait for the exact snapshot before mounting stateful editors. Ordinary
// review links and in-page polling must never overwrite the user's edits.
export function RestoreRun({ app, children }: {
  app: string
  children: (run?: FlowRun, source?: FlowRun) => ReactNode
}) {
  const location = useLocation()
  const [params] = useSearchParams()
  const id = params.get(app === 'quick-edit' ? 'quick' : 'restore')
  const viewFilm = app === 'viral-video' && params.get('edit') !== '1'
  const { uid, team } = useTeam()
  const query = useQuery({
    queryKey: ['restore-run', uid, team, app, id, viewFilm],
    enabled: validRunKey(id), gcTime: 0, staleTime: Infinity, retry: false,
    queryFn: async ({ signal }) => {
      const load = async (key: string) => {
        const run = await getFlowRun(key, signal)
        if (run.id !== key || run.app_id !== app || !run.graph?.nodes || !run.items?.length) {
          throw new Error('未能读取原任务的参数或素材')
        }
        return run
      }
      const run = await load(id!)
      // A finished render can outlive its preview. Only form reuse needs the parent.
      if (viewFilm && !run.work_id && hasFinishedFilm(run)) return { run, source: run }
      if (!run.work_id && app === 'viral-video' && (run.meta?.viral_stage === 'render' || run.meta?.viral_stage === 'shot_render')) {
        const parent = run.meta.preview_id
        if (!validRunKey(parent)) throw new Error('未能读取原任务的参数或素材')
        const source = await load(parent)
        const expected = run.meta.viral_stage === 'shot_render' ? 'shot_frames' : 'preview'
        if (source.meta?.viral_stage !== expected || source.work_id) throw new Error('未能读取原任务的参数或素材')
        return { run, source }
      }
      return { run, source: run }
    },
  })
  if (id === null) return children()
  if (!validRunKey(id) || query.isError) return <RestoreError id={id} retry={validRunKey(id) ? () => void query.refetch() : undefined} />
  if (!query.data) return <div className="mk-reuse-state" role="status"><Loader2 className="animate-spin" size={22} />正在读取任务参数…</div>
  const { run, source } = query.data
  if (run.status === 'awaiting_confirmation') return <Navigate replace to={'/apps/runs/' + id} />
  const pathname = app === 'market:single' && run.meta?.input ? marketPath('single', run.meta.input) : undefined
  if (run.work_id) {
    // Use the pinned version. Opening the live team draft would load newer
    // changes and could write the historic values into someone else's work.
    if (!run.instance_id || !run.work_version_id) return <RestoreError id={id} />
    const next = new URLSearchParams({ work: run.work_id, instance: run.instance_id, version: run.work_version_id })
    if (app.startsWith('media:')) next.set('tool', app.slice(6))
    if (app === 'set-model-swap' && run.own_run && run.meta?.talent_id) next.set('talent', run.meta.talent_id)
    return <Navigate replace to={{ pathname, search: next.toString() }} />
  }
  if (pathname && location.pathname === '/apps/t/single') return <Navigate replace to={{ pathname, search: params.toString() }} />
  // MarketForm keys its own editor and holds the handoff between tools.
  if (app.startsWith('market:')) return children(run)
  return <Fragment key={run.id}>{children(run, source)}</Fragment>
}
