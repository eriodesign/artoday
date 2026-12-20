import type { DramaShot } from '@/lib/drama'
import { VIDEO_DURATIONS } from '@/lib/modelCaps'
import { VIDEO_CAMERAS } from '@/lib/opNodes'
import { useT } from '@/stores/locale'
import { FilmSelect } from './FilmSelect'
import './shotControls.css'

export function ShotControls({ shot, index, change }: {
  shot: DramaShot
  index: number
  change: (patch: Partial<DramaShot>) => void
}) {
  const t = useT()
  return <div className="film-shot-controls">
    <div className="film-shot-options" data-join={index > 0}>
      <FilmSelect label={t('景别')} value={shot.framing ?? ''}
        options={[['', t('自动景别')], ['wide', t('远景')], ['full', t('全身')], ['medium', t('中景')], ['close', t('特写')], ['detail', t('大特写')]]}
        onChange={framing => change({ framing: framing as DramaShot['framing'] || undefined })} />
      <FilmSelect label={t('运镜')} value={shot.camera || 'auto'} options={VIDEO_CAMERAS.map(c => [c.value, t(c.label)])}
        onChange={camera => change({ camera })} />
      <FilmSelect label={t('时长')} value={String(shot.seconds)} options={VIDEO_DURATIONS.map(d => [String(d), d + 's'])}
        onChange={v => change({ seconds: Number(v) })} />
      {index > 0 && <FilmSelect label={t('镜头衔接')} value={shot.join ?? ''}
        options={[['', t('直接切镜')], ['reference', t('参考上一镜')], ['match', t('首尾帧衔接')]]}
        onChange={join => change({ join: join as DramaShot['join'] || undefined })} />}
    </div>
    {index > 0 && shot.join && <p className="mt-2 text-xs leading-5 text-mute">{shot.join === 'match'
      ? t('本镜首帧也用作上一镜的尾帧，需模型支持首尾帧。')
      : t('用上一镜的关键帧参考布景、光线和人物朝向。')}</p>}
  </div>
}
