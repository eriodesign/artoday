import { importStages } from '@/lib/videoImportProgress'
import { ScrubField } from '@/components/ui/ScrubField'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { validEvents } from '@/lib/viralPerformance'
import {
  BookOpen, Check, ChevronDown, ChevronRight, Download, Film, FolderOpen, Globe, Layers,
  LayoutGrid, Link2, Loader2, MessageSquare, RefreshCw, Scissors, Shirt, SlidersHorizontal, Sparkles, TriangleAlert, Wand2, X, Zap,
} from 'lucide-react'
import { hasFinishedFilm, RestoreError, RestoreRun } from '@/components/flows/RestoreRun'
import { ViralShareButton } from '@/components/video/ViralShareButton'
import { useTeam } from '@/api/work'
import { ViralReference } from '@/components/video/ViralReference'
import { ViralSources, type ViralRole } from '@/components/video/ViralSources'
import { ViralDirectorPanel } from '@/components/video/ViralDirectorPanel'
import { DirectEditStatus, ViralDirectEditPanel } from '@/components/video/ViralDirectEditPanel'
import { acceptsDirectorQuote, directorBeforeFrameWindow, directorDirection, directorFrameWindow, directorHandoffs, directorJoin, directorRequestId, directorRoutes, isDirectorRun, withDirectorRetake } from '@/lib/viralDirector'
import { fitSourceShots, viralSegments } from '@/lib/viralTiming'
import { withReferenceCues } from '@/lib/viralPerformance'
import { useViralCuts } from '@/components/video/useViralCuts'
import { useViralOutputCheck } from '@/components/video/useViralOutputCheck'
import { previewViralFrame, renderViralFrame, reviewViralFrame } from '@/lib/viralFrame'
import { ViralReview } from '@/components/video/ViralReview'
import { useViralStream } from '@/components/video/useViralStream'
import { ViralLiveWorkspace } from '@/components/video/ViralLiveWorkspace'
import { ViralRetry } from '@/components/video/ViralRetry'
import { ViralDialogueRepair } from '@/components/video/ViralDialogueRepair'
import { ViralFirstTake } from '@/components/video/ViralFirstTake'
import { pendingFirstTake, requestedFirstTake, withFirstTakePreview } from '@/lib/viralFirstTake'
import { ViralScript } from '@/components/video/ViralScript'
import { ViralBreakdownButton, ViralBreakdownPanel, type ViralBreakdownData } from '@/components/video/ViralBreakdown'
import { ViralStoryboardPreview } from '@/components/video/ViralStoryboardPreview'
import { extractShotFrames } from '@/api/videoAnalysis'
import {
  applyBreakdownToShots, compileShotFramePreview, compileShotRemakeRender,
  estimateShotRemakeCost, selectRemakeShots, shotReferenceError, type RemakeAudioMode,
} from '@/lib/viralShotRemake'
import { Segmented } from '@/components/ui/segmented'
import { ViralRecentRuns, viralRunTitle } from '@/components/video/ViralRecentRuns'
import { viralFormFromRun, viralOutputCheck, viralReviewPlan, viralRunMeta } from '@/lib/viralHistory'
import { estimateFlowRun, createFlowRun, type CreateFlowRun, rerunFlowItem, type FlowRun } from '@/api/flows'
import * as projectsApi from '@/api/projects'
import { trimVideoAsset, videoReference } from '@/api/viralVideo'
import { AssetPicker } from '@/components/library/AssetPicker'
import { CommunityVideoPickerDialog } from '@/components/video/CommunityVideoPickerDialog'
import { VideoLinkImportDialog } from '@/components/video/VideoLinkImportDialog'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { cleanError } from '@/lib/brand'
import { downloadMedia, fileMediaKind, loadImageSize, loadVideoMeta, normalizeMediaUrl, uploadFile } from '@/lib/media'
import { findModel, formatCost, isGenerationVideoModel, modelDisplay, modelNameForCode, modelPriceLabel, type ModelOption } from '@/lib/models'
import { fitOption, videoCaps } from '@/lib/modelCaps'
import { openItemInCanvas } from '@/lib/runToBoard'
import { toast } from '@/lib/toast'
import {
  defaultViralDirection,
  resizeViralShots,
  viralDirectionError,
  viralReferenceWindow,
  viralCaptions,
  viralImages,
  viralTalents,
  type ViralDirection,
  buildViralAgentPrompt,
  compileViralVideo,
  estimateViralVideoCost,
  extractSocialVideoUrl,
  groupViralModels,
  VIRAL_ASPECTS,
  VIRAL_LANGUAGES,
  viralLanguageLabel,
  type ViralProductImage,
  type ViralVideoForm,
  type ViralVideoRef,
} from '@/lib/viralVideo'
import {
  groupDirectEditModels,
  pickDefaultViralModeModel,
  viralModeAllowedModels,
  type ViralWorkMode,
} from '@/lib/viralModes'
import {
  compileDirectEditVideo,
  defaultDirectEditOptions,
  directEditError,
  directEditHandoffs,
  directEditMaxSegmentSeconds,
  directEditSegments,
  estimateDirectEditCost,
  missingEdit,
  type ViralDirectEditOptions,
} from '@/lib/viralDirectEdit'
import { useAuthStore } from '@/stores/auth'
import { useEngineStore } from '@/stores/engine'
import { useT } from '@/stores/locale'
import { useSkillsStore } from '@/stores/skills'
import { useStudioStore } from '@/stores/studio'
import { useStudioUi } from '@/stores/studioUi'
import { isUsableTalent, useTalentStore } from '@/stores/talents'
import '@/styles/viralVideo.css'

const MAX_PROMPT = 4000
const APP_ID = 'viral-video'

function AlignmentNote({ run, attention }: { run: FlowRun; attention: boolean }) {
  const t = useT()
  const item = run.items?.[0]
  // A clip's own report does not describe the final edit after a join or re-cut.
  const step = item?.steps?.findLast(s => 'node:' + s.ref === run.graph?.outputs?.final)
  if (!item || !['done', 'needs_review'].includes(item.status) || step?.status !== 'done' ||
    (step.tool !== 'concat_video' && step.tool !== 'generate_video')) return null
  const report = step.result?.auto_alignment
  if (!report) return null
  const { status, cuts, beats } = report
  const label = status === 'aligned' ? t('已自动校剪')
    : status === 'partial' ? t('已对齐部分节奏')
    : status === 'matched' && !attention ? t('节奏已吻合，无需调整')
    : status === 'fallback' ? t('匹配不确定，保留原节奏')
    : status === 'manual' ? t('已应用手动剪辑') : null
  const opposite = report.opposite === true
  const windMissing = report.wind_missing === true
  const needsReview = opposite || windMissing
  if (!label && !needsReview) return null
  const adjusted = status === 'aligned' || status === 'partial'
  return <div role="status" className="flex items-start gap-2 px-1 text-xs leading-relaxed text-mute">
    {needsReview ? <TriangleAlert aria-hidden size={14} className="mt-0.5 shrink-0 text-hot" />
      : <Scissors aria-hidden size={14} className="mt-0.5 shrink-0" />}
    <div>
      {label && <p className="font-medium text-editor-text">{label}</p>}
      {adjusted && [cuts, beats].every(n => Number.isSafeInteger(n) && n >= 0) &&
        <p className="tabular-nums">{t('{cuts} 个切点 · {beats} 个动作节拍').replace('{cuts}', String(cuts)).replace('{beats}', String(beats))}</p>}
      {opposite && <p className="text-hot">{t('动作或运镜方向可能与原片相反，请复核。已保留背景方向。')}</p>}
      {windMissing && <p className="text-hot">{t('成片未检测到原片中明显的发丝扫脸，请复核。')}</p>}
    </div>
  </div>
}

export default function ViralVideoAppView() {
  const [params] = useSearchParams()
  return <RestoreRun app={APP_ID}>{(run, source) => {
    const saved = source && viralFormFromRun(source)
    // Old task links used restore for both viewing a film and reusing a form.
    // A completed film must stay viewable even if its form is no longer restorable.
    const restoreForm = !!run && !params.get('run') && (params.get('edit') === '1' || !hasFinishedFilm(run))
    if (restoreForm && !saved?.direction) return <RestoreError id={run!.id} />
    return <ViralEditor key={params.get('edit') === '1' ? 'edit' : 'view'} restoreForm={restoreForm} restored={run} saved={saved} source={source} />
  }}</RestoreRun>
}

