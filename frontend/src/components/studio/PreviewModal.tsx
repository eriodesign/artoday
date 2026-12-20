import { imageSrc, retryLocalPreview } from '@/lib/imageUrl'
import { CompareSlider } from '@/components/ui/ImageComparison'
import { AdjustImage, CompareImages } from './ImageVersions'
import { useEffect, useMemo, useRef } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { ChevronLeft, ChevronRight, Download, X } from 'lucide-react'
import { useBoardStore } from '@/stores/board'
import { useStudioUi } from '@/stores/studioUi'
import { useEngineStore } from '@/stores/engine'
import { OP_LABELS } from '@/stores/studio'
import { studioActions } from '@/lib/studioActions'
import { findModel, modelDisplay } from '@/lib/models'
import { visibleElements } from '@/lib/layers'
import { foldedBranches } from '@/lib/videoGraph'
import { motionMs, reducedMotion } from '@/lib/motion'
import { useFlowControls } from './FlowOverview'
import type { ImageElement, VideoElement } from '@/types/board'

type Media = ImageElement | VideoElement

/** Sort in visual order by row within 40 px and then left to right. */
function readingOrder<T extends { x: number; y: number }>(list: T[]): T[] {
  const rows: T[][] = []
  for (const el of [...list].sort((a, b) => a.y - b.y)) {
    const row = rows.at(-1)
    if (row && el.y - row[0].y <= 40) row.push(el)
    else rows.push([el])
  }
  return rows.flatMap((row) => row.sort((a, b) => a.x - b.x))
}

/**
 * Sync preview with ?preview=. Push one history entry on open and replace it while browsing. Back closes
 * the preview without leaving the canvas. Direct links open the requested image.
 */
function usePreviewHistory(previewId: string | null) {
  const navigate = useNavigate()
  const location = useLocation()
  const loading = useBoardStore((s) => s.loading)
  const param = new URLSearchParams(location.search).get('preview')
  const pushed = useRef(false)

  // Address → state: Back, Forward or an opened link.
  useEffect(() => {
    if (loading) return
    const current = useStudioUi.getState().previewId
    if (param && param !== current) {
      const el = useBoardStore.getState().get(param)
      if (el?.kind === 'image' || el?.kind === 'video') useStudioUi.getState().openPreview(param)
    } else if (!param && current) {
      pushed.current = false
      useStudioUi.getState().openPreview(null)
    }
  }, [param, loading])

  // State → address: double-click, stepping, the close button, Esc or the backdrop.
  const before = useRef<string | null>(null)
  useEffect(() => {
    const previous = before.current
    before.current = previewId
    const params = new URLSearchParams(window.location.search)
    const inUrl = params.get('preview')
    if (previewId === inUrl) return
    if (previewId) {
      params.set('preview', previewId)
      const stepping = !!previous && !!inUrl
      navigate({ search: '?' + params }, { replace: stepping })
      if (!stepping) pushed.current = true
    } else if (inUrl) {
      if (pushed.current) {
        pushed.current = false
        navigate(-1)
      } else {
        params.delete('preview')
        const search = params.toString()
        navigate({ search: search ? '?' + search : '' }, { replace: true })
      }
    }
  }, [previewId, navigate])

  // Closing returns keyboard focus to the canvas node, and brings it into view if stepping moved away.
  const last = useRef<string | null>(null)
  useEffect(() => {
    if (previewId) {
      last.current = previewId
      return
    }
    const id = last.current
    last.current = null
    if (!id || !useBoardStore.getState().get(id)) return
    useBoardStore.getState().focus([id], true)
    // An off-screen node only mounts once the camera has moved to it.
    const restore = () => {
      const node = document.querySelector<HTMLElement>(`.studio-board .react-flow__node[data-id="${CSS.escape(id)}"]`)
      node?.focus({ preventScroll: true })
      return !!node
    }
    requestAnimationFrame(() => { if (!restore()) window.setTimeout(restore, motionMs(450) + 80) })
  }, [previewId])
}

export function PreviewModal() {
  const previewId = useStudioUi((s) => s.previewId)
  const adjustId = useStudioUi((s) => s.adjustId)
  const compareId = useStudioUi((s) => s.compareId)
  usePreviewHistory(previewId)
  const activeId = adjustId ?? compareId ?? previewId
  // Closed, the lightbox reads nothing from the board.
  if (!activeId) return null
  return <PreviewOverlay activeId={activeId} adjustId={adjustId} compareId={compareId} />
}

