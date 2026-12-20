import { openVideoStudio } from '@/lib/videoGraph'
import { useFlowControls, useFlowView } from './FlowOverview'
import { ReviewDesk } from './ReviewDesk'
import { DraftUpload } from './DraftUpload'
import { SketchPad } from '@/components/ui/SketchPad'
import { Film, Redo2, Undo2, UnfoldVertical, Waypoints } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { XYPosition } from '@xyflow/react'
import {
  ArrowLeft,
  Clock3,
  Folder,
  Hand,
  Image as ImageIcon, ImagePlus,
  Keyboard, LayoutGrid, LayoutTemplate,
  Link2,
  MousePointer2,
  PencilLine,
  Plus,
  Type,
  Upload,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { CanvasZoom, Dock, DockButton } from './canvas/CanvasDock'
import { AssetPicker } from '@/components/library/AssetPicker'
import { BookmarkletButton } from '@/components/BookmarkletButton'
import { addFilesToBoard, importLinkToBoard, placeLibraryMedia } from '@/lib/boardUpload'
import { fileMediaKind } from '@/lib/media'
import { outputKind } from '@/lib/opNodes'
import { studioActions } from '@/lib/studioActions'
import { cleanError } from '@/lib/brand'
import { toast } from '@/lib/toast'
import { cn } from '@/lib/utils'
import { useBoardStore } from '@/stores/board'
import { useT } from '@/stores/locale'
import { boardOverlaps, repairBoardOverlaps } from '@/lib/boardOverlap'
import { useStudioUi } from '@/stores/studioUi'
import { OpPalette } from './OpPalette'
import { TemplateGallery } from './TemplateGallery'
import { RunHistoryButton } from './shell/RunHistory'

function OverlapRepair() {
  const t = useT()
  const elements = useBoardStore(s => s.elements)
  const { flows, scope } = useFlowView()
  const [needed, setNeeded] = useState(false)
  const view = () => ({ scope, shared: new Set(flows.flatMap(flow => [...flow.shared])) })

  // Avoid rescanning on every frame of a drag or while node heights settle.
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setNeeded(boardOverlaps(elements, view()).conflicts.size > 0)
    }, 220)
    return () => window.clearTimeout(timer)
  }, [elements, flows, scope])

  if (!needed) return null
  const repair = () => {
    const st = useBoardStore.getState()
    if (st.loading || st.teamRole === 'viewer' || st.elements !== elements) return
    const { patches, focus } = repairBoardOverlaps(st.elements, view())
    setNeeded(false)
    if (!Object.keys(patches).length) return
    st.updateMany(patches, { history: true })
    st.saveSoon()
    st.focus(focus, true)
    const history = useBoardStore.getState().past.at(-1)
    toast.success(t('已整理重叠节点'), {
      action: { label: t('撤销'), onClick: () => {
        const current = useBoardStore.getState()
        if (current.session !== st.session || current.teamRole === 'viewer' || current.past.at(-1) !== history) return
        current.undo()
        current.saveSoon()
      } },
    })
  }
  return (
    <button type="button" className="canvas-repair pointer-events-auto flex h-11 items-center gap-2 whitespace-nowrap rounded-xl bg-sheet pl-2 pr-3.5 text-[13px] font-medium text-editor-text shadow-sm"
      aria-label={t('整理重叠')} title={t('只调整节点位置，保留素材和连线，可撤销')} onClick={repair}>
      <span className="grid size-7 place-items-center rounded-lg bg-lime text-lime-ink"><UnfoldVertical className="size-4" /></span>
      {t('整理重叠')}
    </button>
  )
}

/**
 * Canvas controls include history and provenance or workflow node creation, the asset library or
 * connection legend, tools and zoom. BoardCanvas draws the minimap when studioUi.showMinimap is set.
 */
