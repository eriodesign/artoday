import { RestoreError, RestoreRun } from '@/components/flows/RestoreRun'
import { BUILTIN_RECIPES, COMMERCE_RECIPES } from '@/lib/recipes'
import { itemRow } from '@/lib/flowItem'
import { taskArgs, taskInputs, taskTemplate } from '@/lib/taskOrigin'
import { restoreMarketTask } from '@/lib/marketSession'
import { formSpecs } from '@/lib/marketKit'
import { useT } from '@/stores/locale'
import { TeamTemplate } from '@/components/work/TeamTemplate'
import { useTeam } from '@/api/work'
import { AppWorkBar } from '@/components/work/AppWorkBar'
import { isMediaPreset } from '@/lib/mediaRouting'
import { imageSrc } from '@/lib/imageUrl'
import { useQuery } from '@tanstack/react-query'
import { useAuthStore } from '@/stores/auth'
import { parseRecipeJson } from '@/lib/recipeJson'
import { nodeDefaults } from '@/lib/creationDefaults'
import { useFlowEstimate } from '@/components/flows/useFlowEstimate'
import { AppHeading, Cover, trailApps } from '@/components/market/Trail'
import http from '@/lib/http'
import { buildBoardDoc } from '@/lib/runToBoard'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import {
  Clapperboard,
  Clock3,
  FileSpreadsheet,
  Hash,
  Image as ImageIcon,
  LayoutGrid,
  Loader2,
  Play,
  Rows3,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Chip } from '@/components/ui/chip'
import {
  Blueprint,
  CoverHead,
  CoverPanel,
  CoverWrap,
  Crumb,
  DocNote,
  ExampleImages,
  FieldLabel,
  FormBlock,
  FormCollapse,
  HistoryList,
  HistoryRow,
  PanelHead,
  PanelStack,
  PanelTitle,
  StepChips,
  SubmitBar,
  SwitchFields,
} from '@/components/ui/cover'
import { RunStatusBadge } from '@/components/flows/RunParts'
import { FieldSelect, FormParam, LinkImportButton, SlotBlock, textareaCls } from '@/components/flows/FormBits'
import { formatCredits } from '@/components/CreditsButton'
import { PromptLibrary } from '@/components/PromptLibrary'
import { createFlowRun, listFlowRuns, type FlowRun, type FlowRunSummary, type FlowValue } from '@/api/flows'
import { OP_BY_TOOL } from '@/lib/opNodes'
import {
  compileTemplateApp,
  nodeArgs,
  templateAppId,
  templateShape,
  type TemplateField,
  type TemplateSlot,
} from '@/lib/templateApp'
import { RECIPE_EXAMPLES, outputsLabel, recipeOutputs } from '@/lib/recipeExamples'
import { blueprintLabel, outputCaptions } from '@/lib/appPages'
import type { Recipe } from '@/lib/recipes'
import { fileMediaKind, uploadFile } from '@/lib/media'
import { formatCost } from '@/lib/models'
import { cleanError } from '@/lib/brand'
import { toast } from '@/lib/toast'
import { allRecipes, useRecipeStore } from '@/stores/recipes'
import { useStudioStore } from '@/stores/studio'
import { useEngineStore } from '@/stores/engine'
import { useStudioUi } from '@/stores/studioUi'
import { createProject } from '@/api/projects'
import { cn } from '@/lib/utils'
import { useBrandStore, defaultPreset } from '@/stores/brand'
import { applyBrandPreset } from '@/lib/brandPreset'
import type { BrandPresetValues } from '@/api/brandKits'
import { BrandPresetsDialog } from '@/components/BrandPresetsDialog'
import { TableBatchDialog } from '@/components/flows/TableBatchDialog'

// AppEditorView reuses this control to edit defaults.
export { FormParam } from '@/components/flows/FormBits'

/**
 * Show inputs, text, grouped node settings, cost and launch controls on the left, with sample outputs and
 * steps on the right. Runs continue on the server and support per-item review, download and canvas
 * editing.
 */
