import { ChoiceGrid, RatioCard } from '@/components/ui/PropertyChoice'
import { visibleNodeRect } from './canvas/format'
import { compactRatioGrid } from '@/schemas/ratio'
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { formatCost } from '@/lib/models'
import { estimateTool, type Cost } from '@/lib/cost'
import { producerOf } from '@/lib/flowIndex'
import { useStore } from '@xyflow/react'
import {
  AlignCenterHorizontal, AlignCenterVertical, AlignEndHorizontal, AlignEndVertical, AlignHorizontalSpaceAround,
  AlignStartHorizontal, AlignStartVertical, AlignVerticalSpaceAround, ArrowDown, ArrowDownToLine, ArrowUp, ArrowUpToLine,
  AtSign, BookmarkPlus, Brush, Camera, Clapperboard, Combine, Copy, Download, Eraser, Expand, EyeOff, FastForward, Film,
  Frame, Ungroup, GitCompare, Image as ImageIcon, Layers, LayoutGrid, Lock, MoreHorizontal, PencilLine, RefreshCw, Replace,
  RotateCcw, ScanSearch, Shuffle, SlidersHorizontal, Sparkles, SquareStack, Star, Trash2, Type, Play, Scale, Wand2,
  Workflow, ZoomIn,
} from 'lucide-react'
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuSub,
  DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Toolbar, ToolbarButton, ToolbarSeparator, ToolbarText } from '@/components/ui/toolbar'
import { Button } from '@/components/ui/button'
import { ImageComparison } from '@/components/ui/ImageComparison'
import { sameItems, useBoardStore, useBoardValue } from '@/stores/board'
import { useStudioUi } from '@/stores/studioUi'
import { studioActions } from '@/lib/studioActions'
import { boundsOf, type Rect } from '@/lib/boardLayout'
import { useStudioStore } from '@/stores/studio'
import { cn } from '@/lib/utils'
import type { BoardElement, FrameElement, OpElement } from '@/types/board'
import { ModelPicker } from './ModelPicker'
import { OpPalette } from './OpPalette'
import { OP_BY_TOOL, elementKind, opTitle, type PortKind } from '@/lib/opNodes'
import { CameraPanel, RetextPanel } from './ImageAiPanels'
import { openVideoAnalysis } from '@/api/videoAnalysis'
import { editableStack, isArtLayer } from '@/lib/layerStack'
import { effectiveLocked, elementsInFrame, frameOwnerMap } from '@/lib/layers'
import { favoriteByUrl } from '@/api/library'
import { toast } from '@/lib/toast'
import { cleanError } from '@/lib/brand'

type InlineKind = 'edit' | 'video' | 'extend' | 'transition' | 'recipe' | 'retext' | 'camera'
type Inline = null | { kind: InlineKind; placeholder: string }

/** Estimate the expanded panel height to choose whether the toolbar fits above or below. */
const PANEL_H: Partial<Record<InlineKind, number>> = { retext: 330, camera: 330 }

const OUTPAINT_RATIOS = ['1:1', '3:4', '4:3', '4:5', '9:16', '16:9', '21:9']

const ALIGN_ITEMS = [
  { mode: 'left', label: '左对齐', icon: AlignStartVertical },
  { mode: 'hcenter', label: '水平居中', icon: AlignCenterVertical },
  { mode: 'right', label: '右对齐', icon: AlignEndVertical },
  { mode: 'top', label: '顶对齐', icon: AlignStartHorizontal },
  { mode: 'vcenter', label: '垂直居中', icon: AlignCenterHorizontal },
  { mode: 'bottom', label: '底对齐', icon: AlignEndHorizontal },
] as const

/** Label common toolbar actions unless the viewport is narrow. */
function Btn({ icon: Icon, label, onClick, active, danger, hint, iconOnly, cost }: {
  icon: any
  label: string
  onClick?: () => void
  active?: boolean
  danger?: boolean
  hint?: string
  iconOnly?: boolean
  /** Show estimated costs for model actions in tooltips. */
  cost?: Cost
}) {
  const price = cost && cost.calls ? formatCost(cost.usd) : undefined
  return (
    <ToolbarButton label={label} title={`${hint ?? label}${price ? `（预计 ${price}，按引擎标价）` : ''}`} showLabel={!iconOnly} active={active} danger={danger} onClick={onClick} className={iconOnly ? undefined : NARROW}>
      <Icon />
    </ToolbarButton>
  )
}

