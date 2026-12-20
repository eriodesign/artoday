import { publicStatusText } from '@/lib/brand'
import { RatioPicker } from '@/components/ui/RatioPicker'
import { publicModelText } from '@/lib/models'
import { DraftTextarea } from '@/components/ui/DraftField'
import { imageSrc } from '@/lib/imageUrl'
import { useEffect, useMemo, useRef, useState, type ClipboardEvent, type DragEvent } from 'react'
import { nanoid } from 'nanoid'
import {
  ArrowUp, Check, Copy, Download, Expand, Eye, FileText, Film,
  Image as ImageIcon, Loader2, Maximize2, PaintBucket, Paperclip,
  Scissors, ShieldCheck, Sparkles, Square, Trash2, Wand2, X, Zap,
} from 'lucide-react'
import { toast } from '@/lib/toast'
import { useAgentStore, type AgentAttachment, type AgentModeHint } from '@/stores/agent'
import { useNodeCatalogStore } from '@/stores/nodeCatalog'
import { useWorkflowStore } from '@/stores/workflow'
import { useLightboxStore } from '@/stores/lightbox'
import { AgentMessageParts } from './AgentMessageParts'
import { ArtodayBot } from '@/components/ui/ArtodayBot'
import { cn } from '@/lib/utils'
import { formatCost } from '@/lib/models'

interface StageItem {
  id: string
  kind: 'image' | 'video' | 'text'
  nodeKey?: string
  title: string
  url?: string
  sourceUrl?: string
  text?: string
  prompt?: string
  model?: string
  aspectRatio?: string
  resolution?: string
}

const STUDIO_TABS: Array<{ key: AgentModeHint; label: string; icon: any; accent: string }> = [
  { key: 'image', label: '生图 / 改图', icon: ImageIcon, accent: 'text-pink-400' },
  { key: 'video', label: '视频生成', icon: Film, accent: 'text-amber-400' },
  { key: 'text', label: '文案创作', icon: FileText, accent: 'text-sky-400' },
  { key: 'auto', label: '智能 Agent', icon: Sparkles, accent: 'text-[#f5ff8f]' },
]

const QUICK_PROMPTS: Record<AgentModeHint, Array<{ label: string; prompt: string }>> = {
  image: [
    { label: '轻奢护肤品商业主图', prompt: 'Ultra-sharp commercial product photo of a frosted glass luxury serum bottle on white travertine stone, morning sunlight caustic shadows, water droplets, 8k editorial photography' },
    { label: '赛博朋克人像大片', prompt: 'Cinematic portrait of a cyberpunk street fashion model in rainy Tokyo neon alley, volumetric mist, 85mm f/1.4 shallow depth of field, Kodak Vision3 film look' },
    { label: '极简北欧家居海报', prompt: 'Minimalist Scandinavian sunlit living room, curved bouclé sofa, warm oak table with ceramic vase, soft afternoon architectural shadows, Kinfolk magazine aesthetic' },
  ],
  video: [
    { label: '商品 360° 慢动作广告', prompt: 'Slow-motion cinematic 360-degree camera orbit around a luxury wireless headphone floating over shimmering liquid metal, dramatic rim lighting, commercial film' },
    { label: '治愈系海边日落航拍', prompt: 'Sweeping aerial drone shot gliding smoothly over golden-hour turquoise ocean waves crashing onto a black sand beach, warm cinematic sunlight' },
    { label: '咖啡拿铁拉花微距', prompt: 'Macro close-up slow motion video of silky steamed milk pouring into rich espresso creating delicate latte art, warm cafe sunlight steam rising' },
  ],
  text: [
    { label: '小红书爆款种草笔记', prompt: '帮我写一篇轻奢香薰蜡烛的小红书爆款种草笔记，带吸睛标题、正文卖点和热门标签' },
    { label: '短视频 15s 分镜脚本', prompt: '为一款便携咖啡机设计 15 秒高转化短视频分镜脚本（镜头/画面/旁白/节奏）' },
    { label: '专业英文生图提示词', prompt: '把「极简东方茶室里的手工紫砂壶，午后斜阳烟雾缭绕」扩写成顶级英文商业摄影提示词' },
  ],
  auto: [
    { label: '文案 + 配图一步到位', prompt: '帮我写一段轻奢磨砂精华液的卖点文案，并直接生成一张 3:4 商业主图' },
    { label: '生图再自动转视频', prompt: '生成一张赛博朋克机械猫的高清海报，再基于这张图生成一段 5 秒电影感视频' },
  ],
  workflow: [
    { label: '搭建电商主图流水线', prompt: '帮我搭建一条电商主图+视觉质检自动化工作流' },
  ],
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result || ''))
    reader.onerror = () => reject(new Error('读取图片失败'))
    reader.readAsDataURL(file)
  })
}

