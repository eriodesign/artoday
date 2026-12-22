import { appWorkURL, useTeamQuery, workPath, type WorkDetail } from '@/api/work'
import { fileIdentity } from '@/lib/workDraft'
import { AppWorkBar } from '@/components/work/AppWorkBar'
import { LookbookEditor, ShotList, useShootPlan } from '@/components/market/LookbookEditor'
import { isLookbook, lookCount, lookRoles, lookZone, poseZone, outfitInputs, switchWigPlan, type Look } from '@/lib/lookbook'
import { wigInputs } from '@/lib/wigTryon'
import { rendererFor } from '@/lib/marketRenderers'
import { shotAt } from '@/lib/shotSpecs'
import { useMediaQuery } from '@/lib/useMediaQuery'
import { isMediaPreset } from '@/lib/mediaRouting'
import { SketchPad } from '@/components/ui/SketchPad'
import { Download, PencilLine } from 'lucide-react'
import { PanoramaEditor } from '@/components/market/PanoramaEditor'
import { StoryEditor } from '@/components/market/StoryEditor'
import { CurveEditor } from '@/components/market/CurveEditor'
import { ShotEditor } from '@/components/market/ShotEditor'
import { LetteringPicker } from '@/components/market/LetteringPicker'
import { supportsLettering } from '@/lib/displayLettering'
import { PlacementPicker } from '@/components/market/PlacementPicker'
import { DraftTextarea } from '@/components/ui/DraftField'
import * as Dialog from '@radix-ui/react-dialog'
import { useMarketDraft } from '@/components/market/useMarketDraft'
import { DetailProgress, DetailStrategy } from '@/components/market/DetailStrategy'
import { useT } from '@/stores/locale'
import { marketPlanText, frameValue, canRemakeFrame, restoreMarketFrame, restoreMarketLook, editMarketImage, outfitResults, marketSessionKey, readMarketDraft, restoreMarketPlacement, restoreMarketRun, restoreOutfit, restoreProof, type ResumedState, type MarketState } from '@/lib/marketSession'
import { editorDraftScope, editorKey, editorRoute, editImagePath, marketPath } from '@/lib/marketEditor'
import { workspaceRequest } from '@/stores/workspacePrefs'
import { useConfirm } from '@/components/ui/confirm'
import { SchemaField } from '@/components/market/SchemaField'
import { AnimatedEmpty } from '@/components/AnimatedEmpty'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router-dom'
import { ArrowLeft, ArrowRight, PanelsTopLeft, Sparkles, X, RotateCcw, ChevronRight, Loader2 } from 'lucide-react'
import { useQuery } from '@tanstack/react-query'
import { marketDraft, saveMarketBoard } from '@/lib/marketBoard'
import { createFlowRun, type CreateFlowRun, getFlowRun, listFlowRuns, waitForRun, type FlowRun, type FlowValue } from '@/api/flows'
import { AssetPicker, assetToValue } from '@/components/library/AssetPicker'
import { toast } from '@/lib/toast'
import { SlotBlock } from '@/components/flows/FormBits'
import { useFlowEstimate } from '@/components/flows/useFlowEstimate'
import { WigEditor } from '@/components/market/WigEditor'
import { CreationFields } from '@/components/market/CreationFields'
import { ModelPicker } from '@/components/studio/ModelPicker'
import { MarketIntro } from '@/components/market/MarketIntro'
import { marketFrames, type MarketFrame } from '@/lib/marketFrames'
import { InputPreviewCanvas } from '@/components/market/InputPreviewCanvas'
import { canvasInputTarget, previewRequest, type CanvasSource } from '@/lib/marketCanvas'
import { MarketHistory, MarketRun, useMarketOutput } from '@/components/market/MarketRun'
import { History, Scan, Images, SlidersHorizontal, Layers3 } from 'lucide-react'
import { MarketPreview } from '@/components/market/MarketPreview'
import { OutfitRanges } from '@/components/market/OutfitRanges'
import { trailApps } from '@/components/market/Trail'
import { formatCredits } from '@/components/CreditsButton'
import { isHexColor } from '@/lib/productColors'
import { cloneInputs, formSpecs, imageCount, isDetail, outfitComparison, plans, selectedPlacements, type Assets, type Fields } from '@/lib/marketKit'
import { batch, checkMarketInputs, compileMarket, editAction, inputLabel, outfitPreset, posePreset, parseScreens, review, selectedEditPreset, slots, marketIssue } from '@/lib/marketFlow'
import { detailReferenceFrame } from '@/lib/productDetail'
import { imageSrc } from '@/lib/imageUrl'
import { fileMediaKind, uploadFile } from '@/lib/media'
import { imageSizeLabel, marketResolutions } from '@/lib/modelCaps'
import { costCredits, findModel, formatCost } from '@/lib/models'
import { cleanError } from '@/lib/brand'
import { buildBoardDoc } from '@/lib/runToBoard'
import { modelZone, people } from '@/lib/talentPack'
import { ModelSlot, TalentPhotoButton } from '@/components/market/ModelSlot'
import { hasModelZone, splitTalentInputs } from '@/lib/talentApps'
import { marketInitial } from '@/lib/marketInitial'
import { studioActions } from '@/lib/studioActions'
import { useStudioUi } from '@/stores/studioUi'
import { useAuthStore } from '@/stores/auth'
import { useBillingStore } from '@/stores/billing'
import { useBoardStore } from '@/stores/board'
import { useEngineStore } from '@/stores/engine'
import { useStudioStore } from '@/stores/studio'

type Props = { id: string; restored?: ResumedState; originalRun?: FlowRun; feature?: string; intro?: boolean; pending?: FlowRun; inputs?: string[]; close?: () => void }
type Handoff = { key: string; form: MarketState; scroll: number }

function currentPrefill(id: string, canvas: boolean) {
  const form = useStudioUi.getState().pendingForm
  if (form?.recipeId !== id) return
  if (canvas ? form.canvasProjectId === useBoardStore.getState().projectId : !form.canvasProjectId) return form
}

function initial({ id, feature, pending, inputs, close }: Props) {
  const spec = formSpecs.get(id)!
  const editor = spec.renderer === 'editor'
  const f = marketInitial(id)
  const prefill = !pending && currentPrefill(id, !!close)
  if (prefill && prefill.overrides.image?.detail) Object.assign(f, prefill.overrides.image.detail)
  if (feature) Object.assign(f, editorRoute(feature)?.fields)
  const assets: Assets = {}
  if (pending) {
    Object.assign(f, pending.meta?.input)
    for (const [zone, keys] of Object.entries(f.assetRoles) as [string, string[]][]) {
      assets[zone === 'auxiliary' ? 'aux' : zone] = keys.flatMap((key) => pending.items[0].inputs[key] || [])
    }
    f.confirmed = parseScreens(marketPlanText(pending), f.imageCount)
  } else if (inputs) {
    const values = inputs.flatMap((key): FlowValue[] => {
      const el = useBoardStore.getState().get(key)
      const talent = (spec.renderer === 'wig' || hasModelZone(id)) && el?.kind === 'image' && el.meta?.talent
      return el?.kind === 'image' ? [{ kind: 'image', url: el.url, width: el.naturalW, height: el.naturalH,
        ...(talent ? { talent_id: talent.id, view: talent.view, group: talent.group, role: 'character' } : {}) }] : []
    })
    if (editor && values.length > 1) f.singleEditSubMode = 'batch'
    if (id === 'clone_detail') Object.assign(assets, cloneInputs(values))
    else if (spec.renderer === 'lookbook') Object.assign(assets, outfitInputs(values))
    else if (spec.renderer === 'wig') {
      Object.assign(assets, wigInputs(values))
      if (assets.aux.length) f.wardrobe = 'reference'
    } else if (spec.assets.length) {
      // Send library talent views to the person slot and keep them separate from product photos.
      const { people, rest } = splitTalentInputs(id, values)
      if (people.length) assets.model = people
      assets.primary = rest.slice(0, slots(spec, f)[0].max)
    }
  } else if (!close) {
    if (prefill) {
      Object.assign(assets, prefill.values)
      if (editor && assets.primary?.length > 1) f.singleEditSubMode = 'batch'
      const args = prefill.overrides.image
      if (editor && args?.editPreset === 'pose') {
        Object.assign(f, editorRoute('pose')!.fields, { poseFraming: args.poseFraming ?? f.poseFraming })
      } else if (editor && args?.editPreset === 'outfit') {
        f.editPreset = 'outfit'
        f.prompt = spec.editPresets![spec.presetArt!.outfit.title]
        if (args.outfitMode === 'compare') {
          f.outfitMode = 'compare'
          f.outfitScene = args.outfitScene ?? 'auto'
        }
      } else if (editor && assets.aux?.length) f.singleBatchUseRefs = true
      if (args?.aspect_ratio && spec.ratios.includes(args.aspect_ratio)) f.aspectRatio = args.aspect_ratio
      if (args?.count && Array.isArray(spec.counts) && spec.counts.includes(args.count)) f.imageCount = args.count
      if (spec.renderer === 'story' && args?.scenePerShot) {
        f.frames = f.frames.map((frame: Fields, i: number) => i < f.imageCount ? { ...frame, aux: 'own' } : frame)
      }
      if (args && spec.imageEdit) {
        if (args.resolution) f.resolution = args.resolution
        if (args.subject) f.subject = args.subject
        if (id === 'product_recolor' && isHexColor(args.targetColor)) f.targetColor = args.targetColor
        if (args.instruction && spec.fields.some((field) => field.n === 'notes')) f.notes = args.instruction
      } else if (spec.renderer === 'story' && args?.prompt) f.story = args.prompt
      else if (args?.instruction || args?.prompt) f[rendererFor(spec).directPrompt ? 'prompt' : 'styleInput'] = args.instruction || args.prompt
    }
  }
  return { f, assets }
}

