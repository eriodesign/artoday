import { toolProgress } from '@/lib/turnProgress'
import { useEffect, useSyncExternalStore, type ImgHTMLAttributes } from 'react'
import { ThinkingOrb } from 'thinking-orbs'
import { Slats, type SlatSettings } from './GenerationSlats'
import { useGenerationImage } from './useGenerationImage'
import { cn } from '@/lib/utils'
import { useWorkspacePrefs } from '@/stores/workspacePrefs'

const motion = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)')
function subscribeMotion(change: () => void) {
  if (!motion) return () => {}
  motion.addEventListener('change', change)
  return () => motion.removeEventListener('change', change)
}

type Props = {
  slats?: SlatSettings
  label?: string
  detail?: string
  progress?: number
  compact?: boolean
  className?: string
  /** The decoded image under this overlay. Never reveal a guessed or pending URL. */
  transition?: { finish: () => void }
}

/** Shared by the flow viewer, canvas, result gallery and thumbnails. */
export function GenerationLoading({ slats, label = '正在生成', detail, progress, compact, className, transition }: Props) {
  const prefersReduced = useSyncExternalStore(subscribeMotion, () => !!motion && motion.matches, () => true)
  const reduced = useWorkspacePrefs(s => s.general.reducedMotion) || prefersReduced
  const finish = transition?.finish
  const stage = toolProgress(detail, progress)
  const pct = stage.percent ?? 0
  const subtitle = stage.text === label || (stage.text === '生成中' && label === '正在生成') ? '' : stage.text

  useEffect(() => {
    if (!finish) return
    if (reduced) return finish()
    // An offscreen canvas may stop receiving frames. Always release the decoded image.
    const timer = window.setTimeout(finish, 900)
    return () => window.clearTimeout(timer)
  }, [finish, reduced])

  if (transition && reduced) return null
  return <span role="status" aria-label={pct ? `${label} ${pct}%` : label}
    data-revealing={!!transition} data-static={reduced}
    onAnimationEnd={event => {
      if (event.target === event.currentTarget && event.animationName === 'generation-fade') finish?.()
    }}
    className={cn('generation-flow generation-loading', compact && 'is-compact', className)}>
    <Slats settings={slats} paused={reduced} />
    <span className="generation-core" aria-hidden>
      <span className="generation-orb">
        <ThinkingOrb state="composing" theme="dark" size={compact ? 20 : 64} paused={reduced} />
      </span>
      {!compact && <span className="generation-label">{label}{pct > 0 && <span>{pct}%</span>}</span>}
      {subtitle && <small title={subtitle}>{subtitle}</small>}
    </span>
  </span>
}

type ImageProps = Pick<ImgHTMLAttributes<HTMLImageElement>, 'src' | 'alt' | 'loading' | 'className' | 'draggable'> & {
  slats?: SlatSettings
  generating?: boolean
  progress?: number
}

/** For image slots that do not need custom sizing or source retries. */
export function GenerationImage({ src, generating = !src, progress, slats, ...image }: ImageProps) {
  const result = useGenerationImage(src, generating)
  return <>
    {src && <img {...image} src={src} decoding="async" onError={result.finish}
      onLoad={event => { if (result.reveal) void result.decode(event.currentTarget) }} />}
    {(!src || result.reveal) && <GenerationLoading className="generation-overlay"
      slats={slats} progress={progress} transition={result.transition} />}
  </>
}
