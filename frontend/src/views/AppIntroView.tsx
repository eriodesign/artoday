import { recordTime } from '@/stores/workspacePrefs'
import { imageSrc } from '@/lib/imageUrl'
import { AppHeading, TrailGallery, trailApps } from '@/components/market/Trail'
import { useEffect, useMemo, useState } from 'react'
import MarketForm from './MarketForm'
import { Link, useNavigate, useParams } from 'react-router-dom'
import {
  ArrowRight,
  Clapperboard,
  Hash,
  Image as ImageIcon,
  LayoutGrid,
  Loader2,
  Pencil,
  Plus,
  Rows3,
  Zap,
} from 'lucide-react'
import { RunStatusBadge } from '@/components/flows/RunParts'
import { Button } from '@/components/ui/button'
import {
  AppGrid,
  Blueprint,
  CoverHead,
  CoverPanel,
  CoverWrap,
  Crumb,
  EmptyMini,
  ExampleGrid,
  ExampleImages,
  FauxCode,
  HistoryList,
  HistoryRow,
  PanelHead,
  PanelStack,
  PanelTitle,
  StepChips,
} from '@/components/ui/cover'
import { listFlowRuns, type FlowRunSummary } from '@/api/flows'
import { createProject } from '@/api/projects'
import { findApp, type AppEntry } from '@/lib/appCatalog'
import { blueprintLabel, exampleLayout, inputCaption, outputCaptions } from '@/lib/appPages'
import { formatCost } from '@/lib/models'
import { cleanError } from '@/lib/brand'
import { toast } from '@/lib/toast'
import { allRecipes, useRecipeStore } from '@/stores/recipes'
import { uploadToLibrary } from '@/api/library'
import { normalizeMediaUrl } from '@/lib/media'
import { prefillTemplate } from '@/lib/templateApp'
import { getAppSpec, putAppSpec, type AppSpec } from '@/api/openapi'
import { buildAppSpec, curlExample } from '@/lib/apiSpec'
import { useStudioStore } from '@/stores/studio'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import type { Recipe } from '@/lib/recipes'
import { useStudioUi } from '@/stores/studioUi'

/**
 * Show real inputs and results or a format diagram beside prerequisites, costs, duration, workflow steps
 * and API access.
 */
