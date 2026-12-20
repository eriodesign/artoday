import { turnActivity } from '@/lib/turnProgress'
import { RatioPicker } from '@/components/ui/RatioPicker'
import { imageCaps, VIDEO_ASPECTS } from '@/lib/modelCaps'
import { imageSrc } from '@/lib/imageUrl'
import { locateResults } from '@/lib/resultLocation'
import { RecoverResults } from './RecoverResults'
import { memo, useEffect, useState } from 'react'
import { estimateTool } from '@/lib/cost'
import { formatCredits } from '@/components/CreditsButton'
import { Chip } from '@/components/ui/chip'
import { Pixels, RunBars, TraceList, type StepState } from '@/components/ui/status'
import { useStudioUi } from '@/stores/studioUi'
import {
  AlertCircle, BookOpen, ChevronDown, Film, Image as ImageIcon, Play, RotateCcw, ScanSearch, Sparkles, Type, Wand2,
} from 'lucide-react'
import { sameItems, useBoardValue } from '@/stores/board'
import { useEngineStore } from '@/stores/engine'
import { useStudioStore, type PlanStep, type StudioMessage, type StudioPart } from '@/stores/studio'
import { useAuthStore } from '@/stores/auth'
import { useT } from '@/stores/locale'
import { findModel, modelDisplay, formatCost } from '@/lib/models'
import { cn } from '@/lib/utils'
import { GenerationFailure } from './GenerationFailure'
import { publicStatusText } from '@/lib/brand'
import { OP_BY_TOOL } from '@/lib/opNodes'
import { RichText } from './RichText'
import { ModelPicker } from './ModelPicker'
import { focusOnBoard } from './shell/focus'
import type { BoardElement } from '@/types/board'

const TOOL_ICONS: Record<string, any> = {
  generate_image: ImageIcon,
  edit_image: Wand2,
  reference_transfer: Wand2,
  transform_image: Wand2,
  generate_video: Film,
  generate_text: Type,
  analyze_image: ScanSearch,
  enhance_prompt: Sparkles,
}

type ToolPart = Extract<StudioPart, { type: 'tool' }>

// Chat history subscribes to the board. Index labels once per board version so
// each message can select just the elements it shows.
const labelIndex = new WeakMap<BoardElement[], Map<string, BoardElement>>()
function byLabel(elements: BoardElement[], label: string) {
  let index = labelIndex.get(elements)
  if (!index) {
    index = new Map()
    for (const el of elements) if (el.label && !index.has(el.label)) index.set(el.label, el)
    labelIndex.set(elements, index)
  }
  return index.get(label)
}

type Located = ReturnType<typeof locateResults>
const sameLocations = (a: Located, b: Located) =>
  sameItems(a.live, b.live) && sameItems(a.missing, b.missing) && sameItems(a.removed, b.removed)

const ROLE_TEXT: Record<string, string> = { first_frame: '首帧', last_frame: '尾帧', mark: '标注', style: '风格', character: '人物', product: '商品', scene: '场景' }

const SKILL_REASON_LABEL: Record<string, string> = {
  selected: '已选用',
  slash: '/指令调用',
  always: '始终生效',
  auto_matched: '自动匹配',
  dynamic: '智能体按需加载',
}

function SkillChips({ msg, align = 'left' }: { msg: StudioMessage; align?: 'left' | 'right' }) {
  const list = msg.skills ?? []
  if (!list.length) return null
  return (
    <div className={cn('flex flex-wrap gap-1', align === 'right' && 'ml-[19px] justify-end')}>
      {list.map((sk) => {
        const reason = sk.reason ? SKILL_REASON_LABEL[sk.reason] : ''
        return (
          <Chip
            key={`${sk.id || sk.slug}`}
            tone="panel"
            className="max-w-full whitespace-normal text-[10px]"
            title={`Skill：${sk.name} (/${sk.slug}) · ${sk.scope === 'system' ? '平台系统' : '我的账户'}${reason ? ` · ${reason}` : ''}`}
          >
            <BookOpen className="text-mark" />
            <span>{sk.name}</span>
            {sk.reason === 'dynamic' && <span className="text-mark">· 按需</span>}
          </Chip>
        )
      })}
    </div>
  )
}

