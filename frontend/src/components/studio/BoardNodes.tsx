import { displayWidth, imageSrc, originalSize, retryLocalPreview } from '@/lib/imageUrl'
import { memo, useEffect, useRef, useState, type CSSProperties } from 'react'
import { Handle, NodeResizer, Position, useStore, type NodeProps } from '@xyflow/react'
import { AlertTriangle, Film, ImageIcon, LoaderCircle, Lock, Pause, Play, RotateCcw, Type, X } from 'lucide-react'
import { useBoardStore } from '@/stores/board'
import { newGenerationResults, useStudioStore, OP_LABELS } from '@/stores/studio'
import { useStudioUi } from '@/stores/studioUi'
import { useEngineStore } from '@/stores/engine'
import { findModel, modelDisplay } from '@/lib/models'
import { layerFilter, layerName, textCss, textStyleOf, transformCss } from '@/lib/layers'
import { cn } from '@/lib/utils'
import { GenerationFailure } from '@/components/studio/GenerationFailure'
import { publicStatusText } from '@/lib/brand'
import { peekUploadPreview, releaseUploadPreview, retryUploadTask } from '@/lib/uploadPreview'
import { useGenerationImage } from '@/components/ui/useGenerationImage'
import { GenerationLoading } from '@/components/ui/GenerationLoading'
import { PORT_LABEL, type PortKind } from '@/lib/opNodes'
import { FilmNode } from './FilmNode'
import { OpNode } from './OpNode'
import { CAPTION_HEIGHT, sizeMeta, TEXT_CARD_PADDING } from './canvas/format'
import type {
  BoardElement, FrameElement, ImageElement, PendingElement, TextElement, VideoElement,
} from '@/types/board'

export interface BoardNodeData extends Record<string, unknown> {
  el: BoardElement
  /** Number of generation steps behind this output in the results view. */
  steps?: number
  /** Omit headers and borders inside artboards so layers compose directly. */
  bare?: boolean
  /** Effective lock state inherited from a layer, group or artboard. */
  locked?: boolean
}

type Props = NodeProps & { data: BoardNodeData }

function useModelName(code?: string) {
  const models = useEngineStore((s) => s.models)
  if (!code) return undefined
  const m = findModel(models, code)
  return modelDisplay(m, code)
}

/**
 * The 34 px caption shows the name on the left and monospaced dimensions or an upload icon on the right.
 * It becomes the input card header in workflow view.
 */
function Caption({ el, meta, icon: Icon, tip, locked }: { el: BoardElement; meta?: string; icon?: typeof ImageIcon; tip?: string; locked?: boolean }) {
  const title = el.name || el.label || (el.kind === 'text' ? el.title || '文字' : undefined)
  if (!title && !meta && !Icon) return null
  return (
    <div
      title={tip}
      style={{ height: CAPTION_HEIGHT }}
      className={cn(
        'absolute bottom-full left-0 right-0 flex items-center gap-1.5 whitespace-nowrap text-xs font-[660] leading-none text-editor-text',
        'rounded-t-lg border border-b-0 border-line bg-sheet px-2.5',
      )}
    >
      {Icon && <Icon className="size-[15px] shrink-0 text-editor-text" aria-hidden />}
      <span className="flex min-w-0 items-center gap-1">
        {(locked || el.locked) && <Lock className="size-3 shrink-0 text-mute" aria-label="已锁定" />}
        <span className="truncate">{title}</span>
      </span>
      {meta && <span className="mono ml-auto shrink-0 text-[10px] font-normal text-mute">{meta}</span>}
    </div>
  )
}

/**
 * Media container with a 1 px outline, 5 px radius and paper background. Keep the selection border flush.
 */
function mediaCls(selected: boolean, transparent?: boolean) {
  return cn(
    'relative h-full w-full overflow-hidden',
    transparent ? '' : 'border border-line bg-sheet',
    transparent ? '' : 'rounded-b-md',
    selected && 'board-media-selected',
  )
}

