import { publicStatusText } from '@/lib/brand'
import { RatioPicker } from '@/components/ui/RatioPicker'
import { publicModelText } from '@/lib/models'
import { imageSrc } from '@/lib/imageUrl'
import { useState } from 'react'
import {
  Brain, Check, CheckCircle2, ChevronDown, ChevronRight, Copy, Download,
  Eye, Film, Image as ImageIcon, Loader2, Maximize2, PaintBucket, Play,
  Scissors, Sparkles, Target, Wand2, Workflow, X,
} from 'lucide-react'
import { toast } from '@/lib/toast'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { useAgentStore, type AgentMessagePart } from '@/stores/agent'
import { useWorkflowStore } from '@/stores/workflow'
import { useWorkflowSelectionStore } from '@/stores/workflowSelection'
import { useLightboxStore } from '@/stores/lightbox'
import { cn } from '@/lib/utils'

/**
 * Generative UI renderers for AG-UI 1.0 + Vercel AI SDK message parts:
 *  - ReasoningBlock (collapsible thinking trace)
 *  - TextPart (streaming rich prose)
 *  - ToolCallPart (interactive multimodal text/image/video/workflow cards with 1-click magic edits)
 *  - ConfirmationPart (Human-in-the-Loop parameter editor & approval)
 */
export function AgentMessageParts({
  messageId,
  parts,
  streaming,
}: {
  messageId: string
  parts: AgentMessagePart[]
  streaming: boolean
}) {
  return (
    <div className="space-y-2.5">
      {parts.map((part, idx) => {
        if (part.type === 'reasoning') {
          return <ReasoningBlock key={`${part.id}-${idx}`} part={part} />
        }
        if (part.type === 'text') {
          return <TextPart key={`${part.id}-${idx}`} part={part} streaming={streaming && !part.done} />
        }
        if (part.type === 'tool_call') {
          return <ToolCallCard key={`${part.toolCallId}-${idx}`} part={part} />
        }
        if (part.type === 'confirmation') {
          return <ConfirmationCard key={`${part.toolCallId}-${idx}`} msgId={messageId} part={part} />
        }
        return null
      })}
    </div>
  )
}

