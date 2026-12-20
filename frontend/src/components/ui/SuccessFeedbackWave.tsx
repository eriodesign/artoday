import { beginWorking } from '@/lib/working'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useLocation } from 'react-router-dom'
import { snapshot, type CaptureRequest, type DistortionWaveHandle } from 'distortion-waves'
import { SuccessWaveTransition } from './SuccessWaveTransition'
import { playPageWave, restorePageScroll, snapshotLayoutOverrides, type SuccessFeedback } from '@/lib/successFeedback'

export type FeedbackWaveRun = SuccessFeedback & { id: number }

function visibleImages(page: HTMLElement) {
  return Array.from(page.querySelectorAll('img')).filter((img) => {
    const rect = img.getBoundingClientRect()
    return rect.width && rect.height && rect.bottom > 0 && rect.top < innerHeight && rect.right > 0 && rect.left < innerWidth
  })
}

// Wait for the router commit and two painted frames. Suspense and view-level
// requests can settle independently, including redirects through the home page.
function whenPageReady(page: HTMLElement, onReady: () => void) {
  let frame = 0
  let stable = 0
  let revision = 0
  const pending = () => !page.firstElementChild || page.querySelector('[aria-busy="true"]')
  const check = () => {
    if (pending()) {
      stable = 0
      return
    }
    if (++stable < 2) {
      frame = requestAnimationFrame(check)
      return
    }
    const current = revision
    const images = visibleImages(page)
    Promise.allSettled([document.fonts.ready, ...images.map((image) => image.decode())]).then(() => {
      if (current !== revision || pending()) return
      observer.disconnect()
      onReady()
    })
  }
  const observer = new MutationObserver(() => {
    revision++
    if (frame) cancelAnimationFrame(frame)
    stable = 0
    frame = requestAnimationFrame(check)
  })
  observer.observe(page, { subtree: true, childList: true, attributeFilter: ['aria-busy', 'src', 'srcset'] })
  frame = requestAnimationFrame(check)
  return () => {
    revision++
    cancelAnimationFrame(frame)
    observer.disconnect()
  }
}

export default function SuccessFeedbackWave({ run, finish }: { run: FeedbackWaveRun; finish: () => void }) {
  const wave = useRef<DistortionWaveHandle>(null)
  const oldPage = useRef<HTMLDivElement>(null)
  const location = useLocation()
  const [fading, setFading] = useState(false)
  const [progress, setProgress] = useState<number>()
  const waiting = !!run.previous && progress == null && !fading
  const previous = run.previous

  useLayoutEffect(() => {
    if (!previous || !oldPage.current) return
    oldPage.current.replaceChildren(previous)
    restorePageScroll(previous)
    const page = document.getElementById('route-page')!
    page.inert = true
    const skip = (event: KeyboardEvent) => {
      if (event.key === 'Escape') finish()
    }
    window.addEventListener('keydown', skip)
    return () => {
      window.removeEventListener('keydown', skip)
      page.inert = false
      previous.remove()
    }
  }, [previous, finish])

  useEffect(() => {
    const handle = wave.current!
    if (!previous) {
      handle.play()
      return
    }
    setProgress(undefined)
    if (fading || location.key === previous.dataset.routeKey) return

    let cancelled = false
    let stopWave: (() => void) | undefined
    const page = document.getElementById('route-page')!
    const stop = whenPageReady(page, async () => {
      try {
        await handle.prepare()
      } catch {
        // DOM capture can fail on unsupported browsers. Reveal the live page below.
        if (!cancelled) setFading(true)
        return
      }
      if (cancelled) return
      const debug = handle.controller?.debug
      if (!debug?.webgl || !debug.content.ready || !debug.revealed.ready) {
        setFading(true)
        return
      }
      stopWave = playPageWave(debug.duration * 1000, setProgress, finish)
    })
    return () => {
      cancelled = true
      stop()
      stopWave?.()
      handle.reset()
    }
  }, [location.key, previous, fading, finish])

  useEffect(() => {
    if (!waiting) return
    const finishWaiting = beginWorking()
    // A pending image, route or WebGL capture must never lock the destination.
    const timeout = window.setTimeout(() => setFading(true), 5000)
    return () => {
      finishWaiting()
      window.clearTimeout(timeout)
    }
  }, [waiting])

  useEffect(() => {
    if (!fading) return
    const timer = window.setTimeout(finish, 180)
    return () => window.clearTimeout(timer)
  }, [fading, finish])

  const capture = useCallback(async ({ slot, width, height, scale }: CaptureRequest) => {
    const page = slot === 'content' ? oldPage.current! : document.getElementById('route-page')!
    await Promise.allSettled(visibleImages(page).map((image) => image.decode()))
    const scrollX = slot === 'content' ? page.scrollLeft : window.scrollX
    const scrollY = slot === 'content' ? page.scrollTop : window.scrollY
    const shiftRoot = slot === 'revealed'
    const textRange = document.createRange()
    const picture = await snapshot(page, {
      width, height, scale,
      background: getComputedStyle(document.body).backgroundColor,
      skip: (node) => node.hasAttribute('data-dw-skip') ||
        (slot === 'revealed' && node.matches('input[type="password"], input[autocomplete="one-time-code"]')),
      force: (node) => {
        // Tailwind resets border widths. Preserve zero-width borders in SVG foreignObject.
        const style = getComputedStyle(node)
        const overrides: Record<string, string> = {
          'border-width': style.borderWidth,
          ...snapshotLayoutOverrides(node, style, { isRoot: node === page, scrollX, scrollY, shiftRoot }),
        }
        if (node.matches('textarea:placeholder-shown, input:placeholder-shown')) {
          overrides['-webkit-text-fill-color'] = getComputedStyle(node, '::placeholder').color
        }
        // SVG rounds intrinsic text widths differently. Keep one-line labels on
        // one line, without changing paragraphs that already wrap in the DOM.
        if (node instanceof HTMLElement && !node.childElementCount && node.firstChild?.nodeType === Node.TEXT_NODE &&
            style.whiteSpace === 'normal' && !node.matches('textarea, select, option')) {
          textRange.selectNodeContents(node)
          if (textRange.getClientRects().length === 1) overrides['white-space'] = 'nowrap'
        }
        // Avoid rounding a single row onto two lines when rasterizing flex layouts.
        if (style.flexWrap === 'wrap' && style.flexDirection === 'row') {
          const children = Array.from(node.children).filter((child) => child.getClientRects().length)
          const middle = children[0]?.getBoundingClientRect()
          if (middle && children.every((child) => {
            const rect = child.getBoundingClientRect()
            return rect.bottom > middle.top && rect.top < middle.bottom
          })) overrides['flex-wrap'] = 'nowrap'
        }
        return overrides
      },
    })
    return picture.canvas
  }, [])

  return (
    <div className="success-transition-layer" data-success-transition={previous ? 'page' : 'action'}
      data-waiting={waiting || undefined} data-exiting={fading || undefined} aria-hidden="true">
      <SuccessWaveTransition
        ref={wave}
        className="success-transition-viewport"
        source={run.origin}
        capture={previous ? capture : false}
        scrub={progress}
        resolution={previous ? Math.min(window.devicePixelRatio, 2, Math.sqrt(2_500_000 / (innerWidth * innerHeight))) : 1}
        prewarm={false}
        revealedContent={previous ? <div /> : undefined}
        onFinish={finish}
      >
        {previous && <div className="success-transition-previous" ref={oldPage} />}
      </SuccessWaveTransition>
    </div>
  )
}