/** The step badge selects the output and opens its provenance in Properties. */
function StepsChip({ id, steps }: { id: string; steps: number }) {
  return (
    <button
      type="button"
      title="这张图经过的生成步骤，点击查看来源和参数"
      onClick={(e) => {
        e.stopPropagation()
        useBoardStore.getState().setSelection([id])
        useStudioUi.getState().setPanelTab('inspect')
      }}
      className="nodrag mono absolute bottom-2 left-2 z-10 rounded-sm border border-line bg-sheet px-1.5 py-0.5 text-[10px] text-editor-text hover:border-mark"
    >
      {steps} 步
    </button>
  )
}

/** Apply opacity, rotation and flips to content while keeping selection bounds and handles fixed. */
function layerStyle(el: BoardElement): CSSProperties {
  return { opacity: el.opacity ?? undefined, transform: transformCss(el), filter: layerFilter(el) }
}

function ResultHandle() {
  return <Handle type="target" position={Position.Left} id="in" isConnectable={false} className="board-handle board-handle-ghost" />
}

/**
 * Drag from the right handle to AI nodes. The left handle shows incoming result links. Workflow view
 * keeps the output handle visible.
 */
function ElementHandles({ kind }: { kind: PortKind }) {
  return (
    <>
      <ResultHandle />
      <Handle type="source" position={Position.Right} id="out" className="board-handle" data-port-kind={kind}
        title={PORT_LABEL[kind] + '输出 · 拖到空白处添加下游'} aria-label={PORT_LABEL[kind] + '输出'} />
    </>
  )
}

function resizeHandlers(id: string) {
  return {
    onResizeEnd: (_: unknown, p: { x: number; y: number; width: number; height: number }) => {
      useBoardStore.getState().updateElement(id, { x: p.x, y: p.y, w: p.width, h: p.height }, { history: true })
    },
  }
}

const resizerStyle = {
  handleClassName: 'h-2! w-2! border! bg-sheet!',
  lineClassName: 'border-mark/0!',
}