function ReasoningBlock({ part }: { part: Extract<AgentMessagePart, { type: 'reasoning' }> }) {
  const [open, setOpen] = useState(!part.done)
  const elapsed = part.finishedAt ? ((part.finishedAt - part.startedAt) / 1000).toFixed(1) : null

  return (
    <div className="rounded-lg border border-sky-500/20 bg-sky-500/6 text-[11px]">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="flex w-full items-center gap-1.5 px-2.5 py-1.5 text-left text-sky-300/90 hover:text-sky-200"
      >
        {part.done ? (
          <Brain className="size-3.5 shrink-0 text-sky-400" />
        ) : (
          <Loader2 className="size-3.5 shrink-0 animate-spin text-sky-400" />
        )}
        <span className="font-medium">
          {part.done ? `已完成思考${elapsed ? ` (${elapsed}s)` : ''}` : '深度规划思考中…'}
        </span>
        <span className="ml-auto text-sky-300/60">
          {open ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
        </span>
      </button>
      {open && part.text && (
        <div className="border-t border-sky-500/15 px-2.5 py-2 leading-relaxed text-editor-muted whitespace-pre-wrap">
          {part.text}
        </div>
      )}
    </div>
  )
}

function TextPart({
  part,
  streaming,
}: {
  part: Extract<AgentMessagePart, { type: 'text' }>
  streaming: boolean
}) {
  if (!part.text && !streaming) return null
  return (
    <div className="text-[12.5px] leading-relaxed text-editor-text whitespace-pre-wrap wrap-break-word">
      {part.text}
      {streaming && (
        <span className="ml-0.5 inline-block h-3.5 w-1.5 animate-pulse bg-[#f5ff8f] align-middle" />
      )}
    </div>
  )
}

function ToolCallCard({ part }: { part: Extract<AgentMessagePart, { type: 'tool_call' }> }) {
  const runQuickTool = useAgentStore((s) => s.runQuickTool)
  const setDraftPrompt = useAgentStore((s) => s.setDraftPrompt)
  const selectNode = useWorkflowSelectionStore((s) => s.select)
  const runWorkflow = useWorkflowStore((s) => s.runWorkflow)
  const openLightbox = useLightboxStore((s) => s.open)
  const [copied, setCopied] = useState(false)
  const [editOpen, setEditOpen] = useState(false)
  const [editInstr, setEditInstr] = useState('')

  const res = part.result ?? {}
  const kind = String(res.kind || '')
  const nodeKey = typeof res.node_key === 'string' ? res.node_key : ''

  function copyText(txt: string) {
    navigator.clipboard.writeText(txt).then(() => {
      setCopied(true)
      toast.success('已复制到剪贴板')
      setTimeout(() => setCopied(false), 1500)
    })
  }

  return (
    <div
      className={cn(
        'overflow-hidden rounded-xl border bg-[#191920] transition-all',
        part.status === 'running'
          ? 'border-sky-500/40 shadow-[0_0_0_1px_rgba(14,165,233,0.18)]'
          : part.status === 'error'
            ? 'border-red-500/40'
            : 'border-[#33333d]',
      )}
    >
      {/* Header */}
      <div className="flex items-center gap-2 border-b border-[#2b2b34] px-3 py-2">
        {part.status === 'running' ? (
          <Loader2 className="size-3.5 shrink-0 animate-spin text-[#f5ff8f]" />
        ) : part.status === 'error' ? (
          <X className="size-3.5 shrink-0 text-red-400" />
        ) : (
          <CheckCircle2 className="size-3.5 shrink-0 text-emerald-400" />
        )}
        <span className="truncate text-xs font-medium text-editor-text">{part.title}</span>
        {typeof res.model === 'string' && res.model && (
          <span className="ml-auto truncate rounded bg-white/5 px-1.5 py-0.5 font-mono text-[10px] text-editor-muted">
            {publicModelText(res.model)}
          </span>
        )}
      </div>

      {/* Running Progress Bar */}
      {part.status === 'running' && (
        <div className="space-y-1.5 px-3 py-2.5">
          <div className="flex items-center justify-between text-[11px] text-editor-muted">
            <span className="truncate">{publicStatusText(part.progressText) || '正在执行…'}</span>
            {part.percent != null && <span className="font-mono">{part.percent}%</span>}
          </div>
          <div className="h-1.5 overflow-hidden rounded-full bg-white/8">
            <div
              className="h-full rounded-full bg-linear-to-r from-sky-500 via-pink-500 to-[#f5ff8f] transition-all duration-300"
              style={{ width: `${Math.max(12, Math.min(98, part.percent ?? 25))}%` }}
            />
          </div>
        </div>
      )}

      {/* Error */}
      {part.status === 'error' && (
        <div className="px-3 py-2.5 text-xs text-red-300">
          {part.error || '工具执行失败'}
        </div>
      )}

      {/* Success: TEXT Result Card */}
      {part.status === 'success' && kind === 'text' && typeof res.text === 'string' && (
        <div className="space-y-2.5 p-3">
          <div className="max-h-56 overflow-y-auto rounded-lg border border-[#2a2a33] bg-[#141419] p-2.5 text-xs leading-relaxed text-editor-text whitespace-pre-wrap">
            {res.text}
          </div>
          <div className="flex flex-wrap gap-1.5">
            <ActionPill icon={copied ? Check : Copy} label={copied ? '已复制' : '复制'} onClick={() => copyText(res.text)} />
            <ActionPill
              icon={Wand2}
              label="润色精简"
              onClick={() => runQuickTool('generate_text', { instruction: '精简并增强吸引力与高级质感', style: 'rewrite', source_text: res.text }, '✨ 润色精简上方文案')}
            />
            <ActionPill
              icon={ImageIcon}
              label="一键转生图"
              highlight
              onClick={() => runQuickTool('generate_image', { prompt: res.text, source_node_key: nodeKey }, '🎨 根据文案直接生成商业配图')}
            />
            {nodeKey && (
              <ActionPill icon={Target} label="定位画布" onClick={() => selectNode(nodeKey)} />
            )}
          </div>
        </div>
      )}

      {/* Success: IMAGE Result Card with 1-Click Magic Edit Strip */}
      {part.status === 'success' && kind === 'image' && typeof res.url === 'string' && (
        <div className="space-y-2.5 p-2.5">
          <div className="grid grid-cols-1 gap-2">
            {(Array.isArray(res.images) && res.images.length > 0 ? res.images : [res.url]).map((imgUrl: string, i: number) => (
              <button
                key={`${imgUrl}-${i}`}
                type="button"
                onClick={() =>
                  openLightbox({
                    kind: 'image',
                    url: imgUrl,
                    sourceUrl: typeof res.source_url === 'string' ? res.source_url : undefined,
                    nodeKey,
                    title: res.mode_label || part.title,
                    prompt: typeof res.prompt === 'string' ? res.prompt : undefined,
                    model: typeof res.model === 'string' ? res.model : undefined,
                    aspectRatio: typeof res.aspect_ratio === 'string' ? res.aspect_ratio : undefined,
                    resolution: typeof res.resolution === 'string' ? res.resolution : undefined,
                  })
                }
                className="group relative block w-full overflow-hidden rounded-lg border border-[#2c2c35] bg-[#111116] text-left"
              >
                <img
                  src={imageSrc(imgUrl, 800)}
                  alt="AI generated"
                  className="max-h-72 w-full object-contain transition-transform duration-300 group-hover:scale-[1.02]"
                />
                <span className="pointer-events-none absolute bottom-2 right-2 rounded-full bg-black/75 px-2.5 py-0.5 text-[10px] font-medium text-white/95 opacity-0 backdrop-blur-sm transition-opacity group-hover:opacity-100">
                  {res.source_url ? '原图对比 / 全屏' : '点击全屏预览'}
                </span>
              </button>
            ))}
          </div>

          {/* 1-Click Foolproof Image Editing Pills */}
          <div className="flex flex-wrap gap-1.5">
            <ActionPill
              icon={PaintBucket}
              label="局部改图"
              highlight
              onClick={() => setEditOpen((v) => !v)}
            />
            <ActionPill
              icon={Scissors}
              label="去背抠图"
              onClick={() => runQuickTool('edit_image', { mode: 'remove_bg', image_url: res.url, source_node_key: nodeKey }, '✂️ 一键智能去背抠图')}
            />
            <ActionPill
              icon={Maximize2}
              label="4K放大"
              onClick={() => runQuickTool('edit_image', { mode: 'upscale', image_url: res.url, resolution: '4K', source_node_key: nodeKey }, '🔍 一键 4K 高清放大')}
            />
            <ActionPill
              icon={Film}
              label="转5s视频"
              highlight
              onClick={() => runQuickTool('generate_video', { image_url: res.url, prompt: 'Smooth cinematic camera motion, soft realistic lighting, commercial product showcase', duration: 5, source_node_key: nodeKey }, '🎬 将此图生成 5 秒商业短视频')}
            />
            <ActionPill
              icon={Eye}
              label="视觉质检"
              onClick={() => runQuickTool('analyze_image', { image_url: res.url, task: 'qa_audit', source_node_key: nodeKey }, '🧐 对生成图进行商业视觉质检')}
            />
            {nodeKey && (
              <ActionPill icon={Target} label="画布节点" onClick={() => selectNode(nodeKey)} />
            )}
            <a
              href={res.url}
              download
              className="inline-flex items-center gap-1 rounded-md border border-[#34343e] bg-[#22222a] px-2 py-1 text-[11px] text-editor-muted hover:border-white/25 hover:text-editor-text"
            >
              <Download className="size-3" /> 下载
            </a>
          </div>

          {/* Inline 1-line Quick Edit Prompt Box */}
          {editOpen && (
            <div className="flex gap-1.5 rounded-lg border border-sky-500/30 bg-[#14141a] p-1.5">
              <Input
                value={editInstr}
                onChange={(e) => setEditInstr(e.target.value)}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || e.keyCode === 229) return
                  if (e.key === 'Enter' && editInstr.trim()) {
                    runQuickTool('edit_image', { mode: 'edit', image_url: res.url, instruction: editInstr.trim(), source_node_key: nodeKey }, `🖌️ 改图：${editInstr.trim()}`)
                    setEditInstr('')
                    setEditOpen(false)
                  }
                }}
                placeholder="输入改图指令，如：换成极简雪山晨光背景…"
                className="h-7 border-0 bg-transparent text-xs focus-visible:ring-0"
              />
              <Button
                size="sm"
                className="h-7 shrink-0 px-2.5 text-[11px]"
                disabled={!editInstr.trim()}
                onClick={() => {
                  runQuickTool('edit_image', { mode: 'edit', image_url: res.url, instruction: editInstr.trim(), source_node_key: nodeKey }, `🖌️ 改图：${editInstr.trim()}`)
                  setEditInstr('')
                  setEditOpen(false)
                }}
              >
                改图
              </Button>
            </div>
          )}
        </div>
      )}

      {/* Success: VIDEO Result Card */}
      {part.status === 'success' && kind === 'video' && typeof res.url === 'string' && (
        <div className="space-y-2.5 p-2.5">
          <video
            src={res.url}
            controls
            playsInline
            loop
            className="max-h-64 w-full rounded-lg border border-[#2c2c35] bg-black"
          />
          <div className="flex flex-wrap gap-1.5">
            <ActionPill
              icon={Sparkles}
              label="换运镜重生成"
              onClick={() => setDraftPrompt(`基于节点 @${nodeKey} 重新生成视频，改成慢动作环绕特写运镜`)}
            />
            {nodeKey && (
              <ActionPill icon={Target} label="定位画布" onClick={() => selectNode(nodeKey)} />
            )}
            <a
              href={res.url}
              download
              className="inline-flex items-center gap-1 rounded-md border border-[#34343e] bg-[#22222a] px-2 py-1 text-[11px] text-editor-muted hover:border-white/25 hover:text-editor-text"
            >
              <Download className="size-3" /> 下载 MP4
            </a>
          </div>
        </div>
      )}

      {/* Success: WORKFLOW Built Card */}
      {part.status === 'success' && kind === 'workflow' && (
        <div className="space-y-2.5 p-3">
          <div className="flex items-center gap-2 text-xs text-editor-text">
            <Workflow className="size-4 text-[#f5ff8f]" />
            <span className="font-medium">{String(res.title || '多节点工作流')}</span>
            <span className="ml-auto text-[11px] text-editor-muted">
              {Number(res.node_count ?? 0)} 节点 · {Number(res.edge_count ?? 0)} 连线
            </span>
          </div>
          {Array.isArray(res.nodes) && (
            <div className="flex flex-wrap items-center gap-1 text-[10px]">
              {res.nodes.map((n: any, idx: number) => (
                <span key={n.node_key ?? idx} className="inline-flex items-center gap-1">
                  <span className="rounded bg-white/8 px-1.5 py-0.5 font-mono text-editor-text">
                    {n.type}
                  </span>
                  {idx < res.nodes.length - 1 && <span className="text-editor-muted">→</span>}
                </span>
              ))}
            </div>
          )}
          <Button
            size="sm"
            className="h-8 w-full bg-[#f5ff8f] text-xs font-semibold text-black hover:bg-[#e8f377]"
            onClick={() => runWorkflow().catch((e) => toast.error(e?.message || '运行失败'))}
          >
            <Play className="mr-1.5 size-3.5" /> 一键运行整条工作流
          </Button>
        </div>
      )}
    </div>
  )
}