/** Use icons alone on narrow screens. */
const NARROW = 'max-lg:w-8 max-lg:px-0 max-lg:[&>span]:hidden'

function Divider() {
  return <ToolbarSeparator />
}

function MoreTrigger({ label = '更多' }: { label?: string }) {
  return (
    <DropdownMenuTrigger asChild>
      <ToolbarButton label={label}><MoreHorizontal /></ToolbarButton>
    </DropdownMenuTrigger>
  )
}

/** Share ordering, lock and visibility actions across single and multiple selections. */
function LayerMenuItems({ ids }: { ids: string[] }) {
  const reorder = (where: 'front' | 'back' | 'forward' | 'backward') => useBoardStore.getState().reorder(ids, where)
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger className="text-xs"><Layers className="size-3.5" />图层</DropdownMenuSubTrigger>
      <DropdownMenuSubContent className="min-w-[170px]">
        <DropdownMenuItem className="text-xs" onClick={() => reorder('front')}><ArrowUpToLine className="size-3.5" />置于顶层<span className="mono ml-auto text-[10px] text-mute">⌘⇧]</span></DropdownMenuItem>
        <DropdownMenuItem className="text-xs" onClick={() => reorder('forward')}><ArrowUp className="size-3.5" />上移一层<span className="mono ml-auto text-[10px] text-mute">⌘]</span></DropdownMenuItem>
        <DropdownMenuItem className="text-xs" onClick={() => reorder('backward')}><ArrowDown className="size-3.5" />下移一层<span className="mono ml-auto text-[10px] text-mute">⌘[</span></DropdownMenuItem>
        <DropdownMenuItem className="text-xs" onClick={() => reorder('back')}><ArrowDownToLine className="size-3.5" />置于底层<span className="mono ml-auto text-[10px] text-mute">⌘⇧[</span></DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem className="text-xs" onClick={() => studioActions.toggleLock(ids)}><Lock className="size-3.5" />锁定<span className="mono ml-auto text-[10px] text-mute">⌘⇧L</span></DropdownMenuItem>
        <DropdownMenuItem className="text-xs" onClick={() => studioActions.toggleHidden(ids)}><EyeOff className="size-3.5" />隐藏<span className="mono ml-auto text-[10px] text-mute">⌘⇧H</span></DropdownMenuItem>
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  )
}

/** Identify the producing step and allow regeneration or inspection of its parameters. */
function SourceGroup({ op }: { op: OpElement }) {
  const spec = OP_BY_TOOL[op.tool]
  const running = op.status === 'running'
  const Icon = spec?.icon ?? Sparkles
  return (
    <>
      <ToolbarButton label={`来源：${opTitle(op)}`} title="这张图怎么来的：在右侧「属性」里看来源链条、改参数、只重跑某一步" className="max-w-[200px] text-mute [&>span]:truncate"
        showLabel onClick={() => useStudioUi.getState().setPanelTab('inspect')}><Icon /></ToolbarButton>
      <Btn icon={running ? RefreshCw : RotateCcw} label={running ? '生成中' : '再来一版'} hint="用同样的参数重新生成一版（结果放在旁边，原图保留）" iconOnly cost={estimateTool(op.tool, op.args)}
        onClick={() => !running && void useStudioStore.getState().runOp(op.id)} />
      <Divider />
    </>
  )
}

