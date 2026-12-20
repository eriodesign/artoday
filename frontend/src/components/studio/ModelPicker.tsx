import { DraftInput } from '@/components/ui/DraftField'
import { ModelIcon } from './ModelIcon'
import { useMemo, useState, type ReactNode } from 'react'
import { Check, ChevronDown, Layers, Search, Star, Zap } from 'lucide-react'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useEngineStore } from '@/stores/engine'
import {
  AUTO_MODEL,
  findModel,
  isDubbingModel,
  isLipsyncModel,
  isSpeechModel,
  isVoiceCloneModel,
  isVoiceDesignModel,
  modelDisplay,
  modelPriceLabel,
  type Modality,
  type ModelOption,
} from '@/lib/models'
import { automaticImageSize, imageCaps } from '@/lib/modelCaps'
import { cn } from '@/lib/utils'

interface Props {
  modalities: Modality[]
  /**
   * Single selection allows zero or one item, comparison allows up to maxSelect and an empty array
   * selects automatically.
   */
  value: string[]
  onChange: (codes: string[]) => void
  multiple?: boolean
  maxSelect?: number
  /** List only models with the required capabilities, such as tool calls or first and last frames. */
  filter?: (m: ModelOption) => boolean
  resolution?: string
  references?: number
  seconds?: number
  showPrice?: boolean
  autoLabel?: string
  autoHint?: string
  align?: 'start' | 'center' | 'end'
  side?: 'top' | 'bottom'
  trigger?: ReactNode
  fieldLabel?: string
  className?: string
}

function Badge({ children, tone = 'muted' }: { children: ReactNode; tone?: 'muted' | 'brand' | 'warn' }) {
  return (
    <span
      className={cn(
        'inline-flex w-fit items-center rounded-xs border px-1 py-px text-[10px] font-[620] leading-4',
        tone === 'brand' && 'border-transparent bg-lime/45 text-mark',
        tone === 'warn' && 'border-line text-hot',
        tone === 'muted' && 'border-line text-mute',
      )}
    >
      {children}
    </span>
  )
}

export function OfficialStar() {
  return (
    <span role="img" aria-label="官方" className="inline-flex size-4 shrink-0 items-center justify-center rounded bg-emerald-100 text-emerald-700">
      <Star aria-hidden size={11} fill="currentColor" strokeWidth={1.5} />
    </span>
  )
}

export function ModelBadges({ m }: { m: ModelOption }) {
  const caps = m.modality === 'image' ? imageCaps(m) : null
  return (
    <>
      {caps?.flagship && <Badge tone="brand">推荐</Badge>}
      {m.routeRole && <Badge>{m.routeRole}</Badge>}
      {m.fast && <Badge><Zap className="mr-0.5 inline size-2.5" />极速</Badge>}
      {m.modality === 'image' && m.maxRefs > 1 && <Badge>参考图 ≤{m.maxRefs}</Badge>}
      {caps && (automaticImageSize(m.code) ? <Badge>自动尺寸</Badge> : <Badge>最高 {caps.resolutions[caps.resolutions.length - 1]}</Badge>)}
      {caps?.text && <Badge>文字渲染</Badge>}
      {caps && caps.aspects.length > 10 && <Badge>{caps.aspects.length} 种画幅</Badge>}
      {m.modality === 'video' && m.requiresImage && <Badge tone="warn">需首帧</Badge>}
      {m.modality === 'video' && m.endFrame && <Badge tone="brand">首尾帧</Badge>}
      {isSpeechModel(m) && <Badge tone="brand">语音合成</Badge>}
      {isVoiceCloneModel(m) && <Badge tone="brand">音色克隆</Badge>}
      {isVoiceDesignModel(m) && <Badge tone="brand">人设捏音色</Badge>}
      {isLipsyncModel(m) && <Badge tone="brand">{m.capabilities?.includes('lipsync_avatar') ? '数字人口型' : '口型同步'}</Badge>}
      {isDubbingModel(m) && <Badge tone="brand">{m.modality === 'audio' ? '音频配音' : '视频配音'}</Badge>}
      {(m.modality === 'text' || m.modality === 'vision') && m.tools && <Badge tone="brand">工具调用</Badge>}
      {m.vision && m.modality !== 'image' && m.routeRole !== '识图' && <Badge>识图</Badge>}
    </>
  )
}