/**
 * Clean, zero-clutter 2-column Creative Studio (default workspace).
 *
 * Left (390px): Dedicated Modality Tabs (Image / Video / Text / Smart Agent),
 *   exact model & parameter selectors, clean conversation stream, and ONE unified composer.
 * Right (flex-1): Spacious High-Res Creations Stage with live rendering progress,
 *   1-click Edit / Remove BG / 4K Upscale / Image-to-Video, and Cinema Lightbox.
 */
export function CreativeStudioView() {
  const messages = useAgentStore((s) => s.messages)
  const status = useAgentStore((s) => s.status)
  const modeHint = useAgentStore((s) => s.modeHint)
  const setModeHint = useAgentStore((s) => s.setModeHint)
  const controlMode = useAgentStore((s) => s.controlMode)
  const setControlMode = useAgentStore((s) => s.setControlMode)
  const preferences = useAgentStore((s) => s.preferences)
  const setPreferences = useAgentStore((s) => s.setPreferences)
  const draftPrompt = useAgentStore((s) => s.draftPrompt)
  const setDraftPrompt = useAgentStore((s) => s.setDraftPrompt)
  const activeReference = useAgentStore((s) => s.activeReference)
  const setActiveReference = useAgentStore((s) => s.setActiveReference)
  const sendMessage = useAgentStore((s) => s.sendMessage)
  const runQuickTool = useAgentStore((s) => s.runQuickTool)
  const stop = useAgentStore((s) => s.stop)
  const clearThread = useAgentStore((s) => s.clearThread)

  const rustModels = useNodeCatalogStore((s) => s.rustModels)
  const nodes = useWorkflowStore((s) => s.nodes)
  const byType = useNodeCatalogStore((s) => s.byType)
  const openLightbox = useLightboxStore((s) => s.open)

  const [stageFilter, setStageFilter] = useState<'all' | 'image' | 'video' | 'text'>('all')
  const [dragOver, setDragOver] = useState(false)
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)

  const isStreaming = status === 'streaming'

  useEffect(() => {
    const el = scrollRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [messages])

  const imageModels = useMemo(() => rustModels.filter((m) => m.modality === 'image'), [rustModels])
  const videoModels = useMemo(() => rustModels.filter((m) => m.modality === 'video'), [rustModels])
  const textModels = useMemo(() => rustModels.filter((m) => m.modality === 'text' || m.modality === 'vision'), [rustModels])

  // Detect any currently running tool call so the Right Stage shows a live rendering card!
  const activeJob = useMemo(() => {
    if (!isStreaming) return null
    for (let i = messages.length - 1; i >= 0; i--) {
      for (let j = messages[i].parts.length - 1; j >= 0; j--) {
        const p = messages[i].parts[j]
        if (p.type === 'tool_call' && p.status === 'running') {
          return p
        }
      }
    }
    return null
  }, [isStreaming, messages])

  // Aggregate all generated images, videos, and texts cleanly for the Right Stage
  const stageItems = useMemo<StageItem[]>(() => {
    const out: StageItem[] = []
    const seen = new Set<string>()

    // 1. From live session tool outputs (newest first)
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i]
      for (let j = m.parts.length - 1; j >= 0; j--) {
        const p = m.parts[j]
        if (p.type === 'tool_call' && p.status === 'success' && p.result) {
          const r = p.result
          if (r.kind === 'image') {
            const urls: string[] = Array.isArray(r.images) && r.images.length > 0
              ? r.images
              : (typeof r.url === 'string' ? [r.url] : [])
            urls.forEach((u, idx) => {
              if (!u || seen.has(`img:${u}`)) return
              seen.add(`img:${u}`)
              out.push({
                id: `${p.toolCallId}_${idx}`,
                kind: 'image',
                nodeKey: r.node_key,
                title: r.mode_label || p.title || 'AI 图像',
                url: u,
                sourceUrl: typeof r.source_url === 'string' ? r.source_url : undefined,
                prompt: r.prompt,
                model: r.model,
                aspectRatio: r.aspect_ratio,
                resolution: r.resolution,
              })
            })
          } else if (r.kind === 'video' && typeof r.url === 'string') {
            if (!seen.has(`vid:${r.url}`)) {
              seen.add(`vid:${r.url}`)
              out.push({
                id: p.toolCallId,
                kind: 'video',
                nodeKey: r.node_key,
                title: p.title || 'AI 视频',
                url: r.url,
                prompt: r.prompt,
                model: r.model,
                aspectRatio: r.aspect_ratio,
                resolution: r.resolution,
              })
            }
          } else if (r.kind === 'text' && typeof r.text === 'string') {
            const key = `txt:${p.toolCallId}`
            if (!seen.has(key)) {
              seen.add(key)
              out.push({
                id: p.toolCallId,
                kind: 'text',
                nodeKey: r.node_key,
                title: r.title || p.title || 'AI 文案',
                text: r.text,
                model: r.model,
              })
            }
          }
        }
      }
    }

    // 2. Also include persisted/canvas node outputs
    for (let i = nodes.length - 1; i >= 0; i--) {
      const n = nodes[i]
      const res = n.result
      if (!res) continue
      const label = byType[n.type]?.label ?? n.type
      if (res.imageUrl && !seen.has(`img:${res.imageUrl}`)) {
        seen.add(`img:${res.imageUrl}`)
        out.push({
          id: `node_img_${n.node_key}`,
          kind: 'image',
          nodeKey: n.node_key,
          title: label,
          url: res.imageUrl,
          prompt: n.config_json?.prompt,
          model: n.config_json?.model,
        })
      } else if (res.videoUrl && !seen.has(`vid:${res.videoUrl}`)) {
        seen.add(`vid:${res.videoUrl}`)
        out.push({
          id: `node_vid_${n.node_key}`,
          kind: 'video',
          nodeKey: n.node_key,
          title: label,
          url: res.videoUrl,
          prompt: n.config_json?.prompt,
          model: n.config_json?.model,
        })
      } else if (res.text && !seen.has(`txt_node:${n.node_key}`) && !out.some((x) => x.nodeKey === n.node_key)) {
        seen.add(`txt_node:${n.node_key}`)
        out.push({
          id: `node_txt_${n.node_key}`,
          kind: 'text',
          nodeKey: n.node_key,
          title: label,
          text: res.text,
          model: n.config_json?.model,
        })
      }
    }

    return out
  }, [messages, nodes, byType])

  const filteredItems = stageFilter === 'all' ? stageItems : stageItems.filter((it) => it.kind === stageFilter)
  const counts = useMemo(() => ({
    all: stageItems.length,
    image: stageItems.filter((i) => i.kind === 'image').length,
    video: stageItems.filter((i) => i.kind === 'video').length,
    text: stageItems.filter((i) => i.kind === 'text').length,
  }), [stageItems])

  async function attachFile(file: File | undefined) {
    if (!file || !file.type.startsWith('image/')) return
    try {
      const url = await readFileAsDataUrl(file)
      setActiveReference({ id: nanoid(6), kind: 'image', name: file.name || '参考图.png', url })
    } catch {
      toast.error('读取图片失败')
    }
  }

  function onPaste(e: ClipboardEvent<HTMLTextAreaElement>) {
    const item = Array.from(e.clipboardData?.items ?? []).find((it) => it.kind === 'file' && it.type.startsWith('image/'))
    if (item) {
      e.preventDefault()
      void attachFile(item.getAsFile() ?? undefined)
    }
  }

  function onDrop(e: DragEvent<HTMLDivElement>) {
    e.preventDefault()
    setDragOver(false)
    void attachFile(e.dataTransfer?.files?.[0])
  }

  async function onSubmit(promptOverride?: string) {
    if (isStreaming) return
    const text = (promptOverride ?? draftPrompt).trim()
    if (!text && !activeReference) return
    const atts: AgentAttachment[] = activeReference ? [activeReference] : []
    if (!promptOverride) setDraftPrompt('')
    await sendMessage(text || '请优化并处理这张图片', { attachments: atts, modeHint })
  }

  function loadImageForEdit(item: StageItem, targetMode: 'image' | 'video') {
    if (!item.url) return
    setActiveReference({
      id: nanoid(6),
      kind: 'image',
      name: item.title || '参考图',
      url: item.url,
    })
    setModeHint(targetMode)
    if (targetMode === 'image') {
      setDraftPrompt('将背景替换为极简暖光大理石，增强产品高光质感')
    } else {
      setDraftPrompt('电影感缓慢推进运镜，光影柔和流动，商业广告大片质感')
    }
    inputRef.current?.focus()
    toast.success(targetMode === 'image' ? '已设为参考图，输入改图指令即可生成' : '已设为视频首帧，点击「生成视频」即可渲染')
  }

  const submitLabel = modeHint === 'image'
    ? (activeReference ? '生成 / 改图' : '生成图片')
    : modeHint === 'video'
      ? (activeReference ? '图生视频' : '生成视频')
      : modeHint === 'text'
        ? '生成文案'
        : '发送'

  const activeTabInfo = STUDIO_TABS.find((t) => t.key === modeHint) ?? STUDIO_TABS[0]

  return (
    <div className="flex h-full w-full overflow-hidden bg-editor-bg">
      {/* LEFT COLUMN: Clean Dedicated Creation Console (390px) */}
      <section
        onDragOver={(e) => { e.preventDefault(); setDragOver(true) }}
        onDragLeave={() => setDragOver(false)}
        onDrop={onDrop}
        className={cn(
          'flex h-full w-full shrink-0 flex-col border-r border-card-border/80 bg-editor-surface/95 sm:w-[400px]',
          dragOver && 'ring-2 ring-inset ring-[#f5ff8f]',
        )}
      >
        {/* 1. Crystal-Clear 4-Mode Tab Selector */}
        <div className="shrink-0 border-b border-card-border/70 p-3">
          <div className="grid grid-cols-4 gap-1 rounded-xl bg-editor-bg p-1">
            {STUDIO_TABS.map((tab) => {
              const active = modeHint === tab.key
              return (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => setModeHint(tab.key)}
                  className={cn(
                    'flex flex-col items-center justify-center gap-1 rounded-lg py-2 text-[11px] font-medium transition-all',
                    active
                      ? 'bg-editor-surface-2 text-editor-text shadow-xs ring-1 ring-white/10'
                      : 'text-editor-muted hover:text-editor-text',
                  )}
                >
                  <tab.icon className={cn('size-4', active ? tab.accent : 'opacity-70')} />
                  <span>{tab.label}</span>
                </button>
              )
            })}
          </div>

          {/* 2. Contextual Real Model & Output Parameter Controls */}
          <div className="mt-2.5 space-y-2">
            {modeHint === 'image' && (
              <>
                <select
                  value={preferences.imageModel}
                  onChange={(e) => setPreferences({ imageModel: e.target.value })}
                  className="h-8 w-full rounded-lg border border-card-border bg-editor-bg px-2.5 font-mono text-[11px] text-editor-text"
                >
                  <option value="image/default">默认图像模型 (image/default)</option>
                  {imageModels.map((m) => (
                    <option key={m.code || m.id} value={m.code || m.id}>
                      {m.display_name}{m.estimated_usd > 0 ? ` · ≈ ${formatCost(m.estimated_usd)}` : ''}
                    </option>
                  ))}
                </select>
                <div className="grid grid-cols-3 gap-1.5">
                  <RatioPicker label="比例" showLabel className="h-7 gap-1 px-2 text-[11px]"
                    value={preferences.aspectRatio} options={['1:1', '3:4', '4:3', '9:16', '16:9']}
                    onChange={aspectRatio => setPreferences({ aspectRatio })} />
                  <select
                    value={preferences.resolution}
                    onChange={(e) => setPreferences({ resolution: e.target.value })}
                    className="h-7 rounded-lg border border-card-border bg-editor-bg px-2 text-[11px] text-editor-text"
                  >
                    {['1K', '2K', '4K'].map((r) => <option key={r} value={r}>画质 {r}</option>)}
                  </select>
                  <select
                    value={preferences.count}
                    onChange={(e) => setPreferences({ count: Number(e.target.value) })}
                    className="h-7 rounded-lg border border-card-border bg-editor-bg px-2 text-[11px] text-editor-text"
                  >
                    {[1, 2, 4].map((n) => <option key={n} value={n}>{n} 张</option>)}
                  </select>
                </div>
              </>
            )}

            {modeHint === 'video' && (
              <>
                <select
                  value={preferences.videoModel}
                  onChange={(e) => setPreferences({ videoModel: e.target.value })}
                  className="h-8 w-full rounded-lg border border-card-border bg-editor-bg px-2.5 font-mono text-[11px] text-editor-text"
                >
                  <option value="video/default">默认视频模型 (video/default)</option>
                  {videoModels.map((m) => (
                    <option key={m.code || m.id} value={m.code || m.id}>
                      {m.display_name}{m.estimated_usd > 0 ? ` · ≈ ${formatCost(m.estimated_usd)}` : ''}
                    </option>
                  ))}
                </select>
                <div className="grid grid-cols-3 gap-1.5">
                  <RatioPicker label="比例" showLabel className="h-7 gap-1 px-2 text-[11px]"
                    value={preferences.aspectRatio} options={['16:9', '9:16', '1:1']}
                    onChange={aspectRatio => setPreferences({ aspectRatio })} />
                  <select
                    value={preferences.duration}
                    onChange={(e) => setPreferences({ duration: Number(e.target.value) })}
                    className="h-7 rounded-lg border border-card-border bg-editor-bg px-2 text-[11px] text-editor-text"
                  >
                    {[5, 8, 10].map((d) => <option key={d} value={d}>时长 {d}s</option>)}
                  </select>
                  <button
                    type="button"
                    onClick={() => setPreferences({ generateAudio: !preferences.generateAudio })}
                    className={cn(
                      'h-7 rounded-lg border px-2 text-[11px] transition-colors',
                      preferences.generateAudio
                        ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
                        : 'border-card-border bg-editor-bg text-editor-muted',
                    )}
                  >
                    {preferences.generateAudio ? '含音频 ✓' : '无音频'}
                  </button>
                </div>
              </>
            )}

            {modeHint === 'text' && (
              <select
                value={preferences.textModel}
                onChange={(e) => setPreferences({ textModel: e.target.value })}
                className="h-8 w-full rounded-lg border border-card-border bg-editor-bg px-2.5 font-mono text-[11px] text-editor-text"
              >
                <option value="auto">智能文本模型 (auto)</option>
                {textModels.map((m) => (
                  <option key={m.code || m.id} value={m.code || m.id}>
                    {m.display_name}
                  </option>
                ))}
              </select>
            )}

            {modeHint === 'auto' && (
              <div className="flex items-center justify-between gap-2 rounded-lg border border-card-border/70 bg-editor-bg px-2.5 py-1.5 text-[11px]">
                <span className="text-editor-muted">多步自动规划并调用生图 / 改图 / 视频工具</span>
                <button
                  type="button"
                  onClick={() => setControlMode(controlMode === 'auto' ? 'confirm' : 'auto')}
                  className={cn(
                    'inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-0.5 font-medium',
                    controlMode === 'confirm'
                      ? 'bg-amber-500/15 text-amber-300'
                      : 'bg-emerald-500/15 text-emerald-300',
                  )}
                >
                  {controlMode === 'confirm' ? <ShieldCheck className="size-3" /> : <Zap className="size-3" />}
                  {controlMode === 'confirm' ? '确认后执行' : '全自动'}
                </button>
              </div>
            )}
          </div>
        </div>

        {/* 3. Clean Stream / History Feed */}
        <div ref={scrollRef} className="min-h-0 flex-1 space-y-3.5 overflow-y-auto px-3.5 py-3.5">
          {messages.length === 0 ? (
            <div className="space-y-3 pt-1">
              <div className="text-[11px] font-medium text-editor-muted">
                点击快速填入示例（{activeTabInfo.label}）
              </div>
              <div className="space-y-2">
                {(QUICK_PROMPTS[modeHint] ?? QUICK_PROMPTS.image).map((ex) => (
                  <button
                    key={ex.label}
                    type="button"
                    onClick={() => void onSubmit(ex.prompt)}
                    className="group block w-full rounded-xl border border-card-border/80 bg-editor-bg/70 p-3 text-left transition-all hover:border-[#f5ff8f]/50 hover:bg-editor-bg"
                  >
                    <div className="text-xs font-medium text-editor-text group-hover:text-[#f5ff8f]">{ex.label}</div>
                    <p className="mt-1 line-clamp-2 text-[11px] leading-relaxed text-editor-muted">{ex.prompt}</p>
                  </button>
                ))}
              </div>
            </div>
          ) : (
            messages.map((msg, idx) => {
              const isLast = msg.role === 'assistant' && idx === messages.length - 1
              if (msg.role === 'user') {
                return (
                  <div key={msg.id} className="flex flex-col items-end gap-1.5">
                    {msg.attachments && msg.attachments.length > 0 && (
                      <div className="flex gap-1.5">
                        {msg.attachments.map((att) => (
                          <img key={att.id} src={imageSrc(att.url, 128)} alt="" className="size-14 rounded-lg border border-card-border object-cover" />
                        ))}
                      </div>
                    )}
                    {msg.text && (
                      <div className="max-w-[90%] rounded-2xl rounded-tr-sm bg-editor-surface-2 px-3 py-2 text-xs leading-relaxed text-editor-text whitespace-pre-wrap">
                        {msg.text}
                      </div>
                    )}
                  </div>
                )
              }
              return (
                <div key={msg.id} className="space-y-1.5">
                  {msg.parts.length === 0 && isLast && isStreaming ? (
                    <div className="flex items-center gap-2.5 overflow-visible rounded-xl border border-card-border/60 bg-editor-bg px-3 py-2 text-xs text-editor-muted">
                      <ArtodayBot size={26} state="working" />
                      <span>正在调用引擎思考并规划…</span>
                    </div>
                  ) : (
                    <AgentMessageParts
                      messageId={msg.id}
                      parts={msg.parts}
                      streaming={isLast && isStreaming}
                    />
                  )}
                </div>
              )
            })
          )}
        </div>

        {/* 4. THE ONE AND ONLY Unified Prompt Composer */}
        <div className="shrink-0 border-t border-card-border/80 bg-editor-surface p-3">
          {/* Attached Reference / First-Frame Image Chip */}
          {activeReference && (
            <div className="mb-2 flex items-center gap-2 rounded-xl border border-sky-500/35 bg-sky-500/10 p-1.5 pr-2.5">
              <img src={imageSrc(activeReference.url, 128)} alt="" className="size-10 rounded-lg object-cover" />
              <div className="min-w-0 flex-1">
                <div className="truncate text-[11px] font-medium text-editor-text">
                  {modeHint === 'video' ? '已选视频首帧图' : '已选参考 / 待编辑图'}
                </div>
                <div className="truncate text-[10px] text-editor-muted">{activeReference.name}</div>
              </div>
              <button
                type="button"
                onClick={() => setActiveReference(null)}
                className="rounded-md p-1 text-editor-muted hover:bg-white/10 hover:text-red-300"
                title="移除参考图"
              >
                <X className="size-3.5" />
              </button>
            </div>
          )}

          <div className="rounded-xl border border-card-border bg-editor-bg focus-within:border-[#f5ff8f]/70">
            <DraftTextarea
              ref={inputRef}
              value={draftPrompt}
              onCommit={setDraftPrompt}
              onPaste={onPaste}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault()
                  void onSubmit()
                }
              }}
              rows={3}
              placeholder={
                modeHint === 'image'
                  ? (activeReference ? '描述要怎么修改这张图（换背景/改光影/加元素）…' : '描述你想生成的画面（主体、风格、光影、镜头）…')
                  : modeHint === 'video'
                    ? (activeReference ? '描述基于首帧图的镜头运镜与动态效果…' : '描述视频画面、镜头运动与氛围…')
                    : modeHint === 'text'
                      ? '输入你想写的文案、脚本、卖点或提示词需求…'
                      : '说一句话，自动规划并调用文字、图片、视频工具…'
              }
              className="w-full resize-none bg-transparent px-3 pt-2.5 text-xs leading-relaxed text-editor-text placeholder:text-editor-muted/70 focus:outline-hidden"
            />

            <div className="flex items-center justify-between px-2 pb-2 pt-1">
              <div className="flex items-center gap-1">
                <input
                  ref={fileRef}
                  type="file"
                  accept="image/*"
                  className="hidden"
                  onChange={(e) => {
                    void attachFile(e.target.files?.[0])
                    e.target.value = ''
                  }}
                />
                <button
                  type="button"
                  onClick={() => fileRef.current?.click()}
                  className="inline-flex h-7 items-center gap-1 rounded-lg px-2 text-[11px] text-editor-muted hover:bg-white/8 hover:text-editor-text"
                  title="上传参考图或视频首帧（也支持直接粘贴/拖拽）"
                >
                  <Paperclip className="size-3.5" />
                  <span>{modeHint === 'video' ? '首帧图' : '参考图'}</span>
                </button>
                {messages.length > 0 && (
                  <button
                    type="button"
                    onClick={clearThread}
                    className="flex size-7 items-center justify-center rounded-lg text-editor-muted hover:bg-white/8 hover:text-red-300"
                    title="清空对话"
                  >
                    <Trash2 className="size-3.5" />
                  </button>
                )}
              </div>

              {isStreaming ? (
                <button
                  type="button"
                  onClick={stop}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-red-500 px-3 text-xs font-medium text-white hover:bg-red-600"
                >
                  <Square className="size-3" /> 停止
                </button>
              ) : (
                <button
                  type="button"
                  disabled={!draftPrompt.trim() && !activeReference}
                  onClick={() => void onSubmit()}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[#f5ff8f] px-3.5 text-xs font-semibold text-black transition-opacity hover:bg-[#e8f377] disabled:opacity-40"
                >
                  <ArrowUp className="size-3.5" />
                  <span>{submitLabel}</span>
                </button>
              )}
            </div>
          </div>
        </div>
      </section>

      {/* RIGHT COLUMN: Spacious High-Res Creations Stage */}
      <section className="studio-mesh-bg hidden min-w-0 flex-1 flex-col sm:flex">
        <header className="flex h-12 shrink-0 items-center justify-between gap-3 border-b border-card-border/60 px-6">
          <div className="flex items-center gap-1.5">
            {(
              [
                { k: 'all', label: `全部 (${counts.all})` },
                { k: 'image', label: `图像 (${counts.image})` },
                { k: 'video', label: `视频 (${counts.video})` },
                { k: 'text', label: `文案 (${counts.text})` },
              ] as const
            ).map((f) => (
              <button
                key={f.k}
                type="button"
                onClick={() => setStageFilter(f.k)}
                className={cn(
                  'rounded-full px-3 py-1 text-xs font-medium transition-colors',
                  stageFilter === f.k
                    ? 'bg-editor-text text-editor-bg'
                    : 'text-editor-muted hover:bg-white/6 hover:text-editor-text',
                )}
              >
                {f.label}
              </button>
            ))}
          </div>
          <span className="hidden text-[11px] text-editor-muted lg:inline">
            所有生成作品已自动同步至「工作流画布」
          </span>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto p-6">
          {filteredItems.length === 0 && !activeJob ? (
            <div className="flex h-full flex-col items-center justify-center text-center">
              <div className="mb-4 flex size-14 items-center justify-center rounded-2xl border border-card-border bg-editor-surface/90 text-[#f5ff8f] shadow-xl">
                <Wand2 className="size-6" />
              </div>
              <h2 className="text-lg font-semibold text-editor-text">准备就绪，开始创作</h2>
              <p className="mt-1.5 max-w-md text-xs leading-relaxed text-editor-muted">
                在左侧选择「生图 / 改图」「视频生成」或「文案创作」，输入描述直接出片。生成的图片支持 1 键去背、4K 放大、局部改图和转成 5 秒商业短视频。
              </p>
              <div className="mt-6 grid w-full max-w-xl grid-cols-3 gap-3">
                <QuickLaunchCard
                  icon={ImageIcon}
                  accent="text-pink-400"
                  title="生成商业大片"
                  desc="Nano Banana / Flux / Seedream"
                  onClick={() => {
                    setModeHint('image')
                    void sendMessage(QUICK_PROMPTS.image[0].prompt, { modeHint: 'image' })
                  }}
                />
                <QuickLaunchCard
                  icon={Film}
                  accent="text-amber-400"
                  title="生成商业短视频"
                  desc="Kling 2.6 / Veo 3 / Sora"
                  onClick={() => {
                    setModeHint('video')
                    void sendMessage(QUICK_PROMPTS.video[0].prompt, { modeHint: 'video' })
                  }}
                />
                <QuickLaunchCard
                  icon={FileText}
                  accent="text-sky-400"
                  title="写爆款种草文案"
                  desc="DeepSeek / Claude / GPT"
                  onClick={() => {
                    setModeHint('text')
                    void sendMessage(QUICK_PROMPTS.text[0].prompt, { modeHint: 'text' })
                  }}
                />
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-5 lg:grid-cols-2 2xl:grid-cols-3">
              {/* Live Rendering Card when an Image/Video job is actively running */}
              {activeJob && (
                <div className="flex aspect-4/3 flex-col items-center justify-center rounded-2xl border border-[#f5ff8f]/40 bg-editor-surface/85 p-6 text-center shadow-xl">
                  <Loader2 className="mb-3 size-8 animate-spin text-[#f5ff8f]" />
                  <div className="text-sm font-semibold text-editor-text">{activeJob.title}</div>
                  <p className="mt-1 text-xs text-editor-muted">{publicStatusText(activeJob.progressText) || '正在请求模型…'}</p>
                  <div className="mt-4 h-1.5 w-48 overflow-hidden rounded-full bg-white/10">
                    <div
                      className="h-full rounded-full bg-[#f5ff8f] transition-all duration-300"
                      style={{ width: `${Math.max(15, Math.min(95, activeJob.percent ?? 35))}%` }}
                    />
                  </div>
                </div>
              )}

              {filteredItems.map((item) => (
                <article
                  key={item.id}
                  className="studio-card-hover group flex flex-col overflow-hidden rounded-2xl border border-card-border/80 bg-editor-surface/90"
                >
                  {item.kind === 'image' && item.url && (
                    <>
                      <div
                        onClick={() =>
                          openLightbox({
                            kind: 'image',
                            url: item.url!,
                            sourceUrl: item.sourceUrl,
                            nodeKey: item.nodeKey,
                            title: item.title,
                            prompt: item.prompt,
                            model: item.model,
                            aspectRatio: item.aspectRatio,
                            resolution: item.resolution,
                          })
                        }
                        className="relative aspect-4/3 w-full cursor-pointer overflow-hidden bg-[#0e0e14]"
                      >
                        <img
                          src={imageSrc(item.url, 480)}
                          alt={item.title}
                          className="size-full object-contain transition-transform duration-500 group-hover:scale-[1.03]"
                        />
                        <span className="pointer-events-none absolute right-3 top-3 inline-flex items-center gap-1 rounded-full bg-black/75 px-2.5 py-1 text-[10.5px] font-medium text-white opacity-0 backdrop-blur-sm transition-opacity group-hover:opacity-100">
                          <Expand className="size-3" /> {item.sourceUrl ? '原图对比 / 全屏' : '全屏预览'}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5 border-t border-card-border/60 p-3">
                        <StagePill icon={PaintBucket} label="改图" highlight onClick={() => loadImageForEdit(item, 'image')} />
                        <StagePill icon={Scissors} label="去背" onClick={() => void runQuickTool('edit_image', { mode: 'remove_bg', image_url: item.url, source_node_key: item.nodeKey }, '✂️ 一键去背抠图')} />
                        <StagePill icon={Maximize2} label="4K放大" onClick={() => void runQuickTool('edit_image', { mode: 'upscale', image_url: item.url, resolution: '4K', source_node_key: item.nodeKey }, '🔍 4K 超清放大')} />
                        <StagePill icon={Film} label="转视频" highlight onClick={() => loadImageForEdit(item, 'video')} />
                        <StagePill icon={Eye} label="质检" onClick={() => void runQuickTool('analyze_image', { image_url: item.url, task: 'qa_audit', source_node_key: item.nodeKey }, '🧐 AI 视觉质检')} />
                        <a
                          href={item.url}
                          download
                          className="ml-auto inline-flex items-center gap-1 rounded-lg bg-white/6 px-2 py-1 text-[11px] text-editor-muted hover:bg-white/12 hover:text-editor-text"
                          title="下载原图"
                        >
                          <Download className="size-3" />
                        </a>
                      </div>
                    </>
                  )}

                  {item.kind === 'video' && item.url && (
                    <>
                      <div className="relative aspect-video w-full bg-black">
                        <video src={item.url} controls playsInline loop className="size-full object-contain" />
                      </div>
                      <div className="flex items-center justify-between gap-2 border-t border-card-border/60 px-3.5 py-2.5">
                        <div className="flex min-w-0 items-center gap-2">
                          <Film className="size-3.5 shrink-0 text-amber-400" />
                          <span className="truncate text-xs font-medium text-editor-text">{item.title}</span>
                          {item.model && <span className="rounded bg-white/6 px-1.5 py-0.5 font-mono text-[10px] text-editor-muted">{publicModelText(item.model)}</span>}
                        </div>
                        <div className="flex shrink-0 items-center gap-1.5">
                          <StagePill
                            icon={Expand}
                            label="全屏"
                            onClick={() => openLightbox({ kind: 'video', url: item.url!, nodeKey: item.nodeKey, title: item.title, prompt: item.prompt, model: item.model })}
                          />
                          <a
                            href={item.url}
                            download
                            className="inline-flex items-center gap-1 rounded-lg bg-white/6 px-2 py-1 text-[11px] text-editor-muted hover:text-editor-text"
                          >
                            <Download className="size-3" /> 下载
                          </a>
                        </div>
                      </div>
                    </>
                  )}

                  {item.kind === 'text' && item.text && (
                    <>
                      <div className="max-h-60 flex-1 overflow-y-auto p-4 text-xs leading-relaxed text-editor-text whitespace-pre-wrap">
                        {item.text}
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5 border-t border-card-border/60 p-3">
                        <StagePill
                          icon={copiedId === item.id ? Check : Copy}
                          label={copiedId === item.id ? '已复制' : '复制'}
                          onClick={() => {
                            navigator.clipboard.writeText(item.text!)
                            setCopiedId(item.id)
                            toast.success('已复制到剪贴板')
                            setTimeout(() => setCopiedId(null), 1500)
                          }}
                        />
                        <StagePill
                          icon={ImageIcon}
                          label="送去生图"
                          highlight
                          onClick={() => {
                            setModeHint('image')
                            setDraftPrompt(item.text!)
                            inputRef.current?.focus()
                          }}
                        />
                        <StagePill
                          icon={Film}
                          label="送去做视频"
                          onClick={() => {
                            setModeHint('video')
                            setDraftPrompt(item.text!)
                            inputRef.current?.focus()
                          }}
                        />
                      </div>
                    </>
                  )}
                </article>
              ))}
            </div>
          )}
        </div>
      </section>
    </div>
  )
}

function QuickLaunchCard({
  icon: Icon,
  accent,
  title,
  desc,
  onClick,
}: {
  icon: any
  accent: string
  title: string
  desc: string
  onClick: () => void
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="studio-card-hover flex flex-col items-start rounded-2xl border border-card-border/80 bg-editor-surface/85 p-4 text-left hover:border-[#f5ff8f]/50"
    >
      <Icon className={cn('mb-2.5 size-5', accent)} />
      <div className="text-xs font-semibold text-editor-text">{title}</div>
      <div className="mt-1 text-[10.5px] text-editor-muted">{desc}</div>
    </button>
  )
}

function StagePill({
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
        'inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-medium transition-colors',
        highlight
          ? 'bg-[#f5ff8f]/15 text-[#f5ff8f] hover:bg-[#f5ff8f]/25'
          : 'bg-white/6 text-editor-text hover:bg-white/12',
      )}
    >
      <Icon className="size-3" />
      <span>{label}</span>
    </button>
  )
}
