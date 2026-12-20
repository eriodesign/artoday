import { StudioMenu } from '@/components/studio/canvas/BoardMenu'
import { RunCheck } from '@/components/studio/RunCheck'
import { useRunCheck } from '@/stores/runCheck'
import { useAuthStore } from '@/stores/auth'
import { lastProjectKey } from '@/stores/workspacePrefs'
import { useCanvasPrefs } from '@/stores/canvasPrefs'
import { lazy, Suspense, useCallback, useEffect, useState } from 'react'
import { allRecipes, useRecipeStore } from '@/stores/recipes'
import { hasModelZone } from '@/lib/talentApps'
import { studioActions } from '@/lib/studioActions'
import { useNavigate, useParams } from 'react-router-dom'
import { RouteLoading } from '@/components/ui/RouteLoading'
import { toast } from '@/lib/toast'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useBoardStore } from '@/stores/board'
import { hasPageBoundWork, useStudioStore } from '@/stores/studio'
import { useStudioUi } from '@/stores/studioUi'
import { placeImported } from '@/lib/boardUpload'
import { useEngineStore } from '@/stores/engine'
import { useSkillsStore } from '@/stores/skills'
import { cn } from '@/lib/utils'
import { useTalentStore } from '@/stores/talents'
import { FlowViewProvider } from '@/components/studio/FlowOverview'
import { VideoStudio } from '@/components/studio/VideoStudio'
import { VideoAnalysisDialog } from '@/components/studio/VideoAnalysisDialog'
import { findFilm, restoreFilm } from '@/stores/filmDesk'
import { BoardCanvas, SharedPreview } from '@/components/studio/BoardCanvas'
import { CanvasLoadError, FormatRepair } from '@/components/studio/CanvasRecovery'
import { AgentPanel, AgentRail } from '@/components/studio/AgentPanel'
import { StudioSidebar } from '@/components/studio/shell/StudioSidebar'
import { StudioTopBar } from '@/components/studio/StudioTopBar'

const EpisodeStudio = lazy(async () => ({ default: (await import('@/components/studio/EpisodeStudio')).EpisodeStudio }))
const LayerEditor = lazy(async () => ({ default: (await import('@/components/studio/LayerEditor')).LayerEditor }))
const MarkEditor = lazy(async () => ({ default: (await import('@/components/studio/MarkEditor')).MarkEditor }))
const MarketDialog = lazy(async () => ({ default: (await import('./MarketForm')).MarketDialog }))
const PreviewModal = lazy(async () => ({ default: (await import('@/components/studio/PreviewModal')).PreviewModal }))
const ModelCompareDialog = lazy(async () => ({ default: (await import('@/components/studio/ModelCompareDialog')).ModelCompareDialog }))
const EngineSettingsDialog = lazy(async () => ({ default: (await import('@/components/studio/EngineSettingsDialog')).EngineSettingsDialog }))

const AUTOSAVE_MS = 1500

// Expose the store in development for browser automation and debugging.
if (import.meta.env.DEV) {
  Object.assign(window as any, { __board: useBoardStore, __studio: useStudioStore, __studioUi: useStudioUi, __actions: studioActions, __recipes: allRecipes(useRecipeStore.getState().mine) })
}