function addToBoard(compiled: ReturnType<typeof compileMarket>) {
  const { recipe, request } = compiled
  const st = useBoardStore.getState()
  const slotIds: Record<string, string> = {}
  const x = Math.max(st.viewCenter.x, ...st.elements.map((el) => el.x + el.w + 120))
  let y = st.viewCenter.y
  for (const [key, [v]] of Object.entries(request.bindings)) {
    const prior = useBoardStore.getState().elements.find((el) => el.kind === 'image' && el.url === v.url && (!v.talent_id || el.meta?.talent?.id === v.talent_id))
    if (prior) { slotIds[key] = prior.id; continue }
    const id = st.newId()
    const h = 320 * (v.height || 1024) / (v.width || 1024)
    st.addElements([{ id, kind: 'image', label: st.nextLabel('image'), url: v.url!, x, y, w: 320, h,
      naturalW: v.width || 1024, naturalH: v.height || 1024, createdAt: Date.now(),
      ...(v.talent_id ? { meta: { op: 'upload' as const, createdAt: Date.now(), talent: { id: v.talent_id, view: v.view, group: v.group } } } : {}) }])
    slotIds[key] = id
    y += h + 70
  }
  return studioActions.applyRecipe(recipe, { slotIds, inputIds: Object.values(slotIds) })
}

function analysisFields(stage: string, text: string) {
  if (stage === 'selling_point') return { subTitle: text }
  if (stage === 'master_analysis') return { skuFixedContent: text }
  if (stage === 'variant_comparison') return { skuVariantCopy: text }
  const names: Record<string, string> = stage === 'analysis'
    ? { 产品名称: 'mainTitle', 视觉风格: 'styleInput', 核心卖点: 'subTitle', 节日主题: 'festival', 价格标签: 'priceTag', 促销活动: 'promotion', 其他元素: 'featureGroupText' }
    : { 产品名称: 'skuProductName', 母版文案: 'skuCopy', 规格参数: 'skuSpecs' }
  const patch: Fields = {}
  for (const line of text.replaceAll('**', '').split('\n')) {
    const [, key, value] = line.match(/([^：:\s]+)[：:]\s*(.+)/) ?? []
    if (names[key] && value?.trim()) patch[names[key]] = value.trim()
  }
  if (!Object.keys(patch).length) throw new Error('未能识别分析结果，请手动填写')
  return patch
}