export function BoardChrome({ spaceDown, libraryAt, setLibraryAt }: {
  spaceDown: boolean
  libraryAt: XYPosition | null
  setLibraryAt: (at: XYPosition | null) => void
}) {
  const canCreate = useBoardStore(s => s.teamRole !== 'viewer' && !!s.projectId && !s.loading)
  const canUndo = useBoardStore((s) => s.past.length > 0)
  const canRedo = useBoardStore((s) => s.future.length > 0)
  const tool = useStudioUi((s) => s.tool)
  const setTool = useStudioUi((s) => s.setTool)
  const showRelations = useStudioUi((s) => s.showRelations)
  const setShowRelations = useStudioUi((s) => s.setShowRelations)
  const { flowCount, go, active } = useFlowControls()
  const setPicking = (open: boolean) => setLibraryAt(open ? useBoardStore.getState().viewCenter : null)
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [appsOpen, setAppsOpen] = useState(false)
  const [keysOpen, setKeysOpen] = useState(false)
  const [drawing, setDrawing] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)

  const selectFiles = (kind: 'image' | 'video') => {
    if (!fileRef.current) return
    fileRef.current.accept = kind + '/*'
    fileRef.current.click()
  }

  const pick = (list: import('@/api/library').LibraryAsset[]) => {
    const n = placeLibraryMedia(list, libraryAt ?? undefined).count
    toast.success(`已放上 ${n} 个素材`)
  }

  return (
    <>
      <DraftUpload />
      {/* Top controls. */}
      <div className="canvas-top-tools pointer-events-none absolute left-3 right-3 top-3 z-40 flex flex-wrap items-start justify-between gap-2">
        <div className="pointer-events-auto flex flex-wrap items-center gap-2">
          <Popover open={paletteOpen} onOpenChange={setPaletteOpen}>
            <PopoverTrigger asChild>
              <Button variant="flat" aria-label="添加节点" title="添加节点" className="canvas-add">
                <Plus />
                <span className="wide-canvas-label">添加节点</span>
              </Button>
            </PopoverTrigger>
            <PopoverContent side="bottom" align="start" sideOffset={8} className="w-auto p-0">
              <OpPalette
                onSource={(kind) => {
                  setPaletteOpen(false)
                  if (kind === 'library') setPicking(true)
                  else if (kind === 'text') studioActions.addText('', '输入文本')
                  else selectFiles(kind)
                }}
                onPick={(t) => {
                  const st = useBoardStore.getState()
                  const inputIds = st.selectedIds.filter((id) => {
                    return outputKind(st.get(id))
                  })
                  studioActions.createOp(t, { inputIds })
                  setPaletteOpen(false)
                }}
                onRecipe={(r) => {
                  studioActions.applyRecipe(r, { inputIds: useBoardStore.getState().selectedIds })
                  setPaletteOpen(false)
                }}
              />
            </PopoverContent>
          </Popover>
          {canCreate && <>
            <Button variant="flat" title="生成图像" aria-label="生成图像" onClick={() => {
              const id = studioActions.createOp('generate_image', { inputIds: useBoardStore.getState().selectedIds })
              if (id) useStudioUi.getState().inspect(id)
            }}>
              <ImageIcon /><span className="wide-canvas-label">图像</span>
            </Button>
            <Button variant="flat" title="视频创作" aria-label="视频创作" onClick={() => openVideoStudio()}>
              <Film /><span className="wide-canvas-label">视频</span>
            </Button>
            <Button variant="flat" title="在当前画布套用应用" aria-label="套用应用" onClick={() => setAppsOpen(true)}>
              <LayoutTemplate /><span className="wide-canvas-label">应用</span>
            </Button>
          </>}
          {!active && flowCount > 0 && <Button className="canvas-overview" variant="flat" aria-label="流程总览" title="流程总览（Shift + 3）" onClick={() => go('grid')}>
            <LayoutGrid /><span className="wide-canvas-label">流程总览</span><span className="wide-canvas-label text-[11px] tabular-nums text-mute">{flowCount}</span>
          </Button>}
          <Dock label="画布历史" className="canvas-history">
            <DockButton label={showRelations ? '隐藏连线' : '显示连线'} active={showRelations} onClick={() => setShowRelations(!showRelations)}>
              <Waypoints />
            </DockButton>
            <DockButton label="撤销" disabled={!canUndo} onClick={() => useBoardStore.getState().undo()}>
              <Undo2 />
            </DockButton>
            <DockButton label="重做" disabled={!canRedo} onClick={() => useBoardStore.getState().redo()}>
              <Redo2 />
            </DockButton>
          </Dock>
        </div>

        {canCreate && <OverlapRepair />}
        <div className="pointer-events-auto flex items-center gap-2">
          <ReviewDesk />
          <RunHistoryButton
            aria-label="运行历史"
            side="bottom"
            align="end"
            className="inline-flex items-center justify-center text-editor-text transition-colors"
          >
            <Clock3 className="size-[15px]" />
            <span className="wide-canvas-label">运行历史</span>
          </RunHistoryButton>
          <Button variant="outline" title="素材库" aria-label="素材库" onClick={() => setPicking(true)}>
            <Folder /><span className="wide-canvas-label">素材库</span>
          </Button>
        </div>
      </div>

      {/* Bottom controls. */}
      <div className="canvas-footer pointer-events-none absolute bottom-[15px] left-4 right-4 z-40 flex items-end justify-between gap-2">
        <Dock label="画布工具">
          <DockButton
            label="选择（V）· 按住 Alt / Option 拖动复制，拖动中按 Ctrl / ⌘ 暂停吸附"
            active={!spaceDown && tool === 'select'}
            onClick={() => setTool('select')}
          >
            <MousePointer2 />
          </DockButton>
          <DockButton label="平移（H / 空格）" active={spaceDown || tool === 'hand'} onClick={() => setTool('hand')}>
            <Hand />
          </DockButton>
          <DockButton label="画板（F）" onClick={() => studioActions.addFrame()}>
            <FrameIcon />
          </DockButton>
          <DockButton label="文字（T）" onClick={() => studioActions.addDesignText()}>
            <Type />
          </DockButton>
          <DockButton label="画布快捷键" onClick={() => setKeysOpen(true)}><Keyboard /></DockButton>
          <AddImageMenu
            onSketch={() => setDrawing(true)}
            onUpload={() => selectFiles('video')}
            onLibrary={() => setPicking(true)}
            onApps={() => setAppsOpen(true)}
          />
        </Dock>
        <CanvasZoom />
      </div>

      <input
        ref={fileRef}
        type="file"
        accept="video/*"
        multiple
        className="hidden"
        onChange={(e) => {
          const kind = e.currentTarget.accept === 'image/*' ? 'image' : 'video'
          const files = Array.from(e.currentTarget.files ?? []).filter(file => fileMediaKind(file) === kind)
          e.target.value = ''
          if (files.length) void addFilesToBoard(files)
        }}
      />
      <AssetPicker open={!!libraryAt} onOpenChange={setPicking} allowVideo max={24} label="画布" onPick={pick} />
      {drawing && <SketchPad board close={() => setDrawing(false)} submit={async file => {
        const [id] = await addFilesToBoard([file])
        if (!id) throw new Error('无法添加草图，请检查上传状态后重试')
        const op = studioActions.createOp('market:sketch_render', { inputIds: [id] })
        useBoardStore.getState().focus(op ? [id, op] : [id], true)
      }} />}
      <Dialog open={keysOpen} onOpenChange={setKeysOpen}>
        <DialogContent className="max-h-[85dvh] max-w-md overflow-y-auto">
          <DialogTitle>画布快捷键</DialogTitle>
          <DialogDescription>Mac 使用 ⌘，Windows 使用 Ctrl。编辑文字时保留原生快捷键。</DialogDescription>
          <div className="divide-y divide-line">
            {[
              ['跳到画布元素', '⌘ / Ctrl + K 或 /'],
              ['搜索节点库', '⌘ / Ctrl + /'],
              ['选择 / 抓手工具', 'V / H'],
              ['添加文字 / 画板', 'T / F'],
              ['显示或隐藏概览', 'M'],
              ['复制 / 剪切 / 粘贴', '⌘ / Ctrl + C / X / V'],
              ['原位粘贴', '⌘ / Ctrl + Shift + V'],
              ['快速复制', '⌘ / Ctrl + D'],
              ['全选', '⌘ / Ctrl + A'],
              ['删除', 'Delete / Backspace'],
              ['拖动复制', 'Option / Alt + 拖动'],
              ['取消复制', '拖动中按 Esc'],
              ['暂停吸附', '拖动中按 ⌘ / Ctrl'],
              ['编组 / 取消编组', '⌘ / Ctrl + G / Shift + G'],
              ['合并图层', '⌘ / Ctrl + E'],
              ['上移 / 下移一层', '⌘ / Ctrl + ] / ['],
              ['置于顶层 / 底层', '⌘ / Ctrl + Shift + ] / ['],
              ['锁定 / 隐藏', '⌘ / Ctrl + Shift + L / H'],
              ['撤销 / 重做', '⌘ / Ctrl + Z / Shift + Z'],
              ['移动 1 / 10 像素', '方向键 / Shift + 方向键'],
              ['平移画布', '空格 + 拖动'],
              ['放大 / 缩小', '⌘ / Ctrl + = / -'],
              ['缩放到 100% / 适应全部', '⌘ / Ctrl + 1 / 0'],
              ['适应全部 / 选区', 'Shift + 1 / 2'],
              ['切换流程总览', 'Shift + 3'],
            ].map(([action, keys]) => <div key={action} className="flex items-center justify-between gap-2 py-2 text-xs">
              {action}<kbd className="rounded bg-panel px-2 py-1 font-mono text-[11px]">{keys}</kbd>
            </div>)}
          </div>
        </DialogContent>
      </Dialog>
      <Dialog open={appsOpen} onOpenChange={setAppsOpen}>
        <DialogContent className="max-h-[94dvh] max-w-[760px] gap-0 overflow-y-auto p-0">
          <div className="px-[18px] pb-2 pt-[18px]">
            <DialogTitle>套用应用</DialogTitle>
            <DialogDescription className="mt-[3px]">
              选中画布图片后打开应用，图片会按选择顺序填入表单。
            </DialogDescription>
          </div>
          <TemplateGallery
            compact
            onPick={(r) => {
              studioActions.applyRecipe(r, { inputIds: useBoardStore.getState().selectedIds })
              setAppsOpen(false)
            }}
          />
        </DialogContent>
      </Dialog>
    </>
  )
}

