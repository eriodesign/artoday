import { useT } from '@/stores/locale'
import { imageSrc } from '@/lib/imageUrl'
import { useEffect, useMemo, useState } from 'react'
import { MoreHorizontal, Workflow } from 'lucide-react'
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { StepStatus } from '@/components/ui/status'
import { useBoardStore } from '@/stores/board'
import { useStudioUi } from '@/stores/studioUi'
import { OP_BY_TOOL, isStale, opTitle } from '@/lib/opNodes'
import { buildFlowIndex, visibleInDesign } from '@/lib/flowIndex'
import { formatCost } from '@/lib/models'
import { cleanError } from '@/lib/brand'
import { cn } from '@/lib/utils'
import type { BoardElement, OpElement } from '@/types/board'
import { OpBody, OpMenuItems } from './OpNode'
import { LayerProperties } from './LayersPanel'
import { opState } from './shell/RunHistory'

/**
 * Properties follows the canvas selection. An output shows provenance, parameters, retries, quality and
 * layer settings. Nodes show parameters. An empty selection shows project totals, cost and recent steps.
 */
export function PropertiesPanel() {
  const t = useT()
  const elements = useBoardStore((s) => s.elements)
  const selectedIds = useBoardStore((s) => s.selectedIds)
  const byId = useMemo(() => new Map(elements.map((e) => [e.id, e])), [elements])
  const index = useMemo(() => buildFlowIndex(elements), [elements])
  const sel = selectedIds.map((id) => byId.get(id)).filter((e): e is BoardElement => !!e && e.kind !== 'pending')
  // Show new hidden canvas steps here before their first run so users can edit settings, inspect costs and run them.
  const inspectOpId = useStudioUi((s) => s.inspectOpId)
  const pinned = inspectOpId ? byId.get(inspectOpId) : undefined
  const fresh = pinned?.kind === 'op' && pinned.outputIds.length === 0 && (sel.length === 0 || pinned.inputs.some((i) => selectedIds.includes(i.elementId))) ? pinned : undefined
  if (fresh) {
    return (
      <Scroll>
        <h3 className="mb-1 mt-0.5 text-[15px] font-bold">新建的步骤</h3>
        <p className="mb-3 text-xs text-mute">填好参数后运行，结果会排在素材旁边。</p>
        <StepCard op={fresh} byId={byId} />
      </Scroll>
    )
  }

  if (sel.length === 0) return <Overview elements={elements} byId={byId} />
  if (sel.length > 1) {
    return (
      <Scroll>
        <h3 className="mb-2 mt-0.5 text-[15px] font-bold">已选 {sel.length} 项</h3>
        <Block title="对齐与图层"><LayerProperties sel={sel.filter((e) => e.kind !== 'op')} /></Block>
      </Scroll>
    )
  }
  const one = sel[0]
  if (one.kind === 'film') {
    const plans = [one.plan, ...one.chapters ?? []]
    return <Scroll>
      <Block title="影视工作台" meta={one.plan.ratio}>
        <h3 className="truncate text-sm font-semibold">{one.plan.title || '未命名短剧'}</h3>
        {plans.map((plan, i) => <div key={i} className="space-y-1 border-t border-line py-2 text-xs">
          <p className="truncate">EP {String(i + 1).padStart(2, '0')} · {plan.episodeName || plan.title || '未命名短剧'}</p>
          <p className="text-mute">{t('角色')} {plan.cast.length}　{t('场景')} {plan.sets.length}　{t('道具')} {plan.props?.length ?? 0}</p>
        </div>)}
      </Block>
      <Block title="对齐与图层"><LayerProperties sel={[one]} /></Block>
    </Scroll>
  }
  if (one.kind === 'op') {
    return (
      <Scroll>
        <StepCard op={one} byId={byId} />
      </Scroll>
    )
  }
  return <ElementProps key={one.id} el={one} chain={index.chain(one.id)} byId={byId} />
}

function Scroll({ children }: { children: React.ReactNode }) {
  return <div className="h-full overflow-y-auto px-[14px] pb-6 pt-0.5 [scrollbar-width:thin]">{children}</div>
}

