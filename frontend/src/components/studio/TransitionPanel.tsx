import { X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ScrubField } from '@/components/ui/ScrubField'
import {
  compactTransition, ONE_SIDED_TRANSITIONS, TRANSITION_DEFAULTS, TRANSITION_NAMES, transitionFrames,
  type Direction, type Ease, type TransitionName, type TransitionSpec, type WipeDirection,
} from '@/lib/film/transitions'
import { useT } from '@/stores/locale'
import { InspectorSelect } from './FilmSelect'

type Option = [key: string, name: string]

const KIND_LABELS: Record<TransitionName, string> = {
  fade: '淡入淡出', flash: '闪白', dissolve: '叠化', wipe: '擦除', slide: '滑动',
  zoom: '推拉缩放', spin: '旋转', blur: '模糊', glitch: '故障', shake: '震动', whip: '甩镜',
}
const TRAVEL: Array<[Direction, string]> = [['left', '向左'], ['right', '向右'], ['up', '向上'], ['down', '向下']]
const WIPES: Array<[WipeDirection, string]> = [...TRAVEL, ['center-out', '中心扩散'], ['edges-in', '四边收拢']]
const EASES: Array<[Ease, string]> = [['linear', '匀速'], ['in', '渐快'], ['out', '渐缓'], ['in-out', '缓入缓出']]

const isKind = (v: string): v is TransitionName => (TRANSITION_NAMES as readonly string[]).includes(v)

// The renderer eases one-sided transitions out of (or into) the cut unless told otherwise.
function defaultEase(kind: TransitionName, side: TransitionSpec['side']): Ease {
  return side === 'after' ? 'out' : side === 'before' ? 'in' : TRANSITION_DEFAULTS[kind].ease
}

/** Inspector section for the transition into the selected main-track clip. */
export function FilmTransitionEditor({ spec, length, prevLength, fps, change }: {
  spec?: TransitionSpec
  length: number
  prevLength: number
  fps: number
  change: (next: TransitionSpec | undefined) => void
}) {
  const t = useT()
  const room = Math.max(0, Math.min(length, prevLength))
  if (!(room > 0)) return null
  const maxFrames = Math.max(1, Math.round(room * fps))
  const kind = spec && isKind(spec.kind) ? spec.kind : undefined
  const options = (list: Array<[string, string]>): Option[] => list.map(([key, name]) => [key, t(name)])

  function patch(values: Partial<TransitionSpec>) {
    if (!kind) return
    const merged: TransitionSpec = { ...spec, ...values, kind }
    const next = compactTransition(kind, merged)
    // Compaction compares frames with the 30 fps default. Keep any count that
    // differs from this project's own default, e.g. 8 frames of whip at 60 fps.
    if (merged.frames != null && merged.frames !== transitionFrames(kind, fps)) next.frames = merged.frames
    // An omitted ease means the side-aware default, so compare against that one.
    if (merged.ease === undefined || merged.ease === defaultEase(kind, merged.side)) delete next.ease
    else next.ease = merged.ease
    change(next)
  }

  const base = kind && TRANSITION_DEFAULTS[kind]
  const frames = kind ? Math.min(maxFrames, Math.max(1, spec?.frames ?? transitionFrames(kind, fps))) : 0
  const oneSided = !!kind && ONE_SIDED_TRANSITIONS.includes(kind)
  const directions = kind === 'wipe' ? WIPES : kind === 'slide' || kind === 'whip' ? TRAVEL : undefined

  return <section className="cut-form-section">
    <div className="cut-sec-head">
      <h3>{t('入场转场')}</h3>
      {kind && <Button type="button" size="icon" variant="ghost" aria-label={t('移除转场')} onClick={() => change(undefined)}>
        <X size={14} />
      </Button>}
    </div>
    <div className="cut-form-grid">
      <InspectorSelect label={t('转场方式')} value={kind ?? 'cut'}
        options={[['cut', t('硬切（无转场）')], ...options(TRANSITION_NAMES.map(name => [name, KIND_LABELS[name]]))]}
        onChange={value => {
          if (!isKind(value)) change(undefined)
          else if (value !== kind) change(compactTransition(value, {}))
        }} />
      {kind && base && <>
        <ScrubField compact label={t('转场时长')} min={1} max={maxFrames} value={frames}
          suffix={' ' + t('帧') + ' · ' + (frames / fps).toFixed(2) + 's'} onChange={next => patch({ frames: next })} />
        {directions && <InspectorSelect label={t('方向')} value={spec?.direction ?? base.direction}
          options={options(directions)} onChange={value => patch({ direction: value as WipeDirection })} />}
        {kind === 'slide' && <InspectorSelect label={t('覆盖方式')} value={spec?.mode ?? base.mode}
          options={options([['push', '推进'], ['cover', '覆盖'], ['reveal', '揭示']])}
          onChange={value => patch({ mode: value as TransitionSpec['mode'] })} />}
        {kind === 'fade' && <InspectorSelect label={t('切换颜色')} value={spec?.via ?? base.via}
          options={options([['black', '黑场'], ['white', '白场']])}
          onChange={value => patch({ via: value as TransitionSpec['via'] })} />}
        <InspectorSelect label={t('缓动')} value={spec?.ease ?? defaultEase(kind, spec?.side)}
          options={options(EASES)} onChange={value => patch({ ease: value as Ease })} />
        {oneSided && <>
          <InspectorSelect label={t('作用于')} value={spec?.side ?? 'both'}
            options={options([['both', '跨切点'], ['after', '切点之后'], ['before', '切点之前']])}
            onChange={value => patch({ side: value as TransitionSpec['side'] })} />
          <ScrubField compact label={t('强度')} min={0.2} max={2} step={0.05} suffix="×"
            value={spec?.strength ?? 1} onChange={strength => patch({ strength })} />
        </>}
      </>}
    </div>
  </section>
}
