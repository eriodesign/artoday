import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { toast } from 'sonner'
import { feedbackOrigin, subscribeToSuccessFeedback, type SuccessFeedback } from '@/lib/successFeedback'
import { useWorkspacePrefs } from '@/stores/workspacePrefs'
import type { FeedbackWaveRun } from './SuccessFeedbackWave'

const SuccessFeedbackWave = lazy(() => import('./SuccessFeedbackWave'))

export function SuccessFeedbackLayer() {
  const reduce = useWorkspacePrefs((state) => state.general.reducedMotion)
  const [run, setRun] = useState<FeedbackWaveRun | null>(null)
  const sequence = useRef(0)
  const finish = useCallback(() => {
    if (run?.previous) toast.success(run.message)
    setRun(null)
  }, [run])

  useEffect(() => {
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)')
    if (reduce) setRun(null)
    let lastControl: { time: number; origin: SuccessFeedback['origin'] } | undefined

    function remember(event: Event) {
      const element = event.type === 'submit'
        ? (event as SubmitEvent).submitter
        : event.target instanceof Element ? event.target.closest('button, [role="button"], [role="menuitem"]') : null
      if (element) lastControl = { time: performance.now(), origin: feedbackOrigin(element) }
    }

    const unsubscribe = subscribeToSuccessFeedback((feedback) => {
      if (reduce || motion.matches) {
        if (feedback.previous) toast.success(feedback.message)
        return
      }
      const recent = lastControl && performance.now() - lastControl.time < 15000 ? lastControl.origin : undefined
      const next = { ...feedback, origin: feedback.origin ?? recent, id: ++sequence.current }
      lastControl = undefined
      setRun((current) => current && !feedback.previous ? current : next)
    })
    document.addEventListener('click', remember, true)
    document.addEventListener('submit', remember, true)
    return () => {
      unsubscribe()
      document.removeEventListener('click', remember, true)
      document.removeEventListener('submit', remember, true)
    }
  }, [reduce])

  return run && !reduce ? createPortal(
    <>
      {run.previous && <span className="sr-only" role="status">正在打开页面，按 Esc 跳过动画</span>}
      <Suspense fallback={null}>
        <SuccessFeedbackWave key={run.id} run={run} finish={finish} />
      </Suspense>
    </>,
    document.body,
  ) : null
}