export function MarketDialog() {
  const dialog = useStudioUi((s) => s.marketDialog)
  const close = () => useStudioUi.setState({ marketDialog: null })
  if (!dialog) return null
  return <Dialog.Root open onOpenChange={(open) => { if (!open) close() }}>
    <Dialog.Portal>
      <Dialog.Overlay className="fixed inset-0 z-50 bg-black/40" />
      <Dialog.Content className="mk-overlay" aria-describedby={undefined}
        onPointerDownOutside={(e) => e.preventDefault()} onDrop={(e) => e.stopPropagation()}
        onPaste={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
        <Dialog.Title className="sr-only">配置应用</Dialog.Title>
        <MarketForm key={dialog.id} {...dialog} close={close} />
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
}

const emptyBindings = {}
export default function MarketForm(props: Props) {
  const [params] = useSearchParams()
  const handoff = useRef<Handoff | null>(null)
  const original = props.originalRun?.meta?.stage === 'image' ? props.originalRun : undefined
  const [showOriginal, setShowOriginal] = useState(true)
  const output = !props.close && /^[a-zA-Z0-9_-]+$/.test(params.get('run') || '') ? params.get('run')
    : showOriginal ? original?.id ?? null : null
  const query = useMarketOutput(props.id, output, original)
  // An explicit result link owns a separate draft. Switching tabs or submitting
  // within this form keeps the current draft and the in-flight canvas mounted.
  const tabChange = useRef<{ output: string | null; origin: string | null } | null>(null)
  const entryRun = tabChange.current?.output === output ? tabChange.current.origin : output
  const user = useAuthStore((s) => s.user?.id)
  const space = workspaceRequest()?.headers['X-Workspace-ID'] || ''
  const project = props.close ? useBoardStore.getState().projectId || '' : ''
  const proof = !props.restored && !props.pending && !props.close && params.has('proof')
  const continuation = !proof && !props.restored && props.id === 'single' && props.feature === 'custom' && params.has('source')
  const step = continuation ? params.get('step') || '' : ''
  const reuse = !props.restored && !props.pending && !props.close ? params.get(proof ? 'proof' : continuation ? 'source' : 'reuse') || '' : ''
  const format = !proof && reuse ? params.get('placement') : null
  const outfit = !proof && reuse ? params.get('outfit') : null
  const frame = !proof && reuse ? params.get('frame') : null
  const look = !proof && reuse ? params.get('look') : null
  const validReuse = /^[a-zA-Z0-9_-]+$/.test(reuse)
  const spec = formSpecs.get(props.id)!
  const sourceKey = continuation ? JSON.stringify([reuse, 'image', step])
    : frame != null ? JSON.stringify([reuse, 'frame', frame])
    : look != null ? JSON.stringify([reuse, 'look', look])
    : outfit != null ? JSON.stringify([reuse, 'outfit', outfit])
    : format == null ? reuse : JSON.stringify([reuse, format])
  const draftScope = editorDraftScope(props.feature, sourceKey, entryRun)
  const session = user && !props.restored && !props.pending && !proof ? marketSessionKey(user, space, props.id, project, props.inputs ?? [], draftScope) : ''
  const source = useQuery({
    queryKey: ['market-reuse', user, space, props.id, sourceKey, proof],
    queryFn: async ({ signal }): Promise<ResumedState> => {
      const run = await getFlowRun(reuse, signal)
      if (continuation) return editMarketImage(spec, run, step)
      if (frame != null) return restoreMarketFrame(spec, run, frame)
      if (look != null) return restoreMarketLook(spec, run, look)
      if (outfit != null) return restoreOutfit(spec, run, outfit)
      if (format != null) return restoreMarketPlacement(spec, run, format)
      return proof ? restoreProof(spec, run) : restoreMarketRun(spec, run)
    },
    enabled: validReuse, retry: false, refetchOnWindowFocus: false,
  })
  if ((reuse || continuation) && !source.data) return <div className="mk-reuse-state">
    {!validReuse || source.isError ? <>
      <p role="alert">{continuation ? '未能读取这张成图，请返回原任务重新选择' : frame != null ? '未能恢复原图，请从原任务重新选择'
        : outfit != null || look != null ? '未能恢复这套服装，请从原任务重新选择'
        : format != null ? '未能恢复这张推广图，请从原任务重新选择' : '未能读取原任务的参数或素材'}</p>
      {validReuse && (look != null || outfit != null || format != null || frame != null) &&
        <Link className="mk-secondary" to={'/apps/t/' + props.id + '?run=' + reuse}>返回原任务</Link>}
      {validReuse && <button className="mk-secondary" onClick={() => source.refetch()}>重新读取</button>}
    </>
      : <><Loader2 className="animate-spin" size={22} />正在读取任务参数…</>}
    <Link to={props.feature ? '/apps/edit/' + props.feature : marketPath(props.id)}>返回应用表单</Link>
  </div>
  // A pasted result URL may have no local draft. Resolve the original tool
  // before mounting the editor, using the very same query as the live board.
  if (output && !reuse && entryRun === output && query.isPending) {
    return <div className="mk-reuse-state"><Loader2 className="animate-spin" size={22} />正在读取任务…</div>
  }
  const saved = query.data?.meta?.input
  if (output && !reuse && props.id === 'single' && saved && editorKey(saved) !== props.feature) {
    return <Navigate replace to={{ pathname: marketPath('single', saved), search: params.toString() }} />
  }
  const bound = query.data
  if (output && bound?.work_id && bound.instance_id && (params.get('work') !== bound.work_id || params.get('instance') !== bound.instance_id)) {
    return <Navigate replace to={{ search: new URLSearchParams({ run: output, work: bound.work_id, instance: bound.instance_id }).toString() }} />
  }
  return <FormEditor output={output} query={query} key={proof ? JSON.stringify([user, space, props.id, reuse]) : session || props.originalRun?.id || props.pending?.id}
    {...props} session={session} reuse={props.restored ?? (reuse ? source.data : undefined)} handoff={handoff}
    keepDraft={next => {
      setShowOriginal(false)
      tabChange.current = { output: next, origin: entryRun }
    }} />
}

function FormEditor(props: Props & { output: string | null; query: ReturnType<typeof useMarketOutput>; session: string; reuse?: ResumedState; handoff: React.MutableRefObject<Handoff | null>; keepDraft: (next: string | null) => void }) {
  const { id, close, pending, session, reuse } = props
  const t = useT()
  const spec = formSpecs.get(id)!
  const editor = spec.renderer === 'editor'
  const wig = spec.renderer === 'wig'
  const app = trailApps.get(id)!
  const navigate = useNavigate()
  const panel = useRef<HTMLDivElement>(null)
  const [params, setParams] = useSearchParams()
  const [readOnly, setReadOnly] = useState(false)
  const { output, query } = props
  const original = props.originalRun?.id
  const [latest, setLatest] = useState(output)
  useEffect(() => { if (output) setLatest(output) }, [output])
  const run = query.data
  const target = !!params.get('work') && !!params.get('target')
  const { data: teamWork } = useTeamQuery<WorkDetail>(workPath(run?.work_id || ''), !!run?.work_id)
  const active = run?.status === 'running' || run?.status === 'queued'
  const [preparing, setPreparing] = useState<CanvasSource>()
  const [submitted, setSubmitted] = useState<{ id: string; frames: MarketFrame[]; request: CreateFlowRun }>()
  const showIntro = props.intro && !editor
  const [page, show] = useState<'guide' | 'inputs' | 'history' | 'form' | 'plan'>(showIntro ? 'guide' : close || reuse || pending ? 'inputs' : 'form')
  const narrow = useMediaQuery('(max-width: 900px)')
  const [mobileForm, setMobileForm] = useState(!showIntro)
  const switchPage = (tab: typeof page, runId?: string, gallery = false) => {
    show(tab)
    setMobileForm(tab === 'form')
    if (close || (!output && !runId)) return
    const next = new URLSearchParams(window.location.search)
    if (runId && next.has('target')) {
      next.delete('target')
      next.delete('rendition')
      next.delete('parent')
    }
    if (runId) next.set('run', runId)
    else next.delete('run')
    if (runId && gallery) next.set('view', 'gallery')
    else next.delete('view')
    props.keepDraft(runId || null)
    setParams(next, { replace: true, preventScrollReset: true })
  }
  const [ask, confirmDialog] = useConfirm()
  const [setup] = useState(() => {
    const prefilled = !reuse && !!currentPrefill(id, !!close)
    const transfer = props.handoff.current?.key === props.feature ? props.handoff.current : null
    // When switching to transfer mode explicitly, preserve new uploads over stale sessionStorage drafts.
    const draft = !((wig || spec.renderer === 'lookbook') && (reuse?.frameNumber || reuse?.lookNumber || reuse?.proof)) && !params.has('work') && !prefilled && !transfer && readMarketDraft(session, spec)
    let start = reuse || initial(props)
    if (run && !draft && !reuse && !prefilled && !pending && !transfer && run.meta?.input?.assetRoles) {
      try { start = restoreMarketRun(spec, run) } catch { /* Legacy runs can still be viewed. */ }
    }
    if (reuse?.frameNumber && draft) {
      draft.f.imageCount = 1
      const zone = id === 'clone_detail' ? 'aux' : 'primary'
      draft.assets[zone] = draft.assets[zone]?.slice(0, 1) || []
    }
    if (reuse?.placement && draft) {
      // Even an outdated browser draft can only edit this one delivery.
      Object.assign(draft.f, { multiPlacement: true, placements: [reuse.placement.id], imageCount: 1, aspectRatio: reuse.placement.ratio })
    }
    if (editor) {
      const matched = draft && (!props.feature || editorKey(draft.f) === props.feature)
      const auto = !transfer && matched && (props.feature || reuse) && (!reuse?.outfitNumber ||
        (draft.f.imageCount === 1 && (draft.assets.primary?.length ?? 0) <= 1 && (draft.assets.aux?.length ?? 0) <= 1))
      const seed = auto ? draft : transfer?.form || start
      return { start, seed, restored: !!auto, imported: prefilled || !!transfer, scroll: transfer?.scroll,
        available: !props.feature && !reuse && !transfer && draft || null }
    }
    return { start, seed: draft || start, restored: !!draft, imported: prefilled, available: null }
  })
  const { seed } = setup
  const isolated = !!(reuse?.outfitNumber || reuse?.frameNumber || reuse?.remake)
  const [fields, update] = useState(seed.f)
  const models = useEngineStore((s) => s.models)
  const images = models.filter((m) => m.modality === 'image')
  const selectedImage = findModel(images, fields.modelId)
  // Keep the user's preferred tier when temporarily switching to a limited model.
  // Compile, quote and save the same effective fields, even on draft restoration.
  const resolutions = marketResolutions(selectedImage, fields.modelId)
  const retired = props.restored && fields.modelId === seed.f.modelId && fields.resolution === seed.f.resolution &&
    !resolutions.includes(fields.resolution)
  const resolution = retired || resolutions.includes(fields.resolution) ? fields.resolution : resolutions[0]
  const f = useMemo(() => resolution === fields.resolution ? fields : { ...fields, resolution }, [fields, resolution])
  const [assets, setAssets] = useState(seed.assets)
  const draft = useMarketDraft(params.has('work') ? '' : session, setup.start, seed, { f, assets }, setup.restored, setup.imported)
  const standalone = editor && !close && !pending
  const feature = standalone ? editorKey(f) : ''
  const title = feature && (props.feature || feature !== 'custom') ? editorRoute(feature)!.title : app.title
  useLayoutEffect(() => {
    props.handoff.current = null
    if (panel.current && setup.scroll != null) panel.current.scrollTop = setup.scroll
  }, [setup])
  // Keep the bare entry blank on a fresh visit. The first edit gives it a
  // concrete URL, without remounting the textarea on the first keystroke.
  useLayoutEffect(() => {
    if (!standalone || props.feature === feature || output) return
    if (!props.feature && !reuse && !setup.imported && fields === seed.f && assets === seed.assets) return
    navigate({ pathname: marketPath(id, f), search: params.toString() }, { replace: true, preventScrollReset: true })
  }, [standalone, feature, props.feature, fields, f, assets, output, reuse, setup, seed, id, navigate, params])
  const [available, setAvailable] = useState(setup.available)
  const customPrompt = useRef('')
  const [busy, setBusy] = useState('')
  const [drawing, setDrawing] = useState(false)
  const lifetime = useRef<AbortController | null>(null)
  useEffect(() => {
    const controller = new AbortController()
    lifetime.current = controller
    return () => controller.abort()
  }, [])
  const [error, setError] = useState('')
  const initialPhase = reuse?.first ? 'first' : reuse?.proof
  const [storedPhase, setPhase] = useState<'first' | FlowValue | undefined>(initialPhase)
  const [decisionRun, setDecisionRun] = useState(pending)
  const [parent, setParent] = useState(pending?.id || reuse?.reviewId)
  const [slices, setSlices] = useState(3)
  const userId = useAuthStore((s) => s.user?.id)
  const workspace = workspaceRequest()?.headers['X-Workspace-ID']
  const reset = async () => {
    if (busy || !await ask({ title: '重置本次填写的内容？', confirm: '重置表单', danger: true })) return
    draft.clear()
    setAvailable(null)
    customPrompt.current = ''
    update(setup.start.f)
    setAssets(setup.start.assets)
    setSlices(3)
    setPhase(initialPhase)
    setError('')
    setParent(reuse?.reviewId)
    switchPage('form')
    panel.current?.scrollTo({ top: 0 })
  }
  const billing = useBillingStore((s) => s.summary)
  useEffect(() => {
    if (!f.confirmed) return
    const onBeforeUnload = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = '' }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  }, [f.confirmed])
  useEffect(() => {
    void useEngineStore.getState().load()
    const ui = useStudioUi.getState()
    if (!reuse && !pending && currentPrefill(id, !!close)) ui.setPendingForm(null)
  }, [id, close, pending, reuse])
  const history = useQuery({ queryKey: ['market-history', userId, workspace, id], queryFn: () => listFlowRuns({ app_id: 'market:' + id, limit: 12 }), enabled: !close && !output && page === 'history',
    refetchInterval: ({ state }) => state.data?.some((r) => r.status === 'queued' || r.status === 'running') ? 5000 : false,
  })
  const switchEditor = (next: Fields) => {
    if (!standalone || isolated || editorKey(next) === feature) return false
    props.handoff.current = { key: editorKey(next), form: { f: next, assets }, scroll: panel.current?.scrollTop || 0 }
    navigate({ pathname: marketPath(id, next), search: params.has('work') ? params.toString() : '' }, { preventScrollReset: true })
    return true
  }
  const set = (key: string, value: any) => {
    setError('')
    if (standalone && ['singleEditSubMode', 'action', 'singlePromptMode', 'outfitMode'].includes(key) &&
      switchEditor({ ...f, [key]: value, ...(key === 'outfitMode' ? { imageCount: 1 } : {}) })) return
    update((prev) => ({ ...prev, [key]: value, ...(wig && key === 'scenes' ? { imageCount: 1 + value.length } : {}) }))
  }
  const applyPreset = (patch: Fields) => {
    setError('')
    if (editor) {
      if (selectedEditPreset(spec, f) === 'custom') customPrompt.current = f.prompt
      if (patch.editPreset === 'custom') patch = { ...patch, prompt: customPrompt.current }
      if (switchEditor({ ...f, ...patch })) return
    }
    update(prev => ({ ...prev, ...patch }))
    if (!output && page === 'guide') switchPage('form')
  }
  const lookbook = isLookbook(spec, f)
  const shoot = useShootPlan(spec, f, assets, looks => {
    setError('')
    update(prev => ({ ...prev, looks, imageCount: lookCount({ looks }) }))
  }, setAssets, !!busy || readOnly, isolated)
  const switchMode = (enabled: boolean) => {
    if (enabled === lookbook) return
    setError('')
    const next = switchWigPlan(fields, assets, enabled)
    update(next.f)
    setAssets(next.assets)
    switchPage(enabled ? 'plan' : 'form')
    setMobileForm(true)
  }
  const n = imageCount(id, f, assets)
  const allowProof = !close && !isolated && !params.has('work')
  const phase = wig && !lookbook && !storedPhase && allowProof && n > 1 && f.proofFirst ? 'first' : storedPhase
  const wigProof = wig && phase && phase !== 'first' ? phase : undefined
  const compare = outfitComparison(spec, f)
  const guidedChoice = (key: 'outfitMode' | 'poseFraming') => {
    const field = spec.fields.find(item => item.n === key)
    if (!field?.o) return null
    return <div className="mk-field">
      <SchemaField name={key} label={field.label!} type="choice" columns={field.columns}
        options={field.o.map(v => [v, field.labels?.[v] ?? v])} value={f[key]} change={v => set(key, v)} />
      <small className="text-mute">{(field.hints ?? field.guidance)?.[f[key]]}</small>
    </div>
  }
  const multiPlacement = !!spec.placements && f.multiPlacement === true
  const placements = selectedPlacements(spec, f)
  const quantity = target ? '1 张' : lookbook ? f.looks.length + ' 套 · ' + n + ' 张' : compare ? n + ' 套 · ' + n + ' 张' : n || multiPlacement ? n + ' 张' : id === 'clone_detail' ? '每张参考图生成 1 张' : '每张原图生成 1 张'
  const maxRefs = (selectedImage || images.find((m) => m.isDefault))?.maxRefs
  const missingModel = (props.restored || spec.imageEdit?.preferredModel) && f.modelId && !selectedImage
  const formProblem = marketIssue(spec, f, assets, maxRefs) || (missingModel
    ? { field: 'modelId', message: '所选模型暂不可用，请重新选择处理模型', draftable: true }
    : retired ? { field: 'resolution', message: '原任务的规格已不支持，请重新选择生成参数', draftable: true } : undefined)
  const formError = formProblem?.message || ''
  const locate = () => {
    if (!problem || !panel.current) return
    if (lookbook) {
      const look = (f.looks as Look[]).find(l => lookRoles.some(k => lookZone(l, k) === problem.field) ||
        l.shots.some(s => poseZone(l, s) === problem.field))
      if (look && look !== shoot.current) {
        shoot.focus(look.id, look.shots.find(s => poseZone(look, s) === problem.field)?.id)
        requestAnimationFrame(() => panel.current?.querySelector<HTMLElement>('[data-field="' + problem.field + '"]')?.scrollIntoView({ block: 'center' }))
        return
      }
    }
    const field = panel.current.querySelector<HTMLElement>('[data-field="' + problem.field + '"]')
    if (!field) return
    field.closest('details')?.setAttribute('open', '')
    const input =
      (problem.field.startsWith('confirmed-') ? field.querySelector<HTMLElement>('textarea[data-copy="1"]') : null) ||
      field.querySelector<HTMLElement>('textarea, input:not([type=hidden],[type=file],[type=radio]), input:checked, select, [tabindex="0"]') ||
      field.querySelector<HTMLElement>('button')
    input?.focus({ preventScroll: true })
    field.scrollIntoView({ block: 'center' })
    field.classList.remove('mk-attention')
    requestAnimationFrame(() => field.classList.add('mk-attention'))
  }
  const needsPlan = !f.confirmed && review(spec, f)
  const compiled = useMemo(() => {
    if (formError) return null
    const result = compileMarket(spec, f, assets, needsPlan ? 'review' : 'image', phase)
    if (wig && isolated) result.request.meta!.remake = true
    if (parent && f.confirmed) result.request.meta![phase === 'first' ? 'reviewId' : 'confirmedFrom'] = parent
    return result
  }, [f, assets, spec, needsPlan, parent, formError, phase, wig, isolated])
  const series = useMemo(() => wig && phase === 'first' && compiled
    ? compileMarket(spec, f, assets).request : undefined, [wig, phase, compiled, spec, f, assets])
  const remainingProblem = useMemo(() => {
    if (phase !== 'first' || !compiled || !maxRefs) return
    // Later nodes take an extra image. Verify their actual per-shot bindings before charging for a proof.
    if (series) return checkMarketInputs(series, maxRefs)
    const rest = compileMarket(spec, f, assets, 'image', { kind: 'image' })
    return checkMarketInputs(rest.request, maxRefs)
  }, [phase, compiled, maxRefs, spec, f, assets, series])
  const problem = formProblem || (compiled && checkMarketInputs(compiled.request, maxRefs)) || remainingProblem
  const validation = problem?.message || ''
  const req = problem ? undefined : compiled?.request
  const renderer = rendererFor(spec)
  const panorama = spec.renderer === 'panorama'
  const curve = spec.renderer === 'curves'
  const { estimate, estErr, retry } = useFlowEstimate('market:' + id, req?.graph || null, req?.bindings || emptyBindings, !readOnly && !!req && !curve, req?.meta)
  const { estimate: fullEstimate } = useFlowEstimate('market:' + id, series?.graph ?? null, series?.bindings ?? emptyBindings,
    !readOnly && !!req && !!series, series?.meta)
  const act = async (label: string, fn: () => Promise<void>) => {
    if (busy) return
    setError('')
    setBusy(label)
    try { await fn() } catch (err: any) { setError(cleanError(err?.message) || '操作失败，请重试') }
    finally {
      setPreparing(undefined)
      setBusy('')
    }
  }
  const openDraft = async (doc: ReturnType<typeof marketDraft>) => {
    const destination = await saveMarketBoard(title, doc)
    draft.clear()
    navigate(destination)
  }
  const follow = (run: FlowRun) => {
    if (run.graph?.nodes?.length && run.items.length === 1) {
      setPreparing({ graph: run.graph, bindings: run.items[0].inputs ?? {}, meta: run.meta ?? undefined, run })
    }
  }
  const submit = (canvas: boolean) => act(needsPlan ? '策划中…' : '提交中…', async () => {
    if (canvas && f.layerCopy) throw new Error('请先生成底图，再从运行结果打开文字图层')
    if (canvas && !close && (needsPlan || (wig && phase === 'first' && req) || (!req && problem?.draftable))) {
      await openDraft(marketDraft(id, f, assets))
      return
    }
    if (!compiled || !req) throw new Error(validation)
    if (isolated && req.graph.nodes.length !== 1) throw new Error('本次仅重做一张，请检查参数')
    if (needsPlan || (!canvas && !close)) {
      const frames = marketFrames(req.graph, req.bindings, req.meta?.input)
      setPreparing({ ...req, submitting: true })
      const result = await createFlowRun(req)
      if (phase === 'first') {
        setLatest(result.id)
        const proof = await waitForRun(result.id, lifetime.current!.signal, follow)
        const value = proof.items[0]?.final?.[0]
        if (!value?.url || value.kind !== 'image') throw new Error('首图未返回，请查看任务记录')
        if (wig) {
          navigate(marketPath(id) + '?proof=' + encodeURIComponent(result.id))
          return
        }
        setPhase(value)
        return
      }
      if (!close && !needsPlan) {
        setParent(undefined)
        setSubmitted({ id: result.id, frames, request: req })
        switchPage('inputs', result.id, lookbook)
        return
      }
      if (!close) {
        switchPage('form')
      }
      const run = await waitForRun(result.id, lifetime.current!.signal, follow)
      setParent(run.id)
      setDecisionRun(run)
      set('confirmed', parseScreens(marketPlanText(run), n))
    } else if (close) {
      const ids = addToBoard(compiled)
      draft.clear()
      close()
      if (!canvas) void useStudioStore.getState().runOps(ids)
    } else {
      const doc = buildBoardDoc({ graph: req.graph }, { inputs: req.bindings, steps: null }, { draft: true })
      await openDraft(doc)
    }
  })
  const analysis = (stage: string, request: CreateFlowRun) => act('分析中…', async () => {
    if (formProblem?.field === 'placements') throw new Error(formProblem.message)
    if (!assets.primary?.length) throw new Error('请先上传产品图')
    if (stage === 'analysis' && !f.mainTitle.trim()) throw new Error('请先填写产品名称')
    if (stage === 'master_analysis' && !assets.aux?.length) throw new Error('请先添加母版')
    setPreparing({ ...request, submitting: true })
    const run = await waitForRun((await createFlowRun(request)).id, lifetime.current!.signal, follow)
    const patch = analysisFields(stage, marketPlanText(run))
    update((prev) => ({ ...prev, ...patch }))
  })
  const slice = () => act('切图中…', async () => {
    const task = await createFlowRun({ app_id: 'slice', title: '长图切分', graph: { version: 1, slots: [{ key: 'source', kind: 'image' }],
      nodes: [{ ref: 'slice', tool: 'slice_image', args: { mode: 'count', count: slices }, inputs: [{ arg: 'image', from: 'slot:source' }] }],
      outputs: { final: 'node:slice' } }, bindings: { source: assets.aux } })
    const run = await waitForRun(task.id, lifetime.current!.signal)
    if (!run.items[0].final?.length) throw new Error('切图失败')
    setAssets({ ...assets, aux: run.items[0].final })
  })
  const upload = (key: string, label: string, max: number, required: boolean) => {
    const values = assets[key] || []
    const add = (more: FlowValue[]) => {
      if (!more.length) return
      let overflow = false
      setAssets((prev) => {
        const cur = prev[key] || []
        if ((modelZone(key) ? people([...cur, ...more]).length : cur.length + more.length) > max) {
          overflow = true
          return prev
        }
        return { ...prev, [key]: [...cur, ...more] }
      })
      if (overflow) { setError(label + '最多 ' + max + (modelZone(key) ? ' 位' : ' 张')); return }
      setError('')
      if (!output && page !== 'history' && !lookbook) show('inputs')
    }
    // Count one person for all views in a library identity pack.
    const room = modelZone(key) ? max - people(values).length : max - values.length
    const addFiles = (files: FileList | File[]) => {
      const list = Array.from(files)
      void act('上传' + label, async () => {
        if (list.length > room || list.some((file) => fileMediaKind(file) !== 'image')) {
          throw new Error(label + '仅支持图片，最多 ' + max + ' 张')
        }
        const more: FlowValue[] = []
        let failed = 0
        let lastErr = ''
        for (let start = 0; start < list.length; start += 3) {
          const settled = await Promise.allSettled(list.slice(start, start + 3).map((file) => uploadFile(file, null)))
          for (const r of settled) {
            if (r.status === 'fulfilled') {
              more.push({ kind: 'image', url: r.value.url, width: r.value.width ?? undefined, height: r.value.height ?? undefined })
            } else {
              failed++
              lastErr = cleanError(r.reason?.message) || '上传失败'
            }
          }
        }
        if (more.length) add(more)
        if (failed > 0) {
          if (more.length) toast.error(`已上传 ${more.length} 张，另有 ${failed} 张上传失败：${lastErr}`)
          else throw new Error(lastErr || '图片上传失败，请重试')
        }
      })
    }
    if (modelZone(key)) {
      const bindings = key === 'model' && spec.screenPrefix && spec.screenPrefix + 'SlotBindings'
      // Bindings point at people (1-based). Shift them when someone is inserted or removed before them.
      const shift = (at: number, delta: number) => {
        if (!bindings || !f[bindings]) return
        set(bindings, f[bindings].map((row: Fields) => {
          const pos = row?.model
          if (!pos || pos < at + 1) return row
          return { ...row, model: delta < 0 && pos === at + 1 ? 0 : pos + delta }
        }))
      }
      return <div key={key} data-field={key} className="mk-slot"><ModelSlot frontOnly={wig || lookbook} label={label} max={max} required={required} values={values}
        uploading={busy === '上传' + label} disabled={!!busy} onAdd={addFiles} onPick={add}
        onRemovePerson={(index) => {
          setError('')
          shift(index, -1)
          setAssets((prev) => ({ ...prev, [key]: people(prev[key]).filter((_, j) => j !== index).flat() }))
        }}
        onAddTalent={(pack) => {
          const groups = people(values)
          if (groups.length >= max) { setError(label + '最多 ' + max + ' 位'); return }
          const at = groups.filter((g) => g[0].talent_id).length
          shift(at, 1)
          setError('')
          setAssets((prev) => {
            const list = people(prev[key])
            list.splice(at, 0, pack)
            return { ...prev, [key]: list.flat() }
          })
          if (!output && page !== 'history' && !lookbook) show('inputs')
        }} /></div>
    }
    // Try-on, pose and clothing edits can use a photo from the talent library.
    const personPhoto = editor && key === 'primary' && (outfitPreset(spec, f) || posePreset(spec, f) || editAction(f) === 'replace_clothing')
    return <div key={key} data-field={key} className="mk-slot"><SlotBlock slot={{ key, label, max, optional: !required, mode: max > 1 ? 'multi' : 'single', kind: 'image' }}
      values={values} uploading={busy === '上传' + label} onPick={add}
      moreActions={personPhoto && <TalentPhotoButton prefer={outfitPreset(spec, f) ? ['full_body', 'front'] : ['front', 'full_body']}
        disabled={!!busy || values.length >= max} onPick={(v) => add([v])} />}
      extra={id === 'sketch_render' && key === 'primary' && values.length < max && <>
        <button type="button" className="mk-secondary w-full" disabled={!!busy} onClick={() => setDrawing(true)}>
          <PencilLine size={15} />手绘草图
        </button>
        {drawing && <SketchPad close={() => setDrawing(false)} submit={async file => {
          await act('上传草图', async () => {
            const v = await uploadFile(file, null, file.name)
            add([{ kind: 'image', url: v.url, width: v.width ?? undefined, height: v.height ?? undefined, label: file.name }])
          })
        }} />}
      </>}
      onRemove={(i) => {
        setError('')
        if (key === 'aux' && id === 'clone_detail') {
          const copies = [...f.specifiedCopies]
          copies.splice(i, 1)
          set('specifiedCopies', [...copies, ''])
        }
        if (key === 'aux' && editor) update(prev => ({ ...prev, outfitTopKeep: null, outfitBottomKeep: null }))
        if (key === 'reference') set('referenceRoles', (f.referenceRoles || []).filter((_: string, j: number) => j !== i))
        const bindings = spec.screenPrefix && spec.screenPrefix + 'SlotBindings'
        if (bindings && f[bindings] && ['primary', 'model'].includes(key)) {
          set(bindings, f[bindings].map((row: Fields) => {
            const pos = row?.[key]
            if (!pos || pos < i + 1) return row
            return { ...row, [key]: pos === i + 1 ? 0 : pos - 1 }
          }))
        }
        setAssets((prev) => ({ ...prev, [key]: (prev[key] || []).filter((_, j) => i !== j) }))
      }}
      onAdd={addFiles} />
      {key === 'aux' && outfitPreset(spec, f) && !compare && values.length === 2 &&
        <OutfitRanges clothes={values} f={f} set={set} busy={!!busy} swap={() => swap(0, 1)} />}
    </div>
  }
  const swap = (a: number, b: number) => {
    if (outfitPreset(spec, f)) update(prev => ({ ...prev, outfitTopKeep: null, outfitBottomKeep: null }))
    setAssets((prev) => {
      const aux = [...prev.aux]
      if (!aux[a] || !aux[b]) return prev
      const first = aux[a]
      aux[a] = aux[b]
      aux[b] = first
      return { ...prev, aux }
    })
    setError('')
  }
  const story = spec.renderer === 'story'
  const setWigReference = (key: string, image?: FlowValue) => {
    setError('')
    setAssets(prev => ({ ...prev, [key]: image ? [image] : [] }))
  }
  const references = {
    disabled: !!busy || readOnly, changeReference: setWigReference,
    uploadReference: (key: string, file: File) => act('上传图片', async () => {
      if (fileMediaKind(file) !== 'image') throw new Error('素材不可用，请重新选择')
      const v = await uploadFile(file, null)
      setWigReference(key, { kind: 'image', url: v.url, width: v.width ?? undefined, height: v.height ?? undefined, label: file.name })
    }),
  }
  const zones = slots(spec, f)
  const preview = zones.flatMap((s) => assets[s.zone] || []).concat(assets.reference || [],
    (f.skuVariants || []).flatMap((v: Fields) => assets[v.id] || []))
  const counts = !compare && !multiPlacement && !batch(f) && Array.isArray(spec.counts) ? spec.counts : []
  const referenceFrame = detailReferenceFrame(spec, f, assets)
  const options = {
    aspectRatio: spec.ratios,
    resolution: resolutions,
    imageCount: counts,
    visualStyle: spec.fields.find((field) => field.n === 'visualStyle')?.o || [],
  }
  const refs = Math.max(0, ...(series?.graph.nodes ?? compiled?.request.graph.nodes ?? []).filter((node) =>
    ['generate_image', 'edit_image'].includes(node.tool)).map((node) =>
    node.inputs.filter((input) => ['image', 'reference_images'].includes(input.arg)).length))
  const modelSelect = (key: string, label: string) => {
    const image = key === 'modelId'
    const editing = renderer.tool === 'edit_image'
    return <div className="mk-field" role="group" aria-label={label} data-field={key}>{label}
      <ModelPicker modalities={image ? ['image'] : ['text', 'vision']}
        filter={image ? undefined : (m) => m.modality === 'vision' || m.vision}
        value={f[key] ? [f[key]] : []} onChange={(codes) => set(key, codes[0] || '')}
        autoLabel={image && isMediaPreset(id) ? '自动 · 专业工具优先' : editing && image ? '自动选择 · 优先保真' : '自动选择'}
        autoHint="引擎按任务选择可用模型，费用见提交前预估"
        resolution={fields.resolution === '4K' ? '4K' : '2K'} references={image ? refs || (editing ? 1 : 0) : 0}
        showPrice className="mk-model w-full max-w-none" />
    </div>
  }
  const showingResult = !!output || !!preparing
  const formOnly = narrow && !showingResult && mobileForm
  const stage = showingResult ? 'result' : lookbook && (page === 'plan' || page === 'form') ? 'plan' : page === 'form' || page === 'plan' ? (editor || preview.length || f.story || f.prompt || f.confirmed ? 'inputs' : 'guide') : page
  const blankEdit = editor && !preview.length && !f.prompt && !batch(f) && selectedEditPreset(spec, f) === 'custom' && f.singlePromptMode !== 'grouped'
  const gallery = !preparing && !!output && params.get('view') === 'gallery'
  const source = useMemo<CanvasSource | undefined>(() => {
    if (gallery) return
    if (preparing) return preparing
    if (output) {
      if (run?.graph?.nodes?.length && run.items.length === 1) {
        return { graph: run.graph, bindings: run.items[0].inputs ?? {}, meta: run.meta ?? undefined, run }
      }
      if (!run && !query.isError && submitted?.id === output) return { ...submitted.request, submitting: true }
      return
    }
    if (stage === 'inputs' && !blankEdit) return series ?? compiled?.request ?? previewRequest(spec, f, assets)
  }, [gallery, preparing, output, run, query.isError, submitted, stage, blankEdit, series, compiled, spec, f, assets])
  const canvas = !!source?.graph.nodes.length
  const swaps = !showingResult && editor && (compare || (batch(f) && !outfitPreset(spec, f) && f.singleBatchPairedMode)) ? assets.aux?.length : 0
  const [picker, setPicker] = useState<{ field: string; index: number; label: string }>()
  const pick = (slot: string, label: string) => {
    const target = canvasInputTarget(slot, f)
    if (!target) return toast.message('此素材由上游步骤提供，请从原步骤修改')
    const size = assets[target.field]?.length ?? 0
    if (target.index > size) return toast.message('请先添加第 ' + (size + 1) + ' 张' + label.replace(/\d+$/, ''))
    if (story && size && ['model', 'aux', 'primary'].includes(target.field)) {
      const affected = f.frames.slice(0, n).flatMap((frame: Fields, i: number) => frame[target.field] === 'shared' ? [i + 1] : [])
      label += ' · 将影响镜头 ' + affected.join('、')
    }
    setPicker({ ...target, label })
  }
  const replaceInput = (value: FlowValue) => {
    if (!picker) return
    const { field, index } = picker
    const selected = [...(assets[field] || [])]
    selected[index] = value
    setAssets({ ...assets, [field]: selected })
    if (field === 'aux' && outfitPreset(spec, f)) update(prev => ({ ...prev, outfitTopKeep: null, outfitBottomKeep: null }))
    setError('')
    switchPage('inputs')
    if (output) toast.message(active ? '已换入新草稿，原任务继续运行' : '已换入新草稿，原任务结果保留')
  }
  const returnToForm = () => {
    if (!run?.work_id && run?.meta?.input?.assetRoles && !reuse && !setup.restored && submitted?.id !== run.id &&
      seed.f === fields && seed.assets === assets && !pending && !close && run.meta.stage === 'image') {
      navigate(marketPath(id, run.meta.input) + '?reuse=' + encodeURIComponent(run.id))
    } else switchPage('form')
  }
  const looks = run && !active ? outfitResults(run) : []
  const remake = run && canRemakeFrame(run)
  const redo = (ref: string) => {
    if (!run || active) return null
    const i = run.graph.nodes.findIndex(n => n.ref === ref)
    if (run.work_id) {
      const value = frameValue(run, ref)
      const item = teamWork?.outputs.find(o => o.run_id === run.id && value?.url && fileIdentity(o.value.url || '') === fileIdentity(value.url))
      const app = teamWork?.instances.find(a => a.id === item?.instance_id)
      if (!item || !app || !teamWork || !teamWork.permissions.edit && !teamWork.permissions.propose || ['review', 'done', 'archived'].includes(teamWork.status)) return null
      return <Link to={appWorkURL(teamWork.id, app, { target: item.id, parent: run.id, proposal: teamWork.permissions.edit ? '' : '1' })}>只重做这张</Link>
    }
    if (looks[i]) return <Link to={'/apps/edit/outfit-compare?' + new URLSearchParams({ reuse: run.id, outfit: String(i + 1) })}>只重做这套</Link>
    if (remake && ref !== 'long') return <Link to={marketPath(id, run.meta?.input) + '?' + new URLSearchParams({ reuse: run.id, frame: ref })}>只重做这张</Link>
    const placement = run.graph.nodes[i]?.args?.market_placement
    if (id === 'promo_banner' && placement && ['done', 'failed', 'cancelled', 'interrupted', 'budget'].includes(run.status)) {
      return <Link to={marketPath(id) + '?' + new URLSearchParams({ reuse: run.id, placement })}>只重做这张</Link>
    }
    return null
  }
  const action = (ref: string) => {
    const file = run && frameValue(run, ref)
    return <>
      {!run?.work_id && run?.meta?.stage === 'image' && file?.kind === 'image' && file.url &&
        <Link to={editImagePath(run.id, ref)}>修改这张</Link>}
      {redo(ref)}
    </>
  }
  return <div className="mk-root native mk-workbench" data-mobile-form={formOnly}>
    {confirmDialog}
    {!close && (!pending || pending.work_id) && <AppWorkBar onLock={setReadOnly} app={'market:' + id} path={marketPath(id, f)} title={title}
      data={{ f: fields, assets, phase: storedPhase, reviewId: fields.confirmed && parent || undefined }} restore={value => {
        if (value.f && typeof value.f === 'object' && value.assets && Object.values(value.assets).every(Array.isArray)) {
          update({ ...setup.start.f, ...value.f, ...(pending && !value.f.confirmed ? { confirmed: setup.start.f.confirmed } : {}) })
          setAssets(value.assets)
          setParent(target ? undefined : pending?.id || value.reviewId)
          setPhase(target ? undefined : value.phase)
        }
      }} />}
    {picker && <AssetPicker open label={picker.label} max={1} onOpenChange={open => { if (!open) setPicker(undefined) }}
      onPick={([asset]) => { if (asset) replaceInput(assetToValue(asset)) }} />}
    <header className="mk-row">
      <div className="mk-inline">{close ? <button type="button" aria-label="关闭" onClick={close}><X size={18} /></button> : <Link to="/apps" className="mk-inline"><ArrowLeft size={16} />应用中心</Link>}
        <span> / </span><strong>{title}</strong></div>
      <div className="mk-inline mk-actions">
        {available && fields === seed.f && assets === seed.assets && !output &&
          <button type="button" className="mk-reset" disabled={!!busy} onClick={() => {
            update(available.f)
            setAssets(available.assets)
            setAvailable(null)
            switchPage('form')
          }}>恢复上次草稿</button>}
        {!params.has('work') && draft.status && <span className="mk-saved" role="status">{draft.status}</span>}
        {!pending && !f.confirmed && <button type="button" className="mk-reset" onClick={reset} disabled={!!busy} title="重置表单"><RotateCcw size={14} />重置</button>}
      </div>
    </header>
    <div className="mk-body">
      <nav className="mk-tabs" aria-label="应用工作区">
        <button type="button" className="mk-mobile" aria-pressed={formOnly} onClick={() => switchPage('form')}><SlidersHorizontal />参数</button>
        <button type="button" aria-pressed={!formOnly && stage === 'guide'} onClick={() => switchPage('guide')}><Images />示例与说明</button>
        {lookbook && <button type="button" aria-pressed={!formOnly && stage === 'plan'} onClick={() => switchPage('plan')}><Layers3 />拍摄清单</button>}
        <button type="button" aria-pressed={!formOnly && (stage === 'inputs' || (showingResult && !gallery))} onClick={() => switchPage('inputs', output || undefined)}><Scan />流程画布</button>
        {(output || latest) && <button type="button" disabled={!!preparing} aria-pressed={gallery} onClick={() => switchPage('inputs', output || latest || undefined, true)}><Layers3 />成图列表</button>}
        {!close && <button type="button" aria-pressed={stage === 'history'} onClick={() => switchPage('history')}><History />最近任务</button>}
      </nav>
      <div className="mk-control">
        <div ref={panel} className="mk-scroll">
          <fieldset disabled={readOnly || !!busy && !busy.startsWith('上传')} className="mk-fields">
            {reuse && <div className="mk-row mk-reused">{original
              ? <>已复用任务参数和素材<Link to={'/apps/runs/' + original}>返回原任务</Link></>
              : params.has('source')
              ? <>已将成图作为新原图<Link to={'/apps/runs/' + params.get('source')}>原任务</Link></>
              : reuse.frameNumber
              ? <>仅重做第 {reuse.frameNumber} 张<Link to={marketPath(id, f) + '?run=' + params.get('reuse')}>返回原任务</Link></>
              : reuse.outfitNumber || reuse.lookNumber
              ? <>仅重做第 {reuse.outfitNumber || reuse.lookNumber} 套<Link to={marketPath(id, f) + '?run=' + params.get('reuse')}>返回原任务</Link></>
              : reuse.placement
              ? <>仅重做 {reuse.placement.label} · {reuse.placement.ratio}<Link to={marketPath(id, f) + '?run=' + params.get('reuse')}>返回原任务</Link></>
              : <>{reuse.proof ? wig ? f.wigSetting?.studio || assets.wigSettingstudio?.length ? '定妆首图' : '沿用棚拍定妆照' : '已恢复首图和逐屏策划' : '已复用任务参数和素材'}<Link to={marketPath(id, f)}>返回原表单</Link></>}</div>}
            {f.confirmed ? <>
              {parent && parent === decisionRun?.id && <DetailStrategy run={decisionRun} />}
              <strong>逐屏确认文案</strong>
              <p>仅渲染已确认的文字。若不需要文字，请填写「本屏无文字」。</p>
              {supportsLettering(id, f) && !f.fontPresetEnabled && !f.layerCopy && (!phase || phase === 'first') &&
                <div className="mk-shots">
                  <LetteringPicker value={f.detailLettering} onChange={value => set('detailLettering', value)} />
                </div>}
              {spec.shotEditor && !close && !phase && !f.autoStitchLongImage && <label className="mk-row">
                <input type="checkbox" checked={!!f.layerCopy} onChange={e => set('layerCopy', e.target.checked)} />生成无字底图，完成后在画布编辑文字
              </label>}
              {spec.shotEditor && n > 1 && !close && !target && (phase && phase !== 'first'
                ? <div className="mk-proof"><img src={imageSrc(phase.url!, 800)} alt="首图预览" />
                  <p>确认人物、商品和文案后继续。首图已保存在运行记录中。</p>
                  <button type="button" className="mk-secondary" onClick={() => setPhase('first')}>返回修改首图</button></div>
                : <label className="mk-row"><input type="checkbox" checked={phase === 'first'} onChange={e => setPhase(e.target.checked ? 'first' : undefined)} />先生成首图，确认后单独计费生成其余图片</label>)}
              {f.confirmed.map((s: Fields, i: number) => i === 0 && phase && phase !== 'first' ? null : <div key={i} className="mk-field" data-field={'confirmed-' + i}>
                <strong>第 {i + 1} 屏</strong>
                {shotAt(f, i)?.kind !== '白底主图' && <label className="mk-field">
                  <small className="text-mute">画面构图与视觉描述</small>
                  <DraftTextarea rows={3} aria-label={'第 ' + (i + 1) + ' 屏视觉描述'} placeholder="描述本屏主体、场景、构图与光线" value={s.visual} onCommit={(visual) => set('confirmed', f.confirmed.map((v: Fields, j: number) => i === j ? { ...v, visual } : v))} />
                </label>}
                {shotAt(f, i)?.kind === '白底主图' ? <small>白底主图 · 无添加文字</small> : <label className="mk-field">
                  <small className="text-mute">画面文案（无字请填「本屏无文字」）</small>
                  <DraftTextarea data-copy="1" rows={5} aria-label={'第 ' + (i + 1) + ' 屏画面文案'} placeholder="主标题 / 副标题 / 卖点文案，无文字填「本屏无文字」" value={s.copy} onCommit={(nextText) => set('confirmed', f.confirmed.map((v: Fields, j: number) => i === j ? { ...s, copy: nextText } : v))} />
                </label>}
              </div>)}
              <button type="button" className="mk-secondary" onClick={() => { setPhase(undefined); setParent(undefined); set('layerCopy', false); set('confirmed', undefined) }}>返回修改要求</button>
            </> : <>
              {outfitPreset(spec, f) && !batch(f) && !isolated && guidedChoice('outfitMode')}
              {id === 'clone_detail' && <p>第一张产品图确定主体，其余产品图补充细节。每张克隆参考图只提供版式，按上传顺序逐张出图。</p>}
              {wig && !wigProof && !isolated && !reuse?.lookNumber && <div className="lb-mode">
                <button type="button" aria-pressed={!lookbook} onClick={() => switchMode(false)}>单套精拍</button>
                <button type="button" aria-pressed={lookbook} onClick={() => switchMode(true)}>批量套图</button>
              </div>}
              {lookbook && <LookbookEditor plan={shoot} upload={upload} {...references} />}
              {wig && !lookbook && <WigEditor {...{ spec, f, assets, set, isolated, allowProof, upload }} proof={wigProof}
                {...references}
                replaceProduct={product => setAssets(prev => ({ ...prev, primary: [product] }))}
                revise={() => { setPhase(undefined); switchPage('form') }} />}
              {!story && !wig && !lookbook && zones.map((s) => upload(s.zone, inputLabel(spec, f, s.zone), reuse?.outfitNumber || (isolated && s.zone === (id === 'clone_detail' ? 'aux' : 'primary')) ? 1 : s.max, s.required))}
              {posePreset(spec, f) && f.singleBatchUseRefs && !!assets.aux?.length && guidedChoice('poseFraming')}
              {id === 'clone_detail' && !isolated && assets.aux?.length === 1 && <div className="mk-row">长图切分
                <select aria-label="切分段数" value={slices} onChange={(e) => setSlices(Number(e.target.value))}>
                  {Array.from({ length: 13 }, (_, i) => <option key={i} value={i + 2}>{i + 2} 段</option>)}
                </select><button className="mk-secondary" onClick={slice}>等分切图</button></div>}
              {spec.styleReferences && <details key={f.posterStyle} open={f.posterStyle === 'fashion' || undefined}>
                <summary>{id === 'product_detail' ? t('添加品牌标识、字体或风格参考') : f.posterStyle === 'fashion' ? '版式参考图 *' : '添加风格参考'}</summary>
                {upload('reference', id === 'product_detail' ? t('参考图') : inputLabel(spec, f, 'reference'), 4, f.posterStyle === 'fashion')}
              </details>}
              {spec.shotEditor && <ShotEditor {...{ spec, f, assets, n, set }} />}
              {!spec.shotEditor && supportsLettering(id, f) && !f.fontPresetEnabled &&
                <div className="mk-shots">
                  <LetteringPicker value={f.detailLettering} onChange={value => set('detailLettering', value)} />
                </div>}
              {spec.placements && !reuse?.placement && <PlacementPicker {...{ spec, f, set }} />}
              <div className="prop-fields">
                {spec.controls.filter(control => (!multiPlacement || control.key !== 'aspectRatio') && (!(isolated || target) || control.key !== 'imageCount')).map((control) => (
                  <div key={control.key} data-span={control.span}>
                    <SchemaField display={control.display} label={control.label} type={control.type} primary={control.primary}
                      name={control.key} value={control.key === 'imageCount' ? n : f[control.key]}
                      options={options[control.key].map((v) => [v, control.key === 'resolution' ? imageSizeLabel(String(v))
                        : control.key === 'aspectRatio' && v === 'auto' && referenceFrame && !f.detailUseProductRatio
                          ? t('自动') : control.labels?.[String(v)] ?? String(v)])}
                      change={(v) => set(control.key, v)} />
                    {control.key === 'aspectRatio' && f.aspectRatio === 'auto' && referenceFrame &&
                      <label className="mk-check mt-2 text-xs">
                        <input type="checkbox" checked={!f.detailUseProductRatio} onChange={e => set('detailUseProductRatio', !e.target.checked)} />
                        {t('跟随参考图')} {referenceFrame.index} · {referenceFrame.ratio}
                      </label>}
                  </div>
                ))}
              </div>
              {!curve && !panorama && resolution === '1K' && <small role="status" className="text-mute">
                当前模型仅支持 1K。如需更高分辨率，请切换模型。
              </small>}
              {!curve && !story && !wig && !lookbook && !panorama && !multiPlacement && spec.assets.length > 0 &&
                !(referenceFrame && f.aspectRatio === 'auto') && <small className="text-mute">
                {f.aspectRatio === 'auto' && id === 'clone_detail'
                  ? '每张成品跟随对应克隆参考图的比例。'
                  : f.aspectRatio === 'auto' && id === 'product_poster' && f.posterStyle === 'fashion'
                  ? '画幅与构图跟随第一张版式参考图，其余参考图只补充色彩和光线。'
                  : f.aspectRatio === 'auto'
                  ? renderer.tool === 'edit_image' ? '逐张保持原图比例。AI 编辑仍可能改变局部细节。' : '跟随每个画面的首张参考图比例，生成内容可能重新构图。'
                  : spec.imageEdit && !spec.imageEdit.recompose ? '按所选比例等比适配，必要时补边。' : '按所选比例生成，画面构图可能变化。'}
              </small>}
              {spec.stitchControl && n > 1 && <SchemaField name="autoStitchLongImage" type={spec.stitchControl.widget}
                label={spec.stitchControl.label} value={!!f.autoStitchLongImage} change={(v) => set('autoStitchLongImage', v)} />}
              {panorama ? <PanoramaEditor file={assets.primary?.[0]} views={f.views} count={n} ratio={f.aspectRatio} change={views => set('views', views)} />
                : wig || lookbook ? null
                : story ? <StoryEditor {...{ spec, f, assets, set, upload }} />
                : curve ? <CurveEditor value={f.curve} change={v => set('curve', v)} sources={preview.flatMap(v => v.url ? [v.url] : [])} />
                : <CreationFields {...{ id, f, count: n, assets, set, analysis, upload, applyPreset }} isolated={isolated} />}
              {renderer.tool !== 'transform_image' && modelSelect('modelId', spec.imageEdit ? '处理模型' : '生图模型')}
              {(plans(id, f) || id === 'promo_banner') && modelSelect('llmModelId', '策划模型')}
              {id === 'product_detail' && !f.confirmed && <p className="text-xs text-mute">{t('三轮视觉策划')} · {t('分析需求、设计分镜、审稿定稿，均已计入预估。')}</p>}
            </>}
          </fieldset>
        </div>
        <footer>
          <div className="mk-row">
            <span>{phase === 'first' ? '仅首图' : phase ? '剩余 ' + (n - 1) + ' 张' : quantity} · {curve ? '原尺寸' : panorama ? '长边 1920 px' : imageSizeLabel(f.resolution)}{!curve && !panorama && estimate?.minutes ? ` · 约 ${Math.max(1, Math.round(estimate.minutes))} 分钟` : ''}</span>
            {curve ? <span>浏览器处理 · 0 积分</span> : panorama ? <span>免费 · 0 积分</span> : estimate && <span>{needsPlan ? '仅策划' : '预计'} {formatCost(estimate.total_usd)}
              {(!close || needsPlan) && estimate.credits != null && estimate.credits > costCredits(estimate.total_usd) &&
                <span title="提交时整次预留，完成后按实际用量结算"> · 预留 {formatCredits(estimate.credits)}（退多）</span>}
            </span>}
          </div>
          {series && fullEstimate && <div className="mk-row text-xs text-mute">
            <span>整组预估</span><span>{quantity} · {formatCost(fullEstimate.total_usd)}</span>
          </div>}
          {!curve && billing?.mode === 'enforce' && estimate?.credits != null && estimate.credits > billing.available && (
            <p role="status" className="text-xs text-hot">
              当前可用积分不足（可用 {formatCredits(billing.available)}，需预留 {formatCredits(estimate.credits)}），
              <Link to="/settings/billing" className="underline">前往充值</Link>
            </p>
          )}
          {(error || estErr) ? <p role="alert">{error || estErr} {estErr && <button type="button" onClick={retry}>重新估价</button>}</p>
            : problem && <button type="button" className="mk-locate" disabled={!!busy} onClick={locate}>{problem.message}<ChevronRight size={14} /></button>}
          {curve ? <button type="button" className="mk-primary" disabled={!!busy || !req} onClick={() => act('正在导出…', async () => {
            const { downloadCurves } = await import('@/lib/curveExport')
            await downloadCurves(assets.primary, f.curve)
          })}><Download size={16} />{busy || (n > 1 ? '打包下载 · ' + n + ' 张' : '下载调色图')}</button>
            : <button type="button" className="mk-primary" disabled={readOnly || !!busy || active || !req || !estimate} onClick={() => submit(false)}><Sparkles size={16} />
            {busy || (active ? '生成中…' : req && !estimate && !estErr ? readOnly ? '只读' : '正在估价…' : panorama ? (close ? '添加并运行' : '导出机位') : needsPlan ? '策划并确认文案' : phase === 'first' ? wig && !f.wigSetting?.studio && !assets.wigSettingstudio?.length ? '生成棚拍定妆照' : '仅生成首图' : isolated && lookbook ? '只重做这张' : phase ? isolated ? '只重做这张' : '确认首图，生成其余图片' : (f.confirmed ? '确认文案并' : '') + (close ? '添加并运行' : '开始生成'))}</button>}
          {!readOnly && !f.layerCopy && (!needsPlan || !close) && <button type="button" title="创建可编辑的流程，不自动运行" className="mk-secondary" disabled={!!busy || (!needsPlan && !req && (!!close || !!f.confirmed || !problem?.draftable))} onClick={() => submit(true)}><PanelsTopLeft size={15} />{close ? '仅添加流程' : '在画布中打开'}</button>}
        </footer>
      </div>
      <main className="mk-stage">
        {canvas && source && <InputPreviewCanvas source={source} swaps={swaps} swap={busy ? undefined : swap}
          pick={readOnly || busy || f.confirmed || wigProof ? undefined : pick} action={run && !preparing ? action : undefined} />}
        {!showingResult && stage !== 'plan' && <div className="mk-lead">
          <div><span className="mk-kicker">{app.category}</span><h1>{title}</h1><p>{app.brief}</p></div>
          <button className="mk-mobile mk-primary" onClick={() => switchPage('form')}>填写参数 <ArrowRight size={16} /></button>
        </div>}
        {preparing ? <div className="mk-flow-bar mk-inline" role="status"><Loader2 size={16} className="motion-safe:animate-spin" /><DetailProgress run={preparing.run} fallback={busy} /></div>
          : output ? <MarketRun query={query} canvas={canvas} title={title}
          initialFrames={submitted?.id === output ? submitted.frames : marketFrames(undefined, assets, history.data?.find(run => run.id === output)?.meta?.input ?? f)}
          edit={returnToForm} />
          : stage === 'plan' ? <ShotList plan={shoot} edit={() => { if (narrow) switchPage('form') }} />
          : stage === 'guide' ? <MarketIntro id={id} canCopy={!close && !pending}
              setupActive={spec.quickSetup && Object.entries(spec.quickSetup.values).every(([key, value]) => f[key] === value)}
              applyPreset={f.confirmed || busy || isolated || (spec.quickSetup && !resolutions.includes(spec.quickSetup.values.resolution)) ? undefined : applyPreset}
              mode={panorama ? '从全景图提取机位，无需模型' : curve ? '保留原尺寸，另存调色后的图片' : needsPlan ? '先确认文案，再生成图片' : close ? '在当前画布中运行' : '直接生成或带入画布'}
              cost={curve || panorama ? '免费 · 0 积分' : estimate ? (needsPlan ? '仅策划 ' : '') + formatCost(estimate.total_usd)
                : readOnly ? '只读' : estErr ? '估价失败，请重试' : req ? '正在估价…' : '填写必填项后估算'} />
          : stage === 'history' ? <section className="mk-log">
            <div className="mk-row"><strong>最近任务</strong><Link to="/tasks" className="mk-inline">全部任务 <ChevronRight size={14} /></Link></div>
            {history.isPending ? <p>正在读取任务…</p> : history.isError ? <button onClick={() => history.refetch()}>重新加载</button> : !history.data?.length && <div className="mk-empty"><AnimatedEmpty scene="history" width={114} /><p>生成记录将在这里显示</p></div>}
            {history.data?.length ? <MarketHistory runs={history.data} /> : null}
          </section> : blankEdit ? <div className="mk-empty">
            <AnimatedEmpty scene="canvas" width={132} />
            <p>添加原图后，在这里预览</p>
            <button type="button" className="mk-prompt-link" onClick={() => switchPage('guide')}>查看编辑示例 <ArrowRight size={14} /></button>
          </div> : <MarketPreview id={id} f={f} assets={assets} canvas={canvas} count={n}>
            <div className="mk-summary">
              <div className="mk-row"><strong>{panorama ? '取景预览' : curve ? '实时调色' : '生成流程'}</strong><span className="mk-format">{panorama ? f.aspectRatio + ' · 0 积分' : curve ? '原尺寸 · 0 积分' : (multiPlacement ? '按用途组合' : f.aspectRatio === 'auto' ? '跟随原图' : f.aspectRatio) + ' · ' + imageSizeLabel(f.resolution)}</span></div>
              {placements.map((item, i) => <div className="mk-row" key={item.id}>{i + 1}. {item.label}<span>{item.ratio}</span></div>)}
              <div className="mk-inline">{plans(id, f) && <>{f.confirmed ? '已确认文案' : id === 'product_detail' ? t('三轮视觉策划') : '视觉策划'}<ArrowRight size={14} /></>}
                {wig ? <><span>{spec.title}</span> × {wigProof ? n - 1 : n}</> : target ? quantity : n ? (id === 'sku' ? '母版与变体' : renderer.tool !== 'generate_image' ? spec.title : story ? '独立镜头' : '生成图片') + ' × ' + n : quantity}
                {isDetail(id) && n > 1 && f.autoStitchLongImage && <><ArrowRight size={14} />拼接长图</>}</div>
              {f.confirmed?.map((s: Fields, i: number) => <p key={i}>第 {i + 1} 屏 · {s.visual}</p>)}
            </div>
          </MarketPreview>}
      </main>
    </div>
  </div>
}