export default function StudioView() {
  const { projectId } = useParams<{ projectId: string }>()
  const pid = projectId ?? ''
  const navigate = useNavigate()
  const loading = useBoardStore((s) => s.loading)
  const loadedProject = useBoardStore((s) => s.projectId)
  const [retry, setRetry] = useState(0)
  const [loadError, setLoadError] = useState<Error | null>(null)
  const saving = useBoardStore((s) => s.saving)
  const conflict = useBoardStore((s) => s.conflict)
  const saveFailed = useBoardStore((s) => s.saveFailed)
  const dirty = useBoardStore((s) => s.dirty)
  const film = useBoardStore(findFilm)
  const session = useBoardStore(s => s.session)
  useEffect(() => {
    // An explicit video link takes priority over the previous desk on this device.
    if (!loading && pid === loadedProject && !new URLSearchParams(window.location.search).has('video')) restoreFilm()
  }, [session, loading, pid, loadedProject])
  const panelOpen = useStudioUi((s) => s.panelOpen)
  const engineDialogOpen = useStudioUi((s) => s.engineDialogOpen)
  const setEngineDialogOpen = useStudioUi((s) => s.setEngineDialogOpen)
  const hasPreview = useStudioUi((s) => !!(s.previewId || s.adjustId || s.compareId)) || new URLSearchParams(window.location.search).has('preview')
  const hasLayers = useStudioUi((s) => !!s.layerIds?.length)
  const hasMark = useStudioUi((s) => !!s.markId)
  const hasMarketDialog = useStudioUi((s) => !!s.marketDialog)
  const hasCompare = useStudioUi((s) => !!s.modelCompareOp)
  const [tab, setTab] = useState<'layers' | 'nodes' | null>(null)
  useEffect(() => setTab(null), [pid])
  const [sidebar, setSidebar] = useState(() => window.innerWidth >= 1024)
  const [compact, setCompact] = useState(() => window.innerWidth < 1024)

  useEffect(() => {
    const media = window.matchMedia('(max-width: 1023px)')
    const resize = () => {
      setCompact(media.matches)
      setSidebar(!media.matches)
      useStudioUi.getState().setPanelOpen(!media.matches && useCanvasPrefs.getState().assistant)
    }
    media.addEventListener('change', resize)
    return () => media.removeEventListener('change', resize)
  }, [])

  // Only one drawer covers the canvas on small screens.
  useEffect(() => {
    if (compact && panelOpen) setSidebar(false)
  }, [compact, panelOpen])

  const showSidebar = useCallback(() => {
    if (compact) useStudioUi.getState().setPanelOpen(false)
    setSidebar(true)
  }, [compact])

  useEffect(() => {
    void useEngineStore.getState().load()
    void useSkillsStore.getState().load(false, true)
    // Collapse the overlay sidebar on narrow screens until its edge tab is activated.
    useStudioUi.getState().setPanelOpen(window.innerWidth >= 1024 && useCanvasPrefs.getState().assistant)
  }, [])

  useEffect(() => {
    if (!pid) return
    let cancelled = false
    setLoadError(null)
    // Open ?focus=<element id> links in canvas view for copied element links and app results.
    const focusId = new URLSearchParams(window.location.search).get('focus')
    if (focusId) try { sessionStorage.setItem('artoday.flowView.' + pid, 'board') } catch { /* optional preference */ }
    useStudioStore.getState().detach()
    useBoardStore.getState().load(pid)
      .then(() => {
        if (cancelled) return
        if (focusId) {
          // BoardCanvas frames focusRequest on its first layout, before any saved viewport.
          const b = useBoardStore.getState()
          if (b.get(focusId)) {
            b.setSelection([focusId])
            b.focus([focusId])
          } else toast.message('链接里的元素已不在画布上')
          const params = new URLSearchParams(window.location.search)
          params.delete('focus')
          const search = params.toString()
          navigate({ search: search ? '?' + search : '' }, { replace: true })
        }
        if (useBoardStore.getState().teamRole === 'viewer') return
        const st = useStudioStore.getState()
        const userId = useAuthStore.getState().user?.id
        try { if (userId) localStorage.setItem(lastProjectKey(userId), pid) } catch { /* Private browsing. */ }
        st.hydrate(useBoardStore.getState().chat)
        const pending = st.consumeLaunch()
        const launch = pending?.projectId && pending.projectId !== pid ? null : pending
        useSkillsStore.getState().setSelectedIds(launch?.skillIds ?? [])
        // Use only assets from the same home creation request. Independent recipe launches retain their import behavior.
        const ui = useStudioUi.getState()
        const recipeId = launch?.home ? null : ui.pendingRecipe
        const imported = launch?.home ? launch.home.imported : ui.pendingImport
        const talentIds = launch?.home?.talentIds ?? ui.pendingTalentIds
        ui.setPendingRecipe(null)
        ui.setPendingImport(null)
        ui.setPendingTalentIds([])
        const go = async () => {
          if (cancelled) return
          // Place attachments and imported product images in a selected row so the initial instruction uses them as references.
          const imageIds = imported ? placeImported(imported).imageIds : []
          const labels: string[] = []
          const recipe = recipeId ? allRecipes(useRecipeStore.getState().mine).find((x) => x.id === recipeId) : undefined
          if (recipe) {
            // For apps with a talent slot, add the views to the canvas and pass them alongside product photos. The form routes them by their talent marker.
            const people: string[] = []
            if (recipe.marketForm && talentIds[0] && hasModelZone(recipe.id)) {
              if (!useTalentStore.getState().list.length) await useTalentStore.getState().load().catch(() => {})
              if (cancelled) return
              const t = useTalentStore.getState().list.find((x) => x.id === talentIds[0])
              for (const label of t ? studioActions.addTalentToBoard(t, ['front', '3q_left', 'full_body']) : []) {
                const id = useBoardStore.getState().elements.find((e) => e.label === label)?.id
                if (id) people.push(id)
              }
            }
            const opIds = studioActions.applyRecipe(recipe, { inputIds: [...imageIds, ...people] })
            // When the recipe has a talent step, set its person directly without placing separate views.
            const b = useBoardStore.getState()
            if (talentIds[0]) for (const id of opIds) {
              const op = b.get(id)
              if (op?.kind === 'op' && op.tool === 'talent_pack') b.updateElement(id, { args: { ...op.args, talent_id: talentIds[0] } })
            }
          } else if (talentIds.length) {
            if (!useTalentStore.getState().list.length) await useTalentStore.getState().load().catch(() => {})
            if (cancelled) return
            for (const id of talentIds) {
              const t = useTalentStore.getState().list.find((x) => x.id === id)
              if (t) labels.push(...studioActions.addTalentToBoard(t))
            }
          }
          if (launch?.home && talentIds.length) {
            const board = useBoardStore.getState()
            // Pass assets in import order. Talent views already have the character role.
            const views = board.elements.filter(el => el.kind === 'image' && el.meta?.talent && talentIds.includes(el.meta.talent.id))
            const ids = [...new Set([...board.selectedIds, ...views.map(el => el.id)])]
            board.setSelection(ids)
            if (ids.length) board.focus(ids)
          }
          if (launch?.prefsPatch) {
            st.setPrefs(launch.prefsPatch)
          }
          if (launch?.draftOnly) {
            st.setMode(launch.mode)
            st.setDraft(launch.prompt)
            ui.setPanelTab('chat')
            ui.focusComposer()
            return
          }
          if (launch?.prompt) {
            ui.setPanelTab('chat')
            st.setMode(launch.mode)
            void st.send(!launch.home && labels.length ? `${launch.prompt}\n\n模特：${labels.map((l) => `@${l}`).join(' ')}` : launch.prompt)
          }
        }
        // Hand off the home request when the canvas data is ready. BoardCanvas reads focusRequest on the first frame.
        if (launch?.home || !(recipeId || imported || talentIds.length)) return go()
        window.setTimeout(() => void go(), 400)
      })
      .catch((err) => {
        if (cancelled) return
        if (useBoardStore.getState().projectId === pid) toast.error(err?.message || '加载项目失败')
        else setLoadError(err instanceof Error ? err : new Error('加载项目失败'))
      })
    return () => {
      cancelled = true
      useRunCheck.getState().check?.finish()
      useSkillsStore.getState().clearSelected()
      const b = useBoardStore.getState()
      if (b.projectId === pid) {
        if (b.conflict) b.backup()
        else if (b.dirty || b.saving) void b.save().catch(() => toast.error(`「${b.projectName}」离开时保存失败`))
        b.reset()
      }
      useStudioStore.getState().detach()
    }
  }, [pid, retry])

  // Coalesce edits while a save is pending and back off after failures.
  useEffect(() => {
    if (!dirty || saving || conflict || loadedProject !== pid || loading) return
    const timer = window.setTimeout(() => {
      const board = useBoardStore.getState()
      if (board.projectId === pid && board.dirty) void board.save().catch(() => {})
    }, saveFailed ? 30000 : AUTOSAVE_MS)
    return () => window.clearTimeout(timer)
  }, [dirty, saving, conflict, saveFailed, loadedProject, loading, pid])

  useEffect(() => {
    // Back up locally at most every 500 ms during continuous editing, independently of network requests.
    let timer: number | undefined
    const unsubscribe = useBoardStore.subscribe((s, prev) => {
      if (!s.dirty || timer !== undefined || (s.elements === prev.elements && s.chat === prev.chat && s.viewport === prev.viewport && s.dirty === prev.dirty)) return
      timer = window.setTimeout(() => {
        timer = undefined
        useBoardStore.getState().backup()
      }, 500)
    })
    const onVisibility = () => {
      if (document.hidden) useBoardStore.getState().backup()
    }
    document.addEventListener('visibilitychange', onVisibility)
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      const b = useBoardStore.getState()
      const running = hasPageBoundWork()
      if (b.conflict) b.backup()
      else if (b.dirty) void b.save().catch(() => {})
      if (running || b.dirty || b.saving) {
        e.preventDefault()
        e.returnValue = ''
      }
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => {
      window.clearTimeout(timer)
      unsubscribe()
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('beforeunload', onBeforeUnload)
    }
  }, [])

  const role = useBoardStore((s) => s.teamRole)
  const ready = !loading && loadedProject === pid

  if (!ready && !loadError) return <RouteLoading />
  if (!ready && loadError) return (
    <div className="ad-dots flex h-dvh items-center justify-center gap-3 bg-canvas text-sm text-editor-text">
      <CanvasLoadError error={loadError} retry={() => setRetry((v) => v + 1)} />
    </div>
  )

  if (role === 'viewer') return (
    <TooltipProvider>
      <div className="native flex h-dvh flex-col bg-canvas">
        <header className="flex items-center justify-between bg-sheet px-6 py-4 text-sm">
          <button onClick={() => navigate('/projects')}>← 我的项目</button>
          <b>{useBoardStore.getState().projectName} · 仅查看</b>
          <button onClick={() => setRetry((v) => v + 1)}>刷新画布</button>
        </header>
        <SharedPreview key={pid} />
      </div>
    </TooltipProvider>
  )
  const sidebarClass = sidebar ? 'flex' : 'hidden'

  return (
    <TooltipProvider delayDuration={250}>
      <FlowViewProvider key={pid} project={pid}>
        <StudioMenu>
        <div className="trail-studio native flex h-dvh flex-col overflow-hidden bg-canvas text-editor-text">
          {role === 'editor' && <div className="py-1 text-center text-xs">协作编辑 · 保存会更新共享画布，刷新可查看其他成员的修改</div>}
          <RunCheck />
          <VideoStudio />
          <VideoAnalysisDialog />
          <StudioTopBar sidebarHidden={!sidebar} inFilm={!!film}
            onToggleSidebar={requested => {
              if (requested) {
                setTab(requested)
                showSidebar()
              } else setSidebar(false)
            }} />
          <FormatRepair />
          <div className={film ? 'film-layout' : 'relative flex min-h-0 flex-1'}>
            {!film && compact && (sidebar || panelOpen) && (
              <button type="button" aria-label="返回画布" className="absolute inset-0 z-[45] bg-black/10"
                onClick={() => { setSidebar(false); useStudioUi.getState().setPanelOpen(false) }} />
            )}
            {!film && <>
              <div className={cn('h-full shrink-0 max-lg:absolute max-lg:inset-y-0 max-lg:left-0 max-lg:z-50 max-lg:shadow-[12px_0_32px_-18px_rgb(16_20_12/0.35)]', sidebarClass)}>
                <StudioSidebar key={pid} tab={tab} setTab={setTab} onShow={showSidebar}
                  onHide={() => setSidebar(false)} onPick={compact ? () => setSidebar(false) : undefined} />
              </div>
              <main className="relative isolate min-h-0 min-w-0 flex-1">
                <BoardCanvas key={pid} />
              </main>
            </>}
            {film ? <Suspense fallback={<RouteLoading />}><EpisodeStudio key={film.id} film={film} /></Suspense> : panelOpen
              ? <AgentPanel className="max-lg:absolute max-lg:inset-y-0 max-lg:right-0 max-lg:z-50 max-lg:shadow-[-12px_0_32px_-18px_rgb(16_20_12/0.35)]" />
              : <AgentRail />}
          </div>
        </div>
        </StudioMenu>
        {/* Inside the provider: stepping follows the flow on screen. */}
        {hasPreview && <Suspense fallback={null}><PreviewModal /></Suspense>}
      </FlowViewProvider>
      {hasLayers && <Suspense fallback={null}><LayerEditor /></Suspense>}
      {hasMark && <Suspense fallback={null}><MarkEditor /></Suspense>}
      {hasMarketDialog && <Suspense fallback={null}><MarketDialog /></Suspense>}
      {hasCompare && <Suspense fallback={null}><ModelCompareDialog /></Suspense>}
      {engineDialogOpen && <Suspense fallback={null}><EngineSettingsDialog open={engineDialogOpen} onOpenChange={setEngineDialogOpen} /></Suspense>}
    </TooltipProvider>
  )
}
