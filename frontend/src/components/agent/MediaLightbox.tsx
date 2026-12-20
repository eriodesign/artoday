import { publicModelText } from '@/lib/models'
import { imageSrc } from '@/lib/imageUrl'
import { useEffect, useState } from 'react'
import {
  Check, Columns2, Copy, Download, Eye, Film, Maximize2, PaintBucket,
  Scissors, Sparkles, X, ZoomIn, ZoomOut,
} from 'lucide-react'
import { toast } from '@/lib/toast'
import { useLightboxStore } from '@/stores/lightbox'
import { useAgentStore } from '@/stores/agent'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'

/**
 * Runway / Midjourney-grade Cinema Fullscreen Lightbox.
 * Features interactive Before/After drag-split comparison for edited images,
 * zoom controls, prompt metadata, and a 1-click Magic Edit Action Dock.
 */
export function MediaLightbox() {
  const media = useLightboxStore((s) => s.media)
  const close = useLightboxStore((s) => s.close)
  const runQuickTool = useAgentStore((s) => s.runQuickTool)

  const [zoom, setZoom] = useState(1)
  const [compareMode, setCompareMode] = useState(true)
  const [splitPos, setSplitPos] = useState(50)
  const [copied, setCopied] = useState(false)
  const [editOpen, setEditOpen] = useState(false)
  const [editPrompt, setEditPrompt] = useState('')

  useEffect(() => {
    setZoom(1)
    setSplitPos(50)
    setCompareMode(Boolean(media?.sourceUrl))
    setEditOpen(false)
    setEditPrompt('')
  }, [media])

  useEffect(() => {
    if (!media) return
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') close()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [media, close])

  if (!media) return null

  const hasCompare = media.kind === 'image' && Boolean(media.sourceUrl && media.sourceUrl !== media.url)

  function triggerQuickAction(toolName: string, args: Record<string, any>, summary: string) {
    close()
    void runQuickTool(toolName, args, summary)
  }

  return (
    <div
      className="fixed inset-0 z-100 flex flex-col bg-[#07070b]/92 backdrop-blur-2xl"
      onClick={close}
    >
      {/* Top Cinema Bar */}
      <header
        className="flex h-14 shrink-0 items-center justify-between gap-4 border-b border-white/10 px-5"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="inline-flex items-center gap-1 rounded-full bg-[#f5ff8f]/15 px-2.5 py-0.5 text-[11px] font-medium text-[#f5ff8f]">
            <Sparkles className="size-3" />
            {media.kind === 'video' ? '视频预览' : '高清画廊'}
          </span>
          {media.title && (
            <span className="truncate text-sm font-medium text-white">{media.title}</span>
          )}
          {media.model && (
            <span className="hidden rounded bg-white/8 px-2 py-0.5 font-mono text-[11px] text-white/70 sm:inline">
              {publicModelText(media.model)}
            </span>
          )}
          {media.aspectRatio && (
            <span className="hidden rounded bg-white/8 px-2 py-0.5 text-[11px] text-white/60 sm:inline">
              {media.aspectRatio}
            </span>
          )}
          {media.resolution && (
            <span className="hidden rounded bg-white/8 px-2 py-0.5 text-[11px] text-white/60 sm:inline">
              {media.resolution}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          {hasCompare && (
            <button
              type="button"
              onClick={() => setCompareMode((v) => !v)}
              className={cn(
                'inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors',
                compareMode
                  ? 'border-[#f5ff8f]/50 bg-[#f5ff8f]/15 text-[#f5ff8f]'
                  : 'border-white/15 bg-white/5 text-white/80 hover:bg-white/10',
              )}
            >
              <Columns2 className="size-3.5" />
              <span>原图对比</span>
            </button>
          )}
          {media.kind === 'image' && !compareMode && (
            <>
              <button
                type="button"
                onClick={() => setZoom((z) => Math.max(0.5, Number((z - 0.25).toFixed(2))))}
                className="flex size-8 items-center justify-center rounded-lg bg-white/6 text-white/80 hover:bg-white/14"
                title="缩小"
              >
                <ZoomOut className="size-4" />
              </button>
              <span className="min-w-[44px] text-center font-mono text-xs text-white/70">
                {Math.round(zoom * 100)}%
              </span>
              <button
                type="button"
                onClick={() => setZoom((z) => Math.min(3, Number((z + 0.25).toFixed(2))))}
                className="flex size-8 items-center justify-center rounded-lg bg-white/6 text-white/80 hover:bg-white/14"
                title="放大"
              >
                <ZoomIn className="size-4" />
              </button>
            </>
          )}
          <a
            href={media.url}
            download
            className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-white/8 px-3 text-xs font-medium text-white hover:bg-white/15"
          >
            <Download className="size-3.5" />
            <span>下载原件</span>
          </a>
          <button
            type="button"
            onClick={close}
            className="flex size-8 items-center justify-center rounded-lg bg-white/8 text-white/80 hover:bg-white/18 hover:text-white"
            title="关闭 (Esc)"
          >
            <X className="size-4" />
          </button>
        </div>
      </header>

      {/* Main Viewport */}
      <div
        className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden p-6"
        onClick={(e) => e.stopPropagation()}
      >
        {media.kind === 'video' ? (
          <video
            src={media.url}
            controls
            autoPlay
            loop
            playsInline
            className="max-h-full max-w-full rounded-2xl border border-white/15 bg-black shadow-2xl"
          />
        ) : hasCompare && compareMode && media.sourceUrl ? (
          <div className="relative flex max-h-full max-w-4xl items-center justify-center overflow-hidden rounded-2xl border border-white/15 bg-[#101016] shadow-2xl select-none">
            {/* After (Edited) base layer */}
            <img
              src={imageSrc(media.url, 1280)}
              alt="Edited"
              className="block max-h-[68vh] max-w-full object-contain"
              draggable={false}
            />
            {/* Before (Original) clipped layer */}
            <div
              className="pointer-events-none absolute inset-0 overflow-hidden"
              style={{ clipPath: `inset(0 ${100 - splitPos}% 0 0)` }}
            >
              <img
                src={imageSrc(media.sourceUrl, 1280)}
                alt="Original"
                className="block h-full w-full object-contain"
                draggable={false}
              />
            </div>
            {/* Labels */}
            <span className="pointer-events-none absolute left-3 top-3 rounded-full bg-black/70 px-2.5 py-0.5 text-[11px] font-medium text-white backdrop-blur-sm">
              原图 Before
            </span>
            <span className="pointer-events-none absolute right-3 top-3 rounded-full bg-[#f5ff8f] px-2.5 py-0.5 text-[11px] font-semibold text-black">
              AI 编辑 After
            </span>
            {/* Vertical Divider */}
            <div
              className="pointer-events-none absolute bottom-0 top-0 w-0.5 bg-[#f5ff8f] shadow-[0_0_12px_rgba(245,255,143,0.9)]"
              style={{ left: `${splitPos}%` }}
            >
              <div className="absolute left-1/2 top-1/2 flex size-8 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border-2 border-black bg-[#f5ff8f] text-black shadow-lg">
                <Columns2 className="size-3.5" />
              </div>
            </div>
            {/* Transparent full-area range slider for silky 60fps dragging */}
            <input
              type="range"
              min={0}
              max={100}
              value={splitPos}
              onChange={(e) => setSplitPos(Number(e.target.value))}
              aria-label="原图与编辑结果对比滑块"
              className="absolute inset-0 h-full w-full cursor-ew-resize opacity-0"
            />
          </div>
        ) : (
          <img
            src={imageSrc(media.url, 1280)}
            alt={media.title || 'Preview'}
            style={{ transform: `scale(${zoom})` }}
            className="max-h-full max-w-full rounded-2xl border border-white/12 object-contain shadow-2xl transition-transform duration-150"
          />
        )}
      </div>

      {/* Bottom Metadata + 1-Click Magic Edit Dock */}
      <footer
        className="flex shrink-0 flex-col items-center gap-3 border-t border-white/10 bg-[#0d0d13]/90 px-5 py-3.5"
        onClick={(e) => e.stopPropagation()}
      >
        {media.prompt && (
          <div className="flex w-full max-w-3xl items-center justify-between gap-3 rounded-xl border border-white/10 bg-white/4 px-3.5 py-2 text-xs text-white/80">
            <p className="line-clamp-2 flex-1 leading-relaxed">{media.prompt}</p>
            <button
              type="button"
              onClick={() => {
                navigator.clipboard.writeText(media.prompt!)
                setCopied(true)
                toast.success('提示词已复制')
                setTimeout(() => setCopied(false), 1500)
              }}
              className="inline-flex shrink-0 items-center gap-1 rounded-md bg-white/8 px-2 py-1 text-[11px] text-white/90 hover:bg-white/15"
            >
              {copied ? <Check className="size-3 text-emerald-400" /> : <Copy className="size-3" />}
              <span>{copied ? '已复制' : '复制提示词'}</span>
            </button>
          </div>
        )}

        {editOpen && media.kind === 'image' && (
          <div className="flex w-full max-w-2xl items-center gap-2 rounded-xl border border-[#f5ff8f]/40 bg-[#15151e] p-1.5">
            <Input
              autoFocus
              value={editPrompt}
              onChange={(e) => setEditPrompt(e.target.value)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return
                if (e.key === 'Enter' && editPrompt.trim()) {
                  triggerQuickAction(
                    'edit_image',
                    { mode: 'edit', image_url: media.url, instruction: editPrompt.trim(), source_node_key: media.nodeKey },
                    `🖌️ 局部改图：${editPrompt.trim()}`,
                  )
                }
              }}
              placeholder="输入局部改图或换背景指令（如：将背景换成极简雪山晨光，强化玻璃高光）…"
              className="h-8 border-0 bg-transparent text-xs text-white focus-visible:ring-0"
            />
            <Button
              size="sm"
              className="h-8 bg-[#f5ff8f] px-3.5 text-xs font-semibold text-black hover:bg-[#e8f377]"
              disabled={!editPrompt.trim()}
              onClick={() =>
                triggerQuickAction(
                  'edit_image',
                  { mode: 'edit', image_url: media.url, instruction: editPrompt.trim(), source_node_key: media.nodeKey },
                  `🖌️ 局部改图：${editPrompt.trim()}`,
                )
              }
            >
              立即改图
            </Button>
          </div>
        )}

        {media.kind === 'image' && (
          <div className="flex flex-wrap items-center justify-center gap-2">
            <DockButton
              icon={PaintBucket}
              label="局部改图 / 换背景"
              highlight
              onClick={() => setEditOpen((v) => !v)}
            />
            <DockButton
              icon={Scissors}
              label="无损去背抠图"
              onClick={() =>
                triggerQuickAction(
                  'edit_image',
                  { mode: 'remove_bg', image_url: media.url, source_node_key: media.nodeKey },
                  '✂️ 无损去背抠图',
                )
              }
            />
            <DockButton
              icon={Maximize2}
              label="4K 超清放大"
              onClick={() =>
                triggerQuickAction(
                  'edit_image',
                  { mode: 'upscale', image_url: media.url, resolution: '4K', source_node_key: media.nodeKey },
                  '🔍 4K 超清放大',
                )
              }
            />
            <DockButton
              icon={Film}
              label="一键转 5s 商业视频"
              highlight
              onClick={() =>
                triggerQuickAction(
                  'generate_video',
                  { image_url: media.url, prompt: 'Smooth cinematic camera motion, luxury studio lighting, commercial film', duration: 5, source_node_key: media.nodeKey },
                  '🎬 一键将图像转为 5 秒商业短视频',
                )
              }
            />
            <DockButton
              icon={Eye}
              label="AI 视觉质检"
              onClick={() =>
                triggerQuickAction(
                  'analyze_image',
                  { image_url: media.url, task: 'qa_audit', source_node_key: media.nodeKey },
                  '🧐 AI 商业视觉质检',
                )
              }
            />
          </div>
        )}
      </footer>
    </div>
  )
}

function DockButton({
  icon: Icon,
  label,
  onClick,
  highlight = false,
}: {
  icon: any
  label: string
  onClick: () => void
  highlight?: boolean
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'inline-flex h-8 items-center gap-1.5 rounded-full border px-3.5 text-xs font-medium transition-all',
        highlight
          ? 'border-[#f5ff8f]/45 bg-[#f5ff8f]/15 text-[#f5ff8f] hover:bg-[#f5ff8f]/25'
          : 'border-white/15 bg-white/6 text-white/90 hover:bg-white/14',
      )}
    >
      <Icon className="size-3.5" />
      <span>{label}</span>
    </button>
  )
}
