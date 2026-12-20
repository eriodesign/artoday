import { useStore } from '@xyflow/react'
import type { Guide } from '@/lib/boardSnap'

export function SnapGuides({ guides }: { guides: Guide[] }) {
  const [tx, ty, zoom] = useStore((s) => s.transform)
  return (
    <svg className="pointer-events-none absolute inset-0 z-30 h-full w-full text-mark" aria-hidden data-snap-guides="">
      {guides.map(({ vertical, at, start, end, gap, middle }) => {
        const axis = Math.round(at * zoom + (vertical ? tx : ty)) + 0.5
        const offset = vertical ? ty : tx
        const a = start * zoom + offset - 6
        const b = end * zoom + offset + 6
        const mid = middle * zoom + offset
        const label = Math.round(gap * 10) / 10 + ' px'
        const width = label.length * 6.5 + 12
        return (
          <g key={vertical ? 'x' : 'y'}>
            <line x1={vertical ? axis : a} x2={vertical ? axis : b} y1={vertical ? a : axis} y2={vertical ? b : axis} stroke="currentColor" />
            {gap * zoom > (vertical ? 24 : width + 6) && (
              <g transform={`translate(${vertical ? axis : mid}, ${vertical ? mid : axis})`}>
                <rect x={-width / 2} y="-9" width={width} height="18" rx="4" fill="currentColor" />
                <text className="mono fill-sheet text-[10px]" textAnchor="middle" y="3.5">{label}</text>
              </g>
            )}
          </g>
        )
      })}
    </svg>
  )
}
