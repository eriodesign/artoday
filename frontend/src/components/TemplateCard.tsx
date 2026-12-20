import { imageSrc } from '@/lib/imageUrl'
import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { ArrowRight, Play } from 'lucide-react'
import type { Recipe } from '@/lib/recipes'
import { RECIPE_EXAMPLES, recipeOutputs, type OutputSpec, type RecipeExample } from '@/lib/recipeExamples'
import { costLabel, estimateTool } from '@/lib/cost'
import { cn } from '@/lib/utils'

/** Estimate each node per image and multiply by the number of inputs on batch ports. */
export function recipeCost(r: Recipe) {
  let usd = 0
  let calls = 0
  for (const n of r.nodes) {
    const c = estimateTool(n.tool, n.args, 1, true)
    usd += c.usd
    calls += c.calls
  }
  return { usd, calls }
}

const HATCH = 'rounded-xs border border-dashed border-line bg-[repeating-linear-gradient(130deg,transparent_0_6px,rgb(var(--c-editor-text)/0.05)_6px_7px)]'

/**
 * Draw a placeholder from the output count, aspect ratio and media type. Container units keep it within
 * the parent even in narrow grids.
 */
export function OutputSketch({ specs, max = 4, className }: { specs: OutputSpec[]; max?: number; className?: string }) {
  const boxes: Array<{ spec: OutputSpec }> = []
  for (const s of specs) for (let i = 0; i < Math.min(s.count, max) && boxes.length < max; i++) boxes.push({ spec: s })
  const n = Math.max(1, boxes.length)
  const more = specs.reduce((k, s) => k + s.count, 0) > boxes.length
  const gaps = (n - 1) * 4 + (more ? 12 : 0)
  return (
    <div className={cn('h-full w-full', className)} style={{ containerType: 'size' }}>
      <div className="flex h-full w-full items-center justify-center gap-1">
        {boxes.map(({ spec }, bi) => {
          const a = spec.kind === 'long' ? 1 / 3.2 : spec.aspect
          const hFrac = spec.kind === 'long' ? 1 : a >= 1.4 ? 0.5 : n > 2 ? 0.72 : n === 2 ? 0.86 : 1
          return (
            <div key={bi} className={cn('relative flex shrink-0 flex-col', HATCH)}
              style={{ width: `min(calc((100cqw - ${gaps}px) / ${n}), calc(${hFrac * 100}cqh * ${a.toFixed(4)}))`, aspectRatio: a.toFixed(4) }}>
              {spec.kind === 'long' && Array.from({ length: Math.max(0, (spec.sections ?? 3) - 1) }).map((_, k) => (
                <span key={k} className="absolute inset-x-0 border-t border-dashed border-line" style={{ top: `${((k + 1) * 100) / (spec.sections ?? 3)}%` }} />
              ))}
              {spec.kind === 'video' && <Play className="m-auto size-3.5 text-mute" />}
              {(spec.kind === 'text' || spec.kind === 'doc' || spec.kind === 'slides') && (
                <span className="m-auto flex w-3/5 flex-col gap-1">
                  <span className="h-px bg-mute/50" /><span className="h-px w-4/5 bg-mute/40" /><span className="h-px w-3/5 bg-mute/30" />
                </span>
              )}
            </div>
          )
        })}
        {more && <span className="w-2 shrink-0 font-mono text-[11px] text-mute">…</span>}
      </div>
    </div>
  )
}

function Thumbs({ urls, top }: { urls: string[]; top?: boolean }) {
  const shown = urls.slice(0, urls.length > 2 ? 3 : 2)
  const n = shown.length
  return (
    <div className="h-full w-full" style={{ containerType: 'size' }}>
      <div className="flex h-full w-full items-center justify-center gap-1">
        {shown.map((u, i) => (
          <img key={`${i}-${u}`} src={imageSrc(u, 480)} alt="" loading="lazy"
            style={{ width: `min(calc((100cqw - ${(n - 1) * 4}px) / ${n}), calc(100cqh * 0.75))`, aspectRatio: '3 / 4' }}
            className={cn('shrink-0 rounded-[3px] bg-sheet object-cover', top && 'object-top')} />
        ))}
      </div>
    </div>
  )
}