/** Hash-shaped artboard icon. */
function FrameIcon() {
  return (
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
      <path d="M8 3v18M16 3v18M3 8h18M3 16h18" />
    </svg>
  )
}

/** Upload an image, pick an asset, import a product link or apply an app. */
function AddImageMenu({ onUpload, onLibrary, onApps, onSketch }: {
  onUpload: () => void; onLibrary: () => void; onApps: () => void; onSketch: () => void
}) {
  const [open, setOpen] = useState(false)
  const [link, setLink] = useState(false)
  const [url, setUrl] = useState('')
  const [busy, setBusy] = useState(false)
  const close = () => {
    setOpen(false)
    setLink(false)
  }
  const submit = async () => {
    if (!/^https?:\/\//i.test(url.trim())) return toast.error('请粘贴以 http:// 或 https:// 开头的商品链接')
    setBusy(true)
    try {
      const n = await importLinkToBoard(url.trim())
      toast.success(`已导入 ${n} 项到画布`)
      setUrl('')
      close()
    } catch (err: any) {
      toast.error(cleanError(err?.message) || '导入失败')
    } finally {
      setBusy(false)
    }
  }
  const item =
    'flex w-full items-center gap-2.5 rounded-sm px-2.5 py-2 text-left text-[13px] hover:bg-panel [&_svg]:size-[15px] [&_svg]:text-mute'
  return (
    <Popover open={open} onOpenChange={(v) => (v ? setOpen(true) : close())}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label="添加图片"
          title="添加图片"
          className={cn(
            'grid size-8 place-items-center rounded-md text-editor-text transition-colors hover:bg-panel [&_svg]:size-[15px]',
            open && 'bg-panel text-mark',
          )}
        >
          <ImageIcon />
        </button>
      </PopoverTrigger>
      <PopoverContent side="top" align="start" sideOffset={10} className={cn('p-1', link ? 'w-[360px]' : 'w-56')}>
        {link ? (
          <div className="p-2">
            <button
              type="button"
              onClick={() => setLink(false)}
              className="mb-2 flex items-center gap-1 text-xs text-mute hover:text-editor-text"
            >
              <ArrowLeft className="size-3" />
              返回
            </button>
            <div className="text-[13px] font-bold">从商品链接导入</div>
            <p className="mt-1 text-xs leading-relaxed text-mute">
              粘贴独立站、Shopify、亚马逊等商品页链接，把商品图和标题放到画布上。
            </p>
            <form
              className="mt-2.5 flex gap-2"
              onSubmit={(e) => {
                e.preventDefault()
                void submit()
              }}
            >
              <Input
                autoFocus
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                onKeyDown={(e) => e.stopPropagation()}
                placeholder="https://shop.example.com/products/…"
                className="h-[35px]"
              />
              <Button type="submit" disabled={busy || !url.trim()}>
                {busy ? '导入中…' : '导入'}
              </Button>
            </form>
            <div className="mt-3 border-t border-line pt-2.5 text-xs leading-relaxed text-mute">
              淘宝、天猫、京东、1688 会拦截自动访问：把下面的按钮拖到书签栏，在已登录的商品页上点它。
              <div className="mt-2 flex items-center gap-3">
                <BookmarkletButton />
                <a href="/import" target="_blank" rel="noreferrer" className="font-[650] text-editor-text hover:underline">
                  怎么用
                </a>
              </div>
            </div>
          </div>
        ) : (
          <>
            <button
              type="button"
              className={item + ' node-image-input'}
              onClick={() => {
                close()
                onLibrary()
              }}
            >
              <ImagePlus />
              选择图片
            </button>
            <button type="button" className={item} onClick={() => { close(); onSketch() }}>
              <PencilLine />手绘草图
            </button>
            <button
              type="button"
              className={item}
              onClick={() => {
                close()
                onUpload()
              }}
            >
              <Upload />
              上传视频
            </button>
            <button type="button" className={item} onClick={() => setLink(true)}>
              <Link2 />
              商品链接导入
            </button>
            <div className="mx-2 my-1 h-px bg-line" />
            <button
              type="button"
              className={item}
              onClick={() => {
                close()
                onApps()
              }}
            >
              <LayoutTemplate />
              套用应用
            </button>
          </>
        )}
      </PopoverContent>
    </Popover>
  )
}
