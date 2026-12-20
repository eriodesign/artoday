import { useEffect, useState } from 'react'
import { Check, Film, Loader2, RefreshCw, Sparkles, Volume2, X } from 'lucide-react'
import { estimateFlowRerun, type FlowRun } from '@/api/flows'
import { Button } from '@/components/ui/button'
import { normalizeMediaUrl } from '@/lib/media'
import type { ModelOption } from '@/lib/models'
import {
  compileShotRemakeRender, defaultRemakeAudioMode, shotFrameEntries,
  type RemakeAudioMode, type SavedShotRemakeMeta,
} from '@/lib/viralShotRemake'
import { useT } from '@/stores/locale'

interface Props {
  run: FlowRun
  videoModel?: ModelOption
  busy: boolean
  isRunActive: boolean
  onRerunShot: (ref: string, overrides: Record<string, Record<string, unknown>>, credits: number) => Promise<void>
  onRenderVideo: (previewRun: FlowRun, audioMode: RemakeAudioMode) => void
}

export function ViralStoryboardPreview({ run, videoModel, busy, isRunActive, onRerunShot, onRenderVideo }: Props) {
  const t = useT()
  const entries = shotFrameEntries(run)
  const [estimate, setEstimate] = useState<{ from: string; overrides: Record<string, Record<string, unknown>>; count: number }>()
  const [credits, setCredits] = useState<number>()
  const [error, setError] = useState(false)
  const shared = run.meta?.viral_shot_remake?.shared_first === true
  useEffect(() => {
    if (!estimate) return
    const controller = new AbortController()
    const { from, overrides } = estimate
    estimateFlowRerun(run.id, run.items[0].index, { from, overrides }, controller.signal).then(result => {
      if (!Number.isFinite(result.credits) || result.credits < 0) throw new Error()
      if (!controller.signal.aborted) setCredits(result.credits)
    }).catch(() => { if (!controller.signal.aborted) setError(true) })
    return () => controller.abort()
  }, [estimate, run.id, run.items[0]?.index])

  const [editingRef, setEditingRef] = useState<string | null>(null)
  const [note, setNote] = useState('')
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null)
  const [audioMode, setAudioMode] = useState<RemakeAudioMode>(() => defaultRemakeAudioMode(run))

  useEffect(() => {
    setAudioMode(defaultRemakeAudioMode(run))
  }, [run.id])

  if (!entries.length) return null

  const doneCount = entries.filter(e => e.status === 'done' && e.imageUrl).length
  const failedEntries = entries.filter(e => e.status === 'failed')
  const hasRefVideo = Boolean(run.items?.[0]?.inputs?.ref_video?.[0]?.url)
  const renderPlan = compileShotRemakeRender(run, videoModel, { audioMode })
  const allReady = !isRunActive && doneCount === entries.length && Boolean(renderPlan)
  const totalSec = entries.reduce((sum, e) => sum + e.shot.seconds, 0)
  const renderMeta = renderPlan?.meta?.viral_shot_remake as SavedShotRemakeMeta | undefined
  const isR2V = renderMeta?.render_mode === 'r2v'
  const clipCount = renderPlan?.graph?.nodes?.filter(n => n.tool === 'generate_video').length ?? entries.length

  const audioOptions: Array<{ value: RemakeAudioMode; label: string; disabled?: boolean }> = [
    { value: 'source', label: t('沿用原片连续 BGM'), disabled: !hasRefVideo },
    { value: 'mute', label: t('静音无配乐') },
    { value: 'generated', label: t('模型原生配音') },
  ]

  const requestQuote = (from: string, overrides: Record<string, Record<string, unknown>>, count = 1) => {
    setCredits(undefined)
    setError(false)
    setEstimate({ from, overrides, count: shared && from === 'frame1' ? entries.length : count })
  }
  const handleReroll = (ref: string) => {
    const node = run.graph?.nodes?.find(n => n.ref === ref)
    const basePrompt = typeof node?.args?.prompt === 'string' ? node.args.prompt : ''
    const trimmed = note.trim()
    const overrides = trimmed && basePrompt
      ? { [ref]: { prompt: `${basePrompt}\nUSER ADJUSTMENT: ${trimmed}` } }
      : {}
    requestQuote(ref, overrides)
  }

  return (
    <div className="mt-4 space-y-4">
      {estimate && <div role="dialog" aria-modal="true" aria-label={t('重绘 2K 首帧')} className="fixed inset-0 z-[90] grid place-items-center bg-black/50 p-4">
        <div className="w-full max-w-sm space-y-3 rounded-xl bg-sheet p-5 text-sm shadow-xl">
          <strong>{t('重绘 2K 首帧')} · {estimate.count} {t('镜头')}</strong>
          {shared && estimate.from === 'frame1' && <p>{t('首镜生成后再画其余镜头。每镜保留原构图，重绘首镜会更新全组。')}</p>}
          <p role="status">{error ? t('暂时无法估算积分') : credits == null ? t('正在估算') : t('预计积分') + ' · ' + credits}</p>
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" size="sm" variant="outline" autoFocus onClick={() => setEstimate(undefined)}>{t('取消')}</Button>
            <Button type="button" size="sm" disabled={busy || isRunActive || credits == null} onClick={() => {
              if (credits == null) return
              setEstimate(undefined)
              setEditingRef(null)
              setNote('')
              void onRerunShot(estimate.from, estimate.overrides, credits)
            }}>{t('确认重绘')} · {estimate.count}</Button>
          </div>
        </div>
      </div>}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line bg-panel/60 px-3.5 py-2.5 text-xs">
        <div className="space-y-0.5">
          <div className="font-semibold text-editor-text">
            {t('逐镜首帧预审')} · {doneCount} / {entries.length} {t('镜头')}
          </div>
          <p className="text-mute">
            {t(shared ? '首镜生成后再画其余镜头。每镜保留原构图，重绘首镜会更新全组。' : '核对每镜商品外观与构图是否与原片一致；单镜不满意可单独重绘，无需全部重来。')}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {!isRunActive && failedEntries.length > 0 && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => requestQuote(failedEntries[0].ref, Object.fromEntries(failedEntries.slice(1).map(e => [e.ref, {}])), failedEntries.length)}
            >
              <RefreshCw size={13} />
              {t('重试失败镜头')} · {failedEntries.length}
            </Button>
          )}
          <Button
            type="button"
            size="sm"
            disabled={busy || !allReady}
            onClick={() => onRenderVideo(run, audioMode)}
          >
            {busy ? <Loader2 size={14} className="animate-spin" /> : <Film size={14} />}
            {isR2V ? t('确认分镜，原片动作引导成片') : t('确认分镜，逐镜生成视频')}
            <span className="ml-1 opacity-80 tabular-nums">
              ({clipCount} {isR2V ? t('段') : t('镜头')} · {totalSec.toFixed(1)}s)
            </span>
          </Button>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line/70 bg-sheet/60 px-3.5 py-2 text-xs">
        <div className="inline-flex items-center gap-1.5 font-medium text-editor-text">
          <Volume2 size={13} className="text-mute" />
          <span>{t('音轨')}</span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {audioOptions.map(opt => {
            const active = audioMode === opt.value
            return (
              <button
                key={opt.value}
                type="button"
                disabled={busy || opt.disabled}
                onClick={() => setAudioMode(opt.value)}
                className={`rounded-lg border px-2.5 py-1 text-[11px] font-medium transition ${
                  active
                    ? 'border-editor-text bg-editor-text text-sheet'
                    : 'border-line bg-panel text-mute hover:border-editor-text/40 hover:text-editor-text'
                } disabled:cursor-not-allowed disabled:opacity-40`}
              >
                {opt.label}
              </button>
            )
          })}
        </div>
      </div>

      <div className="grid gap-3 md:grid-cols-2">
        {entries.map(entry => {
          const isEditing = editingRef === entry.ref
          return (
            <div key={entry.ref} data-viral-frame={entry.index} tabIndex={-1} className="rounded-xl border border-line bg-panel/40 p-3">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-1.5 text-xs">
                <div className="flex items-center gap-1.5">
                  <span className="font-bold text-editor-text">
                    {t('镜头')} {String(entry.index).padStart(2, '0')}
                  </span>
                  <span className="rounded bg-sheet px-1.5 py-0.5 text-[10.5px] tabular-nums text-mute">
                    {entry.shot.start.toFixed(1)}–{entry.shot.end.toFixed(1)}s ({entry.shot.seconds.toFixed(1)}s)
                  </span>
                  {entry.shot.shot_type && (
                    <span className="rounded bg-lime/25 px-1.5 py-0.5 text-[10.5px] font-medium text-editor-text">
                      {entry.shot.shot_type}
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-1.5">
                  {entry.status === 'done' && (
                    <span className="inline-flex items-center gap-1 text-[11px] text-emerald-600">
                      <Check size={12} />{t('已完成')}
                    </span>
                  )}
                  {entry.status === 'running' && (
                    <span className="inline-flex items-center gap-1 text-[11px] text-mark">
                      <Loader2 size={12} className="animate-spin" />{t('绘制中…')}
                    </span>
                  )}
                  {entry.status === 'failed' && (
                    <span className="inline-flex items-center gap-1 text-[11px] text-hot">
                      <X size={12} />{t('失败')}
                    </span>
                  )}
                  {!isRunActive && (
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      disabled={busy}
                      onClick={() => {
                        setEditingRef(isEditing ? null : entry.ref)
                        setNote('')
                      }}
                    >
                      <RefreshCw size={11} />
                      {t('重绘此镜')}
                    </Button>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div className="space-y-1">
                  <div className="text-[10.5px] text-mute">{t('原片参考')}</div>
                  <div className="aspect-[9/16] overflow-hidden rounded-lg border border-line bg-black">
                    <img
                      src={normalizeMediaUrl(entry.shot.ref_frame_url)}
                      alt={`${t('原片参考')} ${entry.index}`}
                      className="size-full cursor-zoom-in object-cover"
                      onClick={() => setLightboxUrl(normalizeMediaUrl(entry.shot.ref_frame_url))}
                    />
                  </div>
                </div>
                <div className="space-y-1">
                  <div className="text-[10.5px] font-medium text-editor-text">{t('重绘 2K 首帧')}</div>
                  <div className="aspect-[9/16] overflow-hidden rounded-lg border border-line bg-black">
                    {entry.imageUrl ? (
                      <img
                        src={normalizeMediaUrl(entry.imageUrl)}
                        alt={`${t('重绘 2K 首帧')} ${entry.index}`}
                        className="size-full cursor-zoom-in object-cover"
                        onClick={() => setLightboxUrl(normalizeMediaUrl(entry.imageUrl!))}
                      />
                    ) : entry.status === 'running' ? (
                      <div className="flex size-full flex-col items-center justify-center gap-1.5 p-2 text-center text-[11px] text-white/80">
                        <Loader2 size={18} className="animate-spin" />
                        <span>{t('正在锁构图重绘…')}</span>
                      </div>
                    ) : entry.status === 'failed' ? (
                      <div className="flex size-full flex-col items-center justify-center gap-1 p-2 text-center text-[11px] text-hot">
                        <span>{entry.error || t('本镜绘制失败')}</span>
                      </div>
                    ) : (
                      <div className="grid size-full place-items-center text-[11px] text-white/60">
                        {t('等待中')}
                      </div>
                    )}
                  </div>
                </div>
              </div>

              {entry.shot.action && (
                <p className="mt-2 line-clamp-2 text-[11px] text-mute">{entry.shot.action}</p>
              )}

              {isEditing && (
                <div className="mt-2.5 space-y-2 rounded-lg border border-line bg-sheet p-2.5">
                  <input
                    type="text"
                    maxLength={200}
                    value={note}
                    onChange={e => setNote(e.target.value)}
                    placeholder={t('可选：补充微调说明（例如：鞋面更偏焦糖色、镜头略拉远）')}
                    className="w-full rounded-md border border-line bg-panel px-2.5 py-1.5 text-xs"
                  />
                  <div className="flex justify-end gap-1.5">
                    <Button type="button" size="xs" variant="ghost" onClick={() => setEditingRef(null)}>
                      {t('取消')}
                    </Button>
                    <Button type="button" size="xs" disabled={busy} onClick={() => void handleReroll(entry.ref)}>
                      <Sparkles size={11} />
                      {t('预计积分')}
                    </Button>
                  </div>
                </div>
              )}
            </div>
          )
        })}
      </div>

      {lightboxUrl && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4"
          onClick={() => setLightboxUrl(null)}
        >
          <img
            src={lightboxUrl}
            alt={t('预览')}
            className="max-h-[90vh] max-w-[90vw] rounded-xl object-contain"
          />
        </div>
      )}
    </div>
  )
}