function ElementProps({ el, chain, byId }: { el: BoardElement; chain: OpElement[]; byId: Map<string, BoardElement> }) {
  const producer = chain[chain.length - 1]
  const [active, setActive] = useState<string | undefined>(producer?.id)
  useEffect(() => { setActive(producer?.id) }, [producer?.id])
  const activeOp = chain.find((o) => o.id === active) ?? producer
  const spent = chain.reduce((n, o) => n + (o.costUsd ?? 0), 0)
  const qa = 'meta' in el ? el.meta?.qa : undefined
  const dims = el.kind === 'image' && el.naturalW ? `${el.naturalW} × ${el.naturalH}` : `${Math.round(el.w)} × ${Math.round(el.h)}`
  const kind = el.kind === 'image' ? '图片' : el.kind === 'video' ? '视频' : el.kind === 'text' ? '文本' : el.kind === 'frame' ? '画板' : ''
  const meta = 'meta' in el ? el.meta : undefined
  const spec = [meta?.aspectRatio, meta?.resolution, meta?.duration ? `${meta.duration} 秒` : null].filter(Boolean).join(' · ')
  const preview = el.kind === 'image' ? el.url : el.kind === 'video' ? el.posterUrl : undefined

  return (
    <Scroll>
      <h3 className="mb-2 mt-0.5 truncate text-[15px] font-bold">{el.name || el.label || kind}</h3>
      {preview && (
        <div className="overflow-hidden rounded-md border border-line bg-panel">
          <img src={imageSrc(preview, 480)} alt="" className={cn('block max-h-[212px] w-full object-cover', el.kind === 'image' && el.meta?.transparent && 'studio-checker object-contain')} style={{ objectPosition: '50% 25%' }} draggable={false} />
        </div>
      )}
      <dl className="my-3.5 grid grid-cols-[minmax(84px,112px)_minmax(0,1fr)] gap-x-2 gap-y-1.5 text-xs">
        <dt className="text-mute">状态</dt>
        <dd className="m-0">{producer ? <StepStatus state={opState(producer)} label={producer.status === 'success' ? '已生成' : undefined} /> : '参考素材'}</dd>
        <dt className="text-mute">来源</dt>
        <dd className="m-0">{producer ? `${chain.length} 步生成${spent > 0 ? ` · ${formatCost(spent)}` : ''}` : '上传 / 手动添加'}</dd>
        <dt className="text-mute">输出规格</dt>
        <dd className="m-0 font-mono text-[11px]">{spec ? `${spec} · ` : ''}{dims}</dd>
        {el.label && <><dt className="text-mute">引用名</dt><dd className="m-0">@{el.label}</dd></>}
      </dl>

      {chain.length > 0 ? (
        <Block title="来源" meta={`${chain.length} 步`}>
          {chain.length > 1 && (
            <div className="-mx-1 mb-3 flex items-center gap-1 overflow-x-auto px-1 pb-1">
              {chain.map((o, i) => {
                const out = latestOutput(o, byId)
                const on = o.id === activeOp?.id
                return (
                  <div key={o.id} className="flex items-center gap-1">
                    {i > 0 && <span className="text-[11px] text-faint">›</span>}
                    <button type="button" title={opTitle(o)} onClick={() => setActive(o.id)} className="relative shrink-0">
                      <span className={cn('block h-[52px] w-10 overflow-hidden rounded-[3px] bg-panel', on ? 'outline-2 outline-offset-2 outline-mark' : 'photo-edge')}>
                        {out ? <Thumb el={out} className="h-full w-full" /> : <StepIcon op={o} />}
                      </span>
                      <span className="mono absolute left-0.5 top-0.5 rounded-[2px] bg-sheet/90 px-1 text-[9px] text-editor-text">{String(i + 1).padStart(2, '0')}</span>
                    </button>
                  </div>
                )
              })}
            </div>
          )}
          {activeOp && <StepCard op={activeOp} byId={byId} />}
        </Block>
      ) : (
        <p className="text-xs leading-[1.6] text-mute">这是上传或手动添加的素材，没有生成步骤。用画布上的工具条处理它，或者「接入流程」把它连到节点上。</p>
      )}

      {qa && (
        <Block title="质检" meta={qa.best ? '这一组里最佳' : undefined}>
          <dl className="grid grid-cols-3">
            {([['还原度', qa.fidelity], ['主体保持', qa.identity], ['真实感', qa.realism]] as const).map(([k, v]) => (
              <div key={k}><dt className="text-[11px] text-mute">{k}</dt><dd className="m-0 mt-0.5 font-mono text-[18px] leading-none">{Number(v).toFixed(1)}</dd></div>
            ))}
          </dl>
        </Block>
      )}

      <Block title="图层"><LayerProperties sel={[el]} /></Block>
    </Scroll>
  )
}

/**
 * A step card combines the model or local label and menu with OpBody for parameters, execution and
 * versions.
 */
function StepCard({ op, byId }: { op: OpElement; byId: Map<string, BoardElement> }) {
  const spec = OP_BY_TOOL[op.tool]
  const stale = isStale(op, (x) => byId.get(x))
  return (
    <div className="overflow-hidden rounded-lg border border-line bg-sheet">
      <div className="flex items-center gap-2 px-2.5 py-2">
        <StepIcon op={op} small />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 text-xs font-[650]">
            <span className="truncate">{opTitle(op)}</span>
            {stale && op.status !== 'running' && <span className="shrink-0 text-[11px] font-normal text-hot">已改动</span>}
          </div>
        </div>
        <span className="mono shrink-0 text-mute">{spec?.free ? '本地 · 免费' : '模型'}</span>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button type="button" className="grid size-7 place-items-center rounded-md text-mute hover:bg-panel hover:text-editor-text" aria-label="这一步的更多操作">
              <MoreHorizontal className="size-[15px]" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="min-w-[180px]"><OpMenuItems op={op} /></DropdownMenuContent>
        </DropdownMenu>
      </div>
      <OpBody op={op} inCanvas={false} />
      <button
        type="button"
        onClick={() => {
          useBoardStore.getState().setSelection([op.id])
          useBoardStore.getState().focus([op.id, ...op.outputIds])
        }}
        className="flex w-full items-center gap-1.5 border-t border-line px-2.5 py-2 text-[11px] font-[650] text-mute hover:text-editor-text"
      >
        <Workflow className="size-3.5" />在节点工作流中查看这一步和上下游
      </button>
    </div>
  )
}

