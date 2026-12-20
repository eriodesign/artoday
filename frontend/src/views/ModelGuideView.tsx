import { Link, useSearchParams } from 'react-router-dom'
import { ArrowLeft, ArrowUpRight, ChevronDown, Clapperboard, Lightbulb, Mic2, UserRound, UsersRound } from 'lucide-react'
import { TrailTabs, TrailTitle } from '@/components/market/Trail'
import { publicModelText } from '@/lib/models'
import { ModelIcon } from '@/components/studio/ModelIcon'
import { Check } from '@/components/ui/switch'
import { creditUnitFor, intlLocaleFor } from '@/i18n'
import { useLocale, useT } from '@/stores/locale'
import { useAuthStore } from '@/stores/auth'
import { ModelReview } from './ModelReview'
import { modelTrials, trialDate, type ModelTrial } from './modelTrials'
import '@/styles/helpPage.css'
import '@/styles/modelGuide.css'

function QuietTrack({ duration, gaps, trial }: { duration: number; gaps: ModelTrial['quiet']; trial?: ModelTrial }) {
  const t = useT()
  const lang = intlLocaleFor(useLocale())
  const total = gaps.reduce((sum, [start, end]) => sum + end - start, 0)
  const seconds = (value: number) => value.toLocaleString(lang, { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  return <details className={trial ? '' : 'mg-ref'}>
    <summary className="mg-row">
      <span className="mg-name">{trial
        ? <><ModelIcon code={trial.model} />{publicModelText(trial.model)} <small>{t(trial.version)}</small></>
        : <><Clapperboard size={18} />{t('原片')}</>}</span>
      <span className="mg-track" aria-hidden>
        {gaps.map(([start, end]) =>
          <span key={start} style={{ left: start / duration * 100 + '%', width: (end - start) / duration * 100 + '%' }} />)}
      </span>
      <span className="mg-total">{seconds(total)} s<ChevronDown size={15} /></span>
    </summary>
    <ul className="mg-intervals" aria-label={t('低音量区间')}>
      {gaps.map(([start, end]) => <li key={start}>{seconds(start)}–{seconds(end)} s</li>)}
    </ul>
  </details>
}

export default function ModelGuideView() {
  const t = useT()
  const locale = useLocale()
  const inWorkspace = useAuthStore(s => !!s.user && (!s.user.is_super_admin || !!s.user.admin_studio))
  const lang = intlLocaleFor(locale)
  const [params, setParams] = useSearchParams()
  const sample = modelTrials.find(group => group.id === params.get('scene')) ?? modelTrials[0]
  const duration = sample.duration.toLocaleString(lang, { maximumFractionDigits: 3 })
  const matched = sample.trials.filter(trial => trial.version !== '首轮成片')
  const compare = params.get('compare') === '1'
  const visible = compare || !matched.length ? sample.trials : matched
  const show = (scene: string, includeFirst: boolean) =>
    setParams(includeFirst ? { scene, compare: '1' } : { scene }, { replace: true })
  return <div className="cape">
    <div role="main" className="page help-page model-guide">
      <Link className="mg-back" to={inWorkspace ? '/help' : '/'}><ArrowLeft size={15} />{inWorkspace ? t('文档') : 'Artoday'}</Link>
      <TrailTitle title={t('视频模型实测')} sub={t('用同一款齐肩假发，比较英语口播、试戴动作和实扣积分。')}>
        <Link className="action primary" to="/apps/viral-video">{t('打开爆款复刻')}<ArrowUpRight size={16} /></Link>
      </TrailTitle>
      <div className="native help-body">
        <div className="mg-chooser">
          <TrailTabs label={t('测试场景')} value={sample.id} change={scene => show(scene, compare)}
            items={modelTrials.map(({ id, title }) => [id, <>
              {id === 'solo' ? <UserRound size={16} /> : <UsersRound size={16} />}{t(title)}
            </>])} />
          <time dateTime={trialDate}>{new Date(trialDate).toLocaleDateString(lang, { dateStyle: 'medium', timeZone: 'UTC' })}</time>
        </div>
        <ModelReview key={`player-${sample.id}`} id={sample.id} duration={sample.duration} fps={sample.fps} />
        <section className="mg-report" aria-label={t(sample.title)}>
          <div className="mg-prompt">
            <h2>{t(sample.goal)}</h2>
            <span>{duration} s · {sample.fps} fps</span>
          </div>
          <p className="mg-guidance">{t(sample.guidance)}</p>
          {matched.length > 0 && matched.length < sample.trials.length &&
            <div className="mt-3"><Check checked={compare} label={t('加入首轮对照')} onChange={on => show(sample.id, on)} /></div>}
          <figure aria-label={t('低音量区间')}>
            <div className="mg-axis" aria-hidden><div>
              {[0, 1, 2, 3, 4].map(i => <span key={i}>
                {(sample.duration * i / 4).toLocaleString(lang, { maximumFractionDigits: 2 })} s
              </span>)}
            </div></div>
            <QuietTrack key={sample.id} duration={sample.duration} gaps={sample.reference} />
            {visible.map(trial =>
              <QuietTrack key={sample.id + trial.model + trial.version} duration={sample.duration} gaps={trial.quiet} trial={trial} />)}
            <figcaption>{t('色块标出持续至少 0.24 秒的低音量区间，数字为合计时长。背景音乐可能掩盖停顿。')}</figcaption>
          </figure>
        </section>
        <div className="mg-results">
          {visible.map(trial => <article key={trial.model + trial.version}>
            <div className="mg-meta">
              <h3><ModelIcon code={trial.model} size={21} />{publicModelText(trial.model)}</h3>
              <small>{t(trial.version)} · {trial.resolution}</small>
              <span>{t(trial.paidRetry ? '含重试实扣' : '单次实扣')} <b>{trial.charged.toLocaleString(lang)}</b> {creditUnitFor(locale, trial.charged)}</span>
            </div>
            <div className="mg-notes">
              <strong>{t(trial.takeaway)}</strong>
              <p><Mic2 size={17} />{t(trial.speech)}</p>
              <p><Clapperboard size={17} />{t(trial.action)}</p>
            </div>
          </article>)}
        </div>
        <aside className="help-note"><Lightbulb size={17} /><p>{t(sample.tip)}</p></aside>
        <details className="mg-method" key={sample.id}>
          <summary>{t('本轮逐镜指令示例')}</summary>
          <p>{t(sample.prompt)}</p>
          {sample.analysisNote && <p>{t(sample.analysisNote)}</p>}
        </details>
        {sample.id === 'solo' && <details className="mg-method">
          <summary>{t('换模型只重跑失败的镜头')}</summary>
          <p>{t('另一次单人试戴中，MiniMax H3 完成了第 1、2、4 镜。第 3 镜多次失败，只把这一镜改用 Wan 3.0，保留其余三镜。')}</p>
          <p>{t('第 1、2、4 镜和初次分析共 442 积分，两次重新分析共 2 积分，换模型补镜和分析共 123 积分。累计预扣 924 积分，退回 357 积分，实扣 567 积分。')}</p>
          <p>{t('直出 34.8 秒，切点全部对齐，台词没有重复。低音量区间合计 7.12 秒，14.98–16.30 秒停顿明显。20.5 秒切换模型时，色温、音色和衣袖都变了。')}</p>
          <p>{t('用 Artoday「删减口播」重新合成，未额外扣费。低音量合计从 7.12 秒降到 5.42 秒，但在 8.433 秒和 15.7 秒处多检测到两个切点。')}</p>
        </details>}
        <details className="mg-method">
          <summary>{t('测试方法与计费')}</summary>
          <p>{t('单人原片有 4 镜，双人原片有 5 镜。每种设置只测一条成片，建议在同一场景、同一轮内比较模型。')}</p>
          <p>{t('时长、低音量区间和积分都取自系统直接合成的版本，不含后期剪辑或调音。')}</p>
          <p>{t('在同一场景中，「逐镜控制」使用相同素材和台词。「调整脚本」另改了台词或分段，效果差异也可能来自这些改动。')}</p>
          <p>{t(sample.renderPlan)}</p>
          <p>{t('每条记录对应一次成片任务，含该任务的分析和重试费用。不同场景、分辨率和重试次数会影响总价。运行前请查看当前预估。')}</p>
          <p>{t('可选的「听辨口播与动作」单独计费。单人原片实扣 2 积分，双人原片实扣 1 积分。补入镜头中间帧后再次听辨双人原片，另扣 2 积分。')}</p>
          <p>{t('以单人试戴首轮成片为例，MiniMax H3 生成全部片段花了 509 积分。为修正台词和发型重跑两段，又花了 371 积分。')}</p>
          <p>{t('即使成片任务失败，已完成的片段也可能产生费用。重试前先查看任务明细，优先重跑失败的片段。')}</p>
          <p>{t('按 20 毫秒分帧，标出能量比本条音轨第 90 百分位低约 21 dB 的连续区间，包含片头和片尾。口音、语气与动作由回放对比判断。')}</p>
        </details>
      </div>
    </div>
  </div>
}
