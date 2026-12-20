import { useState, type ReactNode } from 'react'
import { AudioLines, Box, Check, ChevronDown, Eraser, Image, Loader2, RefreshCw, Sparkles, UserRound, Volume2, VolumeX } from 'lucide-react'
import type { RevealCue } from '@/api/videoAnalysis'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Segmented } from '@/components/ui/segmented'
import type { ViralShot } from '@/lib/viralDirection'
import type { DirectEditAudioMode, DirectEditSegment, ViralDirectEditOptions } from '@/lib/viralDirectEdit'
import { useT } from '@/stores/locale'
import type { ViralRole } from './ViralSources'

type StatusProps = {
  duration?: number
  loading: boolean
  retry: () => void
  segments: DirectEditSegment[]
  handoffCount?: number
  limitSec?: number
  onTrim?: () => void
  busy: boolean
}

export function DirectEditStatus({ duration, loading, retry, segments, handoffCount = 0, limitSec = 15, onTrim, busy }: StatusProps) {
  const t = useT()
  if (loading) return <p role="status"><Loader2 size={14} className="animate-spin" />{t('正在分析原片时间轴…')}</p>
  if (!duration || !segments.length) return <button type="button" className="viral-inline" onClick={retry} disabled={busy}>
    <RefreshCw size={13} />{t('重新分析')}
  </button>
  const cutAligned = segments.length > 1 && segments.slice(1).every((s) => !s.handoff)
  const label = segments.length === 1
    ? '原片 {seconds} 秒 · 单次复刻（按 {billed}s 计费）'
    : handoffCount > 0
      ? '原片 {seconds} 秒 · 分 {count} 段尾帧接续复刻（按 {billed}s 计费）'
      : cutAligned
        ? '原片 {seconds} 秒 · 按原片切镜分 {count} 段复刻（按 {billed}s 计费）'
        : '原片 {seconds} 秒 · 分 {count} 段复刻拼接（按 {billed}s 计费）'
  return <p role="status" className="tabular-nums">
    <span>
      {t(label)
        .replace('{seconds}', String(+duration.toFixed(2)))
        .replace('{count}', String(segments.length))
        .replace('{billed}', String(segments.reduce((sum, s) => sum + s.duration, 0)))}
    </span>
    {segments.length > 1 && onTrim && <button type="button" className="viral-inline" onClick={onTrim} disabled={busy}>
      {t('裁剪至 {limit}s 内').replace('{limit}', String(limitSec))}
    </button>}
  </p>
}

type Props = {
  shots?: ViralShot[]
  detectedReveal?: RevealCue
  revealShot?: number
  setRevealShot: (shot?: number) => void
  opts: ViralDirectEditOptions
  updateOpts: (patch: Partial<ViralDirectEditOptions>) => void
  hasProduct: boolean
  hasPerson: boolean
  hasScene: boolean
  openSource: (role: ViralRole) => void
  onQuickPrompt: (text: string, examples: string[]) => void
  busy: boolean
  children: ReactNode
}

const QUICK_EDITS = [
  '仅替换商品，保持原片人物、表情和背景不变',
  '替换模特人脸与穿搭，保留原片房间和动作节奏',
  '将原片背景替换为明亮现代简约客厅，保持人物和动作不变',
  '去除原片手套、卡通印花与无关配饰，保持自然裸手',
] as const

