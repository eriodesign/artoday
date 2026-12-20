import { importStages, downloadPercent } from '@/lib/videoImportProgress'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { hasModelZone, talentZoneValues } from '@/lib/talentApps'
import { RatioPicker } from '@/components/ui/RatioPicker'
import { Select, SelectTrigger, SelectContent, SelectItem, SelectValue } from '@/components/ui/select'
import { DraftTextarea } from '@/components/ui/DraftField'
import { DisplayImage } from '@/components/ui/display-image'
import { imageSrc } from '@/lib/imageUrl'
import { homeDraftKey, useWorkspacePrefs } from '@/stores/workspacePrefs'
import { useAuthStore } from '@/stores/auth'
import { useT } from '@/stores/locale'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import { Clock3, ArrowUpLeft, Maximize2, ArrowRight, Sparkles, Image as ImageIcon, Video, BookOpen, LayoutGrid, Link2, Loader2, UserRound, X, Play, Upload, Folder, ChevronRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { PromptLibrary, PromptLibraryIcon } from '@/components/PromptLibrary'
import { SkillPicker } from '@/components/skills/SkillPicker'
import { getTalent } from '@/api/talents'
import { talentFront } from '@/lib/talentPack'
import { TalentPickerDialog } from '@/components/talents/TalentPicker'
import { VideoLinkImportDialog } from '@/components/video/VideoLinkImportDialog'
import { ExampleStrip, recipeCost } from '@/components/TemplateCard'
import { AssetPicker } from '@/components/library/AssetPicker'
import { importVideoLink, videoReference, videoUploadHint } from '@/api/viralVideo'
import type { LibraryAsset } from '@/api/library'
import type { ViralVideoRef } from '@/lib/viralVideo'
import { libraryKind } from '@/lib/libraryMedia'
import { analyzeIntent, paramChips, type Suggestion } from '@/lib/intent'
import { APP_EXAMPLES, RECIPE_EXAMPLES, recipeOutputs } from '@/lib/recipeExamples'
import { detailPrefill, prefillTemplate, templateShape } from '@/lib/templateApp'
import { fetchLinkImport, type LinkImport } from '@/lib/boardUpload'
import { costLabel } from '@/lib/cost'
import { fileMediaKind, loadVideoMeta, normalizeMediaUrl, uploadFile } from '@/lib/media'
import { findModel } from '@/lib/models'
import { VIDEO_ASPECTS, VIDEO_DURATIONS, fitOption, sharedImageCaps, videoCaps } from '@/lib/modelCaps'
import { VIDEO_CAMERAS } from '@/lib/opNodes'
import { APPS } from '@/lib/apps'
import type { Recipe } from '@/lib/recipes'
import { cleanError } from '@/lib/brand'
import { toast } from '@/lib/toast'
import { cn } from '@/lib/utils'
import * as projectsApi from '@/api/projects'
import type { FlowValue } from '@/api/flows'
import { useStudioStore, type StudioMode } from '@/stores/studio'
import { useStudioUi } from '@/stores/studioUi'
import { useEngineStore } from '@/stores/engine'
import { allRecipes, useRecipeStore } from '@/stores/recipes'
import { isUsableTalent, useTalentStore } from '@/stores/talents'
import { useSkillsStore } from '@/stores/skills'
import { cancelAutoSubmit, clearDraft, dataUrlToFile, loadDraft, readAsDataUrl, saveDraft, type GuestDraft } from './guestDraft'
import './smartStart.css'

const MODES: Array<{ value: 'agent' | 'image' | 'video'; label: string }> = [
  { value: 'agent', label: '智能体' },
  { value: 'image', label: '图像' },
  { value: 'video', label: '视频' },
]
const modeIcons = { agent: Sparkles, image: ImageIcon, video: Video }
const MAX_IMAGES = 12
const RECENT_KEY = 'creator.home.recent'

const ICON = {
  attach: (
    <svg
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.65"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="3" y="4" width="18" height="16" rx="3" />
      <circle cx="9" cy="9" r="1.4" />
      <path d="m4 17 5-4 4 3 3-5 4 6" />
    </svg>
  ),
  library: (
    <svg
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.65"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M3 6h7l2 2h9v12H3z" />
    </svg>
  ),
  talent: (
    <svg
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.65"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="12" cy="8" r="4" />
      <path d="M4 21v-2a8 8 0 0 1 16 0v2" />
    </svg>
  ),
  go: (
    <svg
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.65"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M4 12h15m-6-6 6 6-6 6" />
    </svg>
  ),
}

interface Attachment extends Partial<ViralVideoRef> {
  key: string
  kind: 'image' | 'video'
  preview: string
  name: string
  /** Guest images stay local to the browser until login. */
  status: 'local' | 'uploading' | 'done' | 'error'
}

interface RecentInput {
  text: string
  mode: StudioMode
  skills: { id: string; name: string }[]
}

function loadRecent(key: string): RecentInput[] {
  try {
    const v = JSON.parse(localStorage.getItem(key) || '[]')
    return Array.isArray(v) ? v.filter(x => typeof x?.text === 'string' && ['agent','image','video'].includes(x.mode)
      && Array.isArray(x.skills) && x.skills.every((sk: RecentInput['skills'][number]) =>
        typeof sk?.id === 'string' && typeof sk.name === 'string')).slice(0, 6) : []
  } catch { return [] }
}

function storeRecent(key: string, list: RecentInput[]) {
  try {
    if (list.length) localStorage.setItem(key, JSON.stringify(list))
    else localStorage.removeItem(key)
  } catch { /* Browser storage can be unavailable. */ }
}

const shortName = (s: string) => (s.length > 16 ? `${s.slice(0, 16)}…` : s)

/** A transparent 31 px input toolbar button with a panel-colored hover state. */
function ToolTrigger({
  icon,
  label,
  title,
  onClick,
  iconOnly,
}: {
  icon: ReactNode
  label: string
  title: string
  onClick: () => void
  iconOnly?: boolean
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      aria-label={iconOnly ? label : undefined}
      className={cn(
        'inline-flex h-[31px] shrink-0 items-center justify-center gap-[5px] whitespace-nowrap rounded-md text-xs font-[650] text-mute transition-colors hover:bg-panel hover:text-editor-text',
        iconOnly ? 'w-[31px]' : 'px-1.5',
      )}
    >
      {icon}
      {!iconOnly && label}
    </button>
  )
}

/** Compact labeled selects for image and video settings. */
function ModeField({
  label,
  value,
  options,
  onChange,
}: {
  label: string
  value: string
  options: Array<{ value: string; label: string }>
  onChange: (v: string) => void
}) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger aria-label={label} className="h-[34px] w-auto rounded-lg bg-sheet">
        <span className="text-mute">{label}</span>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {options.map((o) => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}
      </SelectContent>
    </Select>
  )
}