export const ImageNode = memo(function ImageNode({ id, data, selected }: Props) {
  const el = data.el as ImageElement
  const result = useGenerationImage(el.url, newGenerationResults.has(el))
  useEffect(() => { newGenerationResults.delete(el) }, [el])
  const [localPreview, setLocalPreview] = useState<string | undefined>(() => peekUploadPreview(el.url))
  useEffect(() => { setLocalPreview(peekUploadPreview(el.url)) }, [el.url])
  // Loading, failed and ready are distinct. A slow CDN used to leave a blank white card.
  // Keyed by the original URL, so a zoom that swaps the preview width never flashes back to loading.
  const [load, setLoad] = useState<{ url: string; phase: 'ready' | 'failed' } | null>(null)
  const [attempt, setAttempt] = useState(0)
  const phase = load?.url === el.url ? load.phase : 'loading'
  const width = useStore((state) => displayWidth(Math.min(el.w * state.transform[2], 400)))
  const modelName = useModelName(el.meta?.model)
  const uploaded = !el.meta || el.meta.op === 'upload'
  const opLabel = el.meta && !uploaded && el.meta.op !== 'generate' ? OP_LABELS[el.meta.op] : undefined
  const tip = [opLabel, modelName, el.naturalW ? `${el.naturalW}×${el.naturalH}` : undefined].filter(Boolean).join(' · ') || undefined
  const transparent = !!el.meta?.transparent

  const locked = Boolean(el.locked || data.locked)

  return (
    <div className="group relative h-full w-full">
      {!data.bare && <Caption el={el} locked={locked} meta={uploaded ? undefined : sizeMeta(el.naturalW, el.naturalH)} icon={ImageIcon} tip={tip} />}
      <NodeResizer isVisible={!!selected && !locked} keepAspectRatio minWidth={60} minHeight={60} {...resizerStyle} {...resizeHandlers(id)} />
      <ElementHandles kind="image" />
      <div className={mediaCls(!!selected, transparent || !!data.bare)}>
        {(data.steps ?? 0) >= 2 && <StepsChip id={id} steps={data.steps!} />}
        {el.meta?.qa && (
          <div
            className={cn(
              'mono pointer-events-none absolute right-2 top-2 z-10 flex items-center gap-1 rounded-sm px-1.5 py-0.5',
              el.meta.qa.best ? 'bg-lime text-lime-ink' : 'bg-onyx/80 text-inverse',
            )}
            title={`还原度 ${el.meta.qa.fidelity.toFixed(1)} · 主体保持 ${el.meta.qa.identity.toFixed(1)} · 真实感 ${el.meta.qa.realism.toFixed(1)}`}
          >
            {el.meta.qa.best && <span className="font-sans text-[10px] font-[650]">最佳</span>}
            {el.meta.qa.overall.toFixed(1)}
          </div>
        )}
        {phase === 'loading' && !localPreview && !result.reveal && !transparent &&
          <div aria-hidden className="studio-shimmer pointer-events-none absolute inset-0" />}
        <img
          key={attempt}
          src={imageSrc(el.url, width, el.remoteUrl)}
          onError={event => {
            const img = event.currentTarget
            const previous = img.src
            retryLocalPreview(img, el.url, width)
            if (previous === img.src) {
              result.finish()
              setLoad({ url: el.url, phase: 'failed' })
              if (localPreview) {
                setLocalPreview(undefined)
                releaseUploadPreview(el.url)
              }
            }
          }}
          decoding="async"
          fetchPriority={selected || localPreview ? 'auto' : 'low'}
          alt={el.label ?? ''}
          draggable={false}
          className={cn('block h-full w-full select-none object-cover', localPreview && 'opacity-0')}
          style={{ maxWidth: 'none', maxHeight: 'none', ...layerStyle(el) }}
          onLoad={async (e) => {
            const img = e.currentTarget
            if (load?.url !== el.url || load.phase !== 'ready') setLoad({ url: el.url, phase: 'ready' })
            if (result.reveal) void result.decode(img)
            if (localPreview) {
              void img.decode().catch(() => {}).finally(() => {
                setLocalPreview(undefined)
                releaseUploadPreview(el.url)
              })
            }
            if (el.naturalW) return
            const size = await originalSize(el.url, img)
            const current = useBoardStore.getState().get(id)
            if (!img.isConnected || current?.kind !== 'image' || current.url !== el.url || current.naturalW) return
            const ratio = size ? size.height / size.width : img.naturalHeight / img.naturalWidth
            useBoardStore.getState().updateElement(id, {
              ...(size && { naturalW: size.width, naturalH: size.height }),
              h: Math.round(current.w * ratio),
            } as Partial<ImageElement>, { derived: true })
          }}
        />
        {localPreview && (
          <img
            src={localPreview}
            alt=""
            aria-hidden
            draggable={false}
            className="pointer-events-none absolute inset-0 block h-full w-full select-none object-cover"
            style={{ maxWidth: 'none', maxHeight: 'none', ...layerStyle(el) }}
          />
        )}
        {phase === 'failed' && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-1.5 bg-sheet px-3 text-center text-xs text-mute">
            <AlertTriangle className="size-[15px] text-hot" aria-hidden />
            <span className="font-[650] text-editor-text">图片加载失败</span>
            <button
              type="button"
              className="nodrag flex h-7 items-center gap-1 rounded-md border border-line bg-sheet px-2 text-[11px] font-[650] text-editor-text hover:border-mark"
              onClick={(e) => {
                e.stopPropagation()
                setLoad(null)
                setAttempt((n) => n + 1)
              }}
            >
              <RotateCcw className="size-3" /> 重试
            </button>
          </div>
        )}
        {result.reveal && <GenerationLoading className="generation-overlay" label="正在加载图片" transition={result.transition} />}
      </div>
    </div>
  )
})