export default function AppIntroView() {
  const { appId = '' } = useParams()
  const navigate = useNavigate()
  const mine = useRecipeStore((s) => s.mine)
  const loaded = useRecipeStore((s) => s.loaded)
  const app = useMemo(() => findApp(allRecipes(mine), appId), [mine, appId])
  const [runs, setRuns] = useState<FlowRunSummary[]>([])
  const [opening, setOpening] = useState(false)
  const [trying, setTrying] = useState(false)

  useEffect(() => {
    if (!useRecipeStore.getState().loaded) void useRecipeStore.getState().load()
  }, [])
  useEffect(() => {
    setRuns([])
    if (!app || app.recipe?.marketForm || app.id === 'talent-views') return
    let current = true
    const appKey = app.kind === 'recipe' ? `tpl:${app.id}` : app.id
    listFlowRuns({ app_id: appKey, limit: 5 })
      .then((rows) => {
        if (current) setRuns(rows)
      })
      .catch(() => {})
    return () => {
      current = false
    }
  }, [app])

  if (app?.recipe?.marketForm) return <MarketForm id={app.id} key={app.id} intro />
  if (!app) {
    return (
      <CoverWrap>
        <Crumb items={[{ label: '应用', to: '/apps' }, { label: loaded ? '没有找到' : '加载中' }]} />
        <CoverHead
          title={loaded ? '没有找到这个应用' : <span aria-busy="true">正在加载…</span>}
          desc={
            <Link to="/apps" className="hover:underline">
              回到应用列表
            </Link>
          }
        />
      </CoverWrap>
    )
  }

  // Save originals in the sample asset group and prefill the form. Wait for the user to start generation.
  const tryExample = async () => {
    const ex = app.example
    if (!ex?.inputs.length || trying) return
    setTrying(true)
    try {
      const imgs = await Promise.all(
        ex.inputs.map(async (u, i) => {
          const blob = await fetch(u).then((r) => {
            if (!r.ok) throw new Error('示例图加载失败')
            return r.blob()
          })
          const a = await uploadToLibrary(blob, `示例 ${app.title.replace(/（.*?）/g, '')} ${i + 1}.jpg`, '示例图')
          return {
            url: normalizeMediaUrl(a.url),
            width: a.width ?? undefined,
            height: a.height ?? undefined,
            label: `示例 ${i + 1}`,
          }
        }),
      )
      if (app.recipe) {
        const pre = prefillTemplate(app.recipe, imgs, '', {})
        useStudioUi
          .getState()
          .setPendingForm({ recipeId: app.recipe.id, values: pre.values as any, overrides: pre.overrides, from: '示例' })
      } else {
        useStudioUi
          .getState()
          .setPendingForm({
            recipeId: 'set-model-swap',
            values: { photo: imgs.map((x) => ({ kind: 'image' as const, ...x })) },
            overrides: {},
            from: '示例',
          })
      }
      navigate(app.run!)
    } catch (err: any) {
      toast.error(cleanError(err?.message) || '示例图没能准备好')
      setTrying(false)
    }
  }

  const openCanvas = async () => {
    if (!app.recipe || opening) return
    setOpening(true)
    try {
      const p = await createProject({ name: app.title.replace(/（.*?）/g, '').slice(0, 24) })
      useStudioUi.getState().setPendingRecipe(app.recipe.id)
      navigate(`/projects/${p.id}/workflow`)
    } catch (err: any) {
      toast.error(cleanError(err?.message) || '新建项目失败')
      setOpening(false)
    }
  }
  const copyApp = () => navigate('/apps/new?from=' + encodeURIComponent(app.id))

  const canTry = !!app.run && !!app.example?.inputs.length && (!!app.recipe || app.id === 'set-model-swap')
  if (app.recipe?.publication === 'draft')
    return (
      <div className="cape">
        <div className="page">
          <AppHeading id={app.id} title={app.title} />
          <div className="sheet col center empty">
            <h2>此应用尚未发布</h2>
            <p>你可以先编辑和试运行。发布到个人空间后可重复使用。</p>
            <div className="row actions">
              <Link className="action" to={app.intro + '/edit'}>
                返回编辑器
              </Link>
              {app.run && (
                <Link className="action" to={app.run}>
                  试运行
                </Link>
              )}
              <Link className="action primary" to={app.intro + '/edit'}>
                检查并发布
              </Link>
            </div>
          </div>
        </div>
      </div>
    )
  const entry = trailApps.get(app.id)
  const isBuiltin = !!entry || app.kind === 'custom'
  return (
    <div className="cape">
      <div className="page">
        <AppHeading id={app.id} title={app.title} run={app.run} />
        <div className="split reverse">
          {entry ? (
            <TrailGallery key={app.id} id={app.id} />
          ) : (
            <div className="native">
              <CoverPanel data-name="看看输出">
                <PanelHead
                  title="实际示例与规格"
                  right={
                    canTry && (
                      <Button variant="outline" disabled={trying} onClick={() => void tryExample()}>
                        {trying ? <><Loader2 className="animate-spin" />正在加载…</> : '用示例图试一试'}
                      </Button>
                    )
                  }
                />
                <AppExamples app={app} />
              </CoverPanel>
            </div>
          )}
          <div className="sheet">
            <div className="col">
              <div className="row">
                <span className="tag on">{entry?.category ?? app.category}</span>
                <span className="tag">{isBuiltin ? '内置应用' : '个人应用'}</span>
              </div>
              <h2>{entry?.title ?? app.title}</h2>
              <p>{entry?.brief ?? app.desc}</p>
              <div className="rule" />
              <div className="between">
                需要素材<b>{app.needs.join('、') || '文字描述'}</b>
              </div>
              <div className="between">
                运行方式<span>{app.canvasOnly ? '画布内逐步确认' : '填写参数后运行'}</span>
              </div>
              <div className="between">
                输出内容<b>{app.outputsText}</b>
              </div>
              <div className="between">
                单次用量
                <span className="row">
                  <Zap size={15} />
                  {app.cost}
                </span>
              </div>
              <div className="rule" />
              {app.canvasOnly && <div className="hint">{app.canvasOnly}</div>}
              {app.run && (
                <Link className="action primary wide" to={app.run}>
                  使用应用
                  <ArrowRight size={16} />
                </Link>
              )}
              {app.recipe &&
                (app.recipe.templateId ? (
                  <Link className="action" to={app.intro + '/edit'}>
                    <Pencil size={16} />
                    编辑表单
                  </Link>
                ) : (
                  <button type="button" className="action" onClick={copyApp}>
                    <Plus size={16} />
                    复制到我的应用
                  </button>
                ))}
              {app.canvas && (
                <button
                  type="button"
                  className={app.run ? 'action' : 'action primary'}
                  disabled={opening}
                  onClick={() => void openCanvas()}
                >
                  {opening ? <><Loader2 size={16} className="animate-spin" />正在创建画布…</> : <><Hash size={16} />在画布中打开</>}
                </button>
              )}
              <small>
                {app.canvasOnly ? '打开后可编辑节点和素材，不会自动运行。' : '可在运行前修改参数，结果将保存在任务中心。'}
              </small>
            </div>
          </div>
        </div>
        <div className="native trail-extra">
          <PanelStack>
            <CoverPanel pad>
              <PanelTitle>流程步骤</PanelTitle>
              <StepChips steps={app.steps.map((s) => s.name)} />
            </CoverPanel>

            {app.run && app.recipe && <ApiOptions recipe={app.recipe} />}

            {runs.length > 0 && (
              <CoverPanel pad>
                <PanelTitle
                  right={
                    <Link to="/tasks" className="text-xs font-[650] text-mute hover:text-editor-text">
                      全部任务
                    </Link>
                  }
                >
                  最近运行
                </PanelTitle>
                <HistoryList>
                  {runs.map((r) => (
                    <HistoryRow
                      key={r.id}
                      onClick={() => navigate(`/apps/runs/${r.id}`)}
                      icon={
                        r.preview?.[0] ? (
                          <img
                            src={imageSrc(r.preview[0], 256)}
                            alt=""
                            className="size-[29px] rounded-sm border border-line object-cover"
                          />
                        ) : undefined
                      }
                      label={r.title.replace(/^组图换模特 · /, '')}
                      meta={
                        <span className="mono">
                          {recordTime(r.created_at).slice(5)} · {formatCost(r.cost_usd)}
                        </span>
                      }
                      end={<RunStatusBadge status={r.status} />}
                    />
                  ))}
                </HistoryList>
              </CoverPanel>
            )}
          </PanelStack>
        </div>
      </div>
    </div>
  )
}

