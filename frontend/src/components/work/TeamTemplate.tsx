import { useMemo, useRef, type ReactNode } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { newKey, teamWrite, useTeamAction, useTeamQuery, workPath, type WorkIdentity } from '@/api/work'
import { parseRecipeJson } from '@/lib/recipeJson'
import type { Recipe } from '@/lib/recipes'
import { Blank, Loading } from './common'

export type PublishedApp = { id: string; name: string; version: number }
export const publishedInstance = (app: PublishedApp) => ({
  app_id: 'tpl:tpl_' + app.id, app_path: '/apps/t/tpl_' + app.id, label: app.name, template_version: app.version,
})

export function ConfirmTemplate({ app }: { app: PublishedApp }) {
  return <label className="tw-check" key={app.id + '-' + app.version}>
    <input type="checkbox" required />
    <span>v{app.version} · 团队成员可查看并使用此版本的流程、参数和素材。原应用更新或删除后，工作中仍保留此副本。</span>
  </label>
}

// Only the author sees the opt-in screen. Team members load the pinned copy
// without searching their own template library or requiring access to the source.
export function TeamTemplate({ recipeId, children }: { recipeId: string; children: (recipe: Recipe) => ReactNode }) {
  const [params] = useSearchParams()
  const work = params.get('work')
  const instance = params.get('instance')
  const key = useRef(newKey())
  const { perform, busy } = useTeamAction()
  const navigate = useNavigate()
  const mine = useTeamQuery<PublishedApp[]>('/team/templates', !work)
  const snapshot = useTeamQuery<{ recipe: Recipe; version: number; app_id: string }>(
    workPath(work || '', '/instances/' + instance + '/template'), !!work && !!instance)
  const recipe = useMemo(() => {
    const data = snapshot.data
    if (!data || data.app_id !== 'tpl:' + recipeId) return
    const parsed = parseRecipeJson(JSON.stringify(data.recipe))
    if (parsed) return { ...parsed, id: recipeId, name: parsed.name + ' · v' + data.version }
  }, [recipeId, snapshot.data])
  if (work && recipe) return children(recipe)
  if (work && instance && snapshot.isPending || !work && mine.isPending) return <Loading />
  const app = mine.data?.find(a => 'tpl_' + a.id === recipeId)
  const create = async () => {
    if (!app) return
    const instance = publishedInstance(app)
    const result = await teamWrite<WorkIdentity>('/works', {
      client_request_id: key.current, title: app.name, instance,
    })
    navigate(instance.app_path + '?work=' + result.id + '&instance=' + result.instance_id, { replace: true })
  }
  return <main className="tw tw-page">
    {!app || work ? <Blank error action={<Link className="tw-btn" to="/workspace">工作台</Link>}>
      {snapshot.error?.message || mine.error?.message || (work ? '共享版本不可用，请检查授权' : '请先在个人空间发布自己的应用版本')}
    </Blank> : <form className="tw-box tw-form tw-template" onSubmit={e => { e.preventDefault(); void perform(create) }}>
      <h1 data-i18n-skip>{app.name}</h1>
      <ConfirmTemplate app={app} />
      <div className="tw-actions">
        <Link className="tw-btn" to="/apps">取消</Link>
        <button className="tw-btn tw-primary" disabled={busy}>新建并关联</button>
      </div>
    </form>}
  </main>
}