function RefChips({ msg }: { msg: StudioMessage }) {
  const extra = (msg.refs ?? []).filter((r) => !(msg.text ?? '').includes(`@${r.label}`))
  if (!extra.length) return null
  return (
    <div className="ml-[19px] flex flex-wrap justify-end gap-1">
      {extra.map((r) => (
        <button
          key={r.id}
          type="button"
          onClick={() => focusOnBoard([r.id])}
          className="inline-flex max-w-full items-center gap-1.5 rounded-sm border border-line bg-panel py-0.5 pl-0.5 pr-1.5 text-[11px] font-[620] text-mute hover:text-editor-text"
        >
          {r.thumb ? <img src={imageSrc(r.thumb, 128)} alt="" className="size-[18px] rounded-[2px] object-cover" /> : <Type className="ml-0.5 size-3" />}
          @{r.label}
          {r.role && <span className="text-mark">{ROLE_TEXT[r.role] ?? ''}</span>}
        </button>
      ))}
    </div>
  )
}

/** Show numbered image mentions in user messages as chips with thumbnails. */
function TokenText({ text }: { text: string }) {
  const parts: Array<string | { label: string }> = []
  let last = 0
  for (const m of text.matchAll(/@((?:图|视频|文本)\d+)/g)) {
    const idx = m.index ?? 0
    if (idx > last) parts.push(text.slice(last, idx))
    parts.push({ label: m[1] })
    last = idx + m[0].length
  }
  if (last < text.length) parts.push(text.slice(last))
  const labels = parts.flatMap((p) => typeof p === 'string' ? [] : [p.label])
  // Only the referenced elements matter. A progress event elsewhere must not re-render old messages.
  const found = useBoardValue((s) => labels.map((label) => byLabel(s.elements, label)), sameItems)
  let ref = 0
  return (
    <>
      {parts.map((p, i) => {
        if (typeof p === 'string') return <span key={i}>{p}</span>
        const el = found[ref++]
        const thumb = el?.kind === 'image' ? el.url : el?.kind === 'video' ? el.posterUrl : undefined
        return (
          <button key={i} type="button" onClick={() => el && focusOnBoard([el.id])} className="ref-chip">
            {thumb ? <img src={imageSrc(thumb, 128)} alt="" /> : <span className="ref-chip-icon">{p.label.slice(0, 1)}</span>}
            {p.label}
          </button>
        )
      })}
    </>
  )
}

function toolState(p: ToolPart): StepState {
  return p.status === 'success' ? 'ready' : p.status === 'running' ? 'working' : 'error'
}

function planState(s: PlanStep): StepState {
  return s.status === 'done' ? 'ready' : s.status === 'running' ? 'working' : s.status === 'pending' ? 'queued' : 'error'
}

/** Refresh the stopwatch every 100 ms while running. */
function useElapsed(since: number, live: boolean) {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    if (!live) return
    const t = window.setInterval(() => {
      if (!document.hidden) setNow(Date.now())
    }, 250)
    return () => window.clearInterval(t)
  }, [live])
  return Math.max(0, (now - since) / 1000)
}

/**
 * Activity card with the current action, timer, description and per-step progress. Collapse to completed
 * steps and actual cost when finished.
 */
function SkillRecovery({ id }: { id: string }) {
  const applicable = useStudioStore(s => {
    const user = s.messages[s.messages.findIndex(m => m.id === id) - 1]
    return user?.role === 'user' && user.skills?.some(sk => sk.reason === 'selected')
  })
  const busy = useStudioStore(s => s.streaming || s.runningTools > 0)
  if (!applicable) return null
  return <div className="mt-2.5 grid gap-1.5 border-t border-line pt-2.5">
    <p className="text-xs leading-5 text-mute">重试只运行失败节点。重新规划会使用原技能和参考素材，消耗规划积分，生成前需确认。</p>
    <button type="button" data-replan-skill disabled={busy} onClick={() => void useStudioStore.getState().replanSkill(id)}
      className="inline-flex w-fit items-center gap-1.5 rounded-lg border border-line bg-sheet px-3 py-2 text-xs font-medium hover:border-mark disabled:opacity-50">
      <Sparkles size={14} className="text-mark" />按原技能重新规划
    </button>
  </div>
}