export const VideoNode = memo(function VideoNode({ id, data, selected }: Props) {
  const el = data.el as VideoElement
  const ref = useRef<HTMLVideoElement>(null)
  const [playing, setPlaying] = useState(false)
  const [progress, setProgress] = useState(0)
  const modelName = useModelName(el.meta?.model)
  const uploaded = !el.meta || el.meta.op === 'upload'
  const tip = [el.meta?.op === 'extend' ? '延长' : el.meta?.op === 'transition' ? '首尾帧' : undefined, modelName].filter(Boolean).join(' · ') || undefined

  const toggle = () => {
    const v = ref.current
    if (!v) return
    if (v.paused) void v.play()
    else v.pause()
  }

  const locked = Boolean(el.locked || data.locked)

  return (
    <div className="group relative h-full w-full">
      {!data.bare && <Caption el={el} locked={locked} meta={uploaded && !el.duration ? undefined : sizeMeta(el.naturalW, el.naturalH, el.duration ? `${Math.round(el.duration)} 秒` : null) || undefined} icon={Film} tip={tip} />}
      <NodeResizer isVisible={!!selected && !locked} keepAspectRatio minWidth={120} minHeight={68} {...resizerStyle} {...resizeHandlers(id)} />
      <ElementHandles kind="video" />
      <div className={cn(mediaCls(!!selected, data.bare), 'bg-onyx')} style={layerStyle(el)}>
        <video
          ref={ref}
          src={el.url || undefined}
          poster={el.posterUrl && imageSrc(el.posterUrl, 480)}
          muted
          loop
          playsInline
          preload={el.posterUrl && !selected ? 'none' : 'metadata'}
          className="h-full w-full object-cover"
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          onTimeUpdate={(e) => {
            const v = e.currentTarget
            if (v.duration) setProgress(v.currentTime / v.duration)
          }}
          onLoadedMetadata={(e) => {
            const v = e.currentTarget
            if (el.naturalW || !v.videoWidth) return
            useBoardStore.getState().updateElement(id, {
              naturalW: v.videoWidth,
              naturalH: v.videoHeight,
              duration: el.duration ?? v.duration,
              h: Math.round(el.w * (v.videoHeight / v.videoWidth)),
            } as Partial<VideoElement>)
          }}
          onMouseEnter={() => { void ref.current?.play().catch(() => {}) }}
          onMouseLeave={() => { if (!selected) ref.current?.pause() }}
        />
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-12 bg-linear-to-t from-black/60 to-transparent opacity-0 transition-opacity group-hover:opacity-100" />
        <button
          type="button"
          onClick={toggle}
          className="nodrag absolute bottom-2 left-2 flex size-7 items-center justify-center rounded-md bg-onyx/80 text-inverse opacity-0 transition-opacity hover:bg-onyx group-hover:opacity-100"
          aria-label={playing ? '暂停' : '播放'}
        >
          {playing ? <Pause className="size-3.5" /> : <Play className="ml-0.5 size-3.5" />}
        </button>
        <div
          className="nodrag absolute inset-x-11 bottom-[18px] h-1 cursor-pointer rounded-full bg-inverse/25 opacity-0 transition-opacity group-hover:opacity-100"
          onClick={(e) => {
            const v = ref.current
            if (!v || !v.duration) return
            const r = e.currentTarget.getBoundingClientRect()
            v.currentTime = ((e.clientX - r.left) / r.width) * v.duration
          }}
        >
          <div className="h-full rounded-full bg-lime" style={{ width: `${progress * 100}%` }} />
        </div>
        <Film className="pointer-events-none absolute right-2 top-2 size-3.5 text-inverse/70" />
      </div>
    </div>
  )
})

