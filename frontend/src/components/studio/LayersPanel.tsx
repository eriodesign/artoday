import { ScrubField } from '@/components/ui/ScrubField'
import { imageSrc } from '@/lib/imageUrl'
import { useT } from '@/stores/locale'
import { AnimatedEmpty } from '@/components/AnimatedEmpty'
import { useLayoutEffect, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { buildFlowIndex, type FlowIndex } from '@/lib/flowIndex'
import {
  AlignCenterHorizontal, AlignCenterVertical, AlignEndHorizontal, AlignEndVertical, AlignHorizontalSpaceAround,
  AlignStartHorizontal, AlignStartVertical, AlignVerticalSpaceAround, Bold, ChevronDown, ChevronRight, Eye, EyeOff,
  ChevronsDownUp, ChevronsUpDown, Clapperboard, Film, FlipHorizontal2, FlipVertical2, Folder, FolderOpen, Image as ImageIcon,
  Italic, Layers, Lock, Pipette, RotateCw, Search, Type, Unlock, X,
} from 'lucide-react'
import { useFlowView } from './FlowOverview'
import { useBoardStore } from '@/stores/board'
import { outputKind, isMaskSource, opSpecFor, opTitle, portOutput } from '@/lib/opNodes'
import { studioActions } from '@/lib/studioActions'
import { FONT_LABELS, frameOwnerMap, layerName, textStyleOf } from '@/lib/layers'
import { layerDisplayName as displayName, layerMatches } from '@/lib/layerSearch'
import { cn } from '@/lib/utils'
import type { BoardElement, FrameElement, TextElement, TextFont, TextStyle } from '@/types/board'

/** Color palette excluding purple hues. */
const SWATCHES = ['#1C1917', '#FFFFFF', '#78716C', '#DC2626', '#F59E0B', '#16A34A', '#0D9488', '#0284C7', '#1D4ED8']

const FRAME_PRESETS: Array<{ label: string; w: number; h: number }> = [
  { label: '方图 1:1', w: 1080, h: 1080 },
  { label: '小红书 3:4', w: 1080, h: 1440 },
  { label: '竖版 4:5', w: 1080, h: 1350 },
  { label: '竖屏 9:16', w: 1080, h: 1920 },
  { label: '横版 16:9', w: 1920, h: 1080 },
  { label: '电商主图 800', w: 800, h: 800 },
]

function KindIcon({ el }: { el: BoardElement }) {
  const cls = 'size-[14px] shrink-0'
  if (el.kind === 'video' || (el.kind === 'pending' && el.mediaKind === 'video')) return <Film className={cls} strokeWidth={1.8} />
  if (el.kind === 'text' || (el.kind === 'pending' && el.mediaKind === 'text')) return <Type className={cls} strokeWidth={1.8} />
  if (el.kind === 'op') {
    const Icon = opSpecFor(el)?.icon ?? ImageIcon
    return <Icon className={cls} strokeWidth={1.8} />
  }
  if (el.kind === 'film') return <Clapperboard className={cls} strokeWidth={1.8} />
  if (el.kind === 'frame') return <Folder className={cls} strokeWidth={1.8} />
  return <ImageIcon className={cls} strokeWidth={1.8} />
}

type Led = 'ready' | 'working' | 'error' | null

/** Show a lime indicator while generating and a rust indicator on failure. Omit it for inactive layers. */
function ledOf(el: BoardElement, index: FlowIndex): Led {
  if (el.kind === 'pending') return el.status === 'error' ? 'error' : 'working'
  if (el.kind === 'op') return el.status === 'running' ? 'working' : el.status === 'error' ? 'error' : null
  if (el.kind === 'frame') return null
  const producer = index.producer.get(el.id)
  if (!producer) return null
  return producer.status === 'running' ? 'working' : null
}

function LayerLed({ state }: { state: Led }) {
  if (!state) return null
  return (
    <span
      aria-hidden
      className={cn(
        'ml-auto size-[6px] shrink-0 rounded-full group-hover/row:hidden',
        state === 'working' ? 'animate-pulse bg-lime ring-1 ring-mark/80' : 'ring-[1.5px] ring-hot',
      )}
    />
  )
}

function layerKind(el: BoardElement) {
  if (el.kind === 'frame') return el.memberIds ? 'group' : 'frame'
  if (el.kind === 'pending') return el.mediaKind ?? 'image'
  if (isMaskSource(el)) return 'mask'
  if (el.kind === 'op') {
    const spec = opSpecFor(el)
    if (spec) return portOutput(spec, el.args)
  }
  return outputKind(el) ?? el.kind
}

function LayerPreview({ el }: { el: BoardElement }) {
  const src = el.kind === 'image' ? imageSrc(el.url, 128, el.remoteUrl)
    : el.kind === 'video' ? imageSrc(el.posterUrl, 128) : undefined
  const [failed, setFailed] = useState<string>()
  return (
    <span className="relative flex size-6 shrink-0 items-center justify-center overflow-hidden rounded-[5px] text-mute">
      {src && failed !== src
        ? <img src={src} alt="" draggable={false} decoding="async" onError={() => setFailed(src)}
            loading="lazy" width={24} height={24} className="absolute inset-0 size-6 rounded-[5px] bg-panel object-cover" />
        : <KindIcon el={el} />}
    </span>
  )
}

function LayerRow({
  el,
  ordinal,
  sub,
  tone,
  led,
  selected,
  onSelect,
  position,
  total,
  isContainer,
  childCount,
  collapsed,
  onToggleCollapse,
  parentLocked,
  parentHidden,
  lastSub,
}: {
  ordinal?: number
  position: number
  total: number
  el: BoardElement
  sub?: boolean
  tone?: number
  led: Led
  selected: boolean
  onSelect: (e: React.MouseEvent) => void
  isContainer?: boolean
  childCount?: number
  collapsed?: boolean
  onToggleCollapse?: () => void
  parentLocked?: boolean
  parentHidden?: boolean
  lastSub?: boolean
}) {
  const [editing, setEditing] = useState(false)
  const [drop, setDrop] = useState<'above' | 'below' | null>(null)
  const name = displayName(el)
  const movable = el.kind !== 'pending'
  const isLocked = Boolean(el.locked || parentLocked)
  const isHidden = Boolean(el.hidden || parentHidden)
  const inheritedLockOnly = Boolean(!el.locked && parentLocked)
  const inheritedHideOnly = Boolean(!el.hidden && parentHidden)
  const showActions = selected || isLocked || isHidden
  const FolderIcon = collapsed ? Folder : FolderOpen
  return (
    <li
      aria-posinset={position + 1}
      aria-setsize={total}
      style={{ top: position * ROW_HEIGHT, height: ROW_HEIGHT - 2 }}
      draggable={!editing && movable}
      onDragStart={(e) => {
        e.dataTransfer.setData('application/x-creator-layer', el.id)
        e.dataTransfer.effectAllowed = 'move'
      }}
      onDragOver={(e) => {
        if (!movable || !Array.from(e.dataTransfer.types).includes('application/x-creator-layer')) return
        e.preventDefault()
        const r = e.currentTarget.getBoundingClientRect()
        setDrop(e.clientY < r.top + r.height / 2 ? 'above' : 'below')
      }}
      onDragLeave={() => setDrop(null)}
      onDrop={(e) => {
        const id = e.dataTransfer.getData('application/x-creator-layer')
        const place = drop
        setDrop(null)
        if (id && place && id !== el.id) useBoardStore.getState().moveLayer(id, el.id, place)
      }}
      onClick={onSelect}
      onDoubleClick={() => movable && setEditing(true)}
      data-layer-kind={layerKind(el)}
      data-group-tone={tone}
      data-layer-sub={sub ? 'true' : undefined}
      data-layer-last-sub={lastSub ? 'true' : undefined}
      data-layer-container={isContainer ? 'true' : undefined}
      aria-selected={selected}
      className={cn(
        'layer-row group/row absolute inset-x-0 flex min-w-0 overflow-hidden cursor-default list-none items-center rounded-[7px] pr-2 text-[12.5px] leading-4 transition-colors',
        isContainer ? 'gap-1.5 pl-0.5' : sub ? 'gap-2 pl-[26px]' : 'gap-2 pl-2',
        'font-medium hover:text-editor-text',
        selected || isContainer ? 'text-editor-text' : sub ? 'text-editor-text/85' : 'text-editor-text/95',
        isHidden && (el.hidden ? 'opacity-45' : 'opacity-35'),
      )}
    >
      {drop && <div className={cn('pointer-events-none absolute inset-x-1 h-0.5 rounded-full bg-mark', drop === 'above' ? '-top-px' : '-bottom-px')} />}
      {isContainer ? (
        <button
          type="button"
          aria-expanded={!collapsed}
          onDoubleClick={e => e.stopPropagation()}
          onClick={(e) => { e.stopPropagation(); onToggleCollapse?.() }}
          aria-label={collapsed ? '展开分组' : '收起分组'}
          title={collapsed ? '展开分组' : '收起分组'}
          className="flex h-full shrink-0 items-center gap-1.5 rounded-md pl-1 text-mute hover:bg-editor-text/[0.07] hover:text-editor-text"
        >
          {collapsed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
          <FolderIcon size={16} className="text-[var(--port-color)]" />
        </button>
      ) : <LayerPreview el={el} />}
      {editing ? (
        <input
          autoFocus
          defaultValue={name}
          onClick={(e) => e.stopPropagation()}
          onBlur={(e) => {
            setEditing(false)
            const v = e.target.value.trim()
            if (v !== name) studioActions.setLayerProps([el.id], { name: v || undefined })
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return
            e.stopPropagation()
            if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
            if (e.key === 'Escape') setEditing(false)
          }}
          className="h-7 min-w-0 flex-1 rounded-md border border-mark bg-sheet px-1 font-medium text-editor-text"
        />
      ) : (
        <span className={cn('min-w-0 truncate', !isContainer && 'flex-1')} title={el.label && el.label !== name ? `${name} · ${el.label}` : name}>{name}</span>
      )}
      {ordinal && !editing && <span className="shrink-0 text-[11px] font-normal text-mute tabular-nums">#{ordinal}</span>}
      {isContainer && typeof childCount === 'number' && !showActions && !editing && (
        <span className="ml-auto inline-flex shrink-0 items-center gap-1 text-[11px] font-normal text-mute tabular-nums group-hover/row:hidden">
          <Layers size={12} />{childCount}
        </span>
      )}
      <LayerLed state={led} />
      {movable && !editing && (
        <span onDoubleClick={e => e.stopPropagation()} className={cn('ml-auto shrink-0 items-center gap-0.5', showActions ? 'flex' : 'hidden group-hover/row:flex')}>
          {inheritedLockOnly ? (
            <span
              className="grid size-[22px] place-items-center rounded-[3px] text-faint/75"
              title="随所属分组锁定"
              aria-label="随所属分组锁定"
            >
              <Lock className="size-[13px]" />
            </span>
          ) : (
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); studioActions.toggleLock([el.id]) }}
              className={cn(
                'grid size-[22px] place-items-center rounded-[3px] transition-colors hover:bg-editor-text/[0.08] hover:text-editor-text',
                el.locked ? 'text-editor-text' : 'text-mute',
                !el.locked && !selected && 'invisible group-hover/row:visible',
              )}
              aria-label={el.locked ? '解锁' : '锁定'}
              title={el.locked ? '解锁' : '锁定（画布上不能选中和移动）'}
            >
              {el.locked ? <Lock className="size-[13px]" /> : <Unlock className="size-[13px]" />}
            </button>
          )}
          {inheritedHideOnly ? (
            <span
              className="grid size-[22px] place-items-center rounded-[3px] text-faint/75"
              title="随所属分组隐藏"
              aria-label="随所属分组隐藏"
            >
              <EyeOff className="size-[13px]" />
            </span>
          ) : (
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); studioActions.toggleHidden([el.id]) }}
              className={cn(
                'grid size-[22px] place-items-center rounded-[3px] transition-colors hover:bg-editor-text/[0.08] hover:text-editor-text',
                el.hidden ? 'text-editor-text' : 'text-mute',
                !el.hidden && !selected && 'invisible group-hover/row:visible',
              )}
              aria-label={el.hidden ? '显示' : '隐藏'}
              title={el.hidden ? '显示' : '隐藏'}
            >
              {el.hidden ? <EyeOff className="size-[13px]" /> : <Eye className="size-[13px]" />}
            </button>
          )}
        </span>
      )}
    </li>
  )
}

