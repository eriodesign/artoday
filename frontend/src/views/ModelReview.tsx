import { publicModelText } from '@/lib/models'
import { ScrubField } from '@/components/ui/ScrubField'
import { Fragment, memo, useState } from 'react'
import { ArrowUpRight, ChevronDown, LoaderCircle, Pause, Play, Repeat1, StepBack, StepForward, Volume2, VolumeX } from 'lucide-react'
import { creditUnitFor, intlLocaleFor } from '@/i18n'
import { useLocale, useT } from '@/stores/locale'
import { reviewBase, scenes, type ReviewClip } from './modelReviewData'
import { useReviewPlayback, type Pair } from './useReviewPlayback'
import '@/styles/modelReview.css'

type Scene = typeof scenes.solo
const side = ['A', 'B']
const clipLabel = (clip: ReviewClip, t: (s: string) => string) =>
  clip.edit ? t(clip.edit.label) : clip.mode === '原片' ? t('原片') : publicModelText(clip.model) + ' · ' + t(clip.mode)

function choose(pair: Pair, index: number, take: ReviewClip, scene: Scene): Pair {
  const [a, b] = pair
  if (index === 1) return [take === a ? scene.reference : a, take]
  if (take !== b) return [take, b]
  // B always stays a generated take, even when moving its current version to A.
  return [take, a === scene.reference ? scene.takes.find(v => v !== take)! : a]
}

const Versions = memo(function Versions({ scene, pair, onChange }: {
  scene: Scene; pair: Pair; onChange: (next: Pair) => void
}) {
  const t = useT()
  const locale = useLocale()
  const { reference, takes } = scene
  const edits = takes.filter(v => v.edit)
  const presets: { label: string; clips: Pair }[] = []
  for (const mode of ['同稿', '修订']) {
    const options = takes.filter(v => v.mode === mode)
    if (options.length === 2) presets.push({ label: mode === '同稿' ? '同稿 A/B' : '修订 A/B', clips: [options[0], options[1]] })
  }
  for (const edit of edits) {
    const parent = takes.find(v => v.key === edit.edit?.parent)
    if (parent) presets.push({ label: parent.mode === '混合' ? '剪短前后' : '校时前后', clips: [parent, edit] })
  }
  const props = (v: ReviewClip) => ({
    'data-key': v.key, 'aria-pressed': pair[1] === v, onClick: () => onChange(choose(pair, 1, v, scene)),
  })
  return <section>
    <div className="panel-top"><h2>{t('选择 B 版')}</h2><small>{t('任务实扣')}</small></div>
    <div className="editBox">
      {edits.map(v => <Fragment key={v.key}>
        <button {...props(v)}><strong>{clipLabel(v, t)}</strong><b>{t('不另扣费')}</b></button>
        <p>{t(v.edit!.note)}</p>
      </Fragment>)}
    </div>
    <div className="takes">
      {takes.filter(v => !v.edit).map(v => <button key={v.key} {...props(v)}>
        <strong>{publicModelText(v.model)}</strong><span>{t(v.mode)}</span>
        <b>{v.charged.toLocaleString(intlLocaleFor(locale))} {creditUnitFor(locale, v.charged)}</b>
      </button>)}
    </div>
    <div className="direct">
      <button aria-pressed={pair[0] === reference} onClick={() => onChange([reference, pair[1]])}>{t('对照原片')}</button>
      {presets.map(({ label, clips }) => <button key={label} aria-pressed={clips.every((v, i) => pair[i] === v)}
        onClick={() => onChange(clips)}>{t(label)}</button>)}
    </div>
    <p className="hint">{t('同稿版使用相同素材与台词，修订版调整了脚本。首轮积分包含重试。')}</p>
  </section>
})

const ShotDetails = memo(function ShotDetails({ pair, shot, seek }: {
  pair: Pair; shot: number; seek: (time: number) => void
}) {
  const t = useT()
  return <details>
    <summary><ChevronDown />{String(shot + 1).padStart(2, '0')} · {t('音高与动作时点')}</summary>
    <div className="diag">
      {pair.map(({ shots }, i) => {
        const { pitch, energy, motion } = shots[shot]
        const peaks = (values: number[]) => values.length ? values.map(s =>
          <button key={s} onClick={() => seek(s)}>{s.toFixed(2)}</button>) : '—'
        return <article key={i}><strong>{side[i]}</strong><div>
          <p><small>{t('音高趋势')}</small>{pitch.length ? pitch.map(n => n || '—').join(' → ') + ' Hz' : '—'}</p>
          <p><small>{t('音量峰值')}</small>{peaks(energy)}</p>
          <p><small>{t('画面运动')}</small>{peaks(motion)}</p>
        </div></article>
      })}
    </div>
    <p className="muted">{t('按原片切点测量。音高取每镜前、中、后三段的中位数，背景音乐和运镜也会产生峰值。')}</p>
  </details>
})

