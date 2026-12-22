import { CurveEditor } from '@/components/market/CurveEditor'
import { CameraEditor } from '@/components/market/PanoramaEditor'
import { cameraFromArgs, cameraParams } from '@/lib/panorama'
import { curveArgs, curveKeys, curvePresets, curveX } from '@/lib/toneCurve'
import { storyOpticsLabel, storyOpticsNote, storyRoles } from '@/lib/storyFrames'
import { imageRoute } from '@/lib/mediaRouting'
import { posterReferenceLabel, purposesFor } from '@/lib/shotSpecs'
import { SkillPicker } from '@/components/skills/SkillPicker'
import { useSkillsStore } from '@/stores/skills'
import { effectiveLocked, frameOwnerMap } from '@/lib/layers'
import { NodeImageInput, NodeTalentInput } from './NodeImageInput'
import { ColorField } from '@/components/market/ColorField'
import { imageSrc } from '@/lib/imageUrl'
import { memo, useState, type ReactNode } from 'react'
import { PropertyChoice, PropertySwitch } from '@/components/ui/PropertyChoice'
import { DraftInput, DraftTextarea } from './DraftField'
import { PromptLibrary } from '@/components/PromptLibrary'
import { costLabel, estimateOpRun } from '@/lib/cost'
import { Handle, Position, type NodeProps } from '@xyflow/react'
import {
  ArrowLeftRight, BookOpen, Check, ChevronDown, ChevronsUpDown, Columns3, Copy, FastForward, FileText, Link2, Loader2, Maximize2, MoreHorizontal, Play, Plus, Trash2, X,
} from 'lucide-react'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { PORT_LABEL, portOutput, directorNotes, directorPreview } from '@/lib/opNodes'
import { sameItems, useBoardStore, useBoardValue } from '@/stores/board'
import { useEngineStore } from '@/stores/engine'
import { useStudioStore } from '@/stores/studio'
import { inferReferenceScope, referenceScope } from '@/lib/canvasReference'
import { opCardMinHeight } from '@/lib/boardLayout'
import { useStudioUi } from '@/stores/studioUi'
import {
  buildOpRuns, canvasImageReference, opSpecFor, nodeParamValue, patchNodeArgs, downstreamOpIds, isStale, opDependencies, needsRun, opKindTitle, opOutputs, opTitle, pickedOutput, promptKey, resolveInput, resolvedPortIds, unmetNeeds, upstreamOpIds,
  type OpSpec, type ParamSpec, type PortSpec,
} from '@/lib/opNodes'
import { StepStatus, type StepState } from '@/components/ui/status'
import { Chip } from '@/components/ui/chip'
import { studioActions } from '@/lib/studioActions'
import { findModel, formatCost, modelDisplay, type ModelOption } from '@/lib/models'
import { automaticImageSize, fitOption, imageCaps, imageSizeLabel, imageSizeOptions, videoCaps } from '@/lib/modelCaps'
import { cn } from '@/lib/utils'
import { segmentRange } from '@/lib/timeline'
import { openVideoStudio, shotSource, upstreamGraph } from '@/lib/videoGraph'
import { duplicateSelection } from '@/lib/boardClipboard'
import { Button } from '@/components/ui/button'
import { useT } from '@/stores/locale'
import { Film, Scissors, UnfoldHorizontal, FoldHorizontal } from 'lucide-react'
import { GenerationFailure } from '@/components/studio/GenerationFailure'
import { cleanError, publicStatusText } from '@/lib/brand'
import type { BoardElement, OpElement, OpInput } from '@/types/board'
import type { BoardNodeData } from './BoardNodes'
import { ModelPicker } from './ModelPicker'
import { TalentPicker } from '@/components/talents/TalentPicker'

type Props = NodeProps & { data: BoardNodeData }

function setArgs(op: OpElement, patch: Record<string, any>) {
  const board = useBoardStore.getState()
  const current = board.get(op.id)
  if (current?.kind === 'op') board.updateElement(op.id, { args: patchNodeArgs(current, patch) })
}

/** Merge delayed text updates with current canvas parameters so other edits survive. */
function setArgLatest(opId: string, key: string, v: string) {
  const cur = useBoardStore.getState().get(opId)
  if (cur?.kind === 'op') setArgs(cur, { [key]: v })
}

type GetEl = (id: string) => BoardElement | undefined

// Re-render only when an element the card reads changes (itself, its upstream chain, their inputs
// and outputs). Subscribing to the whole board re-rendered every visible card on each progress
// event anywhere on the canvas. Lookups share the store's lazy index across all nodes.
function useElementLookup(op: OpElement): GetEl {
  useBoardValue((s) => opDependencies(op, s.get), sameItems)
  return useBoardStore.getState().get
}

function Thumb({ el, className }: { el: BoardElement | undefined; className?: string }) {
  if (el?.kind === 'image') return <img src={imageSrc(el.url, 128, el.remoteUrl)} alt="" draggable={false} className={cn('rounded-xs object-cover', className)} />
  if (el?.kind === 'video') {
    // Use the first video frame when the cover is absent. Preload metadata without starting playback.
    return el.posterUrl
      ? <img src={imageSrc(el.posterUrl, 128)} alt="" draggable={false} className={cn('rounded-xs object-cover', className)} />
      : <video src={`${el.url}#t=0.1`} muted playsInline preload="metadata" className={cn('rounded-xs bg-onyx object-cover', className)} />
  }
  if (el?.kind === 'text') return <span className={cn('flex items-center justify-center rounded-xs bg-panel text-[9px] font-bold text-mute', className)}>T</span>
  return <span className={cn('rounded-xs border border-dashed border-line', className)} />
}

function InputChip({ op, input, port, getEl, order }: { op: OpElement; input: OpInput; port: PortSpec; getEl: GetEl; order?: number }) {
  const up = input.fromOp ? getEl(input.fromOp) : undefined
  const resolved = resolveInput(input, port, getEl)
  const el = getEl(resolved[resolved.length - 1] ?? '')
  const upTitle = up?.kind === 'op' ? opTitle(up) : undefined
  const text = upTitle
    ? `${upTitle}${port.allOutputs ? ` · 全部 ${resolved.length}` : resolved.length > 1 ? ` · 本批 ${resolved.length} 张` : el?.label ? ` · ${el.label}` : ' · 待运行'}`
    : el?.label ?? '已删除'
  return (
    <span className="nodrag flex h-[27px] max-w-full items-center gap-1 text-xs font-bold" title={upTitle ? '来自上游节点：跟随它选用的产出' : undefined}>
      {order != null && <span className="mono flex h-5 min-w-4 items-center justify-center rounded-xs bg-panel px-1 text-[10px] font-normal" title={`连接顺序第 ${order} 个`}>{order}</span>}
      {upTitle && !el ? <span className="flex size-[22px] shrink-0 items-center justify-center rounded-sm border border-line bg-panel text-mark"><Link2 className="size-3" /></span> : <Thumb el={el} className="size-[22px] shrink-0 rounded-sm border border-line" />}
      <span className="truncate">{text}</span>
      <button type="button" onClick={() => studioActions.disconnect(op.id, input)} className="grid size-6 shrink-0 place-items-center rounded-sm text-editor-text hover:bg-panel" aria-label="断开">
        <X className="size-3" />
      </button>
    </span>
  )
}

/** Offer compatible canvas assets for an inspector port. */
function AddInput({ op, port, getEl }: { op: OpElement; port: PortSpec; getEl: GetEl }) {
  const options = useBoardValue((s) => s.elements.filter((e) => (e.kind === 'image' || e.kind === 'video' || e.kind === 'text') && port.accepts.includes(e.kind) && !e.hidden && e.label
    && !op.inputs.some((i) => i.port === port.key && i.elementId === e.id) && !op.outputIds.includes(e.id)), sameItems)
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button type="button" className="flex h-[27px] items-center gap-1.5 rounded-md border border-line bg-sheet px-[7px] text-xs font-[650] text-editor-text hover:border-mark/60">
          <Plus className="size-3.5" />{port.accepts.includes('image') ? '从画布添加' : '添加'}
        </button>
      </PopoverTrigger>
      <PopoverContent side="left" align="start" className="w-[264px] p-2">
        <div className="mb-1.5 px-1 text-[11px] text-mute">选择画布上的素材作为「{port.label}」</div>
        {options.length === 0 ? (
          <div className="px-1 py-4 text-center text-xs text-mute">画布上没有可用的{port.accepts.includes('image') ? '图片' : '素材'}</div>
        ) : (
          <div className="grid max-h-56 grid-cols-4 gap-1.5 overflow-y-auto">
            {options.slice(-24).reverse().map((e) => (
              <button key={e.id} type="button" onClick={() => studioActions.connect(op.id, e.id, port.key)} className="relative overflow-hidden rounded-md border border-line hover:border-mark">
                <Thumb el={getEl(e.id)} className="h-14 w-full" />
                <span className="absolute bottom-0.5 left-0.5 rounded-xs bg-onyx/75 px-1 text-[9px] text-inverse">{e.label}</span>
              </button>
            ))}
          </div>
        )}
      </PopoverContent>
    </Popover>
  )
}