/** Commit numeric input on blur or Enter. */
function Num({ label, value, onCommit, step = 1, suffix, min, max }: {
  label: string
  value: number
  onCommit: (v: number) => void
  step?: number
  suffix?: string
  min?: number
  max?: number
}) {
  const [text, setText] = useState(String(value))
  useEffect(() => setText(String(value)), [value])
  const commit = () => {
    let v = Number(text)
    if (!Number.isFinite(v)) return setText(String(value))
    if (min != null) v = Math.max(min, v)
    if (max != null) v = Math.min(max, v)
    if (v !== value) onCommit(v)
    else setText(String(value))
  }
  return (
    <label className="flex h-7 min-w-0 items-center gap-1 rounded-md border border-line bg-panel px-1.5 focus-within:border-mark">
      <span className="max-w-[54%] shrink-0 truncate text-[10px] text-mute" title={label}>{label}</span>
      <input
        value={text}
        inputMode="decimal"
        step={step}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || e.keyCode === 229) return
          e.stopPropagation()
          if (e.key === 'Enter') commit()
          if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            e.preventDefault()
            let v = Number(text) + (e.key === 'ArrowUp' ? step : -step) * (e.shiftKey ? 10 : 1)
            if (min != null) v = Math.max(min, v)
            if (max != null) v = Math.min(max, v)
            v = Number(v.toFixed(2))
            setText(String(v))
            if (v !== value) onCommit(v)
          }
        }}
        className="h-full min-w-[26px] flex-1 bg-transparent text-right font-mono text-[11px]"
      />
      {suffix && <span className="shrink-0 text-[10px] text-mute">{suffix}</span>}
    </label>
  )
}

