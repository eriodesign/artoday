import type { ReactNode } from 'react'
import { useReactFlow, useStore, type FitViewOptions } from '@xyflow/react'
import { Maximize, Minus, Plus } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import { motionMs } from '@/lib/motion'
import { canvasFit } from './fitState'

/** Canvas dock with a paper surface, thin border, 6 px radius and 4 px padding. */
export function Dock({ children, className, label }: { children: ReactNode; className?: string; label: string }) {
  return (
    <div
      role="toolbar"
      aria-label={label}
      className={cn(
        'pointer-events-auto inline-flex items-center gap-0.5 rounded-lg border border-line bg-sheet p-1',
        className,
      )}
    >
      {children}
    </div>
  )
}

export function DockButton({
  label,
  active,
  onClick,
  children,
  disabled,
}: {
  label: string
  active?: boolean
  onClick?: () => void
  children: ReactNode
  disabled?: boolean
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={label}
          aria-pressed={active}
          disabled={disabled}
          onClick={onClick}
          className={cn(
            'grid size-8 place-items-center rounded-md text-editor-text transition-colors hover:bg-panel disabled:opacity-40 [&_svg]:size-[15px]',
            active && 'bg-panel text-mark',
          )}
        >
          {children}
        </button>
      </TooltipTrigger>
      <TooltipContent side="top">{label}</TooltipContent>
    </Tooltip>
  )
}

export function CanvasZoom({ fitOptions }: { fitOptions?: FitViewOptions }) {
  const rf = useReactFlow()
  const zoom = useStore((s) => s.transform[2])
  return (
    <Dock label="缩放">
      <DockButton label="缩小" onClick={() => { canvasFit.clear(); void rf.zoomOut({ duration: motionMs(150) }) }}>
        <Minus />
      </DockButton>
      <button
        type="button"
        onClick={() => { canvasFit.clear(); void rf.zoomTo(1, { duration: motionMs(200) }) }}
        title="重置为 100%"
        className="mono min-w-[38px] self-center px-[5px] text-center text-editor-text"
      >
        {Math.round(zoom * 100)}%
      </button>
      <DockButton label="放大" onClick={() => { canvasFit.clear(); void rf.zoomIn({ duration: motionMs(150) }) }}>
        <Plus />
      </DockButton>
      <DockButton label={fitOptions ? '适应画布' : '适应画布（⌘0）'} onClick={() => { canvasFit.mark(); void rf.fitView({ padding: 0.2, ...fitOptions, duration: motionMs(300) }) }}>
        <Maximize />
      </DockButton>
    </Dock>
  )
}
