import { CanvasWorkLink } from '@/components/work/CanvasWorkLink'
import { BoardRecovery } from './BoardRecovery'
import { CanvasMcp } from './CanvasMcp'
import { BoardVersions, BatchExport } from './TrailTools'
import { videoLibrary } from '@/lib/market'
import { Link, useSearchParams } from 'react-router-dom'
import { ArrowLeft, Bell, Boxes, ChevronRight, Clapperboard, Ellipsis, Layers, PanelLeftClose } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Download, Loader2, Play, Square } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Chip } from '@/components/ui/chip'
import { LanguageSwitcher } from '@/components/ui/LanguageSwitcher'
import { useConfirm } from '@/components/ui/confirm'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Banner, ThemeToggle } from '@/components/shell/Banner'
import { buildFlowIndex, visibleInDesign } from '@/lib/flowIndex'
import { studioActions } from '@/lib/studioActions'
import { costLabel, estimateFlow, estimateOp } from '@/lib/cost'
import { formatCost } from '@/lib/models'
import { opTitle } from '@/lib/opNodes'
import { ENGINE_NAME } from '@/lib/brand'
import { cancelNodeJob } from '@/lib/nodeJobs'
import { toast } from '@/lib/toast'
import { useFlowControls, useFlowView } from './FlowOverview'
import { useBoardStore } from '@/stores/board'
import { useEngineStore } from '@/stores/engine'
import { useAuthStore } from '@/stores/auth'
import { useStudioUi } from '@/stores/studioUi'
import { notifyStudioStop, useStudioStore } from '@/stores/studio'
import { cn } from '@/lib/utils'

export function StudioTopBar({ onToggleSidebar, sidebarHidden, inFilm }: {
  onToggleSidebar: (tab?: 'layers' | 'nodes') => void; sidebarHidden: boolean; inFilm: boolean
}) {
  const { grid, go } = useFlowControls()
  const [extras, setExtras] = useState(false)
  const tools = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!extras) return
    const dismiss = (event: PointerEvent) => {
      if (!tools.current?.contains(event.target as Node)) setExtras(false)
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setExtras(false)
    }
    document.addEventListener('pointerdown', dismiss)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', dismiss)
      document.removeEventListener('keydown', escape)
    }
  }, [extras])
  const [params] = useSearchParams()
  const video = params.has('video')
  const parent = video ? videoLibrary : '/projects'
  const back = video ? '应用中心' : '返回我的项目'
  const status = useEngineStore((s) => s.status)
  const session = useBoardStore(s => s.session)
  const name = useBoardStore(s => s.projectName)
  const conflict = useBoardStore(s => s.conflict)

  return (
    <Banner
      className="studio-topbar h-[56px] grid-cols-[minmax(0,1fr)_0_auto] gap-1 px-3 sm:gap-2 sm:px-4 md:grid-cols-[minmax(0,1fr)_0_auto]"
      left={
        <>
          <Link to={parent} aria-label={back} title={back}
            className="grid size-8 shrink-0 place-items-center rounded-md hover:bg-panel">
            <ArrowLeft size={17} />
          </Link>
          {inFilm ? <span className="inline-flex shrink-0 items-center gap-1.5 text-xs font-medium text-mark">
            <Clapperboard size={16} /><span className="mr-2 max-sm:hidden">影视工作台</span>
          </span> : sidebarHidden ? <div className="flex shrink-0 items-center gap-0.5 rounded-lg bg-panel p-0.5">
            {([['layers', '图层', Layers], ['nodes', '节点库', Boxes]] as const).map(([tab, label, Icon]) =>
              <button key={tab} type="button" title={label} aria-label={label} aria-expanded={false}
                className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs hover:bg-sheet"
                onClick={() => { if (grid) go('board'); onToggleSidebar(tab) }}>
                <Icon size={15} /><span className="hidden xl:inline">{label}</span>
              </button>)}
          </div> : <button type="button" onClick={() => onToggleSidebar()} aria-label="图层与节点库" aria-expanded
              title="收起侧栏" className="grid size-8 shrink-0 place-items-center rounded-md bg-panel hover:text-mark">
            <PanelLeftClose size={16} />
          </button>}
          <Link to={parent} className="hidden items-center gap-3 whitespace-nowrap text-sm text-mute xl:flex">
            {video ? '视频制作' : '我的项目'}
            <ChevronRight size={14} />
          </Link>
          <span className="hidden h-5 w-px shrink-0 bg-line sm:block" aria-hidden />
          <ProjectName />
        </>
      }
      right={
        <>
          {status && !status.has_api_key && (
            <button
              type="button"
              onClick={() => useStudioUi.getState().setEngineDialogOpen(true)}
              title={`${ENGINE_NAME}暂不可用，查看引擎状态`}
              className="hidden md:block"
            >
              <Chip tone="fail">引擎暂不可用</Chip>
            </button>
          )}
          <div ref={tools} className="contents">
            <button type="button" aria-label="更多操作" aria-expanded={extras} aria-controls="studio-extras"
              className="grid size-10 place-items-center rounded-lg hover:bg-panel aria-expanded:bg-panel md:hidden"
              onClick={() => setExtras(open => !open)}>
              <Ellipsis size={18} />
            </button>
            <div id="studio-extras" className={cn(
              'absolute right-2 top-full items-center gap-2 rounded-xl border border-line bg-sheet p-2 shadow-lg md:contents',
              extras ? 'flex' : 'hidden',
            )}>
              <CanvasWorkLink />
              <BoardRecovery key={session} />
              <CanvasMcp board={{ session, name, conflict }} />
              <BoardVersions />
              <LanguageSwitcher variant="studio" />
              <ThemeToggle className="md:max-lg:hidden" />
              <Link to="/messages" aria-label="消息中心" title="消息中心" className="max-md:grid max-md:size-9 max-md:place-items-center">
                <Bell size={17} />
              </Link>
            </div>
          </div>
          {!inFilm && <><ExportMenu /><RunFlowButton /></>}
        </>
      }
    />
  )
}

