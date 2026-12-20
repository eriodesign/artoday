import { ArrowRight, Check, TriangleAlert } from 'lucide-react'
import type { ReactNode } from 'react'
import type { FlowRun } from '@/api/flows'
import { useLocale, useT } from '@/stores/locale'
import { directorOutcome } from '@/lib/viralHistory'
import { actionVerdictLabels } from '@/lib/viralAutoEdit'

export function ViralDirectorResult({ run, download, children }: {
  run: FlowRun
  download: ReactNode
  children: ReactNode
}) {
  const t = useT()
  const locale = useLocale()
  const outcome = directorOutcome(run)
  const edit = outcome?.autoEdit
  const notes = edit && [
    edit.repaired && (edit.lipSync === 'voiceover' ? t('已采用自动旁白，未做口型同步')
      : edit.lipSync === 'aligned' ? t('已修复口播并对齐口型')
      : edit.lipSync === 'unverified' ? t('已修复口播，口型同步尚未验证')
      : t('已自动修复口播')),
    !edit.repaired && !outcome?.speechWarning && edit.speech === 'verified' && t('已核对成片口播'),
    edit.total > 0 && (!outcome?.actionWarning || edit.matched < edit.total) &&
      t('动作匹配 {matched}/{total}').replace('{matched}', String(edit.matched)).replace('{total}', String(edit.total)),
  ].filter(Boolean)
  const warnings = outcome
    ? [...new Set([outcome.warning, outcome.speechWarning, outcome.actionWarning, outcome.visualWarning].filter((s): s is string => !!s))]
    : ['部分检查未完成，已保留可播放版本']
  const rows = outcome && [
    outcome.links > 0 && t('已用上一段画面接续 {n} 处').replace('{n}', String(outcome.links)),
    outcome.versions > 1 && t('已比较 {n} 个剪辑版本').replace('{n}', String(outcome.versions)),
    (outcome.method === 'hybrid' || edit?.visualRepaired) && t('已自动择优拼接画面'),
    !outcome.method ? false : ['motion', 'gesture'].includes(outcome.method) ? t('已自动校准动作时机')
      : outcome.method === 'reframe' ? t('已调整接缝处的取景')
      : outcome.method === 'cuts' ? t('已按原片校准剪辑节奏')
      : outcome.method === 'hybrid' || edit?.visualRepaired ? false
      : outcome.versions > 1 ? t('保留首版剪辑') : t('保留原有节奏'),
    outcome.retake === 'selected' && t('已采用补拍片段'),
    outcome.retake === 'kept' && t('补拍未改善整体效果，已保留原版'),
    outcome.retake === 'failed' && t('补拍未完成，已保留原版'),
  ].filter(Boolean)
  return <div className="vl-director" data-testid="viral-director-result">
    <div className="flex flex-col gap-3">
      {download}
      {edit && <div className="grid gap-1 tabular-nums" data-testid="viral-auto-edit">
        <b>{t('{0} 秒').replace('{0}', String(+edit.duration.toFixed(2)))}
          {edit.reused > 0 && <> · {t('已保留 {n} 个生成片段').replace('{n}', String(edit.reused))}</>}</b>
        {!!notes?.length && <span>{notes.join(' · ')}</span>}
      </div>}
      {outcome && <div className="grid gap-2">
        {outcome.shots > 0 && <b>{t('已对照原片检查 {n} 个镜头').replace('{n}', String(outcome.shots))}</b>}
        {rows?.map(row => <span className="flex items-start gap-2" key={String(row)}>
          <Check size={14} className="mt-0.5 shrink-0 text-mark" />{row}
        </span>)}
      </div>}
      {!!warnings.length && <div className="flex items-start gap-2 rounded-lg bg-editor-surface-2 p-3" role="status">
        <TriangleAlert size={15} className="mt-0.5 shrink-0" />
        <span>{warnings.map(w => t(w)).join(' · ')}</span>
      </div>}
    </div>
    <details key={run.items?.[0]?.final?.[0]?.url}>
      <summary className="vl-row"><strong>{t('专业剪辑与验收详情')}</strong><ArrowRight size={14} /></summary>
      <div className="vl-director-details">
        {!!edit?.events.length && <section data-testid="viral-auto-events">
          <b>{t('自动核对记录')}</b>
          <ol className="mt-2 max-h-56 space-y-2 overflow-y-auto">
            {edit.events.map((event, i) => <li key={i}
              className="grid gap-1 rounded-lg bg-editor-surface-2 p-2 text-xs leading-relaxed [overflow-wrap:anywhere]">
              <div className="flex flex-wrap justify-between gap-x-2">
                <strong>{t(event.action)}</strong>
                <span className={event.status === 'match' ? '' : 'text-hot'}>{t(actionVerdictLabels[event.status])}</span>
              </div>
              <span className="tabular-nums">{t('原片')} {event.start.toFixed(2)}–{event.end.toFixed(2)}s
                {event.observed != null && <> · {t('成片')} {event.observed.toFixed(2)}s</>}</span>
              {locale === 'zh' && <span className="text-mute" data-i18n-skip>{event.evidence}</span>}
            </li>)}
          </ol>
        </section>}
        {children}
      </div>
    </details>
  </div>
}