function ActivityCard({ msg, live }: { msg: StudioMessage; live: boolean }) {
  const tools = msg.parts.filter((p): p is ToolPart => p.type === 'tool')
  const activity = turnActivity(msg)
  const awaiting = msg.parts.some(p => p.type === 'confirm' && p.decision === 'pending')
  const done = tools.filter((t) => t.status === 'success')
  const failed = tools.filter((t) => t.status === 'error')
  const states: StepState[] = msg.plan?.steps.length ? msg.plan.steps.map(planState) : tools.map(toolState)
  const elapsed = useElapsed(msg.createdAt, live)
  const charged = tools.reduce((n, p) => n + (Number(p.result?.credits?.charged) || 0), 0)
  const costUsd = tools.reduce((n, p) => n + (typeof p.result?.cost_usd === 'number' ? p.result.cost_usd : 0), 0)

  const title = live || awaiting
    ? activity.title + (activity.percent ? ' ' + activity.percent + '%' : '')
    : failed.length && !done.length ? '运行没有完成' : done.length ? `已完成 ${done.length} 步` : '已结束'
  const line = live || awaiting ? activity.detail
    : failed.length ? `${failed.length} 步失败，请查看下方原因。`
      : done.length ? `${done.slice(-3).map((t) => t.title).join('、')}${done.length > 3 ? ' 等' : ''}已完成。` : ''
  const meta = live ? `${elapsed.toFixed(1)}s` : charged ? `${formatCredits(charged)} 积分` : costUsd ? formatCost(costUsd) : ''

  return (
    <div className="rounded-lg border border-line bg-recess px-[11px] py-2.5">
      <div className="flex items-center justify-between gap-[9px]">
        <div className="flex min-w-0 items-center gap-[9px]">
          <Pixels live={live} />
          <strong className="min-w-0 text-[13px] font-bold" aria-live="polite">{title}</strong>
        </div>
        {meta && <span className="mono shrink-0 text-mark">{meta}</span>}
      </div>
      {line && <p className="mt-1.5 text-xs text-mute">{line}</p>}
      {states.length > 0 && <RunBars states={states} className="mt-[9px]" />}
      {!live && !awaiting && msg.mode === 'agent' && failed.length > 0 && done.length === 0 && <SkillRecovery id={msg.id} />}
    </div>
  )
}

/** Group identical tools and show their invocation counts. */
function ToolChips({ tools }: { tools: ToolPart[] }) {
  const groups = new Map<string, { title: string; n: number; icon: any }>()
  for (const t of tools) {
    const key = t.toolName
    const g = groups.get(key)
    if (g) g.n += 1
    else groups.set(key, { title: t.title.replace(/\s*×\d+$/, ''), n: 1, icon: TOOL_ICONS[t.toolName] ?? OP_BY_TOOL[t.toolName]?.icon ?? Sparkles })
  }
  if (!groups.size) return null
  return (
    <div className="flex flex-wrap gap-1">
      {[...groups.values()].map((g) => (
        <Chip key={g.title} className="max-w-full whitespace-normal text-[10px]"><g.icon />{g.title}{g.n > 1 ? ` ×${g.n}` : ''}</Chip>
      ))}
    </div>
  )
}