/** Show standalone text in a card and artboard text directly on the design. */
function PlainText({ id, el, selected, locked, bare }: {
  id: string; el: TextElement; selected: boolean; locked: boolean; bare?: boolean
}) {
  const editing = useStudioUi((s) => s.editingTextId === id) && !locked
  const [draft, setDraft] = useState(el.text)
  const taRef = useRef<HTMLTextAreaElement>(null)
  const style = textStyleOf(el)

  useEffect(() => { if (!editing) setDraft(el.text) }, [el.text, editing])
  useEffect(() => {
    if (!editing) return
    // New nodes stay hidden until measured. Retry focus on each frame until it succeeds.
    let tries = 0
    let raf = 0
    const tryFocus = () => {
      const ta = taRef.current
      if (ta) {
        ta.focus()
        if (document.activeElement === ta) {
          ta.select()
          return
        }
      }
      if (++tries < 30) raf = requestAnimationFrame(tryFocus)
    }
    tryFocus()
    return () => cancelAnimationFrame(raf)
  }, [editing])

  const commit = () => {
    useStudioUi.getState().setEditingText(null)
    const text = draft.replace(/\s+$/, '')
    const st = useBoardStore.getState()
    if (!text.trim()) st.removeElements([id])
    else if (text !== el.text) st.updateElement(id, { text } as Partial<TextElement>, { history: true })
  }

  const { background, ...css } = textCss(style)
  // Cancel the padding in flow layout. The measured text box, wrapping and
  // PNG/PSD coordinates stay identical when moving into or out of an artboard.
  const meta = el.w >= 110 ? (el.name && el.label ? el.label : style.fontSize + ' px') : undefined
  const frameStyle = bare ? undefined : { padding: TEXT_CARD_PADDING, margin: -TEXT_CARD_PADDING }
  return (
    <div className="group relative flow-root w-full" onDoubleClick={() => { if (!locked) useStudioUi.getState().setEditingText(id) }}>
      <div
        className={cn(
          'relative',
          !bare && 'rounded-b-md bg-sheet shadow-xs ring-1 ring-line ring-inset',
          (selected || editing) && 'board-media-selected',
          !selected && !editing && 'hover:outline-solid hover:outline-1 hover:outline-mark/40',
        )}
        style={frameStyle}
      >
        {!bare && <Caption el={el} icon={Type} locked={locked} meta={meta} />}
        <NodeResizer isVisible={selected && !editing && !locked} minWidth={40} minHeight={20} {...resizerStyle} {...resizeHandlers(id)} />
        <ElementHandles kind="text" />
        {/* The same text box measures both states. A textarea's scrollHeight
            includes extra font descent, which otherwise moves the card and port. */}
        <div className="relative w-full" style={{ ...layerStyle(el), background }}>
          <div
            data-i18n-skip={editing || el.text ? '' : undefined}
            aria-hidden={editing || undefined}
            className={cn('min-h-[1em] w-full select-none', editing && 'invisible')}
            style={css}
          >
            {editing ? draft + '\u200b' : el.text || '双击输入文字'}
          </div>
          {editing && (
            <textarea
              ref={taRef}
              value={draft}
              aria-label={el.name || el.label || '文字'}
              onChange={(e) => setDraft(e.target.value)}
              onBlur={commit}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return
                e.stopPropagation()
                if (e.key === 'Escape' || (e.key === 'Enter' && (e.metaKey || e.ctrlKey))) commit()
              }}
              className="nodrag nowheel absolute left-0 top-0 block w-full resize-none overflow-hidden border-0 p-0 outline-none"
              style={{ ...css, background: 'transparent', height: 'calc(100% + 0.15em)' }}
            />
          )}
        </div>
      </div>
    </div>
  )
}

export const TextNode = memo(function TextNode({ id, data, selected }: Props) {
  const el = data.el as TextElement
  const locked = Boolean(el.locked || data.locked)
  if (el.tone === 'plain') return <PlainText id={id} el={el} selected={!!selected} locked={locked} bare={data.bare} />
  return <TextCard id={id} el={el} selected={!!selected} locked={locked} />
})

function TextCard({ id, el, selected, locked }: { id: string; el: TextElement; selected: boolean; locked: boolean }) {
  const editing = useStudioUi((s) => s.editingTextId === id) && !locked
  const setEditing = (value: boolean) => useStudioUi.getState().setEditingText(value && !locked ? id : null)
  const [draft, setDraft] = useState(el.text)
  const taRef = useRef<HTMLTextAreaElement>(null)

  useEffect(() => { if (!editing) setDraft(el.text) }, [el.text, editing])
  useEffect(() => { if (editing) taRef.current?.focus() }, [editing])

  const commit = () => {
    setEditing(false)
    if (draft !== el.text) useBoardStore.getState().updateElement(id, { text: draft } as Partial<TextElement>, { history: true })
  }

  const title = layerName(el)
  const body = 'nowheel min-h-0 w-full flex-1 overflow-auto whitespace-pre-wrap [overflow-wrap:anywhere] px-4 py-3 text-sm font-normal leading-6 text-editor-text'
  return (
    <div className="group relative h-full w-full" style={layerStyle(el)}>
      <NodeResizer isVisible={!!selected && !locked} minWidth={180} minHeight={88} {...resizerStyle} {...resizeHandlers(id)} />
      <ElementHandles kind="text" />
      <div
        className={cn(
          'flex h-full w-full flex-col overflow-hidden rounded-lg border border-line bg-sheet text-editor-text shadow-xs',
          el.tone === 'note' && 'bg-[#fffcf0] dark:bg-[#25241e]',
          selected && 'board-media-selected',
        )}
        onDoubleClick={() => setEditing(true)}
      >
        <div className="flex h-9 shrink-0 items-center gap-2 border-b border-line px-4 text-xs font-semibold">
          <Type className="size-4 shrink-0 text-wire" aria-hidden />
          <span className="truncate" title={title}>{title}</span>
          {el.label && title !== el.label && <span className="ml-auto shrink-0 text-[11px] font-normal text-mute tabular-nums">{el.label}</span>}
        </div>
        {editing ? (
          <textarea
            ref={taRef}
            aria-label={title}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={commit}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return
              if (e.key === 'Escape') commit()
              e.stopPropagation()
            }}
            className={cn(body, 'nodrag resize-none border-0 bg-transparent outline-none')}
          />
        ) : (
          <div className={body}>
            {el.text ? <span data-i18n-skip="">{el.text}</span> : <span className="text-mute">双击编辑文本</span>}
          </div>
        )}
      </div>
    </div>
  )
}

