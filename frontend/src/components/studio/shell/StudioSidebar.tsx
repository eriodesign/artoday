import { useT } from '@/stores/locale'
import { DraftInput } from '@/components/ui/DraftField'
import { AnimatedEmpty } from '@/components/AnimatedEmpty'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  BookmarkPlus, Check, Clock3, Copy, Download, FileUp, Folder, FolderOpen, LayoutGrid, Map as MapIcon, MoreHorizontal, PanelLeftClose,
  Pencil, Redo2, Search, Undo2, Zap, Layers, Boxes, ArrowRight, Flame,
} from 'lucide-react'
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { AssetPicker } from '@/components/library/AssetPicker'
import { useBoardStore } from '@/stores/board'
import { useStudioStore } from '@/stores/studio'
import { useStudioUi } from '@/stores/studioUi'
import { studioActions } from '@/lib/studioActions'
import { addFilesToBoard, placeLibraryMedia } from '@/lib/boardUpload'
import { fileMediaKind } from '@/lib/media'
import { NODE_LIBRARY, compatibleNodes, isMaskSource, outputKind, portOutput, PORT_LABEL } from '@/lib/opNodes'
import { libraryGroups, NODE_INPUTS, LibraryInputRow, LibraryNodeRow, type NodeInput } from '../OpPalette'
import { duplicateProject } from '@/api/projects'
import { ENGINE_NAME, cleanError } from '@/lib/brand'
import { showPageSuccess, toast } from '@/lib/toast'
import { cn } from '@/lib/utils'
import { FlowSummary, useFlowControls, useFlowView } from '../FlowOverview'
import { LayerTree } from '../LayersPanel'
import { RunHistoryButton } from './RunHistory'
import { SaveAppDialog, exportFlowJson, useFlowJsonImport } from './FlowFile'
import { measuredSize } from './focus'

const H2 = 'min-w-0 truncate px-1 text-[13px] font-normal tracking-normal'
const H3 = 'mb-1 flex items-center gap-2 px-1.5 text-[11.5px] font-normal text-editor-text/70 after:h-px after:flex-1 after:bg-line/80'

function MoreButton({ children, label = '更多' }: { children: React.ReactNode; label?: string }) {
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <button type="button" aria-label={label} className="grid size-6 shrink-0 place-items-center rounded-md text-mute hover:bg-panel hover:text-editor-text">
          <MoreHorizontal className="size-[14px]" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-56">{children}</DropdownMenuContent>
    </DropdownMenu>
  )
}

/** Name this group after the latest agent plan or, if absent, the most recent step. */
function useCurrentGroup(): string | null {
  const messages = useStudioStore((s) => s.messages)
  return useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i]
      if (m.plan?.title) return m.plan.title
    }
    return null
  }, [messages])
}

