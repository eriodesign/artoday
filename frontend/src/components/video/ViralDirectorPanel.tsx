import type { ReactNode } from 'react'
import { Film, Layers, Loader2, RefreshCw, Scissors, Sparkles } from 'lucide-react'
import type { RevealCue } from '@/api/videoAnalysis'
import type { ViralShot } from '@/lib/viralDirection'
import { useT } from '@/stores/locale'

type Props = {
  hasVideo: boolean
  duration?: number
  loading: boolean
  retry: () => void
  segments: number
  continuity: boolean
  handoffs: number
  shots?: ViralShot[]
  detectedReveal?: RevealCue
  revealShot?: number
  setRevealShot?: (shot?: number) => void
  beforeLook?: boolean
  retake: boolean
  setRetake: (value: boolean) => void
  busy: boolean
  children: ReactNode
}

export function ViralDirectorPanel({
  hasVideo, duration, loading, retry, segments, continuity, handoffs,
  shots, detectedReveal, revealShot, setRevealShot, beforeLook,
  retake, setRetake, busy, children,
}: Props) {
  const t = useT()
  const multiShot = (shots?.length ?? 0) >= 2
  const revealOn = !!(multiShot && revealShot && revealShot >= 2 && revealShot <= (shots?.length ?? 0))
  const revealIndex = revealOn ? revealShot! : (detectedReveal?.reveal_shot && detectedReveal.reveal_shot >= 2 && detectedReveal.reveal_shot <= (shots?.length ?? 0) ? detectedReveal.reveal_shot : 2)
  const revealAt = multiShot ? (shots![revealIndex - 1]?.sourceCut?.start ?? shots!.slice(0, revealIndex - 1).reduce((s, sh) => s + sh.seconds, 0)) : 0
  return <div className="space-y-4" data-testid="viral-director-plan">
    <div className="space-y-2.5 rounded-xl bg-panel px-3.5 py-3 text-xs leading-relaxed" role="status">
      <div className="flex items-start gap-2">
        {loading ? <Loader2 size={15} className="mt-0.5 shrink-0 animate-spin" /> : <Film size={15} className="mt-0.5 shrink-0 text-mark" />}
        <span className="font-semibold tabular-nums">{loading ? t('正在分析原片分镜…')
          : duration && duration <= 120 && segments
            ? t('原片 {seconds} 秒 · 分 {count} 段生成').replace('{seconds}', String(+duration.toFixed(3))).replace('{count}', String(segments))
            : t('上传原片和商品图，自动安排镜头与节奏。')}</span>
      </div>
      {hasVideo && !loading && (!duration || duration <= 120) && !segments && <button
        type="button" className="viral-inline" onClick={retry} disabled={busy}><RefreshCw size={13} />{t('重新分析')}</button>}
      {continuity && <div className="flex items-start gap-2">
        <Layers size={15} className="mt-0.5 shrink-0 text-mark" />
        <span>{t('统一人物与场景')} · {beforeLook ? t('变身前 + 盛装双参考图') : <>{t('统一参考图')} × 1</>}
          {!!handoffs && <> · {t('计划接续 {count} 处长镜头').replace('{count}', String(handoffs))}</>}</span>
      </div>}
      {revealOn && <div className="flex items-start gap-2">
        <Sparkles size={15} className="mt-0.5 shrink-0 text-mark" />
        <span className="tabular-nums">{detectedReveal ? t('已识别前后变身') : t('前后变身模式')} · {t('第 {n} 镜起盛装展示（{sec}s 处转场）').replace('{n}', String(revealIndex)).replace('{sec}', String(+revealAt.toFixed(1)))}</span>
      </div>}
      <p className="flex items-start gap-2 text-mute"><Scissors size={15} className="mt-0.5 shrink-0 text-mark" />
        {t('确认总价后自动生成、校剪和择优，无需逐段确认。')}</p>
    </div>
    {multiShot && setRevealShot && <div className="space-y-2 rounded-xl border border-line bg-panel/60 px-3.5 py-3">
      <label className="flex cursor-pointer items-start gap-2.5 text-sm">
        <input type="checkbox" className="mt-0.5 size-4 shrink-0 accent-mark" checked={revealOn} disabled={busy}
          aria-label={t('保留前后变身效果')} onChange={e => setRevealShot(e.target.checked ? revealIndex : undefined)} />
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-1.5 font-medium">
            {t('保留前后变身效果')}
            {detectedReveal && <span className="rounded-full bg-lime/25 px-2 py-0.5 text-[11px] font-semibold text-mark">{t('自动识别')}</span>}
          </span>
          <span className="viral-note mt-1 block">{revealOn
            ? t('变身前保持素颜/日常铺垫（不提前露商品），转场后盛装锁定商品细节并自动还原转场与卡点原声。')
            : t('适合素颜/家居服转场盛装、妆前妆后对比类视频；不勾选则全程穿着或展示商品。')}</span>
        </span>
      </label>
      {revealOn && (shots?.length ?? 0) > 2 && <div className="flex items-center gap-2 pl-6.5 text-xs">
        <span className="text-mute">{t('变身起始镜头')}</span>
        <select className="rounded-lg border border-line bg-sheet px-2.5 py-1 text-xs font-medium text-editor-text"
          aria-label={t('变身起始镜头')} value={revealIndex} disabled={busy}
          onChange={e => setRevealShot(Number(e.target.value))}>
          {shots!.slice(1).map((shot, idx) => {
            const num = idx + 2
            const at = shot.sourceCut?.start ?? shots!.slice(0, num - 1).reduce((s, sh) => s + sh.seconds, 0)
            return <option key={num} value={num}>{t('第 {n} 镜 · {sec}s 起').replace('{n}', String(num)).replace('{sec}', String(+at.toFixed(1)))}</option>
          })}
        </select>
      </div>}
    </div>}
    <div>
      <h3 className="text-sm font-semibold">{t('创作要求')} <span className="text-xs font-normal text-mute">{t('选填')}</span></h3>
      {children}
    </div>
    <label className="flex cursor-pointer items-start gap-2.5 text-sm">
      <input type="checkbox" className="mt-0.5 size-4 shrink-0 accent-mark" checked={retake} disabled={busy}
        aria-label={t('允许自动补拍一段')} onChange={e => setRetake(e.target.checked)} />
      <span>{t('允许自动补拍一段')}
        <span className="viral-note mt-1 block">{retake
          ? t('上限包含一次补拍。补拍后即使未采用也会计费，未使用的预留积分将退回。')
          : t('默认仅用已生成的素材修剪，不额外生成。')}</span>
      </span>
    </label>
  </div>
}