/** Field label with 12 px type at weight 620. */
function FieldLabel({ children, aside }: { children: ReactNode; aside?: ReactNode }) {
  return (
    <div className="mb-[3px] flex items-center justify-between gap-2 text-xs font-[620] text-editor-text">
      <span className="min-w-0 truncate">{children}</span>
      {aside && <span className="shrink-0 text-[11px] font-normal text-mute">{aside}</span>}
    </div>
  )
}

/** Inspector input with a title, connected asset chips, a connection hint and an Add action. */
// Ports where a person is expected: the new model of a swap, or the cast of a video / storyboard / generation.
const personPort = (op: OpElement, port: PortSpec) => port.key === 'refs' && (op.tool === 'edit_image'
  ? op.args.mode === 'model_swap' || op.args.mode === 'replace_person'
  : ['generate_image', 'generate_video', 'storyboard'].includes(op.tool))

function PortRow({ op, port, getEl, inCanvas }: { op: OpElement; port: PortSpec; getEl: GetEl; inCanvas: boolean }) {
  const inputs = op.inputs.filter((i) => i.port === port.key)
  const batchN = port.batch ? resolvedPortIds(op, port, getEl).length : 0
  const canAdd = !inCanvas && (inputs.length === 0 || port.multi || port.batch)
  const missing = unmetNeeds(op).filter((n) => n.port === port.key)
  return (
    <div data-op={op.id} data-port={port.key} className="port-row">
      <FieldLabel aside={batchN > 1 ? `批量 ×${batchN}` : port.multi ? '可连多张' : undefined}><b className="font-bold">{port.label}</b></FieldLabel>
      <div className="flex min-h-[35px] flex-wrap items-center gap-1 rounded-md border border-field-line bg-field px-2 py-1">
        {inputs.length === 0 && !missing.length && !canAdd && <span className="px-1 text-xs text-faint">从素材或节点右侧圆点连线到这里</span>}
        {missing.map((m) => (
          <span key={m.label} title={`模板要求把「${m.label}」连到这里：从画布上的图片右侧圆点拖线过来`}
            className="rounded-sm border border-dashed border-hot/70 px-1.5 py-0.5 text-[11px] font-[620] text-hot">待连接：{m.label}</span>
        ))}
        {inputs.map((i, n) => (
          <InputChip key={`${i.fromOp ?? ''}:${i.elementId}`} op={op} input={i} port={port} getEl={getEl} order={port.multi && inputs.length > 1 ? n + 1 : undefined} />
        ))}
        {canAdd && port.accepts.includes('image') && !op.locked && op.status !== 'running' && <NodeImageInput op={op} port={port.key} label={port.label} />}
        {canAdd && personPort(op, port) && !op.locked && op.status !== 'running' && <NodeTalentInput op={op} port={port.key} />}
        {canAdd && <AddInput op={op} port={port} getEl={getEl} />}
      </div>
    </div>
  )
}

/** Click an output to locate it or hover to select it for downstream inputs. */
function OutputStrip({ op, getEl }: { op: OpElement; getEl: GetEl }) {
  const outs = opOutputs(op, getEl)
  if (!outs.length) return null
  // Check only explicit choices. Otherwise outline the latest output or batch followed by downstream nodes.
  const explicit = op.pick && outs.includes(op.pick) ? op.pick : undefined
  const latest = new Set(explicit ? [] : (op.lastRun?.length ? op.lastRun : [outs[outs.length - 1]]))
  const shown = outs.slice(-8)
  const locate = (id: string) => {
    const st = useBoardStore.getState()
    st.setSelection([id])
    st.focus([id])
  }
  return (
    <div className="nodrag nowheel flex gap-1.5 overflow-x-auto pb-0.5">
      {outs.length > shown.length && <span className="mono flex h-11 shrink-0 items-center px-1 text-mute">+{outs.length - shown.length}</span>}
      {shown.map((id) => {
        const el = getEl(id)
        const qa = el && 'meta' in el ? el.meta?.qa : undefined
        const isPick = id === explicit
        const isLatest = outs.length > 1 && latest.has(id)
        return (
          <div key={id} className="group/out relative shrink-0">
            <button
              type="button"
              onClick={() => locate(id)}
              className={cn(
                'block rounded-sm ring-offset-1 ring-offset-sheet',
                isPick ? 'ring-2 ring-mark' : isLatest ? 'ring-1 ring-mute' : 'opacity-75 hover:opacity-100 hover:ring-1 hover:ring-mute',
              )}
              title={`${el?.label ?? ''}${isPick ? ' · 选用中' : isLatest ? ' · 最近一次运行' : ''}（单击定位）`}
            >
              <Thumb el={el} className="size-11" />
            </button>
            {qa && <span className="mono pointer-events-none absolute bottom-0.5 left-0.5 rounded-xs bg-onyx/75 px-1 text-[9px] leading-tight text-inverse">{qa.overall.toFixed(1)}</span>}
            {outs.length > 1 && !isPick && (
              <button
                type="button"
                onClick={() => studioActions.pickOutput(op.id, id)}
                className="absolute -right-1 -top-1 hidden size-4 items-center justify-center rounded-full border border-line bg-sheet text-mute hover:text-editor-text group-hover/out:flex"
                title="设为选用：下游节点用这张"
              >
                <Check className="size-2.5" />
              </button>
            )}
            {isPick && (
              <span className="absolute -right-1 -top-1 flex size-4 items-center justify-center rounded-full bg-lime text-lime-ink">
                <Check className="size-2.5" />
              </span>
            )}
          </div>
        )
      })}
    </div>
  )
}

/** Model-specific ratios, image quality and video resolutions. */
export function dynOptions(spec: ParamSpec, model: ModelOption | undefined): string[] | null {
  if (spec.dyn === 'image_aspect') return imageCaps(model).aspects
  if (spec.dyn === 'image_res') return imageSizeOptions(model)
  if (spec.dyn === 'video_res') return videoCaps(model).resolutions
  return null
}

/** Replace unsupported ratios and resolutions after a model change. */
function fitArgsToModel(op: OpElement, model: ModelOption | undefined): Record<string, any> {
  const patch: Record<string, any> = {}
  for (const p of opSpecFor(op)?.params ?? []) {
    const allowed = dynOptions(p, model)
    const cur = op.args[p.key]
    if (!allowed || cur == null) continue
    if (cur === 'auto') {
      if (p.dyn === 'image_res' && !allowed.includes('auto') && (p.type === 'select' || p.type === 'segment') && !p.options.some(o => o.value === 'auto')) {
        patch[p.key] = allowed.includes('2K') ? '2K' : allowed[0]
      }
      continue
    }
    const next = fitOption(String(cur), allowed, p.dyn === 'image_aspect' ? 'first' : 'last')
    if (next !== cur) patch[p.key] = next
  }
  return patch
}

function NodeSkill({ op }: { op: OpElement }) {
  const t = useT()
  const skill = op.skill
  const title = useSkillsStore(s => skill && s.items.find(item =>
    item.slug === skill.slug && item.version === skill.version && item.instructions === skill.instructions)?.name)
  const locked = useBoardStore(s => s.teamRole === 'viewer' || effectiveLocked(op, frameOwnerMap(s.elements)))
  const canPick = !imageRoute(op.args)
  const editable = !locked && op.status !== 'running'
  function change(snapshot?: OpElement['skill']) {
    const board = useBoardStore.getState()
    const latest = board.get(op.id)
    if (board.teamRole === 'viewer' || latest?.kind !== 'op' || latest.status === 'running'
      || effectiveLocked(latest, frameOwnerMap(board.elements)) || !opSpecFor(latest)?.acceptsSkill
      || (snapshot && imageRoute(latest.args))) return
    board.updateElement(op.id, { skill: snapshot }, { history: true })
  }
  if (!skill && !(editable && canPick)) return null
  return <div className="nodrag text-xs">
    <div className="flex items-start gap-1">
      {skill && <details className="group/skill min-w-0 flex-1 rounded-lg bg-panel text-editor-text">
        <summary className="flex cursor-pointer items-center gap-1.5 px-2 py-1.5 text-mark">
          <BookOpen size={14} className="shrink-0" />
          <span data-i18n-skip="" className="truncate font-medium" title={skill.slug}>{title || skill.slug}</span>
          <span className="text-[11px] tabular-nums">v{skill.version}</span>
          <ChevronDown size={13} className="ml-auto shrink-0 group-open/skill:rotate-180" />
        </summary>
        <p data-i18n-skip="" className="nowheel max-h-36 select-text overflow-auto whitespace-pre-wrap break-words px-2 pb-2 leading-relaxed">{skill.instructions}</p>
      </details>}
      {editable && canPick && <SkillPicker className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2 font-medium text-mark hover:bg-panel [&_svg]:size-3.5"
        node={{ current: skill, onPick: ({ slug, version, instructions }) => change({ slug, version, instructions }) }} />}
      {editable && skill && <Button size="icon" variant="ghost" className="size-7" title={t('移除技能')} aria-label={t('移除技能')} onClick={() => change()}><X /></Button>}
    </div>
  </div>
}