export function ViralDirectEditPanel({
  shots = [], detectedReveal, revealShot, setRevealShot,
  opts, updateOpts, hasProduct, hasPerson, hasScene, openSource,
  onQuickPrompt, busy, children,
}: Props) {
  const t = useT()
  const [examples, setExamples] = useState(false)
  const validShot = (n?: number): n is number => !!n && n >= 2 && n <= shots.length
  const revealOn = validShot(revealShot)
  const suggestedShot = validShot(detectedReveal?.reveal_shot) ? detectedReveal.reveal_shot : 2
  const presets = QUICK_EDITS.map(item => t(item))
  const targets = [
    { key: 'replaceProduct', label: '商品 / 穿搭', icon: Box, ready: hasProduct, role: 'product' },
    { key: 'replacePerson', label: '人物', icon: UserRound, ready: hasPerson, role: 'portrait' },
    { key: 'replaceBackground', label: '背景', icon: Image, ready: hasScene, role: 'scene' },
    { key: 'cleanSourceDetails', label: '清理杂物', icon: Eraser, ready: true, role: null },
  ] as const

  return <div className="viral-direct" data-testid="viral-direct-edit-plan">
    <section>
      <div className="viral-heading">
        <h2>{t('替换目标')}</h2>
        <span className="viral-note">{t('可多选')}</span>
      </div>
      <div className="viral-targets">
        {targets.map(({ key, label, icon: Icon, ready, role }) => {
          const on = opts[key] && ready
          return <button key={key} type="button" disabled={busy} aria-pressed={on}
            aria-haspopup={ready ? undefined : 'dialog'}
            onClick={() => {
              if (!ready && role) openSource(role)
              else updateOpts({ [key]: !on })
            }}>
            <Icon size={17} />
            <span>{t(label)}</span>
            <span className="viral-check">{on && <Check size={12} strokeWidth={3} />}</span>
            <small>{t(!role ? '手套、印花等' : ready ? on ? '已选择' : '已添加素材' : '添加素材')}</small>
          </button>
        })}
      </div>
      {shots.length >= 2 && <div className="viral-reveal">
        <label title={t('适合素颜/家居服转场盛装、妆前妆后对比类视频；不勾选则全片直接替换。')}>
          <input type="checkbox" checked={revealOn} disabled={busy}
            onChange={e => setRevealShot(e.target.checked ? suggestedShot : undefined)} />
          {t('保留前后变身效果')}
        </label>
        {revealOn && <select aria-label={t('变身起始镜头')} value={revealShot} disabled={busy}
          onChange={e => setRevealShot(Number(e.target.value))}>
          {shots.slice(1).map((shot, i) => {
            const at = shot.sourceCut?.start ?? shots.slice(0, i + 1).reduce((sum, s) => sum + s.seconds, 0)
            return <option key={i} value={i + 2}>
              {t('第 {n} 镜 · {sec}s 起').replace('{n}', String(i + 2)).replace('{sec}', String(+at.toFixed(2)))}
            </option>
          })}
        </select>}
      </div>}
    </section>
    <section className="viral-instructions">
      <div className="viral-heading">
        <h3>{t('修改指令')} <span className="viral-note font-normal">{t('选填')}</span></h3>
        <Popover open={examples} onOpenChange={setExamples}>
          <PopoverTrigger asChild>
            <button type="button" className="viral-inline" disabled={busy}>
              <Sparkles size={14} />{t('快捷指令')}<ChevronDown size={13} />
            </button>
          </PopoverTrigger>
          <PopoverContent align="end" collisionPadding={12} className="w-80 max-w-[calc(100vw-24px)] p-1.5" aria-label={t('快捷指令')}>
            {presets.map(item => <button type="button" key={item}
              className="w-full rounded-lg px-3 py-2 text-left text-xs leading-relaxed hover:bg-panel focus-visible:bg-panel"
              onClick={() => { onQuickPrompt(item, presets); setExamples(false) }}>
              {item}
            </button>)}
          </PopoverContent>
        </Popover>
      </div>
      {children}
    </section>
    <section>
      <div className="viral-heading"><h3>{t('成片音轨')}</h3></div>
      <Segmented<DirectEditAudioMode> className="viral-audio" aria-label={t('成片音轨')} value={opts.audioMode}
        options={[
          { value: 'source', label: t('保留原声'), icon: <Volume2 />, disabled: busy },
          { value: 'generated', label: t('模型配音'), icon: <AudioLines />, disabled: busy },
          { value: 'mute', label: t('静音'), icon: <VolumeX />, disabled: busy },
        ]}
        onChange={audioMode => updateOpts({ audioMode })} />
    </section>
  </div>
}