export const FrameNode = memo(function FrameNode({ id, data, selected }: Props) {
  const el = data.el as FrameElement
  const locked = Boolean(el.locked || data.locked)
  return (
    <div className="relative h-full w-full">
      <div className="pointer-events-none absolute bottom-full left-0 right-0 flex h-7 items-center justify-between gap-2 whitespace-nowrap text-xs font-[660] leading-none">
        <span className="flex min-w-0 items-center gap-1">
          {locked && <Lock className="size-3 shrink-0 text-mute" aria-label="已锁定" />}
          <span className="truncate">{el.name || el.title}</span>
        </span>
        <span className="mono shrink-0 text-[10px] font-normal text-mute">{Math.round(el.w)}×{Math.round(el.h)}</span>
      </div>
      <NodeResizer isVisible={!!selected && !locked} minWidth={160} minHeight={120} {...resizerStyle} {...resizeHandlers(id)} />
      <div
        className={cn('h-full w-full rounded-md border border-line', el.memberIds ? 'border-dashed bg-transparent' : !el.fill && 'bg-sheet/60', selected && 'board-media-selected')}
        style={el.fill ? { background: el.fill } : undefined}
      />
    </div>
  )
})

/**
 * Use a moving gradient for active generation, a clock for queued tasks and a warning with retry and
 * remove actions for failures.
 */