/** Empty projects open on the library. A manual choice stays put while wiring several nodes. */
export type SidebarTab = 'layers' | 'nodes'
export function StudioSidebar({ onHide, onShow, onPick, tab, setTab }: {
  onHide: () => void; onShow: () => void; onPick?: () => void
  tab: SidebarTab | null; setTab: (tab: SidebarTab) => void
}) {
  const { grid, go, active, scopedCount: count } = useFlowControls()
  const layers = tab === 'layers' || (!tab && count > 0)
  const [searchRequest, setSearchRequest] = useState(0)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === '/') {
        e.preventDefault()
        if (grid) go('board')
        onShow?.()
        setTab('nodes')
        setSearchRequest((v) => v + 1)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onShow, go, grid, setTab])

  return (
    <aside className="studio-sidebar flex h-full w-[248px] shrink-0 flex-col overflow-hidden border-r border-line bg-sheet" aria-label="画布侧栏">
      <div className="shrink-0 space-y-1.5 border-b border-line/75 px-2.5 py-2">
        <ProjectHeader onHide={onHide} />
      </div>
      {grid ? <FlowSummary onPick={onPick} /> : <>
        <div role="group" aria-label="侧栏内容" className="mx-2 my-2 flex shrink-0 gap-1 rounded-lg bg-panel p-1 text-[12.5px] font-normal">
          {(['layers', 'nodes'] as const).map((key) => (
            <button key={key} type="button" aria-pressed={(key === 'layers') === layers} onClick={() => setTab(key)}
              className="inline-flex h-8 min-w-0 flex-1 items-center justify-center gap-1.5 rounded-md px-1 text-mute transition-colors hover:text-editor-text aria-pressed:bg-sheet aria-pressed:text-editor-text aria-pressed:shadow-sm">
              {key === 'layers'
                ? <><Layers size={15} className="shrink-0" /><span className="truncate font-medium">图层</span><span className="shrink-0 text-[11px] text-mute tabular-nums">{count}</span></>
                : <><Boxes size={15} className="shrink-0" /><span className="truncate font-medium">节点库</span></>}
            </button>
          ))}
        </div>
        {layers ? <LayerTree key={active?.id} onPick={onPick} /> : <div className="flex min-h-0 flex-1 flex-col gap-2 px-2 py-2"><NodeLibrary searchRequest={searchRequest} onAdd={() => { setTab('nodes'); onPick?.() }} /></div>}
      </>}
      <div className="mt-auto shrink-0 border-t border-line/75 bg-panel/35 px-2 py-1.5">
        <RunHistoryButton className="inline-flex h-[27px] w-full items-center gap-1.5 rounded-[5px] px-2 text-xs font-normal text-editor-text/80 transition-colors hover:bg-sheet hover:text-editor-text hover:shadow-[0_1px_2px_rgb(0_0_0/0.04)]">
          <Clock3 className="size-[13px] shrink-0" /><span className="truncate">运行记录</span>
        </RunHistoryButton>
      </div>
    </aside>
  )
}