/**
 * Show actual input and output samples when available, or label the input and diagram the expected
 * output.
 */
export function ExampleStrip({ example, inputs, outputs, height = 112, fill }: { example?: RecipeExample; inputs: string[]; outputs: OutputSpec[]; height?: number; fill?: boolean }) {
  const box = fill ? { height: '100%' } : { height }
  const longOut = outputs[0]?.kind === 'long'
  const left = example?.inputs.length
    ? <Thumbs urls={example.inputs} />
    : (
      <div className="flex h-full min-w-0 flex-col items-center justify-center gap-1 text-center">
        {inputs.length ? inputs.slice(0, 2).map((l) => (
          <span key={l} className="max-w-full truncate rounded-sm border border-line bg-sheet px-1.5 py-0.5 text-[11px] font-[620] text-mute">{l}</span>
        )) : <span className="px-1 text-[11px] leading-snug text-mute">一段文字</span>}
      </div>
    )
  const right = example?.outputs.length
    ? <Thumbs urls={example.outputs} top={longOut} />
    : <OutputSketch specs={outputs} max={!fill && height < 100 ? 2 : 4} />
  if (example && !example.inputs.length) {
    return <div className="bg-panel p-2" style={box}>{right}</div>
  }
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_14px_minmax(0,1fr)] gap-1 bg-panel p-2" style={box}>
      {left}
      <ArrowRight className="size-3 self-center text-mute" />
      {right}
    </div>
  )
}

export interface TemplateCardProps {
  title: string
  desc: string
  cost?: string
  meta?: ReactNode
  example?: RecipeExample
  inputs: string[]
  outputs: OutputSpec[]
  to?: string
  onClick?: () => void
  stripHeight?: number
  className?: string
  /** Upper-right card label, such as a recommendation. */
  badge?: ReactNode
}

/**
 * Shared template card for the home page, app library and canvas. Show a sample or diagram above the
 * title, estimate, description, inputs and step count.
 */
export function TemplateCard({ title, desc, cost, meta, example, inputs, outputs, to, onClick, stripHeight, className, badge }: TemplateCardProps) {
  const body = (
    <>
      <ExampleStrip example={example} inputs={inputs} outputs={outputs} height={stripHeight} />
      <div className="flex min-h-0 flex-1 flex-col gap-1 px-3 pb-3 pt-2.5">
        <div className="flex items-baseline gap-2">
          <span className="min-w-0 flex-1 truncate text-[15px] font-bold">{title}</span>
          {badge}
          {cost && <span className="mono shrink-0 text-mute">{cost}</span>}
        </div>
        <p className="line-clamp-2 text-xs leading-[1.55] text-mute">{desc}</p>
        {meta && <div className="mono mt-auto pt-1 text-faint">{meta}</div>}
      </div>
    </>
  )
  const cls = cn('group flex min-w-0 flex-col overflow-hidden rounded-xl border border-line bg-sheet text-left transition-colors hover:border-mark', className)
  return to
    ? <Link to={to} className={cls}>{body}</Link>
    : <button type="button" onClick={onClick} className={cls}>{body}</button>
}

/** Card properties for a workflow template. */
export function recipeCardProps(r: Recipe): Pick<TemplateCardProps, 'title' | 'desc' | 'cost' | 'meta' | 'example' | 'inputs' | 'outputs'> {
  const inputs = r.inputs.map((i) => i.label.replace(/（可选）/, ''))
  const outputs = recipeOutputs(r)
  return {
    title: r.name,
    desc: r.desc,
    cost: costLabel(recipeCost(r)),
    meta: `${inputs.length ? inputs.join(' + ') : '从文字开始'} · ${r.nodes.length} 步`,
    example: RECIPE_EXAMPLES[r.id],
    inputs,
    outputs,
  }
}
