type Origin = { x: number; y: number; w: number; h: number }

export type SuccessFeedback = {
  message: string
  previous?: HTMLElement
  origin?: Origin
}

const eventName = 'artoday:success-feedback'
type ScrollPosition = { node: Element; x: number; y: number }
type WindowScroll = { x: number; y: number }
const scrollPositions = new WeakMap<HTMLElement, ScrollPosition[]>()
const windowScrolls = new WeakMap<HTMLElement, WindowScroll>()
const autoMarginProps = ['margin-top', 'margin-right', 'margin-bottom', 'margin-left'] as const

type TypedStyleMap = { get(property: string): { toString(): string } | null | undefined }

function prependTransform(current: string, offset: string) {
  return current && current !== 'none' ? `${offset} ${current}` : offset
}

export function snapshotLayoutOverrides(
  node: Element,
  style: Pick<CSSStyleDeclaration, 'position' | 'transform'>,
  options: { isRoot: boolean; scrollX: number; scrollY: number; shiftRoot: boolean },
) {
  const overrides: Record<string, string> = {}
  // Blink's simplified/incremental layout can leave getComputedStyle() reporting
  // 0px for `margin: auto` (e.g. `.page`, `.start`) while elements remain centered.
  // Preserve `auto` margins from Typed OM so SVG foreignObject centers identically.
  const isSvg = typeof SVGElement !== 'undefined' && node instanceof SVGElement
  const getMap = !isSvg ? (node as Element & { computedStyleMap?: () => TypedStyleMap }).computedStyleMap : undefined
  if (typeof getMap === 'function') {
    const typed = getMap.call(node)
    for (const prop of autoMarginProps) {
      if (typed.get(prop)?.toString() === 'auto') overrides[prop] = 'auto'
    }
  }
  const { isRoot, scrollX, scrollY, shiftRoot } = options
  if (scrollX || scrollY) {
    if (isRoot && shiftRoot) {
      overrides.transform = prependTransform(style.transform, `translate(${-scrollX}px,${-scrollY}px)`)
    } else if (!isRoot && style.position === 'fixed') {
      overrides.transform = prependTransform(style.transform, `translate(${scrollX}px,${scrollY}px)`)
    }
  }
  return overrides
}

export function restorePageScroll(copy: HTMLElement) {
  const root = windowScrolls.get(copy)
  if (root && copy.parentElement) {
    copy.parentElement.scrollLeft = root.x
    copy.parentElement.scrollTop = root.y
  }
  for (const { node, x, y } of scrollPositions.get(copy) ?? []) {
    node.scrollLeft = x
    node.scrollTop = y
  }
}

export function feedbackOrigin(element: Element | null): Origin | undefined {
  const rect = element?.getBoundingClientRect()
  if (!rect?.width || !rect.height) return
  return { x: rect.x, y: rect.y, w: rect.width, h: rect.height }
}

// Keep the outgoing view in memory only. React can unmount it as soon as auth changes.
export function copyCurrentPage() {
  const page = document.getElementById('route-page')
  if (!page || document.documentElement.hasAttribute('data-reduce-motion') ||
      window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
  const copy = page.cloneNode(true) as HTMLElement
  copy.removeAttribute('id')
  copy.inert = true
  // cloneNode does not preserve scrolled panels or the pixels of canvas elements.
  const nodes = copy.querySelectorAll('*')
  const positions: ScrollPosition[] = []
  page.querySelectorAll('*').forEach((source, index) => {
    const node = nodes[index]
    if (source.scrollLeft || source.scrollTop) {
      positions.push({ node, x: source.scrollLeft, y: source.scrollTop })
    }
    if (source instanceof HTMLCanvasElement && source.width && source.height && node instanceof HTMLCanvasElement) {
      try {
        node.getContext('2d')?.drawImage(source, 0, 0)
      } catch {
        // A lost graphics context must not block submission or navigation.
      }
    }
  })
  scrollPositions.set(copy, positions)
  copy.querySelectorAll('script, iframe, object, embed, audio, source').forEach((node) => node.remove())
  copy.querySelectorAll('video').forEach((video) => {
    video.removeAttribute('autoplay')
    video.removeAttribute('src')
  })
  copy.querySelectorAll<HTMLInputElement>('input[type="password"], input[autocomplete="one-time-code"]').forEach((input) => {
    input.value = input.value ? '••••••••' : ''
    input.removeAttribute('value')
  })
  copy.querySelectorAll('[autofocus]').forEach((node) => node.removeAttribute('autofocus'))
  copy.style.height = '100%'
  if (window.scrollX || window.scrollY) {
    windowScrolls.set(copy, { x: window.scrollX, y: window.scrollY })
  }
  return copy
}

// Advance the lens by painted frames. A long main-thread task must not
// consume the entire wave between two consecutive frames.
export function playPageWave(durationMs: number, render: (progress: number) => void, finish: () => void) {
  let last: number | undefined
  let elapsed = 0
  let frame = 0
  let stopped = false
  const stop = () => {
    stopped = true
    cancelAnimationFrame(frame)
    window.clearTimeout(limit)
  }
  const complete = () => {
    if (stopped) return
    stop()
    finish()
  }
  // On very slow devices give control back to the live page promptly.
  const limit = window.setTimeout(complete, durationMs * 2)
  const tick = (now: number) => {
    if (stopped) return
    const delta = now - (last ?? now)
    last = now
    elapsed += Math.min(delta, 1000 / 30)
    if (elapsed >= durationMs || document.hidden) return complete()
    render(elapsed / durationMs)
    frame = requestAnimationFrame(tick)
  }
  frame = requestAnimationFrame(tick)
  return stop
}

export function emitSuccessFeedback(feedback: SuccessFeedback) {
  window.dispatchEvent(new CustomEvent<SuccessFeedback>(eventName, { detail: feedback }))
}

export function subscribeToSuccessFeedback(listener: (feedback: SuccessFeedback) => void) {
  const handle = (event: Event) => listener((event as CustomEvent<SuccessFeedback>).detail)
  window.addEventListener(eventName, handle)
  return () => window.removeEventListener(eventName, handle)
}