function ModeFields({ mode }: { mode: StudioMode }) {
  const prefs = useStudioStore((s) => s.prefs)
  const setPrefs = useStudioStore((s) => s.setPrefs)
  const models = useEngineStore((s) => s.models)
  // Use the selected or default model's ratios and resolutions. Guests without a catalog get generic options.
  const icaps = sharedImageCaps(
    prefs.imageModels.length
      ? prefs.imageModels.map((c) => findModel(models, c))
      : [models.find((m) => m.modality === 'image' && m.isDefault)],
  )
  const vcaps = videoCaps(
    findModel(models, prefs.videoModels[0]) ?? models.find((m) => m.modality === 'video' && m.isDefault),
  )
  const opts = (xs: Array<string | number>, unit = '') => xs.map((x) => ({ value: String(x), label: `${x}${unit}` }))
  if (mode === 'image') {
    return (
      <div className="mt-[5px] flex flex-wrap gap-1.5" data-mode-fields="image">
        <RatioPicker showLabel
          label="比例"
          value={fitOption(prefs.aspectRatio, icaps.aspects)}
          options={icaps.aspects}
          onChange={(v) => setPrefs({ aspectRatio: v })}
        />
        <ModeField
          label="清晰度"
          value={fitOption(prefs.resolution, icaps.resolutions, 'last')}
          options={opts(icaps.resolutions)}
          onChange={(v) => setPrefs({ resolution: v as typeof prefs.resolution })}
        />
        <ModeField
          label="张数"
          value={String(prefs.count || 1)}
          options={opts([1, 2, 3, 4], ' 张')}
          onChange={(v) => setPrefs({ count: Number(v) })}
        />
      </div>
    )
  }
  if (mode === 'video') {
    return (
      <div className="mt-[5px] flex flex-wrap gap-1.5" data-mode-fields="video">
        <RatioPicker showLabel
          label="比例"
          value={prefs.videoAspect}
          options={VIDEO_ASPECTS}
          onChange={(v) => setPrefs({ videoAspect: v })}
        />
        <ModeField
          label="时长"
          value={String(prefs.duration)}
          options={opts(VIDEO_DURATIONS, ' 秒')}
          onChange={(v) => setPrefs({ duration: Number(v) })}
        />
        <ModeField
          label="分辨率"
          value={fitOption(prefs.videoResolution, vcaps.resolutions as Array<typeof prefs.videoResolution>, 'last')}
          options={opts(vcaps.resolutions)}
          onChange={(v) => setPrefs({ videoResolution: v as typeof prefs.videoResolution })}
        />
        <ModeField
          label="运镜"
          value={prefs.videoCamera}
          options={VIDEO_CAMERAS.map((c) => ({ value: c.value, label: c.label }))}
          onChange={(v) => setPrefs({ videoCamera: v })}
        />
      </div>
    )
  }
  return null
}

/**
 * The home composer accepts a brief, uploaded or pasted images, links, talent and saved prompts in agent,
 * image or video mode. Local rules suggest apps, missing assets and costs. Start opens a canvas with the
 * references. Save guest drafts before sign-in and resume afterwards.
 */
