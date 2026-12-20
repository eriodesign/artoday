import { ImportActivity, withEvent, type Activity } from './ImportActivity'
import { ScrubField } from '@/components/ui/ScrubField'
import { useEffect, useRef, useState } from 'react'
import { Check, Link2, Loader2, Scissors, Sparkles, Upload } from 'lucide-react'
import { clipTranscriptCues, importVideoLink, trimVideoAsset, videoReference, videoUploadHint, type ImportedVideoLink } from '@/api/viralVideo'
import { extractSocialVideoUrl, type ViralVideoRef } from '@/lib/viralVideo'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { cleanError } from '@/lib/brand'
import { normalizeMediaUrl } from '@/lib/media'
import { toast } from '@/lib/toast'
import { useT } from '@/stores/locale'

const PLATFORM_LABELS: Record<string, string> = {
  tiktok: 'TikTok',
  instagram: 'Instagram',
  youtube: 'YouTube',
  douyin: '抖音',
  direct: '视频直链',
}

export function VideoLinkImportDialog({
  open,
  onOpenChange,
  initialUrl = '',
  billReferenceVideo = false,
  onImported,
  onSwitchUpload,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  initialUrl?: string
  billReferenceVideo?: boolean
  onImported: (ref: ViralVideoRef) => void
  onSwitchUpload?: () => void
}) {
  const t = useT()
  const [url, setUrl] = useState(initialUrl)
  const [events, setEvents] = useState<Activity[]>([])
  const [loading, setLoading] = useState(false)
  const [trimming, setTrimming] = useState(false)
  const [error, setError] = useState('')
  const [parsed, setParsed] = useState<ImportedVideoLink | null>(null)
  const [startSec, setStartSec] = useState(0)
  const [endSec, setEndSec] = useState(0)
  const preview = useRef<HTMLVideoElement>(null)

  useEffect(() => {
    if (!open) return
    setEvents([])
    setUrl(initialUrl)
    setParsed(null)
    setStartSec(0)
    setEndSec(0)
    setError('')
  }, [open, initialUrl])

  const maxDur = Math.max(0, parsed?.duration ?? 0)
  const clipLen = Math.max(0, Number((endSec - startSec).toFixed(3)))
  const needsTrim = !!parsed && (startSec > 0 || endSec < maxDur)
  const invalidTrim = needsTrim && (clipLen < 1 || clipLen > 60)
  const uploadHint = videoUploadHint(url)
  const cues = needsTrim ? clipTranscriptCues(parsed?.transcript_cues, startSec, endSec) : undefined
  const caption = needsTrim ? cues?.map(cue => cue.text).join(' ') : parsed?.transcript
  const showFrame = (seconds: number) => {
    if (!preview.current) return
    preview.current.pause()
    preview.current.currentTime = seconds
  }

  const handleParse = async (e?: React.FormEvent) => {
    e?.preventDefault()
    const raw = url.trim()
    if (!raw || loading || trimming || uploadHint) return
    setLoading(true)
    setParsed(null)
    setEvents([{ stage: 'parse', since: Date.now() }])
    setError('')
    try {
      const res = await importVideoLink(raw, undefined, event => {
        const now = Date.now()
        setEvents(previous => withEvent(previous, event, now))
      })
      setParsed(res)
      const dur = Math.max(0, Number(res.duration) || 0)
      setStartSec(0)
      // Full-clip analysis is the default. A trim is an explicit user choice.
      setEndSec(dur)
    } catch (err: any) {
      setParsed(null)
      setError(cleanError(err?.message) || t('视频链接解析失败，请检查链接或改用本地上传'))
    } finally {
      setLoading(false)
    }
  }

  const handleConfirm = async () => {
    if (!parsed || loading || trimming || invalidTrim) return
    if (needsTrim) {
      setTrimming(true)
      try {
        const trimmed = await trimVideoAsset({
          asset_id: parsed.asset_id,
          url: parsed.url,
          start_sec: startSec,
          end_sec: endSec,
        })
        onImported({
          url: normalizeMediaUrl(trimmed.url),
          assetId: trimmed.asset_id,
          posterUrl: trimmed.poster_url ? normalizeMediaUrl(trimmed.poster_url) : parsed.poster_url ? normalizeMediaUrl(parsed.poster_url) : undefined,
          name: `${parsed.title || t('参考视频')} (${trimmed.start_sec}–${trimmed.end_sec}s)`,
          duration: trimmed.duration || clipLen,
          width: trimmed.width || parsed.width,
          height: trimmed.height || parsed.height,
          platform: parsed.platform,
          author: parsed.author,
          transcript: (trimmed.transcript ?? caption) || undefined,
          transcriptCues: trimmed.transcript_cues ?? cues,
          sourceUrl: parsed.source_url,
          sourceKind: 'link',
        })
        toast.success(t('已截取参考片段并导入'))
        onOpenChange(false)
      } catch (err: any) {
        toast.error(cleanError(err?.message) || t('裁剪视频片段失败'))
      } finally {
        setTrimming(false)
      }
      return
    }
    onImported(videoReference(parsed, t('参考视频')))
    onOpenChange(false)
  }

  const applyPreset = (len: number) => {
    if (!maxDur) return
    setStartSec(0)
    setEndSec(Math.min(maxDur, len))
    showFrame(0)
  }

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!loading && !trimming) onOpenChange(next) }}>
      <DialogContent className="native min-w-0 grid-cols-[minmax(0,1fr)] max-h-[90dvh] max-w-xl gap-4 overflow-y-auto bg-sheet!">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 pr-8 text-[17px]">
            <Link2 size={18} className="text-mark" />
            {t('解析抖音、TikTok 等社媒视频')}
          </DialogTitle>
          <DialogDescription>
            {t('可直接粘贴抖音完整分享文案，也支持 TikTok、Instagram Reels 和视频直链。')}
          </DialogDescription>
        </DialogHeader>

        <form className="flex gap-2 max-[400px]:flex-col" onSubmit={(e) => void handleParse(e)}>
          <Input
            autoFocus
            value={url}
            disabled={loading || trimming}
            onPaste={(e) => {
              // Read before the single-line input strips newlines from mobile share text.
              const text = e.clipboardData.getData('text/plain')
              const link = extractSocialVideoUrl(text)
              if (!link || link === text.trim() || (text.match(/https?:\/\//gi) ?? []).length !== 1) return
              e.preventDefault()
              setUrl(link)
              setParsed(null)
              setEvents([])
              setError('')
            }}
            onChange={(e) => { setUrl(e.target.value); setParsed(null); setEvents([]); setError('') }}
            placeholder={t('粘贴分享文案或视频链接…')}
            className="min-w-0 flex-1 max-[400px]:flex-none"
          />
          <Button type="submit" disabled={loading || trimming || !!uploadHint || !url.trim()}>
            {loading ? <Loader2 size={15} className="animate-spin" /> : <Sparkles size={15} />}
            {loading ? t('处理中…') : t('解析链接')}
          </Button>
        </form>

        {events.length > 0 && <ImportActivity events={events} state={loading ? 'active' : parsed ? 'done' : 'failed'} />}

        {(error || uploadHint) && (
          <div role="alert" className="rounded-lg border border-hot/30 bg-hot/10 p-3 text-xs leading-relaxed text-editor-text">
            <p className="font-medium text-hot">{t(uploadHint || error)}</p>
            {onSwitchUpload && (
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  size="xs"
                  onClick={() => {
                    onOpenChange(false)
                    onSwitchUpload()
                  }}
                >
                  <Upload size={13} />
                  {t('改用本地上传')}
                </Button>
              </div>
            )}
          </div>
        )}

        {parsed && (
          <div className="space-y-3 rounded-xl border border-line bg-panel/60 p-3.5">
            <div className="flex flex-col gap-3 sm:flex-row">
              <div className="relative aspect-[9/16] w-[132px] shrink-0 self-center overflow-hidden rounded-lg bg-black">
                <video
                  ref={preview}
                  src={normalizeMediaUrl(parsed.url)}
                  poster={parsed.poster_url ? normalizeMediaUrl(parsed.poster_url) : undefined}
                  controls
                  playsInline
                  preload="metadata"
                  onPlay={({ currentTarget }) => {
                    if (needsTrim && (currentTarget.currentTime < startSec || currentTarget.currentTime >= endSec)) currentTarget.currentTime = startSec
                  }}
                  onTimeUpdate={({ currentTarget }) => {
                    if (needsTrim && !currentTarget.paused && currentTarget.currentTime >= endSec) currentTarget.pause()
                  }}
                  className="h-full w-full object-contain"
                />
              </div>
              <div className="min-w-0 flex-1 space-y-2">
                <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                  <span className="rounded-full bg-lime/25 px-2 py-0.5 font-semibold text-editor-text">
                    {t(PLATFORM_LABELS[parsed.platform] || parsed.platform)}
                  </span>
                  {parsed.author && <span className="text-mute">@{parsed.author}</span>}
                  {parsed.duration > 0 && <span className="text-mute">{Number(parsed.duration.toFixed(3))}s</span>}
                  {parsed.width > 0 && parsed.height > 0 && <span className="text-mute">{parsed.width}×{parsed.height}</span>}
                  {parsed.cached && <span className="text-mute">{t('已命中缓存')}</span>}
                </div>
                <p className="line-clamp-2 text-[13px] font-semibold leading-snug text-editor-text">
                  {parsed.title || t('未命名视频')}
                </p>
                {parsed.transcript ? (
                  <div className="rounded-lg border border-line/80 bg-sheet/80 p-2">
                    <div className="mb-1 text-[11px] font-medium text-mute">{needsTrim ? t('片段字幕') : t('已提取原视频口播字幕（将用于拆解爆款结构）')}</div>
                    <p className="line-clamp-4 text-xs leading-relaxed text-editor-text/90">
                      {caption || (parsed.transcript_cues?.length ? t('该片段没有对应字幕。') : t('仅有全文字幕，裁剪后不带入。'))}
                    </p>
                  </div>
                ) : (
                  <p className="text-xs text-mute">{t('未检测到公开字幕，系统将通过视频关键帧画面自动拆解爆款结构与运镜。')}</p>
                )}
              </div>
            </div>

            {maxDur > 3 && (
              <div className="space-y-2 rounded-lg border border-line bg-sheet p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-editor-text">
                    <Scissors size={14} className="text-mark" />
                    {t('截取黄金参考片段（0 算力）')}
                  </span>
                  <span className="text-xs font-medium text-mark">
                    {startSec}s – {Number(endSec.toFixed(3))}s（{clipLen}s）
                  </span>
                </div>
                {billReferenceVideo && maxDur > 6 && (
                  <p className="text-[11px] text-mute">
                    {t('按参考视频时长计费，缩短片段可减少费用。')}
                  </p>
                )}
                {invalidTrim && <p role="alert" className="text-xs text-hot">{t('单次最多裁剪 60 秒，请缩短片段或使用完整视频。')}</p>}
                <fieldset disabled={trimming} className="grid grid-cols-2 gap-3 text-xs">
                  <ScrubField label={t('起始秒数')} suffix="s" min={0} max={Math.floor((maxDur - 1) * 10) / 10} step={0.1} value={startSec}
                    onChange={v => {
                      setStartSec(v)
                      if (endSec < v + 1) setEndSec(Math.min(maxDur, Number((v + 2).toFixed(1))))
                      showFrame(v)
                    }} />
                  <ScrubField label={t('结束秒数')} suffix="s" min={Math.min(maxDur, Number((startSec + 1).toFixed(1)))} max={maxDur} step={0.1} value={endSec}
                    onChange={v => {
                      setEndSec(v)
                      showFrame(v)
                    }} />
                </fieldset>
                <fieldset disabled={trimming} className="flex flex-wrap gap-1.5">
                  <Button type="button" size="xs" variant="outline" onClick={() => applyPreset(5)}>{t('前 5 秒黄金钩子')}</Button>
                  {maxDur > 8 && <Button type="button" size="xs" variant="outline" onClick={() => applyPreset(8)}>{t('前 8 秒')}</Button>}
                  <Button type="button" size="xs" variant="outline" onClick={() => applyPreset(maxDur)}>{t('使用完整视频')}</Button>
                </fieldset>
              </div>
            )}
          </div>
        )}

        <DialogFooter>
          <Button type="button" variant="outline" disabled={loading || trimming} onClick={() => onOpenChange(false)}>
            {t('取消')}
          </Button>
          <Button type="button" disabled={!parsed || loading || trimming || invalidTrim} onClick={() => void handleConfirm()}>
            {trimming ? <Loader2 size={15} className="animate-spin" /> : <Check size={15} />}
            {trimming ? t('正在裁剪片段…') : needsTrim ? t('裁剪并使用片段') : t('确认使用该视频')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