function ConfirmationCard({
  msgId,
  part,
}: {
  msgId: string
  part: Extract<AgentMessagePart, { type: 'confirmation' }>
}) {
  const approve = useAgentStore((s) => s.approveConfirmation)
  const reject = useAgentStore((s) => s.rejectConfirmation)
  const [args, setArgs] = useState<Record<string, any>>(part.args ?? {})

  const promptKey = 'prompt' in args ? 'prompt' : 'instruction' in args ? 'instruction' : null

  return (
    <div className="rounded-xl border border-amber-500/35 bg-amber-500/6 p-3 space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-amber-300">
          <Wand2 className="size-3.5" />
          <span>待确认执行：{part.title}</span>
        </div>
        {part.decision !== 'pending' && (
          <span className={cn(
            'rounded-full px-2 py-0.5 text-[10px] font-medium',
            part.decision === 'approved' ? 'bg-emerald-500/20 text-emerald-300' : 'bg-white/10 text-editor-muted',
          )}>
            {part.decision === 'approved' ? '已批准执行' : '已跳过'}
          </span>
        )}
      </div>
      <p className="text-[11px] text-editor-muted">{part.description}</p>

      {part.decision === 'pending' && (
        <div className="space-y-2">
          {promptKey && (
            <Textarea
              value={String(args[promptKey] ?? '')}
              onChange={(e) => setArgs({ ...args, [promptKey]: e.target.value })}
              rows={3}
              className="bg-[#14141a] text-xs"
            />
          )}
          <div className="grid grid-cols-2 gap-2">
            {'aspect_ratio' in args && (
              <RatioPicker label="比例" showLabel className="h-8 px-2 text-xs"
                value={String(args.aspect_ratio || '1:1')} options={['1:1', '3:4', '4:3', '9:16', '16:9']}
                onChange={aspect_ratio => setArgs({ ...args, aspect_ratio })} />
            )}
            {'resolution' in args && (
              <select
                value={String(args.resolution || '2K')}
                onChange={(e) => setArgs({ ...args, resolution: e.target.value })}
                className="h-8 rounded-md border border-card-border bg-[#14141a] px-2 text-xs text-editor-text"
              >
                {['1K', '2K', '4K', '480p', '720p', '1080p'].map((r) => (
                  <option key={r} value={r}>清晰度 {r}</option>
                ))}
              </select>
            )}
            {'duration' in args && (
              <Input
                type="number"
                min={4}
                max={12}
                value={Number(args.duration || 5)}
                onChange={(e) => setArgs({ ...args, duration: Number(e.target.value) })}
                className="h-8 bg-[#14141a] text-xs"
              />
            )}
          </div>
          <div className="flex justify-end gap-2 pt-1">
            <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => reject(msgId, part.toolCallId)}>
              跳过
            </Button>
            <Button
              size="sm"
              className="h-7 bg-[#f5ff8f] text-xs font-semibold text-black hover:bg-[#e8f377]"
              onClick={() => approve(msgId, part.toolCallId, args)}
            >
              确认执行
            </Button>
          </div>
        </div>
      )}
    </div>
  )
}

function ActionPill({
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
        'inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] transition-colors',
        highlight
          ? 'border-[#f5ff8f]/40 bg-[#f5ff8f]/12 text-[#f5ff8f] hover:bg-[#f5ff8f]/20'
          : 'border-[#34343e] bg-[#22222a] text-editor-text hover:border-white/25 hover:bg-[#2a2a34]',
      )}
    >
      <Icon className="size-3" />
      <span>{label}</span>
    </button>
  )
}