function ProjectHeader({ onHide }: { onHide?: () => void }) {
  const navigate = useNavigate()
  const name = useBoardStore((s) => s.projectName)
  const projectId = useBoardStore((s) => s.projectId)
  const owner = useBoardStore((s) => !s.teamRole)
  const canUndo = useBoardStore((s) => s.past.length > 0)
  const canRedo = useBoardStore((s) => s.future.length > 0)
  const group = useCurrentGroup()
  const [editing, setEditing] = useState(false)
  const [saving, setSaving] = useState(false)
  const [importJson, jsonInput] = useFlowJsonImport()
  const { scoped, targets, shared, grid } = useFlowView()
  const hasOps = scoped.some(el => el.kind === 'op')
  const showMinimap = useStudioUi((s) => s.showMinimap)

  const tidy = () => {
    const movable = targets && new Set([...targets].filter(id => !shared?.has(id)))
    const n = studioActions.tidyFlow((id) => measuredSize(id), movable)
    if (n) toast.success(`已整理 ${n} 个元素`, { action: { label: '撤销', onClick: () => useBoardStore.getState().undo() } })
    else toast('没有需要整理的流程')
  }

  const projectAction = async (action: 'duplicate' | 'publish') => {
    if (!projectId) return
    try {
      const b = useBoardStore.getState()
      if (b.dirty || b.saving) await b.save()
      if (useBoardStore.getState().session !== b.session) return
      if (action === 'publish') return navigate('/community?project=' + projectId)
      const copy = await duplicateProject(projectId)
      showPageSuccess('已复制项目')
      navigate(`/projects/${copy.id}`)
    } catch (err: any) {
      toast.error(cleanError(err?.message) || '复制失败')
    }
  }

  return (
    <>
      <div className="flex shrink-0 items-center justify-between gap-1">
        {editing ? (
          <RenameInput value={name} onDone={() => setEditing(false)} />
        ) : (
          <h2 className={H2} title={name} onDoubleClick={() => setEditing(true)}>{name || '未命名项目'}</h2>
        )}
        <MoreButton label="项目操作">
          <DropdownMenuItem onClick={() => setEditing(true)}><Pencil />重命名</DropdownMenuItem>
          <DropdownMenuItem onClick={() => void projectAction('duplicate')}><Copy />复制项目</DropdownMenuItem>
          {owner && <DropdownMenuItem onClick={() => void projectAction('publish')}><Flame />发布到爆款社区</DropdownMenuItem>}
          <DropdownMenuSeparator />
          <DropdownMenuItem disabled={!canUndo} onClick={() => useBoardStore.getState().undo()}><Undo2 />撤销<span className="mono ml-auto text-mute">⌘Z</span></DropdownMenuItem>
          <DropdownMenuItem disabled={!canRedo} onClick={() => useBoardStore.getState().redo()}><Redo2 />重做<span className="mono ml-auto text-mute">⌘⇧Z</span></DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem disabled={grid || !hasOps} onClick={tidy}><LayoutGrid />{targets ? '整理当前流程' : '整理流程'}</DropdownMenuItem>
          <DropdownMenuItem disabled={!hasOps} onClick={() => setSaving(true)}><BookmarkPlus />存为我的应用</DropdownMenuItem>
          <DropdownMenuItem disabled={!hasOps} onClick={() => exportFlowJson(targets)}><Download />导出流程 JSON</DropdownMenuItem>
          <DropdownMenuItem onClick={importJson}><FileUp />导入流程 JSON</DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onClick={() => useStudioUi.getState().toggleMinimap()}><MapIcon />画布概览{showMinimap && <Check className="ml-auto text-mark" />}</DropdownMenuItem>
          <DropdownMenuItem onClick={() => useStudioUi.getState().setEngineDialogOpen(true)}><Zap />{ENGINE_NAME}设置</DropdownMenuItem>
          <DropdownMenuItem onClick={() => navigate('/projects')}><FolderOpen />全部项目</DropdownMenuItem>
        </MoreButton>
        {onHide && <button type="button" aria-label="收起侧栏" className="grid size-6 shrink-0 place-items-center rounded-md text-mute hover:bg-panel hover:text-editor-text" onClick={onHide}><PanelLeftClose size={14} /></button>}
      </div>
      {group && (
        <div className="flex shrink-0 items-center gap-1.5 px-1 text-[11px] text-mute">
          <Folder className="size-[12.5px] shrink-0" /><span className="min-w-0 truncate">{group}</span>
        </div>
      )}
      {jsonInput}
      <SaveAppDialog targets={targets} open={saving} onOpenChange={setSaving} />
    </>
  )
}

function RenameInput({ value, onDone }: { value: string; onDone: () => void }) {
  const [draft, setDraft] = useState(value)
  const commit = () => {
    onDone()
    if (draft.trim() && draft.trim() !== value) void useBoardStore.getState().rename(draft.trim())
  }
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
        if (e.key === 'Escape') onDone()
      }}
      className="h-7 min-w-0 flex-1 rounded-md border border-mark bg-sheet px-1.5 text-[14px] font-normal"
    />
  )
}

