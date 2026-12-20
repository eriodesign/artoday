import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Activity, BookOpen, Check, Clapperboard, Code2, Copy, Download, Film,
  Layers, LoaderCircle, Play, RotateCcw, Search, Sparkles, Wand2,
} from 'lucide-react'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useBoardStore } from '@/stores/board'
import { openFilm } from '@/stores/filmDesk'
import { toast } from '@/lib/toast'
import type { VideoElement } from '@/types/board'
import {
  analyzeVideo, buildEpisodeFromAnalysis, getMotionRules, getMotionTemplate,
  listMotionTemplates, measureVideoCurve,
  type CurveMove, type MeasureCurveResponse, type MotionCategoryCount,
  type MotionRulesResponse, type MotionTemplate, type MotionTemplateSummary,
  type VideoAnalysisResult, type VideoAnalysisTab,
} from '@/api/videoAnalysis'
import { cn } from '@/lib/utils'

const TRANSITION_COLORS: Record<string, string> = {
  start: 'bg-zinc-500/20 text-zinc-300 border-zinc-500/30',
  cut: 'bg-sky-500/15 text-sky-400 border-sky-500/30',
  jump: 'bg-cyan-500/15 text-cyan-400 border-cyan-500/30',
  dissolve: 'bg-lime-500/15 text-lime-400 border-lime-500/30',
  fade: 'bg-amber-500/15 text-amber-400 border-amber-500/30',
  flash: 'bg-yellow-500/15 text-yellow-400 border-yellow-500/30',
  wipe: 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30',
  slide: 'bg-teal-500/15 text-teal-400 border-teal-500/30',
  whip: 'bg-orange-500/15 text-orange-400 border-orange-500/30',
  zoom: 'bg-rose-500/15 text-rose-400 border-rose-500/30',
  spin: 'bg-pink-500/15 text-pink-400 border-pink-500/30',
  blur: 'bg-slate-500/15 text-slate-300 border-slate-500/30',
  glitch: 'bg-green-500/15 text-green-400 border-green-500/30',
  shake: 'bg-red-500/15 text-red-400 border-red-500/30',
}

/** Wraps a HyperFrames HTML composition so it auto-plays and loops inside a scaled iframe preview. */
function buildPreviewDoc(tpl: MotionTemplate): string {
  const harness = `
<style>
  html, body { margin: 0 !important; padding: 0 !important; overflow: hidden !important; background: #0f1115; }
</style>
<script>
window.addEventListener('load', function() {
  try {
    var w = ${tpl.width || 1920}, h = ${tpl.height || 1080};
    function fit() {
      var s = Math.min(window.innerWidth / w, window.innerHeight / h);
      var ox = (window.innerWidth - w * s) / 2;
      var oy = (window.innerHeight - h * s) / 2;
      document.body.style.transformOrigin = '0 0';
      document.body.style.transform = 'translate(' + ox + 'px,' + oy + 'px) scale(' + s + ')';
    }
    fit();
    window.addEventListener('resize', fit);
    var tls = window.__timelines ? Object.values(window.__timelines) : [];
    tls.forEach(function(tl) {
      if (tl && typeof tl.repeat === 'function') { tl.repeat(-1).repeatDelay(0.6).play(0); }
      else if (tl && typeof tl.play === 'function') { tl.play(0); }
    });
  } catch (e) {}
});
</script>`
  if (tpl.html.includes('</body>')) return tpl.html.replace('</body>', harness + '\n</body>')
  return tpl.html + harness
}