// Only this wrapper tracks viewport changes. Panning must not rebuild menus,
// estimates or the open editor on every transform.
function ToolbarAnchor({ bounds, inline, children }: { bounds: Rect; inline: Inline; children: ReactNode }) {
  const [tx, ty, zoom] = useStore((s) => s.transform)
  const paneW = useStore((s) => s.width)
  const paneH = useStore((s) => s.height)
  const barRef = useRef<HTMLDivElement>(null)
  const [barW, setBarW] = useState(0)
  useLayoutEffect(() => {
    const bar = barRef.current
    if (!bar) return
    const measure = () => setBarW(bar.offsetWidth)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(bar)
    return () => observer.disconnect()
  }, [])

  const b = bounds
  // Keep the toolbar inside the visible canvas and clear of the chat panel.
  const half = Math.max(barW, inline ? 480 : 0) / 2
  const rawCx = (b.x + b.w / 2) * zoom + tx
  // Leave 12 px on both sides. Center an oversized toolbar so any clipping is symmetric.
  const cx = paneW > 0 && half > 0
    ? (half * 2 + 24 > paneW ? paneW / 2 : Math.min(Math.max(rawCx, half + 12), paneW - half - 12))
    : rawCx
  // Place the toolbar and expanded panel on the side with more room and constrain them to the viewport.
  const panelH = inline ? PANEL_H[inline.kind] ?? 52 : 0
  const topY = b.y * zoom + ty
  const bottomY = (b.y + b.h) * zoom + ty
  const placeBelow = topY < 130 + panelH && paneH - bottomY > topY
  let y = placeBelow ? bottomY + 12 : topY - 14
  if (panelH && paneH > 0) y = placeBelow ? Math.min(y, paneH - panelH - 64) : Math.max(y, panelH + 64)

  return (
    <div
      className="nodrag nopan pointer-events-none absolute left-0 top-0 z-60"
      style={{ transform: `translate(${Math.round(cx)}px, ${Math.round(y)}px)` }}
    >
      {/* On narrow canvases, show costs in tooltips only. */}
      <div ref={barRef} data-compact={paneW > 0 && paneW < 960} className={cn('group/bar pointer-events-auto absolute left-0 flex -translate-x-1/2 flex-col items-center gap-2', placeBelow ? 'top-0' : 'bottom-0 flex-col-reverse')}>
        {children}
      </div>
    </div>
  )
}

type SelectionView = { sel: BoardElement[]; frames: FrameElement[]; producer?: OpElement; hasSource: boolean; stack: boolean }
const sameView = (a: SelectionView, b: SelectionView) => sameItems(a.sel, b.sel) && sameItems(a.frames, b.frames) &&
  a.producer === b.producer && a.hasSource === b.hasSource && a.stack === b.stack