function PreviewOverlay({ activeId, adjustId, compareId }: { activeId: string; adjustId: string | null; compareId: string | null }) {
  const elements = useBoardStore((s) => s.elements)
  const { scope } = useFlowControls()
  const models = useEngineStore((s) => s.models)
  const media = useMemo(() => elements.filter((e): e is Media => e.kind === 'image' || e.kind === 'video'), [elements])
  // Step through what the canvas shows: no hidden layers, folded steps or other flows.
  const sequence = useMemo(() => {
    const folded = new Set<string>()
    foldedBranches(elements).forEach((ids) => ids.forEach((id) => folded.add(id)))
    const shown = visibleElements(elements).filter((e): e is Media =>
      (e.kind === 'image' || e.kind === 'video') && !folded.has(e.id) && (!scope || scope.has(e.id)))
    return readingOrder(shown)
  }, [elements, scope])
  const el = media.find((e) => e.id === activeId)

  const original = (compareId || adjustId) && el?.kind === 'image'
    ? el.meta?.sourceIds?.map(id => media.find(e => e.id === id && id !== el.id)).find((e): e is ImageElement => e?.kind === 'image')
    : undefined

  useEffect(() => {
    if (!el) useStudioUi.setState({ adjustId: null, compareId: null, previewId: null })
  }, [el])

  const close = () => {
    useStudioUi.getState().openPreview(null)
    useStudioUi.getState().openCompare(null)
  }
  const step = (d: number) => {
    if (!el || !sequence.length) return
    const i = sequence.findIndex((m) => m.id === el.id)
    const next = sequence[i < 0 ? 0 : (i + d + sequence.length) % sequence.length]
    useStudioUi.getState().openCompare(null)
    useStudioUi.getState().openPreview(next.id)
  }

  useEffect(() => {
    if (adjustId || (compareId && original)) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close()
      if (e.key === 'ArrowLeft') step(-1)
      if (e.key === 'ArrowRight') step(1)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  if (!el) return null
  if (el.kind === 'image' && (adjustId || compareId)) {
    if (adjustId) return <AdjustImage key={el.id} image={el} original={original} />
    if (original) return <CompareImages key={el.id} image={el} original={original} slider={<CompareSlider before={{ ...original, label: '原图' }} after={{ ...el, label: '结果' }} className="h-[52dvh]" />} />
  }
  const model = findModel(models, el.meta?.model)
  const title = el.name || el.label

  return (
    <div role="dialog" aria-modal="true" aria-label={title ? `预览：${title}` : '预览'}
      className="fixed inset-0 z-80 flex flex-col bg-[#10140c]/95 text-inverse" onClick={close}>
      <div className="flex h-[65px] shrink-0 items-center gap-3 border-b border-inverse/10 px-5" onClick={(e) => e.stopPropagation()}>
        <span className="text-[15px] font-bold tracking-[-0.03em]">{title}</span>
        <span className="mono text-inverse/60">
          {[el.meta ? OP_LABELS[el.meta.op] : undefined, modelDisplay(model, el.meta?.model || ''), el.naturalW ? `${el.naturalW}×${el.naturalH}` : undefined].filter(Boolean).join(' · ')}
        </span>
        <div className="ml-auto flex items-center gap-1">
          {el.kind === 'image' && (
            <a href={el.url} target="_blank" rel="noreferrer" className="px-2 text-xs hover:underline">访问原图</a>
          )}
          <button type="button" onClick={() => void studioActions.download([el.id])} className="flex h-[35px] items-center gap-2 rounded-md border border-inverse/20 px-[13px] text-xs font-[650] hover:bg-inverse/10" aria-label="下载">
            <Download className="size-[15px]" />下载
          </button>
          <button type="button" autoFocus onClick={close} className="grid size-8 place-items-center rounded-md hover:bg-inverse/10" aria-label="关闭">
            <X className="size-[15px]" />
          </button>
        </div>
      </div>
      <div className="relative flex min-h-0 flex-1 items-center justify-center px-20 pb-10" onClick={(e) => e.stopPropagation()}>
        {el.kind === 'image' ? (
          <img src={imageSrc(el.url, 1280, el.remoteUrl)} alt="" className="max-h-full max-w-full rounded-md object-contain"
            onError={(event) => retryLocalPreview(event.currentTarget, el.url, 1280)} />
        ) : (
          <video src={el.url} poster={el.posterUrl && imageSrc(el.posterUrl, 480)} controls autoPlay={!reducedMotion()} loop className="max-h-full max-w-full rounded-md" />
        )}
        {sequence.length > 1 && (
          <>
            <button type="button" onClick={() => step(-1)} className="absolute left-5 grid size-10 place-items-center rounded-md border border-inverse/15 bg-inverse/5 hover:bg-inverse/15" aria-label="上一个">
              <ChevronLeft className="size-[18px]" />
            </button>
            <button type="button" onClick={() => step(1)} className="absolute right-5 grid size-10 place-items-center rounded-md border border-inverse/15 bg-inverse/5 hover:bg-inverse/15" aria-label="下一个">
              <ChevronRight className="size-[18px]" />
            </button>
          </>
        )}
      </div>
      {el.meta?.prompt && (
        <div className="mx-auto mb-6 max-w-3xl px-6 text-center text-xs leading-relaxed text-inverse/60" onClick={(e) => e.stopPropagation()}>
          {el.meta.prompt}
        </div>
      )}
    </div>
  )
}