function CurveSparkline({ move }: { move: CurveMove }) {
  const pts = move.curve ?? []
  if (pts.length < 2) return null
  const minV = Math.min(0, ...pts)
  const maxV = Math.max(1, ...pts)
  const span = Math.max(0.001, maxV - minV)
  const w = 180
  const h = 56
  const pad = 6
  const mapX = (i: number) => pad + (i / (pts.length - 1)) * (w - pad * 2)
  const mapY = (v: number) => h - pad - ((v - minV) / span) * (h - pad * 2)
  const d = pts.map((v, i) => `${i === 0 ? 'M' : 'L'}${mapX(i).toFixed(1)},${mapY(v).toFixed(1)}`).join(' ')
  const y0 = mapY(0)
  const y1 = mapY(1)
  return (
    <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} className="rounded bg-black/20 border border-border/50 shrink-0">
      <line x1={pad} y1={y0} x2={w - pad} y2={y0} stroke="currentColor" strokeOpacity="0.15" strokeDasharray="2 2" />
      <line x1={pad} y1={y1} x2={w - pad} y2={y1} stroke="currentColor" strokeOpacity="0.2" strokeDasharray="2 2" />
      <path d={d} fill="none" stroke="rgb(56 189 248)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

export function VideoAnalysisDialog() {
  const [open, setOpen] = useState(false)
  const [tab, setTab] = useState<VideoAnalysisTab>('shots')
  const [videoId, setVideoId] = useState<string>('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [result, setResult] = useState<VideoAnalysisResult | null>(null)
  const [selectedShot, setSelectedShot] = useState<number>(0)

  // Curve lab state
  const [curveStart, setCurveStart] = useState('0')
  const [curveSec, setCurveSec] = useState('2.0')
  const [roiX, setRoiX] = useState('0.0')
  const [roiY, setRoiY] = useState('0.0')
  const [roiW, setRoiW] = useState('1.0')
  const [roiH, setRoiH] = useState('1.0')
  const [curveLoading, setCurveLoading] = useState(false)
  const [curveRes, setCurveRes] = useState<MeasureCurveResponse | null>(null)
  const [copiedKey, setCopiedKey] = useState('')

  // Motion templates state
  const [tplQuery, setTplQuery] = useState('')
  const [tplCategory, setTplCategory] = useState('all')
  const [tplCategories, setTplCategories] = useState<MotionCategoryCount[]>([])
  const [tplItems, setTplItems] = useState<MotionTemplateSummary[]>([])
  const [tplTotal, setTplTotal] = useState(0)
  const [tplLoading, setTplLoading] = useState(false)
  const [activeTpl, setActiveTpl] = useState<MotionTemplate | null>(null)
  const [previewKey, setPreviewKey] = useState(0)
  const [showCode, setShowCode] = useState(false)

  // Rules state
  const [rules, setRules] = useState<MotionRulesResponse | null>(null)

  const projectId = useBoardStore(s => s.projectId)
  const elements = useBoardStore(s => s.elements)
  const lastAnalyzedUrl = useRef('')

  const videos = useMemo(
    () => elements.filter((el): el is VideoElement => el.kind === 'video' && !el.hidden && !!el.url),
    [elements],
  )
  const activeVideo = useMemo(
    () => videos.find(v => v.id === videoId) ?? videos[0],
    [videos, videoId],
  )

  useEffect(() => {
    const handler = (ev: Event) => {
      const detail = (ev as CustomEvent<{ videoId?: string; tab?: VideoAnalysisTab }>).detail ?? {}
      if (detail.videoId) setVideoId(detail.videoId)
      setTab(detail.tab ?? (detail.videoId ? 'shots' : 'templates'))
      setOpen(true)
    }
    window.addEventListener('artoday:video-analysis', handler)
    return () => window.removeEventListener('artoday:video-analysis', handler)
  }, [])

  const runAnalysis = async (vid: VideoElement | undefined) => {
    if (!vid?.url) return
    setLoading(true)
    setError('')
    try {
      const res = await analyzeVideo({
        video_url: vid.url,
        project_id: projectId || undefined,
        include_motion: true,
        include_palette: true,
      })
      lastAnalyzedUrl.current = vid.url
      setResult(res)
      setSelectedShot(0)
      if (res.shots.length > 0) {
        setCurveStart(String(res.shots[0].start))
        setCurveSec(String(Math.min(4, Math.max(0.5, Number(res.shots[0].duration.toFixed(2))))))
      }
    } catch (e: any) {
      setError(e?.message || '参考视频分析失败')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    if (!open) return
    if (tab === 'shots' && activeVideo?.url && lastAnalyzedUrl.current !== activeVideo.url) {
      void runAnalysis(activeVideo)
    }
    if (tab === 'templates' && tplItems.length === 0 && !tplLoading) {
      void loadTemplates('', 'all')
    }
    if (tab === 'rules' && !rules) {
      void getMotionRules('all').then(setRules).catch(() => {})
    }
  }, [open, tab, activeVideo?.url])

  const loadTemplates = async (q: string, category: string) => {
    setTplLoading(true)
    try {
      const res = await listMotionTemplates({ q: q || undefined, category: category === 'all' ? undefined : category, limit: 60 })
      setTplItems(res.items)
      setTplTotal(res.total)
      if (res.categories?.length) setTplCategories(res.categories)
      if (!activeTpl && res.items.length > 0) {
        const first = await getMotionTemplate(res.items[0].id)
        setActiveTpl(first)
      }
    } catch (e: any) {
      toast.error(e?.message || '加载动效模板失败')
    } finally {
      setTplLoading(false)
    }
  }

  const pickTemplate = async (id: string) => {
    try {
      const full = await getMotionTemplate(id)
      setActiveTpl(full)
      setPreviewKey(k => k + 1)
    } catch (e: any) {
      toast.error(e?.message || '读取模板详情失败')
    }
  }

  const runCurve = async () => {
    if (!activeVideo?.url) return
    setCurveLoading(true)
    setError('')
    try {
      const res = await measureVideoCurve({
        video_url: activeVideo.url,
        project_id: projectId || undefined,
        start: Math.max(0, Number(curveStart) || 0),
        seconds: Math.max(0.2, Math.min(30, Number(curveSec) || 2)),
        roi: [
          Math.max(0, Math.min(0.95, Number(roiX) || 0)),
          Math.max(0, Math.min(0.95, Number(roiY) || 0)),
          Math.max(0.05, Math.min(1, Number(roiW) || 1)),
          Math.max(0.05, Math.min(1, Number(roiH) || 1)),
        ],
        normalized_roi: true,
      })
      setCurveRes(res)
    } catch (e: any) {
      setError(e?.message || '曲线测量失败')
    } finally {
      setCurveLoading(false)
    }
  }

  const copyText = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text)
      setCopiedKey(key)
      setTimeout(() => setCopiedKey(''), 1500)
    } catch {
      toast.error('复制失败')
    }
  }

  const downloadTemplate = (tpl: MotionTemplate) => {
    const blob = new Blob([tpl.html], { type: 'text/html;charset=utf-8' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = `${tpl.id}.html`
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 1000)
  }

  const importToFilm = () => {
    if (!result) return
    try {
      const title = (activeVideo?.name || activeVideo?.label || '参考视频') + ' · 同款分镜'
      const plan = buildEpisodeFromAnalysis(result, { title })
      setOpen(false)
      openFilm(plan)
      toast.success(`已导入 ${result.shot_count} 个参考镜头到影视工作台`)
    } catch (e: any) {
      toast.error(e?.message || '导入影视分镜失败')
    }
  }

  const currentShot = result?.shots[selectedShot]

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="max-w-5xl w-[95vw] h-[86vh] p-0 flex flex-col overflow-hidden gap-0">
        <div className="flex items-center justify-between gap-3 px-5 py-3.5 border-b border-border bg-panel/60 shrink-0">
          <div className="min-w-0">
            <DialogTitle className="text-sm font-semibold flex items-center gap-2">
              <Activity className="size-4 text-sky-400" />
              参考视频拆镜 · 缓动曲线与动效工坊
              <span className="text-[11px] font-normal px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-400">0 积分 · 纯本地计算</span>
            </DialogTitle>
            <DialogDescription className="text-xs text-muted-foreground mt-0.5 truncate">
              集成 rea-video（切点/12 类转场/动效事件）、HyperFrames（44 种 GSAP 缓动拟合与 60 套开源动效模板）及 LottieFiles 动效规范
            </DialogDescription>
          </div>
          {videos.length > 0 && (
            <select
              aria-label="选择画布视频"
              value={activeVideo?.id ?? ''}
              onChange={e => {
                setVideoId(e.target.value)
                lastAnalyzedUrl.current = ''
                setResult(null)
                setCurveRes(null)
              }}
              className="h-8 max-w-[200px] rounded-md border border-border bg-background px-2 text-xs"
            >
              {videos.map(v => (
                <option key={v.id} value={v.id}>{v.name || v.label || v.id}</option>
              ))}
            </select>
          )}
        </div>

        <div className="flex items-center gap-1 px-5 py-2 border-b border-border bg-background/60 shrink-0 overflow-x-auto">
          {([
            ['shots', Film, '镜头与转场'],
            ['curve', Activity, '缓动曲线拟合'],
            ['templates', Layers, `动效模板库${tplTotal ? ` (${tplTotal})` : ''}`],
            ['rules', BookOpen, '动效与声画规范'],
          ] as const).map(([id, Icon, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setTab(id)}
              className={cn(
                'flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap',
                tab === id ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground hover:bg-muted/60',
              )}
            >
              <Icon className="size-3.5" />
              {label}
            </button>
          ))}
        </div>

        {error && (
          <div className="mx-5 mt-3 rounded-md border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-400">
            {error}
          </div>
        )}

        <div className="flex-1 min-h-0 overflow-y-auto p-5">
          {tab === 'shots' && (
            <div className="space-y-4">
              {!activeVideo ? (
                <div className="rounded-lg border border-dashed border-border p-8 text-center text-xs text-muted-foreground space-y-2">
                  <p>当前画布没有视频素材。请先上传或拖入参考视频，再打开「拆镜分析」。</p>
                  <p>你也可以切换到「动效模板库」或「动效与声画规范」直接浏览 60 套开源模板。</p>
                </div>
              ) : (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                      {result && (
                        <>
                          <span className="font-medium text-foreground">{result.video.width}×{result.video.height}</span>
                          <span>· {result.video.fps.toFixed(1)} fps</span>
                          <span>· {result.video.duration.toFixed(2)}s</span>
                          <span>· 共 <strong className="text-foreground">{result.shot_count}</strong> 镜</span>
                          <span className="px-2 py-0.5 rounded bg-sky-500/15 text-sky-400">
                            动效人格：{result.remake_blueprint.motion_personality}
                          </span>
                        </>
                      )}
                    </div>
                    <div className="flex items-center gap-2">
                      <Button size="sm" variant="outline" disabled={loading} onClick={() => void runAnalysis(activeVideo)}>
                        {loading ? <LoaderCircle className="size-3.5 animate-spin mr-1" /> : <RotateCcw className="size-3.5 mr-1" />}
                        {loading ? '分析中…' : '重新拆镜'}
                      </Button>
                      <Button size="sm" disabled={!result || loading} onClick={importToFilm}>
                        <Clapperboard className="size-3.5 mr-1" />
                        一键导入影视分镜
                      </Button>
                    </div>
                  </div>

                  {loading && !result && (
                    <div className="py-12 flex flex-col items-center gap-2 text-xs text-muted-foreground">
                      <LoaderCircle className="size-6 animate-spin text-sky-400" />
                      正在通过 FFmpeg + rea-video 算法提取切点、12 类转场与镜头内动效…
                    </div>
                  )}

                  {result && (
                    <>
                      {/* Timeline bar */}
                      <div className="space-y-1.5">
                        <div className="text-[11px] text-muted-foreground flex items-center justify-between">
                          <span>分镜时间轴（点击任意镜头查看动效事件与主色板）</span>
                          <span>{result.remake_blueprint.pacing_summary}</span>
                        </div>
                        <div className="flex w-full h-10 rounded-md overflow-hidden border border-border bg-muted/30 gap-px">
                          {result.shots.map((sh, i) => {
                            const pct = Math.max(4, (sh.duration / Math.max(0.1, result.video.duration)) * 100)
                            const selected = i === selectedShot
                            return (
                              <button
                                key={sh.index}
                                type="button"
                                style={{ width: `${pct}%` }}
                                onClick={() => setSelectedShot(i)}
                                title={`镜 #${sh.index} · ${sh.start}s–${sh.end}s (${sh.transition_in})`}
                                className={cn(
                                  'h-full px-1.5 flex flex-col items-start justify-center text-left transition-all overflow-hidden',
                                  selected ? 'bg-sky-500/25 ring-1 ring-inset ring-sky-400' : 'bg-panel hover:bg-muted',
                                )}
                              >
                                <span className="text-[11px] font-semibold truncate w-full">#{sh.index} · {sh.duration.toFixed(1)}s</span>
                                <span className="text-[10px] text-muted-foreground truncate w-full">{sh.transition_in}</span>
                              </button>
                            )
                          })}
                        </div>
                      </div>

                      {/* Global palette */}
                      {result.palette && result.palette.colours.length > 0 && (
                        <div className="flex flex-wrap items-center gap-2 text-xs">
                          <span className="text-muted-foreground">全片主色板：</span>
                          {result.palette.colours.map(sw => (
                            <button
                              key={sw.hex}
                              type="button"
                              onClick={() => void copyText(sw.hex, sw.hex)}
                              className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded border border-border bg-panel hover:bg-muted text-[11px]"
                            >
                              <span className="size-3 rounded-sm border border-white/20" style={{ backgroundColor: sw.hex }} />
                              <span>{sw.hex}</span>
                              <span className="text-muted-foreground">{Math.round(sw.share * 100)}%</span>
                            </button>
                          ))}
                        </div>
                      )}

                      {/* Shot list + inspector */}
                      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
                        <div className="lg:col-span-5 space-y-1.5 max-h-[380px] overflow-y-auto pr-1">
                          {result.shots.map((sh, i) => (
                            <button
                              key={sh.index}
                              type="button"
                              onClick={() => setSelectedShot(i)}
                              className={cn(
                                'w-full text-left rounded-md border p-2.5 transition-colors',
                                i === selectedShot ? 'border-sky-500/60 bg-sky-500/10' : 'border-border bg-panel/40 hover:bg-muted/50',
                              )}
                            >
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-xs font-medium">镜 #{sh.index} · {sh.start.toFixed(2)}s – {sh.end.toFixed(2)}s</span>
                                <span className={cn('text-[10px] px-1.5 py-0.5 rounded border', TRANSITION_COLORS[sh.transition_in] ?? TRANSITION_COLORS.cut)}>
                                  {sh.transition_in}
                                  {sh.transition?.direction ? ` · ${sh.transition.direction}` : ''}
                                  {sh.transition?.mode ? ` (${sh.transition.mode})` : ''}
                                  {sh.transition?.via ? ` via ${sh.transition.via}` : ''}
                                </span>
                              </div>
                              <div className="mt-1 flex items-center gap-3 text-[11px] text-muted-foreground">
                                <span>时长 {sh.duration.toFixed(2)}s</span>
                                {sh.motion && <span>动效 {sh.motion.events.length} 项</span>}
                                {sh.motion?.sequences && sh.motion.sequences.length > 0 && (
                                  <span className="text-emerald-400">交错序列 ×{sh.motion.sequences.length}</span>
                                )}
                                {sh.beats && sh.beats.length > 0 && <span>节拍 ×{sh.beats.length}</span>}
                              </div>
                            </button>
                          ))}
                        </div>

                        <div className="lg:col-span-7 rounded-lg border border-border bg-panel/40 p-4 space-y-3">
                          {currentShot && (
                            <>
                              <div className="flex items-center justify-between gap-2">
                                <div className="text-xs font-semibold">
                                  镜头 #{currentShot.index} 动效拆解（{currentShot.start.toFixed(2)}s – {currentShot.end.toFixed(2)}s）
                                </div>
                                <Button
                                  size="sm"
                                  variant="outline"
                                  className="h-7 text-[11px]"
                                  onClick={() => {
                                    setCurveStart(String(currentShot.start))
                                    setCurveSec(String(Math.min(6, Math.max(0.5, Number(currentShot.duration.toFixed(2))))))
                                    setTab('curve')
                                  }}
                                >
                                  <Wand2 className="size-3 mr-1" />
                                  去拟合本镜缓动曲线
                                </Button>
                              </div>

                              {currentShot.motion?.layer && (
                                <div className="rounded bg-amber-500/10 border border-amber-500/20 px-3 py-2 text-xs text-amber-300">
                                  持续动态层：约 {Math.round(currentShot.motion.layer.share * 100)}% 画面整镜持续运动（漂移渐变 / 粒子流 / 手持动态）
                                </div>
                              )}

                              {currentShot.motion?.sequences && currentShot.motion.sequences.length > 0 && (
                                <div className="rounded bg-emerald-500/10 border border-emerald-500/20 px-3 py-2 text-xs text-emerald-300 space-y-1">
                                  {currentShot.motion.sequences.map((sq, idx) => (
                                    <div key={idx}>
                                      交错入场序列 #{idx + 1}：{sq.n} 个同类元素，起点 {sq.t0}s，间隔 <strong>{sq.interval}s</strong>，单项时长 {sq.each}s
                                    </div>
                                  ))}
                                </div>
                              )}

                              <div className="space-y-1.5">
                                <div className="text-[11px] font-medium text-muted-foreground">
                                  离散动效事件（{currentShot.motion?.events.length ?? 0}）
                                </div>
                                {currentShot.motion && currentShot.motion.events.length > 0 ? (
                                  <div className="space-y-1.5 max-h-[220px] overflow-y-auto">
                                    {currentShot.motion.events.map((ev, idx) => (
                                      <div key={idx} className="flex items-center justify-between gap-2 rounded border border-border/60 bg-background/60 px-2.5 py-1.5 text-[11px]">
                                        <div className="flex items-center gap-2 min-w-0">
                                          {ev.colour && <span className="size-3 rounded-sm shrink-0 border border-white/20" style={{ backgroundColor: ev.colour }} />}
                                          <span className="font-mono text-muted-foreground shrink-0">{ev.t0.toFixed(2)}–{ev.t1.toFixed(2)}s</span>
                                          <span className="font-medium">{ev.kind}</span>
                                          <span className="text-sky-400">{ev.easing}</span>
                                          {ev.sweep && <span className="text-emerald-400">擦除:{ev.sweep}</span>}
                                          {ev.slide && <span className="text-amber-400">滑入:{ev.slide}</span>}
                                          {ev.scale && <span className="text-rose-400">缩放</span>}
                                        </div>
                                        <button
                                          type="button"
                                          className="text-[10px] text-sky-400 hover:underline shrink-0"
                                          onClick={() => {
                                            setCurveStart(String(Math.max(0, Number((ev.t0 - 0.1).toFixed(2)))))
                                            setCurveSec(String(Math.min(4, Math.max(0.5, Number((ev.t1 - ev.t0 + 0.4).toFixed(2))))))
                                            setRoiX(String(Math.max(0, Number((ev.box[0] - 0.04).toFixed(2)))))
                                            setRoiY(String(Math.max(0, Number((ev.box[1] - 0.04).toFixed(2)))))
                                            setRoiW(String(Math.min(1, Number((ev.box[2] + 0.08).toFixed(2)))))
                                            setRoiH(String(Math.min(1, Number((ev.box[3] + 0.08).toFixed(2)))))
                                            setTab('curve')
                                          }}
                                        >
                                          测曲线 →
                                        </button>
                                      </div>
                                    ))}
                                  </div>
                                ) : (
                                  <div className="text-xs text-muted-foreground py-4 text-center">该镜未检测到离散图形动效事件</div>
                                )}
                              </div>
                            </>
                          )}
                        </div>
                      </div>
                    </>
                  )}
                </>
              )}
            </div>
          )}

          {tab === 'curve' && (
            <div className="space-y-4">
              {!activeVideo ? (
                <div className="rounded-lg border border-dashed border-border p-8 text-center text-xs text-muted-foreground">
                  请先在画布添加并选择一条视频素材。
                </div>
              ) : (
                <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
                  <div className="lg:col-span-5 space-y-3">
                    <div className="relative rounded-lg overflow-hidden border border-border bg-black aspect-video flex items-center justify-center">
                      <video src={activeVideo.url} controls className="max-h-full max-w-full" />
                      {/* Normalized ROI visual overlay */}
                      <div
                        className="pointer-events-none absolute border-2 border-sky-400 bg-sky-400/15"
                        style={{
                          left: `${(Number(roiX) || 0) * 100}%`,
                          top: `${(Number(roiY) || 0) * 100}%`,
                          width: `${(Number(roiW) || 1) * 100}%`,
                          height: `${(Number(roiH) || 1) * 100}%`,
                        }}
                      />
                    </div>
                    <div className="grid grid-cols-2 gap-2 text-xs">
                      <label className="space-y-1">
                        <span className="text-muted-foreground">起始时间 (s)</span>
                        <Input value={curveStart} onChange={e => setCurveStart(e.target.value)} className="h-8 text-xs" />
                      </label>
                      <label className="space-y-1">
                        <span className="text-muted-foreground">测量窗长 (s)</span>
                        <Input value={curveSec} onChange={e => setCurveSec(e.target.value)} className="h-8 text-xs" />
                      </label>
                    </div>
                    <div className="grid grid-cols-4 gap-2 text-xs">
                      <label className="space-y-1">
                        <span className="text-muted-foreground">ROI X</span>
                        <Input value={roiX} onChange={e => setRoiX(e.target.value)} className="h-8 text-xs" />
                      </label>
                      <label className="space-y-1">
                        <span className="text-muted-foreground">ROI Y</span>
                        <Input value={roiY} onChange={e => setRoiY(e.target.value)} className="h-8 text-xs" />
                      </label>
                      <label className="space-y-1">
                        <span className="text-muted-foreground">ROI 宽</span>
                        <Input value={roiW} onChange={e => setRoiW(e.target.value)} className="h-8 text-xs" />
                      </label>
                      <label className="space-y-1">
                        <span className="text-muted-foreground">ROI 高</span>
                        <Input value={roiH} onChange={e => setRoiH(e.target.value)} className="h-8 text-xs" />
                      </label>
                    </div>
                    <Button className="w-full" size="sm" disabled={curveLoading} onClick={() => void runCurve()}>
                      {curveLoading ? <LoaderCircle className="size-3.5 animate-spin mr-1.5" /> : <Sparkles className="size-3.5 mr-1.5" />}
                      {curveLoading ? '正在逐帧拟合 44 种 GSAP 缓动…' : '拟合单元素缓动曲线 (0 积分)'}
                    </Button>
                  </div>

                  <div className="lg:col-span-7 rounded-lg border border-border bg-panel/40 p-4 space-y-3">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold">曲线拟合结果（HyperFrames 44 种缓动）</span>
                      {curveRes && (
                        <span className="text-[11px] text-muted-foreground">
                          ROI [{curveRes.curve.roi.join(', ')}] · {curveRes.curve.fps} fps
                        </span>
                      )}
                    </div>
                    {!curveRes ? (
                      <div className="py-12 text-center text-xs text-muted-foreground">
                        设置时间窗与归一化 ROI（0–1），点击「拟合单元素缓动曲线」即可获得精确的 GSAP 缓动函数、过冲百分比与代码片段。
                      </div>
                    ) : curveRes.curve.moves.length === 0 ? (
                      <div className="py-10 text-center text-xs text-muted-foreground">
                        该 ROI 时间窗内未检测到显著位移/缩放/显隐运动，请调整起始时间或缩小 ROI 对准移动元素。
                      </div>
                    ) : (
                      <div className="space-y-2.5 max-h-[380px] overflow-y-auto pr-1">
                        {curveRes.curve.moves.map((m, idx) => (
                          <div key={idx} className="rounded-md border border-border bg-background/60 p-3 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
                            <div className="space-y-1 min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-2 text-xs">
                                <span className="font-mono font-semibold uppercase px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-400">{m.prop}</span>
                                {m.pulse ? (
                                  <span className="text-amber-400 font-medium">脉冲返回：{m.from} → {m.peak} → {m.from}</span>
                                ) : (
                                  <>
                                    <span className="font-semibold text-foreground">{m.ease}</span>
                                    <span className="text-muted-foreground">RMSE {m.rmse}</span>
                                  </>
                                )}
                                <span className="text-muted-foreground">{m.start_s}s · {m.duration_s}s ({m.frames} 帧)</span>
                              </div>
                              {!m.pulse && (
                                <div className="text-[11px] text-muted-foreground flex flex-wrap gap-3">
                                  <span>{m.from} → {m.to}</span>
                                  {!!m.overshoot_pct && <span className="text-emerald-400">过冲 {m.overshoot_pct}%</span>}
                                  {!!m.anticipation_pct && <span className="text-amber-400">预备 {m.anticipation_pct}%</span>}
                                  {m.next?.length ? <span>备选：{m.next.join(' / ')}</span> : null}
                                </div>
                              )}
                              {m.gsap && (
                                <div className="flex items-center gap-1.5 mt-1">
                                  <code className="text-[11px] bg-black/30 px-2 py-0.5 rounded truncate max-w-[340px]">{m.gsap}</code>
                                  <Button size="sm" variant="ghost" className="h-6 px-1.5 text-[11px]" onClick={() => void copyText(`gsap-${idx}`, m.gsap!)}>
                                    {copiedKey === `gsap-${idx}` ? <Check className="size-3 text-emerald-400" /> : <Copy className="size-3" />}
                                  </Button>
                                </div>
                              )}
                            </div>
                            <CurveSparkline move={m} />
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}

          {tab === 'templates' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative flex-1 min-w-[200px]">
                  <Search className="size-3.5 text-muted-foreground absolute left-2.5 top-2.5" />
                  <Input
                    value={tplQuery}
                    onChange={e => setTplQuery(e.target.value)}
                    onKeyDown={e => { if (e.key === 'Enter') void loadTemplates(tplQuery, tplCategory) }}
                    placeholder="搜索 60 套开源 HTML/GSAP 动效模板（如 字幕 / 人名条 / 柱状图 / 转场）"
                    className="pl-8 h-8 text-xs"
                  />
                </div>
                <Button size="sm" variant="outline" className="h-8" onClick={() => void loadTemplates(tplQuery, tplCategory)}>搜索</Button>
              </div>

              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  onClick={() => { setTplCategory('all'); void loadTemplates(tplQuery, 'all') }}
                  className={cn('px-2.5 py-1 rounded-full text-[11px] border', tplCategory === 'all' ? 'bg-primary text-primary-foreground border-primary' : 'border-border text-muted-foreground hover:text-foreground')}
                >
                  全部
                </button>
                {tplCategories.map(cat => (
                  <button
                    key={cat.id}
                    type="button"
                    onClick={() => { setTplCategory(cat.id); void loadTemplates(tplQuery, cat.id) }}
                    className={cn('px-2.5 py-1 rounded-full text-[11px] border', tplCategory === cat.id ? 'bg-primary text-primary-foreground border-primary' : 'border-border text-muted-foreground hover:text-foreground')}
                  >
                    {cat.label_zh} ({cat.count})
                  </button>
                ))}
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
                <div className="lg:col-span-5 space-y-1.5 max-h-[420px] overflow-y-auto pr-1">
                  {tplLoading ? (
                    <div className="py-12 flex justify-center"><LoaderCircle className="size-5 animate-spin text-muted-foreground" /></div>
                  ) : tplItems.map(item => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => void pickTemplate(item.id)}
                      className={cn(
                        'w-full text-left rounded-md border p-2.5 transition-colors',
                        activeTpl?.id === item.id ? 'border-sky-500/60 bg-sky-500/10' : 'border-border bg-panel/40 hover:bg-muted/50',
                      )}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-medium truncate">{item.title_zh}</span>
                        <span className="text-[10px] text-muted-foreground shrink-0">{item.duration}s · {item.width}×{item.height}</span>
                      </div>
                      <div className="text-[11px] text-muted-foreground truncate mt-0.5">{item.title} · {item.id}</div>
                    </button>
                  ))}
                </div>

                <div className="lg:col-span-7 rounded-lg border border-border bg-panel/40 p-3 space-y-3 flex flex-col">
                  {activeTpl ? (
                    <>
                      <div className="flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="text-xs font-semibold truncate">{activeTpl.title_zh} <span className="font-normal text-muted-foreground">({activeTpl.id})</span></div>
                          <div className="text-[11px] text-muted-foreground truncate">{activeTpl.description}</div>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <Button size="sm" variant="outline" className="h-7 px-2 text-[11px]" onClick={() => setPreviewKey(k => k + 1)}>
                            <Play className="size-3 mr-1" />重播
                          </Button>
                          <Button size="sm" variant="outline" className="h-7 px-2 text-[11px]" onClick={() => setShowCode(v => !v)}>
                            <Code2 className="size-3 mr-1" />{showCode ? '看预览' : '看源码'}
                          </Button>
                          <Button size="sm" variant="outline" className="h-7 px-2 text-[11px]" onClick={() => void copyText('tpl-html', activeTpl.html)}>
                            {copiedKey === 'tpl-html' ? <Check className="size-3 text-emerald-400 mr-1" /> : <Copy className="size-3 mr-1" />}复制 HTML
                          </Button>
                          <Button size="sm" className="h-7 px-2 text-[11px]" onClick={() => downloadTemplate(activeTpl)}>
                            <Download className="size-3 mr-1" />下载
                          </Button>
                        </div>
                      </div>

                      {showCode ? (
                        <pre className="flex-1 max-h-[340px] overflow-auto rounded bg-black/50 p-3 text-[11px] font-mono text-zinc-200 whitespace-pre-wrap break-all">
                          {activeTpl.html}
                        </pre>
                      ) : (
                        <div className="relative rounded-md overflow-hidden border border-border bg-[#0f1115] aspect-video">
                          <iframe
                            key={`${activeTpl.id}-${previewKey}`}
                            title={activeTpl.title}
                            sandbox="allow-scripts"
                            srcDoc={buildPreviewDoc(activeTpl)}
                            className="w-full h-full border-0"
                          />
                        </div>
                      )}
                      <div className="flex items-center justify-between text-[10px] text-muted-foreground">
                        <span>标签：{activeTpl.tags.slice(0, 6).join(' · ')}</span>
                        <span>来源：HyperFrames ({activeTpl.license})</span>
                      </div>
                    </>
                  ) : (
                    <div className="py-16 text-center text-xs text-muted-foreground">选择左侧任意模板即可实时预览与导出源码</div>
                  )}
                </div>
              </div>
            </div>
          )}

          {tab === 'rules' && rules && (
            <div className="space-y-5 text-xs">
              <section className="space-y-2">
                <h3 className="font-semibold text-sm">一、四种动效人格（LottieFiles MIT）</h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {rules.personalities?.map(p => (
                    <div key={p.archetype} className="rounded-md border border-border bg-panel/40 p-3 space-y-1">
                      <div className="flex items-center justify-between">
                        <span className="font-semibold">{p.archetype} · {p.label_zh}</span>
                        <span className="font-mono text-[11px] text-sky-400">{p.duration_ms}</span>
                      </div>
                      <div className="text-[11px] text-muted-foreground">GSAP：<code className="text-foreground">{p.gsap_ease}</code> · 过冲：{p.overshoot}</div>
                      <div className="text-[11px] text-muted-foreground">{p.keywords}</div>
                    </div>
                  ))}
                </div>
              </section>

              <section className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <div className="space-y-2">
                  <h3 className="font-semibold text-sm">二、元素时长与缓动角色</h3>
                  <div className="rounded-md border border-border overflow-hidden">
                    <table className="w-full text-[11px]">
                      <thead className="bg-muted/50 text-left">
                        <tr><th className="p-2">角色 / 类型</th><th className="p-2">GSAP / 时长</th><th className="p-2">说明</th></tr>
                      </thead>
                      <tbody className="divide-y divide-border/60">
                        {rules.easings?.map(e => (
                          <tr key={e.role}>
                            <td className="p-2 font-medium">{e.role}</td>
                            <td className="p-2 font-mono text-sky-400">{e.gsap}</td>
                            <td className="p-2 text-muted-foreground">{e.description}</td>
                          </tr>
                        ))}
                        {rules.durations?.map(d => (
                          <tr key={d.element}>
                            <td className="p-2 font-medium">{d.element}</td>
                            <td className="p-2 font-mono text-emerald-400">{d.duration}</td>
                            <td className="p-2 text-muted-foreground">{d.rationale}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>

                <div className="space-y-2">
                  <h3 className="font-semibold text-sm">三、声画同步与 SFX 瞬态规则（HyperFrames Apache-2.0）</h3>
                  <div className="rounded-md border border-border overflow-hidden">
                    <table className="w-full text-[11px]">
                      <thead className="bg-muted/50 text-left">
                        <tr><th className="p-2">音效</th><th className="p-2">画面诱因</th><th className="p-2">落点</th></tr>
                      </thead>
                      <tbody className="divide-y divide-border/60">
                        {rules.sfx_cues?.map(c => (
                          <tr key={c.sound}>
                            <td className="p-2 font-medium">{c.sound}</td>
                            <td className="p-2 text-muted-foreground">{c.trigger}</td>
                            <td className="p-2 text-amber-400">{c.timing}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <ul className="list-disc pl-4 space-y-1 text-[11px] text-muted-foreground">
                    {rules.sound_rules?.map((r, i) => <li key={i}>{r}</li>)}
                  </ul>
                </div>
              </section>

              <section className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <div className="rounded-md border border-border bg-panel/40 p-3 space-y-1.5">
                  <div className="font-semibold">编排 1/3 法则与硬红线</div>
                  <ul className="list-disc pl-4 space-y-1 text-[11px] text-muted-foreground">
                    {[...(rules.choreography ?? []), ...(rules.critical_rules ?? [])].map((item, i) => <li key={i}>{item}</li>)}
                  </ul>
                </div>
                <div className="rounded-md border border-border bg-panel/40 p-3 space-y-1.5">
                  <div className="font-semibold">MCP / 画布复刻标准工作流</div>
                  <ul className="space-y-1 text-[11px] text-muted-foreground">
                    {rules.remake_workflow?.map((item, i) => <li key={i}>{item}</li>)}
                  </ul>
                  <div className="pt-2 border-t border-border/50 text-[10px] text-muted-foreground">
                    {rules.attribution.join(' · ')}
                  </div>
                </div>
              </section>
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
