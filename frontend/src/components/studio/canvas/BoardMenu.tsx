import { useState, type MouseEvent, type ReactElement } from 'react'
import { useReactFlow, type XYPosition } from '@xyflow/react'
import {
  Copy, CopyPlus, ClipboardPaste, Scissors, Group, Ungroup, Lock, Unlock, Trash2,
  Command, ArrowBigUp, Delete as Backspace,
  ArrowUpToLine, ArrowDownToLine, Undo2, Redo2, Unplug, Type, Library, Scan, Maximize, Eye, Link,
  type LucideIcon,
} from 'lucide-react'
import {
  ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuTrigger,
} from '@/components/ui/context-menu'
import { toast } from '@/lib/toast'
import { useT } from '@/stores/locale'
import { useBoardStore } from '@/stores/board'
import { useStudioUi } from '@/stores/studioUi'
import { canPasteBoard, duplicateSelection, pasteBoardClipboard, writeBoardClipboard } from '@/lib/boardClipboard'
import { studioActions } from '@/lib/studioActions'
import { effectiveLocked, frameOwnerMap } from '@/lib/layers'
import { motionMs } from '@/lib/motion'
import { canvasFit } from './fitState'
import type { BoardEdge } from '@/lib/boardEdges'
import type { BoardElement } from '@/types/board'

type Target = { at: XYPosition; edge?: BoardEdge; ids: string[]; editor?: HTMLElement }

const mac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform)

function Shortcut({ keys }: { keys: string }) {
  return (
    <kbd aria-hidden="true" className="ml-auto inline-flex shrink-0 items-center gap-[3px] pl-3 font-sans text-xs font-medium leading-none tracking-normal text-editor-text/65">
      {!mac ? keys.replace('Control', 'Ctrl').replace('Delete', 'Del') : keys.split('+').map(key => {
        if (key === 'Meta') return <Command key={key} className="size-[13px]!" />
        if (key === 'Shift') return <ArrowBigUp key={key} className="size-[15px]!" />
        if (key === 'Backspace') return <Backspace key={key} className="size-4!" />
        return <span className="min-w-[10px] text-center" key={key}>{key}</span>
      })}
    </kbd>
  )
}

function Action({ icon: Icon, label, shortcut, disabled, run }: {
  icon: LucideIcon; label: string; shortcut?: string; disabled?: boolean; run: () => void
}) {
  const t = useT()
  return <ContextMenuItem disabled={disabled} onSelect={run} aria-keyshortcuts={shortcut}>
    <Icon aria-hidden="true" /><span>{t(label)}</span>{shortcut && <Shortcut keys={shortcut} />}
  </ContextMenuItem>
}

const editorSelector = 'input,textarea,[contenteditable=true],[contenteditable=""],[contenteditable=plaintext-only]'
const mod = mac ? 'Meta+' : 'Control+'

function EditorActions({ editor }: { editor: HTMLElement }) {
  const exec = (command: string, text?: string) => {
    if (!editor.isConnected) return
    editor.focus()
    document.execCommand(command, false, text)
  }
  async function paste() {
    try {
      const text = await navigator.clipboard.readText()
      if (text) exec('insertText', text)
    } catch {
      toast.message('无法读取剪贴板，请使用快捷键粘贴')
    }
  }
  return <>
    <Action icon={Scissors} label="剪切" shortcut={mod + 'X'} run={() => exec('cut')} />
    <Action icon={Copy} label="复制" shortcut={mod + 'C'} run={() => exec('copy')} />
    <Action icon={ClipboardPaste} label="粘贴" shortcut={mod + 'V'} run={paste} />
    <Action icon={Scan} label="全选" shortcut={mod + 'A'} run={() => exec('selectAll')} />
  </>
}

function HistoryActions() {
  const st = useBoardStore.getState()
  return <>
    <Action icon={Undo2} label="撤销" disabled={!st.past.length} shortcut={mod + 'Z'} run={st.undo} />
    <Action icon={Redo2} label="重做" disabled={!st.future.length} shortcut={mod + 'Shift+Z'} run={st.redo} />
  </>
}

export function StudioMenu({ children }: { children: ReactElement }) {
  const [editor, setEditor] = useState<HTMLElement | null>(null)
  return <ContextMenu modal={false}>
    <ContextMenuTrigger asChild onContextMenu={event => {
      // Nested board menus handle nodes, connections and the empty canvas.
      if (!event.defaultPrevented && event.target instanceof Element) {
        setEditor(event.target.closest<HTMLElement>(editorSelector))
      }
    }}>{children}</ContextMenuTrigger>
    <ContextMenuContent className="native z-[100] min-w-52" onContextMenu={e => e.preventDefault()}
      onCloseAutoFocus={e => e.preventDefault()}>
      {editor ? <EditorActions editor={editor} /> : <HistoryActions />}
    </ContextMenuContent>
  </ContextMenu>
}

function copySelection(cut: boolean) {
  const transfer = new DataTransfer()
  if (writeBoardClipboard(transfer, cut)) {
    // Share just the lookup key with keyboard paste. Menu paste also works offline.
    void navigator.clipboard?.writeText(transfer.getData('text/plain')).catch(() => {})
  }
}