function TransferDetails({ result }: { result: Record<string, any> }) {
  const [open, setOpen] = useState(false)
  const models = useEngineStore((s) => s.models)
  const label = (code: string, fallback?: string) => {
    const m = findModel(models, code)
    return modelDisplay(m, fallback || code)
  }
  const cands: any[] = Array.isArray(result.candidates) ? result.candidates : []
  const best = cands[0]
  const summary = result.analysis?.summary_zh as string | undefined
  return (
    <div className="mt-2 space-y-2 rounded-md bg-panel p-2 text-[11px]">
      <div className="flex items-start gap-2">
        {result.reference_crop_url && (
          <img src={imageSrc(result.reference_crop_url, 128)} alt="" className="size-12 shrink-0 rounded-sm object-cover" title="自动裁出的参考区域" />
        )}
        <div className="min-w-0 flex-1 leading-relaxed">
          {summary && <div>{summary}</div>}
          <div className="mt-0.5 text-mute">
            {result.batch > 1 ? `批量 ${result.batch} 张目标 · 共用一次分析` : `${cands.length} 张候选 · ${result.rounds ?? 1} 轮`}{result.qa ? ' · 已质检' : ''}
            {best?.scored && <> · 最佳 <span className="font-mono text-editor-text">{Number(best.overall).toFixed(1)}</span></>}
          </div>
        </div>
      </div>
      {cands.some((c) => c.scored) && (
        <>
          <button type="button" onClick={() => setOpen((v) => !v)} className="flex items-center gap-1 text-mute hover:text-editor-text">
            <ChevronDown className={cn('size-3 transition-transform', open && 'rotate-180')} /> 逐张评分
          </button>
          {open && (
            <div className="space-y-1">
              {cands.map((c, i) => (
                <div key={i} className="rounded-sm bg-sheet px-2 py-1.5">
                  <div className="flex items-center gap-2">
                    <span className="font-mono">{c.scored ? Number(c.overall).toFixed(1) : '—'}</span>
                    <span className="min-w-0 text-mute">{label(c.model, c.model_label)}{c.round > 1 ? ` · 第 ${c.round} 轮` : ''}</span>
                    {i === 0 && c.scored && <Chip tone="live" className="ml-auto px-1 py-0 text-[10px]">最佳</Chip>}
                  </div>
                  {c.scored && (
                    <div className="mt-0.5 text-[10px] text-mute">
                      还原度 {Number(c.attribute_fidelity).toFixed(1)} · 主体保持 {Number(c.identity_preservation).toFixed(1)} · 真实感 {Number(c.realism).toFixed(1)}
                    </div>
                  )}
                  {Array.isArray(c.issues) && c.issues.length > 0 && (
                    <div className="mt-0.5 text-[10px] text-mute">问题：{c.issues.join('；')}</div>
                  )}
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  )
}

function RetryPlanning({ part, msgId }: { part: ToolPart; msgId: string }) {
  const models = useEngineStore((s) => s.models)
  const retry = useStudioStore((s) => s.retry)
  const [code, setCode] = useState('')
  const [sent, setSent] = useState(false)
  const price = estimateTool(part.toolName, { ...part.args, text_model: code }, 1)
  const failedCode = part.error?.match(/文本模型 ([^）]+)）/)?.[1] || part.args.text_model
  const options = models.filter((m) => m.modality === 'text' && m.code !== failedCode && m.id !== failedCode)
  const replacement = findModel(options, code)
  const previous = findModel(models.filter((m) => m.modality === 'text'), failedCode)
  const delta = price.usd - estimateTool(part.toolName, { ...part.args, text_model: failedCode }, 1).usd
  return <div className="mt-2 grid min-w-0 gap-2 text-xs">
    <span>本次仅更换规划模型。重试会重新规划并生成关键帧，保留已有作品和视频设置。</span>
    {!options.length && <span>暂无其他文本模型，请检查模型设置。</span>}
    <select aria-label="分镜文本模型"  className="w-full min-w-0 rounded border border-line bg-sheet p-1" value={code} onChange={(e) => setCode(e.target.value)}>
      <option value="">选择文本模型</option>
      {options.map((m) => <option key={m.code} value={m.code}>{modelDisplay(m)}</option>)}
    </select>
    {replacement && <span>{previous?.price && replacement.price ? '预计差额 ' + (delta < 0 ? '−' : '+') + formatCost(Math.abs(delta)) : '原模型报价不可用，无法比较差额'}</span>}
    <button type="button" className="justify-self-start underline disabled:opacity-50"  disabled={!replacement || sent} onClick={async () => { setSent(true); try { await retry(msgId, part.id, code) } finally { setSent(false) } }}>
      {sent ? '正在重试…' : '确认重试' + (replacement ? ' · 预计 ' + formatCost(price.usd) : '')}
    </button>
    {code && !sent && <button className="justify-self-start underline" onClick={() => setCode('')}>取消替换</button>}
  </div>
}

/** Show the title, model, cost and preview for a tool result. Details live in Properties. */
function ToolCard({ msgId, part, compact }: { msgId: string; part: ToolPart; compact?: boolean }) {
  const models = useEngineStore((s) => s.models)
  const locations = useBoardValue((s) => locateResults(part, s.elements), sameLocations)
  const retry = useStudioStore((s) => s.retry)
  const Icon = TOOL_ICONS[part.toolName] ?? OP_BY_TOOL[part.toolName]?.icon ?? Sparkles
  const free = !!OP_BY_TOOL[part.toolName]?.free
  const modelCode = (part.result?.model as string) || (part.args.model as string)
  const model = findModel(models, modelCode)
  const { live, missing } = locations
  const charged = Number(part.result?.credits?.charged) || 0
  const cost = typeof part.result?.cost_usd === 'number' && part.result.cost_usd > 0
    ? (charged ? `${formatCredits(charged)} 积分` : formatCost(part.result.cost_usd)) : null
  const textResult = part.status === 'success' && part.result?.kind === 'text' && part.result?.op === 'enhance' ? String(part.result.text ?? '') : ''
  const more = live.length > 6 ? live.length - 6 : 0
  const line = part.status === 'running' ? publicStatusText(part.statusText) || '处理中…'
    : part.status === 'error' ? <GenerationFailure message={part.error} code={part.errorCode} />
    : typeof part.result?.summary === 'string' && part.result.summary ? publicStatusText(part.result.summary)
    : live.length > 1 ? `${live.length} 个结果` : ''

  return (
    <div className={cn('rounded-lg border bg-sheet p-2.5', part.status === 'error' ? 'border-hot/40' : 'border-line')}>
      <div className="flex items-start gap-2.5">
        <span className={cn('grid size-6 shrink-0 place-items-center rounded-sm [&_svg]:size-3.5', part.status === 'error' ? 'bg-hot/10 text-hot' : free ? 'border border-line bg-panel text-editor-text' : 'bg-onyx text-lime')}>
          {part.status === 'error' ? <AlertCircle /> : <Icon />}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline gap-x-1.5 text-xs font-[650]">
            <span>{part.title}</span>
            {model && <span className="text-[11px] font-normal text-mute">· {modelDisplay(model)}</span>}
          </div>
          {line && <div className={cn('mt-0.5 whitespace-pre-wrap text-[11px] leading-relaxed [overflow-wrap:anywhere]', part.status === 'error' ? 'text-hot' : 'text-mute')}>{line}</div>}
        </div>
        {(cost || (free && part.status === 'success')) && (
          <span className="mono shrink-0 self-center text-mute">{cost ?? '免费'}</span>
        )}
      </div>

      {part.status === 'running' && (
        <div className="mt-2 h-[3px] overflow-hidden rounded-full bg-panel">
          <div className="g-flow h-full rounded-full transition-[width] duration-700" style={{ width: `${Math.max(5, part.progress)}%` }} />
        </div>
      )}

      {textResult && <div className="mt-2 whitespace-pre-wrap rounded-md bg-panel p-2 text-[11px] leading-relaxed">{textResult}</div>}
      {part.toolName === 'reference_transfer' && part.status === 'success' && part.result && !compact && <TransferDetails result={part.result} />}

      {live.length > 0 && (
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          {live.slice(0, 6).map((el) => (
            <button
              key={el.id}
              type="button"
              draggable
              onDragStart={(e) => e.dataTransfer.setData('application/x-creator-element', el.id)}
              onClick={() => focusOnBoard([el.id])}
              className="relative shrink-0 overflow-hidden rounded-[3px] bg-panel"
              title={`${el.label ?? ''}：点击在画布上选中，拖到输入框可引用`}
            >
              {el.kind === 'image' && <img src={imageSrc(el.url, 128)} alt="" className={cn('h-11 w-9 object-cover', el.meta?.transparent && 'studio-checker')} />}
              {el.kind === 'video' && (el.posterUrl ? <img src={imageSrc(el.posterUrl, 128)} alt="" className="h-11 w-9 object-cover" /> : <span className="flex h-11 w-9 items-center justify-center"><Film className="size-3.5 text-mute" /></span>)}
              {el.kind === 'text' && <span className="flex h-11 w-9 items-center justify-center text-[10px] text-mute">文本</span>}
              {el.kind === 'image' && el.meta?.qa && <span className="mono absolute inset-x-0 bottom-0 bg-black/55 text-center text-[9px] text-white">{el.meta.qa.overall.toFixed(1)}</span>}
            </button>
          ))}
          {more > 0 && <span className="mono text-mute">+{more}</span>}
          <span className="ml-auto flex shrink-0 items-center gap-3 text-[11px] font-[650]">
            <button type="button" onClick={() => focusOnBoard(live.map((e) => e.id))} className="text-editor-text underline decoration-line underline-offset-4 hover:decoration-editor-text">在画布上看</button>
            <button type="button" onClick={() => { focusOnBoard([live[live.length - 1].id]); useStudioUi.getState().setPanelTab('inspect') }} className="text-mute hover:text-editor-text">属性</button>
          </span>
        </div>
      )}

      {part.status === 'success' && missing.length > 0 && <RecoverResults part={part} locations={locations} />}
      {part.status === 'error' && (part.toolName === 'storyboard' && /弃用|下线|停用|deprecated|retired|discontinued/i.test(part.error ?? '') && !/关键帧|生图模型/.test(part.error ?? '') ?
        <RetryPlanning part={part} msgId={msgId} /> :
        <button type="button" onClick={() => retry(msgId, part.id)} className="mt-2 inline-flex items-center gap-1 rounded-sm px-1.5 py-1 text-[11px] font-[650] text-mute hover:bg-panel hover:text-editor-text">
          <RotateCcw className="size-3" /> 重试
        </button>
      )}
    </div>
  )
}

const SELECT = 'h-7 rounded-md border border-line bg-sheet px-2 text-xs'

/** Confirm or cancel a proposed action after reviewing its settings and estimated credit cost. */
function ConfirmCard({ msgId, part }: { msgId: string; part: Extract<StudioPart, { type: 'confirm' }> }) {
  const demo = useAuthStore(s => s.user?.demo_mode)
  const translate = useT()
  const approve = useStudioStore((s) => s.approve)
  const reject = useStudioStore((s) => s.reject)
  const models = useEngineStore((s) => s.models)
  const [args, setArgs] = useState<Record<string, any>>(part.args)
  const isVideo = part.toolName === 'generate_video'
  const promptKey = part.toolName === 'analyze_image' ? 'question' : 'prompt' in args ? 'prompt' : 'instruction'
  const pending = part.decision === 'pending'
  // Update the credit estimate when the model or image count changes.
  const refs = Array.isArray(args.targets) ? args.targets.length : 1
  const est = estimateTool(part.toolName, args, refs)
  const count = part.toolName === 'generate_image' ? Number(args.count ?? 1) : refs
  const model = findModel(models, String(args.model ?? ''))
  const spec = [
    model ? modelDisplay(model) : null,
    args.aspect_ratio ? String(args.aspect_ratio) : null,
    args.resolution ? String(args.resolution) : null,
    count > 1 ? `${count} 张` : null,
  ].filter(Boolean).join('、')

  if (!pending) {
    return (
      <div className="rounded-lg border border-line px-2.5 py-2">
        <div className="text-xs font-[650]">{part.decision === 'approved' ? '已确认' : '已取消'}：{part.title}</div>
        <div className="mt-0.5 line-clamp-2 text-[11px] text-mute">{String(args[promptKey] ?? part.description)}</div>
      </div>
    )
  }
  return (
    <div className="rounded-lg border border-mark bg-panel p-2.5">
      <strong className="block text-[13px] font-bold">运行{count > 1 ? ` ${count} 张` : ''}「{part.title}」？</strong>
      <p className="mb-2 mt-1 text-xs text-mute">
        {spec ? `${spec}。` : ''}{demo ? translate('演示模式 · 使用示例素材，不扣积分') : est.calls ? `预计 ${formatCost(est.usd)}，${est.calls} 次模型调用，按引擎标价预估。` : '本地处理，不耗积分。'}
      </p>
      <textarea
        value={String(args[promptKey] ?? '')}
        onChange={(e) => setArgs((a) => ({ ...a, [promptKey]: e.target.value }))}
        onKeyDown={(e) => e.stopPropagation()}
        rows={3}
        className="w-full resize-none rounded-md border border-line bg-sheet p-2 text-xs leading-relaxed focus:border-mark"
      />
      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
        {(part.toolName === 'generate_image' || part.toolName === 'edit_image' || isVideo) && (
          <ModelPicker
            modalities={[isVideo ? 'video' : 'image']}
            value={args.model ? [String(args.model)] : []}
            onChange={(c) => setArgs((a) => ({ ...a, model: c[0] ?? '' }))}
            side="bottom"
            className="h-7 border border-line bg-sheet"
          />
        )}
        {'aspect_ratio' in args || part.toolName === 'generate_image' ? (
          <RatioPicker label="画面比例" value={String(args.aspect_ratio ?? '1:1')} options={isVideo ? VIDEO_ASPECTS : imageCaps(model ?? models.find(m => m.modality === 'image' && m.isDefault)).aspects}
            onChange={v => setArgs(a => ({ ...a, aspect_ratio: v }))} className={SELECT} />
        ) : null}
        {part.toolName === 'generate_image' && (
          <select value={String(args.count ?? 1)} onChange={(e) => setArgs((a) => ({ ...a, count: Number(e.target.value) }))} className={SELECT}>
            {[1, 2, 3, 4].map((n) => <option key={n} value={n}>{n} 张</option>)}
          </select>
        )}
      </div>
      {part.continuation && <p className="mt-2 text-xs text-mute">确认后将根据结果继续规划，下一次工具调用会再次询问。15 分钟内有效。</p>}
      <div className="mt-2.5 flex flex-wrap items-center gap-[9px]">
        <button type="button" onClick={() => void approve(msgId, part.id, args)} className="inline-flex h-[35px] items-center gap-2 rounded-md border border-lime bg-lime px-[13px] text-xs font-[650] text-lime-ink hover:brightness-[0.97]">
          <Play className="size-[15px]" />确认运行<span className="mono font-normal opacity-75">{est.calls ? formatCost(est.usd) : '免费'}</span>
        </button>
        <button type="button" onClick={() => reject(msgId, part.id)} className="inline-flex h-[35px] items-center rounded-md border border-line bg-sheet px-[13px] text-xs font-[650] hover:border-mark/60">取消</button>
      </div>
    </div>
  )
}

/**
 * Group consecutive successful calls with the same tool and title. Combine thumbnails and costs. Keep
 * active and failed calls separate for tracking and retry.
 */
function mergeToolRuns(parts: StudioPart[]): StudioPart[] {
  const out: (StudioPart & { members?: ToolPart[] })[] = []
  let run: ToolPart[] = []
  const flush = () => {
    if (run.length === 1) out.push(run[0])
    else if (run.length > 1) {
      const first = run[0]
      const cost = run.reduce((n, p) => n + (typeof p.result?.cost_usd === 'number' ? p.result.cost_usd : 0), 0)
      const charged = run.reduce((n, p) => n + (Number(p.result?.credits?.charged) || 0), 0)
      out.push({
        ...first,
        members: run,
        id: `${first.id}+${run.length}`,
        title: `${first.title} ×${run.length}`,
        savedMedia: run.flatMap((p) => p.savedMedia ?? []),
        elementIds: run.flatMap((p) => p.elementIds),
        result: { ...first.result, summary: undefined, cost_usd: cost, credits: charged ? { charged } : undefined },
      })
    }
    run = []
  }
  for (const p of parts) {
    const mergeable = p.type === 'tool' && p.status === 'success'
    if (mergeable && run.length && (run[0].toolName !== p.toolName || run[0].title !== p.title)) flush()
    if (mergeable) run.push(p)
    else {
      flush()
      out.push(p)
    }
  }
  flush()
  return out
}

// Streaming replaces only the message being updated. Keep the rest of the history still.
export const ChatMessage = memo(function ChatMessage({ msg, live }: { msg: StudioMessage; live: boolean }) {
  if (msg.role === 'user' && (msg.kind === 'action' || msg.text?.startsWith('运行节点：'))) {
    // Wrap operation history and tool descriptions to the panel width.
    return (
      <div className="flex items-start gap-2 text-[11px] text-mute">
        <span className="mt-3 h-px w-3 shrink-0 bg-line" />
        <Wand2 className="mt-1.5 size-3 shrink-0" />
        <div className="min-w-0 flex-1 whitespace-pre-wrap leading-6" title={msg.text}><TokenText text={msg.text ?? ''} /></div>
      </div>
    )
  }
  if (msg.role === 'user') {
    return (
      <div className="grid min-w-0 grid-cols-1 gap-1.5">
        <SkillChips msg={msg} align="right" />
        <RefChips msg={msg} />
        {msg.text && (
          <p data-i18n-skip className="ml-[19px] whitespace-pre-wrap rounded-[7px_7px_1px_7px] border border-line bg-panel p-2.5 text-xs leading-[1.6] text-editor-text [overflow-wrap:anywhere]">
            <TokenText text={msg.text} />
          </p>
        )}
      </div>
    )
  }

  const tools = msg.parts.filter((p): p is ToolPart => p.type === 'tool')
  const showActivity = live || tools.length > 0 || !!msg.plan
  // Show active steps in the activity card and plan. Reserve result cards for thumbnails, costs and retries.
  const visible = mergeToolRuns(msg.parts.filter((p) => p.type !== 'status' && !(p.type === 'tool' && p.status === 'running' && showActivity)))
  const compact = visible.filter((p) => p.type === 'tool').length >= 3
  const empty = visible.length === 0 && !msg.plan && !showActivity
  return (
    <div className="grid min-w-0 grid-cols-1 gap-3">
      {showActivity && <ActivityCard msg={msg} live={live} />}
      {msg.skills && msg.skills.length > 0 && <SkillChips msg={msg} />}
      {msg.plan && msg.plan.steps.length > 0 && (
        <TraceList
          title={msg.plan.title || '执行计划'}
          steps={msg.plan.steps.map((s) => ({ key: s.id, label: s.title, state: planState(s) }))}
        />
      )}
      {visible.map((p) => {
        if (p.type === 'text') {
          return p.text.trim() ? <RichText key={p.id} text={p.text} className="space-y-1 text-[13px] leading-[1.6] text-editor-text" /> : null
        }
        if (p.type === 'tool') return <ToolCard key={p.id} msgId={msg.id} part={p} compact={compact} />
        if (p.type === 'confirm') return <ConfirmCard key={p.id} msgId={msg.id} part={p} />
        return null
      })}
      {tools.length > 0 && <ToolChips tools={tools} />}
      {empty && !live && <div className="text-xs text-mute">（没有输出）</div>}
    </div>
  )
})