/** Edit long multilingual prompts in a larger window and save on close. */
function PromptExpand({ op, spec, value }: { op: OpElement; spec: ParamSpec; value: string }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button type="button" title="放大编辑" aria-label="放大编辑" onClick={() => setOpen(true)}
        className="nodrag absolute bottom-1.5 right-1 flex size-6 items-center justify-center rounded-sm text-mute hover:bg-sheet hover:text-editor-text">
        <Maximize2 className="size-3.5" />
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-[min(860px,94vw)]">
          <DialogHeader>
            <DialogTitle>{opTitle(op)} · {spec.label}</DialogTitle>
            <DialogDescription>{op.note ? `说明：${op.note}` : '中文、英文、日文都可以直接写。关掉窗口就保存。'}</DialogDescription>
          </DialogHeader>
          <DraftTextarea
            autoFocus
            value={value}
            onCommit={(v) => setArgLatest(op.id, spec.key, v)}
            onKeyDown={(e) => e.stopPropagation()}
            rows={16}
            className="w-full resize-y rounded-md border border-field-line bg-field px-2.5 py-[9px] text-[14px] leading-[1.65] outline-none placeholder:text-faint focus:border-mark"
          />
        </DialogContent>
      </Dialog>
    </>
  )
}

/** Field background and border with a 5 px radius and 7 px by 8 px padding. */
const FIELD = 'rounded-md border border-field-line bg-field text-[13px] font-medium text-editor-text placeholder:font-normal placeholder:text-faint focus:border-mark'