import MarketForm from './MarketForm'
import { editorRoute } from '@/lib/marketEditor'
export default function TemplateAppView() {
  const { recipeId = 'single', feature } = useParams()
  const [params] = useSearchParams()
  const { team } = useTeam()
  const home = useAuthStore(s => s.user?.home_workspace_id)
  if (feature && !editorRoute(feature)) return <div className="mk-reuse-state">找不到这项编辑功能<Link to="/apps/single">返回图片编辑</Link></div>
  const market = trailApps.has(recipeId) && !(params.has('restore') && params.get('template') === '1')
  return <RestoreRun app={market ? 'market:' + recipeId : templateAppId(recipeId)}>{run => {
    if (market) {
      try {
        const restored = run ? restoreMarketTask(formSpecs.get(recipeId)!, run) : undefined
        return <MarketForm key={recipeId} id={recipeId} feature={feature} restored={restored} originalRun={run} />
      } catch {
        return <RestoreError id={run!.id} />
      }
    }
    if (team && !run && recipeId.startsWith('tpl_')) return <TeamTemplate key={team + recipeId} recipeId={recipeId}>
      {snapshot => <TemplateForm recipeId={recipeId} snapshot={snapshot} />}
    </TeamTemplate>
    if (team && team !== home && recipeId.startsWith('shared_')) return <div className="mk-reuse-state">请切换到自己的默认工作空间运行此应用</div>
    return <TemplateForm key={recipeId} recipeId={recipeId} restored={run} />
  }}</RestoreRun>
}

