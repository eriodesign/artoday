import { imageSrc } from '@/lib/imageUrl'
import { BaseEdge, EdgeLabelRenderer, getBezierPath, type EdgeProps } from '@xyflow/react'
import { useBoardStore } from '@/stores/board'
import { useStudioUi } from '@/stores/studioUi'
import { cn } from '@/lib/utils'

export interface RelationEdgeData extends Record<string, unknown> {
  label?: string
  thumb?: string
  opId: string
  outputs: string[]
  active?: boolean
}

/**
 * Draw subtle dashed source links in flow view. The first link labels the group. Clicking it selects the
 * outputs and opens the step's parameters. Darken links related to the selection.
 */
export function RelationEdge({ id, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, data }: EdgeProps) {
  const d = data as RelationEdgeData | undefined
  const [path, lx, ly] = getBezierPath({ sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition })
  return (
    <>
      <BaseEdge id={id} path={path} className={cn('edge-rel', d?.active && 'edge-rel-active')} />
      {d?.label && (
        <EdgeLabelRenderer>
          <button
            type="button"
            className={cn('nodrag nopan pointer-events-auto absolute flex max-w-[260px] items-center gap-[5px] rounded-sm border bg-sheet px-[7px] py-[3px] text-[11px] font-[620] leading-[17px] transition-colors',
              d.active ? 'border-mark text-editor-text' : 'border-line text-mute hover:border-mark hover:text-editor-text')}
            style={{ transform: `translate(-50%, -50%) translate(${lx}px, ${ly}px)` }}
            title="选中这一组成品，在右侧看这一步的参数"
            onClick={(e) => {
              e.stopPropagation()
              useBoardStore.getState().setSelection(d.outputs)
              useStudioUi.getState().inspect(d.opId)
            }}
          >
            {d.thumb && <img src={imageSrc(d.thumb, 128)} alt="" className="size-4 shrink-0 rounded-xs object-cover object-top" />}
            <span className="truncate">{d.label}</span>
          </button>
        </EdgeLabelRenderer>
      )}
    </>
  )
}

export const boardEdgeTypes = { relation: RelationEdge }
