import { ScrubField } from '@/components/ui/ScrubField'
import { useId, useRef, useState, type PointerEvent } from 'react'
import { Redo2, Undo2 } from 'lucide-react'
import { curvePresets, curveTable, curveX, validCurve } from '@/lib/toneCurve'
import { imageSrc } from '@/lib/imageUrl'

const labels = ['黑场', '阴影', '中间调', '高光', '白场']

export function CurveTransfer({ id, y }: { id: string; y: number[] }) {
  const table = curveTable(y).map(n => n / 255).join(' ')
  return <filter id={id} colorInterpolationFilters="sRGB">
    <feComponentTransfer>
      <feFuncR type="table" tableValues={table} />
      <feFuncG type="table" tableValues={table} />
      <feFuncB type="table" tableValues={table} />
    </feComponentTransfer>
  </filter>
}

export function CurveEditor({ value, change, sources }: {
  value: number[]
  change: (next: number[]) => void
  sources: string[]
}) {
  const filter = 'tone' + useId().replaceAll(':', '')
  const [photo, selectPhoto] = useState(0)
  const [original, compare] = useState(false)
  const [point, selectPoint] = useState(2)
  const [past, savePast] = useState<number[][]>([])
  const [future, saveFuture] = useState<number[][]>([])
  const [draft, setDraft] = useState<number[]>()
  const dragging = useRef<number | undefined>(undefined)
  const current = validCurve(value) ? value : curveX
  const y = draft ?? current
  const selected = Math.min(photo, sources.length - 1)
  const remember = () => {
    savePast([...past.slice(-39), current])
    saveFuture([])
  }
  const commit = (next: number[]) => {
    if (current.every((v, i) => next[i] === v)) return
    remember()
    change(next)
  }
  const drag = (e: PointerEvent<SVGSVGElement>, start = false) => {
    const rect = e.currentTarget.getBoundingClientRect()
    if (start) {
      if (e.button !== 0 || !e.isPrimary) return
      e.currentTarget.setPointerCapture(e.pointerId)
      const x = (e.clientX - rect.left) / rect.width * 275 - 10
      dragging.current = Math.max(0, Math.min(4, Math.round(x / 64)))
      selectPoint(dragging.current)
    }
    if (!e.currentTarget.hasPointerCapture(e.pointerId) || dragging.current == null) return
    const level = Math.max(0, Math.min(255, Math.round(265 - (e.clientY - rect.top) / rect.height * 275)))
    const next = current.map((v, i) => i === dragging.current ? level : v)
    if (e.type === 'pointerup') {
      dragging.current = undefined
      setDraft(undefined)
      commit(next)
    } else setDraft(next)
  }
  return <section data-field="curve" className="nodrag nopan space-y-3 text-xs" aria-label="明暗曲线">
    <div className="flex items-center gap-2">
      <b className="mr-auto text-sm">明暗曲线</b>
      <button type="button" aria-label="撤销调色" disabled={!past.length} className="p-1 disabled:opacity-30"
        onClick={() => { change(past.at(-1)!); savePast(past.slice(0, -1)); saveFuture([...future, current]) }}><Undo2 size={16} /></button>
      <button type="button" aria-label="重做调色" disabled={!future.length} className="p-1 disabled:opacity-30"
        onClick={() => { change(future.at(-1)!); saveFuture(future.slice(0, -1)); savePast([...past, current]) }}><Redo2 size={16} /></button>
    </div>
    <div className="flex items-center gap-2">
      <svg className="aspect-square min-w-0 flex-1 touch-none cursor-crosshair rounded-lg bg-[#22251f]" viewBox="-10 -10 275 275"
        aria-label="拖动调整明暗" onPointerDown={e => drag(e, true)} onPointerMove={e => drag(e)}
        onPointerUp={e => drag(e)} onLostPointerCapture={() => { dragging.current = undefined; setDraft(undefined) }}>
        <defs><CurveTransfer id={filter} y={y} /></defs>
        {curveX.map(x => <path key={x} d={'M' + x + ' 0v255M0 ' + x + 'h255'} stroke="#ffffff26" />)}
        <path d="M0 255L255 0" stroke="#ffffff70" strokeDasharray="6 6" />
        <polyline points={curveX.map((x, i) => x + ',' + (255 - y[i])).join(' ')} stroke="#d3f548" strokeWidth="3" fill="none" />
        {curveX.map((x, i) => <circle key={x} cx={x} cy={255 - y[i]} r={point === i ? 9 : 6}
          stroke="#d3f548" strokeWidth="2" fill={point === i ? '#d3f548' : '#22251f'} />)}
      </svg>
      {selected >= 0 && <button type="button" className="relative aspect-square min-w-0 flex-1 overflow-hidden rounded-lg bg-black/5"
        onClick={() => compare(!original)} aria-pressed={original} aria-label="切换原图对比">
        <img alt="调色预览" src={imageSrc(sources[selected], 480)} draggable={false} className="size-full object-contain"
          style={{ filter: original ? undefined : 'url(#' + filter + ')' }} />
        <span className="absolute bottom-1 right-1 rounded bg-black/65 px-2 py-1 text-white">{original ? '原图' : '调色后'}</span>
      </button>}
    </div>
    {sources.length > 1 && <div className="nowheel flex gap-1 overflow-x-auto pb-1">
      {sources.map((url, i) => <button key={i} type="button" aria-label={'预览第 ' + (i + 1) + ' 张'} aria-pressed={i === selected}
        className="size-9 shrink-0 rounded-md border border-transparent p-0.5 aria-pressed:border-current" onClick={() => selectPhoto(i)}>
        <img src={imageSrc(url, 128)} alt="" className="size-full rounded object-cover" />
      </button>)}
    </div>}
    <div className="grid grid-cols-5 gap-1">{labels.map((label, i) => <button key={label} type="button" onClick={() => selectPoint(i)}
      aria-pressed={i === point} className="rounded py-1 aria-pressed:bg-[#eaf7b5] aria-pressed:text-black">{label}</button>)}</div>
    <ScrubField label={labels[point] + '  ' + curveX[point] + ' →'} aria-label={labels[point] + '输出'}
      min={0} max={255} value={y[point]} onBeforeChange={remember}
      onChange={level => change(current.map((n, i) => i === point ? level : n))} />
    <div className="grid grid-cols-4 gap-1">{Object.entries(curvePresets).map(([name, preset]) =>
      <button key={name} type="button" aria-pressed={preset.every((v, i) => v === y[i])}
        className="rounded-md border py-2 aria-pressed:border-current aria-pressed:bg-[#eaf7b5] aria-pressed:text-black"
        onClick={() => commit(preset)}>{name}</button>)}</div>
    <p className="text-mute">上提变亮，下拉变暗。整组使用同一条曲线，另存新图。</p>
  </section>
}