/** Compare sample inputs with outputs or show a diagram of the output format. */
export function AppExamples({ app }: { app: AppEntry }) {
  const ex = app.example
  const layout = exampleLayout(app.outputs, ex?.outputs)
  const inputs = ex?.inputs ?? []
  const outputs = ex?.outputs ?? []
  const caps = outputCaptions(app.recipe, outputs.length)
  const kind = app.outputs[0]?.kind
  const BpIcon =
    kind === 'video' ? Clapperboard : kind === 'long' ? Rows3 : kind === 'slides' || kind === 'doc' ? LayoutGrid : ImageIcon
  return (
    <ExampleGrid
      inputs={
        inputs.length ? (
          <ExampleImages
            cols={inputs.length > 1 ? 2 : 1}
            items={inputs.map((src, i) => ({ src, caption: inputCaption(i), position: '50% 24%' }))}
          />
        ) : (
          <EmptyMini icon={<ImageIcon />}>{app.needs.length ? app.needs.join(' / ') : '一段文字描述'}</EmptyMini>
        )
      }
      outputLabel={layout === 'blueprint' ? '预期输出' : '输出示例'}
      outputs={
        layout === 'blueprint' ? (
          <Blueprint items={[{ icon: <BpIcon />, label: blueprintLabel(app.outputs) }]} caption="输出规格示意" />
        ) : (
          <ExampleImages
            cols={layout === 'grid' ? 2 : 1}
            variant={layout === 'grid' ? 'grid' : layout}
            items={outputs.slice(0, layout === 'grid' ? 4 : 1).map((src, i) => ({ src, caption: caps[i] }))}
          />
        )
      }
    />
  )
}

/** Compile the app form into a specification that clients can call with an API key. */
export function ApiOptions({ recipe }: { recipe: Recipe }) {
  const [open, setOpen] = useState(false)
  return open ? (
    <ApiPanel recipe={recipe} />
  ) : (
    <Button variant="outline" onClick={() => setOpen(true)}>
      开放 API 设置
    </Button>
  )
}

