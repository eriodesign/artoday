import { useEffect, useRef, useState } from 'react'
import { paintRim } from '@/lib/paintRim'
import { useWorkspacePrefs } from '@/stores/workspacePrefs'
import { useWorkingCount } from '@/lib/working'
import { useTasksStore } from '@/stores/tasks'
import { useWorkflowRunStore } from '@/stores/workflowRun'
import '@/styles/workingRim.css'

export function WorkingRim({ preview = false }: { preview?: boolean }) {
  const pending = useWorkingCount((count) => count > 0)
  const generating = useTasksStore((state) => state.active > 0)
  const workflow = useWorkflowRunStore((state) => state.isRunning())
  const active = preview || pending || generating || workflow
  const canvas = useRef<HTMLCanvasElement>(null)
  const reduced = useWorkspacePrefs((s) => s.general.reducedMotion)
  const [painting, setPainting] = useState(false)
  useEffect(() => {
    // Keep the current animation moving through the fade, even across quick retries.
    const timer = window.setTimeout(() => setPainting(active), reduced ? 0 : active ? 100 : 620)
    return () => window.clearTimeout(timer)
  }, [active, reduced])
  useEffect(() => {
    if (painting && canvas.current) return paintRim(canvas.current)
  }, [painting, reduced])
  return (
    <div className="working-rim" data-active={active || undefined} data-dw-skip aria-hidden="true">
      <canvas ref={canvas} />
    </div>
  )
}