function Param({ op, spec, models }: { op: OpElement; spec: ParamSpec; models: ModelOption[] }) {
  const value = nodeParamValue(op.args, spec.key)
  const allowed = dynOptions(spec, findModel(models, op.args.model))
  if (spec.dyn === 'image_res' && allowed?.[0] === 'auto') {
    return <div className="prop-field">{spec.label}<output className="grid h-9 place-items-center rounded-lg bg-panel text-xs">自动尺寸</output></div>
  }
  if (allowed && (spec.type === 'select' || spec.type === 'segment')) {
    const labels = new Map<string, string>(spec.options.map((o) => [String(o.value), o.label]))
    // Keep model-independent options such as matching the reference image first.
    const extra = spec.options.filter((o) => o.value === 'auto').map((o) => ({ value: String(o.value), label: o.label }))
    spec = { ...spec, options: [...extra, ...allowed.map((a) => ({ value: a, label: labels.get(a) ?? a }))] }
  }
  if (spec.type === 'segment' || (spec.type === 'select' && spec.display)) {
    return <div className="prop-field">{spec.label}
      <PropertyChoice<string | number> label={spec.label} display={spec.display ?? { widget: 'segmented' }}
        value={value ?? spec.options[0]?.value} options={spec.options} change={(v) => setArgs(op, { [spec.key]: v })} />
    </div>
  }
  switch (spec.type) {
    case 'prompt':
      return (
        <div className="relative">
          <DraftTextarea
            value={String(value ?? '')}
            onCommit={(v) => setArgLatest(op.id, spec.key, v)}
            onKeyDown={(e) => e.stopPropagation()}
            placeholder={spec.placeholder}
            rows={3}
            className={cn('nodrag nowheel block min-h-[45px] w-full resize-none px-2 py-[7px] pr-8 text-xs leading-[1.5]', FIELD)}
          />
          <PromptLibrary className="nodrag absolute right-1 top-1 size-6" current={String(value ?? '')}
            onInsert={(t) => setArgs(op, { [spec.key]: String(value ?? '').trim() ? `${String(value).trimEnd()}\n${t}` : t })} />
          <PromptExpand op={op} spec={spec} value={String(value ?? '')} />
        </div>
      )
    case 'text':
      if (spec.color) return <ColorField label={spec.label} value={String(value ?? '')}
        change={(color) => setArgLatest(op.id, spec.key, color)} />
      return (
        <DraftInput
          value={String(value ?? '')}
          onCommit={(v) => setArgLatest(op.id, spec.key, v)}
          onKeyDown={(e) => e.stopPropagation()}
          placeholder={spec.placeholder ?? spec.label}
          className={cn('nodrag h-[35px] w-full px-2', FIELD)}
        />
      )
    case 'select':
      return (
        <label className="nodrag block">
          <FieldLabel>{spec.label}</FieldLabel>
          <span className="relative block">
            <select
              value={String(value ?? spec.options[0]?.value ?? '')}
              onChange={(e) => setArgs(op, { [spec.key]: e.target.value })}
              className={cn('h-[35px] w-full min-w-0 cursor-pointer pl-2 pr-8', FIELD)}
            >
              {spec.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
            <ChevronsUpDown className="pointer-events-none absolute right-2.5 top-1/2 size-3.5 -translate-y-1/2 text-mute" aria-hidden />
          </span>
        </label>
      )
    case 'model': {
      const refs = opSpecFor(op)?.inputs.find((p) => p.argKey === 'reference_images')
      const references = refs ? resolvedPortIds(op, refs, useBoardStore.getState().get).length : 0
      return (
        <div className="nodrag">
          <FieldLabel>{spec.label}</FieldLabel>
          <ModelPicker
            modalities={[spec.modality]}
            resolution={op.args.resolution}
            seconds={Number(op.args.duration) || 5}
            references={references + (op.tool === 'edit_image' ? 1 : 0)}
            value={value ? [String(value)] : []}
            onChange={(c) => setArgs(op, { [spec.key]: c[0] ?? '', ...(spec.key === 'model' ? fitArgsToModel(op, findModel(models, c[0])) : {}) })}
            side="bottom"
            autoLabel={imageRoute({ ...op.args, model: '' }) ? '自动 · 专业工具' : '默认模型'}
            className="h-[35px] w-full min-w-0 max-w-none justify-between rounded-md border border-field-line bg-field px-2 text-[13px] font-medium"
          />
        </div>
      )
    }
    case 'talent':
      return (
        <div className="nodrag">
          <FieldLabel>{spec.label}</FieldLabel>
          <TalentPicker compact value={value} onChange={(id) => setArgs(op, { [spec.key]: id })} />
        </div>
      )
    case 'number':
      return (
        <label className="nodrag block">
          <FieldLabel aside={spec.unit}>{spec.label}</FieldLabel>
          <span className="flex items-center gap-2">
            <input
              type="number"
              min={spec.min}
              max={spec.max}
              step={spec.step ?? 1}
              value={value === '' || value == null ? '' : Number(value)}
              onChange={(e) => {
                const v = e.target.value
                setArgs(op, { [spec.key]: v === '' ? '' : Math.min(spec.max, Math.max(spec.min, Number(v))) })
              }}
              onKeyDown={(e) => e.stopPropagation()}
              className={cn('mono h-[35px] w-[96px] shrink-0 px-2.5 text-[13px]', FIELD)}
            />
            {spec.hint && <span className="min-w-0 text-[11px] leading-snug text-mute" title={spec.hint}>{spec.hint}</span>}
          </span>
        </label>
      )
    case 'toggle':
      return <PropertySwitch label={spec.label} checked={!!value} change={(v) => setArgs(op, { [spec.key]: v })} />
  }
}

/** Group specialized or rarely changed controls under Advanced. */
const ADVANCED_PARAMS = new Set(['raw', 'text_style', 'confirm_plan'])

/** Show up to three node details in one monospaced line, such as ratio, quality, count and duration. */
function specChips(op: OpElement, spec: OpSpec): string[] {
  if (spec.inspector === 'story') {
    const optics = storyOpticsLabel(op.args)
    if (optics) return [optics, op.args.aspect_ratio, imageSizeLabel(op.args.resolution)].filter(Boolean)
  }
  if (spec.inspector === 'panorama') {
    const view = cameraFromArgs(op.args)
    return [op.args.aspect_ratio || '16:9', view.yaw + '°', '视场 ' + view.fov + '°']
  }
  if (spec.inspector === 'curves') {
    const preset = Object.entries(curvePresets).find(([, values]) =>
      values.every((v, i) => v === (op.args[curveKeys[i]] ?? curveX[i])))
    return [preset?.[0] ?? '自定义', '原尺寸']
  }
  if (spec.inspector === 'director') {
    return directorNotes.filter(([key]) => op.args[key + '_off'] !== true && String(op.args[key] ?? '').trim())
      .map(([, label]) => label)
  }
  const chips: string[] = []
  for (const p of spec.params) {
    if (p.when && !p.when(op.args)) continue
    if (p.type !== 'select' && p.type !== 'segment' && p.type !== 'number') continue
    if (['mode', 'operation', 'text_mode', 'market_top_keep', 'market_bottom_keep'].includes(p.key) || (op.tool === 'place_on_screen' && op.args.color === 'transparent')) continue
    if (p.key === 'resolution' && automaticImageSize(op.args.model)) {
      chips.push('自动尺寸')
      continue
    }
    const v = nodeParamValue(op.args, p.key)
    if (v === undefined || v === null || v === '' || v === 'auto') continue
    if (p.type === 'number') chips.push(`${v}${p.unit ?? ''}`)
    else {
      const label = p.options.find((o) => String(o.value) === String(v))?.label ?? String(v)
      chips.push(p.key === 'count' ? `${label} 张` : p.key === 'screens' ? `${label} 屏` : label)
    }
    if (chips.length >= 3) break
  }
  return chips
}

/**
 * Properties provides input ports, settings, status, output versions and run controls. The canvas card
 * shows a summary. Keep inCanvas for legacy callers and let className override padding.
 */
export function OpBody({ op, inCanvas, className, hideRun }: { op: OpElement; inCanvas: boolean; className?: string; hideRun?: boolean }) {
  const t = useT()
  const spec = opSpecFor(op)
  const models = useEngineStore((s) => s.models)
  const getEl = useElementLookup(op)
  const runOp = useStudioStore((s) => s.runOp)
  const [showAdvanced, setShowAdvanced] = useState(false)
  const roles = useStudioStore(s => s.roles)
  const [showAllPorts, setShowAllPorts] = useState(false)
  if (!spec) return null
  const running = op.status === 'running'
  const cost = estimateOpRun(op, getEl)
  const hasRun = op.status !== 'idle'
  const pendingUps = upstreamOpIds(op, getEl).filter((u) => {
    const up = getEl(u)
    return up?.kind === 'op' && needsRun(up, getEl)
  }).length
  const clothes = op.args.market_framing && spec.inputs.find(p => p.key === 'refs')
  const mixed = clothes && resolvedPortIds(op, clothes, getEl).length === 2
  const params = spec.params.filter(p => {
    if (op.tool === 'transform_image' && (curveKeys.includes(p.key) || cameraParams.some(param => param.key === p.key))) return false
    if (p.key === 'market_top_keep' || p.key === 'market_bottom_keep') return mixed
    return !p.when || p.when(op.args)
  })
  const isAdvanced = (p: ParamSpec) => ADVANCED_PARAMS.has(p.key) || (op.args.market_fields && p.key === 'instruction')
  const basic = params.filter((p) => !isAdvanced(p))
  const advanced = params.filter(isAdvanced)
  // Explain how {1}, {2} and other placeholders position connected text in the prompt.
  const textPorts = spec.inputs.filter((p) => p.accepts.includes('text'))
  const textCount = textPorts.reduce((n, p) => n + resolvedPortIds(op, p, getEl).length, 0)
  const tplKey = textCount ? promptKey(op.tool, op.args) : ''
  const latest = getEl(pickedOutput(op, getEl) ?? '')
  const sent = latest && 'meta' in latest ? latest.meta?.enginePrompt : undefined
  // Show connected and primary inputs. Group other references, annotations and instructions under More inputs.
  const ports = inCanvas || showAllPorts
    ? spec.inputs
    : spec.inputs.filter((p, i) => i === 0 || op.inputs.some((x) => x.port === p.key) || (op.tool === 'edit_image' && personPort(op, p)))
  const hiddenPorts = spec.inputs.length - ports.length
  const stale = isStale(op, getEl)
  const preview = directorPreview(op, getEl)
  const opticsNote = spec.inspector === 'story' && storyOpticsNote(op.args)
  const panorama = spec.inspector === 'panorama'
  const source = panorama ? getEl(resolvedPortIds(op, spec.inputs[0], getEl)[0] ?? '') : undefined
  const storyPort = spec.inspector === 'story' && spec.inputs.find(p => p.key === 'refs')
  const referencePort = canvasImageReference(op) && spec.inputs.find(p => p.key === 'refs')
  const imageRefs = referencePort ? resolvedPortIds(op, referencePort, getEl) : []
  const singleRef = imageRefs.length === 1 && !roles[imageRefs[0]] && !op.args.raw
  const brief = singleRef ? String(buildOpRuns(op, getEl)[0]?.args.prompt ?? '') : ''
  const inferred = inferReferenceScope(brief)
  const scope = referenceScope(brief, op.args.reference_scope)
  const scopeLabels = { scene: t('整张画面'), cover: t('单页封面'), artwork: t('独立图案') }
  const posterLayout = op.args.market_app === 'product_poster' && op.args.market_layout === 'reference'
  const purposes = purposesFor(op.args.market_app, op.tool === 'analyze_image')
  const stateText = running ? (publicStatusText(op.statusText) || '运行中…')
    : op.status === 'error' ? '上次运行失败'
    : op.awaiting ? '文案已生成，确认后出图'
    : stale ? '输入或参数在上次运行后改过，重新运行才会更新结果'
    : op.status === 'success' ? (op.summary ? '' : `已完成${op.outputIds.length ? `，产出 ${opOutputs(op, getEl).length} 个` : ''}`)
    : publicStatusText(op.statusText) || (spec.free ? '本地处理，不耗额度' : '还没有运行')
  // Hide the status card until there is a run or status to explain. The caller positions the run control.
  const showState = !hideRun || running || hasRun || op.awaiting || !!publicStatusText(op.statusText) || opOutputs(op, getEl).length > 0
  return (
    <div className={cn('space-y-2.5 px-3 pb-3 pt-1', className)}>
      {spec.timeline && <Button variant="outline" size="sm" className="w-full" onClick={() => openVideoStudio(op.id)}>
        <Film />{t('编辑时间轴')}
      </Button>}
      {ports.length > 0 && (
        <div className="space-y-2.5">
          {ports.map((port) => <PortRow key={port.key} op={op} port={port} getEl={getEl} inCanvas={inCanvas} />)}
          {hiddenPorts > 0 && (
            <button type="button" onClick={() => setShowAllPorts(true)} className="flex h-[35px] w-full items-center justify-center gap-2 rounded-md text-xs font-[650] text-editor-text hover:bg-panel">
              <Plus className="size-[15px]" />更多输入（{spec.inputs.filter((p) => !ports.includes(p)).map((p) => p.label).join('、')}）
            </button>
          )}
        </div>
      )}

      {singleRef ? <div className="nodrag space-y-1.5">
        <label className="flex items-center justify-between gap-2 text-xs font-medium">
          {t('参考范围')}
          <select className={cn('h-8 min-w-0 max-w-[70%] px-2', FIELD)} value={op.args.reference_scope || 'auto'}
            onChange={e => setArgs(op, { reference_scope: e.target.value })}>
            <option value="auto">{t('自动')} · {scopeLabels[inferred]}</option>
            {Object.entries(scopeLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select>
        </label>
        <p className="text-xs leading-relaxed text-mute">
          {scope === 'cover' ? t('只生成满版封面，保留分区和排版，去掉拍摄背景与促销信息。')
            : scope === 'artwork' ? t('只提取图案，去掉实物和拍摄背景。')
            : t('留空按参考图布局生成。想修改时，只写需要改的部分。')}
        </p>
      </div> : imageRefs.length > 0 && !op.args.raw && <p className="text-xs leading-relaxed text-mute">
        {t('已连接参考图，可以不写画面描述。')}
      </p>}
      {posterLayout && Array.isArray(op.args.market_refs) && op.args.market_refs.map((role: string, i: number, roles: string[]) =>
        <div key={i} className="flex items-center justify-between gap-2 text-xs">
          <span className="text-mute">{t('图')} {i + 1}</span>
          <span>{t(role === 'primary' ? '商品原图' : posterReferenceLabel(i - roles.indexOf('reference')))}</span>
        </div>)}
      {!storyPort && !posterLayout && Array.isArray(op.args.market_refs) && op.args.market_refs.map((role: string, i: number, roles: string[]) => Object.hasOwn(purposes, role) &&
        <label key={i} className="flex items-center justify-between gap-2 text-xs">图 {i + 1} 用途
          <select className="nodrag rounded border border-line bg-sheet px-2 py-1" value={role} onChange={e => setArgs(op, { market_refs: roles.map((v,j) => i === j ? e.target.value : v) })}>
            {Object.entries(purposes).map(([key, title]) => (key !== 'pose' || op.args.market_shot !== 'no_model') &&
              <option key={key} value={key}>{t(title)}</option>)}
          </select>
        </label>)}
      {panorama && <CameraEditor key={op.id} view={cameraFromArgs(op.args)} ratio={op.args.aspect_ratio || '16:9'}
        file={source?.kind === 'image' ? { kind: 'image', url: source.url, remote_url: source.remoteUrl } : undefined}
        change={next => setArgs(op, next)} />}
      {spec.timeline && op.inputs.some(i => i.subtitle !== undefined) &&
        <div className="nodrag nowheel max-h-56 space-y-1.5 overflow-auto">
          <FieldLabel>逐镜字幕</FieldLabel>
          {op.inputs.filter(i => i.port === 'clips').map((input, index) => <label key={index + '-' + (input.fromOp || input.elementId)} className="flex items-center gap-2 text-xs">
            <span className="font-mono text-mute">{String(index + 1).padStart(2, '0')}</span>
            <DraftInput className={cn('min-w-0 flex-1 p-2', FIELD)} value={input.subtitle ?? ''} placeholder="无字幕"
              onCommit={subtitle => {
                const board = useBoardStore.getState()
                const latest = board.get(op.id)
                if (latest?.kind !== 'op') return
                const slot = latest.inputs.filter(i => i.port === 'clips')[index]
                if (!slot || slot.fromOp !== input.fromOp || slot.elementId !== input.elementId) return
                board.updateElement(op.id, { inputs: latest.inputs.map(i => i === slot ? { ...i, subtitle } : i) })
              }} />
          </label>)}
        </div>}
      {spec.inspector === 'curves' &&
        <CurveEditor key={op.id} value={curveKeys.map((key, i) => op.args[key] ?? curveX[i])}
          change={next => setArgs(op, curveArgs(next))}
          sources={resolvedPortIds(op, spec.inputs[0], getEl).flatMap(id => {
            const image = getEl(id)
            return image?.kind === 'image' ? [image.remoteUrl || image.url] : []
          })} />}
      {spec.inspector === 'director' &&
        directorNotes.map(([key, label]) => <div key={key} className="nodrag space-y-1.5 text-xs">
          <label className="flex items-center gap-2 font-semibold"><input type="checkbox" checked={!op.args[key + '_off']}
            onChange={e => setArgs(op, { [key + '_off']: !e.target.checked })} />{label}</label>
          <DraftInput value={String(op.args[key] ?? '')} disabled={!!op.args[key + '_off']} maxLength={300}
            aria-label={label + '要求'} placeholder={'填写' + label + '要求'} className="w-full rounded-md border bg-transparent p-2 disabled:opacity-40"
            onCommit={v => setArgLatest(op.id, key, v)} />
        </div>)}
      {storyPort && op.inputs.filter(input => input.port === 'refs').map((input, i, links) => <label key={input.fromOp ?? input.elementId} className="flex items-center justify-between gap-2 text-xs">
        图 {i + 1} 用途
        <select className="rounded border bg-transparent p-1" value={op.args.market_refs?.[i] ?? ''}
          onChange={e => setArgs(op, { market_refs: links.map((_, j) => j === i ? e.target.value : op.args.market_refs?.[j] || '') })}>
          <option value="" disabled>选择用途</option>
          {storyRoles.map(r => <option key={r.role} value={r.role}>{r.label}</option>)}
        </select>
      </label>)}
      {spec.acceptsSkill && <NodeSkill op={op} />}
      {preview && <div className="nodrag space-y-1 rounded-md border p-2 text-xs">
        <b>{spec.inspector === 'director' ? '便签预览' : '合并后的提示词'}</b>
        <div className="nowheel max-h-36 select-text overflow-auto whitespace-pre-wrap break-words leading-relaxed text-mute">{preview}</div>
      </div>}
      {params.length > 0 && (
        <div className="prop-fields">
          {[...basic, ...(showAdvanced ? advanced : [])].map((p) => (
            <div key={p.key} data-span={p.span}>
              {(p.type === 'prompt' || p.type === 'text') && <FieldLabel>{p.label}</FieldLabel>}
              <Param op={op} models={models} spec={singleRef && scope === 'cover' && p.key === 'aspect_ratio' && p.type === 'select'
                ? { ...p, options: p.options.map(o => o.value === 'auto' ? { ...o, label: t('自动') + ' · 3:4' } : o) } : p} />
              {p.hint && p.type !== 'number' && <div className="mt-1 text-[11px] leading-snug text-mute">{p.hint}</div>}
              {p.key === tplKey && (
                <div className="mt-1 text-[11px] leading-snug text-mute">
                  连入了 {textCount} 段文本：用 {Array.from({ length: Math.min(textCount, 3) }, (_, i) => `{${i + 1}}`).join(' ')} 放到指定位置；没写占位符时拼在最前面
                </div>
              )}
              {p.type === 'prompt' && op.note && <div className="mt-1 text-[11px] leading-snug text-mute">中文说明：{op.note}</div>}
            </div>
          ))}
          {advanced.length > 0 && (
            <button type="button" onClick={() => setShowAdvanced((v) => !v)} aria-expanded={showAdvanced}
              className="nodrag flex w-full items-center gap-1.5 border-t border-line pt-[7px] text-left text-xs font-[670] text-editor-text">
              <span className={cn('inline-block text-[9px] transition-transform', showAdvanced && 'rotate-90')} aria-hidden>▶</span>
              高级 · {advanced.map((p) => p.label).join('、')}
            </button>
          )}
        </div>
      )}

      {opticsNote && <p className="text-xs leading-relaxed text-mute">{opticsNote}</p>}
      {!!op.args.plan && spec.params.some((p) => p.key === 'confirm_plan') && <PlanEditor op={op} />}

      {/* Current execution status. */}
      {showState && (
      <div className="space-y-2.5 rounded-lg border border-line bg-recess p-3">
        <div className="flex items-center justify-between gap-2">
          <strong className="text-[13px] font-bold">当前状态</strong>
          <StepStatus state={opState(op, stale)} label={opStateLabel(op, stale)} />
        </div>
        {running && (
          <div className="h-1 overflow-hidden rounded-full bg-line">
            <div className="g-flow h-full rounded-full transition-[width] duration-700" style={{ width: `${Math.max(6, op.progress ?? 6)}%` }} />
          </div>
        )}
        {stateText && <p className={cn('text-xs leading-relaxed text-mute', running && 'g-shimmer-text')}>{stateText}</p>}
        {op.status === 'error' && op.error && <p className="line-clamp-3 text-xs text-hot"><GenerationFailure message={op.error} /></p>}
        {op.summary && !running && <p className="line-clamp-4 text-xs leading-relaxed text-mute">{publicStatusText(op.summary)}</p>}
        <OutputStrip op={op} getEl={getEl} />
        {sent && !running && (
          <details className="nodrag group/sent text-[11px]">
            <summary className="flex cursor-pointer list-none items-center gap-1 font-[620] text-mute hover:text-editor-text">
              <ChevronDown className="size-3 -rotate-90 transition-transform group-open/sent:rotate-0" />实际发给模型的提示词
            </summary>
            <div className="mono nowheel mt-1 max-h-40 select-text overflow-y-auto whitespace-pre-wrap rounded-sm border border-line bg-sheet px-2 py-1.5 text-[10px] leading-relaxed text-mute">{sent}</div>
          </details>
        )}
        {!hideRun && (
          <div className="flex items-center gap-2 pt-0.5">
            <span className="min-w-0 truncate text-[11px] text-mute" title="运行前的预估按引擎标价计算；实际以结算为准">
              {spec.free && !cost.ups ? '本地处理 · 不耗额度' : `${cost.ups ? `含上游 ${cost.ups} 步 · ` : ''}${cost.calls} 次模型调用`}
              {op.costUsd != null && op.costUsd > 0 && ` · 上次 ${formatCost(op.costUsd)}`}
            </span>
            <button
              type="button"
              disabled={running}
              onClick={() => void runOp(op.id)}
              className="nodrag ml-auto flex h-[35px] shrink-0 items-center gap-2 rounded-md border border-lime bg-lime px-[13px] text-xs font-[650] text-lime-ink hover:brightness-[0.97] disabled:opacity-50"
              title={pendingUps ? `会先运行 ${pendingUps} 个上游节点` : undefined}
            >
              {running ? <Loader2 className="size-3.5 animate-spin" /> : <Play className="size-3.5" />}
              {running ? '运行中' : hasRun && !pendingUps ? '重新运行' : '运行'}
              {!running && <span className="font-medium tracking-normal tabular-nums opacity-80">{costLabel(cost, '')}</span>}
            </button>
          </div>
        )}
        {hideRun && op.costUsd != null && op.costUsd > 0 && <p className="text-[11px] text-mute">上次花费 {formatCost(op.costUsd)}</p>}
      </div>
      )}
    </div>
  )
}

/** Full-width run button with estimated credits and upstream prerequisites. */
export function OpRunButton({ op, className }: { op: OpElement; className?: string }) {
  const getEl = useElementLookup(op)
  const runOp = useStudioStore((s) => s.runOp)
  const spec = opSpecFor(op)
  if (!spec) return null
  const running = op.status === 'running'
  const cost = estimateOpRun(op, getEl)
  const pendingUps = upstreamOpIds(op, getEl).filter((u) => {
    const up = getEl(u)
    return up?.kind === 'op' && needsRun(up, getEl)
  }).length
  const hasRun = op.status !== 'idle'
  return (
    <button
      type="button"
      disabled={running}
      onClick={() => void runOp(op.id)}
      title={[pendingUps ? `会先运行 ${pendingUps} 个上游节点` : '', spec.free && !cost.ups ? '本地处理，不耗额度' : `${cost.calls} 次模型调用，按引擎标价预估，实际以结算为准`].filter(Boolean).join('；')}
      className={cn('nodrag flex h-[35px] w-full items-center justify-center gap-2 rounded-md border border-lime bg-lime px-[13px] text-xs font-[650] text-lime-ink hover:brightness-[0.97] disabled:opacity-50', className)}
    >
      {running ? <Loader2 className="size-[15px] animate-spin" /> : <Play className="size-[15px]" />}
      {running ? (publicStatusText(op.statusText) || '运行中') : hasRun && !pendingUps ? '重新运行' : pendingUps ? `运行节点（含上游 ${pendingUps} 步）` : '运行节点'}
      {!running && <span className="font-medium tracking-normal tabular-nums opacity-80">{costLabel(cost, '')}</span>}
    </button>
  )
}

/** Map node status to step status. */
function opState(op: OpElement, stale: boolean): StepState {
  if (op.status === 'running') return 'working'
  if (op.status === 'error') return 'error'
  if (op.awaiting) return 'queued'
  if (op.status === 'success' && !stale) return 'ready'
  return 'queued'
}

function opStateLabel(op: OpElement, stale: boolean): string | undefined {
  if (op.status === 'running') return op.compare && !op.compare.done ? '对比中' : '运行中'
  if (op.status === 'error') return '失败'
  if (op.awaiting) return '待确认文案'
  if (op.status === 'success' && stale) return '已改动'
  if (op.status === 'success') return '完成'
  return '待运行'
}

/** Node menu for downstream execution, input swapping, duplication and deletion. */
/** Nodes eligible for model comparison use image generation, image editing or video models. */
export const COMPARE_TOOLS = new Set(['generate_image', 'edit_image', 'generate_video'])

function toggleFlow(op: OpElement) {
  const board = useBoardStore.getState()
  if (board.teamRole === 'viewer' || op.locked) return
  board.updateElement(op.id, { collapsed: !op.collapsed }, { history: true })
  board.setSelection([op.id])
  board.focus(op.collapsed ? upstreamGraph(op, board.get).map(o => o.id) : [op.id])
}

export function OpMenuItems({ op }: { op: OpElement }) {
  const t = useT()
  const runDownstream = useStudioStore((s) => s.runDownstream)
  const downstream = useBoardStore((s) => downstreamOpIds(op.id, s.elements).length)
  const running = op.status === 'running'
  const duplicate = () => {
    if (op.collapsed) return void duplicateSelection([op.id])
    const st = useBoardStore.getState()
    // A copy never inherits the source's background job receipt or a plan awaiting approval.
    const copy: OpElement = { ...op, reviewedFrameId: undefined, nodeJob: undefined, awaiting: undefined, id: st.newId(), x: op.x, y: op.y + op.h + 40, outputIds: [], pick: undefined, lastRun: undefined, compare: undefined, runSig: undefined, status: 'idle', progress: 0, statusText: undefined, error: undefined, costUsd: undefined, summary: undefined, createdAt: Date.now() }
    st.addElements([copy], { select: true })
  }
  return (
    <>
      {(op.collapsed || op.inputs.some(i => i.fromOp)) && <DropdownMenuItem className="text-xs" disabled={op.locked} onClick={() => toggleFlow(op)}>
        {op.collapsed ? <UnfoldHorizontal /> : <FoldHorizontal />}{t(op.collapsed ? '展开节点' : '折叠上游')}
      </DropdownMenuItem>}
      {downstream > 0 && (
        <DropdownMenuItem className="text-xs" disabled={running} onClick={() => void runDownstream(op.id)}>
          <FastForward className="size-3.5" />运行此节点及下游（{downstream}）
        </DropdownMenuItem>
      )}
      {op.tool === 'reference_transfer' && (
        <DropdownMenuItem className="text-xs" onClick={() => studioActions.swapTransfer(op.id)}><ArrowLeftRight className="size-3.5" />互换目标图与参考图</DropdownMenuItem>
      )}
      <DropdownMenuItem className="text-xs" onClick={duplicate}><Copy className="size-3.5" />复制节点</DropdownMenuItem>
      {COMPARE_TOOLS.has(op.tool) && (
        <DropdownMenuItem className="text-xs" disabled={running} onClick={() => useStudioUi.getState().setModelCompareOp(op.id)}><Columns3 className="size-3.5" />多模型对比</DropdownMenuItem>
      )}
      {op.compare?.done && (
        <DropdownMenuItem className="text-xs" onClick={() => useStudioUi.getState().setModelCompareOp(op.id)}><Columns3 className="size-3.5" />查看上次对比</DropdownMenuItem>
      )}
      <DropdownMenuSeparator />
      <DropdownMenuItem className="text-xs text-error-red focus:text-error-red" onClick={() => useBoardStore.getState().removeElements([op.id])}><Trash2 className="size-3.5" />删除这一步</DropdownMenuItem>
    </>
  )
}

/** Double-click a step to give it a descriptive name. Clear it to restore the default. */
function OpTitle({ op }: { op: OpElement }) {
  const editing = useStudioUi((s) => s.renamingOp === op.id)
  const setEditing = (on: boolean) => useStudioUi.getState().setRenamingOp(on ? op.id : null)
  const commit = (value: string) => {
    const v = value.trim()
    useBoardStore.getState().updateElement(op.id, { name: v && v !== opKindTitle(op) ? v : undefined } as Partial<BoardElement>, { history: true })
    setEditing(false)
  }
  if (editing) {
    return (
      <input
        autoFocus
        defaultValue={opTitle(op)}
        onFocus={(e) => e.currentTarget.select()}
        onBlur={(e) => commit(e.currentTarget.value)}
        onKeyDown={(e) => {
          e.stopPropagation()
          if (e.key === 'Enter') commit(e.currentTarget.value)
          if (e.key === 'Escape') setEditing(false)
        }}
        className="nodrag h-5 w-full rounded-xs border border-mark bg-sheet px-1 text-[13px] font-bold"
      />
    )
  }
  return (
    <strong
      className="block truncate text-[13px] font-bold leading-[1.35]"
      title="双击重命名"
      onDoubleClick={(e) => {
        e.stopPropagation()
        setEditing(true)
      }}
    >
      {opTitle(op)}
    </strong>
  )
}

/** Open the same pre-generation copy editor as the Properties panel. */
function PlanButton({ op }: { op: OpElement }) {
  const [open, setOpen] = useState(false)
  const plan = op.args.plan as Record<string, any>
  const n = Array.isArray(plan?.screens) ? plan.screens.length : Array.isArray(plan?.slides) ? plan.slides.length : Array.isArray(plan?.sections) ? plan.sections.length : 0
  return (
    <>
      <button
        type="button"
        onClick={(e) => { e.stopPropagation(); setOpen(true) }}
        className={cn(
          'nodrag inline-flex h-6 items-center gap-1 rounded-sm border px-1.5 text-[11px] font-[620]',
          op.awaiting ? 'border-transparent bg-lime text-lime-ink' : 'border-line bg-sheet text-mute hover:text-editor-text',
        )}
      >
        <FileText className="size-3" />{op.awaiting ? '确认文案' : '编辑文案'}{n ? ` · ${n}` : ''}
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-[min(640px,94vw)]">
          <DialogHeader>
            <DialogTitle>{opTitle(op)} · 文案</DialogTitle>
            <DialogDescription>逐条改标题和文案，确认后照这份文案出图，不再重新规划。</DialogDescription>
          </DialogHeader>
          <PlanEditor op={op} bare />
        </DialogContent>
      </Dialog>
    </>
  )
}

/**
 * Workflow cards show the selected or latest output, title, specs and status. Edit parameters in
 * Properties. Input dots sit on the left and text ports use ochre. Dropping on the card connects to the
 * first compatible port.
 */
export const OpNode = memo(function OpNode({ data, selected }: Props) {
  const op = data.el as OpElement
  const getEl = useElementLookup(op)
  return <OperationCard op={op} getEl={getEl} selected={selected} />
})

// App previews supply an isolated graph. They never read the open project's
// selection or write to the editor, even when shown inside a canvas dialog.
export function OperationCard({ op, getEl, selected, readOnly, status }: {
  op: OpElement; getEl: GetEl; selected?: boolean; readOnly?: boolean; status?: string
}) {
  const spec = opSpecFor(op)
  const t = useT()
  const models = useEngineStore((s) => s.models)
  if (!spec) return null
  const Icon = spec.icon
  const running = op.status === 'running'
  const stale = !readOnly && isStale(op, getEl)
  const model = findModel(models, op.args.model)
  const picked = getEl(pickedOutput(op, getEl) ?? '')
  const thumb = picked?.kind === 'image' && !picked.url ? undefined : picked
  const outs = opOutputs(op, getEl).length
  const missing = unmetNeeds(op)
  const cost = !readOnly && estimateOpRun(op, getEl)
  const route = imageRoute(op.args)
  const chips = route ? ['专业工具', ...(route === 'upscale' ? [op.args.resolution] : [])] : specChips(op, spec)
  const output = portOutput(spec, op.args)
  const from = [...new Set(spec.inputs.map((p) => p.mask ? PORT_LABEL.mask : p.accepts.map((k) => PORT_LABEL[k]).join(' / ')))].join(' / ')
  const summary = op.name ? opKindTitle(op) : (from || '参数') + ' → ' + PORT_LABEL[output]
  const reel = !readOnly && spec.timeline ? op.inputs.filter(i => i.port === 'clips') : undefined
  // Only use metadata already on the board. Do not start a decoder for a node thumbnail.
  let runtime = 0
  if (reel) for (const link of reel) {
    const ids = resolveInput(link, spec.inputs.find(p => p.key === 'clips'), getEl)
    if (!ids.length) { runtime = 0; break }
    for (const id of ids) {
      const source = getEl(id)
      const duration = source?.kind === 'video' && (source.duration || source.meta?.duration)
      if (!duration) { runtime = NaN; break }
      try { runtime += segmentRange({ duration, edit: link.edit }).length }
      catch { runtime = NaN; break }
    }
    if (!Number.isFinite(runtime)) break
  }
  const meta = op.collapsed ? [t('组合节点'), upstreamGraph(op, getEl).length + ' ' + t('节点'), ...chips].join(' · ')
    : [summary, ...chips].join(' · ')
  const tip = [op.name ? opKindTitle(op) : null, model ? modelDisplay(model) : spec.free ? '本地处理 · 不耗额度' : null, spec.desc].filter(Boolean).join(' · ')
  const ports = spec.inputs
  const imagePort = ports.find((p) => p.accepts.includes('image') && !op.inputs.some((i) => i.port === p.key))
  const hasPlan = !!op.args.plan && spec.params.some((p) => p.key === 'confirm_plan')

  return (
    <div className="group relative" style={{ width: op.w }} data-op-card={op.id}>
      {/* Show the estimated run cost and menu below a hovered or selected card. */}
      {cost && <div className={cn('nodrag absolute top-full right-0 z-10 mt-1.5 before:absolute before:inset-x-0 before:bottom-full before:h-2 focus-within:opacity-100 flex items-center gap-1 whitespace-nowrap rounded-lg border border-line bg-sheet p-[3px] tracking-normal shadow-sm opacity-0 transition-opacity group-hover:opacity-100', selected && 'opacity-100')}>
        {op.collapsed && <Button size="xs" variant="ghost" title={t('展开节点')} aria-label={t('展开节点')} onClick={() => toggleFlow(op)}><UnfoldHorizontal /></Button>}
        {imagePort && !running && !op.locked && <NodeImageInput op={op} port={imagePort.key} label={imagePort.label} />}
        <button
          type="button"
          disabled={running}
          onClick={(e) => { e.stopPropagation(); void useStudioStore.getState().runOp(op.id) }}
          className="flex h-7 items-center gap-1.5 rounded-md bg-lime px-2 text-xs font-semibold leading-none text-lime-ink disabled:opacity-50"
          title="只运行这一步（没跑过的上游会先跑）"
        >
          {running ? <Loader2 className="size-3 animate-spin" /> : <Play className="size-3" />}
          {running ? '运行中' : op.status === 'idle' ? '运行' : '重新运行'}
          {!running && <span className="border-l border-current/25 pl-1.5 text-[11.5px] font-medium leading-[14px] tabular-nums opacity-85">{costLabel(cost, '')}</span>}
        </button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button type="button" className="flex size-7 items-center justify-center rounded-md text-mute hover:bg-panel hover:text-editor-text" aria-label="更多">
              <MoreHorizontal className="size-3.5" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="min-w-[180px]">
            <OpMenuItems op={op} />
          </DropdownMenuContent>
        </DropdownMenu>
      </div>}

      <div
        className={cn(
          'relative flex min-h-[75px] items-center gap-2.5 rounded-xl border border-line bg-sheet p-[9px]',
          (selected || running) && 'outline-solid outline-2 outline-offset-2 outline-mark',
        )}
        style={{ minHeight: opCardMinHeight(ports.length) }}
      >
        {/* Distribute input ports along the left edge. Highlight the nearest drop zone and connect on release. */}
        {ports.map((port, i) => {
          const types = port.mask ? '遮罩图' : port.accepts.map((k) => PORT_LABEL[k]).join(' / ')
          const n = port.batch ? resolvedPortIds(op, port, getEl).length : 0
          const need = missing.some((m) => m.port === port.key)
          return (
            <div
              key={port.key}
              data-port-row=""
              data-op={op.id}
              data-port={port.key}
              className="port-row absolute left-0 w-[46%] rounded-l-xl"
              style={{ top: `${(i / ports.length) * 100}%`, height: `${100 / ports.length}%` }}
            >
              <Handle type="target" position={Position.Left} id={'in-' + port.key} className="board-handle"
                data-port-kind={port.mask ? 'mask' : port.accepts[0]} isConnectable={!readOnly && !op.locked} aria-label={port.label + '输入 · ' + types}
                title={port.label + ' · ' + types + (readOnly ? '输入' : '输入，拖到空白处添加上游')} />
              <span
                className={cn(
                  'port-label pointer-events-none absolute right-[calc(100%+8px)] top-1/2 -translate-y-1/2 whitespace-nowrap rounded-xs border border-line bg-sheet px-1 py-px text-[10px] font-[620] opacity-0 transition-opacity group-hover:opacity-100',
                  need ? 'border-hot/60 text-hot opacity-100' : 'text-mute',
                )}
              >
                {port.label} <span className="port-tag" data-port-kind={port.mask ? 'mask' : port.accepts[0]}>{types}</span>{n > 1 ? ` ×${n}` : ''}
              </span>
            </div>
          )
        })}
        {spec.output !== 'score' && (
          <Handle type="source" position={Position.Right} id="out" isConnectable={!readOnly} className="board-handle" data-port-kind={output}
            aria-label={PORT_LABEL[output] + '输出'} title={PORT_LABEL[output] + (readOnly ? '输出' : '输出 · 拖到空白处添加下游')} />
        )}
        <span className="port-label pointer-events-none absolute left-[calc(100%+9px)] top-1/2 -translate-y-1/2 whitespace-nowrap rounded-sm border border-line bg-sheet px-1 py-0.5 text-[10px] opacity-0 group-hover:opacity-100">
          <span className="port-tag" data-port-kind={output}>{PORT_LABEL[output]}</span>
        </span>

        {reel ? <div className="min-w-0 flex-1">
          <div className="mb-1.5 flex h-5 items-center gap-1.5">
            <Scissors size={15} className="shrink-0 text-mark" />
            <div className="min-w-0 flex-1"><OpTitle op={op} /></div>
            <span className="shrink-0 text-[11px] tabular-nums text-mute">{t('镜头')} × {reel.length}{runtime > 0 && !running && ' · ' + +runtime.toFixed(2) + 's'}</span>
            {running && op.progress != null && <span className="text-[11px] tabular-nums">{Math.floor(op.progress)}%</span>}
            {op.status !== 'idle' && <StepStatus state={opState(op, stale)} label={status || opStateLabel(op, stale)} />}
          </div>
          <button type="button" className="nodrag relative flex h-9 w-full items-center gap-1.5 rounded-md bg-panel p-[3px] text-[11px] hover:ring-1 hover:ring-mark"
            aria-label={t('编辑时间轴')} title={t('编辑时间轴')} onClick={e => { e.stopPropagation(); openVideoStudio(op.id) }}>
            <span className="flex h-full min-w-0 flex-1 gap-[2px] overflow-hidden rounded">
              {reel.slice(0, 5).map((link, i) => {
                const shot = shotSource(link, getEl)
                const source = shot.video?.posterUrl ? shot.video : shot.image || shot.reference
                return <span key={i} className="grid min-w-0 flex-1 place-items-center overflow-hidden rounded-xs bg-sheet text-mute">
                  {source ? <Thumb el={source} className="h-[30px] w-full object-[50%_30%]" /> : <Film size={14} />}
                </span>
              })}
              {reel.length > 5 && <span className="self-center px-1 tabular-nums">+{reel.length - 5}</span>}
              {!reel.length && <span className="flex w-full items-center justify-center gap-1 rounded border border-dashed border-field-line text-mute"><Plus size={13} />{t('添加片段')}</span>}
            </span>
            <span className="flex h-full shrink-0 items-center gap-1 rounded bg-lime px-2 font-semibold text-lime-ink"><Play size={12} fill="currentColor" />{t('剪辑预览')}</span>
          </button>
          {op.status === 'error' && op.error && <div className="truncate text-[11px] text-hot" title={cleanError(op.error)}><GenerationFailure message={op.error} compact /></div>}
          {op.status === 'idle' && op.statusText && <div className="truncate text-[11px] text-hot">{publicStatusText(op.statusText)}</div>}
        </div> : <>
          {thumb
            ? <Thumb el={thumb} className="h-[49px] w-[47px] shrink-0 rounded-sm" />
            : (
              <span className={cn('grid h-[49px] w-[47px] shrink-0 place-items-center rounded-sm', spec.free ? 'border border-line text-mute' : 'bg-panel text-mark')}>
                <Icon className="size-[15px]" aria-hidden />
              </span>
            )}
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              <div className="min-w-0 flex-1">
                {readOnly ? <strong className="block truncate text-[13px] leading-[1.35]">{opTitle(op)}</strong> : <OpTitle op={op} />}
              </div>
              {op.skill && <span className="shrink-0 text-mark" title={t('技能') + ' · ' + op.skill.slug + ' v' + op.skill.version}>
                <BookOpen size={14} aria-label={t('技能')} />
              </span>}
            </div>
            <div className="truncate text-[11px] font-medium tracking-normal text-mute tabular-nums" title={tip}>{meta}{outs > 1 ? ` · ${outs} 个产出` : ''}</div>
            {missing.length > 0 && <div className="mt-0.5 truncate text-[11px] font-[620] text-hot">待连接：{missing.map((m) => m.label).join('、')}</div>}
            {op.status === 'error' && op.error && !missing.length && <div className="mt-0.5 truncate text-[11px] text-hot" title={cleanError(op.error)}><GenerationFailure message={op.error} compact /></div>}
            {op.status === 'idle' && op.statusText && !missing.length && <div className="mt-0.5 truncate text-[11px] text-hot" title={publicStatusText(op.statusText)}>{publicStatusText(op.statusText)}</div>}
            {hasPlan && !readOnly && <div className="mt-1"><PlanButton op={op} /></div>}
          </div>
          <span className="ml-auto shrink-0 self-center">
            {op.status === 'idle' && !op.awaiting
              ? <Chip>{status || '待运行'}</Chip>
              : <StepStatus state={opState(op, stale)} label={status || opStateLabel(op, stale)} />}
          </span>
        </>}
        {running && (
          <div className="absolute inset-x-[9px] bottom-1 h-[2px] overflow-hidden rounded-full bg-line">
            <div className="h-full rounded-full bg-lime transition-[width] duration-700" style={{ width: `${Math.max(6, op.progress ?? 6)}%` }} />
          </div>
        )}
      </div>
    </div>
  )
}

const fieldCls = 'nodrag nowheel block w-full rounded-md border border-field-line bg-field px-2 py-1.5 text-xs font-medium leading-relaxed placeholder:font-normal placeholder:text-faint focus:border-mark'

/**
 * Edit product sections, slide titles and bullets or document paragraphs in the node. Save to args.plan
 * so the backend renders the approved text without replanning.
 */
function PlanEditor({ op, bare }: { op: OpElement; bare?: boolean }) {
  const plan = op.args.plan as Record<string, any>
  const key = Array.isArray(plan.screens) ? 'screens' : Array.isArray(plan.slides) ? 'slides' : Array.isArray(plan.sections) ? 'sections' : null
  if (!key) return null
  const list: any[] = plan[key]
  const unit = key === 'screens' ? '屏' : key === 'slides' ? '页' : '节'
  // Merge delayed text edits into the latest canvas copy to avoid overwriting recent changes.
  const update = (i: number, patch: Record<string, any>) => {
    const cur = useBoardStore.getState().get(op.id)
    if (cur?.kind !== 'op') return
    const p = typeof cur.args.plan === 'object' && cur.args.plan ? cur.args.plan : plan
    const l: any[] = Array.isArray(p[key]) ? p[key] : []
    setArgs(cur, { plan: { ...p, [key]: l.map((x, j) => (j === i ? { ...x, ...patch } : x)) } })
  }
  const remove = (i: number) => setArgs(op, { plan: { ...plan, [key]: list.filter((_, j) => j !== i) } })
  const lines = (v: any) => (Array.isArray(v) ? v.join('\n') : '')
  const toLines = (t: string) => t.split('\n').map((x) => x.trim()).filter(Boolean)
  return (
    <div className={bare ? '' : 'rounded-lg border border-line p-3'}>
      <div className="mb-2 flex items-center justify-between text-xs">
        <span className="font-[620] text-editor-text">文案（{list.length} {unit}）</span>
        <button type="button" className="nodrag text-[11px] font-[620] text-mute hover:text-editor-text" title="丢掉这份文案，下次运行重新规划"
          onClick={() => setArgs(op, { plan: undefined, plan_key: undefined })}>重新规划</button>
      </div>
      <div className={cn('nowheel space-y-2.5 overflow-y-auto pr-0.5', bare ? 'max-h-[60vh]' : 'max-h-[360px]')}>
        {list.map((x, i) => (
          <div key={i} className="group/plan space-y-1 border-l-2 border-line pl-2">
            <div className="flex items-center gap-1.5 text-[11px] text-mute">
              <span className="mono">{String(i + 1).padStart(2, '0')}</span>
              <span className="truncate">{x.role || x.layout_label || x.layout || ''}</span>
              <button type="button" className="nodrag ml-auto hidden hover:text-hot group-hover/plan:block" onClick={() => remove(i)}>删除这{unit}</button>
            </div>
            {key === 'screens' && <>
              <DraftInput className={fieldCls} value={x.headline ?? ''} placeholder="标题" onKeyDown={(e) => e.stopPropagation()} onCommit={(v) => update(i, { headline: v })} />
              <DraftTextarea className={fieldCls} rows={2} value={x.copy ?? ''} placeholder="文案" onKeyDown={(e) => e.stopPropagation()} onCommit={(v) => update(i, { copy: v })} />
            </>}
            {key === 'slides' && <>
              <DraftInput className={fieldCls} value={x.title ?? ''} placeholder="标题" onKeyDown={(e) => e.stopPropagation()} onCommit={(v) => update(i, { title: v })} />
              {(x.subtitle || !x.bullets?.length) && <DraftInput className={fieldCls} value={x.subtitle ?? ''} placeholder="副标题" onKeyDown={(e) => e.stopPropagation()} onCommit={(v) => update(i, { subtitle: v })} />}
              {x.bullets?.length > 0 && <DraftTextarea className={fieldCls} rows={3} value={lines(x.bullets)} placeholder="要点，一行一条" onKeyDown={(e) => e.stopPropagation()} onCommit={(v) => update(i, { bullets: toLines(v) })} />}
            </>}
            {key === 'sections' && <>
              <DraftInput className={fieldCls} value={x.heading ?? ''} placeholder="标题" onKeyDown={(e) => e.stopPropagation()} onCommit={(v) => update(i, { heading: v })} />
              <DraftTextarea className={fieldCls} rows={3} value={lines(x.paragraphs)} placeholder="正文，一行一段" onKeyDown={(e) => e.stopPropagation()} onCommit={(v) => update(i, { paragraphs: toLines(v) })} />
            </>}
          </div>
        ))}
      </div>
      {op.awaiting && (
        <button type="button" className="nodrag mt-2.5 flex h-[35px] w-full items-center justify-center gap-2 rounded-md border border-lime bg-lime text-xs font-[650] text-lime-ink hover:brightness-[0.97]"
          onClick={() => void useStudioStore.getState().runDownstream(op.id)}>
          确认文案并出图 · {costLabel(estimateOpRun({ ...op, awaiting: false }, (id) => useBoardStore.getState().get(id)))}
        </button>
      )}
    </div>
  )
}