function IconBtn({ icon: Icon, title, onClick, active }: { icon: any; title: string; onClick: () => void; active?: boolean }) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      onClick={onClick}
      className={cn('flex size-7 items-center justify-center rounded-md text-editor-text hover:bg-panel', active && 'bg-panel text-mark')}
    >
      <Icon className="size-3.5" />
    </button>
  )
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="space-y-1.5">
      <div className="text-[11px] font-normal text-mute">{title}</div>
      {children}
    </div>
  )
}

function Swatches({ value, onPick, allowNone }: { value?: string; onPick: (c: string | undefined) => void; allowNone?: boolean }) {
  return (
    <div className="flex flex-wrap items-center gap-[3px]">
      {allowNone && (
        <button
          type="button"
          title="无"
          onClick={() => onPick(undefined)}
          className={cn('studio-checker size-[18px] rounded-xs border border-line', !value && 'ring-2 ring-mark ring-offset-1 ring-offset-sheet')}
        />
      )}
      {SWATCHES.map((c) => (
        <button
          key={c}
          type="button"
          title={c}
          onClick={() => onPick(c)}
          className={cn('size-[18px] rounded-xs border border-line', value?.toUpperCase() === c && 'ring-2 ring-mark ring-offset-1 ring-offset-sheet')}
          style={{ background: c }}
        />
      ))}
      <label className="relative flex size-[18px] cursor-pointer items-center justify-center overflow-hidden rounded-xs border border-line bg-sheet text-mute hover:text-editor-text" title="自定义颜色">
        <Pipette className="size-3" />
        <input type="color" value={value && /^#[0-9a-f]{6}$/i.test(value) ? value : '#000000'} onChange={(e) => onPick(e.target.value)} className="absolute inset-0 cursor-pointer opacity-0" />
      </label>
    </div>
  )
}

function TextProps({ el }: { el: TextElement }) {
  const s = textStyleOf(el)
  const set = (patch: Partial<TextStyle>) => studioActions.setLayerProps([el.id], { style: { ...s, ...patch } } as Partial<BoardElement>)
  return (
    <>
      <Section title="文字">
        <div className="grid grid-cols-[1fr_76px] gap-1.5">
          <select
            value={s.font}
            onChange={(e) => set({ font: e.target.value as TextFont })}
            className="h-7 rounded-md border border-line bg-panel px-1.5 text-xs"
          >
            {(Object.keys(FONT_LABELS) as TextFont[]).map((f) => <option key={f} value={f}>{FONT_LABELS[f]}</option>)}
          </select>
          <Num label="字号" value={s.fontSize} min={6} max={800} onCommit={(v) => set({ fontSize: v })} />
        </div>
        <div className="grid grid-cols-2 gap-1.5">
          <Num label="行高" value={s.lineHeight} step={0.05} min={0.6} max={4} onCommit={(v) => set({ lineHeight: Number(v.toFixed(2)) })} />
          <Num label="字距" value={s.letterSpacing} min={-20} max={200} onCommit={(v) => set({ letterSpacing: v })} />
        </div>
        <div className="flex items-center gap-0.5">
          <IconBtn icon={Bold} title="加粗" active={s.fontWeight >= 700} onClick={() => set({ fontWeight: s.fontWeight >= 700 ? 400 : 700 })} />
          <IconBtn icon={Italic} title="斜体" active={!!s.italic} onClick={() => set({ italic: !s.italic })} />
          <div className="mx-1 h-4 w-px bg-line" />
          <IconBtn icon={AlignStartVertical} title="左对齐" active={s.align === 'left'} onClick={() => set({ align: 'left' })} />
          <IconBtn icon={AlignCenterVertical} title="居中" active={s.align === 'center'} onClick={() => set({ align: 'center' })} />
          <IconBtn icon={AlignEndVertical} title="右对齐" active={s.align === 'right'} onClick={() => set({ align: 'right' })} />
          <div className="mx-1 h-4 w-px bg-line" />
          <button type="button" onClick={() => set({ shadow: !s.shadow })} className={cn('h-7 rounded-md px-1.5 text-[11px] hover:bg-panel', s.shadow && 'bg-panel text-mark')}>投影</button>
        </div>
      </Section>
      <Section title="颜色">
        <Swatches value={s.color} onPick={(c) => c && set({ color: c })} />
      </Section>
      <Section title="描边">
        <Swatches value={s.stroke} allowNone onPick={(c) => set({ stroke: c })} />
      </Section>
      <Section title="底色">
        <Swatches value={s.background} allowNone onPick={(c) => set({ background: c })} />
      </Section>
    </>
  )
}

function FrameProps({ el }: { el: FrameElement }) {
  return (
    <>
      <Section title="画板尺寸">
        <div className="grid grid-cols-2 gap-1">
          {FRAME_PRESETS.map((p) => (
            <button
              key={p.label}
              type="button"
              onClick={() => studioActions.setLayerProps([el.id], { w: p.w / 2, h: p.h / 2 })}
              className={cn('h-7 truncate rounded-md border border-line bg-sheet px-1.5 text-left text-[11px] hover:border-mark/60', el.w === p.w / 2 && el.h === p.h / 2 && 'border-mark font-normal text-mark')}
            >
              {p.label}
            </button>
          ))}
        </div>
      </Section>
      <Section title="底色（导出时作为背景）">
        <Swatches value={el.fill} allowNone onPick={(c) => studioActions.setLayerProps([el.id], { fill: c } as Partial<BoardElement>)} />
      </Section>
    </>
  )
}

/** Layer settings for position, size, transforms, opacity, text and artboards in the Properties panel. */
export function LayerProperties({ sel }: { sel: BoardElement[] }) {
  const ids = sel.map((e) => e.id)
  const one = sel.length === 1 ? sel[0] : null
  const ratioLock = !!one && (one.kind === 'image' || one.kind === 'video')
  return (
    <div className="space-y-3">
      {sel.length > 1 && (
        <Section title={`对齐（已选 ${sel.length} 个）`}>
          <div className="flex flex-wrap items-center gap-0.5">
            <IconBtn icon={AlignStartVertical} title="左对齐" onClick={() => studioActions.align(ids, 'left')} />
            <IconBtn icon={AlignCenterVertical} title="水平居中" onClick={() => studioActions.align(ids, 'hcenter')} />
            <IconBtn icon={AlignEndVertical} title="右对齐" onClick={() => studioActions.align(ids, 'right')} />
            <IconBtn icon={AlignStartHorizontal} title="顶对齐" onClick={() => studioActions.align(ids, 'top')} />
            <IconBtn icon={AlignCenterHorizontal} title="垂直居中" onClick={() => studioActions.align(ids, 'vcenter')} />
            <IconBtn icon={AlignEndHorizontal} title="底对齐" onClick={() => studioActions.align(ids, 'bottom')} />
            <IconBtn icon={AlignHorizontalSpaceAround} title="水平等距" onClick={() => studioActions.distribute(ids, 'h')} />
            <IconBtn icon={AlignVerticalSpaceAround} title="垂直等距" onClick={() => studioActions.distribute(ids, 'v')} />
          </div>
        </Section>
      )}
      {one && (
        <Section title="位置与尺寸">
          <div className="grid grid-cols-2 gap-1.5">
            <Num label="X" value={Math.round(one.x)} onCommit={(v) => studioActions.setLayerProps(ids, { x: v })} />
            <Num label="Y" value={Math.round(one.y)} onCommit={(v) => studioActions.setLayerProps(ids, { y: v })} />
            <Num label="W" value={Math.round(one.w)} min={8} onCommit={(v) => studioActions.setLayerProps(ids, { w: v, ...(ratioLock ? { h: Math.round((v * one.h) / one.w) } : {}) })} />
            <Num label="H" value={Math.round(one.h)} min={8} onCommit={(v) => studioActions.setLayerProps(ids, { h: v, ...(ratioLock ? { w: Math.round((v * one.w) / one.h) } : {}) })} />
          </div>
        </Section>
      )}
      {sel.some((e) => e.kind !== 'op' && e.kind !== 'frame') && (
        <Section title="变换">
          <div className="grid grid-cols-[1fr_auto] items-center gap-1.5">
            <Num label="旋转" value={Math.round(one?.rotation ?? 0)} suffix="°" min={-360} max={360} onCommit={(v) => studioActions.setLayerProps(ids, { rotation: v % 360 })} />
            <div className="flex">
              <IconBtn icon={RotateCw} title="顺时针 90°" onClick={() => studioActions.setLayerProps(ids, (e) => ({ rotation: ((e.rotation ?? 0) + 90) % 360 }))} />
              <IconBtn icon={FlipHorizontal2} title="水平翻转" active={!!one?.flipX} onClick={() => studioActions.setLayerProps(ids, (e) => ({ flipX: !e.flipX }))} />
              <IconBtn icon={FlipVertical2} title="垂直翻转" active={!!one?.flipY} onClick={() => studioActions.setLayerProps(ids, (e) => ({ flipY: !e.flipY }))} />
            </div>
          </div>
          <ScrubField compact label="不透明" min={0} max={100} value={Math.round((one?.opacity ?? 1) * 100)} suffix="%"
            onBeforeChange={() => useBoardStore.getState().commit()}
            onChange={opacity => studioActions.setLayerProps(ids, { opacity: opacity / 100 }, false)} />
        </Section>
      )}
      {one?.kind === 'text' && one.tone === 'plain' && <TextProps el={one} />}
      {one?.kind === 'frame' && <FrameProps el={one} />}
    </div>
  )
}

/**
 * List layers from top to bottom with indented artboard contents. Nodes, assets and intermediate results
 * share one stacking order. Drag to reorder, double-click to rename and hover to lock or hide.
 */
const ROW_HEIGHT = 38
const OVERSCAN = 6

export function LayerTree({ onPick }: { onPick?: () => void }) {
  const viewport = useRef<HTMLDivElement>(null)
  const [start, setStart] = useState(0)
  const [count, setCount] = useState(24)
  const t = useT()
  const [search, setSearch] = useState('')
  const query = search.trim().toLowerCase()
  // Searching opens matching groups without losing the user's folding preferences.
  const [folded, setFolded] = useState<Set<string>>(() => new Set())
  const [searchFolded, setSearchFolded] = useState<Set<string>>(() => new Set())
  const collapsed = query ? searchFolded : folded
  const setCollapsed = query ? setSearchFolded : setFolded
  const changeSearch = (value: string) => {
    setSearch(value)
    setSearchFolded(new Set())
    if (viewport.current) viewport.current.scrollTop = 0
  }
  useLayoutEffect(() => {
    const el = viewport.current
    if (!el) return
    const observer = new ResizeObserver(() => setCount(Math.ceil(el.clientHeight / ROW_HEIGHT) + 1))
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  const { scoped: elements } = useFlowView()
  const selectedIds = useBoardStore((s) => s.selectedIds)
  const lastClicked = useRef<string | null>(null)

  const toggleCollapse = (id: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const { index, frames, groups, roots, tones, names, ordinals } = useMemo(() => {
    const index = buildFlowIndex(elements)
    const list = elements
    const frames = list.filter((e): e is FrameElement => e.kind === 'frame').reverse()
    const owners = frameOwnerMap(list)
    const groups = new Map(frames.map((frame) => [frame.id, [] as BoardElement[]]))
    const counts = new Map<string, number>()
    const ordinals = new Map<string, number>()
    const names = new Map<string, string>()
    // Keep duplicate numbers stable across folding, filtering and z-order changes.
    for (const el of [...list].sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))) {
      const name = displayName(el)
      const n = (counts.get(name) ?? 0) + 1
      names.set(el.id, name)
      counts.set(name, n)
      ordinals.set(el.id, n)
    }
    for (const el of list) {
      if (counts.get(names.get(el.id)!) === 1) ordinals.delete(el.id)
    }
    const roots: BoardElement[] = []
    for (let i = list.length - 1; i >= 0; i--) {
      const el = list[i]
      if (el.kind === 'frame') continue
      const owner = owners.get(el.id)
      if (owner) groups.get(owner.id)!.push(el)
      else roots.push(el)
    }
    const tones = new Map(frames.filter((f) => f.memberIds).sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))
      .map((frame, i) => [frame.id, i % 6]))
    return { index, frames, groups, roots, tones, names, ordinals }
  }, [elements])

  const { rows, containers } = useMemo(() => {
    const matches = (el: BoardElement) => {
      const name = names.get(el.id)!
      return layerMatches(query, el, name, t(name), ordinals.get(el.id))
    }
    const containers: string[] = []
    const rows: Array<{
      el: BoardElement
      sub: boolean
      tone?: number
      isContainer?: boolean
      childCount?: number
      parentLocked?: boolean
      parentHidden?: boolean
      lastSub?: boolean
    }> = []
    for (const el of roots) {
      if (matches(el)) rows.push({ el, sub: false })
    }
    for (const frame of frames) {
      const tone = tones.get(frame.id)
      const members = groups.get(frame.id)!
      const showAll = matches(frame)
      const children = showAll ? members : members.filter(matches)
      if (!showAll && !children.length) continue
      if (children.length) containers.push(frame.id)
      rows.push({ el: frame, sub: false, tone, isContainer: true, childCount: children.length })
      if (!collapsed.has(frame.id)) {
        children.forEach((el, idx) =>
          rows.push({
            el,
            sub: true,
            tone,
            parentLocked: !!frame.locked,
            parentHidden: !!frame.hidden,
            lastSub: idx === children.length - 1,
          }),
        )
      }
    }
    return { rows, containers }
  }, [frames, groups, roots, tones, names, ordinals, collapsed, query, t])
  const allFolded = containers.length > 0 && containers.every(id => collapsed.has(id))
  const foldLabel = t(allFolded ? '展开全部分组' : '收起全部分组')

  const onSelect = (el: BoardElement, parentHidden: boolean | undefined, e: React.MouseEvent) => {
    const st = useBoardStore.getState()
    if (e.shiftKey && lastClicked.current && rows.some((r) => r.el.id === lastClicked.current)) {
      const ids = rows.map((r) => r.el.id)
      const a = ids.indexOf(lastClicked.current)
      const b = ids.indexOf(el.id)
      const range = ids.slice(Math.min(a, b), Math.max(a, b) + 1)
      st.setSelection(Array.from(new Set([...st.selectedIds, ...range])))
    } else if (e.metaKey || e.ctrlKey) {
      st.setSelection(st.selectedIds.includes(el.id) ? st.selectedIds.filter((x) => x !== el.id) : [...st.selectedIds, el.id])
    } else {
      st.setSelection([el.id])
      if (!el.hidden && !parentHidden) st.focus([el.id], true)
      onPick?.()
    }
    lastClicked.current = el.id
  }

  const selected = useMemo(() => new Set(selectedIds), [selectedIds])
  const selectedRow = selectedIds.length === 1 ? rows.findIndex((row) => selected.has(row.el.id)) : -1
  useLayoutEffect(() => {
    const el = viewport.current
    if (!el || selectedRow < 0 || el.clientHeight === 0) return
    const top = selectedRow * ROW_HEIGHT
    if (top < el.scrollTop) el.scrollTop = top
    else if (top + ROW_HEIGHT > el.scrollTop + el.clientHeight) el.scrollTop = top + ROW_HEIGHT - el.clientHeight
    setStart(Math.floor(el.scrollTop / ROW_HEIGHT))
  }, [selectedRow])
  const first = Math.max(0, Math.min(start, rows.length - count) - OVERSCAN)
  return (
    <>
      <div className="flex shrink-0 items-center gap-1.5 px-2.5 pt-2 pb-1.5">
        <div className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-[7px] bg-panel px-2 text-mute focus-within:bg-mark/10">
          <Search size={14} className="shrink-0" />
          <input value={search} onChange={e => changeSearch(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Escape' && !e.nativeEvent.isComposing) { e.stopPropagation(); changeSearch('') }
            }}
            aria-label={t('搜索图层')} placeholder={t('搜索图层')}
            className="h-full min-w-0 flex-1 bg-transparent text-[12px] text-editor-text outline-none placeholder:text-mute max-sm:text-base" />
          {search && <button type="button" aria-label={t('清除搜索')} className="grid size-6 place-items-center" onClick={() => changeSearch('')}><X size={14} /></button>}
        </div>
        <button type="button" aria-label={foldLabel} title={foldLabel} disabled={!containers.length}
          className="grid size-8 place-items-center rounded-md text-mute enabled:hover:bg-panel enabled:hover:text-editor-text disabled:opacity-40"
          onClick={() => setCollapsed(new Set(allFolded ? [] : containers))}>
          {allFolded ? <ChevronsUpDown size={16} /> : <ChevronsDownUp size={16} />}
        </button>
      </div>
      <div
        ref={viewport}
        className="min-h-0 flex-1 overflow-y-auto px-[7px] [scrollbar-width:thin]"
        onScroll={(e) => {
          const el = e.currentTarget
          const input = el.querySelector('input')
          // Commit a pending rename before scrolling unmounts the row.
          if (input && document.activeElement === input) {
            const rowTop = input.parentElement!.offsetTop
            if (rowTop + ROW_HEIGHT < el.scrollTop || rowTop > el.scrollTop + el.clientHeight) input.blur()
          }
          setStart(Math.floor(el.scrollTop / ROW_HEIGHT))
        }}
      >
        {!rows.length && query ? (
          <p role="status" className="p-4 text-center text-xs text-mute">{t('没有匹配的图层')}</p>
        ) : !rows.length ? (
          <p className="px-2 pt-2 text-xs leading-relaxed text-faint"><AnimatedEmpty width={94} scene="history" />双击空白处打开节点库</p>
        ) : (
          <ul className="relative m-0 p-0" style={{ height: rows.length * ROW_HEIGHT }} aria-label="图层">
            {rows.slice(first, first + count + OVERSCAN * 2).map((row, i) => (
              <LayerRow
                key={row.el.id}
                tone={row.tone}
                position={first + i}
                total={rows.length}
                el={row.el}
                ordinal={ordinals.get(row.el.id)}
                sub={row.sub}
                isContainer={row.isContainer}
                childCount={row.childCount}
                collapsed={row.isContainer ? collapsed.has(row.el.id) : undefined}
                onToggleCollapse={row.isContainer ? () => toggleCollapse(row.el.id) : undefined}
                parentLocked={row.parentLocked}
                parentHidden={row.parentHidden}
                lastSub={row.lastSub}
                led={ledOf(row.el, index)}
                selected={selected.has(row.el.id)}
                onSelect={(e) => onSelect(row.el, row.parentHidden, e)}
              />
            ))}
          </ul>
        )}
      </div>
    </>
  )
}
