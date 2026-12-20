import { useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react'
import { AudioLines, Download, FileJson, Loader2, Scissors, X } from 'lucide-react'
import { checkSpeech, type SpeechCheckResult, type SpeechCheckWord } from '@/api/videoAnalysis'
import { Button } from '@/components/ui/button'
import { cleanError } from '@/lib/brand'
import { downloadBlob } from '@/lib/media'
import { cuesSrt, parseSpokenWords, speechMatchesScript, spokenCues, spokenText, spokenTimeline } from '@/lib/spokenCaptions'
import { toast } from '@/lib/toast'
import type { deliveryPlan } from '@/lib/viralDelivery'
import { useBillingStore } from '@/stores/billing'
import { useT } from '@/stores/locale'

type Props = {
  /** The delivered film. */
  url: string
  project?: string
  film?: ReturnType<typeof deliveryPlan>
  /** One script line per shot; empty lines are allowed. */
  lines: string[]
  language?: string
  busy?: boolean
  /** Seconds on the delivered film. */
  seek: (time: number) => void
  editWords: (words: SpeechCheckResult['words']) => void
}

type Quote = { credits: number; model: string }
const MAX_IMPORT_BYTES = 1024 * 1024
const seconds = (n: number) => n.toFixed(2) + 's'

/** Listens to the delivered film and compares what is said with the script. Every run is quoted first. */
export function ViralSpeechCheck(props: Props) {
  // Anything that changes the question starts over with a fresh panel.
  return <SpeechCheck key={JSON.stringify([props.project ?? '', props.url, props.lines, props.language ?? ''])} {...props} />
}

function acceptable(reply: Partial<SpeechCheckResult> & { credits: number; model?: string }, quote: Quote, lines: number) {
  return reply.model === quote.model && Number.isFinite(reply.credits) && reply.credits >= 0 && reply.credits <= quote.credits &&
    Array.isArray(reply.words) && Array.isArray(reply.lines) && reply.lines.length === lines &&
    !!reply.match && Array.isArray(reply.match.missing) && Array.isArray(reply.match.extra)
}

function SpeechCheck({ url, project, film, lines, language, busy, seek, editWords }: Props) {
  const t = useT()
  const [pending, setPending] = useState<'quote' | 'check'>()
  const [quote, setQuote] = useState<Quote>()
  const [result, setResult] = useState<SpeechCheckResult>()
  const [localWords, setLocalWords] = useState<SpeechCheckWord[]>()
  const [reading, setReading] = useState(false)
  const [error, setError] = useState('')
  const request = useRef<AbortController | null>(null)
  const picker = useRef<HTMLInputElement>(null)
  useEffect(() => () => request.current?.abort(), [])

  const script = useMemo(() => lines.map(line => line.trim()).filter(Boolean), [lines])
  const transcriptOnly = script.length === 0
  const words = localWords ?? result?.words
  const measured = useMemo(() => {
    if (!film || !words?.length) return
    const timeline = spokenTimeline(film.shots, film.fps, words)
    const cues = timeline.segments.flatMap(({ start, end, words: own }) =>
      (spokenCues({ from: start, length: end - start, rate: 1 }, spokenText(own), own) ?? [])
        .map(cue => ({ at: cue.start + start, to: cue.end + start, text: cue.text })))
    return { timeline, cues }
  }, [film, words])

  if (transcriptOnly && (!film || film.final.args?.audio_mode === 'mute')) return null

  async function run(estimate: boolean) {
    if (request.current || busy || (!estimate && !quote)) return
    const controller = new AbortController()
    request.current = controller
    setPending(estimate ? 'quote' : 'check')
    setError('')
    const accepted = quote
    try {
      const base = { video_url: url, project_id: project, lines: script, language, transcript_only: transcriptOnly }
      const reply = await checkSpeech(estimate ? { ...base, dry_run: true }
        : { ...base, dry_run: false, max_credits: accepted!.credits, model: accepted!.model }, controller.signal)
      if (controller.signal.aborted) return
      if (estimate) {
        if (!Number.isFinite(reply.credits) || reply.credits < 0 || !reply.model) throw new Error(t('核对失败'))
        setQuote({ credits: reply.credits, model: reply.model })
        return
      }
      if (!acceptable(reply, accepted!, script.length)) throw new Error(t('核对失败'))
      setQuote(undefined)
      setResult(reply as SpeechCheckResult)
      toast.success(t('口播核对完成') + ' · ' + reply.credits + ' ' + t('积分'))
    } catch (e) {
      if (controller.signal.aborted) return
      setQuote(undefined)
      const message = e instanceof Error ? e.message : ''
      const blocked = t('参考视频未通过内容审核，请检查素材后重试')
      setError(message === blocked ? message : cleanError(message) || t('核对失败'))
    } finally {
      if (!estimate) void useBillingStore.getState().loadSummary().catch(() => {})
      if (request.current === controller) {
        request.current = null
        if (!controller.signal.aborted) setPending(undefined)
      }
    }
  }

  async function importWords(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file || !film) return
    const invalid = t('请使用与成片时长匹配的逐词 JSON，文件不超过 1 MB。')
    if (file.size > MAX_IMPORT_BYTES) return setError(invalid)
    setReading(true)
    try {
      const parsed = parseSpokenWords(await file.text(), film.duration)
      if (!parsed?.length) return setError(invalid)
      setError('')
      setLocalWords(parsed)
    } catch {
      setError(invalid)
    } finally {
      setReading(false)
    }
  }

  const silent = !!result?.silent
  const passed = !!result && !transcriptOnly && speechMatchesScript(result)
  const match = result?.match
  const stats = match && !transcriptOnly && !silent && t('已听出 {heard} 词 · 命中 {matched}/{script} 词 · {pct}%')
    .replace('{heard}', String(match.heard)).replace('{matched}', String(match.matched))
    .replace('{script}', String(match.script)).replace('{pct}', String(Math.round(match.share * 100)))
  const label = pending === 'quote' ? t('正在估算') : pending === 'check' ? t('正在核对口播…')
    : transcriptOnly ? t(quote ? '确认识别字幕' : '预计积分') : t(quote ? '开始核对' : '核对口播')
  const canImport = !!film && !result && !quote && !pending
  const { timeline, cues = [] } = measured ?? {}

  return <section data-testid="viral-speech-check" className="w-full min-w-0 space-y-2 rounded-xl border border-line p-3 text-xs">
    <div className="flex flex-wrap items-center gap-2">
      <strong className="text-sm">{t(transcriptOnly ? '识别成片字幕' : '口播核对')}</strong>
      {stats && <span className={'tabular-nums ' + (passed ? 'text-mark' : 'text-hot')}>{stats}</span>}
      {passed && <span className="text-mark">{t('口播与台词基本一致')}</span>}
      {!result && !localWords && <span className="ml-auto flex flex-wrap items-center gap-2">
        {quote && !pending && <Button type="button" size="sm" variant="ghost" onClick={() => setQuote(undefined)}>{t('取消')}</Button>}
        <Button type="button" size="sm" variant={quote ? 'default' : 'outline'} disabled={!!pending || !!busy || reading}
          onClick={() => void run(!quote)}>
          {pending ? <Loader2 className="animate-spin" /> : <AudioLines />}
          {label}{quote && !pending && <> · {quote.credits} {t('积分')}</>}
        </Button>
      </span>}
    </div>

    {canImport && <div className="flex flex-wrap items-center gap-2 text-mute">
      <input ref={picker} hidden type="file" accept="application/json,.json" onChange={e => void importWords(e)} />
      {localWords ? <>
        <span>{t('本地导入，未核对台词')}</span>
        <button type="button" className="viral-inline text-mark!" onClick={() => setLocalWords(undefined)}><X size={13} />{t('移除')}</button>
      </> : <>
        <button type="button" className="viral-inline text-mark!" disabled={reading} onClick={() => picker.current?.click()}>
          {reading ? <Loader2 size={13} className="animate-spin" /> : <FileJson size={13} />}{t('导入逐词字幕')} · JSON
        </button>
        <span>Whisper · {t('不消耗积分')}</span>
      </>}
    </div>}

    {silent && <p className="text-mute">{t('这条成片没有音轨，无法核对口播。')}</p>}
    {result && !silent && !result.words.length && <p className="text-mute">{t('没有识别到口播。')}</p>}

    {match && !transcriptOnly && !silent && <div className="space-y-1">
      {match.missing.length > 0 && <p><strong>{t('未听到：')}</strong><span data-i18n-skip>{match.missing.join(' ')}</span></p>}
      {match.extra.length > 0 && <p><strong>{t('多读：')}</strong><span data-i18n-skip>{match.extra.join(' ')}</span></p>}
      {!!match.repeated?.length && <p><strong>{t('重复：')}</strong><span data-i18n-skip>{match.repeated.join(' / ')}</span></p>}
      {!!match.said?.length && <p><strong>{t('替换：')}</strong>
        <span data-i18n-skip>{match.said.map(s => s.script + ' → ' + s.heard).join(' / ')}</span></p>}
      <div className="flex flex-wrap gap-1">
        {script.map((line, i) => {
          const heard = result!.lines[i]
          return <Button key={i} type="button" size="xs" variant="outline" disabled={!heard} title={line}
            className={heard ? 'max-w-full' : 'max-w-full opacity-50'} onClick={() => heard && seek(Math.max(0, heard.at) + .02)}>
            <span className="tabular-nums">{i + 1} · {heard ? heard.at.toFixed(2) + '–' + seconds(heard.to) : t('未听到')}</span>
          </Button>
        })}
      </div>
    </div>}

    {measured && words && <div className="space-y-2 border-t border-line pt-2">
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => editWords(words)}>
          <Scissors />{t('用实测字幕剪辑')}
        </Button>
        {cues.length > 0 && <Button type="button" size="sm" variant="ghost"
          onClick={() => downloadBlob(new Blob([cuesSrt(cues)], { type: 'text/plain;charset=utf-8' }), 'captions.srt')}>
          <Download />{t('下载字幕')} · SRT
        </Button>}
      </div>
      <p className="text-mute">{t('按识别到的内容和时间生成字幕，请检查错字。修改文字后改用镜头时长排布。')}</p>
      {timeline!.changes.length > 0 && <div className="flex flex-wrap items-center gap-1">
        <span className="text-mute">{t('剪辑分段将避开口播，成片时长和内容不变。')}</span>
        {timeline!.changes.map(change => <Button key={change.from + ':' + change.to} type="button" size="xs" variant="outline"
          className="tabular-nums" onClick={() => seek(change.to)}>{seconds(change.from)} → {seconds(change.to)}</Button>)}
      </div>}
      {timeline!.unresolved.length > 0 && <div className="flex flex-wrap items-center gap-1">
        <span className="text-hot">{t('切点附近没有停顿，请回放检查。')}</span>
        {timeline!.unresolved.map(at => <Button key={at} type="button" size="xs" variant="outline" className="tabular-nums"
          onClick={() => seek(at)}>{seconds(at)}</Button>)}
      </div>}
      <details open={transcriptOnly || !!localWords}>
        <summary className="cursor-pointer select-none">{t('实测字幕')} · {cues.length}</summary>
        <ol className="mt-1 space-y-0.5">
          {cues.map((cue, i) => <li key={i}>
            <button type="button" className="flex w-full gap-2 rounded-md px-1.5 py-1 text-left hover:bg-panel" onClick={() => seek(cue.at)}>
              <span className="shrink-0 tabular-nums text-mute">{cue.at.toFixed(2)}–{seconds(cue.to)}</span>
              <span data-i18n-skip className="min-w-0 flex-1 break-words">{cue.text}</span>
            </button>
          </li>)}
        </ol>
      </details>
    </div>}

    {error && <p role="alert" className="text-hot">{error}</p>}
  </section>
}