export function BoardMenu({ children, visible, edges, openLibrary, resetWire }: {
  children: ReactElement
  visible: BoardElement[]
  edges: BoardEdge[]
  openLibrary: (at: XYPosition) => void
  resetWire: () => void
}) {
  const rf = useReactFlow()
  const [target, setTarget] = useState<Target>()
  function prepare(event: MouseEvent) {
    if (!(event.target instanceof Element) || !event.currentTarget.contains(event.target)) return
    const editor = event.target.closest<HTMLElement>(editorSelector)
    const nodeId = event.target.closest('.react-flow__node')?.getAttribute('data-id')
    const edgeId = event.target.closest('.react-flow__edge')?.getAttribute('data-id')
    const edge = edges.find(e => e.id === edgeId)
    const st = useBoardStore.getState()
    const group = visible.find(el => el.kind === 'frame' && nodeId && el.memberIds?.includes(nodeId))
    const id = group?.id ?? nodeId
    const ids = id ? st.selectedIds.includes(id) ? st.selectedIds : [id]
      : event.target.closest('.react-flow__nodesselection-rect') ? st.selectedIds : []
    if (!editor) {
      resetWire()
      const owners = frameOwnerMap(st.elements)
      st.setSelection(ids.filter(key => !effectiveLocked(st.get(key), owners)))
    }
    const at = rf.screenToFlowPosition({ x: event.clientX, y: event.clientY })
    setTarget({ at, ids, edge, editor: editor ?? undefined })
  }

  return <ContextMenu modal={false}>
    <ContextMenuTrigger asChild onContextMenuCapture={prepare}>{children}</ContextMenuTrigger>
    {target && <ContextMenuContent className="native z-[100] max-h-[var(--radix-context-menu-content-available-height)] min-w-52 overflow-y-auto"
      onContextMenu={e => e.preventDefault()} onCloseAutoFocus={e => e.preventDefault()}>
      <Actions {...target} visible={visible} openLibrary={openLibrary} />
    </ContextMenuContent>}
  </ContextMenu>
}

/** StudioView reads ?focus= to select and reveal an element on project open. */
async function copyLocation(id: string) {
  const url = new URL(window.location.href)
  url.hash = ''
  url.searchParams.delete('preview')
  url.searchParams.set('focus', id)
  try {
    await navigator.clipboard.writeText(url.href)
    toast.success('已复制定位链接')
  } catch {
    toast.error('无法写入剪贴板')
  }
}

function Actions({ at, ids, editor, edge, visible, openLibrary }: Target & {
  visible: BoardElement[]; openLibrary: (at: XYPosition) => void
}) {
  const rf = useReactFlow()
  const st = useBoardStore.getState()
  if (editor) return <EditorActions editor={editor} />
  if (edge) {
    const data = edge.data
    return <Action icon={Unplug} label="删除连线" disabled={!data}
      run={() => { if (data) studioActions.disconnect(data.opId, data.link) }} />
  }
  const owners = frameOwnerMap(st.elements)
  const first = st.get(ids[0])
  if (first && ids.some(id => effectiveLocked(st.get(id), owners))) {
    const locked = ids.find(id => st.get(id)?.locked)
    return <Action icon={Unlock} label="解锁" disabled={!locked} run={() => locked && studioActions.toggleLock([locked])} />
  }
  const paste = <Action icon={ClipboardPaste} label="粘贴" shortcut={mod + 'V'} disabled={!canPasteBoard()} run={() => pasteBoardClipboard(null, false, at)} />
  if (!first || first.kind === 'pending') return <>
    <Action icon={Library} label="素材库" run={() => openLibrary(at)} />
    <Action icon={Type} label="添加文字" shortcut="T" run={() => studioActions.addDesignText(at)} />
    {paste}
    <ContextMenuSeparator />
    <HistoryActions />
    <ContextMenuSeparator />
    <Action icon={Scan} label="全选" shortcut={mod + 'A'} run={() => st.setSelection(visible.filter(el =>
      el.kind !== 'pending' && !effectiveLocked(el, owners)).map(el => el.id))} />
    <Action icon={Maximize} label="适应全部" shortcut="Shift+1" run={() => { canvasFit.mark(); void rf.fitView({ padding: 0.2, duration: motionMs(250) }) }} />
  </>
  const group = first.kind === 'frame' && first.memberIds
  return <>
    {ids.length === 1 && (first.kind === 'image' || first.kind === 'video') &&
      <Action icon={Eye} label="预览" run={() => useStudioUi.getState().openPreview(first.id)} />}
    {ids.length === 1 && <Action icon={Link} label="复制定位链接" run={() => void copyLocation(first.id)} />}
    <Action icon={Copy} label="复制" shortcut={mod + 'C'} run={() => copySelection(false)} />
    <Action icon={Scissors} label="剪切" shortcut={mod + 'X'} run={() => copySelection(true)} />
    {paste}
    <Action icon={CopyPlus} label="快速复制" shortcut={mod + 'D'} run={() => duplicateSelection(ids)} />
    <ContextMenuSeparator />
    {group ? <Action icon={Ungroup} label="解组" run={() => studioActions.ungroup(ids)} /> :
      ids.length > 1 && ids.every(id => st.get(id)?.kind !== 'frame') &&
      <Action icon={Group} label="编组" shortcut={mod + 'G'} run={() => studioActions.group(ids)} />}
    <Action icon={ArrowUpToLine} label="置于顶层" run={() => st.reorder(ids, 'front')} />
    <Action icon={ArrowDownToLine} label="置于底层" run={() => st.reorder(ids, 'back')} />
    <Action icon={Lock} label="锁定" run={() => studioActions.toggleLock(ids)} />
    <ContextMenuSeparator />
    <Action icon={Trash2} label="删除" shortcut={mac ? 'Backspace' : 'Delete'} run={() => st.removeElements(ids)} />
  </>
}