function ApiPanel({ recipe }: { recipe: Recipe }) {
  const prefs = useStudioStore((st) => st.prefs)
  const [spec, setSpec] = useState<AppSpec | null | undefined>(undefined)
  const [show, setShow] = useState(false)
  const [busy, setBusy] = useState(false)
  const appKey = `tpl:${recipe.id}`
  useEffect(() => {
    getAppSpec(appKey)
      .then(setSpec)
      .catch(() => setSpec(null))
  }, [appKey])
  const enable = async () => {
    setBusy(true)
    try {
      const body = buildAppSpec(recipe, (m) =>
        m === 'image' ? prefs.imageModels[0] : m === 'video' ? prefs.videoModels[0] : undefined,
      )
      setSpec(await putAppSpec(appKey, body))
      setShow(true)
      toast.success(spec ? 'API 规格已更新为当前表单' : '已启用 API')
    } catch (err: any) {
      toast.error(cleanError(err?.response?.data?.message || err?.message) || '启用失败')
    } finally {
      setBusy(false)
    }
  }
  return (
    <CoverPanel pad className="flex flex-wrap items-center justify-between gap-[9px]" data-name="开放 API">
      <div className="min-w-0" data-api-toggle>
        <b className="text-[13px] font-bold">开放 API</b>
        <div className="mt-1.5 text-xs text-mute">
          {spec ? (
            <>
              <span className="font-[590] text-ready">已启用</span> · 改了表单后可「按当前表单更新」 ·{' '}
              <Link to="/settings/api" className="hover:text-editor-text">
                密钥与说明
              </Link>
            </>
          ) : (
            '启用后可按当前表单提交任务'
          )}
        </div>
      </div>
      {spec === undefined ? null : spec ? (
        <div className="flex flex-wrap gap-1.5">
          <Button variant="outline" onClick={() => setShow(true)}>
            <Zap />
            调用示例
          </Button>
          <Button variant="flat" disabled={busy} onClick={() => void enable()} title="改了表单（应用编辑器）后，同步到 API">
            {busy && <Loader2 className="animate-spin" />}按当前表单更新
          </Button>
        </div>
      ) : (
        <Button variant="outline" disabled={busy} onClick={() => void enable()}>
          {busy ? <Loader2 className="animate-spin" /> : <Zap />}启用 API
        </Button>
      )}
      <Dialog open={show && !!spec} onOpenChange={setShow}>
        <DialogContent className="max-w-[min(760px,96vw)]">
          <DialogTitle className="pr-8">用 API 调用「{recipe.name}」</DialogTitle>
          <DialogDescription>
            应用 id <code className="font-mono">{recipe.id}</code>。输入和参数和表单一致；密钥在「开放 API」页创建。
          </DialogDescription>
          {spec && (
            <div className="min-w-0 space-y-3 text-[13px]">
              <div className="grid gap-x-6 gap-y-1 sm:grid-cols-2">
                <div className="min-w-0">
                  <div className="font-[650]">inputs</div>
                  {spec.slots.map((s) => (
                    <div key={s.key} className="mono truncate text-mute">
                      {s.key}
                      {s.required ? '' : '（选填）'} · {s.label} ·{' '}
                      {s.mode === 'batch' ? `数组，每张一项，≤${s.max}` : s.mode === 'multi' ? `数组，≤${s.max}` : '一张'}
                    </div>
                  ))}
                </div>
                <div className="min-w-0">
                  <div className="font-[650]">settings</div>
                  {spec.fields.length ? (
                    spec.fields.map((f) => (
                      <div key={f.name} className="mono truncate text-mute" title={f.options?.join(' / ')}>
                        {f.name} · {f.label}
                        {f.options?.length ? `：${f.options.slice(0, 4).join(' / ')}${f.options.length > 4 ? '…' : ''}` : ''}
                      </div>
                    ))
                  ) : (
                    <div className="text-mute">无</div>
                  )}
                </div>
              </div>
              <FauxCode>{curlExample(window.location.origin, recipe.id, spec.slots, spec.fields)}</FauxCode>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </CoverPanel>
  )
}