function Overview({ elements, byId }: { elements: BoardElement[]; byId: Map<string, BoardElement> }) {
  const index = useMemo(() => buildFlowIndex(elements), [elements])
  const ops = elements.filter((e): e is OpElement => e.kind === 'op')
  const works = elements.filter((e) => e.kind !== 'frame' && e.kind !== 'pending' && visibleInDesign(e, index)).length
  const spent = ops.reduce((n, o) => n + (o.costUsd ?? 0), 0)
  const recent = ops.slice(-10).reverse()
  return (
    <Scroll>
      <h3 className="mb-1 mt-0.5 text-[15px] font-bold">项目</h3>
      <p className="text-xs leading-[1.6] text-mute">选中画布上的作品，这里会显示它怎么来的、参数、质检和图层属性。</p>
      <dl className="mt-3.5 grid grid-cols-3 rounded-lg border border-line bg-sheet">
        {([['作品', String(works)], ['生成步骤', String(ops.length)], ['已花费', formatCost(spent, false)]] as const).map(([k, v], i) => (
          <div key={k} className={cn('px-2.5 py-2', i > 0 && 'border-l border-line')}>
            <dt className="text-[11px] text-mute">{k}</dt>
            <dd className="m-0 mt-0.5 font-mono text-[18px] leading-none tracking-[-0.02em]">{v}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-1 text-right text-[10px] text-faint">花费单位：积分</p>
      {recent.length > 0 && (
        <Block title="最近的步骤">
          <div className="-mx-1.5 grid gap-[3px]">
            {recent.map((o) => {
              const out = latestOutput(o, byId)
              return (
                <button
                  key={o.id}
                  type="button"
                  onClick={() => {
                    const st = useBoardStore.getState()
                    const target = out && !index.intermediate.has(out.id) ? out.id : o.id
                    st.setSelection([target])
                    st.focus([target], true)
                  }}
                  className="flex w-full items-center gap-2.5 rounded-sm px-1.5 py-1.5 text-left hover:bg-panel"
                >
                  <span className="flex h-9 w-7 shrink-0 items-center justify-center overflow-hidden rounded-[3px] bg-panel">{out ? <Thumb el={out} className="h-full w-full" /> : <StepIcon op={o} />}</span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-xs font-[650]">{opTitle(o)}</span>
                    <span className={cn('block truncate text-[11px]', o.status === 'error' ? 'text-hot' : 'text-mute')}>
                      {o.status === 'error' ? cleanError(o.error) : out?.label ? `产出 ${out.label}${o.costUsd ? ` · ${formatCost(o.costUsd)}` : ''}` : '未运行'}
                    </span>
                  </span>
                  {o.status !== 'idle' && <StepStatus state={opState(o)} />}
                </button>
              )
            })}
          </div>
        </Block>
      )}
    </Scroll>
  )
}

function Block({ title, meta, children }: { title: string; meta?: string; children: React.ReactNode }) {
  return (
    <section className="mt-5 border-t border-line pt-3">
      <div className="mb-2.5 flex items-baseline justify-between">
        <h4 className="text-xs font-[650]">{title}</h4>
        {meta && <span className="mono text-mute">{meta}</span>}
      </div>
      {children}
    </section>
  )
}

function latestOutput(op: OpElement, byId: Map<string, BoardElement>) {
  for (let i = op.outputIds.length - 1; i >= 0; i--) {
    const e = byId.get(op.outputIds[i])
    if (e) return e
  }
  return undefined
}

function Thumb({ el, className }: { el: BoardElement; className?: string }) {
  if (el.kind === 'image') return <img src={imageSrc(el.url, 128)} alt="" className={cn('shrink-0 bg-panel object-cover', className)} />
  if (el.kind === 'video') return el.posterUrl ? <img src={imageSrc(el.posterUrl, 128)} alt="" className={cn('shrink-0 object-cover', className)} /> : <span className={cn('block shrink-0 bg-panel', className)} />
  if (el.kind === 'text') return <span className={cn('flex shrink-0 items-center justify-center bg-panel text-[10px] text-mute', className)}>文本</span>
  return <span className={cn('block shrink-0 bg-panel', className)} />
}

/** Use a lime icon on a dark square for model calls and an outline for local steps. */
function StepIcon({ op, small }: { op: OpElement; small?: boolean }) {
  const spec = OP_BY_TOOL[op.tool]
  const Icon = spec?.icon
  return (
    <span className={cn('flex shrink-0 items-center justify-center rounded-sm', small ? 'size-6' : 'h-full w-full', spec?.free ? 'border border-line bg-panel text-editor-text' : 'bg-onyx text-lime')}>
      {Icon && <Icon className="size-3.5" />}
    </span>
  )
}