function ProjectName() {
  const name = useBoardStore((s) => s.projectName)
  const saving = useBoardStore((s) => s.saving)
  const conflict = useBoardStore((s) => s.conflict)
  const saveFailed = useBoardStore((s) => s.saveFailed)
  const dirty = useBoardStore((s) => s.dirty)
  const rename = useBoardStore((s) => s.rename)
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(name)
  useEffect(() => {
    if (!editing) setDraft(name)
  }, [name, editing])
  const commit = () => {
    setEditing(false)
    if (draft.trim() && draft.trim() !== name) void rename(draft.trim())
  }
  if (editing) {
    return (
      <input
        aria-label="项目名称"
        autoFocus
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || e.keyCode === 229) return
          e.stopPropagation()
          if (e.key === 'Enter') commit()
          if (e.key === 'Escape') setEditing(false)
        }}
        className="h-8 w-52 min-w-0 rounded-md border border-mark bg-sheet px-2 text-[15px] font-bold"
      />
    )
  }
  return (
    <span className="flex min-w-0 items-center gap-2">
      <button
        type="button"
        onClick={() => setEditing(true)}
        title="点击重命名"
        className="min-w-0 truncate text-[15px] font-bold tracking-[-0.03em] hover:text-mark"
      >
        {name || '未命名项目'}
      </button>
      {conflict ? (
        <span className="shrink-0 text-xs text-hot">自动保存已暂停</span>
      ) : saveFailed ? (
        <button
          type="button"
          className="shrink-0 text-xs text-red-500 hover:underline"
          onClick={() =>
            void useBoardStore
              .getState()
              .save()
              .catch(() => {})
          }
        >
          保存失败，重试
        </button>
      ) : (
        (saving || dirty) && (
          <span
            className="hidden shrink-0 items-center gap-1 text-[11px] text-faint sm:flex"
            title={saving ? '保存中' : '有未保存的修改，稍后自动保存'}
          >
            {saving ? (
              <>
                <Loader2 className="size-3 animate-spin" />
                保存中
              </>
            ) : (
              '未保存'
            )}
          </span>
        )
      )}
    </span>
  )
}