export function ModelReview({ id, duration, fps }: { id: keyof typeof scenes; duration: number; fps: number }) {
  const t = useT()
  const scene = scenes[id]
  const { reference, takes, cuts, beats } = scene
  const [pair, setPair] = useState<Pair>([reference, takes[0]])
  const player = useReviewPlayback(pair, duration, fps, cuts)
  const { time, seek, shot, playing, loading, failed } = player
  const selected = pair[1]
  const line = selected.lines?.[shot]
  const beat = beats.findLastIndex(([start]) => time + 0.001 >= start)
  const percent = (s: number) => s / duration * 100 + '%'
  return <div className="model-review" role="region" aria-label={t('逐镜对照')} data-i18n-skip>
    <div className="layout">
      <div className="deck">
        <div className="panes">
          {pair.map((clip, i) => {
            const options = i ? takes : [reference, ...takes]
            const audible = player.sound === i
            return <figure key={i}>
              <div className="pick">
                <label htmlFor={'take-' + side[i]}>{side[i]}</label>
                <select id={'take-' + side[i]} value={clip.key} aria-label={t(i ? '选择 B 版' : '选择 A 版')}
                  onChange={e => setPair(choose(pair, i, options[e.currentTarget.selectedIndex], scene))}>
                  {options.map(v => <option key={v.key} value={v.key}>{clipLabel(v, t)}</option>)}
                </select><ChevronDown />
              </div>
              <div className="cover">
                <video ref={player.refs[i]} preload="auto" playsInline onClick={player.toggle}
                  poster={reviewBase + 'posters/' + clip.file.replace(/\.mp4$/, '.jpg')}
                  aria-label={side[i] + ' · ' + clipLabel(clip, t)} />
                <button className="listen" aria-pressed={audible} onClick={() => player.setSound(i)} title={t('切换声音')}>
                  {audible ? <Volume2 /> : <VolumeX />} {side[i]} {t(audible ? '有声' : '静音')}
                </button>
              </div>
            </figure>
          })}
        </div>
        <ScrubField seek className="range" label={t('进度')} min={0} max={duration} value={time} step={.001} onChange={seek} />
        <div className="row">
          <button className="play" onClick={player.toggle} disabled={failed} aria-label={t(playing ? '同步暂停' : '同步播放')}>
            {playing ? <Pause /> : <Play />}{t(playing ? '暂停' : '播放')}
          </button>
          <div className="clock"><span className="time">{time.toFixed(2)}</span> <span className="when">/ {duration.toFixed(2)} s</span></div>
          <div className="steps">
            <button aria-label={t('上一帧')} onClick={() => player.step(-1)}><StepBack /></button>
            <button aria-label={t('下一帧')} onClick={() => player.step(1)}><StepForward /></button>
          </div>
          <div className="disc">{[0.5, 0.75, 1].map(n => <button key={n} data-speed={n}
            aria-pressed={player.speed === n} onClick={() => player.setSpeed(n)}>{n === 1 ? t('原速') : n + '×'}</button>)}</div>
        </div>
        {(failed || loading) && <p className="problem" role="status" data-failed={failed}>
          {failed ? t('视频加载失败，请重试。') : <><LoaderCircle className="animate-spin" />{t('正在缓冲…')}</>}
          {(failed || player.slow) && <button onClick={player.retry}>{t('重试')}</button>}
        </p>}
        {line && <div className="copy">
          <div className="panel-top"><small>{shot + 1} / {cuts.length}　{cuts[shot]} – {Number((cuts[shot + 1] ?? duration).toFixed(3))} s</small>
            <small>{t('B 版预设台词')}</small></div>
          <p lang="en">{line}</p>
        </div>}
        <ShotDetails pair={pair} shot={shot} seek={seek} />
      </div>
      <aside>
        <Versions scene={scene} pair={pair} onChange={setPair} />
        <section className="cuebox">
          <div className="panel-top"><h2>{t('按原片定位')}</h2><small className="timing">{scene.cast}</small>
            <button className="loop" aria-pressed={player.loop} onClick={player.toggleLoop}><Repeat1 />{t('循环本镜')}</button>
          </div>
          <div className="marks">{beats.map(([s, label], i) =>
            <button key={s} aria-current={beat === i} onClick={() => seek(s)}><small>{s.toFixed(2)}</small>{t(label)}</button>)}</div>
        </section>
        <section>
          <div className="panel-top"><h2>{t('低音量区间')}</h2><small>{t('整条音轨')}</small></div>
          <div className="bars">{pair.map(({ quiet }, i) =>
            <button key={i} onClick={e => {
              const box = e.currentTarget.querySelector('.track')!.getBoundingClientRect()
              seek(e.detail ? (e.clientX - box.left) / box.width * duration : quiet[0]?.[0] ?? 0)
            }}>
              <span>{side[i]}</span>
              <span className="track">
                {quiet.map(([s, end]) => <i key={s} title={s + ' – ' + end + ' s'} style={{ left: percent(s), width: percent(end - s) }} />)}
                <em style={{ left: percent(time) }} />
              </span>
              <b>{quiet.reduce((total, [s, end]) => total + end - s, 0).toFixed(2)} s</b>
            </button>)}</div>
          <p className="method">{t('色块表示持续至少 0.24 秒的低音量。切换声音可对照停顿。')}</p>
        </section>
        <section>
          <h2>B　{clipLabel(selected, t)}</h2>
          {pair.some(c => c.mode === '混合' || c.edit?.parent === 'wearPace') &&
            <p className="detail mixNote">{t('混合版仅第 3 镜使用 Wan 3.0，其余为 MiniMax H3。')}</p>}
          <p className="detail meta">{selected.resolution}　{fps} fps　{Math.round(duration * fps)} f　{duration.toFixed(3)} s</p>
        </section>
        <div className="links"><a href={reviewBase + selected.file} target="_blank" rel="noopener noreferrer">
          {t('打开 B 版')}<ArrowUpRight />
        </a></div>
      </aside>
    </div>
    <footer><span>{t('切换版本保留播放位置')}</span><span>{t('空格播放或暂停，左右键逐帧，A / B 切换声音')}</span></footer>
  </div>
}
