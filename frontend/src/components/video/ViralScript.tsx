import { useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useFilmstrip } from './ViralLivePlayer'
import { Loader2, Plus, RefreshCw, Trash2 } from 'lucide-react'
import { useT } from '@/stores/locale'
import { Segmented } from '@/components/ui/segmented'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { resizeViralShots, type ViralDirection, type ViralShot, type ViralVideoRef } from '@/lib/viralVideo'
import type { ViralCutPlan } from './useViralCuts'
import { fitSourceShots, toSeconds } from '@/lib/viralTiming'
import { speechWindows } from '@/lib/viralPerformance'
import { narrationFit, shotSpeechFits } from '@/lib/narrationBudget'
import { ViralCuts } from './ViralCuts'
import { ViralPerformance } from './ViralPerformance'
import { ViralListen } from './ViralListen'

const cameras = {
  auto: '自动', close: '特写', medium: '中景', wide: '远景', push: '推进', follow: '跟拍', overhead: '俯拍',
  whip_pan: '快速横摇', orbit: '环绕', handheld: '手持',
}

type Props = {
  track: HTMLDivElement | null
  visible: boolean
  clip: ViralVideoRef | null
  plan: ViralCutPlan
  seek: (time: number) => void
  edited: boolean
  restore: () => void
  direction: ViralDirection
  duration: number
  language: string
  update: (patch: Partial<ViralDirection>) => void
  extraActions?: ReactNode
  children: ReactNode
}