export function SmartStart({
  guest,
  onRequireAuth,
  seed,
}: {
  guest?: boolean
  onRequireAuth?: (reason: 'submit' | 'library', draft: GuestDraft) => void
  /** An app starter card can fill in the brief. */
  seed?: { text: string; n: number } | null
}) {
  const navigate = useNavigate()
  const talentsAll = useTalentStore((s) => s.list)
  const talentsLoaded = useTalentStore((s) => s.loaded)
  const talents = useMemo(
    () => (guest ? [] : talentsAll.filter((t) => isUsableTalent(t) && Object.keys(t.views ?? {}).length)),
    [talentsAll, guest],
  )
  const mine = useRecipeStore((s) => s.mine)
  const recipes = useMemo(() => allRecipes(guest ? [] : mine), [mine, guest])
  const controlMode = useStudioStore((s) => s.controlMode)
  const queueLaunch = useStudioStore((s) => s.queueLaunch)
  const skillItems = useSkillsStore((s) => s.items)
  const selectedSkillIds = useSkillsStore((s) => s.selectedIds)
  const deselectSkill = useSkillsStore((s) => s.deselectSkill)
  const chosenSkills = useMemo(
    () =>
      guest
        ? []
        : selectedSkillIds.map((id) => skillItems.find((sk) => sk.id === id && sk.enabled && sk.global_enabled)).filter((x): x is NonNullable<typeof x> => !!x),
    [guest, selectedSkillIds, skillItems],
  )

  const userId = useAuthStore(s => s.user?.id)
  const keepDraft = useWorkspacePrefs(s => s.general.keepDraft)
  const textKey = !guest && userId && keepDraft ? homeDraftKey(userId) : null
  const [text, setText] = useState(() => {
    try { return textKey ? sessionStorage.getItem(textKey) || '' : '' } catch { return '' }
  })
  const pendingDraft = useRef<(() => void) | null>(null)
  useEffect(() => {
    const flush = () => pendingDraft.current?.()
    window.addEventListener('pagehide', flush)
    return () => {
      window.removeEventListener('pagehide', flush)
      flush()
    }
  }, [textKey])
  useEffect(() => {
    if (!textKey) return
    pendingDraft.current = () => {
      pendingDraft.current = null
      try {
        if (text) sessionStorage.setItem(textKey, text)
        else sessionStorage.removeItem(textKey)
      } catch { /* Keep the draft in memory when session storage is unavailable. */ }
    }
    const timer = window.setTimeout(() => pendingDraft.current?.(), 250)
    return () => window.clearTimeout(timer)
  }, [textKey, text])
  const [atts, setAtts] = useState<Attachment[]>([])
  // Save the selected talent with the text so recommendations and runs retain the correct references after reload.
  const talentKey = textKey && textKey + '.talents'
  const [picked, setPicked] = useState<string[]>(() => {
    try {
      const saved = talentKey ? JSON.parse(sessionStorage.getItem(talentKey) || '[]') : []
      return Array.isArray(saved) ? saved.filter((x): x is string => typeof x === 'string') : []
    } catch { return [] }
  })
  useEffect(() => {
    if (!talentKey) return
    try {
      if (picked.length) sessionStorage.setItem(talentKey, JSON.stringify(picked))
      else sessionStorage.removeItem(talentKey)
    } catch { /* Keep the draft in memory when session storage is unavailable. */ }
  }, [talentKey, picked])
  // Drop deleted or inactive talent from restored drafts before submission.
  useEffect(() => {
    if (!talentsLoaded) return
    setPicked((p) => {
      const ok = p.filter((id) => talents.some((t) => t.id === id))
      return ok.length === p.length ? p : ok
    })
  }, [talentsLoaded, talents])
  const [dismissed, setDismissed] = useState<string[]>([])
  const [manualMode, setManualMode] = useState<StudioMode | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [dragOver, setDragOver] = useState(false)
  const [talentOpen, setTalentOpen] = useState(false)
  const [picking, setPicking] = useState(false)
  const [pickingVideo, setPickingVideo] = useState(false)
  const [videoMenuOpen, setVideoMenuOpen] = useState(false)
  const [videoLinkOpen, setVideoLinkOpen] = useState(false)
  const [videoLinkInitial, setVideoLinkInitial] = useState('')
  const recentKey = !guest && userId ? RECENT_KEY + '.' + userId : ''
  const [recent, setRecent] = useState(() => recentKey ? loadRecent(recentKey) : [])
  useEffect(() => setRecent(recentKey ? loadRecent(recentKey) : []), [recentKey])
  const [preview, setPreview] = useState<Attachment>()
  const [autoPending, setAutoPending] = useState(false)
  const [autoTimedOut, setAutoTimedOut] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)
  const videoFileRef = useRef<HTMLInputElement>(null)
  const areaRef = useRef<HTMLTextAreaElement>(null)
  const attsRef = useRef(atts)
  attsRef.current = atts

  const uploadInto = async (items: Attachment[], files: File[]) => {
    await Promise.all(
      items.map(async (it, i) => {
        try {
          const isVideo = it.kind === 'video'
          const [localMeta, up] = await Promise.all([
            isVideo && it.preview.startsWith('blob:')
              ? loadVideoMeta(it.preview).catch(() => ({ w: 0, h: 0, duration: 0 }))
              : Promise.resolve({ w: 0, h: 0, duration: 0 }),
            uploadFile(files[i], null, files[i].name),
          ])
          setAtts((a) =>
            a.map((x) =>
              x.key === it.key
                ? {
                    ...x,
                    status: 'done',
                    url: normalizeMediaUrl(up.url),
                    assetId: up.id,
                    sourceKind: 'upload',
                    width: up.width || localMeta.w || undefined,
                    height: up.height || localMeta.h || undefined,
                    duration: localMeta.duration || x.duration,
                  }
                : x,
            ),
          )
        } catch (err: any) {
          toast.error(`${it.name} 上传失败：${cleanError(err?.message) || ''}`)
          setAtts((a) => a.map((x) => (x.key === it.key ? { ...x, status: 'error' } : x)))
        }
      }),
    )
  }

  // Restore guest drafts after refresh, upload images on login and resume submissions that were started.
  useEffect(() => {
    if (!guest && !useRecipeStore.getState().loaded) void useRecipeStore.getState().load()
    const d = loadDraft()
    if (d) {
      setText(d.text)
      setManualMode(d.mode)
      const items: Attachment[] = d.images.map((im, i) => ({
        key: `draft-${i}-${im.name}`,
        kind: 'image',
        preview: im.dataUrl,
        name: im.name,
        status: guest ? 'local' : 'uploading',
      }))
      setAtts(items)
      if (guest) {
        if (d.autoSubmit) cancelAutoSubmit()
      } else {
        clearDraft()
        if (items.length)
          void Promise.all(d.images.map((im) => dataUrlToFile(im.dataUrl, im.name))).then((files) =>
            uploadInto(items, files),
          )
        if (d.autoSubmit) setAutoPending(true)
      }
    }
    // Revoke local preview URLs when leaving the home page.
    return () =>
      attsRef.current.forEach((a) => {
        if (a.preview.startsWith('blob:')) URL.revokeObjectURL(a.preview)
      })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Continuously save guest drafts and set autoSubmit only on Start.
  useEffect(() => {
    if (!guest) return
    const t = window.setTimeout(() => {
      const prev = loadDraft()
      saveDraft({
        text,
        mode: manualMode,
        images: atts.filter((a) => a.status === 'local').map((a) => ({ name: a.name, dataUrl: a.preview })),
        autoSubmit: prev?.autoSubmit,
      })
    }, 250)
    return () => window.clearTimeout(t)
  }, [guest, text, manualMode, atts])

  useEffect(() => {
    if (!seed) return
    setText(seed.text)
    window.requestAnimationFrame(() => {
      areaRef.current?.focus()
      areaRef.current?.setSelectionRange(seed.text.length, seed.text.length)
    })
  }, [seed])

  const translate = useT()
  const demo = useAuthStore(s => s.user?.demo_mode)
  const starting = useRef(false)
  const failedUpload = atts.some(a => a.status === 'error')
  const live = atts.filter((a) => a.status !== 'error')
  const liveImages = live.filter((a) => a.kind === 'image')
  const liveVideos = live.filter((a) => a.kind === 'video')
  const done = atts.filter((a) => a.status === 'done' && a.url)
  const uploading = atts.some((a) => a.status === 'uploading')
  const intent = useMemo(
    () => analyzeIntent(text, liveImages.length, talents, recipes, picked.length, liveVideos.length),
    [text, liveImages.length, liveVideos.length, talents, recipes, picked.length],
  )
  const uploadHint = intent.videoUrl ? videoUploadHint(intent.videoUrl) : ''
  const talentIds = useMemo(() => {
    const ids = [...picked]
    for (const t of intent.talents) if (!dismissed.includes(t.id) && !ids.includes(t.id)) ids.push(t.id)
    return ids
  }, [picked, intent.talents, dismissed])
  const chosenTalents = talentIds.map((id) => talents.find((t) => t.id === id)).filter(Boolean) as typeof talents
  const mode = manualMode ?? intent.mode
  const trimmed = text.trim()
  let rest = trimmed
  if (intent.url) rest = rest.replace(intent.url, '')
  if (intent.videoUrl) rest = rest.replace(intent.videoUrl, '')
  rest = rest.trim()
  const chips = [
    ...paramChips(intent.params),
    ...(intent.url ? ['商品链接'] : []),
    ...(intent.videoUrl ? ['参考视频链接'] : []),
  ]

  const draftNow = (autoSubmit: boolean): GuestDraft => ({
    text,
    mode: manualMode,
    images: atts.filter((a) => a.status === 'local').map((a) => ({ name: a.name, dataUrl: a.preview })),
    autoSubmit,
  })
  /** Save the guest draft before redirecting to sign-in for a restricted action. */
  const needAuth = (reason: 'submit' | 'library') => {
    const d = draftNow(reason === 'submit' && (!!trimmed || atts.length > 0))
    saveDraft(d)
    onRequireAuth?.(reason, d)
  }

  const addFiles = async (files: File[]) => {
    const media = files
      .filter((f) => fileMediaKind(f) !== null)
      .slice(0, Math.max(0, MAX_IMAGES - attsRef.current.length))
    if (!media.length) {
      if (files.length) toast.message(attsRef.current.length >= MAX_IMAGES ? `最多附 ${MAX_IMAGES} 个素材` : '仅支持图片或视频文件')
      return
    }
    if (guest) {
      if (media.some((f) => fileMediaKind(f) === 'video')) {
        toast.message('上传参考视频需要先登录')
        needAuth('library')
        return
      }
      const items: Attachment[] = await Promise.all(
        media.map(async (f, i) => ({
          key: `${Date.now()}-${i}-${f.name}`,
          kind: 'image' as const,
          preview: await readAsDataUrl(f),
          name: f.name,
          status: 'local' as const,
        })),
      )
      setAtts((a) => [...a, ...items].slice(0, MAX_IMAGES))
      return
    }
    const items: Attachment[] = media.map((f, i) => ({
      key: `${Date.now()}-${i}-${f.name}`,
      kind: fileMediaKind(f) === 'video' ? 'video' : 'image',
      preview: URL.createObjectURL(f),
      name: f.name,
      status: 'uploading',
    }))
    setAtts((a) => [...a, ...items])
    if (uploadHint && intent.videoUrl && items.some(item => item.kind === 'video')) {
      const link = intent.videoUrl
      setText(current => current.replace(link, '').trim())
    }
    await uploadInto(items, media)
  }

  const addLibraryAssets = (list: LibraryAsset[]) => {
    const items = list.slice(0, MAX_IMAGES - attsRef.current.length).map((x, i): Attachment => {
      const preview = normalizeMediaUrl(x.url)
      const base = { key: `lib-${x.id}-${Date.now()}-${i}`, preview, status: 'done' as const }
      if (libraryKind(x) === 'video') return { ...base, kind: 'video', ...videoReference(x, translate('参考视频')) }
      return { ...base, kind: 'image', name: x.name, url: preview, width: x.width ?? undefined, height: x.height ?? undefined }
    })
    setAtts(current => [...current, ...items].slice(0, MAX_IMAGES))
    for (const item of items) {
      if (item.kind !== 'video' || item.duration) continue
      loadVideoMeta(item.preview).then(meta => {
        if (meta.duration > 0) {
          setAtts(current => current.map(x => x.key === item.key ? { ...x, duration: meta.duration } : x))
        }
      }).catch(() => {})
    }
  }

  const removeAtt = (key: string) =>
    setAtts((a) => {
      const hit = a.find((x) => x.key === key)
      if (hit?.preview.startsWith('blob:')) URL.revokeObjectURL(hit.preview)
      return a.filter((x) => x.key !== key)
    })

  const removeTalent = (id: string) => {
    setPicked((p) => p.filter((x) => x !== id))
    setDismissed((d) => (d.includes(id) ? d : [...d, id]))
  }

  /**
   * Collect attachments and import product or social video links first. Keep the user on the page if an
   * import fails.
   */
  const collectImages = async (): Promise<{
    images: LinkImport['images']
    viralVideo?: ViralVideoRef
    info: Pick<LinkImport, 'title' | 'text' | 'source_url' | 'cardTitle'>
  }> => {
    const first = done.find(a => a.kind === 'video')
    let viralVideo: ViralVideoRef | undefined
    if (first?.url) {
      // Never include the temporary blob preview or attachment state in PendingForm.
      const { key, kind, preview, status, ...ref } = first
      viralVideo = { ...ref, url: first.url, sourceKind: first.sourceKind ?? 'upload' }
    }
    const media: LinkImport['images'] = done.map((a) => ({
      kind: a.kind,
      url: a.url!,
      width: a.width ?? (a.kind === 'video' ? 1080 : 0),
      height: a.height ?? (a.kind === 'video' ? 1920 : 0),
      duration: a.duration,
      poster_url: a.posterUrl,
      name: a.name,
      source_url: a.sourceUrl || '',
    }))
    const transcripts = done
      .filter((a) => a.transcript)
      .map((a) => `原视频字幕（${a.name}）：\n${a.transcript}`)
    let title = ''
    let textParts = [...transcripts]
    let sourceUrl = done.find((a) => a.sourceUrl)?.sourceUrl || ''
    let cardTitle: string | undefined = transcripts.length ? '参考视频信息' : undefined

    if (intent.videoUrl && !done.some((a) => a.sourceUrl === intent.videoUrl)) {
      setBusy('正在解析参考视频链接…')
      const vid = await importVideoLink(intent.videoUrl, undefined, event => {
        const pct = downloadPercent(event)
        setBusy(translate(importStages[event.stage]) + (pct == null ? '…' : ' ' + pct + '%'))
      })
      viralVideo = videoReference(vid, translate('参考视频'))
      media.unshift({
        kind: 'video',
        url: viralVideo.url,
        width: vid.width || 1080,
        height: vid.height || 1920,
        duration: vid.duration || undefined,
        poster_url: viralVideo.posterUrl,
        name: viralVideo.name,
        source_url: vid.source_url,
      })
      title = vid.title || title
      sourceUrl = vid.source_url || sourceUrl
      cardTitle = '参考视频信息'
      if (vid.transcript) textParts.unshift(`原视频口播字幕：\n${vid.transcript}`)
    }
    if (intent.url) {
      setBusy('正在导入商品链接…')
      const res = await fetchLinkImport(intent.url)
      media.push(...res.images)
      if (!title) title = res.title
      if (res.text) textParts.push(res.text)
      if (!sourceUrl) sourceUrl = res.source_url
      if (!cardTitle) cardTitle = '商品信息'
    }
    return {
      images: media,
      viralVideo,
      info: { title, text: textParts.join('\n\n'), source_url: sourceUrl, cardTitle },
    }
  }

  const hasSkills = chosenSkills.length > 0
  const hasInputs = live.length > 0 || talentIds.length > 0 || !!intent.url || !!intent.videoUrl
  const skillDefault = !rest && hasSkills && hasInputs
  const prompt = skillDefault ? translate('请按所选技能，结合参考素材完成创作。') : rest
  const action = skillDefault ? '按技能创作'
    : prompt ? (mode === 'agent' ? '开始创作' : mode === 'video' ? '生成视频' : '生成图像')
    : hasSkills ? '带入画布' : hasInputs ? '导入画布' : '新建画布'
  const hint = failedUpload ? '请移除上传失败的素材后重试'
    : uploading ? '素材上传中…'
    : !prompt && hasSkills ? '技能将保留在画布对话中，补充需求后再发送'
    : !prompt && hasInputs ? '只导入素材，不执行生成'
    : !prompt ? '输入需求，粘贴爆款视频链接，或添加商品图 / 参考视频'
    : skillDefault ? '将发送上方默认指令，输入文字即可替换'
    : mode === 'agent' && controlMode === 'confirm' ? '执行前确认费用'
    : hasSkills ? '技能将随需求一起发送到画布' : '在画布中查看进度和结果'

  const remember = () => {
    if (!recentKey || (!trimmed && !skillDefault)) return
    const item = { text: trimmed, mode, skills: chosenSkills.map(({ id, name }) => ({ id, name })) }
    const others = loadRecent(recentKey).filter(r => r.text !== item.text || r.mode !== mode ||
      r.skills.map(sk => sk.id).join() !== item.skills.map(sk => sk.id).join())
    storeRecent(recentKey, [item, ...others].slice(0, 6))
  }
  const restore = async (item: RecentInput) => {
    if (item.skills.length) {
      try {
        await useSkillsStore.getState().load()
      } catch { toast.error(translate('无法读取技能，请稍后重试')); return }
      const store = useSkillsStore.getState()
      if (item.skills.some(sk => !store.items.some(s => s.id === sk.id && s.enabled && s.global_enabled))) {
        toast.error(translate('原技能已停用或不可用，请重新选择'))
        return
      }
      store.setSelectedIds(item.skills.map(sk => sk.id))
    }
    setManualMode(item.mode)
    setText(item.text)
    areaRef.current?.focus()
  }

  const guard = () => {
    if (busy || starting.current) return false
    if (uploadHint && intent.videoUrl) {
      setVideoLinkInitial(intent.videoUrl)
      setVideoLinkOpen(true)
      return false
    }
    if (failedUpload) {
      toast.error(translate('请移除上传失败的图片后重试'))
      return false
    }
    if (uploading) {
      toast.message('图片还在上传，稍等一下')
      return false
    }
    return true
  }

  const fail = (err: any, fallback: string) => {
    toast.error(translate(cleanError(err?.message) || fallback))
    setBusy(null)
  }

  // Open a canvas in the chosen mode and place attachments and imported product images as references.
  const start = async () => {
    if (guest) {
      needAuth('submit')
      return
    }
    if (!guard()) return
    if (talentIds.length !== chosenTalents.length) {
      toast.error(translate('请重新选择可用的模特'))
      return
    }
    starting.current = true
    setBusy('正在新建画布…')
    try {
      const { images, info } = await collectImages()
      if ((intent.url || intent.videoUrl) && !images.length && !talentIds.length && !info.text && !rest) {
        throw new Error(translate('未找到参考素材，请添加图片或视频后重试'))
      }
      if (intent.url || intent.videoUrl) setBusy('正在新建画布…')
      const name = rest || info.title || chosenSkills[0]?.name || (images.length ? '新画布' : '未命名画布')
      const proj = await projectsApi.createProject({ name: shortName(name), description: trimmed || undefined })
      queueLaunch({
        projectId: proj.id,
        prompt,
        mode,
        skillIds: chosenSkills.map(skill => skill.id),
        draftOnly: !prompt && hasSkills,
        home: { imported: images.length || info.text ? { ...info, images } : undefined, talentIds },
      })
      remember()
      pendingDraft.current = null
      try { if (textKey) { sessionStorage.removeItem(textKey); sessionStorage.removeItem(textKey + '.talents') } } catch { /* Private browsing. */ }
      navigate(`/projects/${proj.id}`)
    } catch (err: any) {
      starting.current = false
      fail(err, '创建项目失败')
    }
  }

  // On login, wait for draft uploads and allow up to 2.5 seconds for detection and the talent library to catch up.
  useEffect(() => {
    if (!autoPending) return
    const t = window.setTimeout(() => setAutoTimedOut(true), 2500)
    return () => window.clearTimeout(t)
  }, [autoPending])
  useEffect(() => {
    if (!autoPending || guest || uploading) return
    if (!talentsLoaded && !autoTimedOut) return
    setAutoPending(false)
    void start()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoPending, uploading, text, talentsLoaded, autoTimedOut])

  const openForm = async (r: Recipe) => {
    if (guest) {
      needAuth('library')
      return
    }
    if (!guard()) return
    try {
      const { images } = await collectImages()
      const hasWigModel = ['wig_tryon', 'outfit_series'].includes(r.id) && !!talentIds[0]
      const front = hasWigModel ? talentFront(await getTalent(talentIds[0]))[0] : undefined
      if (hasWigModel && !front) throw new Error('请选择一张已确认的模特正面照')
      const { values, overrides } = prefillTemplate(
        r,
        images.map((im, i) => ({ ...im, label: done[i]?.name })),
        rest,
        intent.params,
        talentIds[0], front,
      )
      // Fill the talent reference slot with the selected identity pack. Wig try-on already has a front view above.
      if (talentIds[0] && r.marketForm && !hasWigModel && hasModelZone(r.id)) {
        const people = talentZoneValues(r.id, await getTalent(talentIds[0]))
        if (people) Object.assign(values, people)
      }
      useStudioUi.getState().setPendingForm({ recipeId: r.id, values: values as Record<string, FlowValue[]>, overrides })
      remember()
      pendingDraft.current = null
      try { if (textKey) { sessionStorage.removeItem(textKey); sessionStorage.removeItem(textKey + '.talents') } } catch { /* Private browsing. */ }
      navigate(`/apps/t/${encodeURIComponent(r.id)}`)
    } catch (err: any) {
      fail(err, '打开表单失败')
    }
  }

  const openCanvas = async (r: Recipe) => {
    if (guest) {
      needAuth('library')
      return
    }
    if (!guard()) return
    try {
      const { images, info } = await collectImages()
      setBusy('正在新建画布…')
      const proj = await projectsApi.createProject({ name: r.name.replace(/（.*?）/g, '').slice(0, 24) })
      const ui = useStudioUi.getState()
      ui.setPendingRecipe(r.id)
      const detail = r.marketForm && detailPrefill(r.id, rest, intent.params)
      if (detail) ui.setPendingForm({ recipeId: r.id, canvasProjectId: proj.id, values: {}, overrides: { image: { detail } } })
      if (images.length) ui.setPendingImport({ ...info, images })
      if (talentIds.length) ui.setPendingTalentIds(talentIds)
      navigate(`/projects/${proj.id}`)
    } catch (err: any) {
      fail(err, '创建项目失败')
    }
  }

  const openApp = async (id: string) => {
    if (guest) {
      needAuth('library')
      return
    }
    const app = APPS.find((a) => a.id === id)
    if (!app || !guard()) return
    try {
      const { images, viralVideo } = await collectImages()
      const photo: FlowValue[] = images
        .filter((im) => im.kind !== 'video')
        .map((im) => ({
          kind: 'image',
          url: im.url,
          width: im.width || undefined,
          height: im.height || undefined,
          label: im.name,
        }))
      const video: FlowValue[] = images
        .filter((im) => im.kind === 'video')
        .map((im) => ({
          kind: 'video',
          url: im.url,
          poster_url: im.poster_url,
          width: im.width || undefined,
          height: im.height || undefined,
          label: im.name,
        }))
      useStudioUi.getState().setPendingForm({
        recipeId: id,
        viralVideo: id === 'viral-video' ? viralVideo : undefined,
        values: { photo, ...(video.length ? { video } : {}) },
        overrides: {},
        talentId: talentIds[0],
      })
      navigate(app.path)
    } catch (err: any) {
      fail(err, '打开应用失败')
    }
  }

  const showSuggestions = !hasSkills && (intent.suggestions.length > 0 || !!intent.url || !!intent.videoUrl)
  return (
    <div aria-busy={autoPending || !!busy}>
      <fieldset
        disabled={autoPending || !!busy}
        data-name="设计对话输入"
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes('Files')) {
            e.preventDefault()
            setDragOver(true)
          }
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragOver(false)
        }}
        onDrop={(e) => {
          e.preventDefault()
          setDragOver(false)
          if (!busy && !autoPending) void addFiles(Array.from(e.dataTransfer.files))
        }}
        className={cn(
          'home-composer ad-key bg-sheet',
          dragOver && 'is-dragging',
        )}
      >
        <div className="compose-modes" role="group" aria-label="创作方式">
          {MODES.map(m => {
            const Icon = modeIcons[m.value]
            return (
              <button type="button" key={m.value} aria-pressed={m.value === mode} onClick={() => setManualMode(m.value)}>
                <Icon size={15} />{m.label}
              </button>
            )
          })}
        </div>
        {(atts.length > 0 || chosenTalents.length > 0 || chosenSkills.length > 0) && (
          <div data-refs>
            {chosenSkills.map(sk => (
              <div className="compose-ref" data-skill key={sk.id} title={sk.description || sk.name}>
                <span className="ref-icon"><BookOpen /></span>
                <span className="ref-caption"><small>技能</small><span data-i18n-skip>{sk.name}</span></span>
                <button type="button" aria-label={translate('移除技能') + ' · ' + sk.name} onClick={() => deselectSkill(sk.id)}><X /></button>
              </div>
            ))}
            {atts.map((a, i) => (
              <div className="compose-ref" key={a.key} data-state={a.status} title={a.name}>
                <button type="button" className="ref-thumb" aria-label={translate('预览') + ' · ' + a.name} onClick={() => setPreview(a)}>
                  {a.kind === 'video' ? (
                    a.posterUrl ? (
                      <img src={imageSrc(a.posterUrl, 128)} alt="" />
                    ) : (
                      <span className="grid h-full w-full place-items-center bg-black/80 text-white">
                        <Play size={14} fill="currentColor" />
                      </span>
                    )
                  ) : (
                    <img src={imageSrc(a.preview, 128)} alt="" />
                  )}
                  {a.status === 'uploading' ? <Loader2 className="animate-spin" /> : a.kind === 'video' ? <Play size={12} fill="currentColor" /> : <Maximize2 />}
                </button>
                <span className="ref-caption">
                  <small>{translate(a.kind === 'video' ? '参考视频' : '参考图')} {i + 1}</small>
                  <span>
                    {a.status === 'error'
                      ? '上传失败'
                      : a.status === 'uploading'
                        ? '上传中'
                        : a.kind === 'video'
                          ? (a.duration ? `${a.duration.toFixed(1)}s` : translate('视频'))
                          : a.width && a.height
                            ? a.width + ' × ' + a.height
                            : translate('图片')}
                  </span>
                </span>
                <button type="button" aria-label={`移除 ${a.name}`} onClick={() => removeAtt(a.key)}><X /></button>
              </div>
            ))}
            {chosenTalents.map(t => (
              <div className="compose-ref" key={t.id} title={picked.includes(t.id) ? '选中的模特' : '从文字里识别到的模特'}>
                {t.cover_url ? <DisplayImage className="ref-avatar" original={t.cover_url} displayUrl={t.cover_display_url} variant={128} alt="" /> : <span className="ref-icon"><UserRound /></span>}
                <span className="ref-caption"><small>模特</small><span data-i18n-skip>{t.name}</span></span>
                <button type="button" aria-label={`不用模特 ${t.name}`} onClick={() => removeTalent(t.id)}><X /></button>
              </div>
            ))}
          </div>
        )}
        <Dialog open={!!preview} onOpenChange={open => { if (!open) setPreview(undefined) }}>
          <DialogContent className="max-w-3xl">
            <DialogTitle>{translate(preview?.kind === 'video' ? '参考视频' : '参考图')}</DialogTitle>
            <DialogDescription className="truncate">{preview?.name}</DialogDescription>
            {preview && (preview.kind === 'video' ? (
              <video
                src={preview.url || preview.preview}
                poster={preview.posterUrl}
                controls
                playsInline
                className="mx-auto max-h-[70dvh] max-w-full rounded-lg bg-black object-contain"
              />
            ) : (
              <img src={preview.preview} className="mx-auto max-h-[70dvh] max-w-full rounded-lg object-contain" alt={preview.name} />
            ))}
          </DialogContent>
        </Dialog>

        <DraftTextarea
          ref={areaRef}
          value={text}
          onCommit={setText}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault()
              void start()
            }
          }}
          onPaste={(e) => {
            const files = Array.from(e.clipboardData.files)
            if (files.some((f) => fileMediaKind(f) !== null)) {
              e.preventDefault()
              void addFiles(files)
            }
          }}
          rows={2}
          aria-label="设计需求"
          aria-describedby="home-draft-hint"
          placeholder={skillDefault ? prompt : translate(hasSkills ? '补充本次需求，或添加参考图 / 参考视频…' : '描述你想创作的内容，粘贴爆款视频链接，或添加商品图 / 参考视频…')}
          className="block min-h-[57px] w-full resize-none border-0 bg-transparent text-editor-text placeholder:text-faint"
        />

        {chips.length > 0 && (
          <div className="mt-[5px] flex flex-wrap items-center gap-1">
            <span className="text-[11px] text-faint">识别到</span>
            {chips.map((c) => (
              <span key={c} className="rounded-xs bg-panel px-1.5 py-px text-[11px] text-editor-text/85">
                {c}
              </span>
            ))}
          </div>
        )}

        {(mode === 'image' || mode === 'video') && <ModeFields mode={mode} />}

        <div className="compose-tools">
          <input
            ref={fileRef}
            type="file"
            accept="image/*,video/mp4,video/quicktime,video/webm,.mp4,.mov,.webm,.m4v"
            multiple
            hidden
            onChange={(e) => {
              if (e.target.files) void addFiles(Array.from(e.target.files))
              e.target.value = ''
            }}
          />
          <input
            ref={videoFileRef}
            type="file"
            accept="video/mp4,video/quicktime,video/webm,.mp4,.mov,.webm,.m4v"
            hidden
            onChange={(e) => {
              if (e.target.files) void addFiles(Array.from(e.target.files))
              e.target.value = ''
            }}
          />
          <div className="home-reference-actions flex flex-wrap items-center gap-[3px] max-sm:basis-full" aria-label="添加创作参考">
            <ToolTrigger
              icon={ICON.attach}
              label="附图"
              title="附加图片或视频，可拖拽或粘贴"
              onClick={() => fileRef.current?.click()}
            />
            {guest ? (
              <ToolTrigger
                icon={<Video className="size-[15px]" />}
                label="参考视频"
                title="上传本地参考视频或解析 TikTok / 社媒链接"
                onClick={() => needAuth('library')}
              />
            ) : (
              <Popover open={videoMenuOpen} onOpenChange={setVideoMenuOpen}>
                <PopoverTrigger asChild>
                  <button
                    type="button"
                    title="上传本地参考视频、从我的视频中选择或解析 TikTok / 社媒链接"
                    className="inline-flex h-[31px] shrink-0 items-center justify-center gap-[5px] whitespace-nowrap rounded-md px-1.5 text-xs font-[650] text-mute transition-colors hover:bg-panel hover:text-editor-text"
                  >
                    <Video className="size-[15px]" />
                    参考视频
                  </button>
                </PopoverTrigger>
                <PopoverContent align="start" className="w-[226px] p-1.5">
                  <div className="space-y-0.5">
                    <button
                      type="button"
                      onClick={() => {
                        setVideoMenuOpen(false)
                        setVideoLinkInitial(intent.videoUrl || '')
                        setVideoLinkOpen(true)
                      }}
                      className="flex w-full items-center justify-between rounded-md px-2.5 py-2 text-left text-xs font-medium transition hover:bg-panel"
                    >
                      <span className="flex items-center gap-2"><Link2 size={14} className="text-mark" />{translate('粘贴链接')}</span>
                      <ChevronRight size={13} className="text-mute" />
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setVideoMenuOpen(false)
                        setPickingVideo(true)
                      }}
                      className="flex w-full items-center justify-between rounded-md px-2.5 py-2 text-left text-xs font-medium transition hover:bg-panel"
                    >
                      <span className="flex items-center gap-2"><Folder size={14} className="text-mark" />从我的视频中选择</span>
                      <ChevronRight size={13} className="text-mute" />
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setVideoMenuOpen(false)
                        videoFileRef.current?.click()
                      }}
                      className="flex w-full items-center justify-between rounded-md px-2.5 py-2 text-left text-xs font-medium transition hover:bg-panel"
                    >
                      <span className="flex items-center gap-2"><Upload size={14} className="text-mark" />上传本地视频</span>
                      <ChevronRight size={13} className="text-mute" />
                    </button>
                  </div>
                </PopoverContent>
              </Popover>
            )}
            <ToolTrigger
              icon={ICON.library}
              label="素材"
              title="从素材库选择图片或视频"
              onClick={() => (guest ? needAuth('library') : setPicking(true))}
            />
            <ToolTrigger
              icon={ICON.talent}
              label="模特"
              title="选择模特作为参考"
              onClick={() => (guest ? needAuth('library') : setTalentOpen(true))}
            />
            {guest ? (
              <ToolTrigger
                icon={<BookOpen className="size-[15px]" />}
                label="技能"
                title="选择 Skill 技能规范"
                onClick={() => needAuth('library')}
              />
            ) : (
              <SkillPicker home className="inline-flex h-[31px] shrink-0 items-center justify-center gap-[5px] whitespace-nowrap rounded-md px-1.5 text-xs font-[650] text-mute transition-colors hover:bg-panel hover:text-editor-text [&_svg]:size-[15px]" />
            )}
            {guest ? (
              <ToolTrigger
                icon={<PromptLibraryIcon />}
                label="提示词"
                title="提示词库"
                onClick={() => needAuth('library')}
              />
            ) : (
              <PromptLibrary
                trigger={(open) => (
                  <ToolTrigger icon={<PromptLibraryIcon />} label="提示词" title="提示词库" onClick={open} />
                )}
                current={text}
                onInsert={(x) => setText(x)}
              />
            )}
          </div>
          <div className="ml-auto flex items-center gap-[3px]">
            <Button className="h-8 px-[9px]" disabled={!!busy || uploading || failedUpload || autoPending} onClick={() => void start()} data-submit>
              {busy || uploading ? <Loader2 className="animate-spin" /> : ICON.go}
              {translate(busy ?? (uploading ? '上传中' : action))}
            </Button>
          </div>
        </div>
      </fieldset>
      <div className="compose-hint" id="home-draft-hint">
        <span role="status" className={failedUpload ? 'text-hot' : undefined}>
          {demo && !uploading && !failedUpload && <strong>{translate('演示模式 · 使用示例素材，不扣积分')}　</strong>}
          {translate(guest && !uploading && !failedUpload ? '点击开始后，才需要登录或注册。' : hint)}
        </span>
        <span className="hidden sm:inline">{translate('Shift + Enter 换行')}</span>
      </div>

      {!guest && (
        <>
          <AssetPicker
            open={picking}
            onOpenChange={setPicking}
            allowVideo
            max={Math.max(1, MAX_IMAGES - atts.length)}
            label="参考素材"
            onPick={addLibraryAssets}
          />
          <AssetPicker
            open={pickingVideo}
            onOpenChange={setPickingVideo}
            onlyVideo
            max={1}
            label="参考视频"
            onPick={addLibraryAssets}
          />
          <VideoLinkImportDialog
            open={videoLinkOpen}
            onOpenChange={setVideoLinkOpen}
            initialUrl={videoLinkInitial}
            onImported={(ref) => {
              setAtts((a) => [
                ...a,
                {
                  key: `vlink-${Date.now()}`,
                  kind: 'video' as const,
                  preview: ref.url,
                  ...ref,
                  status: 'done' as const,
                },
              ].slice(0, MAX_IMAGES))
              if (videoLinkInitial && text.includes(videoLinkInitial)) {
                setText((cur) => cur.replace(videoLinkInitial, '').trim())
              }
            }}
            onSwitchUpload={() => videoFileRef.current?.click()}
          />
          <TalentPickerDialog
            open={talentOpen}
            onOpenChange={setTalentOpen}
            selected={talentIds}
            desc="选中的人物会作为身份参考加入草稿。"
            onPick={(t) => {
              if (talentIds.includes(t.id)) removeTalent(t.id)
              else {
                setPicked((p) => [...p, t.id])
                setDismissed((d) => d.filter((x) => x !== t.id))
              }
            }}
          />
        </>
      )}

      {showSuggestions ? (
        <div className="mt-4" data-suggestions>
          <div className="mb-2 flex items-baseline gap-2">
            <span className="text-[13px] font-bold">更快的做法</span>
            <span className="text-[11px] text-faint">按你写的和附的图推荐，本地识别，不花积分</span>
          </div>
          <div className="grid gap-1.5">
            {intent.videoUrl && (
              <div className="flex items-center gap-2.5 rounded-lg border border-line bg-sheet p-1.5">
                <span className="grid h-16 w-[78px] shrink-0 place-items-center rounded-[3px] bg-panel text-mark">
                  <Video className="size-4" />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[13px] font-bold">导入参考视频链接</div>
                  <p className="mono truncate text-mute">{intent.videoUrl.replace(/^https?:\/\//, '')}</p>
                  <p className="mt-0.5 text-[11px] leading-snug text-mute">
                    {translate(uploadHint || '支持抖音、TikTok、Instagram Reels 和视频直链。有公开字幕时一并导入。')}
                  </p>
                </div>
                {!guest && (
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={() => {
                      if (uploadHint) {
                        videoFileRef.current?.click()
                        return
                      }
                      setVideoLinkInitial(intent.videoUrl!)
                      setVideoLinkOpen(true)
                    }}
                  >
                    {translate(uploadHint ? '改用本地上传' : '解析预览')}
                  </Button>
                )}
              </div>
            )}
            {intent.url && (
              <div className="flex items-center gap-2.5 rounded-lg border border-line bg-sheet p-1.5">
                <span className="grid h-16 w-[78px] shrink-0 place-items-center rounded-[3px] bg-panel text-mute">
                  <Link2 className="size-4" />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[13px] font-bold">导入商品链接</div>
                  <p className="mono truncate text-mute">{intent.url.replace(/^https?:\/\//, '')}</p>
                  <p className="mt-0.5 text-[11px] leading-snug text-mute">
                    开始时先抓取商品图放到画布上{rest ? '，再交给智能体' : ''}。淘宝 /
                    京东拦截时，用画布左侧「链接导入」里的收藏夹导入。
                  </p>
                </div>
              </div>
            )}
            {intent.suggestions.map((s) => (
              <SuggestionRow
                key={s.id}
                s={s}
                busy={!!busy}
                onForm={s.recipe ? () => void openForm(s.recipe!) : undefined}
                onCanvas={s.recipe ? () => void openCanvas(s.recipe!) : undefined}
                onApp={s.kind === 'app' ? () => void openApp(s.id) : undefined}
              />
            ))}
          </div>
        </div>
      ) : !guest && !hasSkills && !trimmed && !hasInputs && recent.length > 0 ? (
        <section className="compose-recent" aria-label={translate('最近指令')}>
          <span><Clock3 size={14} />最近指令</span>
          <div>
            {recent.map((r, i) => {
              const title = [...r.skills.map(sk => sk.name), r.text].filter(Boolean).join(' · ')
              return <button type="button" key={i} title={title} onClick={() => void restore(r)}>
                {r.skills.length > 0 && <BookOpen size={14} />}
                <span data-i18n-skip>{title}</span><ArrowUpLeft size={14} />
              </button>
            })}
          </div>
          <button type="button" onClick={() => { storeRecent(recentKey, []); setRecent([]) }}>清除</button>
        </section>
      ) : null}
    </div>
  )
}

/** Recommendation card with a sample, title, credits, rationale, missing inputs and an action. */
function SuggestionRow({
  s,
  busy,
  onForm,
  onCanvas,
  onApp,
}: {
  s: Suggestion
  busy: boolean
  onForm?: () => void
  onCanvas?: () => void
  onApp?: () => void
}) {
  const r = s.recipe
  const formable = r ? !templateShape(r).blocked : false
  const example = r
    ? r.marketForm
      ? { inputs: [], outputs: ['/market/' + r.id + '-example-sm.webp'] }
      : RECIPE_EXAMPLES[r.id]
    : APP_EXAMPLES[s.id]
  const outputs = r
    ? recipeOutputs(r)
    : s.id === 'viral-video'
      ? [{ kind: 'video' as const, count: 1, aspect: 9 / 16, label: '带货短视频' }]
      : []
  const inputs = r
    ? r.inputs.map((i) => i.label.replace(/（可选）/, ''))
    : s.id === 'viral-video'
      ? ['参考视频', '产品图']
      : ['实拍组图']
  return (
    <div className="flex items-center gap-2.5 rounded-lg border border-line bg-sheet p-1.5" data-suggestion={s.id}>
      <div className="w-[120px] shrink-0 overflow-hidden rounded-[3px]">
        <ExampleStrip example={example} inputs={inputs} outputs={outputs} height={64} />
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline gap-2">
          <span className="min-w-0 flex-1 truncate text-[13px] font-bold">{s.title}</span>
          {r && <span className="mono shrink-0 text-mute">{costLabel(recipeCost(r))}</span>}
        </div>
        <p className="mt-0.5 line-clamp-2 text-[11px] leading-snug text-mute">
          {s.reason}
          {s.ready ? <span className="text-ready"> · 素材齐了</span> : <span> · 还需要：{s.need.join('、')}</span>}
        </p>
        <div className="mt-1.5 flex flex-wrap items-center gap-1">
          {onApp && (
            <Button size="xs" variant={s.ready ? 'default' : 'outline'} disabled={busy} onClick={onApp}>
              打开应用
              <ArrowRight />
            </Button>
          )}
          {onForm && formable && (
            <Button size="xs" variant={s.ready ? 'default' : 'outline'} disabled={busy} onClick={onForm}>
              填表运行
              <ArrowRight />
            </Button>
          )}
          {onCanvas && (
            <Button
              size="xs"
              variant={formable ? 'ghost' : s.ready ? 'default' : 'outline'}
              disabled={busy}
              onClick={onCanvas}
            >
              <LayoutGrid />
              画布里打开
            </Button>
          )}
        </div>
      </div>
    </div>
  )
}