export const SelectionToolbar = memo(function SelectionToolbar() {
  // Derive everything the toolbar reads from the board in one place. Progress on
  // unrelated nodes must not rebuild its menus and cost estimates.
  const { sel, frames, producer, hasSource, stack } = useBoardValue((s): SelectionView => {
    const sel = s.selectedIds.map(s.get).filter((e): e is BoardElement => !!e && e.kind !== 'pending' && !e.hidden)
    const frames = sel.some(el => el.kind === 'text' && el.tone === 'plain') ? s.elements.filter((el): el is FrameElement => el.kind === 'frame') : []
    const single = sel.length === 1 && sel[0].kind !== 'op' ? sel[0] : null
    return {
      sel, frames,
      producer: single ? producerOf(single.id, s.elements) : undefined,
      hasSource: single?.kind === 'image' && s.elements.some(e => e.kind === 'image' && !!single.meta?.sourceIds?.includes(e.id)),
      stack: single?.kind === 'frame' && editableStack(single, s.elements),
    }
  }, sameView)
  const dragging = useStudioUi((s) => s.dragging)
  const [inline, setInline] = useState<Inline>(null)
  const [text, setText] = useState('')
  const [model, setModel] = useState<string[]>([])
  const [compare, setCompare] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)

  const bounds = useMemo(() => boundsOf(sel.map(el => visibleNodeRect(el, frames))), [sel, frames])
  const key = sel.map((e) => e.id).join(',')
  useEffect(() => {
    setCompare(false)
    setInline(null)
    setText('')
  }, [key])
  useEffect(() => {
    if (inline) requestAnimationFrame(() => inputRef.current?.focus())
  }, [inline])
  // A production plan has its own entry button and cannot be merged as artwork.
  if (!bounds || dragging || sel.some(e => e.kind === 'film')) return null
  const single = sel.length === 1 && sel[0].kind !== 'op' ? sel[0] : null
  const opIds = sel.filter((e) => e.kind === 'op').map((e) => e.id)
  const opsOnly = opIds.length === sel.length
  const images = sel.filter((e) => e.kind === 'image')
  const photos = images.filter(e => e.url)
  const ids = sel.map((e) => e.id)
  const toggle = (kind: InlineKind, placeholder = '') => setInline(inline?.kind === kind ? null : { kind, placeholder })

  const submitInline = () => {
    const t = text.trim()
    if (!inline) return
    if (inline.kind === 'edit' && single) {
      if (!t) return
      studioActions.editImage(single.id, t, model[0])
    } else if (inline.kind === 'video' && single) {
      studioActions.imageToVideo(single.id, t, model[0])
    } else if (inline.kind === 'extend' && single) {
      void studioActions.extendVideo(single.id, t)
    } else if (inline.kind === 'transition' && images.length === 2) {
      studioActions.transition(images[0].id, images[1].id, t)
    } else if (inline.kind === 'recipe' && opIds.length) {
      void studioActions.saveRecipe(opIds, t)
    }
    setInline(null)
    setText('')
  }

  const remove = () => {
    const st = useBoardStore.getState()
    const owners = frameOwnerMap(st.elements)
    const deletable = ids.filter((id) => !effectiveLocked(st.get(id), owners))
    if (deletable.length) st.removeElements(deletable)
  }
  const mediaKinds = Array.from(new Set(sel.map((e) => elementKind(e)).filter(Boolean))) as PortKind[]
  // Connect selected assets to a node or apply a recipe for further assembly in workflow view.
  const flowMenu = mediaKinds.length > 0 && (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <ToolbarButton label="接入流程" showLabel title="把所选素材接到节点或流程模板上，自己组装每一步" className={NARROW}><Workflow /></ToolbarButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="center" className="p-0">
        <OpPalette
          kinds={mediaKinds}
          onPick={(tool) => studioActions.createOp(tool, { inputIds: ids })}
          onRecipe={(r) => studioActions.applyRecipe(r, { inputIds: ids })}
        />
      </DropdownMenuContent>
    </DropdownMenu>
  )

  const flowTools = opIds.length > 0 && (
    <>
      {(opIds.length > 1 || !opsOnly) && (
        <Btn icon={Play} label={opsOnly ? '运行所选' : `运行节点（${opIds.length}）`} hint="按连接顺序运行所选节点（上游没跑过的会先跑）"
          onClick={() => void useStudioStore.getState().runOps(opIds)} />
      )}
      <Btn icon={BookmarkPlus} label="存为我的应用" active={inline?.kind === 'recipe'}
        hint="把所选节点和它们之间的连接存成「我的应用」，之后可以填表批量跑，或一键套用到新素材"
        onClick={() => toggle('recipe', '给这个应用起个名字，例如：换发型 · 高保真')} />
    </>
  )

  const layerTool = <Btn icon={SquareStack} label="图层编辑" hint="拆出主体与文字，或手动编辑图层" onClick={() => useStudioUi.setState({ layerIds: ids })} />
  let tools: ReactNode
  if (opsOnly) {
    const op = sel.length === 1 ? (sel[0] as OpElement) : undefined
    tools = (
      <>
        <ToolbarText>{op ? opTitle(op) : `已选 ${opIds.length} 个节点`}</ToolbarText>
        <Divider />
        {op && <Btn icon={SlidersHorizontal} label="属性" onClick={() => useStudioUi.getState().setPanelTab('inspect')} />}
        {flowTools}
      </>
    )
  } else if (single?.kind === 'image') {
    tools = (
      <>
        {producer && <SourceGroup op={producer} />}
        {producer?.args.market_app === 'product_views' && <Btn icon={LayoutGrid} label="拆四宫格"
          hint="连接免费切图节点，按行拆成四张独立图片" onClick={() => studioActions.createOp('slice_image:grid2', { inputIds: [single.id] })} />}
        {producer && ['generate_image','edit_image'].includes(producer.tool) &&
          <Btn icon={Copy} label="用原素材再出一版" hint="保留上游连线并新建独立节点，调整后手动运行" onClick={() => studioActions.branchImage(producer)} />}
        <Btn icon={Wand2} label="修改这张" hint="设置模型、比例和分辨率，保留原图"
          onClick={() => useStudioUi.setState({ adjustId: single.id })} />
        {flowMenu}
        <Btn icon={Brush} label="局部重绘" hint="圈出区域后只改这一块" onClick={() => useStudioUi.getState().openMark(single.id)} />
        <Btn icon={Eraser} label="去背景" hint="抠出主体，输出透明 PNG" cost={estimateTool('edit_image', { mode: 'remove_bg', media_tool: 'cutout' })} onClick={() => studioActions.removeBg(single.id)} />
        {layerTool}
        <Btn icon={ZoomIn} label="高清" hint="4K 高清重绘" cost={estimateTool('edit_image', { mode: 'upscale', media_tool: 'upscale', resolution: '4K' })} onClick={() => studioActions.upscale(single.id)} />
        <Btn icon={Film} label="转视频" active={inline?.kind === 'video'} hint="以这张图为首帧生成视频"
          onClick={() => toggle('video', '描述画面运动和镜头，例如：镜头缓慢推近，发丝随风飘动')} />
        <DropdownMenu>
          <MoreTrigger />
          <DropdownMenuContent side="top" align="end" className="min-w-[200px]">
            <DropdownMenuItem className="text-xs" onClick={() => toggle('edit', '描述修改，例如：背景换成海边日落，保留人物不变')}><Wand2 className="size-3.5" />快速改图</DropdownMenuItem>
            <DropdownMenuItem className="text-xs" onClick={() => toggle('retext')}><PencilLine className="size-3.5" />改文字 / 翻译</DropdownMenuItem>
            <DropdownMenuItem className="text-xs" onClick={() => toggle('camera')}><Camera className="size-3.5" />镜头光影</DropdownMenuItem>
            <DropdownMenuSub>
              <DropdownMenuSubTrigger className="text-xs"><Expand className="size-3.5" />扩图</DropdownMenuSubTrigger>
              <DropdownMenuSubContent className="w-64 p-2">
                <div className="prop-choice" data-density={compactRatioGrid.density}>
                  <ChoiceGrid columns={compactRatioGrid.columns}>
                    {OUTPAINT_RATIOS.map(r => (
                      <DropdownMenuItem key={r} aria-label={'扩展为 ' + r} className="grid cursor-pointer p-0"
                        onSelect={() => studioActions.outpaint(single.id, r)}>
                        <RatioCard ratio={r} label={r} />
                      </DropdownMenuItem>
                    ))}
                  </ChoiceGrid>
                </div>
              </DropdownMenuSubContent>
            </DropdownMenuSub>
            <DropdownMenuItem className="text-xs" onClick={() => studioActions.variation(single.id)}><Shuffle className="size-3.5" />生成变体</DropdownMenuItem>
            <DropdownMenuItem className="text-xs" onClick={() => studioActions.reversePrompt(single.id)}><ScanSearch className="size-3.5" />反推提示词</DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem className="text-xs" onClick={() => studioActions.reference([single.id])}><AtSign className="size-3.5" />引用到对话</DropdownMenuItem>
            <DropdownMenuItem className="text-xs" onClick={() => useStudioUi.getState().openPreview(single.id)}><Expand className="size-3.5" />查看大图</DropdownMenuItem>
            {hasSource && <DropdownMenuItem className="text-xs" onClick={() => useStudioUi.getState().openCompare(single.id)}><GitCompare className="size-3.5" />版本比较</DropdownMenuItem>}
            <DropdownMenuItem className="text-xs" onClick={() => void studioActions.copyPrompt(single.id)}><Copy className="size-3.5" />复制提示词</DropdownMenuItem>
            <DropdownMenuItem className="text-xs" onClick={() => void studioActions.download([single.id])}><Download className="size-3.5" />下载</DropdownMenuItem>
            <DropdownMenuItem className="text-xs" onClick={() => void favoriteByUrl(single.url).then(() => toast.success('已收藏到素材库，以后在应用和其它画布里都能直接选')).catch((e) => toast.error(cleanError(e?.response?.data?.data?.message || e?.message) || '收藏失败'))}><Star className="size-3.5" />收藏到素材库</DropdownMenuItem>
            <DropdownMenuItem className="text-xs" onClick={() => { useBoardStore.setState({ coverUrl: null }); useBoardStore.getState().setCover(single.url) }}><ImageIcon className="size-3.5" />设为项目封面</DropdownMenuItem>
            <LayerMenuItems ids={ids} />
            <DropdownMenuSeparator />
            <DropdownMenuItem className="text-xs text-error-red focus:text-error-red" onClick={remove}><Trash2 className="size-3.5" />删除</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </>
    )
  } else if (single?.kind === 'video') {
    tools = (
      <>
        {producer && <SourceGroup op={producer} />}
        {producer && ['generate_image','edit_image'].includes(producer.tool) &&
          <Btn icon={Copy} label="用原素材再出一版" hint="保留上游连线并新建独立节点，调整后手动运行" onClick={() => studioActions.branchImage(producer)} />}
        <Btn icon={FastForward} label="延长" active={inline?.kind === 'extend'} hint="从尾帧继续生成下一段"
          onClick={() => toggle('extend', '接下来发生什么？留空则自然延续')} />
        <Btn icon={ScanSearch} label="拆镜分析" hint="实测切点、12 类转场、缓动曲线与开源动效模板（0 积分）"
          onClick={() => openVideoAnalysis({ videoId: single.id, tab: 'shots' })} />
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <ToolbarButton label="截帧" showLabel className={NARROW}><ImageIcon /></ToolbarButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent side="top" className="min-w-[120px]">
            <DropdownMenuItem className="text-xs" onClick={() => void studioActions.captureFrame(single.id, 'first')}>截取首帧</DropdownMenuItem>
            <DropdownMenuItem className="text-xs" onClick={() => void studioActions.captureFrame(single.id, 'last')}>截取尾帧</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <Btn icon={Download} label="下载" onClick={() => void studioActions.download([single.id])} />
        {flowMenu}
        <DropdownMenu>
          <MoreTrigger />
          <DropdownMenuContent side="top" align="end" className="min-w-[180px]">
            <DropdownMenuItem className="text-xs" onClick={() => studioActions.reference([single.id])}><AtSign className="size-3.5" />引用到对话</DropdownMenuItem>
            <DropdownMenuItem className="text-xs" onClick={() => useStudioUi.getState().openPreview(single.id)}><Expand className="size-3.5" />全屏播放</DropdownMenuItem>
            <DropdownMenuItem className="text-xs" onClick={() => void studioActions.copyPrompt(single.id)}><Copy className="size-3.5" />复制提示词</DropdownMenuItem>
            <LayerMenuItems ids={ids} />
            <DropdownMenuSeparator />
            <DropdownMenuItem className="text-xs text-error-red focus:text-error-red" onClick={remove}><Trash2 className="size-3.5" />删除</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </>
    )
  } else if (single?.kind === 'text') {
    const plain = single.tone === 'plain'
    tools = (
      <>
        {plain && <Btn icon={PencilLine} label="编辑文字" hint="双击文字也可以直接编辑" onClick={() => useStudioUi.getState().setEditingText(single.id)} />}
        {plain && <Btn icon={Layers} label="样式" hint="在右侧「属性」里调整字体、字号、颜色、描边" onClick={() => useStudioUi.getState().setPanelTab('inspect')} />}
        <Btn icon={Sparkles} label="用作提示词" onClick={() => studioActions.useTextAsPrompt(single.id)} />
        {!plain && <Btn icon={Copy} label="复制" onClick={() => void studioActions.copyPrompt(single.id)} />}
        {flowMenu}
        <DropdownMenu>
          <MoreTrigger />
          <DropdownMenuContent side="top" align="end" className="min-w-[170px]">
            <DropdownMenuItem className="text-xs" onClick={() => studioActions.reference([single.id])}><AtSign className="size-3.5" />引用到对话</DropdownMenuItem>
            {!plain && (
              <DropdownMenuItem className="text-xs" onClick={() => useBoardStore.getState().updateElement(single.id, { tone: single.tone === 'note' ? 'card' : 'note' } as any, { history: true })}>
                <Type className="size-3.5" />切换便签样式
              </DropdownMenuItem>
            )}
            <LayerMenuItems ids={ids} />
            <DropdownMenuSeparator />
            <DropdownMenuItem className="text-xs text-error-red focus:text-error-red" onClick={remove}><Trash2 className="size-3.5" />删除</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </>
    )
  } else if (single?.kind === 'frame') {
    tools = (
      <>
        <ToolbarText className="max-w-[160px] truncate font-[650]">{single.name || single.title}</ToolbarText>
        <Divider />
        {stack && layerTool}
        {single.memberIds && <Btn icon={Ungroup} label="解组" hint="解组（⌘ / Ctrl + Shift + G）" onClick={() => studioActions.ungroup(ids)} />}
        <Btn icon={Download} label="导出 PNG" hint="按画板范围导出（画板底色作为背景）" onClick={() => void studioActions.exportPng([single.id])} />
        <Btn icon={Layers} label="导出 PSD" hint="分层导出：画板里每个元素一层，可在 Photoshop 里继续改" onClick={() => void studioActions.exportPsd([single.id])} />
        <Btn icon={Combine} label="合成为图片" hint="把画板内容合成为一张新图片，可继续交给 AI 处理" onClick={() => void studioActions.flatten([single.id])} />
        <Btn icon={LayoutGrid} label="整理" hint="把画板里的内容排成网格" onClick={() => {
          const st = useBoardStore.getState()
          const owners = frameOwnerMap(st.elements)
          if (effectiveLocked(single, owners)) return
          studioActions.arrange(elementsInFrame(single, st.elements).filter((c) => !effectiveLocked(c, owners)).map((c) => c.id))
        }} />
        <DropdownMenu>
          <MoreTrigger />
          <DropdownMenuContent side="top" align="end" className="min-w-[160px]">
            <LayerMenuItems ids={ids} />
            <DropdownMenuSeparator />
            <DropdownMenuItem className="text-xs text-error-red focus:text-error-red" onClick={remove}><Trash2 className="size-3.5" />删除画板</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </>
    )
  } else {
    tools = (
      <>
        <ToolbarText>已选 {sel.length} 项</ToolbarText>
        <Divider />
        {sel.length > 1 && sel.every(isArtLayer) && layerTool}
        {photos.length >= 2 && (
          <Btn icon={GitCompare} label="图片对比" hint="任选两张图片滑动或并排比较，不消耗积分" onClick={() => setCompare(true)} />
        )}
        {images.length === 2 && (
          <Btn icon={Replace} label="参考迁移" hint="把一张图的发型 / 服装 / 商品换到另一张上（确认参数后运行）"
            onClick={() => studioActions.createOp('reference_transfer', { inputIds: images.map((e) => e.id) })} />
        )}
        {images.length === 2 && (
          <Btn icon={Clapperboard} label="首尾帧视频" active={inline?.kind === 'transition'}
            hint={`${images[0].label} 作为首帧，${images[1].label} 作为尾帧`}
            onClick={() => toggle('transition', '描述两帧之间的过渡运动（可留空）')} />
        )}
        <Btn icon={Sparkles} label="融合创作" hint="把选中素材作为参考发给智能体" onClick={() => studioActions.reference(ids)} />
        {flowMenu}
        {flowTools && <><Divider />{flowTools}</>}
        <Divider />
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <ToolbarButton label="对齐"><AlignStartVertical /></ToolbarButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent side="top" className="min-w-[150px]">
            {ALIGN_ITEMS.map((a) => (
              <DropdownMenuItem key={a.mode} className="text-xs" onClick={() => studioActions.align(ids, a.mode)}><a.icon className="size-3.5" />{a.label}</DropdownMenuItem>
            ))}
            <DropdownMenuSeparator />
            <DropdownMenuItem className="text-xs" disabled={sel.length < 3} onClick={() => studioActions.distribute(ids, 'h')}><AlignHorizontalSpaceAround className="size-3.5" />水平等距</DropdownMenuItem>
            <DropdownMenuItem className="text-xs" disabled={sel.length < 3} onClick={() => studioActions.distribute(ids, 'v')}><AlignVerticalSpaceAround className="size-3.5" />垂直等距</DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem className="text-xs" onClick={() => studioActions.arrange(ids)}><LayoutGrid className="size-3.5" />自动整理成网格</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <Btn icon={Combine} label="合并" hint="按画布上的样子合成一张新图片（⌘E），原图层保留" onClick={() => void studioActions.flatten(ids)} />
        <DropdownMenu>
          <MoreTrigger />
          <DropdownMenuContent side="top" align="end" className="min-w-[180px]">
            {images.length >= 2 && (
              <DropdownMenuItem className="text-xs" onClick={() => studioActions.createOp('rank_candidates', { inputIds: images.map((e) => e.id) })}><Scale className="size-3.5" />评分对比</DropdownMenuItem>
            )}
            <DropdownMenuItem className="text-xs" onClick={() => studioActions.group(ids)}><Frame className="size-3.5" />编组<span className="mono ml-auto text-[10px] text-mute">⌘ / Ctrl + G</span></DropdownMenuItem>
            <DropdownMenuItem className="text-xs" onClick={() => void studioActions.exportPng(ids)}><Combine className="size-3.5" />合成导出 PNG</DropdownMenuItem>
            <DropdownMenuItem className="text-xs" onClick={() => void studioActions.download(ids)}><Download className="size-3.5" />逐个下载原文件</DropdownMenuItem>
            <LayerMenuItems ids={ids} />
            <DropdownMenuSeparator />
            <DropdownMenuItem className="text-xs text-error-red focus:text-error-red" onClick={remove}><Trash2 className="size-3.5" />删除 {sel.length} 项</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </>
    )
  }

  const inlineModalities = inline?.kind === 'edit' ? (['image'] as const) : (['video'] as const)
  const textInline = inline && !['retext', 'camera'].includes(inline.kind)

  return (
    <>
      {compare && photos.length >= 2 && <ImageComparison close={() => setCompare(false)}
        images={photos.map((photo, i) => ({ id: photo.id, url: photo.url, remoteUrl: photo.remoteUrl, label: photo.name || photo.label || '图片 ' + (i + 1) }))}
        locate={id => {
          useBoardStore.getState().setSelection([id])
          useBoardStore.getState().focus([id])
        }} />}
      <ToolbarAnchor bounds={bounds} inline={inline}>
        <Toolbar aria-label="所选素材的操作" className="canvas-selection-tools max-w-[calc(100vw-24px)] overflow-x-auto whitespace-nowrap [scrollbar-width:none]">
          {tools}
        </Toolbar>

        {inline?.kind === 'retext' && single?.kind === 'image' && <RetextPanel el={single} onDone={() => setInline(null)} />}
        {inline?.kind === 'camera' && single?.kind === 'image' && <CameraPanel el={single} onDone={() => setInline(null)} />}
        {textInline && (
          <div className="studio-float flex w-[480px] items-center gap-1 rounded-lg p-1 pl-3">
            <input
              ref={inputRef}
              autoFocus
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                e.stopPropagation()
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) submitInline()
                if (e.key === 'Escape') setInline(null)
              }}
              placeholder={inline.placeholder}
              className="h-8 min-w-0 flex-1 bg-transparent text-[13px] font-medium placeholder:font-normal placeholder:text-faint"
            />
            {(inline.kind === 'edit' || inline.kind === 'video') && (
              <ModelPicker
                modalities={[...inlineModalities]}
                value={model}
                onChange={setModel}
                side="bottom"
                align="end"
                autoLabel="默认模型"
                autoHint="使用输入框里选择的模型"
              />
            )}
            <span className="shrink-0 text-xs font-medium tracking-normal text-mute tabular-nums" title="按引擎标价预估，实际以结算为准">
              ≈ {formatCost((inline.kind === 'edit' ? estimateTool('edit_image', { model }) : estimateTool('generate_video', { model, duration: useStudioStore.getState().prefs.duration })).usd)}
            </span>
            <Button size="icon" className="size-8" aria-label="执行" onClick={submitInline} disabled={inline.kind === 'edit' && !text.trim()}><ArrowUp /></Button>
          </div>
        )}
      </ToolbarAnchor>
    </>
  )
})