export function ViralScript({ track, visible, clip, duration, direction, update, plan, edited, seek, restore, language, extraActions, children }: Props) {
  const t = useT()
  const shotEditor = useRef<HTMLDivElement>(null)
  const [selection, setSelection] = useState(0)
  const { customShots, followSource } = direction
  const fit = followSource ? fitSourceShots : resizeViralShots
  const min = followSource ? .1 : 1
  const full = (shots: ViralShot[]) => (shots.length + 1) * (min * 1000) > Math.round(duration * 1000)
  const paceOff = !followSource && !customShots && !direction.style.includes('pace')
  const shots = customShots || followSource ? direction.shots : paceOff ? [] : plan.shots
  const index = Math.max(0, Math.min(selection, shots.length - 1))
  const shot = shots[index]
  const speechFits = shotSpeechFits(shots, language)
  const narration = narrationFit(shots, language)
  const shotFit = speechFits[index]
  const maxSeconds = toSeconds((duration - min * (shots.length - 1)) * 1000)
  const change = (patch: Partial<ViralShot>) => update({
    shots: shots.map((s, i) => i === index ? { ...s, ...patch } : s),
  })
  const remove = () => {
    if (shots.length <= 1) return
    setSelection(Math.min(index, shots.length - 2))
    update({ shots: fit(shots.filter((_, i) => i !== index), duration) })
  }
  const add = () => {
    if (full(shots)) return
    const next = [...shots, { seconds: Math.max(min, Math.round(duration / Math.max(shots.length, 1))), camera: 'auto', action: '', speech: '' }]
    setSelection(next.length - 1)
    update({ customShots: true, shots: fit(next, duration) })
  }
  const setSeconds = (seconds: number) => {
    if (followSource && (!Number.isFinite(seconds) || seconds < min || seconds > maxSeconds)) return
    const rest = fit(shots.filter((_, i) => i !== index), duration - seconds)
    rest.splice(index, 0, { ...shot, seconds })
    update({ shots: rest })
  }
  const samples = Math.max(1, Math.min(16, Math.floor(28 / Math.max(1, shots.length))))
  const strip = useFilmstrip(JSON.stringify([!!track, visible, clip?.url, followSource,
    shots.map(shot => followSource ? shot.seconds : [shot.sourceCut?.start, shot.sourceCut?.end])]))
  let end = 0
  return <section className="viral-script">
    <div className="viral-heading">
      <div className="flex flex-wrap items-center gap-3">
        <h2>{t('拍摄脚本')}</h2>
        {clip && plan.shots.length > 0 && <ViralCuts clip={clip} duration={duration} plan={plan} edited={edited} apply={() => {
          setSelection(0)
          restore()
        }} />}
        {clip && followSource && plan.cuts.length > 0 && (!edited || customShots) &&
          <ViralListen key={JSON.stringify([clip.url, language, plan.cuts.map(c => [c.start, c.end])])}
            url={clip.url} language={language} shots={direction.shots} cuts={plan.cuts}
            apply={shots => update({ customShots: true, shots })} />}
        {extraActions}
      </div>
      <Segmented aria-label={t('拍摄脚本')} value={customShots ? 'custom' : 'auto'}
        options={[{ value: 'auto', label: t('自动编排') }, { value: 'custom', label: t('逐镜控制') }]}
        onChange={value => update({ customShots: value === 'custom' })} />
    </div>
    {children}
    <div className="viral-note mt-3 flex flex-wrap items-center gap-x-3 gap-y-1" role="status">
      {!clip ? <span>{t('选择参考视频后会自动分析分镜。')}</span> : plan.loading
        ? <span className="flex items-center gap-2"><Loader2 className="animate-spin" size={14} />{t('正在分析原片分镜…')}</span>
        : plan.shots.length && paceOff ? t('已关闭剪辑节奏，自动编排将重新安排镜头。')
        : plan.shots.length ? <>
          <strong className="text-editor-text">{t('原片 {source} 镜，成片建议 {target} 镜')
            .replace('{source}', String(plan.cuts.length)).replace('{target}', String(plan.shots.length))}</strong>
          {edited ? t('已保留手动分镜。应用原片节奏会替换当前编辑。') : !customShots ? t('切换到逐镜控制即可编辑。动作和口播将在生成时补全。')
            : t('已根据原片节奏分配时长，可逐镜调整。')}
        </> : <>
          <span>{t('分析失败，可重试或手动添加镜头。')}</span>
          <button className="viral-inline text-mark!" type="button" onClick={plan.retry}><RefreshCw size={14} />{t('重新分析')}</button>
        </>}
      {!shots.length && !plan.shots.length && !plan.loading &&
        <button className="viral-inline text-mark!" type="button" onClick={add}><Plus size={14} />{t('手动添加镜头')}</button>}
    </div>
    {track && shots.length > 0 && createPortal(<>
      <div className="viral-track-title"><b>{t('分镜')}</b>
        <span>{shots.length} {t('镜头')} · {duration}s</span>
        <span>{t(customShots ? '逐镜控制' : '自动编排')}</span>
      </div>
      <div ref={strip} className="viral-timeline" role="group" aria-label={t('镜头')}>
        {shots.map((s, i) => {
          const start = end
          end = toSeconds((end + s.seconds) * 1000)
          // A kept manual shot can point to the previous clip. Only seek a
          // report produced by the current upload or trim.
          const cut = followSource ? { start, end } : plan.cuts.find(c => c === s.sourceCut)
          const source = cut && t('原片') + ' ' + cut.start.toFixed(1) + 's'
          return <button key={i} type="button" aria-pressed={customShots && index === i} onClick={() => {
            if (cut) seek(cut.start + Math.min(.08, (cut.end - cut.start) / 2))
            if (!customShots && edited) return
            setSelection(i)
            if (!customShots) update({ customShots: true })
            requestAnimationFrame(() => shotEditor.current?.scrollIntoView({ block: 'nearest' }))
          }}
            style={{ flexGrow: s.seconds }} aria-label={[t('镜头') + ' ' + (i + 1), start + '–' + end + 's', source].filter(Boolean).join(' · ')}>
            {clip && cut && <span className="viral-samples" aria-hidden>
              {Array.from({ length: samples }, (_, j) => {
                const at = cut.start + (cut.end - cut.start) * (j + .5) / samples
                return <canvas key={clip.url + ':' + at} data-film={clip.url} data-at={at} />
              })}
            </span>}
            <span><b>{String(i + 1).padStart(2, '0')}</b> {start}–{end}s</span>
            {source && !followSource && <small>{source}</small>}
          </button>
        })}
        {customShots && <button type="button" disabled={full(shots)} onClick={add} title={t('添加镜头')} aria-label={t('添加镜头')}><Plus size={17} /></button>}
      </div>
    </>, track)}
    {customShots && shot && <>
      {!followSource && shots.length > duration && <p className="text-xs text-hot">{t('已保留全部镜头，请减少镜头数或延长成片。')}</p>}
      <div ref={shotEditor} className="viral-shot">
        <label>
          {t('运镜')}
          <Select value={shot.camera} onValueChange={camera => change({ camera })}>
            <SelectTrigger aria-label={t('运镜')}><SelectValue /></SelectTrigger>
            <SelectContent>{Object.entries(cameras).map(([value, label]) =>
              <SelectItem key={value} value={value}>{t(label)}</SelectItem>)}</SelectContent>
          </Select>
        </label>
        <label title={t('调整时长会同步分配其余镜头的时间。')}>
          {t('时长')}
          {followSource ? <input type="number" min={min} max={maxSeconds} step="0.001"
            key={index + '-' + shot.seconds} disabled={shots.length === 1} aria-label={t('时长')}
            defaultValue={shot.seconds} onBlur={e => {
              const value = +e.currentTarget.valueAsNumber.toFixed(3)
              e.currentTarget.value = String(shot.seconds)
              if (value !== shot.seconds) setSeconds(value)
            }} onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur() }} />
            : <Select value={String(shot.seconds)} onValueChange={v => setSeconds(Number(v))} disabled={shots.length === 1 || shots.length >= duration}>
            <SelectTrigger aria-label={t('时长')}><SelectValue /></SelectTrigger>
            <SelectContent>{Array.from({ length: Math.max(1, duration - shots.length + 1) }, (_, i) =>
              <SelectItem key={i} value={String(i + 1)}>{i + 1} s</SelectItem>)}</SelectContent>
          </Select>}
        </label>
        <label className="viral-action">{t('镜头动作')}
          <textarea maxLength={300} rows={shot.action.length > 34 ? 3 : 1} value={shot.action}
            placeholder={t('例如，转动瓶身展示喷头')} onChange={e => change({ action: e.target.value })} />
        </label>
        <button type="button" disabled={shots.length === 1} aria-label={t('删除镜头')} title={t('删除镜头')} onClick={remove}>
          <Trash2 size={16} />
        </button>
        <label className="viral-speech">{t('口播台词')}
          <textarea rows={shot.speech.length > 40 ? 3 : 1} value={shot.speech} maxLength={300} placeholder={t('留空自动撰写')} onChange={e => change({ speech: e.target.value })} />
          {shot.pauses?.trim() && <span className="viral-note">{speechWindows(shot).length
            ? t('已按停顿安排每行台词。')
            : t('在每次停顿处换行，让每行台词对应一个说话时段。')}</span>}
          {shotFit?.over && <span className="viral-note text-hot" role="status">
            {t('这句约 {chars} 字，{seconds} 秒按正常语速约能说 {capacity} 字，建议精简约 {excess} 字，避免语速过快或超时。')
              .replace('{chars}', String(shotFit.characters)).replace('{seconds}', shotFit.seconds.toFixed(1))
              .replace('{capacity}', String(shotFit.capacity)).replace('{excess}', String(shotFit.excess))}
          </span>}
          {shotFit && !shotFit.over && <span className="viral-note">
            {t('约 {chars} 字 / {seconds} 秒，正常语速可容纳约 {capacity} 字。')
              .replace('{chars}', String(shotFit.characters)).replace('{seconds}', shotFit.seconds.toFixed(1))
              .replace('{capacity}', String(shotFit.capacity))}
          </span>}
        </label>
        <ViralPerformance key={index} url={clip?.url} shot={shot} change={change} seek={seek}
          pace={direction.style.includes('pace')} action={direction.style.includes('action')} />
      </div>
      {narration.over && <p className="viral-note text-hot" role="status">
        {t('全部口播约 {chars} 字，原片节奏下约能容纳 {capacity} 字，建议整体精简约 {pct}%，否则配音会被压缩或成片变长。')
          .replace('{chars}', String(narration.characters)).replace('{capacity}', String(narration.capacity))
          .replace('{pct}', String(Math.round(narration.reduction * 100)))}
      </p>}
      <p className="viral-note">{t('镜头时间为生成指引，实际切点可能略有偏差。')}</p>
    </>}
  </section>
}