export const PendingNode = memo(function PendingNode({ id, data }: Props) {
  const el = data.el as PendingElement
  const Icon = el.mediaKind === 'video' ? Film : el.mediaKind === 'text' ? Type : ImageIcon
  const isError = el.status === 'error'
  const isUpload = el.taskId === 'upload'
  const queued = !isError && !isUpload && !el.statusText && !el.modelLabel && (el.progress ?? 0) <= 0
  const pct = el.progress > 0 ? Math.min(100, Math.round(el.progress)) : 0

  const handleRetry = () => {
    if (isUpload) {
      retryUploadTask(id)
      return
    }
    const st = useStudioStore.getState()
    const msg = st.messages.find((m) => m.parts.some((p) => p.id === el.taskId))
    if (msg) st.retry(msg.id, el.taskId)
  }

  return (
    <div className="relative h-full w-full">
      {el.opId && <ResultHandle />}
      <div className="pointer-events-none absolute bottom-full left-0 right-0 flex h-7 items-center justify-between gap-2 whitespace-nowrap text-xs font-[660] leading-none">
        <span className="truncate">{isUpload ? (el.name || el.title) : el.title}</span>
        <Icon className="size-[15px] shrink-0 text-mute" aria-hidden />
      </div>
      <div
        className={cn(
          'relative flex h-full w-full flex-col items-center justify-center gap-[7px] overflow-hidden rounded-md border text-center text-xs text-mute',
          isUpload && el.previewUrl
            ? 'border-line bg-sheet px-0'
            : isError
              ? 'border-line bg-sheet px-4'
              : 'border-mark px-0',
        )}
      >
        {isUpload && el.previewUrl ? (
          <>
            {el.mediaKind === 'video' ? (
              <video
                src={el.previewUrl}
                muted
                playsInline
                preload="metadata"
                className={cn('block h-full w-full select-none object-cover', isError && 'opacity-45')}
              />
            ) : (
              <img
                src={el.previewUrl}
                alt={publicStatusText(el.statusText) || el.title}
                draggable={false}
                className={cn('block h-full w-full select-none object-cover', isError && 'opacity-45')}
                style={{ maxWidth: 'none', maxHeight: 'none' }}
              />
            )}
            {isError ? (
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-1.5 bg-black/55 px-4 text-white backdrop-blur-[2px]">
                <AlertTriangle className="size-4 text-amber-300" />
                <div className="font-[650]">上传失败</div>
                <div className="line-clamp-3 max-w-[90%] text-[11px] text-white/80"><GenerationFailure message={el.error} compact /></div>
                <div className="nodrag mt-1 flex gap-1.5">
                  <button
                    type="button"
                    className="flex h-7 items-center gap-1 rounded-md bg-white px-2.5 text-[11px] font-[650] text-black hover:bg-white/90"
                    onClick={handleRetry}
                  >
                    <RotateCcw className="size-3" /> 重试
                  </button>
                  <button
                    type="button"
                    className="flex h-7 items-center gap-1 rounded-md bg-white/15 px-2.5 text-[11px] font-[650] text-white hover:bg-white/25"
                    onClick={() => useBoardStore.getState().removeElements([id])}
                  >
                    <X className="size-3" /> 移除
                  </button>
                </div>
              </div>
            ) : (
              <>
                <div
                  role="status"
                  aria-label={el.statusText === '正在保存' ? '正在保存' : pct ? `上传中 ${pct}%` : '上传中'}
                  className="pointer-events-none absolute bottom-2.5 left-2.5 flex items-center gap-1.5 rounded-full bg-onyx/75 px-2.5 py-1 text-[11px] font-[620] text-inverse shadow-sm backdrop-blur-sm"
                >
                  <LoaderCircle className="size-3 shrink-0 animate-spin" />
                  <span>{el.statusText === '正在保存' ? '正在保存' : '上传中'}</span>
                  {el.statusText !== '正在保存' && pct > 0 && <span className="tabular-nums">{pct}%</span>}
                </div>
                <div className="pointer-events-none absolute inset-x-0 bottom-0 h-[3px] bg-black/25">
                  <div
                    className="h-full bg-lime transition-[width] duration-150 ease-out"
                    style={{ width: `${Math.max(4, pct)}%` }}
                  />
                </div>
              </>
            )}
          </>
        ) : isError ? (
          <>
            <AlertTriangle className="size-[15px] text-hot" />
            <div className="font-[650] text-editor-text">{isUpload ? '上传失败' : `${el.title}失败`}</div>
            <div className="line-clamp-3 max-w-[90%] text-[11px]"><GenerationFailure message={el.error} compact /></div>
            <div className="nodrag mt-1 flex gap-1.5">
              {!el.taskId.startsWith('ext_') && !el.taskId.startsWith('mock_') && (
                <button
                  type="button"
                  className="flex h-7 items-center gap-1 rounded-md border border-line bg-sheet px-2 text-[11px] font-[650] text-editor-text hover:border-mark"
                  onClick={handleRetry}
                >
                  <RotateCcw className="size-3" /> 重试
                </button>
              )}
              <button
                type="button"
                className="flex h-7 items-center gap-1 rounded-md px-2 text-[11px] font-[650] text-mute hover:bg-panel hover:text-editor-text"
                onClick={() => useBoardStore.getState().removeElements([id])}
              >
                <X className="size-3" /> 移除
              </button>
            </div>
          </>
        ) : queued ? (
          <GenerationLoading label="等待生成" />
        ) : (
          <GenerationLoading label={isUpload ? '上传中' : undefined} detail={publicStatusText(el.statusText || el.modelLabel)} progress={el.progress} />
        )}
      </div>
    </div>
  )
})

export const boardNodeTypes = {
  film: FilmNode,
  op: OpNode,
  image: ImageNode,
  video: VideoNode,
  text: TextNode,
  frame: FrameNode,
  pending: PendingNode,
}
