import { NodeToolbar, Position } from '@xyflow/react'
import { Sparkles } from 'lucide-react'
import { turnActivity } from '@/lib/turnProgress'
import { useStudioStore } from '@/stores/studio'
import { useBoardStore } from '@/stores/board'

// Transient overlays follow the actual input nodes. Never create a fake result,
// move the camera or include a thinking state in the saved canvas.
function ActiveTurn({ id }: { id: string }) {
  const messages = useStudioStore(s => s.messages)
  const index = messages.findIndex(m => m.id === id)
  const msg = messages[index]
  const user = messages[index - 1]
  if (!msg || user?.role !== 'user' || user.kind === 'action') return null
  const activity = turnActivity(msg)
  const skills = (msg.skills ?? user.skills ?? []).map(sk => sk.name).join(' · ')
  const inputs = (user.refs ?? []).filter(ref => useBoardStore.getState().get(ref.id))
  const badge = (
    <div data-board-activity className="pointer-events-none inline-flex max-w-[min(270px,70vw)] items-center gap-2 rounded-xl border border-white/15 bg-[#181b18]/90 px-3 py-2 text-left text-xs font-medium text-white shadow-md backdrop-blur-md">
      <Sparkles className="size-4 shrink-0 text-lime motion-safe:animate-pulse" />
      <div className="min-w-0">
        {skills && <div className="truncate text-[11px] text-lime">{skills}</div>}
        <div className="truncate">{activity.title}</div>
      </div>
      {!!activity.percent && <span className="tabular-nums">{activity.percent}%</span>}
    </div>
  )
  if (!inputs.length) return <div className="pointer-events-none absolute inset-x-0 top-14 z-10 text-center">{badge}</div>
  return inputs.map(ref => (
    <NodeToolbar key={ref.id} nodeId={ref.id} isVisible position={Position.Bottom} offset={skills ? -65 : -49}
      className="pointer-events-none">{badge}</NodeToolbar>
  ))
}

export function BoardActivity() {
  const active = useStudioStore(s => s.liveTurns)
  return active.map(id => <ActiveTurn key={id} id={id} />)
}
