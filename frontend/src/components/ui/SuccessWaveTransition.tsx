import { forwardRef } from 'react'
import {
  DistortionWave,
  type DistortionWaveHandle,
  type DistortionWaveProps,
} from 'distortion-waves'
import { useWorkspacePrefs } from '@/stores/workspacePrefs'

type Props = Pick<DistortionWaveProps,
  'children' | 'revealedContent' | 'overlay' | 'source' | 'scrub' | 'revealed' | 'className' | 'onFinish' | 'capture' | 'prewarm' | 'resolution'
>

const timing = {
  anticipation: 0.22,
  travel: 1.65,
  easeX1: 0.36,
  easeY1: 0.16,
  easeX2: 0.58,
  easeY2: 1,
  linger: 0.02,
  rimFade: 0.75,
  hairlineFade: 0.78,
  hairlineLinger: 0.12,
  particleLife: 0.8,
}

// The renderer ends at the last rim/particle fade. Leave enough time for
// an off-centre wave to clear the far corner and blend back into the DOM.
const pageTiming = { ...timing, easeX2: 0.3, linger: 0.58 }

export const SuccessWaveTransition = forwardRef<DistortionWaveHandle, Props>(function SuccessWaveTransition(props, ref) {
  const reducedMotion = useWorkspacePrefs((state) => state.general.reducedMotion)
  return (
    <DistortionWave
      ref={ref}
      type="vertical"
      palette="colorful"
      waveStyle={props.revealedContent ? pageTiming : timing}
      live={false}
      resolution={1.5}
      {...props}
      reducedMotion={reducedMotion ? 'always' : 'system'}
    />
  )
})