/** Export selected items as PNG, PSD, originals, PPTX or Word, or export all outputs. */
function ExportMenu() {
  const [exporting, setExporting] = useState(false)
  // The button is always on screen. Only the open menu and the export dialog read the board,
  // so progress events do not rebuild the flow index here.
  return (
    <>
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <Button variant="outline" aria-label="导出">
            <Download />
            <span className="hidden sm:inline">导出</span>
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-60">
          <ExportItems onBatch={() => setExporting(true)} />
        </DropdownMenuContent>
      </DropdownMenu>
      {exporting && <ExportDialog onClose={() => setExporting(false)} />}
    </>
  )
}

function useExportWorks() {
  const { scoped: elements, targets: scope } = useFlowView()
  const works = useMemo(() => {
    const index = buildFlowIndex(elements)
    return elements.filter((e) => (e.kind === 'image' || e.kind === 'video') && visibleInDesign(e, index)).map((e) => e.id)
  }, [elements])
  return { elements, scope, works }
}

function ExportDialog({ onClose }: { onClose: () => void }) {
  const { works } = useExportWorks()
  return <BatchExport ids={works} onClose={onClose} />
}

function ExportItems({ onBatch }: { onBatch: () => void }) {
  const selectedIds = useBoardStore((s) => s.selectedIds)
  const { elements, scope, works } = useExportWorks()
  return (
    <>
      <DropdownMenuItem disabled={!works.length} onSelect={onBatch}>
        批量导出图片…
      </DropdownMenuItem>
      <DropdownMenuItem disabled={!selectedIds.length} onClick={() => void studioActions.exportPng(selectedIds)}>
        所选导出为 PNG（所见即所得）
      </DropdownMenuItem>
      <DropdownMenuItem disabled={!selectedIds.length} onClick={() => void studioActions.exportPsd(selectedIds)}>
        所选导出为 PSD（分层）
      </DropdownMenuItem>
      <DropdownMenuItem disabled={!selectedIds.length} onClick={() => void studioActions.download(selectedIds)}>
        下载所选原图
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem onClick={() => void studioActions.exportOffice('pptx', selectedIds.length || !scope ? selectedIds : elements.map(el => el.id))}>
        导出 PPTX（画板 = 一页，文字可编辑）
      </DropdownMenuItem>
      <DropdownMenuItem onClick={() => void studioActions.exportOffice('docx', selectedIds.length || !scope ? selectedIds : elements.map(el => el.id))}>
        导出 Word 文档
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem disabled={!works.length} onClick={() => void studioActions.download(works)}>
        下载全部作品（{works.length}）
      </DropdownMenuItem>
    </>
  )
}

/**
 * Estimate the steps that need to run and confirm costs of at least one dollar. Switch to Stop workflow
 * while active.
 */