/** The workflow library offers inputs and grouped nodes. Add a selection at the visible canvas center. */
function NodeLibrary({ searchRequest, onAdd }: { searchRequest: number; onAdd: () => void }) {
  const [q, setQ] = useState('')
  const [picking, setPicking] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const elements = useBoardStore((s) => s.elements)
  const selectedIds = useBoardStore((s) => s.selectedIds)
  const [follow, setFollow] = useState(true)
  const selected = selectedIds.length === 1 ? elements.find((e) => e.id === selectedIds[0]) : undefined
  const kind = selected?.hidden ? null : outputKind(selected)
  useEffect(() => {
    if (searchRequest) searchRef.current?.focus()
  }, [searchRequest])

  const kw = q.trim().toLowerCase()
  const t = useT()
  const match = (...terms: string[]) => !kw || terms.some((x) => x.toLowerCase().includes(kw) || t(x).toLowerCase().includes(kw))
  const inputs = NODE_INPUTS.filter(input => match(input.title, input.desc, input.kind))
  const addInput = (key: NodeInput) => {
    if (key === 'library') return setPicking(true)
    if (key === 'text') {
      studioActions.addText('', '文字')
      onAdd()
    } else if (fileRef.current) {
      fileRef.current.accept = key + '/*'
      fileRef.current.click()
    }
  }
  // Inputs, models, outputs and local processing.
  const mask = isMaskSource(selected)
  const library = kind && follow ? compatibleNodes(NODE_LIBRARY, 'downstream', [kind]) : NODE_LIBRARY
  const groups = libraryGroups(library.filter((s) => match(s.title, s.desc, s.category, s.tool, PORT_LABEL[portOutput(s)])), mask && follow ? 'downstream' : undefined)

  const add = (tool: string) => {
    const st = useBoardStore.getState()
    const inputIds = follow ? st.selectedIds.filter((id) => !st.get(id)?.hidden && outputKind(st.get(id))) : []
    onAdd()
    studioActions.createOp(tool, { inputIds })
  }

  return (
    <>
      <label className="flex h-9 shrink-0 items-center gap-2 rounded-md border border-field-line bg-field px-[9px] text-mute focus-within:border-mark">
        <Search className="size-[15px] shrink-0" />
        <DraftInput
          ref={searchRef}
          value={q}
          onCommit={setQ}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return
            e.stopPropagation()
            if (e.key === 'Escape') setQ('')
            if (e.key === 'Enter') {
              if ((!kind || !follow) && inputs.length) addInput(inputs[0].key)
              else if (groups[0]?.items[0]) add(groups[0].items[0].tool)
            }
          }}
          placeholder="搜索节点"
          className="min-w-0 flex-1 bg-transparent text-[13px] font-normal text-editor-text placeholder:text-mute"
        />
      </label>
      {kind && (
        <button type="button" aria-pressed={follow} onClick={() => setFollow(!follow)}
          title="跟随选中项筛选并自动连接，也可关闭后独立添加节点"
          className={cn('flex shrink-0 items-center gap-1.5 rounded-md px-2 py-1.5 text-xs', follow ? 'bg-lime/25 text-mark' : 'bg-panel text-mute')}>
          <span className="min-w-0 truncate">{mask ? '遮罩' : PORT_LABEL[kind]}输出</span><ArrowRight size={12} />
          <span className="whitespace-nowrap">{follow ? '只看下游' : '所有节点'}</span>
          <span className={cn('ml-auto grid size-4 place-items-center rounded border border-current', follow && 'bg-lime text-lime-ink')}>{follow && <Check size={12} />}</span>
        </button>
      )}
      <div className="-mx-1 flex min-h-0 flex-1 flex-col gap-[13px] overflow-y-auto px-1">
        {(!kind || !follow) && inputs.length > 0 && (
          <section className="grid min-w-0 gap-0.5">
            <h3 className={H3}>输入</h3>
            {inputs.map(input => <LibraryInputRow key={input.key} input={input} onPick={addInput} />)}
          </section>
        )}
        {groups.map((g) => (
          <section key={g.title} className="grid min-w-0 gap-0.5">
            <h3 className={H3}>{g.title}</h3>
            {g.items.map(spec => <LibraryNodeRow key={spec.tool} spec={spec} onClick={() => add(spec.tool)} />)}
          </section>
        ))}
        {(!inputs.length || (kind && follow)) && !groups.length && <p className="px-[7px] text-xs text-faint"><AnimatedEmpty width={94} scene="search" />没有匹配的节点</p>}
      </div>
      <input
        ref={fileRef}
        type="file"
        accept="video/*"
        multiple
        hidden
        onChange={(e) => {
          const kind = e.currentTarget.accept === 'image/*' ? 'image' : 'video'
          const files = Array.from(e.currentTarget.files ?? []).filter(file => fileMediaKind(file) === kind)
          e.target.value = ''
          if (files.length) {
            void addFilesToBoard(files)
            onAdd()
          }
        }}
      />
      <AssetPicker open={picking} onOpenChange={setPicking} allowVideo max={24} label="画布"
        onPick={(list) => {
          const n = placeLibraryMedia(list).count
          onAdd()
          toast.success(`已放上 ${n} 个素材`)
        }} />
    </>
  )
}