export function ModelPicker({
  modalities, value, onChange, multiple, maxSelect = 4, filter, autoLabel = '自动', autoHint = '由引擎选择默认模型',
  align = 'start', side = 'top', trigger, fieldLabel, className, resolution = '', references = 0, seconds = 5, showPrice,
}: Props) {
  const allModels = useEngineStore((s) => s.models)
  const [open, setOpen] = useState(false)
  const [q, setQ] = useState('')

  const models = useMemo(
    () => allModels.filter((m) => modalities.includes(m.modality)
      && (filter ? filter(m) : !(m.modality === 'video' && (isLipsyncModel(m) || isDubbingModel(m))))
      && !(references > 0 && /^(?:sx-)?anima-v1$/i.test(m.code)))
      .filter((m, i, list) => list.findIndex((x) => x.code === m.code) === i),
    [allModels, modalities, filter, references],
  )
  const groups = useMemo(() => {
    const kw = q.trim().toLowerCase()
    const list = kw
      ? models.filter((m) => {
          const terms = [m.label, m.brand, m.variant, m.routeRole, m.modality === 'vision' ? '识图' : ''].join(' ').toLowerCase()
          return kw.split(/\s+/).every((word) => terms.includes(word))
        })
      : models
    const map = new Map<string, ModelOption[]>()
    // Pin Nano Banana 3 and Pro separately.
    const flagship = kw ? [] : list.filter((m) => m.modality === 'image' && imageCaps(m).flagship)
    if (flagship.length) map.set('推荐', flagship)
    for (const m of list) {
      if (flagship.includes(m)) continue
      const arr = map.get(m.brand) ?? []
      arr.push(m)
      map.set(m.brand, arr)
    }
    return [...map.entries()]
  }, [models, q])

  const selected = value.map((c) => findModel(allModels, c)).filter(Boolean) as ModelOption[]
  const summary = selected.length === 0
    ? autoLabel
    : selected.length === 1
      ? modelDisplay(selected[0])
      : `${selected.length} 个模型对比`

  const pricing = (m: ModelOption) => {
    if (m.modality === 'image' && automaticImageSize(m.code)) return modelPriceLabel(m, '', seconds, references)
    const allowed = m.modality === 'image' ? imageCaps(m).resolutions : []
    const tier = allowed.length && !allowed.some((v) => v === resolution)
      ? (allowed.includes('2K') ? '2K' : allowed[0]) : resolution
    const label = modelPriceLabel(m, tier, seconds, references)
    return m.modality === 'image' ? tier + ' · ' + label : label
  }

  const toggle = (code: string) => {
    if (code === AUTO_MODEL) {
      onChange([])
      if (!multiple) setOpen(false)
      return
    }
    if (!multiple) {
      onChange([code])
      setOpen(false)
      return
    }
    if (value.includes(code)) onChange(value.filter((c) => c !== code))
    else if (value.length < maxSelect) onChange([...value, code])
  }

  return (
    <Popover open={open} onOpenChange={(next) => { setOpen(next); if (next) setQ('') }}>
      <PopoverTrigger asChild>
        {trigger ?? (
          <button
            type="button"
            aria-label={fieldLabel && fieldLabel + ' · ' + summary}
            title={fieldLabel && summary}
            className={cn(
              'flex h-7 max-w-[200px] items-center gap-1 rounded-md px-2 text-xs font-[620] text-editor-text hover:bg-panel',
              fieldLabel && 'h-[39px] w-full min-w-0 max-w-none gap-2 border border-field-line bg-field px-2.5 text-left text-[13px] font-medium focus-visible:border-mark data-[state=open]:border-mark',
              className,
            )}
          >
            {selected.length > 1 ? <Layers className="size-3.5 text-mark" /> : <ModelIcon code={selected[0]?.id || value[0]} brand={selected[0]?.brand} size={15} />}
            <span className={fieldLabel ? 'min-w-0 truncate' : 'truncate'}>{summary}</span>
            {selected.length === 1 && selected[0].official && <OfficialStar />}
            {showPrice && selected.length === 1 && <span className="ml-auto shrink-0 text-[11px] text-mute">{pricing(selected[0])}</span>}
            <ChevronDown className={cn('size-3 shrink-0 text-mute', fieldLabel && 'ml-auto size-3.5')} />
          </button>
        )}
      </PopoverTrigger>
      <PopoverContent align={align} side={side} sideOffset={8} collisionPadding={10}
        className={cn('pointer-events-auto z-[70] flex max-h-[var(--radix-popover-content-available-height)] flex-col overflow-hidden rounded-xl p-0',
          fieldLabel ? 'w-[min(max(280px,var(--radix-popover-trigger-width)),calc(100vw-20px))]' : 'w-[min(410px,calc(100vw-24px))]')}>
        <div className="p-2 pb-1.5">
          <label className="flex items-center gap-[7px] rounded-md border border-line bg-panel px-[9px] py-1.5 text-mute focus-within:border-mark">
            <Search className="size-[15px] shrink-0" />
            <DraftInput
              autoFocus
              value={q}
              onCommit={setQ}
              placeholder="搜索模型或厂商"
              className="h-5 min-w-0 flex-1 bg-transparent text-[13px] text-editor-text placeholder:text-faint"
            />
            {multiple && <span className="shrink-0 text-[10px]">{`多选对比 ≤${maxSelect}`}</span>}
          </label>
        </div>
        {modalities.includes('image') && <p className="px-3 pb-1 text-[11px] text-mute">
          每张预估 · {references ? '按 ' + references + ' 张参考图计算' : '不含参考图费用'} · 按实际用量结算
        </p>}
        <div className="min-h-0 max-h-[380px] overflow-y-auto overscroll-contain p-1.5">
          <button
            type="button"
            onClick={() => toggle(AUTO_MODEL)}
            className={cn('flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-panel', value.length === 0 && 'bg-panel')}
          >
            <ModelIcon size={16} />
            <div className="min-w-0 flex-1">
              <div className="text-xs font-[650]">{autoLabel}</div>
              <div className="text-[11px] text-mute">{autoHint}</div>
            </div>
            {value.length === 0 && <Check className="size-3.5 text-mark" />}
          </button>
          {groups.length === 0 && (
            <div className="px-2 py-6 text-center text-xs text-mute">
              {models.length === 0 ? '暂无可用模型，请联系平台管理员' : '没有匹配的模型'}
            </div>
          )}
          {groups.map(([brand, list]) => (
            <div key={brand} className="mt-1.5">
              <div className="px-2 pb-1 pt-0.5 text-[11px] font-[650] text-mute">{brand}</div>
              {list.map((m) => {
                const on = value.includes(m.code)
                return (
                  <button
                    key={`${brand}:${m.code}`}
                    type="button"
                    aria-pressed={on}
                    title={modelDisplay(m) + ' · ' + pricing(m)}
                    onClick={() => toggle(m.code)}
                    className={cn('flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left hover:bg-panel', on && 'bg-panel')}
                  >
                    <span
                      className={cn(
                        'mt-0.5 flex size-3.5 shrink-0 items-center justify-center rounded border',
                        multiple ? 'rounded' : 'rounded-full',
                        on ? 'border-mark bg-lime text-lime-ink' : 'border-line',
                      )}
                    >
                      {on && <Check className="size-2.5" />}
                    </span>
                    <ModelIcon code={m.id || m.code} brand={m.brand} size={17} />
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-xs font-[650] break-words">{m.label}{m.variant && ' · ' + m.variant}</span>
                        {m.official && <OfficialStar />}
                      </div>
                      <div className="mt-0.5 flex flex-wrap gap-1"><ModelBadges m={m} /></div>
                    </div>
                    <span className="shrink-0 pt-0.5 text-right text-[11px] font-[620] tabular-nums">{pricing(m)}</span>
                  </button>
                )
              })}
            </div>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  )
}