function RunFlowButton() {
  const { targets, scope, grid, filtered } = useFlowView()
  const elements = useBoardStore(s => s.elements)
  const runLabel = scope ? '运行此流程' : !grid ? '运行工作流' : targets ? '运行筛选结果（' + filtered.length + '）' : '运行整个项目'
  const loaded = useEngineStore(s => s.loaded)
  const loading = useEngineStore(s => s.loading)
  const models = useEngineStore(s => s.models)
  const media = useEngineStore(s => s.media)
  const prefs = useStudioStore(s => s.prefs)
  const rate = useAuthStore(s => s.user?.credits_per_usd)
  const flow = useMemo(() => estimateFlow(elements, targets), [elements, targets, models, media, prefs, rate])
  const pricing = flow.calls > 0 && (loading || !loaded)
  const running = flow.toRun.filter(op => op.status === 'running' && (!targets || targets.has(op.id)))
  const jobs = running.flatMap(op => op.nodeJob ? [op.nodeJob.id] : [])
  const externalIds = running.filter(op => !op.nodeJob).map(op => op.id)
  const stop = () => {
    if (!targets) return useStudioStore.getState().stop()
    if (externalIds.length) notifyStudioStop(externalIds)
    const project = useBoardStore.getState().projectId
    if (project) for (const job of jobs) {
      void cancelNodeJob(project, job).catch(() => toast.error('停止请求失败，请检查后台进度'))
    }
  }
  const [ask, confirmDialog] = useConfirm()

  const runAll = async () => {
    if (pricing) {
      void useEngineStore.getState().load(true)
      return
    }
    const ids = flow.toRun.map((o) => o.id)
    if (!ids.length) return
    const includesShared = targets && ids.some(id => !targets.has(id))
    if (grid || includesShared || flow.usd >= 1) {
      const byId = new Map(elements.map((e) => [e.id, e]))
      const getEl = (x: string) => byId.get(x)
      const rows = flow.toRun
        .map((o) => ({ o, c: estimateOp(o, getEl) }))
        .filter((r) => r.c.calls)
        .sort((a, b) => b.c.usd - a.c.usd)
        .slice(0, 5)
      const ok = await ask({
        title: `${runLabel} · ${ids.length} 步，预计 ${formatCost(flow.usd)}？`,
        description: (
          <span className="block space-y-1">
            {includesShared && <span className="block text-xs">包含尚未完成或有改动的共用上游节点。</span>}
            {rows.map(({ o, c }) => (
              <span key={o.id} className="flex justify-between gap-4">
                <span className="truncate">{opTitle(o)}</span>
                <span className="font-mono">{formatCost(c.usd)}</span>
              </span>
            ))}
            <span className="block pt-1 text-xs">共 {flow.calls} 次模型调用，按引擎标价预估，实际以结算为准。</span>
          </span>
        ),
        confirm: `运行 · ${formatCost(flow.usd)}`,
      })
      if (!ok) return
      const latest = useEngineStore.getState()
      const current = estimateFlow(useBoardStore.getState().elements, targets)
      if ((flow.calls && (!latest.loaded || latest.loading)) || flow.usd !== current.usd ||
        current.calls !== flow.calls || current.toRun.length !== ids.length || current.toRun.some((op, i) => op.id !== ids[i])) {
        toast.message('流程或预估积分已变化，请重新核对')
        return
      }
    }
    void useStudioStore.getState().runOps(ids)
  }

  return (
    <>
      {running.length ? (
        <Button variant="outline" className="max-sm:size-10 max-sm:p-0" disabled={!!targets && !jobs.length && !externalIds.length} onClick={stop}>
          <Square />
          <span className="max-sm:sr-only">{targets ? (!jobs.length && !externalIds.length ? '处理中' : scope ? '停止此流程' : '停止筛选任务') : '停止全部任务'}</span>
        </Button>
      ) : (
        <Button
          disabled={!flow.toRun.length || (pricing && loading)}
          onClick={() => void runAll()}
          title={
            pricing ? (loading ? '正在读取模型价格' : '无法读取模型价格，点击重试') : flow.toRun.length
              ? `要运行 ${flow.toRun.length} 步（${flow.calls} 次模型调用），${flow.upToDate} 步已是最新不重跑。预估按引擎标价，实际以结算为准`
              : '所有步骤都是最新的'
          }
          className={cn('max-sm:size-10 max-sm:p-0', !flow.toRun.length && 'border-line bg-panel text-mute')}
        >
          {pricing && loading ? <Loader2 className="animate-spin" /> : <Play />}
          <span className="max-sm:sr-only">{pricing ? (loading ? '正在估价' : '重新估价') : runLabel}</span>
          {!pricing && <span className="hidden font-medium tracking-normal tabular-nums opacity-75 sm:inline">{flow.toRun.length ? costLabel(flow, '') : '已是最新'}</span>}
        </Button>
      )}
      {confirmDialog}
    </>
  )
}