function TemplateForm({ recipeId, snapshot, restored }: { recipeId: string; snapshot?: Recipe; restored?: FlowRun }) {
  const t = useT()
  // Table rows can have different prompts and grouped input lists. Keep them
  // separate instead of silently applying row 1 to the entire batch.
  const perItem = restored && restored.items.length > 1 && (restored.meta?.batch ||
    restored.items.some(it => Object.keys(it.overrides ?? {}).length) || restored.graph.slots?.some(s => s.group_sizes?.length))
  const [row, setRow] = useState(0)
  const navigate = useNavigate()
  const entry = trailApps.get(recipeId)
  const userId = useAuthStore((s) => s.user?.id)
  const shared = recipeId.startsWith('shared_')
  const access = useQuery({
    queryKey: ['shared-app', userId, recipeId], enabled: shared, retry: false, gcTime: 0,
    queryFn: async () => {
      const row = await http.get<any, { recipe: Recipe; version: number; name: string }>('/shared-apps/' + recipeId.slice(7))
      const parsed = parseRecipeJson(JSON.stringify(row.recipe))
      if (!parsed) throw new Error('应用格式不兼容')
      return { ...parsed, id: recipeId, name: row.name + ' · v' + row.version }
    },
  })
  const [transferring, setTransferring] = useState(false)
  const mine = useRecipeStore((s) => s.mine)
  const prefs = useStudioStore((s) => s.prefs)
  const models = useEngineStore((s) => s.models)
  const recipe = useMemo(() => {
    const original = snapshot || (shared ? access.data : allRecipes(mine).find((r) => r.id === recipeId)
      ?? (restored && [...BUILTIN_RECIPES, ...COMMERCE_RECIPES].find(r => r.id === recipeId)))
    if (restored && (!shared || access.data)) return taskTemplate(restored, original)
    if (!original) return
    return { ...original, nodes: original.nodes.map((n) => {
      const spec = OP_BY_TOOL[n.tool]
      if (!spec || n.args.media_tool || isMediaPreset(n.args.market_app)) return n
      const inherited = nodeDefaults(spec, prefs)
      const args = { ...inherited, ...n.args }
      for (const param of spec.params) {
        if (param.type !== 'model' || !inherited[param.key]) continue
        if (!args[param.key] || /^(auto|default|.+\/default)$/i.test(String(args[param.key]))) {
          args[param.key] = inherited[param.key]
        }
      }
      return { ...n, args }
    }) }
  }, [mine, recipeId, prefs, models, shared, access.data, snapshot, restored])
  const shape = useMemo(() => (recipe ? templateShape(recipe) : null), [recipe])
  const [values, setValues] = useState<Record<string, FlowValue[]>>(() =>
    restored ? perItem ? restored.items[0].inputs : taskInputs(restored) : {})
  const [overrides, setOverrides] = useState<Record<string, Record<string, any>>>(() => restored ? taskArgs(restored, restored.items[0].index) : {})
  const rowDrafts = useRef(new Map<number, { values: typeof values; overrides: typeof overrides }>())
  const [uploading, setUploading] = useState(0)
  const [starting, setStarting] = useState(false)
  const [runs, setRuns] = useState<FlowRunSummary[]>([])
  const appId = templateAppId(recipeId)
  const [readOnly, setReadOnly] = useState(false)
  const [prefilled, setPrefilled] = useState('')
  // Mark slots populated with examples until the user edits them.
  const [exampleSlots, setExampleSlots] = useState<string[]>([])
  // Apply the default brand preset. Track affected node and parameter pairs in applied and clear them before switching.
  const presets = useBrandStore((s) => s.presets)
  const presetsLoaded = useBrandStore((s) => s.loaded)
  const [presetId, setPresetId] = useState<string | null>(null)
  const [applied, setApplied] = useState<string[]>([])
  const [presetsOpen, setPresetsOpen] = useState(false)
  const [batchOpen, setBatchOpen] = useState(false)
  const presetInit = useRef(!!restored)
  useEffect(() => {
    if (!useBrandStore.getState().loaded) void useBrandStore.getState().load()
  }, [])
  const choosePreset = (id: string) => {
    if (!recipe || !shape) return
    const base: Record<string, Record<string, any>> = {}
    for (const [ref, o] of Object.entries(overrides)) {
      const kept = Object.fromEntries(
        Object.entries(o).filter(([k]) => !applied.includes(`${ref}.${k}`) && k !== 'brand_tone'),
      )
      if (Object.keys(kept).length) base[ref] = kept
    }
    const p = presets.find((x) => x.id === id)
    if (!p?.metadata_json) {
      setApplied([])
      setOverrides(base)
    } else {
      const res = applyBrandPreset(recipe, shape, p.metadata_json, base)
      const next = { ...base }
      for (const [ref, o] of Object.entries(res.overrides)) next[ref] = { ...next[ref], ...o }
      setApplied(res.applied)
      setOverrides(next)
    }
    setPresetId(id || null)
  }
  useEffect(() => {
    if (presetInit.current || !presetsLoaded || !recipe || !shape) return
    presetInit.current = true
    const d = defaultPreset(presets)
    if (d) choosePreset(d.id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [presetsLoaded, recipe, shape])

  useEffect(() => {
    if (!snapshot && !useRecipeStore.getState().loaded) void useRecipeStore.getState().load()
    if (!useEngineStore.getState().models.length) void useEngineStore.getState().load()
    listFlowRuns({ app_id: appId, limit: 5 })
      .then(setRuns)
      .catch(() => {})
    // Assets and settings carried over from the home composer, an example or an earlier run.
    const pf = useStudioUi.getState().pendingForm
    if (!restored && pf && pf.recipeId === recipeId) {
      useStudioUi.getState().setPendingForm(null)
      setValues(pf.values)
      if (pf.from === '示例') setExampleSlots(Object.keys(pf.values))
      // Give incoming settings precedence over brand defaults.
      setOverrides((o) => {
        const m = { ...o }
        for (const [ref, x] of Object.entries(pf.overrides)) m[ref] = { ...m[ref], ...x }
        return m
      })
      const n = Object.values(pf.values).reduce((k, v) => k + v.filter((x) => x.kind !== 'text').length, 0)
      const changed = Object.values(pf.overrides).reduce((k, o) => k + Object.keys(o).length, 0)
      setPrefilled(
        `${pf.from ?? '首页'}的${[n ? ` ${n} 张图` : '', changed ? `${changed} 项设置` : ''].filter(Boolean).join('、')}`,
      )
    }
  }, [appId, recipeId])

  const grouped = restored?.graph.slots?.filter(s => s.group_sizes?.length).map(s => s.key) ?? []
  const batchSlots = shape ? shape.slots.filter(s => (s.mode === 'batch' || grouped.includes(s.key)) && values[s.key]?.length).map(s => s.key) : []
  const missingTalent =
    !!recipe && !!shape?.fields.some((f) => f.spec.type === 'talent' && !nodeArgs(recipe, f.ref, overrides)[f.spec.key])
  // Check exposed image and video prompts when no text port is connected and the operation requires a description.
  const emptyPromptRef =
    recipe && shape
      ? shape.fields.find(
          (f) =>
            f.spec.type === 'prompt' &&
            f.spec.key === 'prompt' &&
            ['generate_image', 'generate_video'].includes(recipe.nodes.find((n) => n.ref === f.ref)?.tool ?? '') &&
            !String(nodeArgs(recipe, f.ref, overrides).prompt ?? '').trim(),
        )?.ref
      : undefined
  const emptyPrompt = !!emptyPromptRef
  // Text and parameters marked as required in the app editor.
  const requiredEmptyFields =
    recipe && shape
      ? shape.fields.filter((f) => f.required && !String(nodeArgs(recipe, f.ref, overrides)[f.spec.key] ?? '').trim())
      : []
  const requiredEmpty =
    recipe && shape
      ? [
          ...shape.texts
            .filter((t) => t.required && !String(nodeArgs(recipe, t.ref, overrides).template ?? '').trim())
            .map((t) => t.label),
          ...requiredEmptyFields.map((f) => f.spec.label),
        ]
      : []
  const missing = shape
    ? [
        ...shape.slots.filter((s) => !s.optional && !values[s.key]?.length),
        ...(missingTalent ? [{ key: '__talent', label: '模特' } as TemplateSlot] : []),
        ...(emptyPrompt ? [{ key: '__prompt', label: '画面描述' } as TemplateSlot] : []),
        ...requiredEmpty.map((label, i) => ({ key: `__req${i}`, label }) as TemplateSlot),
      ]
    : []
  const graph = useMemo(() => {
    if (!recipe || shape?.blocked) return null
    try {
      const graph = compileTemplateApp(recipe, overrides, batchSlots, (m) =>
        m === 'image' ? prefs.imageModels[0] : m === 'video' ? prefs.videoModels[0] : undefined,
      )
      for (const slot of graph.slots) {
        if (slot.list && grouped.includes(slot.key)) slot.group_sizes = [values[slot.key].length]
      }
      return graph
    } catch {
      return null
    }
    // Derive batchSlots from values.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recipe, shape, overrides, values, prefs.imageModels, prefs.videoModels])

  const { estimate, estErr, retry } = useFlowEstimate(appId, graph, values, !readOnly && !missing.length && !uploading)

  if (restored && (!recipe || !shape) && (!shared || !access.isPending)) return <RestoreError id={restored.id} />
  if (!recipe || !shape) {
    return (
      <CoverWrap>
        <Crumb items={[{ label: '应用', to: '/apps' }, { label: '运行表单' }]} />
        <CoverHead
          title={shared ? access.isPending ? '正在加载共享版本' : '共享版本不可用，请检查授权' : '没有找到这个应用'}
          desc={
            <Link to="/apps" className="hover:underline">
              回到应用列表
            </Link>
          }
        />
      </CoverWrap>
    )
  }

  const setArg = (ref: string, key: string, v: any) => setOverrides((o) => ({ ...o, [ref]: { ...o[ref], [key]: v } }))
  const touch = (key: string) => setExampleSlots((l) => (l.includes(key) ? l.filter((k) => k !== key) : l))
  const addFiles = async (slot: TemplateSlot, files: FileList | File[]) => {
    const have = values[slot.key]?.length ?? 0
    const expected = slot.kind === 'video' ? 'video' : 'image'
    const all = Array.from(files)
    const matched = all.filter((f) => fileMediaKind(f) === expected)
    const rejected = all.length - matched.length
    const room = Math.max(0, slot.max - have)
    const list = matched.slice(0, room)
    if (rejected > 0) toast.error(`已忽略 ${rejected} 个格式不符的文件（需要${expected === 'video' ? '视频' : '图片'}）`)
    if (matched.length > room) toast.message(`${slot.label}最多 ${slot.max} 张，已截取前 ${room} 张`)
    if (!list.length) return
    touch(slot.key)
    setUploading((n) => n + list.length)
    for (let i = 0; i < list.length; i += 3) {
      const batch = list.slice(i, i + 3)
      await Promise.allSettled(
        batch.map(async (f) => {
          try {
            const up = await uploadFile(f, null, f.name)
            const v: FlowValue = {
              kind: expected,
              url: up.url,
              width: up.width ?? undefined,
              height: up.height ?? undefined,
              label: f.name,
            }
            setValues((m) => {
              const cur = m[slot.key] ?? []
              return cur.length >= slot.max ? m : { ...m, [slot.key]: slot.max === 1 ? [v] : [...cur, v] }
            })
          } catch (err: any) {
            toast.error(`${f.name} 上传失败：${err?.message || ''}`)
          } finally {
            setUploading((n) => n - 1)
          }
        }),
      )
    }
  }
  const pickInto = (slot: TemplateSlot, vals: FlowValue[]) => {
    touch(slot.key)
    setValues((m) => ({
      ...m,
      [slot.key]: slot.max === 1 ? vals.slice(0, 1) : [...(m[slot.key] ?? []), ...vals].slice(0, slot.max),
    }))
  }
  // Place imported product images in the first image upload field.
  const firstImageSlot = shape.slots.find((s) => s.kind === 'image')
  const onLinkImages = (vals: FlowValue[], title: string) => {
    if (!firstImageSlot) return
    pickInto(firstImageSlot, vals)
    toast.success(
      `已从「${title || '商品页'}」导入 ${Math.min(vals.length, firstImageSlot.max)} 张到「${firstImageSlot.label}」`,
    )
  }

  const items = batchSlots.length ? Math.max(...batchSlots.map(k => grouped.includes(k) ? 1 : values[k]?.length ?? 0)) : 1
  // Stay mode also submits immediately and retains settings afterwards.
  const start = async (stay = false) => {
    if (!graph || !canStart) return
    setStarting(true)
    try {
      const res = await createFlowRun({
        app_id: appId,
        title: `${recipe.name}${items > 1 ? ` · ${items} 张` : ''}`,
        graph,
        bindings: values,
        meta: {
          recipe_id: recipe.id,
          recipe_name: recipe.name,
          ...(presetId ? { brand_preset: presets.find((x) => x.id === presetId)?.name } : {}),
        },
      })
      if (!stay) {
        navigate(`/apps/runs/${res.id}`)
        return
      }
      const pos = res.queue_position ?? 0
      toast.success(
        pos === 1 ? '已加入队列：下一个开始' : pos > 1 ? `已加入队列：前面还有 ${pos - 1} 个，跑完自动开始` : '已开始运行',
        {
          action: { label: '查看', onClick: () => navigate(`/apps/runs/${res.id}`) },
        },
      )
      // Clear assets and keep the settings for the next item.
      setValues({})
      setExampleSlots([])
      listFlowRuns({ app_id: appId, limit: 5 })
        .then(setRuns)
        .catch(() => {})
    } catch (err: any) {
      toast.error(cleanError(err?.message) || '启动失败')
    } finally {
      setStarting(false)
    }
  }

  const openInCanvas = async () => {
    if (transferring || starting || uploading || items > 1 || (!graph && !shape.blocked)) return
    setTransferring(true)
    try {
      const doc = graph && buildBoardDoc({ graph }, { inputs: values, steps: null })
      const p = await createProject({ name: entry?.title ?? recipe.name })
      if (doc) await http.post(`/projects/${p.id}/canvas/save`, { canvas_json: doc })
      else useStudioUi.getState().setPendingRecipe(recipe.id)
      navigate(`/projects/${p.id}/workflow`)
    } catch (err: any) {
      toast.error(cleanError(err?.message) || '带入画布失败，表单已保留')
    } finally {
      setTransferring(false)
    }
  }

  const missingSlots = missing.filter((m) => !m.key.startsWith('__')).map((m) => m.label)
  const missingNote = [
    missingSlots.length ? `先上传「${missingSlots.join('、')}」` : '',
    missingTalent ? `${missingSlots.length ? '，' : '先'}选择模特` : '',
    emptyPrompt ? `${missingSlots.length || missingTalent ? '，' : '先'}写画面描述` : '',
    requiredEmpty.length
      ? `${missingSlots.length || missingTalent || emptyPrompt ? '，' : '先'}填「${requiredEmpty.join('、')}」`
      : '',
  ].join('')
  const canStart = !readOnly && !!graph && !!estimate && !transferring && !missing.length && !starting && uploading === 0
  const groups = groupByNode(recipe, shape.fields, overrides)
  const presetVals = presets.find((x) => x.id === presetId)?.metadata_json
  const isPreset = (ref: string, key: string) =>
    applied.includes(`${ref}.${key}`) && overrides[ref]?.[key] === presetVals?.[key as keyof BrandPresetValues]
  // Expand sections with missing talent, descriptions or other required values.
  const needsOpen = (ref: string) =>
    (missingTalent && shape.fields.some((f) => f.ref === ref && f.spec.type === 'talent')) ||
    emptyPromptRef === ref ||
    requiredEmptyFields.some((f) => f.ref === ref)
  const fieldsOf = (g: NodeGroup) => (
    <SwitchFields>
      {g.fields.map((f) => {
        const args = nodeArgs(recipe, g.ref, overrides)
        const full = f.spec.type === 'prompt'
        return (
          <FieldLabel
            key={f.spec.key}
            grouped={!!f.spec.display || f.spec.type === 'segment' || f.spec.type === 'toggle'}
            full={full || f.spec.display?.widget === 'ratio-grid'}
            label={
              <span className="flex items-baseline gap-1.5">
                {f.spec.label}
                {f.required ? <span className="font-normal text-hot">必填</span> : null}
                {isPreset(g.ref, f.spec.key) && (
                  <span className="font-normal text-mute" data-preset-tag>
                    品牌预设
                  </span>
                )}
              </span>
            }
            hint={
              full ? (
                <PromptLibrary current={String(args[f.spec.key] ?? '')} onInsert={(x) => setArg(g.ref, f.spec.key, x)} />
              ) : undefined
            }
          >
            <FormParam spec={f.spec} value={args[f.spec.key]} args={args} onChange={(v) => setArg(g.ref, f.spec.key, v)} />
          </FieldLabel>
        )
      })}
    </SwitchFields>
  )

  if (shape.blocked)
    return (
      <div className="cape">
        <div className="page">
          <AppHeading id={recipeId} title={recipe.name} />
          <div className="sheet col">
            <h2>在画布中准备</h2>
            <p>{shape.blocked}</p>
            <button className="action primary" disabled={transferring || shared || !!snapshot} onClick={openInCanvas}>
              在画布中打开
            </button>
          </div>
        </div>
      </div>
    )

  return (
    <div className="cape">
      <AppWorkBar onLock={setReadOnly} disabled={shared} app={appId} title={recipe.name} path={'/apps/t/' + encodeURIComponent(recipeId)}
        data={{ values, overrides }} restore={v => {
          if (v.values && Object.values(v.values).every(Array.isArray)) setValues(v.values)
          if (v.overrides && typeof v.overrides === 'object') setOverrides(v.overrides)
        }} />
      <div className="page">
        <AppHeading id={recipeId} title={recipe.name} run={'/apps/t/' + encodeURIComponent(recipeId)} form />
        <div className="split">
          <fieldset className="native trail-form" disabled={readOnly}>
            <PanelStack>
              {restored && <div className="row flex-wrap">
                <span>已复用任务参数和素材</span>
                {perItem && <select value={row} disabled={!!uploading || starting} aria-label={t('选择任务项')} onChange={e => {
                  const index = Number(e.target.value)
                  rowDrafts.current.set(row, { values, overrides })
                  const previous = rowDrafts.current.get(index)
                  setRow(index)
                  setValues(previous?.values ?? restored.items[index].inputs)
                  setOverrides(previous?.overrides ?? taskArgs(restored, restored.items[index].index))
                  setApplied([])
                  setPresetId(null)
                }}>{restored.items.map((item, i) => <option key={item.index} value={i}>
                  {itemRow(restored, item) ? t('表格第 {0} 行').replace('{0}', String(itemRow(restored, item)))
                    : t('第 {0} 项').replace('{0}', String(i + 1))}
                </option>)}</select>}
                <Link to={'/apps/runs/' + restored.id} className="underline">返回原任务</Link>
              </div>}
              {prefilled && (
                <div data-prefilled>
                  <DocNote className="mt-0">{`已带入${prefilled}，检查一下再开始。`}</DocNote>
                </div>
              )}
              <CoverPanel data-name="这次运行">
                <PanelHead
                  title={shape.slots.length ? '输入素材' : '创作要求'}
                  right={firstImageSlot && !shape.blocked ? <LinkImportButton onImages={onLinkImages} /> : undefined}
                />
                {shape.slots.map((slot) => (
                  <SlotBlock
                    key={slot.key}
                    slot={slot}
                    values={values[slot.key] ?? []}
                    uploading={uploading > 0}
                    exampleTag={exampleSlots.includes(slot.key)}
                    onAdd={(f) => void addFiles(slot, f)}
                    onRemove={(i) => {
                      touch(slot.key)
                      setValues((m) => ({ ...m, [slot.key]: (m[slot.key] ?? []).filter((_, j) => j !== i) }))
                    }}
                    onText={(text) => setValues((m) => ({ ...m, [slot.key]: text ? [{ kind: 'text', text }] : [] }))}
                    onPick={(vals) => pickInto(slot, vals)}
                    extra={
                      slot.kind === 'image' &&
                      !shape.blocked &&
                      slot === shape.slots.find((s) => s.kind === 'image') ? (
                        <button
                          type="button"
                          onClick={() => setBatchOpen(true)}
                          data-open-batch
                          className="flex w-fit items-center gap-1.5 text-xs text-mute hover:text-editor-text"
                        >
                          <FileSpreadsheet className="size-3.5" />
                          商品多、每个商品的文字不一样？用表格批量（Excel / CSV）
                        </button>
                      ) : undefined
                    }
                  />
                ))}

                {shape.texts.length > 0 && (
                  <FormBlock title="要填的文字" data-name="要填的文字">
                    {shape.texts.map((t) => (
                      <FieldLabel
                        key={t.ref}
                        full
                        label={
                          <span className="flex items-baseline gap-1.5">
                            {t.label}
                            {t.required ? <span className="font-normal text-hot">必填</span> : null}
                          </span>
                        }
                        hint={
                          <PromptLibrary
                            current={nodeArgs(recipe, t.ref, overrides).template ?? ''}
                            onInsert={(x) => setArg(t.ref, 'template', x)}
                          />
                        }
                      >
                        <textarea
                          value={nodeArgs(recipe, t.ref, overrides).template ?? ''}
                          rows={2}
                          onChange={(e) => setArg(t.ref, 'template', e.target.value)}
                          placeholder={t.hint || '输入这次要使用的文案'}
                          className={cn(textareaCls, 'min-h-[58px] font-normal')}
                        />
                      </FieldLabel>
                    ))}
                  </FormBlock>
                )}

                {groups.length > 0 && (
                  <FormBlock
                    title={groups.length === 1 ? '生成参数' : '节点参数'}
                    right={
                      presets.length ? (
                        <span className="flex items-center gap-1.5">
                          <FieldSelect
                            aria-label="品牌预设"
                            className="w-[150px]"
                            value={presetId ?? ''}
                            onChange={choosePreset}
                            options={[
                              { value: '', label: '使用模板默认值' },
                              ...presets.map((p) => ({
                                value: p.id,
                                label: `${p.name}${p.metadata_json?.is_default ? '（默认）' : ''}`,
                              })),
                            ]}
                          />
                          <button
                            type="button"
                            onClick={() => setPresetsOpen(true)}
                            className="text-xs text-mute hover:text-editor-text"
                          >
                            管理
                          </button>
                        </span>
                      ) : groups.length > 1 ? (
                        '使用模板默认值'
                      ) : undefined
                    }
                    data-name="节点参数"
                  >
                    {groups.length === 1
                      ? fieldsOf(groups[0])
                      : groups.map((g) => (
                          <FormCollapse
                            key={g.ref}
                            defaultOpen={needsOpen(g.ref) || g === groups[0]}
                            summary={
                              <>
                                {g.name} · {g.fields.length} 项
                                {g.free && <span className="font-normal text-mute">本地处理 · 不耗额度</span>}
                              </>
                            }
                          >
                            {fieldsOf(g)}
                          </FormCollapse>
                        ))}
                  </FormBlock>
                )}

                <SubmitBar
                  title={
                    estimate ? (
                      <>
                        预计 约 {estimate.credits ? formatCredits(estimate.credits) : formatCost(estimate.total_usd, false)}{' '}
                        积分
                      </>
                    ) : (
                      <span className="text-[13px] font-[650] text-mute">
                        {estErr || missingNote || (shape.blocked ? '只能在画布里运行' : '正在估算…')}
                      </span>
                    )
                  }
                  caption={
                    estimate
                      ? `约 ${Math.max(1, Math.round(estimate.minutes))} 分钟${estimate.items > 1 ? ` · ${estimate.items} 项` : ''} · 上限 ${formatCost(estimate.max_cost_usd)} · 提交后可在任务中查看进度`
                      : '提交后可在任务中查看进度'
                  }
                >
                  {estErr && (
                    <Button variant="outline" onClick={retry}>
                      重新估价
                    </Button>
                  )}
                  <Button
                    variant="outline"
                    disabled={transferring || starting || !!uploading || !graph || items > 1 || !!snapshot}
                    onClick={openInCanvas}
                  >
                    <Hash />
                    带入画布
                  </Button>
                  <Button
                    variant="outline"
                    disabled={!canStart}
                    onClick={() => void start(true)}
                    title="提交到服务端队列，留在这页继续配下一个（每人同时跑 2 个，其余排队自动开始）"
                  >
                    <Clock3 />
                    运行并留在此页
                  </Button>
                  <Button disabled={!canStart} onClick={() => void start()}>
                    {starting ? <Loader2 className="animate-spin" /> : <Play />}开始运行
                  </Button>
                </SubmitBar>
              </CoverPanel>
              <p className="px-1 text-[11px] leading-[1.6] text-faint">
                {items > 1 ? '批量任务请在运行后逐项带入画布。' : '带入画布会保留素材和参数，不会自动运行。'}
                运行费用以实际结算为准。
              </p>
            </PanelStack>
          </fieldset>
          <div className="col">
            {entry && (
              <div className="sheet col">
                <div className="between">
                  <h2>参考效果</h2>
                  <span className="tag">{entry.category}</span>
                </div>
                <Cover pic={entry.picture} square badge="素材示例" />
                <small>示例用于说明画面方向，实际输出取决于上传素材和参数。</small>
              </div>
            )}
            <div className="native">
              <PanelStack>
                <OutputSummary recipe={recipe} overrides={overrides} items={items} />
                <CoverPanel pad>
                  <PanelTitle>流程</PanelTitle>
                  <StepChips
                    steps={recipe.nodes
                      .filter((n) => n.tool !== 'prompt_template' || !n.links.length)
                      .map((n) =>
                        n.tool === 'prompt_template' && !n.links.length
                          ? `填写${n.name || '文字'}`
                          : n.name || OP_BY_TOOL[n.tool]?.title || n.ref,
                      )}
                  />
                </CoverPanel>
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
                          label={r.title}
                          meta={<span className="mono">{formatCost(r.cost_usd)}</span>}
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

        <TableBatchDialog
          open={batchOpen}
          onOpenChange={setBatchOpen}
          recipe={recipe}
          shape={shape}
          appId={appId}
          baseValues={values}
          perItemUsd={estimate?.per_item_usd}
          compile={(slots) => {
            try {
              return compileTemplateApp(recipe, overrides, slots, (m) =>
                m === 'image' ? prefs.imageModels[0] : m === 'video' ? prefs.videoModels[0] : undefined,
              )
            } catch {
              return null
            }
          }}
        />
        <BrandPresetsDialog
          open={presetsOpen}
          onOpenChange={(o) => {
            setPresetsOpen(o)
            if (!o && presetId) choosePreset(presetId) // Reapply an edited preset.
          }}
        />
      </div>
    </div>
  )
}

interface NodeGroup {
  ref: string
  name: string
  free: boolean
  fields: TemplateField[]
}

/**
 * Group exposed parameters by node in recipe order and omit fields that do not apply to the selected
 * mode.
 */
function groupByNode(recipe: Recipe, fields: TemplateField[], overrides: Record<string, Record<string, any>>): NodeGroup[] {
  return recipe.nodes
    .map((n) => {
      const args = nodeArgs(recipe, n.ref, overrides)
      return {
        ref: n.ref,
        name: n.name || OP_BY_TOOL[n.tool]?.title || n.ref,
        free: !!OP_BY_TOOL[n.tool]?.free,
        fields: fields.filter((f) => f.ref === n.ref && (!f.spec.when || f.spec.when(args))),
      }
    })
    .filter((g) => g.fields.length)
}

/**
 * Derive the output summary from current settings and show examples in two columns, or a format diagram
 * when no sample exists.
 */
function OutputSummary({
  recipe,
  overrides,
  items,
}: {
  recipe: Recipe
  overrides: Record<string, Record<string, any>>
  items: number
}) {
  const specs = recipeOutputs(recipe, (ref) => nodeArgs(recipe, ref, overrides))
  const ex = RECIPE_EXAMPLES[recipe.id]
  const outs = ex?.outputs ?? []
  const kind = specs[0]?.kind
  const BpIcon =
    kind === 'video' ? Clapperboard : kind === 'long' ? Rows3 : kind === 'slides' || kind === 'doc' ? LayoutGrid : ImageIcon
  const caps = outputCaptions(recipe, outs.length)
  return (
    <CoverPanel pad>
      <PanelTitle
        right={
          <Chip className="max-w-[220px] truncate">
            {outputsLabel(specs)}
            {items > 1 ? ` · ${items} 项` : ''}
          </Chip>
        }
      >
        将产出
      </PanelTitle>
      {outs.length ? (
        <ExampleImages
          cols={outs.length > 1 ? 2 : 1}
          imgClassName={cn('max-h-[175px]', kind === 'long' && 'object-top')}
          items={outs
            .slice(0, 4)
            .map((src, i) => ({ src, caption: caps[i], position: kind === 'long' ? '50% 0%' : undefined }))}
        />
      ) : (
        <Blueprint items={[{ icon: <BpIcon />, label: blueprintLabel(specs) }]} caption="输出规格示意" />
      )}
      {items > 1 && <p className="mt-2 text-xs text-mute">批量上传框里每张图单独跑一项，顺序就是输出顺序。</p>}
    </CoverPanel>
  )
}