function ViralEditor({ restored, saved, source, restoreForm }: { restoreForm: boolean; restored?: FlowRun; saved?: ViralVideoForm; source?: FlowRun }) {
  const t = useT()
  const navigate = useNavigate()
  const [search, setSearch] = useSearchParams()
  const waitForRun = useViralStream()
  const reviewId = search.get('run') || restored?.id
  const models = useEngineStore((s) => s.models)
  const platformViralModes = useAuthStore((s) => s.user?.creation_defaults?.platform?.viral_modes)
  const { team } = useTeam()
  const homeWorkspace = useAuthStore(s => s.user?.home_workspace_id)
  const engineLoaded = useEngineStore((s) => s.loaded)
  const loadEngine = useEngineStore((s) => s.load)
  const skills = useSkillsStore((s) => s.items)
  const loadSkills = useSkillsStore((s) => s.load)
  const talents = useTalentStore((s) => s.list)
  const loadTalents = useTalentStore((s) => s.load)
  const queueLaunch = useStudioStore((s) => s.queueLaunch)

  useEffect(() => {
    if (!useEngineStore.getState().loaded) void loadEngine()
    void loadSkills(false, true)
    if (!useTalentStore.getState().loaded) void loadTalents().catch(() => {})
  }, [loadEngine, loadSkills, loadTalents])

  // Prefill from Home SmartStart if navigated via openApp('viral-video')
  const [product, setProduct] = useState<ViralProductImage | null>(saved?.product ?? null)
  const [inputVideo, setRefVideo] = useState<ViralVideoRef | null>(saved?.refVideo ?? null)
  const [workMode, setWorkMode] = useState<ViralWorkMode>(() =>
    saved?.workMode ?? (source || search.has('work') ? 'remake' : 'direct_edit'),
  )
  const isDirectEdit = workMode === 'direct_edit'
  const [editPrompt, setEditPrompt] = useState(saved?.workMode === 'direct_edit' ? saved.prompt : '')
  const [remakePrompt, setRemakePrompt] = useState(saved?.workMode !== 'direct_edit' ? saved?.prompt ?? '' : '')
  const prompt = isDirectEdit ? editPrompt : remakePrompt
  const setPrompt = isDirectEdit ? setEditPrompt : setRemakePrompt
  const [directChoices, setDirectEditOpts] = useState<ViralDirectEditOptions>(() => saved?.directEdit ?? defaultDirectEditOptions(saved))
  const updateDirectEditOpts = (patch: Partial<ViralDirectEditOptions>) =>
    setDirectEditOpts((prev) => ({ ...prev, ...patch }))
  const [modelCode, setModelCode] = useState(() => saved?.workMode === 'direct_edit' ? '' : (saved?.model ?? ''))
  const [directEditModelCode, setDirectEditModelCode] = useState(() => saved?.workMode === 'direct_edit' ? (saved.model ?? '') : '')
  const [automatic, setAutomatic] = useState(() => !search.has('work') && saved?.workMode !== 'direct_edit' && (!source || isDirectorRun(source)))
  const [directorModel, setDirectorModel] = useState(() => automatic ? saved?.model ?? '' : '')
  const [allowRetake, setAllowRetake] = useState(false)
  useEffect(() => { setAllowRetake(false) }, [inputVideo?.url, product?.url])
  const remakeAllowedModels = useMemo(
    () => viralModeAllowedModels('remake', models, platformViralModes),
    [models, platformViralModes],
  )
  const directEditAllowedModels = useMemo(
    () => viralModeAllowedModels('direct_edit', models, platformViralModes),
    [models, platformViralModes],
  )
  const manualModel: ModelOption | undefined = useMemo(() => {
    const allVideo = models.filter(isGenerationVideoModel)
    if (modelCode) return findModel(remakeAllowedModels, modelCode) ?? (saved?.model === modelCode ? findModel(allVideo, modelCode) : undefined)
    return pickDefaultViralModeModel('remake', remakeAllowedModels.filter(m => m.maxReferenceVideos > 0), platformViralModes)
      ?? pickDefaultViralModeModel('remake', remakeAllowedModels, platformViralModes)
  }, [models, remakeAllowedModels, modelCode, saved?.model, platformViralModes])
  const directEditModel: ModelOption | undefined = useMemo(() => {
    const allR2V = models.filter(m => isGenerationVideoModel(m) && m.maxReferenceVideos > 0)
    if (directEditModelCode) {
      return findModel(directEditAllowedModels, directEditModelCode)
        ?? (saved?.workMode === 'direct_edit' && saved.model === directEditModelCode ? findModel(allR2V, directEditModelCode) : undefined)
    }
    return pickDefaultViralModeModel('direct_edit', directEditAllowedModels, platformViralModes)
  }, [models, directEditAllowedModels, directEditModelCode, saved?.workMode, saved?.model, platformViralModes])
  const [resolution, setResolution] = useState(saved?.resolution ?? '720p')
  const [manualDuration, setDuration] = useState(saved && !saved.direction?.followSource ? saved.duration : 10)
  const [language, setLanguage] = useState(saved?.language ?? 'en')
  const [aspectRatio, setAspectRatio] = useState(saved?.aspectRatio ?? '9:16')
  const [talentId, setTalentId] = useState(saved?.talentId)
  const [supportingId, setSupportingId] = useState(saved?.supportingTalentId)
  const [preferredMode, setGenMode] = useState<'direct' | 'chat'>('direct')

  // Upload & dialog states
  const [draft, setDraft] = useState<ViralDirection>(() => saved?.direction ?? { ...defaultViralDirection(10), followSource: true })
  const firstFrameOnly = !isDirectEdit && !automatic && !!manualModel && !manualModel.maxReferenceVideos
  const directRef = isDirectEdit || (!draft.styleOnly && !firstFrameOnly)
  const openingLimit = !isDirectEdit && !automatic && directRef ? viralReferenceWindow(manualDuration, manualModel?.maxReferenceVideoSeconds) : undefined
  const [editing, setEditing] = useState(!reviewId || restoreForm)
  // Opening a completed film needs only the saved shot map. Avoid downloading
  // and analysing the reference again until the user returns to the editor.
  const reviewingFilm = !editing && restored && hasFinishedFilm(restored)
  const plan = useViralCuts(reviewingFilm ? null : inputVideo, manualDuration, true, isDirectEdit || automatic || (!!draft.followSource && directRef), openingLimit)
  // A long upload in automatic or direct-edit mode must never turn into a billable excerpt.
  const followSource = isDirectEdit || automatic || plan.followSource
  // Only the direct graph can guarantee the final timed join.
  const genMode = isDirectEdit || followSource ? 'direct' : preferredMode
  // A newer probe may round the clip duration differently. Keep the submitted
  // shot boundaries until the user changes the source or applies fresh cuts.
  const [timeline, setTimeline] = useState(saved?.direction?.followSource && source?.meta?.viral_video?.controls?.shots?.length
    ? { url: saved.refVideo?.url, duration: saved.duration } : undefined)
  const pinned = !automatic && followSource && !!timeline && timeline.url === inputVideo?.url
  const refVideo = useMemo(() => inputVideo && pinned
    ? { ...inputVideo, duration: timeline.duration, fps: inputVideo.fps ?? plan.fps }
    : inputVideo && plan.seconds && plan.seconds > 0
      ? { ...inputVideo, duration: plan.seconds, fps: plan.fps } : inputVideo,
  [inputVideo, pinned, timeline, plan.seconds, plan.fps])
  const duration = followSource && refVideo?.duration ? +refVideo.duration.toFixed(3) : manualDuration
  const [edited, setEdited] = useState(!!saved?.direction?.customShots)
  const [revealOverride, setRevealOverride] = useState<{ url?: string; shot?: number } | undefined>(() =>
    saved?.direction?.revealShot ? { url: saved.refVideo?.url, shot: saved.direction.revealShot } : undefined)
  const [breakdownData, setBreakdownData] = useState<ViralBreakdownData | null>(null)
  const autoRevealShot = breakdownData?.playbook?.narrative_type === 'before_after_reveal' && breakdownData.playbook.reveal_shot && breakdownData.playbook.reveal_shot >= 2
    ? breakdownData.playbook.reveal_shot
    : plan.reveal?.reveal_shot
  const revealShot = revealOverride && revealOverride.url === inputVideo?.url ? revealOverride.shot : autoRevealShot
  const revealTransition = useMemo(() => {
    if (!revealShot || revealShot < 2) return undefined
    if (plan.reveal?.reveal_shot === revealShot && plan.reveal.transition) return plan.reveal.transition
    const cut = plan.cuts[revealShot - 1]
    if (cut?.transition?.type === 'fade') return cut.transition.via === 'white' ? 'fade_white' : 'fade_black'
    if (cut?.transition_in === 'flash' || cut?.transition?.type === 'flash') return 'flash'
    if (cut?.transition_in === 'fade') return 'fade_black'
    return draft.revealTransition || 'cut'
  }, [revealShot, plan.reveal, plan.cuts, draft.revealTransition])
  // Only explicit edits own a timeline. Re-project from the raw cuts (or
  // original edits) instead of repeatedly rounding the last preview.
  const baseDirection = useMemo(() => {
    if (isDirectEdit) {
      return {
        ...draft,
        presenter: ['hands', 'none'].includes(draft.presenter) ? 'auto' as const : draft.presenter,
        director: false,
        followSource: true,
        styleOnly: false,
        garmentLook: false,
        continuity: false,
        revealShot: revealShot && revealShot >= 2 && revealShot <= plan.shots.length ? revealShot : undefined,
        revealTransition: revealShot ? revealTransition : undefined,
        shots: withReferenceCues(plan.shots, plan.cuts, true),
      }
    }
    if (automatic) {
      return directorDirection(
        { ...draft, revealShot, revealTransition },
        withReferenceCues(plan.shots, plan.cuts, true),
      )
    }
    const shots = !pinned && (!edited || !draft.customShots) ? plan.shots : followSource
      ? fitSourceShots(draft.shots, duration) : resizeViralShots(draft.shots, duration)
    const active = shots.map(s => s.accentLanguage && s.accentLanguage !== language
      ? { ...s, accent: '', accentLanguage: undefined } : s)
    const garmentLook = !!draft.garmentLook && followSource && !['none', 'hands'].includes(draft.presenter)
    const continuity = !!draft.continuity && !garmentLook && followSource && !['none', 'hands'].includes(draft.presenter)
    return {
      ...draft, followSource, garmentLook, continuity,
      ...(followSource && !garmentLook && revealShot ? { revealShot, revealTransition } : { revealShot: undefined, revealTransition: undefined }),
      shots: withReferenceCues(active, plan.cuts, followSource),
    }
  }, [isDirectEdit, automatic, draft, edited, pinned, plan.shots, plan.cuts, duration, followSource, language, revealShot, revealTransition])
  const update = (patch: Partial<ViralDirection>) => {
    if (patch.shots) setEdited(true)
    if (patch.followSource === false || patch.customShots === false) setTimeline(undefined)
    if (patch.presenter && patch.presenter !== 'talent' && patch.presenter !== 'image') setSupportingId(undefined)
    if (typeof patch.sceneText === 'string' && patch.sceneText.trim()) updateDirectEditOpts({ replaceBackground: true })
    if (patch.outfitText?.trim() || patch.outfit?.url || patch.productDetail?.url) updateDirectEditOpts({ replaceProduct: true })
    const clearLook = patch.followSource === false || patch.styleOnly || patch.presenter === 'none' || patch.presenter === 'hands'
    setDraft(prev => ({ ...prev, ...patch, ...(clearLook && { garmentLook: false, continuity: false }) }))
  }
  const [sourceMenu, setSourceMenu] = useState<ViralRole | null>(null)
  const [uploadingImage, setUploadingImage] = useState<ViralRole | null>(null)
  const [attempted, setAttempted] = useState(false)
  const resultRef = useRef<HTMLElement>(null)
  const resultPlayer = useRef<HTMLVideoElement>(null)
  const referencePlayer = useRef<HTMLVideoElement>(null)
  const trimPlayer = useRef<HTMLVideoElement>(null)
  const imagePreference = useStudioStore(s => s.prefs.imageModels[0])
  const frameModel = source?.graph.nodes.find(n => n.ref === 'keyframe' || n.ref === 'look')?.args?.model
  const preferredImage = findModel(models, frameModel || imagePreference) ?? models.find(m => m.modality === 'image' && m.isDefault)
  const [uploadingVideo, setUploadingVideo] = useState(false)
  const [dragOver, setDragOver] = useState(false)
  const [modelOpen, setModelOpen] = useState(false)
  const [specOpen, setSpecOpen] = useState(false)
  const [linkDialogOpen, setLinkDialogOpen] = useState(false)
  const [linkInitialUrl, setLinkInitialUrl] = useState('')
  const [communityOpen, setCommunityOpen] = useState(false)
  const [videoLibOpen, setVideoLibOpen] = useState(false)
  const [videoPreviewOpen, setVideoPreviewOpen] = useState(false)
  const [trimDialogOpen, setTrimDialogOpen] = useState(false)
  const [trimStart, setTrimStart] = useState(0)
  const [trimEnd, setTrimEnd] = useState(5)
  const [trimBusy, setTrimBusy] = useState(false)

  // Execution & history state
  const [advanced, setAdvanced] = useState(!automatic)
  const [pauseAfterFirst, setPauseAfterFirst] = useState(() => requestedFirstTake(source))
  const [previewChoice, setPreviewChoice] = useState<boolean | undefined>(
    source?.meta?.viral_stage === 'preview' ? true : undefined,
  )
  const [shotRemake, setShotRemake] = useState(() => source?.meta?.viral_stage === 'shot_frames')
  const [extractingFrames, setExtractingFrames] = useState(false)
  const [quote, setQuote] = useState<{
    request: CreateFlowRun; credits?: number; segments: number; seconds: number; billedDuration: number
    frameRun?: FlowRun; kind?: 'segments' | 'frame' | 'shot_frames' | 'shot_render' | 'direct_edit'
  }>()
  const quoteRef = useRef<AbortController | undefined>(undefined)
  const dismissQuote = useCallback(() => {
    quoteRef.current?.abort()
    quoteRef.current = undefined
    setQuote(undefined)
  }, [])
  const [submitting, setSubmitting] = useState(false)
  const [activeRun, setActiveRun] = useState<FlowRun | null>(restored ?? null)
  const [runError, setRunError] = useState('')
  const [openingCanvas, setOpeningCanvas] = useState(false)
  const videoInputRef = useRef<HTMLInputElement>(null)
  const pollRef = useRef<{ id: string | null; controller: AbortController } | null>(null)
  const composerRef = useRef<HTMLDivElement>(null)
  const [track, setTrack] = useState<HTMLDivElement | null>(null)
  const modelTrigger = useRef<HTMLButtonElement>(null)

  // Consume prefill coming from Home SmartStart if any
  useEffect(() => {
    const ui = useStudioUi.getState()
    const pf = ui.pendingForm
    if (restored || !pf || pf.recipeId !== APP_ID) return
    ui.setPendingForm(null)
    const firstImg = pf.values?.photo?.[0]
    if (firstImg?.url) {
      updateDirectEditOpts({ replaceProduct: true })
      setProduct({ url: normalizeMediaUrl(firstImg.url), name: firstImg.label || '产品图', width: firstImg.width, height: firstImg.height })
    }
    const firstVid = pf.values?.video?.[0]
    if (pf.viralVideo?.url) {
      setRefVideo(pf.viralVideo)
    } else if (firstVid?.url) {
      const vidUrl = normalizeMediaUrl(firstVid.url)
      setRefVideo({
        url: vidUrl,
        posterUrl: firstVid.poster_url ? normalizeMediaUrl(firstVid.poster_url) : undefined,
        name: firstVid.label || '参考视频',
        width: firstVid.width,
        height: firstVid.height,
        sourceKind: 'library',
      })
      loadVideoMeta(vidUrl).then((meta) => {
        if (meta.duration > 0) {
          setRefVideo((cur) => (cur && cur.url === vidUrl ? { ...cur, duration: cur.duration || meta.duration, width: cur.width || meta.w, height: cur.height || meta.h } : cur))
        }
      }).catch(() => {})
    }
    if (pf.talentId) {
      setTalentId(pf.talentId)
      updateDirectEditOpts({ replacePerson: true })
      update({ presenter: 'talent' })
    }
  }, [])

  useEffect(() => {
    return () => {
      pollRef.current?.controller.abort()
      quoteRef.current?.abort()
    }
  }, [])

  const modelGroups = useMemo(() => groupViralModels(remakeAllowedModels), [remakeAllowedModels])
  const directEditGroups = useMemo(() => groupDirectEditModels(directEditAllowedModels), [directEditAllowedModels])
  const selectedTalent = baseDirection.presenter === 'talent'
    ? talents.find(item => item.id === talentId && isUsableTalent(item))
    : undefined
  const canSupport = !!selectedTalent || (baseDirection.presenter === 'image' && !!baseDirection.portrait?.url)
  const supporting = canSupport && supportingId
    ? talents.find(item => item.id === supportingId && isUsableTalent(item))
    : undefined
  // Shared inputs can be removed in either mode. Use exactly the active
  // targets for the panel, quote, graph and history, even after a restore.
  const hasProduct = !!(product?.url || baseDirection.outfit?.url || baseDirection.outfitText.trim())
  const hasScene = !!(baseDirection.scene?.url || baseDirection.sceneText.trim())
  const directEditOpts = useMemo(() => ({
    ...directChoices,
    replaceProduct: directChoices.replaceProduct && hasProduct,
    replaceBackground: directChoices.replaceBackground && hasScene,
    replacePerson: directChoices.replacePerson && canSupport,
  }), [directChoices, hasProduct, hasScene, canSupport])
  const baseForm = useMemo<ViralVideoForm>(() => ({
    direction: baseDirection, product,
    refVideo,
    prompt,
    workMode,
    directEdit: directEditOpts,
    model: isDirectEdit ? directEditModelCode : modelCode,
    resolution,
    duration,
    language,
    aspectRatio,
    talentId: selectedTalent?.id,
    talentName: selectedTalent?.name,
    talentCover: selectedTalent?.cover_url ?? undefined,
    supportingTalentId: supporting?.id,
    supportingTalentName: supporting?.name,
  }), [baseDirection, product, refVideo, prompt, workMode, directEditOpts, isDirectEdit, directEditModelCode, modelCode, resolution, duration, language, aspectRatio, selectedTalent, supporting])

  const directorCatalog = useMemo(
    () => [...remakeAllowedModels, ...models.filter(m => !isGenerationVideoModel(m))],
    [remakeAllowedModels, models],
  )
  const routes = useMemo(() => automatic && !isDirectEdit ? directorRoutes(baseForm, directorCatalog, preferredImage) : undefined,
    [automatic, isDirectEdit, baseForm, directorCatalog, preferredImage])
  // A route change may shrink the reference allowance. Offer only routes
  // that can keep all the same visual inputs and continuity dependencies.
  const availableGroups = useMemo(
    () => isDirectEdit ? directEditGroups : routes ? groupViralModels(routes.models) : modelGroups,
    [isDirectEdit, directEditGroups, routes, modelGroups],
  )
  const selectedModel = isDirectEdit
    ? directEditModel
    : routes
      ? routes.models.find(m => m.code === directorModel) ?? pickDefaultViralModeModel('remake', routes.models, platformViralModes)
      : manualModel
  const imageModel = routes ? routes.still : preferredImage
  const direction = useMemo(() => routes ? { ...baseDirection, continuity: !!routes.still } : baseDirection,
    [baseDirection, routes])
  const form = useMemo<ViralVideoForm>(() => ({
    ...baseForm, direction, model: selectedModel?.code ?? (isDirectEdit ? directEditModelCode : modelCode),
  }), [baseForm, direction, selectedModel?.code, isDirectEdit, directEditModelCode, modelCode])
  const caps = useMemo(() => videoCaps(selectedModel), [selectedModel])

  // An older task may use a resolution or clip length the model retired.
  // Keep the submitted values visible until the user chooses a replacement.
  const savedModel = !automatic && !!saved && (isDirectEdit ? directEditModelCode : modelCode) === saved.model
  const originalSize = savedModel && resolution === saved.resolution
  const originalLength = savedModel && !saved.direction?.followSource && manualDuration === saved.duration
  useEffect(() => {
    if (!selectedModel) return
    if (!originalSize && !caps.resolutions.includes(resolution)) {
      const target = parseInt(resolution, 10) || 720
      const nearestRes = caps.resolutions.reduce((best, cur) =>
        Math.abs((parseInt(cur, 10) || 0) - target) < Math.abs((parseInt(best, 10) || 0) - target) ? cur : best,
      caps.resolutions[0])
      setResolution(nearestRes || fitOption(resolution, caps.resolutions, 'first'))
    }
    if (!originalLength && !caps.durations.includes(manualDuration)) {
      const nearest = caps.durations.reduce((best, cur) =>
        Math.abs(cur - manualDuration) < Math.abs(best - manualDuration) ? cur : best, caps.durations[0])
      setDuration(nearest)
    }
  }, [caps, resolution, manualDuration, selectedModel, originalSize, originalLength])

  const cost = useMemo(
    () => estimateViralVideoCost(form, selectedModel, models, imageModel),
    [form, selectedModel, models, imageModel],
  )
  const directSegs = useMemo(
    () => isDirectEdit ? directEditSegments(form, selectedModel) : [],
    [isDirectEdit, form, selectedModel],
  )
  const directHandoffs = useMemo(
    () => isDirectEdit ? directEditHandoffs(form, directEditOpts, selectedModel) : [],
    [isDirectEdit, form, directEditOpts, selectedModel],
  )
  const directLimitSec = useMemo(
    () => directEditMaxSegmentSeconds(selectedModel),
    [selectedModel],
  )
  const directCost = useMemo(
    () => isDirectEdit ? estimateDirectEditCost(form, directEditOpts, selectedModel, models) : undefined,
    [isDirectEdit, form, directEditOpts, selectedModel, models],
  )

  const previewFrame = reviewViralFrame(direction.presenter, previewChoice)
  const previewOnly = !isDirectEdit && !automatic && genMode === 'direct' && !cost.supportsR2V && previewFrame
  const pastedVideoUrl = useMemo(() => extractSocialVideoUrl(prompt), [prompt])

  const segments = useMemo(() => !isDirectEdit && followSource ? viralSegments(direction.shots, selectedModel, direction.revealShot) : [],
    [isDirectEdit, followSource, direction.shots, selectedModel, direction.revealShot])
  const remakeShots = useMemo(
    () => selectRemakeShots(direction.customShots || followSource ? direction.shots : plan.shots, plan.cuts),
    [direction.customShots, followSource, direction.shots, plan.shots, plan.cuts],
  )
  const shotRemakeActive = !isDirectEdit && !automatic && shotRemake && genMode === 'direct' && !!refVideo && !!product && remakeShots.length > 0
  const shotRemakeCost = useMemo(
    () => estimateShotRemakeCost(remakeShots, form, imageModel, selectedModel, models),
    [remakeShots, form, imageModel, selectedModel, models],
  )
  const canPause = !isDirectEdit && !automatic && !shotRemakeActive && (direction.garmentLook || direction.continuity) && segments.length > 1 && !search.has('work')
  const waitingForCuts = (followSource || shotRemake || (direction.customShots && !edited)) && plan.loading
  const retired = selectedModel && ((originalSize && !caps.resolutions.includes(resolution)) ||
    (originalLength && !followSource && !caps.durations.includes(manualDuration)))
  const validation = isDirectEdit
    ? directChoices.replacePerson && direction.presenter === 'talent' && !selectedTalent ? '需重新选择模特'
      : directEditOpts.replacePerson && supportingId && !supporting ? '请重新选择配角'
      : directEditError(form, directEditOpts, selectedModel)
    : automatic && engineLoaded && !selectedModel ? '当前服务不支持自动导演，请切换到专业模式'
    : automatic && duration > 120 ? '原速复刻支持 2 至 120 秒的原片，请裁剪片段或指定时长'
    : retired ? '原任务的规格已不支持，请重新选择生成参数'
    : canSupport && supportingId && !supporting ? '请重新选择配角'
    : shotRemakeActive && remakeShots.some(s => s.events?.length && !validEvents(s.events, s.seconds)) ? '请按时间顺序填写本镜内的停顿区间和动作时点'
    : shotRemakeActive
      ? (!form.product?.url ? '请先上传你的产品图' : !form.refVideo?.url ? '请先选择一条参考视频' : !selectedModel ? '请选择视频模型' : shotReferenceError(form, remakeShots.length, imageModel))
      : viralDirectionError(form, selectedModel, imageModel) || (!selectedModel ? '请选择视频模型' : '')
  const busy = !!uploadingImage || uploadingVideo || extractingFrames || submitting || !!quote
  const pickImage = (role: ViralRole, value: ViralProductImage | null) => {
    if (role === 'product') {
      if (value?.url !== product?.url) update({ productDetail: null, garmentLook: false, continuity: false })
      setProduct(value)
      if (value?.url) updateDirectEditOpts({ replaceProduct: true })
    } else if (role === 'portrait') {
      setTalentId(undefined)
      update({ portrait: value, presenter: value ? 'image' : 'auto' })
      if (value?.url) updateDirectEditOpts({ replacePerson: true })
    } else {
      update({ [role]: value })
      if (role === 'scene' && value?.url) updateDirectEditOpts({ replaceBackground: true })
    }
  }
  const uploadImage = async (role: ViralRole, file: File) => {
    if (uploadingImage) return
    if (fileMediaKind(file) !== 'image') {
      toast.error(t('请上传图片'))
      return
    }
    setUploadingImage(role)
    try {
      const up = await uploadFile(file, null, file.name)
      let w = up.width ?? undefined
      let h = up.height ?? undefined
      if (!w || !h) {
        const dims = await loadImageSize(up.url).catch(() => ({ w: 0, h: 0 }))
        if (dims.w && dims.h) { w = dims.w; h = dims.h }
      }
      pickImage(role, { url: normalizeMediaUrl(up.url), name: file.name, width: w, height: h })
    } catch (err: any) {
      toast.error(cleanError(err?.message) || t('图片上传失败'))
    } finally {
      setUploadingImage(null)
    }
  }

  const uploadLocalVideoFile = async (file: File) => {
    if (fileMediaKind(file) !== 'video') {
      toast.error(t('请上传 MP4 / MOV / WebM 格式的视频文件'))
      return
    }
    setUploadingVideo(true)
    const previewUrl = URL.createObjectURL(file)
    try {
      const [localMeta, up] = await Promise.all([
        loadVideoMeta(previewUrl).catch(() => ({ w: 0, h: 0, duration: 0 })),
        uploadFile(file, null, file.name),
      ])
      setRefVideo({
        url: normalizeMediaUrl(up.url),
        assetId: up.id,
        name: file.name,
        duration: localMeta.duration || undefined,
        width: up.width ?? (localMeta.w || undefined),
        height: up.height ?? (localMeta.h || undefined),
        sourceKind: 'upload',
      })
      toast.success(t('参考视频已上传'))
    } catch (err: any) {
      toast.error(cleanError(err?.message) || t('参考视频上传失败'))
    } finally {
      URL.revokeObjectURL(previewUrl)
      setUploadingVideo(false)
    }
  }

  const handleDropFiles = async (files: File[]) => {
    if (busy) return
    const image = files.find(f => fileMediaKind(f) === 'image')
    const video = files.find(f => fileMediaKind(f) === 'video')
    if (image) void uploadImage('product', image)
    if (video) void uploadLocalVideoFile(video)
  }
  const openTrimDialog = () => {
    if (!refVideo) return
    const dur = Math.max(1, refVideo.duration || 10)
    setTrimStart(0)
    const suggested = cost.supportsR2V && selectedModel?.billReferenceVideo ? 6 : dur > 15 ? 12 : dur
    setTrimEnd(Number(Math.min(dur, suggested).toFixed(1)))
    setTrimDialogOpen(true)
  }

  const applyTrim = async () => {
    if (!refVideo || trimBusy) return
    const len = trimEnd - trimStart
    if (len < 1) {
      toast.error(t('裁剪片段至少需要 1 秒'))
      return
    }
    setTrimBusy(true)
    try {
      const res = await trimVideoAsset({
        asset_id: refVideo.assetId,
        url: refVideo.url,
        start_sec: trimStart,
        end_sec: trimEnd,
      })
      setRefVideo({
        ...refVideo,
        transcript: res.transcript,
        transcriptCues: res.transcript_cues,
        url: normalizeMediaUrl(res.url),
        assetId: res.asset_id,
        posterUrl: res.poster_url ? normalizeMediaUrl(res.poster_url) : refVideo.posterUrl,
        duration: res.duration || len,
        width: res.width || refVideo.width,
        height: res.height || refVideo.height,
        name: `${refVideo.name.replace(/\s*\(\d+-\d+s\)$/, '')} (${trimStart.toFixed(0)}-${trimEnd.toFixed(0)}s)`,
      })
      toast.success(t('已裁剪参考片段（0 算力）'))
      setTrimDialogOpen(false)
    } catch (err: any) {
      toast.error(cleanError(err?.message) || t('裁剪失败'))
    } finally {
      setTrimBusy(false)
    }
  }

  const startChatGeneration = async () => {
    if (!product || !refVideo) return
    setSubmitting(true)
    try {
      const title = `爆款复刻 · ${(product.name || refVideo.name).replace(/\.[^.]+$/, '').slice(0, 18)}`
      const proj = await projectsApi.createProject({ name: title, description: prompt.trim() || undefined })
      const viralSkill = skills.find((sk) => sk.slug === 'tiktok-viral-clone' && sk.enabled && sk.global_enabled)
      const [transcript] = viralCaptions(refVideo, openingLimit ? [{ start: 0, end: openingLimit }] : [])
      const transcriptBlock = [
        refVideo.platform ? `来源平台：${refVideo.platform}` : '',
        refVideo.author ? `原作者：@${refVideo.author}` : '',
        transcript ? `原视频口播字幕：\n${transcript}` : '',
      ].filter(Boolean).join('\n')

      queueLaunch({
        projectId: proj.id,
        prompt: buildViralAgentPrompt(form, selectedModel),
        mode: 'agent',
        skillIds: viralSkill ? [viralSkill.id] : [],
        prefsPatch: {
          videoModels: selectedModel ? [selectedModel.code] : [],
          videoAspect: aspectRatio,
          videoResolution: resolution as any,
          duration: manualDuration,
          generateAudio: true,
        },
        home: {
          imported: {
            title: refVideo.name,
            text: transcriptBlock,
            source_url: refVideo.sourceUrl || '',
            cardTitle: '参考视频信息',
            images: [
              {
                kind: 'video',
                url: refVideo.url,
                width: refVideo.width || 1080,
                height: refVideo.height || 1920,
                duration: refVideo.duration,
                poster_url: refVideo.posterUrl,
                name: refVideo.name,
                source_url: refVideo.sourceUrl || '',
              },
              ...viralImages(form).map(({ image, label }) => ({
                kind: 'image' as const,
                url: image.url,
                width: image.width || 1000,
                height: image.height || 1000,
                name: label + ' · ' + image.name,
                source_url: '',
              })),
            ],
          },
          talentIds: viralTalents(form).map(member => member.id),
        },
      })
      navigate(`/projects/${proj.id}`)
    } catch (err: any) {
      toast.error(cleanError(err?.message) || t('进入画布对话失败'))
    } finally {
      setSubmitting(false)
    }
  }

  const beginReview = useCallback((id: string | null) => {
    dismissQuote()
    pollRef.current?.controller.abort()
    const poll = { id, controller: new AbortController() }
    pollRef.current = poll
    setEditing(!id)
    setActiveRun(null)
    setRunError('')
    return poll
  }, [dismissQuote])

  const linkReview = (id: string) => {
    if (id === reviewId) return
    const next = new URLSearchParams(search)
    next.set('run', id)
    setSearch(next, { preventScrollReset: true })
  }

  const startDirectGeneration = async (confirmed?: CreateFlowRun, frameRun?: FlowRun, audioMode?: RemakeAudioMode) => {
    const isShotStage2 = frameRun?.meta?.viral_stage === 'shot_frames'
    const isShotStage1 = !confirmed && !frameRun && shotRemakeActive
    const isDirectEditJob = !confirmed && !frameRun && isDirectEdit
    // Pricing has a separate lifetime. Cancelling an estimate must leave
    // the current result, playback and any in-flight review poll intact.
    const pricing = !confirmed && (isDirectEditJob || automatic || frameRun || isShotStage1 || segments.length > 1 || direction.garmentLook || direction.continuity)
    const poll = pricing ? { id: null, controller: new AbortController() } : beginReview(frameRun?.id ?? null)
    if (pricing) quoteRef.current = poll.controller
    else {
      if (frameRun) setActiveRun(frameRun)
      setSubmitting(true)
    }
    const { signal } = poll.controller
    try {
      let request = confirmed
      let quoteKind: 'segments' | 'frame' | 'shot_frames' | 'shot_render' | 'direct_edit' = 'segments'
      let quoteSegments = segments.length
      let quoteSeconds = duration
      let quoteBilled = billedDuration

      if (!request && isDirectEditJob) {
        if (!refVideo || !selectedModel) return
        const compiled = compileDirectEditVideo(form, directEditOpts, selectedModel)
        request = {
          app_id: APP_ID,
          title: `原片复刻 · ${((directEditOpts.replaceProduct && product?.name) || refVideo.name).replace(/\.[^.]+$/, '').slice(0, 18)}`,
          graph: compiled.graph,
          bindings: compiled.bindings,
          meta: {
            viral_stage: 'direct_edit',
            viral_video: viralRunMeta({ ...form, workMode: 'direct_edit', directEdit: directEditOpts }, true),
          },
        }
        quoteKind = 'direct_edit'
        quoteSegments = directSegs.length
        quoteSeconds = Number(directSegs.reduce((a, b) => a + b.length, 0).toFixed(1))
        quoteBilled = directSegs.reduce((a, b) => a + b.duration, 0)
      } else if (!request && isShotStage2 && frameRun) {
        request = compileShotRemakeRender(frameRun, selectedModel, {
          ...(audioMode ? { audioMode } : {}),
          resolution,
        })
        if (!request) throw new Error(t('请等待全部逐镜首帧绘制完成后再生成视频'))
        const durs = (request.graph.nodes.find(n => n.tool === 'concat_video')?.args?.viral_shot_durations as number[] | undefined) ?? []
        quoteKind = 'shot_render'
        quoteSegments = durs.length
        quoteSeconds = Number(durs.reduce((a, b) => a + b, 0).toFixed(1))
        quoteBilled = request.graph.nodes
          .filter(n => n.tool === 'generate_video')
          .reduce((sum, n) => sum + Number(n.args.duration || 0), 0)
      } else if (!request && frameRun) {
        request = renderViralFrame(frameRun)
        if (!request) throw new Error(t('请先生成首帧'))
        quoteKind = 'frame'
        quoteSegments = 1
        quoteSeconds = Number(request.graph.nodes[0].args.duration || duration)
      } else if (!request && isShotStage1) {
        if (!product || !refVideo || !remakeShots.length) return
        const cached = breakdownData?.videoUrl === refVideo.url ? breakdownData.frames : undefined
        const matchesCache = cached && cached.length === remakeShots.length &&
          cached.every((f, idx) => Math.abs(f.start - remakeShots[idx].start) < 0.05 && Math.abs(f.end - remakeShots[idx].end) < 0.05)
        let refFrames = matchesCache ? cached : undefined
        if (!refFrames) {
          setExtractingFrames(true)
          try {
            const res = await extractShotFrames({
              video_url: refVideo.url,
              shots: remakeShots.map(({ start, end }) => ({ start, end })),
            }, signal)
            if (signal.aborted) return
            refFrames = res.frames
          } finally {
            setExtractingFrames(false)
          }
        }
        if (!refFrames || refFrames.length !== remakeShots.length) {
          throw new Error(t('提取原片分镜参考帧失败，请重试'))
        }
        request = compileShotFramePreview(form, remakeShots, refFrames, imageModel, selectedModel)
        quoteKind = 'shot_frames'
        quoteSegments = remakeShots.length
        quoteSeconds = Number(remakeShots.reduce((a, b) => a + b.seconds, 0).toFixed(1))
        quoteBilled = shotRemakeCost.totalClipSeconds
      }
      if (!request) {
        if (!product || !refVideo) return
        // The confirmation reuses this exact request. Never extract a different
        // frame after pricing or carry this derived asset into a new upload.
        let quotedForm = form
        const opening = automatic && imageModel && directorFrameWindow(form, imageModel)
        const beforeOpening = automatic && imageModel && directorBeforeFrameWindow(form, imageModel)
        if (opening) {
          setExtractingFrames(true)
          try {
            const windows = beforeOpening ? [opening, beforeOpening] : [opening]
            const { frames } = await extractShotFrames({ video_url: refVideo.url, shots: windows }, signal)
            if (signal.aborted) return
            const frame = frames?.[0]
            if (!frame?.url || !Number.isFinite(frame.at) || frame.at < opening.start || frame.at >= opening.end) {
              throw new Error(t('提取原片分镜参考帧失败，请重试'))
            }
            const beforeFrame = beforeOpening ? frames?.[1] : undefined
            if (beforeOpening && (!beforeFrame?.url || !Number.isFinite(beforeFrame.at) || beforeFrame.at < beforeOpening.start || beforeFrame.at >= beforeOpening.end)) {
              throw new Error(t('提取原片分镜参考帧失败，请重试'))
            }
            quotedForm = { ...form, directorFrame: frame, ...(beforeFrame && { directorFrameBefore: beforeFrame }) }
          } finally {
            setExtractingFrames(false)
          }
        }
        const compiled = compileViralVideo(quotedForm, selectedModel, kind => kind === 'image' ? imageModel?.code : undefined, imageModel)
        request = {
          app_id: APP_ID, title: `TikTok 爆款复刻 · ${(product.name || refVideo.name).replace(/\.[^.]+$/, '').slice(0, 18)}`,
          ...(automatic && { client_request_id: directorRequestId() }),
          graph: automatic && allowRetake ? withDirectorRetake(compiled.graph)
            : canPause && pauseAfterFirst ? withFirstTakePreview(compiled.graph) : compiled.graph,
          bindings: compiled.bindings,
          meta: { viral_video: viralRunMeta(form, compiled.supportsR2V) },
        }
        if (previewOnly) request = previewViralFrame(request)
      }
      if (pricing) {
        setQuote({
          request, frameRun, kind: quoteKind,
          segments: quoteSegments, seconds: quoteSeconds, billedDuration: quoteBilled,
        })
        const { estimate } = await estimateFlowRun(request, signal)
        if (signal.aborted) return
        if (request.graph.nodes.some(n => n.args.viral_preview_first === true) && estimate.viral_preview_first !== true) {
          throw new Error(t('当前任务不支持首段预览'))
        }
        if (!acceptsDirectorQuote(request.graph, estimate)) {
          throw new Error(t(estimate.viral_director && directorJoin(request.graph)?.args.viral_retake_once
            ? '当前服务不支持自动补拍，请关闭补拍后重试' : '当前服务不支持自动导演，请切换到专业模式'))
        }
        const credits = estimate.credits
        if (credits == null || !Number.isFinite(credits) || credits < 0) throw new Error(t('价格已变更，请重新预估'))
        setQuote(prev => prev && { ...prev, credits, request: { ...prev.request, max_credits: credits } })
        return
      }
      if (directorJoin(request.graph)) setAllowRetake(false)
      const created = await createFlowRun(request)
      if (signal.aborted) return
      if (frameRun) setActiveRun(null)
      poll.id = created.id
      setEditing(false)
      linkReview(created.id)
      const finished = await waitForRun(created.id, signal, snap => {
        if (!signal.aborted) setActiveRun(snap)
      })
      if (signal.aborted) return
      if (finished.status === 'done') {
        if (isDirectorRun(finished) && finished.items?.[0]?.final?.some(v => v.kind === 'video' && v.url)) {
          toast.success(t('爆款同款视频已生成'))
        } else if (pendingFirstTake(finished)) toast.success(t('首段待确认'))
        else if (finished.meta?.viral_stage === 'shot_frames') toast.success(t('逐镜首帧已生成，请核对后生成视频'))
        else if (finished.items?.[0]?.status === 'needs_review' || viralOutputCheck(finished)?.status === 'attention') {
          toast.warning(t('视频已生成，请核对'))
        } else toast.success(t(request.meta?.viral_stage === 'preview' ? '首帧已生成' : '爆款同款视频已生成'))
      }
    } catch (err: any) {
      if (!signal.aborted) {
        // Older servers reject the generated "look" role as an out-of-order
        // upload. The user cannot reorder or supply that second image.
        const singleProductLook = pricing && !frameRun && !isShotStage1 && direction.garmentLook &&
          viralImages(form).length === 1 && !viralTalents(form).length
        const msg = singleProductLook && err?.message === t('请为每个来源连接一张不同的参考图，并检查图片顺序')
          ? t('系统未能识别自动试穿图，请联系管理员检查服务版本。无需重复上传商品图。')
          : cleanError(err?.message) || t('生成失败，请稍后重试')
        if (pricing) dismissQuote()
        else setRunError(msg)
        toast.error(t(msg))
      }
    } finally {
      if (!pricing && !signal.aborted) setSubmitting(false)
    }
  }


  const handleSubmit = () => {
    if (busy || waitingForCuts) return
    setAttempted(true)
    if (validation) {
      toast.error(t(validation))
      return
    }
    if (genMode === 'chat') void startChatGeneration()
    else void startDirectGeneration()
  }

  const reviewRun = useCallback(async (id: string, poll = beginReview(id)) => {
    const { signal } = poll.controller
    let received = false
    try {
      await waitForRun(id, signal, snap => {
        if (signal.aborted) return
        if (snap.app_id !== APP_ID) {
          poll.controller.abort()
          navigate('/apps/runs/' + id, { replace: true })
          return
        }
        received = true
        setActiveRun(snap)
      })
    } catch (err: any) {
      if (signal.aborted) return
      if (received) setRunError(cleanError(err.message))
      else navigate('/apps/runs/' + id, { replace: true })
    }
  }, [beginReview, navigate, waitForRun])

  // A shared link opens the review panel only. Never submit a render or
  // replace an in-progress draft just because a run ID appears in the URL.
  useEffect(() => {
    // A just-created run already has a poll when its URL reaches the router.
    if (reviewId && pollRef.current?.id === reviewId && !pollRef.current.controller.signal.aborted) return
    setSubmitting(false)
    if (restored && reviewId === restored.id && !['running', 'queued'].includes(restored.status)) {
      beginReview(reviewId)
      setActiveRun(restored)
      setEditing(restoreForm)
    } else if (reviewId && /^[a-zA-Z0-9_-]+$/.test(reviewId)) void reviewRun(reviewId)
    else beginReview(null)
  }, [reviewId, reviewRun, beginReview, restored, restoreForm])

  const reuse = (run: FlowRun, shots?: ViralDirection['shots'], tryOn = false) => {
    const saved = viralFormFromRun(run)
    if (!saved?.direction) return
    const nextWorkMode: ViralWorkMode = !tryOn && !shots && saved.workMode === 'direct_edit' ? 'direct_edit' : 'remake'
    setEditing(true)
    setWorkMode(nextWorkMode)
    setDirectEditOpts(saved.directEdit ?? defaultDirectEditOptions(saved))
    if (nextWorkMode === 'direct_edit') {
      setDirectEditModelCode(saved.model)
    } else {
      setModelCode(saved.model)
    }
    setRefVideo(saved.refVideo)
    setProduct(saved.product)
    setAspectRatio(saved.aspectRatio)
    setLanguage(saved.language)
    setDuration(saved.direction.followSource ? 10 : saved.duration)
    setResolution(saved.resolution)
    setEditPrompt(nextWorkMode === 'direct_edit' ? saved.prompt : '')
    setRemakePrompt(nextWorkMode === 'remake' ? saved.prompt : '')
    setTalentId(saved.talentId)
    setSupportingId(saved.supportingTalentId)
    setGenMode('direct')
    const auto = nextWorkMode === 'remake' && !tryOn && !shots && !search.has('work') && isDirectorRun(run)
    setAutomatic(auto)
    setDirectorModel(auto ? saved.model : '')
    setAdvanced(nextWorkMode === 'remake' && !auto)
    setAllowRetake(false)
    setPauseAfterFirst(tryOn || requestedFirstTake(run))
    setPreviewChoice(run.meta?.viral_stage === 'preview' ? true : undefined)
    setShotRemake(run.meta?.viral_stage === 'shot_frames')
    setTimeline(tryOn && saved.direction.followSource && run.meta?.viral_video?.controls?.shots?.length
      ? { url: saved.refVideo?.url, duration: saved.duration } : undefined)
    setEdited(!!shots || saved.direction.customShots)
    setRevealOverride(saved.direction.revealShot ? { url: saved.refVideo?.url, shot: saved.direction.revealShot } : undefined)
    setDraft(tryOn ? { ...saved.direction, garmentLook: true, continuity: false }
      : shots ? { ...saved.direction, customShots: true, shots } : saved.direction)
    if (tryOn) toast.success(t('已载入原素材并开启服装试穿，尚未提交生成。'))
    setAttempted(false)
    requestAnimationFrame(() => composerRef.current?.scrollIntoView({ block: 'start' }))
  }

  const inWorkspace = !editing && !!(activeRun || reviewId || submitting)
  useEffect(() => {
    if (inWorkspace) {
      referencePlayer.current?.pause()
      const result = resultRef.current
      if (result) (result.closest('.shell') ?? result).scrollIntoView({ block: 'start' })
    }
  }, [inWorkspace, activeRun?.id])

  const handleOpenInCanvas = async (run: FlowRun, editFilm = false, words?: import('@/api/videoAnalysis').SpeechCheckWord[]) => {
    const item = run.items?.[0]
    if (!item || openingCanvas) return
    setOpeningCanvas(true)
    try {
      const path = await openItemInCanvas(run, item, editFilm, words)
      navigate(path)
    } catch (err: any) {
      toast.error(cleanError(err?.message) || t('打开画布失败'))
    } finally {
      setOpeningCanvas(false)
    }
  }

  const applyBreakdown = (enableRemake = false) => {
    if (!breakdownData || breakdownData.videoUrl !== refVideo?.url) return
    const nextShots = applyBreakdownToShots(direction.shots, breakdownData.shots, plan.cuts)
    const patch: Partial<ViralDirection> = { customShots: true, shots: nextShots }
    const pType = breakdownData.playbook.presenter_type
    if ((pType === 'hands' || pType === 'none') && direction.presenter === 'auto') {
      patch.presenter = pType
    }
    update(patch)
    if (enableRemake) {
      setGenMode('direct')
      setShotRemake(true)
    }
    toast.success(t(enableRemake ? '已带入逐镜脚本并开启逐镜锁构图复刻' : '已将拆解分镜与动作填入拍摄脚本'))
  }

  // Extract outputs from activeRun
  const activeItem = activeRun?.items?.[0]
  const firstTake = pendingFirstTake(activeRun, models)
  const reviewingFrame = activeRun?.meta?.viral_stage === 'preview'
  const reviewingStoryboard = activeRun?.meta?.viral_stage === 'shot_frames'
  const reviewedFrame = reviewingFrame ? activeItem?.final?.find(v => v.kind === 'image' && v.url) : undefined
  const activeVideoOut = useMemo(() => {
    if (!activeItem) return undefined
    const fromFinal = (activeItem.final ?? []).find((v) => v.kind === 'video' && v.url)
    if (activeRun?.meta?.viral_video?.controls?.followSource || activeRun?.graph?.nodes?.some(n => n.args?.viral_durations || n.args?.viral_shot_durations)) {
      return ['done', 'needs_review'].includes(activeItem.status) ? fromFinal : undefined
    }
    if (fromFinal) return fromFinal
    const videoStep = (activeItem.steps ?? []).find((s) => s.tool === 'generate_video')
    return (videoStep?.outputs ?? []).find((v) => v.kind === 'video' && v.url)
  }, [activeItem, activeRun])
  const check = useViralOutputCheck(activeRun)
  const garmentWarning = check?.status === 'attention' && check.issues.some(key => key.startsWith('product_color_'))
  const checkedControls = activeRun?.meta?.viral_video?.controls
  const canTryOn = garmentWarning && activeRun && !activeRun.work_id && activeRun.own_run !== false &&
    checkedControls?.followSource === true && !checkedControls.styleOnly && !checkedControls.garmentLook && !checkedControls.continuity &&
    !['hands', 'none'].includes(checkedControls.presenter) && activeRun.meta?.viral_video?.supports_r2v === true
  // An interrupted replan can leave the previous completed file on the
  // queued item. Offer it separately, never as the current render or review.
  const previousFilm = activeRun?.status === 'interrupted' && isDirectorRun(activeRun) &&
    !activeRun.work_id && activeRun.own_run !== false && activeRun.items?.length === 1 &&
    activeItem?.status === 'queued' && activeItem.final?.length === 1 && activeItem.final[0].kind === 'video'
    ? activeItem.final[0].url : undefined
  const displayedVideo = firstTake?.output ?? activeVideoOut
  const directedFinal = !!activeVideoOut?.url && activeRun?.status === 'done' && isDirectorRun(activeRun)
  // An enterprise member's home workspace can contain personal, unlinked runs.
  // Keep the workspace header on every request so the server checks ownership.
  const shareable = (!team || team === homeWorkspace) && activeRun?.status === 'done' &&
    activeRun.total === 1 && !activeRun.failed_count && activeRun.own_run !== false && !activeRun.work_id &&
    !firstTake && activeItem && ['done', 'needs_review'].includes(activeItem.status) && activeItem.review_status !== 'rejected' &&
    activeItem.inputs?.ref_video?.length === 1 && activeItem.inputs.ref_video[0]?.kind === 'video' && activeItem.inputs.ref_video[0].url &&
    activeItem.final?.length === 1 && activeItem.final[0]?.kind === 'video' && activeItem.final[0].url
  const downloadButton = activeRun && displayedVideo?.url && <Button
    type="button"
    size={directedFinal ? 'default' : 'sm'}
    variant={directedFinal || (!firstTake && check?.status !== 'attention') ? 'default' : 'outline'}
    onClick={() => void downloadMedia(normalizeMediaUrl(displayedVideo.url!), `${activeRun.title || 'viral-video'}${firstTake ? '-01' : ''}.mp4`)}
  >
    <Download size={14} />
    {t(firstTake ? '下载首段' : !directedFinal && check?.status === 'attention' ? '下载待核对视频' : '下载成片 MP4')}
  </Button>
  const download = shareable && activeRun && downloadButton
    ? <div className="vl-delivery">
        {downloadButton}
        <ViralShareButton key={activeRun.id} id={activeRun.id} />
      </div>
    : downloadButton
  // Parallel steps can finish out of order. Present scripts in film order.
  const analyses = (activeItem?.steps ?? []).filter(step => step.tool === 'analyze_video' && step.result)
    .sort((a, b) => a.ref.localeCompare(b.ref, 'en', { numeric: true }))
  const analyzeStep = analyses[0]
  const combine = (key: string) => analyses.map(step => step.result?.[key]).filter(Boolean).join('\n\n')
  const breakdown = [
    [t('开场钩子'), combine('hook')], [t('剪辑节奏'), combine('pacing')], [t('口播台词'), combine('script')],
  ].filter(([, value]) => typeof value === 'string' && value.trim())
  const directEditRun = activeRun?.meta?.viral_stage === 'direct_edit' || activeRun?.meta?.viral_video?.work_mode === 'direct_edit'
  const directPrompts = (activeItem?.steps ?? [])
    .filter(step => step.tool === 'generate_video' && typeof step.args?.prompt === 'string' && step.args.prompt.trim())
    .map(step => String(step.args?.prompt ?? ''))
    .join('\n\n')
  const instructions = combine('video_prompt') || analyzeStep?.text || (directEditRun ? directPrompts : '')
  const isRunActive = !!activeRun && ['queued', 'running'].includes(activeRun.status)
  // Retrying just the analysis would reuse the same rejected wearing reference.
  const lookError = '试穿定妆图与商品的一致性未能确认，已停止生成视频。请检查商品图和定妆图'
  const rejectedLook = activeRun?.status === 'failed' && (runError.includes(lookError)
    || activeItem?.error?.includes(lookError) || activeItem?.steps?.some(s => s.status === 'failed' && s.error?.includes(lookError)))
  const recoveryShots = !rejectedLook && activeRun?.status === 'failed' && (analyses.length || activeItem?.steps?.some(s => s.tool === 'analyze_video' && s.status === 'done'))
    ? viralReviewPlan(activeRun) : []
  const failures = !rejectedLook && activeRun?.status === 'failed' && activeRun.meta?.viral_video?.controls?.followSource
    ? activeItem?.steps?.filter(step => step.status === 'failed').map(step => step.ref) ?? [] : []
  const rerunFrom = async (from: string, overrides: Record<string, Record<string, unknown>>, maxCredits?: number) => {
    if (!activeRun || !activeItem || busy || !from) return
    const poll = pollRef.current
    if (!poll || poll.id !== activeRun.id || poll.controller.signal.aborted) return
    setSubmitting(true)
    try {
      await rerunFlowItem(activeRun.id, activeItem.index, { from, overrides, max_credits: maxCredits })
      if (poll.controller.signal.aborted) return
      setRunError('')
      await reviewRun(activeRun.id, poll)
    } catch (err: any) {
      if (!poll.controller.signal.aborted) toast.error(cleanError(err.message) || t('生成失败，请稍后重试'))
    } finally {
      if (!poll.controller.signal.aborted) setSubmitting(false)
    }
  }
  const billedDuration = isDirectEdit
    ? directSegs.reduce((total, seg) => total + seg.duration, 0) || duration
    : segments.reduce((total, segment) => total + segment.duration, 0) || duration
  // Until we have the source timeline, the manual fallback (often 10 s)
  // is unrelated to the cost of a full-length remake.
  const showCost = isDirectEdit
    ? !!selectedModel && !waitingForCuts && !!refVideo?.duration && directSegs.length > 0
    : !(automatic && (allowRetake || duration > 120 || !product)) && selectedModel && !waitingForCuts && (shotRemakeActive || !followSource || (!!refVideo?.duration && segments.length > 0))
  const costTooltip = useMemo(() => {
    if (isDirectEdit && directCost) {
      return [
        ...(directCost.talentUsd > 0 ? [t('出镜角色') + ' · ' + formatCost(directCost.talentUsd)] : []),
        `${t('原片复刻')}（${resolution} · ${directCost.billedDuration}s${directCost.refVideoBilledSec > 0 ? ` + ${t('参考视频')} ${directCost.refVideoBilledSec}s` : ''}）：${formatCost(directCost.videoUsd)}`,
      ].join('\n')
    }
    if (shotRemakeActive) {
      return [
        ...(shotRemakeCost.talentUsd > 0 ? [t('出镜角色') + ' · ' + formatCost(shotRemakeCost.talentUsd)] : []),
        `${t('逐镜 2K 首帧')}（${shotRemakeCost.shotCount} ${t('镜头')}）：${formatCost(shotRemakeCost.framesUsd)}`,
        shotRemakeCost.mode === 'r2v'
          ? `${t('确认后原片动作引导成片')}（${shotRemakeCost.segmentCount} ${t('段')} · ${resolution} · ${shotRemakeCost.totalClipSeconds}s）：${formatCost(shotRemakeCost.videoUsd)}`
          : `${t('确认后逐镜视频生成')}（${resolution} · ${shotRemakeCost.totalClipSeconds}s）：${formatCost(shotRemakeCost.videoUsd)}`,
      ].join('\n')
    }
    const lines = [
      `${t('爆款视频拆解')}：${formatCost(cost.analyzeUsd)}`,
      ...(cost.talentUsd > 0 ? [t('出镜角色') + ' · ' + formatCost(cost.talentUsd)] : []),
      ...(cost.keyframeUsd > 0 ? [`${t(direction.continuity ? '统一参考图' : direction.garmentLook ? '试穿定妆图' : '原创开场首帧')} · ${formatCost(cost.keyframeUsd)}`] : []),
      ...(!previewOnly ? [`${t('视频生成')}（${resolution} · ${billedDuration}s${cost.refVideoBilledSec > 0 ? ` + ${t('参考视频')} ${cost.refVideoBilledSec}s` : ''}）：${formatCost(cost.videoUsd)}`] : []),
    ]
    return lines.join('\n')
  }, [isDirectEdit, directCost, shotRemakeActive, shotRemakeCost, cost, resolution, billedDuration, previewOnly, direction.continuity, direction.garmentLook, t])

  const quoteDirector = directorJoin(quote?.request.graph)
  const quotedRetake = quoteDirector?.args.viral_retake_once === true

  const openLink = () => {
    setLinkInitialUrl(pastedVideoUrl || '')
    setLinkDialogOpen(true)
  }

  const openModelPicker = () => {
    setModelOpen(true)
    requestAnimationFrame(() => modelTrigger.current?.scrollIntoView({ block: 'center', behavior: 'instant' }))
  }

  const brief = <>
    <div className="viral-brief">
      <textarea aria-label={t(isDirectEdit ? '修改指令' : '产品卖点与拍摄要求')} value={prompt} maxLength={MAX_PROMPT}
        onChange={e => setPrompt(e.target.value)}
        onPaste={e => {
          if (e.clipboardData.files.length) {
            e.preventDefault()
            void handleDropFiles(Array.from(e.clipboardData.files))
          }
        }}
        rows={isDirectEdit || direction.customShots ? 2 : 4}
        placeholder={t(isDirectEdit
          ? '例如，把房间换成阳光露台，保留人物和动作'
          : '描述卖点、目标受众或需要避开的内容')} />
      <small>{prompt.length} / {MAX_PROMPT}</small>
    </div>
    {!isDirectEdit && (advanced || direction.delivery) && <label className="flex flex-wrap items-center gap-2 text-xs font-semibold">{t('语气与口音')}
      <input className="min-w-0 flex-1 rounded-lg border border-line bg-sheet px-3 py-2 text-[13px] font-normal"
        maxLength={400} value={direction.delivery ?? ''} placeholder={t('例如，美式英语，朋友间随口聊天，保留停顿')}
        onChange={e => update({ delivery: e.target.value })} />
    </label>}
    {pastedVideoUrl && pastedVideoUrl !== refVideo?.sourceUrl && (
      <button type="button" className="viral-inline" onClick={openLink}><Link2 size={14} />
        {t('检测到爆款视频链接，点击解析为参考视频')}
      </button>
    )}
  </>

  return (
    <div className="native viral-page">
      <div className="viral-shell" data-live={inWorkspace}>
        <div hidden={inWorkspace} className="viral-draft">
        {activeRun && <div className="viral-resume">
          <span className="truncate" data-i18n-skip>{viralRunTitle(activeRun, t)}</span>
          {isRunActive && <Loader2 size={14} className="animate-spin" />}
          <Button type="button" size="sm" onClick={() => setEditing(false)}>{t('查看运行')}<ChevronRight size={14} /></Button>
          {!busy && <Button type="button" variant="outline" size="sm" onClick={() => reuse(activeRun)}>{t('复用设置')}</Button>}
        </div>}
        {runError && !activeRun && (
          <div role="alert" className="vl-alert">
            <div className="vl-alert-main">
              <span className="vl-alert-icon" aria-hidden><TriangleAlert size={16} /></span>
              <div className="vl-alert-body">
                <span className="vl-alert-msg">{t(runError)}</span>
              </div>
            </div>
          </div>
        )}
        <header className="viral-draft-head">
          <div>
            <div className="flex flex-wrap items-center gap-x-3">
              <h1 className="viral-title">{t('TikTok 带货视频爆款复刻')}</h1>
              <Link className="viral-inline mb-1" target="_blank" rel="noopener"
                to={isDirectEdit ? '/help?topic=apps&lesson=viral-video' : '/help?topic=apps&lesson=viral-director'}>
                <BookOpen size={14} />{t('视频复刻指南')}
              </Link>
            </div>
            <p className="viral-lead" role="status">{plan.loading && plan.progress
              ? <><Loader2 className="animate-spin" size={14} />{t(importStages[plan.progress.stage])}
                {!!plan.progress.total && <span className="font-semibold tabular-nums text-mark">
                  {Math.floor((plan.progress.completed || 0) * 100 / plan.progress.total)}% · {plan.progress.completed || 0} / {plan.progress.total}
                </span>}</>
              : restored ? <>{t('已复用任务参数和素材')} · <Link className="underline" to={'/apps/runs/' + restored.id} data-i18n-skip>{restored.title}</Link></>
              : plan.loading ? <><Loader2 className="animate-spin" size={14} />{t('正在分析原片分镜…')}</>
              : refVideo && plan.cuts.length ? <>{t('原片时间轴')} · {refVideo.duration?.toFixed(1)}s · {plan.cuts.length} {t('镜头')}</>
              : t('参考视频决定拍法，画面中的商品、人物和环境由你指定。')}</p>
          </div>
          <ol className="viral-stepper" aria-label={t('复刻步骤')}>
            {(isDirectEdit ? ['选择原片', '指定替换', '下载成片 MP4'] : automatic ? ['选择素材', '一键复刻', '下载成片 MP4'] : ['选择素材', '编排分镜', '生成片段', '核对成片']).map((label, i) => {
              const ready = isDirectEdit ? !!refVideo && !plan.loading : !!(refVideo && product && !plan.loading)
              const current = ready ? 1 : 0
              return <li key={label} aria-current={current === i ? 'step' : undefined}>
                <span>{i < current ? <Check size={14} /> : i + 1}</span>{t(label)}
              </li>
            })}
          </ol>
        </header>

        <div ref={composerRef} className={`viral-composer${dragOver ? ' is-dragging' : ''}`}
          onDragOver={e => {
            if (e.dataTransfer.types.includes('Files')) {
              e.preventDefault()
              setDragOver(true)
            }
          }}
          onDragLeave={e => {
            if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragOver(false)
          }}
          onDropCapture={() => setDragOver(false)}
          onDrop={e => {
            e.preventDefault()
            void handleDropFiles(Array.from(e.dataTransfer.files))
          }}>
          <input ref={videoInputRef} type="file" hidden accept="video/mp4,video/quicktime,video/webm,.mp4,.mov,.webm,.m4v"
            onChange={e => {
              const file = e.target.files?.[0]
              if (file) void uploadLocalVideoFile(file)
              e.target.value = ''
            }} />
          <div className="viral-mode-bar" data-testid="viral-work-mode-bar">
            <Segmented
              aria-label={t('创作模式')}
              value={workMode}
              options={[
                { value: 'direct_edit' as ViralWorkMode, label: t('原片复刻'), icon: <Wand2 />, disabled: busy },
                { value: 'remake' as ViralWorkMode, label: t('分镜跟拍'), icon: <Film />, disabled: busy },
              ]}
              onChange={(nextMode) => {
                if (workMode === nextMode) return
                setWorkMode(nextMode)
                setAttempted(false)
              }}
            />
            {isDirectEdit && refVideo
              ? <DirectEditStatus duration={refVideo.duration} loading={plan.loading} retry={plan.retry} segments={directSegs} handoffCount={directHandoffs.length} limitSec={directLimitSec} onTrim={openTrimDialog} busy={busy} />
              : <p>{t(isDirectEdit ? '锁定原片机位、动作与转场，直接定点替换商品、人脸或背景。' : '拆解原片分镜与口播结构，按商品与人设原创重拍。')}</p>}
          </div>
          <div className="viral-workspace" data-mode={workMode} data-director={automatic || isDirectEdit}>
            <ViralReference player={referencePlayer} clip={inWorkspace ? null : refVideo} onDuration={seconds => setRefVideo(old =>
              old && !old.duration && old.url === refVideo?.url ? { ...old, duration: seconds } : old)}
              maxSeconds={cost.supportsR2V && !followSource ? openingLimit : undefined}
              busy={uploadingVideo} upload={() => videoInputRef.current?.click()} link={openLink}
              library={() => setVideoLibOpen(true)} community={() => setCommunityOpen(true)}
              remove={() => { setRefVideo(null); setShotRemake(false) }} preview={() => setVideoPreviewOpen(true)} trim={openTrimDialog} />
            <aside className="viral-assets">
              <ViralSources clip={refVideo} product={product} talent={selectedTalent} direction={direction} update={update}
                optionalProduct={isDirectEdit} menu={sourceMenu} setMenu={setSourceMenu}
                advanced={advanced} toggleAdvanced={() => setAdvanced(open => !open)}
                supporting={supporting} supportingId={supportingId} chooseSupporting={id => {
                  setSupportingId(id)
                  if (id) updateDirectEditOpts({ replacePerson: true })
                }}
                chooseTalent={talent => {
                  setTalentId(talent.id)
                  update({ presenter: 'talent', portrait: null })
                  updateDirectEditOpts({ replacePerson: true })
                }}
                upload={uploadImage} pickImage={pickImage} busy={uploadingImage} />
            </aside>
            <div className="viral-work">
              {!isDirectEdit && <div className="viral-heading">
                <h2>{t('复刻设置')}</h2>
                {!search.has('work') && <Segmented aria-label={t('复刻设置')} value={automatic ? 'auto' : 'manual'}
                  options={[
                    { value: 'auto', label: t('AI 自动导演'), icon: <Sparkles />, disabled: busy },
                    { value: 'manual', label: t('专业模式'), disabled: busy },
                  ]} onChange={mode => {
                    if (automatic === (mode === 'auto')) return
                    setAutomatic(mode === 'auto')
                    setAdvanced(mode === 'manual')
                    setAllowRetake(false)
                    setAttempted(false)
                  }} />}
              </div>}
              {isDirectEdit ? <ViralDirectEditPanel
                openSource={setSourceMenu}
                shots={direction.shots}
                detectedReveal={plan.reveal}
                revealShot={direction.revealShot}
                setRevealShot={shot => setRevealOverride({ url: inputVideo?.url, shot })}
                opts={directEditOpts}
                updateOpts={updateDirectEditOpts}
                hasProduct={hasProduct}
                hasPerson={canSupport}
                hasScene={hasScene}
                onQuickPrompt={(text, examples) => setEditPrompt((cur) => {
                  const trimmed = cur.trim()
                  if (!trimmed || examples.includes(trimmed)) return text
                  if (trimmed.includes(text)) return cur
                  const value = `${trimmed}\n${text}`
                  return value.length > MAX_PROMPT ? cur : value
                })}
                busy={busy}
              >
                {brief}
              </ViralDirectEditPanel> : automatic ? <ViralDirectorPanel
                loading={plan.loading} retry={plan.retry} duration={refVideo?.duration} segments={segments.length}
                hasVideo={!!refVideo} continuity={!!direction.continuity} handoffs={directorHandoffs(form, selectedModel).length}
                shots={direction.shots} detectedReveal={plan.reveal} revealShot={direction.revealShot}
                setRevealShot={shot => setRevealOverride({ url: inputVideo?.url, shot })}
                beforeLook={!!direction.continuity && segments.some(s => s.productState === 'before')}
                retake={allowRetake} setRetake={setAllowRetake} busy={busy}>
                {brief}
              </ViralDirectorPanel> : <>
              {product && followSource && !shotRemakeActive && !['hands', 'none'].includes(direction.presenter) && (
                <label className="flex min-w-0 cursor-pointer items-start gap-2.5 rounded-xl border border-line bg-panel px-3 py-2.5 has-[:checked]:border-mark">
                  <Shirt className="mt-0.5 shrink-0 text-mark" size={16} />
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-baseline gap-x-2 text-sm font-medium">
                      {t('服装试穿')}
                      {cost.keyframeUsd > 0 && direction.garmentLook && <span className="text-xs text-mute">+ {formatCost(cost.keyframeUsd)}</span>}
                    </span>
                    <span className="viral-note mt-0.5 block">{t('另计 1 张试穿图。系统先对照商品图，再让所有片段共用同一造型。')}</span>
                  </span>
                  <input type="checkbox" aria-label={t('服装试穿')} className="mt-0.5 size-4 shrink-0 accent-mark"
                    checked={direction.garmentLook} disabled={busy} onChange={e => update({ garmentLook: e.target.checked, continuity: false })} />
                </label>
              )}
              {product && followSource && !shotRemakeActive && !['hands', 'none'].includes(direction.presenter) && (
                <label className="flex min-w-0 cursor-pointer items-start gap-2.5 rounded-xl border border-line bg-panel px-3 py-2.5 has-[:checked]:border-mark">
                  <Layers className="mt-0.5 shrink-0 text-mark" size={16} />
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-baseline gap-x-2 text-sm font-medium">
                      {t('统一人物与场景')}
                      {direction.continuity && cost.keyframeUsd > 0 && <span className="text-xs text-mute">+ {formatCost(cost.keyframeUsd)}</span>}
                    </span>
                    <span className="viral-note mt-0.5 block">{t('另计 1 张参考图。各段共用主角、商品和场景，原片引导动作。与服装试穿二选一。')}</span>
                  </span>
                  <input type="checkbox" aria-label={t('统一人物与场景')} className="mt-0.5 size-4 shrink-0 accent-mark"
                    checked={direction.continuity} disabled={busy} onChange={e => {
                      update({ continuity: e.target.checked, garmentLook: false })
                      if (e.target.checked) setPauseAfterFirst(true)
                    }} />
                </label>
              )}
              {canPause && <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-line bg-panel p-3 has-[:checked]:border-mark">
                <Film className="mt-0.5 shrink-0 text-mark" size={16} />
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-medium">{t('先看首段')} · {segments[0].duration}s</span>
                  <span className="viral-note mt-0.5 block">{t('生成首段后暂停，确认后再做其余片段。')}</span>
                </span>
                <input type="checkbox" aria-label={t('先看首段')} className="mt-0.5 size-4 shrink-0 accent-mark"
                  checked={pauseAfterFirst} disabled={busy} onChange={e => setPauseAfterFirst(e.target.checked)} />
              </label>}
              {refVideo && product && genMode === 'direct' && remakeShots.length > 0 && (
                <label className="flex min-w-0 cursor-pointer items-start gap-2.5 rounded-xl border border-line bg-panel px-3 py-2.5 has-[:checked]:border-mark">
                  <Layers className="mt-0.5 shrink-0 text-mark" size={16} />
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm font-medium">
                      {t('逐镜锁构图复刻')}
                      <span className="rounded bg-lime/35 px-1.5 py-px text-[10px] font-semibold text-editor-text">{t('高还原')}</span>
                      <span className="text-xs text-mute tabular-nums">
                        {remakeShots.length} {t('镜头')} · {remakeShots.reduce((s, x) => s + x.seconds, 0).toFixed(1)}s
                      </span>
                    </span>
                    <span className="viral-note mt-0.5 block">
                      {t('先按原片逐镜提取参考帧并重绘为你的商品 2K 首帧，核对满意后再逐镜生成视频并精准卡点拼接（支持所有视频模型）。')}
                    </span>
                  </span>
                  <input type="checkbox" aria-label={t('逐镜锁构图复刻')} className="mt-0.5 size-4 shrink-0 accent-mark"
                    checked={shotRemake} disabled={busy} onChange={e => {
                      setShotRemake(e.target.checked)
                      if (e.target.checked) update({ continuity: false, garmentLook: false, shotContinuity: draft.shotContinuity ?? true })
                    }} />
                </label>
              )}
              {shotRemakeActive && remakeShots.length > 1 && (
                <label className="flex items-start gap-2 rounded-xl border border-line bg-panel p-3 text-sm has-[:checked]:border-mark">
                  <input type="checkbox" checked={!!direction.shotContinuity} disabled={busy} className="mt-0.5 size-4 shrink-0 accent-mark"
                    onChange={e => update({ shotContinuity: e.target.checked })} />
                  <span>{t('后续镜头沿用首镜造型')}
                    <span className="viral-note mt-1 block">{t('首镜生成后再画其余镜头。每镜保留原构图，重绘首镜会更新全组。')}</span>
                  </span>
                </label>
              )}
              <div className="viral-route">
                <div className="viral-heading">
                  <h3>{t('视频时长')}</h3>
                  <Segmented aria-label={t('视频时长')} value={followSource ? 'source' : 'manual'}
                    options={[
                      { value: 'source', label: t('跟随原片'), disabled: !selectedModel?.maxReferenceVideos || (refVideo?.duration ?? 0) > 120 },
                      { value: 'manual', label: t('指定时长') },
                    ]} onChange={mode => {
                      if (mode === 'source') setGenMode('direct')
                      update(mode === 'source' ? { followSource: true, styleOnly: false,
                        style: direction.style.includes('pace') ? direction.style : [...direction.style, 'pace'] } : { followSource: false })
                    }} />
                </div>
                {(refVideo?.duration ?? 0) > 120 && <p className="viral-note mt-2">{t('原速复刻支持 2 至 120 秒的原片，请裁剪片段或指定时长')}</p>}
                {followSource ? <div className="viral-note mt-2">
                  {!!segments.length && <strong className="mr-2 text-editor-text tabular-nums">
                    {t('原片 {seconds} 秒 · 分 {count} 段生成').replace('{seconds}', String(duration)).replace('{count}', String(segments.length))}
                  </strong>}
                  {t('自动对齐清晰的切点和动作节奏，保留背景运动方向。风吹发丝等细节由模型生成。')}
                  {billedDuration !== duration && <span> {t('分段按模型实际生成秒数计费。')}({billedDuration}s)</span>}
                </div> : <div className="mt-2 flex flex-wrap gap-2">
                  {caps.durations.map(sec => <button key={sec} type="button" onClick={() => setDuration(sec)}
                    aria-pressed={duration === sec} className="rounded-lg bg-panel px-3 py-1 text-xs tabular-nums aria-pressed:bg-lime aria-pressed:text-black">{sec}s</button>)}
                </div>}
              </div>
              <ViralScript track={track} visible={!inWorkspace} key={refVideo?.url} language={language} plan={plan} edited={edited} seek={time => {
                const player = referencePlayer.current
                if (!player) return
                player.pause()
                player.currentTime = time
              }} restore={() => {
                setTimeline(undefined)
                setEdited(false)
                update({ customShots: true })
              }} clip={refVideo} direction={direction} update={update} duration={duration}
                extraActions={refVideo && plan.cuts.length > 0 ? (
                  <ViralBreakdownButton
                    key={JSON.stringify([refVideo.url, plan.cuts.map(c => [c.start, c.end])])}
                    url={refVideo.url}
                    cuts={plan.cuts}
                    hasResult={breakdownData?.videoUrl === refVideo.url}
                    onResult={data => setBreakdownData(data)}
                  />
                ) : null}>
                {brief}
              </ViralScript>
              {breakdownData && breakdownData.videoUrl === refVideo?.url && (
                <ViralBreakdownPanel
                  data={breakdownData}
                  duration={refVideo?.duration}
                  seek={time => {
                    const player = referencePlayer.current
                    if (!player) return
                    player.pause()
                    player.currentTime = time
                  }}
                  onApply={() => applyBreakdown(false)}
                  onEnableShotRemake={product ? () => applyBreakdown(true) : undefined}
                />
              )}
              {(advanced || firstFrameOnly || direction.styleOnly || selectedTalent || direction.presenter === 'image') && <div className="viral-route">
                <div className="viral-heading">
                  <h3>{t('参考方式')}</h3>
                  <Segmented aria-label={t('参考方式')} value={direction.styleOnly ? 'style' : 'shots'}
                    options={[
                      { value: 'shots', label: firstFrameOnly ? t('按原片分镜') : t('直接参考视频') },
                      { value: 'style', label: t('只提取风格') },
                    ]} onChange={mode => update({ styleOnly: mode === 'style' })} />
                </div>
                <p className="viral-note" role="status">
                  {direction.styleOnly ? t('仅参考选定风格，用你的素材生成首帧。')
                    : firstFrameOnly ? t('根据原片分镜生成首帧和逐镜说明。')
                      : t('原片参与视频生成，便于还原运镜和节奏。')}
                  {firstFrameOnly && <> {t('该模型只接收首帧和文字，无法直接跟随原片动作。')}</>}
                </p>
                {firstFrameOnly && !direction.styleOnly && modelGroups.some(group => group.key !== 'style') &&
                  <button type="button" className="mt-1 flex items-center gap-1 text-left text-xs font-medium text-mark hover:underline"
                    aria-haspopup="dialog" onClick={openModelPicker}>
                    {t('想让动作更接近原片？选择支持参考视频的模型')}<ChevronRight size={13} className="shrink-0" />
                  </button>}
                {genMode === 'direct' && !cost.supportsR2V && <label className="mt-2 flex items-center gap-2 text-xs">
                  <input type="checkbox" checked={previewFrame} onChange={e => setPreviewChoice(e.target.checked)} />
                  {t('先看首帧，确认后再生成视频')}
                </label>}
              </div>}
              </>}
            </div>
          </div>
          {!waitingForCuts && validation && (attempted || (refVideo && (isDirectEdit ? validation !== missingEdit : product) && engineLoaded)) &&
            <div className="px-5 pb-3 text-xs text-hot" role="alert">{t(validation)}</div>}
          <div ref={setTrack} className="viral-track-slot" />
          <div className="viral-controls">
            <div className="viral-settings">
                {/* 1. Model Picker */}
                <Popover open={modelOpen} onOpenChange={setModelOpen}>
                  <PopoverTrigger asChild>
                    <button ref={modelTrigger} type="button" className="viral-pill" data-active={modelOpen}>
                      <Film size={14} className="text-mark" />
                      <span className="max-w-[155px] truncate">{modelDisplay(selectedModel, (isDirectEdit ? directEditModelCode : automatic ? directorModel : modelCode) || t('选择视频模型'))}</span>
                      <ChevronDown size={13} className="text-mute" />
                    </button>
                  </PopoverTrigger>
                  <PopoverContent align="start" className="w-[340px] max-w-[calc(100vw-24px)] max-h-[420px] overflow-y-auto p-2">
                    <Link to="/help/models" target="_blank" rel="noopener"
                      className="mb-2 flex items-center gap-2 rounded-lg bg-panel px-2.5 py-2 text-xs font-semibold hover:bg-lime/20">
                      <BookOpen size={14} />{t('模型实测与费用')}<ChevronRight className="ml-auto" size={13} />
                    </Link>
                    <div className="space-y-3">
                      {isDirectEdit && <button type="button" className="w-full rounded-lg bg-panel px-3 py-2 text-left text-xs hover:bg-lime/20"
                        onClick={() => { setDirectEditModelCode(''); setModelOpen(false) }}>
                        {t('自动')} · {modelDisplay(pickDefaultViralModeModel('direct_edit', directEditAllowedModels, platformViralModes), '')}
                      </button>}
                      {!isDirectEdit && automatic && <button type="button" className="w-full rounded-lg bg-panel px-3 py-2 text-left text-xs hover:bg-lime/20"
                        onClick={() => { setDirectorModel(''); setModelOpen(false) }}>
                        {t('自动')} · {modelDisplay(pickDefaultViralModeModel('remake', routes?.models ?? [], platformViralModes), '')}
                      </button>}
                      {availableGroups.map((group) => (
                        <div key={group.key} className="space-y-1">
                          <div className="px-2 pt-1">
                            <div className="text-[11px] font-bold text-editor-text">{t(group.title)}</div>
                            <div className="text-[10.5px] text-mute">{t(group.subtitle)}</div>
                          </div>
                          {group.models.map((m) => {
                            const active = selectedModel?.code === m.code
                            return (
                              <button
                                key={m.code}
                                type="button"
                                onClick={() => {
                                  if (isDirectEdit) setDirectEditModelCode(m.code)
                                  else if (automatic) setDirectorModel(m.code)
                                  else {
                                    if (!m.maxReferenceVideos) update({ garmentLook: false, continuity: false })
                                    setModelCode(m.code)
                                  }
                                  setModelOpen(false)
                                }}
                                className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition ${
                                  active ? 'bg-lime/20 text-editor-text' : 'hover:bg-panel'
                                }`}
                              >
                                <div className="min-w-0">
                                  <div className="flex items-center gap-1.5 font-semibold">
                                    <span className="truncate">{modelDisplay(m)}</span>
                                    {m.maxReferenceVideos > 0 && !m.billReferenceVideo && (
                                      <span className="rounded bg-lime/35 px-1.5 py-px text-[10px] font-semibold">
                                        {t('推荐')}
                                      </span>
                                    )}
                                  </div>
                                  <div className="text-[11px] text-mute">
                                    {m.brand} · {modelPriceLabel(m, resolution, manualDuration)}
                                  </div>
                                </div>
                                {active && <Check size={14} className="shrink-0 text-mark" />}
                              </button>
                            )
                          })}
                        </div>
                      ))}
                      {!availableGroups.length && (
                        <div className="px-3 py-4 text-center text-xs text-mute">{t('正在加载可用视频模型…')}</div>
                      )}
                    </div>
                  </PopoverContent>
                </Popover>
                {/* 4. Settings popover (720p, 10 seconds, English, 9:16). */}
                <Popover open={specOpen} onOpenChange={setSpecOpen}>
                  <PopoverTrigger asChild>
                    <button type="button" className="viral-pill" data-active={specOpen}>
                      <SlidersHorizontal size={13} className="text-mute" />
                      <span className="tabular-nums">
                        {isDirectEdit
                          ? `${resolution} · ${!refVideo?.duration ? t('跟随原片') : duration + 's'} · ${aspectRatio}`
                          : `${resolution} · ${followSource && !refVideo?.duration ? t('跟随原片') : duration + 's'} · ${t(viralLanguageLabel(language))} · ${aspectRatio}`}
                      </span>
                    </button>
                  </PopoverTrigger>
                  <PopoverContent align="start" className="w-[320px] max-w-[calc(100vw-24px)] max-h-[76dvh] overflow-y-auto space-y-3.5 p-3.5">
                    <div className="space-y-1.5">
                      <div className="text-xs font-semibold text-mute">{t('分辨率')}</div>
                      <div className="flex flex-wrap gap-1.5">
                        {caps.resolutions.map((res) => (
                          <button
                            key={res}
                            type="button"
                            onClick={() => setResolution(res)}
                            className={`rounded-lg border px-2.5 py-1 text-xs font-medium transition ${
                              resolution === res ? 'border-mark bg-lime/25 text-editor-text' : 'border-line bg-panel text-mute hover:text-editor-text'
                            }`}
                          >
                            {res}
                          </button>
                        ))}
                      </div>
                    </div>

                    {!isDirectEdit && !automatic && <div className="space-y-1.5">
                      <div className="text-xs font-semibold text-mute">{t('视频时长')}</div>
                      <div className="flex flex-wrap gap-1.5">
                        {caps.durations.map((sec) => (
                          <button
                            key={sec}
                            type="button"
                            onClick={() => { setDuration(sec); update({ followSource: false }) }}
                            className={`rounded-lg border px-2.5 py-1 text-xs font-medium tabular-nums transition ${
                              !followSource && duration === sec ? 'border-mark bg-lime/25 text-editor-text' : 'border-line bg-panel text-mute hover:text-editor-text'
                            }`}
                          >
                            {sec}s
                          </button>
                        ))}
                      </div>
                    </div>}

                    {(!isDirectEdit || directEditOpts.audioMode === 'generated') && <div className="space-y-1.5">
                      <div className="flex items-center gap-1.5 text-xs font-semibold text-mute">
                        <Globe size={12} />
                        {t('口播语言')}
                      </div>
                      <div className="grid grid-cols-3 max-[360px]:grid-cols-2 gap-1.5">
                        {VIRAL_LANGUAGES.map((lang) => (
                          <button
                            key={lang.value}
                            type="button"
                            onClick={() => setLanguage(lang.value)}
                            className={`rounded-lg border px-2 py-1 text-xs font-medium transition ${
                              language === lang.value ? 'border-mark bg-lime/25 text-editor-text' : 'border-line bg-panel text-mute hover:text-editor-text'
                            }`}
                          >
                            {t(lang.label)}
                          </button>
                        ))}
                      </div>
                    </div>}

                    <div className="space-y-1.5">
                      <div className="text-xs font-semibold text-mute">{t('画面比例')}</div>
                      <div className="flex flex-wrap gap-1.5">
                        {VIRAL_ASPECTS.map((ratio) => (
                          <button
                            key={ratio}
                            type="button"
                            onClick={() => setAspectRatio(ratio)}
                            className={`rounded-lg border px-2.5 py-1 text-xs font-medium tabular-nums transition ${
                              aspectRatio === ratio ? 'border-mark bg-lime/25 text-editor-text' : 'border-line bg-panel text-mute hover:text-editor-text'
                            }`}
                          >
                            {ratio}
                          </button>
                        ))}
                      </div>
                    </div>
                  </PopoverContent>
                </Popover>
            </div>
            <div className="viral-run">
              {!isDirectEdit && !automatic && <Segmented aria-label={t('生成方式')} value={genMode}
                options={[
                  { value: 'chat', label: t('对话生成'), icon: <MessageSquare />, title: t('对话生成使用指定时长') },
                  { value: 'direct', label: t('一键直出'), icon: <Zap /> },
                ]} onChange={mode => {
                  if (mode === 'chat') {
                    setShotRemake(false)
                    if (followSource) {
                      update({ followSource: false })
                      toast.message(t('对话生成使用指定时长') + ' · ' + manualDuration + 's')
                    }
                  }
                  setGenMode(mode)
                }} />}
              <Button type="button" size="lg" className="viral-submit" disabled={busy || waitingForCuts} onClick={handleSubmit}
                aria-label={isDirectEdit ? t('一键原片复刻') : automatic ? t('一键复刻') : genMode === 'chat' ? t('进入画布对话生成') : t(shotRemakeActive ? '生成逐镜首帧' : previewOnly ? '生成首帧' : '一键直出同款视频')}
                title={genMode === 'chat' ? t('进入画布智能体对话，先看拆解脚本再逐步调整') : showCost ? costTooltip : undefined}>
                {submitting || extractingFrames || waitingForCuts ? <Loader2 size={17} className="animate-spin" /> : isDirectEdit ? <Wand2 size={17} /> : <Sparkles size={17} />}
                {extractingFrames ? t('正在提取参考帧…') : isDirectEdit ? t('一键原片复刻') : automatic ? t('一键复刻') : genMode === 'chat' ? t('进入画布') : t(shotRemakeActive ? '生成逐镜首帧' : previewOnly ? '生成首帧' : '生成视频')}
                {genMode === 'direct' && showCost && !extractingFrames && <span>· ≈ {formatCost(isDirectEdit && directCost ? directCost.totalUsd : shotRemakeActive ? shotRemakeCost.talentUsd + shotRemakeCost.framesUsd : previewOnly ? cost.totalUsd - cost.videoUsd : cost.totalUsd)}</span>}
              </Button>
            </div>
          </div>
        </div>

        </div>
        {inWorkspace && <section ref={resultRef}>
          {!activeRun ? <div className="vl-pending" role="status">
            {runError ? <><TriangleAlert size={18} />{runError}
              {reviewId && <Button onClick={() => void reviewRun(reviewId)}>{t('重新连接')}</Button>}</>
              : <><Loader2 size={20} className="animate-spin" />{t('正在获取任务进度…')}</>}
            <Button variant="outline" size="sm" onClick={() => setEditing(true)}>{t('返回编辑')}</Button>
          </div> : <ViralLiveWorkspace key={activeRun.id}
            run={activeRun} player={resultPlayer} back={() => setEditing(true)}
            disconnected={isRunActive && !!runError}
            firstTake={!!firstTake} finalUrl={firstTake ? undefined : activeVideoOut?.url}
            reviewRequired={!directedFinal && !!(garmentWarning || check || activeItem?.status === 'needs_review')}
            poster={activeVideoOut?.poster_url} still={reviewedFrame?.url}
            download={directedFinal && <>
              {download}
              <ViralDialogueRepair run={activeRun} busy={busy} rerun={rerunFrom} />
            </>}
            title={directedFinal ? t('爆款同款视频已就绪')
              : firstTake ? t('首段待确认')
              : garmentWarning ? t('服装需要核对')
              : check || activeItem?.status === 'needs_review' ? t('视频已生成，请核对')
              : activeRun.status === 'awaiting_confirmation' ? t('待确认')
              : isRunActive ? t(directEditRun ? '正在执行原片复刻…' : reviewingStoryboard ? '正在生成逐镜首帧…' : reviewingFrame ? '正在生成首帧…' : '正在复刻爆款同款视频…')
              : activeRun.status === 'done' ? t(directEditRun ? '原片复刻成片已就绪' : reviewingStoryboard ? '逐镜首帧已就绪，请核对' : reviewingFrame ? '首帧已生成' : '爆款同款视频已就绪')
              : t(directEditRun ? '本次原片复刻未完成' : '本次复刻未完成')}
            actions={<>
              {previousFilm && <Button type="button" size="sm"
                onClick={() => void downloadMedia(normalizeMediaUrl(previousFilm), `${activeRun.title || 'viral-video'}-previous.mp4`)}>
                <Download size={14} />{t('下载上一版 MP4')}
              </Button>}
              <Link
                to={`/apps/runs/${activeRun.id}`}
                className="text-xs font-medium text-mute hover:text-editor-text hover:underline"
              >
                {t('查看运行详情')}
              </Link>
              {(activeRun.meta?.viral_stage === 'render' || activeRun.meta?.viral_stage === 'shot_render') && activeRun.meta.preview_id &&
                <Link className="text-xs text-mark" to={'/apps/viral-video?run=' + encodeURIComponent(activeRun.meta.preview_id)}>
                  {t(activeRun.meta.viral_stage === 'shot_render' ? '查看逐镜首帧' : '原创开场首帧')}
                </Link>}
              {activeItem?.inputs?.ref_video?.[0]?.url && (directEditRun || activeItem.inputs.product?.[0]?.url) &&
                <Button type="button" size="xs" variant="outline" disabled={busy} onClick={() => reuse(activeRun)}>{t('复用设置')}</Button>}
              {activeVideoOut?.url && !isRunActive && activeItem && (
                <Button size="xs" variant={directedFinal ? 'outline' : 'default'} disabled={openingCanvas} onClick={() => void handleOpenInCanvas(activeRun, true)}>
                  <Scissors size={12} />{t('逐镜剪辑')}
                </Button>
              )}
              {activeItem && (
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={openingCanvas}
                  onClick={() => void handleOpenInCanvas(activeRun)}
                >
                  {openingCanvas ? <Loader2 size={12} className="animate-spin" /> : <LayoutGrid size={12} />}
                  {t('在画布中继续编辑')}
                </Button>
              )}
            </>}
            alert={runError && (() => {
              const raw = rejectedLook ? lookError : runError
              const sep = !rejectedLook ? raw.indexOf('：') : -1
              const stepTag = sep > 0 ? raw.slice(0, sep).trim() : ''
              const detail = sep > 0 ? raw.slice(sep + 1).trim() : raw
              const hasActions = isRunActive || (!!failures.length && (!reviewingStoryboard && !isDirectorRun(activeRun) || !!activeRun)) || (!!activeRun && recoveryShots.length > 0)
              return (
                <div role="alert" className="vl-alert">
                  <div className="vl-alert-main">
                    <span className="vl-alert-icon" aria-hidden><TriangleAlert size={16} /></span>
                    <div className="vl-alert-body">
                      {stepTag && <span className="vl-alert-tag">{stepTag}</span>}
                      <span className="vl-alert-msg">{t(detail)}</span>
                    </div>
                  </div>
                  {hasActions && (
                    <div className="vl-alert-actions">
                      {isRunActive && <Button size="sm" variant="outline" onClick={() => void reviewRun(activeRun.id)}>{t('重新连接')}</Button>}
                      {!!failures.length && !reviewingStoryboard && !isDirectorRun(activeRun) && <Button type="button" size="sm" variant="outline" disabled={busy}
                        onClick={() => void rerunFrom(failures[0], Object.fromEntries(failures.slice(1).map(ref => [ref, {}])))}>
                        <RefreshCw size={14} />{t('重试失败项')} · {failures.length} · {t('按实际调用结算')}
                      </Button>}
                      {!!failures.length && activeRun && <ViralRetry key={activeRun.id} run={activeRun}
                        models={models} busy={busy} rerun={rerunFrom} />}
                      {activeRun && recoveryShots.length > 0 && (
                        <Button type="button" size="sm" disabled={busy} onClick={() => {
                          reuse(activeRun, recoveryShots)
                          openModelPicker()
                        }}>{t('保留分镜，换模型')}</Button>
                      )}
                    </div>
                  )}
                </div>
              )
            })()}
            storyboard={reviewingStoryboard && (
              <ViralStoryboardPreview key={activeRun.id + String(activeRun.items[0]?.attempts)}
                run={activeRun}
                videoModel={selectedModel}
                busy={busy}
                isRunActive={isRunActive}
                onRerunShot={rerunFrom}
                onRenderVideo={(previewRun, audioMode) => void startDirectGeneration(undefined, previewRun, audioMode)}
              />
            )}
            review={<>
              {activeVideoOut?.url && <AlignmentNote run={activeRun} attention={check?.status === 'attention'} />}
              {reviewedFrame && <Button size="sm" disabled={busy || !renderViralFrame(activeRun)}
                onClick={() => void startDirectGeneration(undefined, activeRun)}>
                {submitting && <Loader2 size={14} className="animate-spin" />}{t('用这张首帧生成视频')}
              </Button>}
              {!directedFinal && download}
              {firstTake && <ViralFirstTake key={JSON.stringify([firstTake.runId, firstTake.token])}
                preview={firstTake} player={resultPlayer} busy={busy} proceed={rerunFrom} />}
              {canTryOn && <Button type="button" size="sm" disabled={busy} onClick={() => {
                resultPlayer.current?.pause()
                reuse(activeRun, undefined, true)
              }}><Shirt size={14} />{t('复用原素材试穿')}</Button>}
              {!isRunActive && !reviewingFrame && <ViralReview key={activeRun.id + ':' + activeVideoOut?.url}
                run={activeRun} url={activeVideoOut?.url} check={check}
                player={resultPlayer} busy={busy || openingCanvas} editWords={words => void handleOpenInCanvas(activeRun, true, words)}
                rerun={rerunFrom} edit={shots => reuse(activeRun, shots)}
                rejoin={(ref, omit) => rerunFrom(ref, { [ref]: { viral_omit: omit } }, 0)} />}
            </>}
            instructions={<>
              {!!breakdown.length && <dl className="grid gap-3 p-1 text-[13px] leading-relaxed">
                {breakdown.map(([label, value]) => <div key={label}>
                  <dt className="mb-1 font-semibold">{label}</dt>
                  <dd className="whitespace-pre-wrap wrap-anywhere text-mute">{value}</dd>
                </div>)}
              </dl>}
              {instructions && <details className="rounded-xl border border-line p-3" open={!breakdown.length}>
                <summary className="cursor-pointer text-xs font-semibold">{t('拍摄指令')}</summary>
                <pre className="mt-2 max-h-56 overflow-auto whitespace-pre-wrap wrap-anywhere font-sans text-xs leading-relaxed text-mute">
                  {instructions}
                </pre>
              </details>}
            </>}
          />}
        </section>}
        {!inWorkspace && <ViralRecentRuns active={activeRun} disabled={submitting} open={id => {
          if (id === activeRun?.id) setEditing(false)
          else if (id === reviewId) void reviewRun(id)
          else {
            pollRef.current?.controller.abort()
            linkReview(id)
          }
        }} />}
      </div>

      {/* A quote is tied to the exact graph and bindings the user reviewed. */}
      <Dialog open={!!quote} onOpenChange={open => { if (!open) dismissQuote() }}>
        <DialogContent className="native max-w-md">
          <DialogHeader>
            <DialogTitle>{t(
              quote?.kind === 'direct_edit' ? '确认原片复刻'
                : quoteDirector ? 'AI 自动导演' : quote?.kind === 'shot_frames' ? '确认生成逐镜 2K 首帧'
                  : quote?.kind === 'shot_render' ? '确认逐镜生成成片'
                    : quote?.frameRun ? '用这张首帧生成视频' : '确认分段生成',
            )}</DialogTitle>
            <DialogDescription>{
              quote?.kind === 'direct_edit'
                ? t('在原片像素、机位与转场上直接定点替换，无需生图或拆镜，完成后按原片时长裁切合成。')
                : quoteDirector
                ? t('确认总价后自动生成、校剪和择优，无需逐段确认。')
                : quote?.kind === 'shot_frames'
                ? t(quote.request.meta?.viral_shot_remake?.shared_first ? '首镜生成后再画其余镜头。每镜保留原构图，重绘首镜会更新全组。' : '仅生成逐镜 2K 锁构图首帧，每镜都可先审核或单独重绘，满意后再生成动态视频。')
                : quote?.kind === 'shot_render'
                  ? t(quote.request.meta?.viral_shot_remake?.render_mode === 'r2v'
                    ? '结合已确认的逐镜首帧与原片动作分段生成视频，并按原片切点精准拼接成完整成片。'
                    : '使用已确认的逐镜首帧分别生成短视频，并按原片切点精准拼接成完整成片。')
                  : quote?.frameRun ? quote.frameRun.title
                    : t('按原片时长分段生成，保留动作和说话节奏。分段生成可能有音色或画面差异。')
            }</DialogDescription>
          </DialogHeader>
          {quote && <div className="space-y-2 rounded-xl bg-panel p-4 text-sm tabular-nums">
            {quote.kind === 'direct_edit' ? (() => {
              const videoNode = quote.request.graph.nodes.find(n => n.tool === 'generate_video')
              const joinNode = quote.request.graph.nodes.find(n => n.tool === 'concat_video')
              const audioMode = joinNode?.args?.audio_mode
              const audioLabel = audioMode === 'source' ? '保留原声' : audioMode === 'mute' ? '静音' : '模型配音'
              return <>
                <p>
                  {quote.segments === 1
                    ? t('原片 {seconds} 秒 · 单次复刻（按 {billed}s 计费）').replace('{seconds}', String(quote.seconds)).replace('{billed}', String(quote.billedDuration))
                    : t('原片 {seconds} 秒 · 分 {count} 段复刻拼接（按 {billed}s 计费）').replace('{seconds}', String(quote.seconds)).replace('{count}', String(quote.segments)).replace('{billed}', String(quote.billedDuration))}
                </p>
                <p>{modelNameForCode(models, videoNode?.args?.model)} · {String(videoNode?.args?.resolution ?? resolution)} · {t(audioLabel)}</p>
              </>
            })() : quote.kind === 'shot_frames' ? <>
              <p>{t('共 {count} 镜 · 目标成片 {seconds} 秒').replace('{count}', String(quote.segments)).replace('{seconds}', String(quote.seconds))}</p>
              <p className="text-xs text-mute">{t('本次仅计费逐镜 2K 首帧生图（不含后续视频生成费用）。')}</p>
            </> : quote.kind === 'shot_render' ? <>
              {(() => {
                const meta = quote.request.meta?.viral_shot_remake as { render_mode?: string; audio_mode?: RemakeAudioMode } | undefined
                const audioLabel = meta?.audio_mode === 'source'
                  ? '沿用原片连续 BGM'
                  : meta?.audio_mode === 'mute'
                    ? '静音无配乐'
                    : '模型原生配音'
                return <>
                  <p>{t(meta?.render_mode === 'r2v' ? '原片 {seconds} 秒 · 分 {count} 段生成' : '共 {count} 镜 · 精准拼接 {seconds} 秒').replace('{count}', String(quote.segments)).replace('{seconds}', String(quote.seconds))}</p>
                  <p>{modelNameForCode(models, quote.request.graph.nodes[0]?.args?.model)} · {quote.request.graph.nodes[0]?.args?.resolution} · {t('模型计费总秒数')} {quote.billedDuration}s · {t(audioLabel)}</p>
                </>
              })()}
            </> : quote.frameRun ? <p>{modelNameForCode(models, quote.request.graph.nodes[0].args.model)} · {quote.seconds}s · {quote.request.graph.nodes[0].args.resolution}</p> : <>
              <p>{t('原片 {seconds} 秒 · 分 {count} 段生成').replace('{seconds}', String(quote.seconds)).replace('{count}', String(quote.segments))}</p>
              <p>{t('分段按模型实际生成秒数计费。')} {quote.billedDuration}s</p>
              {quote.request.graph.nodes.some(n => n.ref === 'look' && n.tool === 'generate_image') &&
                <p className="text-xs leading-relaxed text-mute">{t(
                  quote.request.graph.nodes.some(n => n.ref === 'look_before' && n.tool === 'generate_image')
                    ? '报价含变身前与盛装 2 张参考图。商品核对未通过时停止生成视频，已完成的生图和分析按实际计费。'
                    : quote.request.meta?.viral_video?.controls?.continuity
                      ? '报价含 1 张统一参考图。商品核对未通过时停止生成视频，已完成的生图和分析按实际计费。'
                      : '报价含 1 张试穿定妆图。若商品核对未通过，将停止生成视频，已完成的生图和分析按实际计费。',
                )}</p>}
              {quote.request.graph.nodes.some(n => n.args.viral_preview_first === true) &&
                <p className="rounded-lg bg-panel p-3 text-xs leading-relaxed">
                  <strong className="mb-1 block">{t('先看首段')}</strong>
                  {t(quote.request.meta?.viral_video?.controls?.continuity ? '先预留全片积分。暂停时结算参考图、各段分析和首段视频，释放剩余预留。' : '先预留全片积分。暂停时结算试穿图、各段分析和首段视频，释放剩余预留。')}
                </p>}
            </>}
            {quotedRetake && <p className="text-xs leading-relaxed text-mute">
              {t('上限包含一次补拍。补拍后即使未采用也会计费，未使用的预留积分将退回。')}
            </p>}
            <strong role="status" className="flex items-center gap-2">
              {quote.credits == null
                ? <><Loader2 className="animate-spin" size={14} />{t('正在估算')}</>
                : <>{t(quotedRetake ? '最高积分' : '预计积分')} · {quote.credits}</>}
            </strong>
          </div>}
          <DialogFooter>
            {quote?.kind === 'direct_edit' || quoteDirector || quote?.frameRun || quote?.kind === 'shot_frames' ? <Button variant="outline" onClick={dismissQuote}>{t('取消')}</Button> :
              <Button variant="outline" onClick={() => { dismissQuote(); update({ followSource: false }) }}>{t('指定时长')} · {manualDuration}s</Button>}
            <Button disabled={quote?.credits == null || submitting} onClick={() => {
              if (quote?.credits == null || submitting) return
              void startDirectGeneration(quote.request, quote.frameRun)
            }}>{t('确认生成')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {/* Dialogs */}
      <VideoLinkImportDialog
        open={linkDialogOpen}
        onOpenChange={setLinkDialogOpen}
        initialUrl={linkInitialUrl}
        billReferenceVideo={cost.supportsR2V && !!selectedModel?.billReferenceVideo}
        onImported={(ref) => {
          setRefVideo(ref)
          if (linkInitialUrl && prompt.includes(linkInitialUrl)) {
            setPrompt((p) => p.replace(linkInitialUrl, '').trim())
          }
        }}
        onSwitchUpload={() => videoInputRef.current?.click()}
      />

      <CommunityVideoPickerDialog
        open={communityOpen}
        onOpenChange={setCommunityOpen}
        onSelect={(ref) => setRefVideo(ref)}
        onSwitchLink={openLink}
        onSwitchUpload={() => videoInputRef.current?.click()}
      />

      <AssetPicker
        open={videoLibOpen}
        onOpenChange={setVideoLibOpen}
        max={1}
        onlyVideo
        label={t('我的视频')}
        onPick={(list) => {
          const a = list[0]
          if (!a) return
          const url = normalizeMediaUrl(a.url)
          setRefVideo(videoReference(a, t('参考视频')))
          if (!a.duration || !a.width || !a.height) {
            loadVideoMeta(url).then((meta) => {
              if (meta.duration > 0 || meta.w > 0) {
                setRefVideo((cur) => (cur && cur.url === url ? { ...cur, duration: cur.duration || meta.duration || undefined, width: cur.width || meta.w || undefined, height: cur.height || meta.h || undefined } : cur))
              }
            }).catch(() => {})
          }
        }}
      />

      {/* Reference Video Preview Dialog */}
      <Dialog open={videoPreviewOpen && !!refVideo} onOpenChange={setVideoPreviewOpen}>
        <DialogContent className="native max-w-2xl bg-sheet!">
          <DialogHeader>
            <DialogTitle className="truncate pr-8">{refVideo?.name || t('参考视频预览')}</DialogTitle>
            <DialogDescription>
              {refVideo?.sourceUrl || t('用于提取爆款钩子、运镜与镜头节奏的参考视频')}
            </DialogDescription>
          </DialogHeader>
          {refVideo && (
            <div className="space-y-3">
              <video
                src={refVideo.url}
                poster={refVideo.posterUrl}
                controls
                playsInline
                className="mx-auto max-h-[60dvh] w-full rounded-xl bg-black object-contain"
              />
              {refVideo.transcript && (
                <div className="rounded-xl border border-line bg-panel/60 p-3 text-xs leading-relaxed text-mute">
                  <div className="mb-1 font-semibold text-editor-text">{t('原视频字幕')}</div>
                  <p className="max-h-36 overflow-y-auto whitespace-pre-wrap">{refVideo.transcript}</p>
                </div>
              )}
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* Post-import Golden Clip Trim Dialog */}
      <Dialog open={trimDialogOpen && !!refVideo} onOpenChange={(o) => { if (!trimBusy) setTrimDialogOpen(o) }}>
        <DialogContent className="native max-w-md bg-sheet!">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 pr-8">
              <Scissors size={16} className="text-mark" />
              {t('裁剪参考视频黄金片段（0 算力）')}
            </DialogTitle>
            <DialogDescription>
              {t('截取最核心的开场钩子与演示动作（建议 4–6 秒），既聚焦爆款结构又能大幅降低按秒计费模型的算力消耗。')}
            </DialogDescription>
          </DialogHeader>
          {refVideo && (
            <div className="space-y-3">
              <video ref={trimPlayer} className="w-full max-h-[38dvh] rounded-lg bg-black" src={refVideo.url} controls playsInline
                onPlay={e => {
                  const v = e.currentTarget
                  if (v.currentTime < trimStart || v.currentTime >= trimEnd) v.currentTime = trimStart
                }}
                onTimeUpdate={e => { if (e.currentTarget.currentTime >= trimEnd) e.currentTarget.pause() }} />
              <div className="flex items-center justify-between text-xs font-semibold">
                <span className="text-mute">{t('已选片段')}</span>
                <span className="tabular-nums text-mark">
                  {trimStart.toFixed(1)}s – {trimEnd.toFixed(1)}s（{Math.max(0, trimEnd - trimStart).toFixed(1)}s）
                </span>
              </div>
              <div className="grid grid-cols-2 gap-3 text-xs">
                <ScrubField label={t('起始秒数')} suffix="s" min={0} max={Math.max(0, Number(((refVideo.duration || 10) - 1).toFixed(1)))} step={0.5} value={trimStart}
                  onChange={v => {
                    setTrimStart(v)
                    if (trimPlayer.current) trimPlayer.current.currentTime = v
                    if (trimEnd <= v + 1) setTrimEnd(Number(Math.min(refVideo.duration || 10, v + 2).toFixed(1)))
                  }} />
                <ScrubField label={t('结束秒数')} suffix="s" min={Math.min(refVideo.duration || 10, Number((trimStart + 1).toFixed(1)))} max={Number((refVideo.duration || 10).toFixed(1))} step={0.5} value={trimEnd}
                  onChange={end => {
                    setTrimEnd(end)
                    if (trimPlayer.current) trimPlayer.current.currentTime = Math.max(trimStart, end - 0.05)
                  }} />
              </div>
              <div className="flex flex-wrap gap-1.5">
                <Button type="button" size="xs" variant="outline" onClick={() => { setTrimStart(0); setTrimEnd(Math.min(refVideo.duration || 10, 5)) }}>
                  {t('前 5 秒')}
                </Button>
                <Button type="button" size="xs" variant="outline" onClick={() => { setTrimStart(0); setTrimEnd(Math.min(refVideo.duration || 10, 8)) }}>
                  {t('前 8 秒')}
                </Button>
              </div>
            </div>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={trimBusy} onClick={() => setTrimDialogOpen(false)}>{t('取消')}</Button>
            <Button type="button" disabled={trimBusy} onClick={() => void applyTrim()}>
              {trimBusy ? <Loader2 size={14} className="animate-spin" /> : <FolderOpen size={14} />}
              {trimBusy ? t('裁剪中…') : t('保存并使用片段')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
