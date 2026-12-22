import { PersonalRunCopy } from '@/components/work/PersonalRunCopy'
import { taskAppName, taskAppPath } from '@/lib/taskOrigin'
import { marketPath } from '@/lib/marketEditor'
import MarketForm from './MarketForm'
import { DetailStrategy } from '@/components/market/DetailStrategy'
import { marketPlanText, hasPreviewSteps, proofPath } from '@/lib/marketSession'
import { PreviewNotice, RunProblem } from '@/components/market/MarketRun'
import { formSpecs } from '@/lib/marketKit'
import { imageSrc } from '@/lib/imageUrl'
import { useEffect, useMemo, useRef, useState } from 'react'
import { TeamRunView } from '@/components/work/TeamRunView'
import { Link, Navigate, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { Check, ChevronDown, Clock3, Download, Hash, Image as ImageIcon, ListTree, Loader2, Play, RotateCcw, Sparkle, Square, Star, TriangleAlert, Wand2, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Chip } from '@/components/ui/chip'
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import {
  AppGrid, CoverHead, CoverPanel, CoverWrap, Crumb, DocNote, HistoryList, HistoryRow, KV, PanelHead, PanelStack, ResultGrid, ResultItem,
} from '@/components/ui/cover'
import {
  cancelFlowRun, downloadFlowRun, rerunFlowItem, resumeFlowRun, reviewFlowItem, type FlowItem, type FlowRun, type FlowValue,
} from '@/api/flows'
import { CompareSlider, ItemStatusBadge, ScoreChip, StepStrip, runStatusInfo, useFlowRun, valueThumb } from '@/components/flows/RunParts'
import { textareaCls } from '@/components/flows/FormBits'
import { SET_SWAP_STEPS } from '@/lib/apps'
import { activeSteps, editablePrompt, itemRow, itemSource } from '@/lib/flowItem'
import { OP_BY_TOOL } from '@/lib/opNodes'
import { openItemInCanvas } from '@/lib/runToBoard'
import { formatCredits } from '@/components/CreditsButton'
import { costCredits, formatCost, publicModelText } from '@/lib/models'
import { cleanError } from '@/lib/brand'
import { toast } from '@/lib/toast'
import { cn } from '@/lib/utils'
import { RestoreError, RestoreRun } from '@/components/flows/RestoreRun'
import { NextApps, QuickEditDialog, QuickEditVersions, useQuickEdits } from '@/components/flows/RunNext'
import { favoriteByUrl } from '@/api/library'
import { useTasksStore, viralTaskReview } from '@/stores/tasks'
import { useT } from '@/stores/locale'

/** Each output cell can show an image, generation in progress, a queued item or a failure. */
interface Cell { key: string; title: string; value?: FlowValue; state?: 'running' | 'waiting' | 'failed' }

const finalRefsOf = (run: FlowRun) => (run.graph?.outputs?.final ?? '').split(',').map((s) => s.trim().replace(/^node:/, '')).filter(Boolean)

/**
 * Start with one cell per terminal node, reflecting current progress. Fill remaining cells from final
 * after completion.
 */
function cellsOf(run: FlowRun, item: FlowItem, names: Record<string, string>): Cell[] {
  const refs = finalRefsOf(run)
  const finals = item.final ?? []
  if (refs.length > 1 || (refs.length === 1 && !finals.length)) {
    return refs.flatMap((ref, index): Cell[] => {
      if (activeSteps(item).some(p => p.ref === ref)) return [{ key: ref, title: names[ref] ?? ref, state: 'running' }]
      const step = item.steps?.findLast((s) => s.ref === ref)
      const out = step?.outputs?.filter((o) => o.kind !== 'text') ?? []
      const title = names[ref] ?? ref
      if (out.length > 1) return out.map((value, i) => ({ key: `${ref}:${i}`, title: `${title} ${i + 1}`, value }))
      const value = out[0] ?? (refs.length === finals.length ? finals[index] : undefined)
      const failed = step?.status === 'failed' || (item.status === 'failed' && !value)
      return [{ key: ref, title, value, state: value ? undefined : failed ? 'failed' : item.status === 'running' && !item.active_steps && !item.progress && refs.length === 1 ? 'running' : 'waiting' }]
    })
  }
  if (finals.length) return finals.map((v, i) => ({ key: `f${i}`, title: finals.length > 1 ? `成品 ${i + 1}` : (names[refs[0]] ?? '成品'), value: v }))
  const running = item.status === 'running'
  return [{ key: 'none', title: names[refs[0]] ?? '成品', state: item.status === 'failed' ? 'failed' : running ? 'running' : 'waiting' }]
}

const STEP_STATE_LABEL = { done: '完成', running: '生成中', waiting: '等待中', failed: '失败' } as const

/**
 * List outputs by item and actions for the current selection on the left. Show the app, status, progress,
 * settled costs and step or item details on the right.
 */
export default function AppRunView() {
  const t = useT()
  const { runId } = useParams()
  const [params] = useSearchParams()
  const navigate = useNavigate()
  const { run, error, refresh } = useFlowRun(runId)
  const playing = useRef<HTMLVideoElement | null>(null)
  const [preview, setPreview] = useState<{ before?: string; after: string; video?: boolean } | null>(null)
  const [busy, setBusy] = useState(false)
  const [sel, setSel] = useState<{ item: number; key: string } | null>(null)
  const [steps, setSteps] = useState<number | null>(null)
  const [quick, setQuick] = useState(false)
  const [edit, setEdit] = useState<{ item: number; ref: string } | null>(null)
  const [faved, setFaved] = useState<string[]>([])
  const [faving, setFaving] = useState<Record<string, boolean>>({})
  const { edits, reload: reloadEdits } = useQuickEdits(runId ?? '')
  // Mark a result as seen when its page opens.
  useEffect(() => { if (runId) useTasksStore.getState().markSeen(runId) }, [runId, run?.status])

  const names = useMemo(() => Object.fromEntries((run?.nodes ?? []).map((n) => [n.ref, n.name || OP_BY_TOOL[n.tool]?.title || n.tool])), [run?.nodes])
  const cells = useMemo(() => (run ? (run.items ?? []).map((it) => cellsOf(run, it, names)) : []), [run, names])
  // Select the first available result by default.
  useEffect(() => {
    if (!run) return
    if (sel) {
      const row = cells[run.items.findIndex((it) => it.index === sel.item)]
      if (row?.some((cell) => cell.key === sel.key)) return
      if (row?.length) {
        setSel({ item: sel.item, key: row[0].key })
        return
      }
    }
    for (let i = 0; i < cells.length; i++) {
      const c = cells[i].find((x) => x.value?.url)
      if (c) { setSel({ item: run.items[i].index, key: c.key }); break }
    }
  }, [cells, run, sel])

  if (error && !run) return <CoverWrap><Crumb items={[{ label: '应用', to: '/apps' }, { label: '运行结果' }]} /><p className="text-sm text-mute">{error}</p></CoverWrap>
  if (!run) return <div aria-busy="true" className="flex h-[60vh] items-center justify-center"><Loader2 className="size-5 animate-spin text-mute" /></div>

  const review = viralTaskReview(run)
  const viralReview = run.app_id === 'viral-video' && (!review || review.path) && (
    <Button variant="outline" asChild>
      <Link to={review?.path ?? '/apps/viral-video?run=' + encodeURIComponent(run.id)}><Play />{t(review?.action ?? '对照原片')}</Link>
    </Button>
  )
  if (run.work_id && (run.status !== 'awaiting_confirmation' || !run.can_confirm || !formSpecs.has(run.meta?.workflow))) {
    return <>
      {review && <DocNote>{t(review.message)}</DocNote>}
      {viralReview && <div className="flex justify-end px-6 pt-4">{viralReview}</div>}
      <TeamRunView run={run} refresh={refresh} />
    </>
  }
  // A paused run has no final video. Keep the generic download, approval,
  // canvas and rerun actions away from this intermediate clip.
  if (review?.state === 'first_take') {
    return <CoverWrap>
      <Crumb items={[{ label: '任务中心', to: '/tasks' }, { label: run.title }]} />
      <CoverHead title={t(review.label)} actions={viralReview} />
      {review.path && <DocNote>{t(review.detail)}</DocNote>}
    </CoverWrap>
  }
  if (run.status === 'awaiting_confirmation' && formSpecs.has(run.meta?.workflow)) {
    if (run.work_id && run.instance_id && (params.get('work') !== run.work_id || params.get('instance') !== run.instance_id || (params.get('proposal') === '1') !== !!run.proposal)) {
      return <Navigate replace to={{ search: new URLSearchParams({ work: run.work_id, instance: run.instance_id, ...(run.proposal ? { proposal: '1' } : {}) }).toString() }} />
    }
    return <MarketForm key={run.id} id={run.meta!.workflow} pending={run} />
  }

  const appLink = review ? review.path : taskAppPath(run)
  if (run.app_id.startsWith('market:') && run.meta?.stage !== 'image' && run.status === 'done') {
    return <CoverWrap>
      <Crumb items={[{ label: '应用中心', to: '/apps' }, { label: run.title, to: appLink }, { label: '策划与分析' }]} />
      <section className="mx-auto max-w-3xl space-y-4 rounded-xl border border-line bg-sheet p-6">
        <h1 className="text-lg font-semibold">{run.title} · {run.meta?.stage === 'review' ? '已确认的策划原稿' : '分析结果'}</h1>
        <DetailStrategy run={run} />
        <p className="whitespace-pre-wrap text-sm leading-7" data-i18n-skip>{marketPlanText(run)}</p>
        <Link className="underline" to={appLink || '/apps'}>返回应用</Link>
      </section>
    </CoverWrap>
  }

  const threshold = Number(run.nodes.find((n) => n.tool === 'qa_check')?.args?.threshold ?? 6.5)
  const joinOnly = run.nodes.length === 1 && run.nodes[0].tool === 'concat_video' && run.cost_usd === 0 && !run.credits?.charged && !run.credits?.held
  const finished = run.items.filter((i) => i.status === 'done' || i.status === 'needs_review').length
  const approved = run.items.filter((i) => i.review_status === 'approved').length
  const setQA = run.meta?.set_qa_result as { identity?: number; outfit?: number; outliers?: number[]; summary?: string; pass?: boolean } | undefined
  const hasPreview = hasPreviewSteps(run)
  const status = review ? { label: t(review.label), tone: 'warn' } : hasPreview && run.status === 'done'
    ? { label: '模拟预览', tone: 'warn' }
    : runStatusInfo(run.status)
  const single = run.items.length === 1
  const act = async (fn: () => Promise<unknown>, ok?: string) => {
    setBusy(true)
    try {
      await fn()
      if (ok) toast.success(ok)
      await refresh()
    } catch (err: any) {
      toast.error(cleanError(err?.message) || '操作失败')
    } finally {
      setBusy(false)
    }
  }
  const cap = Math.max(run.max_cost_usd * 1.5, run.cost_usd + 0.5)
  const appName = t(taskAppName(run))

  const selItem = sel ? run.items.find((i) => i.index === sel.item) : undefined
  const selCell = sel && selItem ? cells[run.items.indexOf(selItem)]?.find((c) => c.key === sel.key) : undefined
  const selValue = selCell?.value
  const sourceOf = (it: FlowItem) => itemSource(run, it)
  const selRunning = selItem ? selItem.status === 'running' || selItem.status === 'queued' : true
  const rerunnable = run.nodes.filter((n) => n.tool !== 'qa_check' && n.tool !== 'talent_pack')
  const rerunsFor = (it: FlowItem): Array<{ key: string; label: string; run: () => void; sep?: boolean }> => [
    { key: 'all', label: '从头重跑这一项', run: () => void act(() => rerunFlowItem(run.id, it.index, {}), '已加入队列') },
    ...rerunnable.filter((n) => n.tool === 'edit_image' || n.tool === 'generate_image').map((n) => ({ key: n.ref, label: `从「${n.name || n.tool}」重跑`, run: () => void act(() => rerunFlowItem(run.id, it.index, { from: n.ref }), '已加入队列') })),
    ...rerunnable.filter((n) => editablePrompt(n, it).text).map((n, i) => ({ key: `e_${n.ref}`, label: `改「${n.name || n.tool}」提示词后重跑`, run: () => setEdit({ item: it.index, ref: n.ref }), sep: i === 0 })),
  ]
  const favorite = (url: string) => {
    if (faving[url] || faved.includes(url)) return
    setFaving((m) => ({ ...m, [url]: true }))
    favoriteByUrl(url)
      .then(() => { setFaved((l) => (l.includes(url) ? l : [...l, url])); toast.success('已收藏到素材库') })
      .catch((e) => toast.error(cleanError(e?.response?.data?.data?.message || e?.message) || '收藏失败'))
      .finally(() => setFaving((m) => ({ ...m, [url]: false })))
  }
  const openCanvas = async (it: FlowItem) => {
    if (busy) return
    setBusy(true)
    try {
      navigate(await openItemInCanvas(run, it))
    } catch (e: any) {
      toast.error(e?.message || '打开失败')
    } finally {
      setBusy(false)
    }
  }
  const openVideo = (url: string) => {
    playing.current?.pause()
    setPreview({ after: url, video: true })
  }
  const selectedRow = selItem && itemRow(run, selItem)

  // Show per-step progress for one item and per-item progress for batches.
  const item0 = run.items[0]
  const emptyFailure = single && run.status === 'failed' && !!item0 && !cells[0]?.some((cell) => cell.value?.url) && run.app_id.startsWith('market:')
  const stepRows = single && item0
    ? run.nodes.filter((n) => n.tool !== 'prompt_template').map((n) => {
        const live = activeSteps(item0).some(p => p.ref === n.ref)
        const s = live ? undefined : item0.steps?.findLast((x) => x.ref === n.ref)
        const st: keyof typeof STEP_STATE_LABEL = s?.status === 'failed' ? 'failed' : s || item0.status === 'done' ? 'done'
          : item0.status === 'running' && (live || (!item0.active_steps && !item0.progress && run.nodes.length === 1)) ? 'running' : 'waiting'
        return { key: n.ref, label: names[n.ref], st, meta: s && s.cost_usd > 0 ? formatCost(s.cost_usd) : '' }
      })
    : run.items.map((it) => {
        const st: keyof typeof STEP_STATE_LABEL = it.status === 'failed' ? 'failed' : it.status === 'done' || it.status === 'needs_review' ? 'done' : it.status === 'running' ? 'running' : 'waiting'
        return { key: String(it.index), label: itemRow(run, it) ? `表格第 ${itemRow(run, it)} 行` : `第 ${it.index + 1} 项`, st, meta: it.review_status === 'approved' ? '已通过' : it.review_status === 'rejected' ? '已驳回' : it.status === 'needs_review' ? '待审核' : '' }
      })
  const stateIcon = (st: keyof typeof STEP_STATE_LABEL) => st === 'done' ? <Check /> : st === 'running' ? <Sparkle /> : st === 'failed' ? <TriangleAlert className="text-hot" /> : <Clock3 />
  const webhook = (run.meta as any)?.webhook_status as string | undefined

  return (
    <CoverWrap>
      <Crumb items={[{ label: '应用', to: '/apps' }, { label: '运行记录', to: '/tasks' }, { label: '运行结果' }]} />
      <CoverHead
        title="运行结果"
        actions={(
          <>
            <PersonalRunCopy key={run.id} run={run} />
            {viralReview}
            {proofPath(run) && <Button asChild><Link to={proofPath(run)}>继续确认首图</Link></Button>}
            {!emptyFailure && run.meta?.stage === 'image' && run.meta?.input && formSpecs.has(run.meta.workflow) && run.app_id === 'market:' + run.meta.workflow && (
              <Button variant="outline" asChild><Link to={marketPath(run.meta.workflow, run.meta.input) + '?reuse=' + encodeURIComponent(run.id)}>复用参数和素材</Link></Button>
            )}
            {(run.status === 'running' || run.status === 'queued') && (
              <Button variant="outline" disabled={busy} onClick={() => void act(() => cancelFlowRun(run.id), '已停止')}><Square />停止运行</Button>
            )}
            {(run.status === 'interrupted' || run.status === 'budget' || run.status === 'cancelled' || run.status === 'failed') && (
              <Button disabled={busy} onClick={() => void act(() => resumeFlowRun(run.id, run.status === 'budget' ? Number(cap.toFixed(2)) : undefined), '已继续')}>
                <Play />{run.status === 'budget' ? `提高上限到 ${formatCost(cap)} 并继续` : run.status === 'failed' ? '重试失败项' : '继续运行'}
              </Button>
            )}
            {!single && run.status === 'done' && run.failed_count > 0 && (
              <Button variant="outline" disabled={busy} onClick={() => void act(async () => {
                const failedItems = run.items.filter((it) => it.status === 'failed')
                for (const it of failedItems) await rerunFlowItem(run.id, it.index, {})
              }, '已将全部失败项加入队列')}>
                <RotateCcw />重跑全部失败项（{run.failed_count}）
              </Button>
            )}
            {finished > 0 && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild><Button variant="outline"><Download />下载全部<ChevronDown /></Button></DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem onClick={() => void downloadFlowRun(run.id)}>全部结果（不含已驳回）</DropdownMenuItem>
                  <DropdownMenuItem disabled={!approved} onClick={() => void downloadFlowRun(run.id, true)}>只下载已通过的 {approved} 项</DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onClick={() => downloadResultCsv(run)}>结果表格（CSV，成品链接）</DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
            {finished > 0 && ((single && item0) || selItem) && (
              <Button disabled={busy || (!single && selRunning)} onClick={() => void openCanvas(single ? item0! : selItem!)}><Hash />在画布中打开{selectedRow ? ` · 第 ${selectedRow} 行` : ''}</Button>
            )}
          </>
        )}
      />

      <AppGrid variant="narrow">
        <PanelStack>
          {run.status === 'queued' && !!run.queue_position && (
            <DocNote className="mt-0">{run.queue_position === 1 ? '下一个开始' : `前面还有 ${run.queue_position - 1} 个运行`}（每人同时跑 2 个，其余排队，跑完自动开始）。</DocNote>
          )}
          {run.error && !emptyFailure && <DocNote className="mt-0 border-hot text-hot">{cleanError(run.error)}</DocNote>}
          {hasPreview && <PreviewNotice run={run} />}
          <CoverPanel data-name={appName} className="output-panel">
            <PanelHead title={(run.title || appName).replace(/^组图换模特 · /, '')}
              right={<Chip tone={!review && run.status === 'done' ? 'ready' : status.tone === 'busy' ? 'live' : status.tone === 'bad' || status.tone === 'warn' ? 'fail' : 'default'}>{status.label}</Chip>} />

            {setQA && (
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-line px-[13px] py-2 text-xs">
                <span className="font-[650]">整组一致性</span>
                <ScoreChip label="同一人" value={setQA.identity} threshold={threshold} />
                <ScoreChip label="同一身衣服" value={setQA.outfit} threshold={threshold} />
                {!!setQA.outliers?.length && <span className="text-hot">不一致：第 {setQA.outliers.join('、')} 张</span>}
                {setQA.summary && <span className="text-mute">{setQA.summary}</span>}
              </div>
            )}

            {run.items.map((it, idx) => {
              const src = sourceOf(it)
              const row = itemRow(run, it)
              const featured = single && !row && cells[idx].length === 1
              const fullWidth = featured || (cells[idx].length === 1 && cells[idx][0].value?.kind === 'video')
              const settings = <ItemSettings run={run} item={it} onPreview={(after) => setPreview({ after })} />
              const qa = it.qa as { identity?: number | null; product?: number | null; realism?: number | null; issues?: string[] } | null
              const itemEdits = edits.filter((e) => e.meta?.source_item === it.index)
              return (
                <div key={it.index} className={cn(!single && 'border-b border-line last:border-b-0', it.review_status === 'rejected' && 'opacity-55')}>
                  {(!single || row != null) && (
                    <div className="flex flex-wrap items-center gap-2 px-[13px] pt-2.5 text-xs">
                      <span className="mono text-mute">{row ? `表格第 ${row} 行` : String(it.index + 1).padStart(2, '0')}</span>
                      {src?.url && (
                        <button type="button" onClick={() => setPreview({ after: src.url! })} title="原图">
                          <img src={imageSrc(src.url, 128)} alt="原图" className="size-[29px] rounded-sm border border-line object-cover" />
                        </button>
                      )}
                      {row && src?.label && <span className="max-w-40 truncate" title={src.label}>{src.label}</span>}
                      <ItemStatusBadge status={it.status} />
                      {it.review_status === 'approved' && <Chip tone="ready"><Check />已通过</Chip>}
                      {it.review_status === 'rejected' && <Chip>已驳回</Chip>}
                      {qa && <>
                        <ScoreChip label="身份" value={qa.identity} threshold={threshold} />
                        <ScoreChip label="商品" value={qa.product} threshold={threshold} />
                        <ScoreChip label="真实感" value={qa.realism} threshold={threshold} />
                      </>}
                      <span className="ml-auto flex items-center gap-2">
                        {it.attempts > 1 && <span className="mono text-mute">运行 {it.attempts} 次</span>}
                        <span className="mono text-mute">{formatCost(it.cost_usd)}</span>
                        <button type="button" aria-pressed={steps === it.index} onClick={() => setSteps((v) => (v === it.index ? null : it.index))}
                          className={cn('flex items-center gap-1 rounded-sm px-1.5 py-0.5 text-mute hover:bg-panel hover:text-editor-text', steps === it.index && 'bg-panel text-editor-text')}><ListTree className="size-3.5" />步骤</button>
                      </span>
                    </div>
                  )}
                  {emptyFailure ? <RunProblem run={run} /> : <ResultGrid className={featured ? 'grid-cols-1 output-stage' : fullWidth ? 'grid-cols-1' : row && cells[idx].length === 1 ? 'grid-cols-1 items-start sm:grid-cols-2' : undefined} cols={fullWidth ? 1 : Math.min(4, Math.max(2, cells[idx].length))}>
                    {cells[idx].map((c) => {
                      const on = sel?.item === it.index && sel.key === c.key
                      return (
                        <ResultItem key={c.key} featured={featured} generating={c.state === 'running'}
                          className={cn(featured && 'border-0 rounded-none', on && !featured && 'outline-2 outline-offset-1 outline-mark')}
                          src={valueThumb(c.value)}
                          onVideoPlay={(video) => {
                            if (playing.current !== video) playing.current?.pause()
                            playing.current = video
                          }}
                          videoSrc={c.value?.kind === 'video' ? c.value.url : undefined}
                          onClick={() => {
                            setSel({ item: it.index, key: c.key })
                            if (featured && c.value?.kind === 'image' && c.value.url) setPreview({ after: c.value.url })
                          }}
                          state={c.state === 'failed' ? <><TriangleAlert className="text-hot" /><span className="px-2 text-center text-hot">{cleanError(it.error) || '失败'}</span></> : <><Clock3 />{it.status === 'queued' ? '排队中' : '等待中'}</>}
                          title={c.title}
                          end={c.value ? <Check className={cn('size-3.5', it.review_status === 'approved' ? 'text-ready' : 'text-mute')} aria-label="完成" /> : undefined} />
                      )
                    })}
                    {row && cells[idx].length === 1 && settings}
                  </ResultGrid>}
                  {row && cells[idx].length > 1 && <div className="px-2.5 pb-2.5">{settings}</div>}
                  {activeSteps(it).map(p => (
                    <p key={p.ref} className="px-[13px] pb-2 text-xs text-mute">{names[p.ref] ?? ''} · {p.text}</p>
                  ))}
                  {!!qa?.issues?.length && (
                    <ul className="px-[13px] pb-2 text-xs leading-[1.6] text-mute">{qa.issues.slice(0, 3).map((x, i) => <li key={i}>{x}</li>)}</ul>
                  )}
                  {itemEdits.length > 0 && (
                    <div className="px-[13px] pb-2"><QuickEditVersions edits={itemEdits} onPreview={(url) => setPreview({ before: (c0(cells[idx]) ?? src)?.url, after: url })} /></div>
                  )}
                  {(single ? steps === 0 : steps === it.index) && (
                    <div className="px-[13px] pb-3">
                      {!row && settings}
                      <StepStrip steps={it.steps ?? []} order={run.nodes.map((n) => n.ref)} names={names} running={activeSteps(it)} onOpen={(url, kind) => kind === 'video' ? openVideo(url) : setPreview({ after: url })} />
                      {run.app_id === 'set-model-swap' && (
                        <div className="mt-2 grid gap-1 text-xs text-mute sm:grid-cols-2">
                          {run.nodes.map((n) => n.ref).filter((r) => SET_SWAP_STEPS[r]).map((r) => <div key={r}><span className="text-editor-text">{names[r]}</span>：{SET_SWAP_STEPS[r]}</div>)}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )
            })}

            {/* Actions for the selected output. */}
            {emptyFailure ? <div className="flex justify-end p-3">
              <Button variant="flat" onClick={() => setSteps(steps === 0 ? null : 0)}><ListTree />{steps === 0 ? '收起步骤' : '查看失败步骤'}</Button>
            </div> : <div className="output-tools">
              <div className="output-review order-last">
                <Button variant="outline" disabled={busy || !selItem || !selValue}
                  className={cn(selItem?.review_status === 'approved' && 'border-ready text-ready')}
                  onClick={() => selItem && void act(() => reviewFlowItem(run.id, selItem.index, selItem.review_status === 'approved' ? 'pending' : 'approved'))}>
                  <Check />{selItem?.review_status === 'approved' ? '已通过' : '通过'}
                </Button>
                <Button variant="outline" disabled={busy || !selItem || !selValue}
                  className={cn(selItem?.review_status === 'rejected' && 'border-hot text-hot')}
                  onClick={() => selItem && void act(() => reviewFlowItem(run.id, selItem.index, selItem.review_status === 'rejected' ? 'pending' : 'rejected'))}>
                  <X />{selItem?.review_status === 'rejected' ? '已驳回' : '驳回'}
                </Button>
                {single && item0 && !itemRow(run, item0) && (
                  <Button variant="flat" aria-pressed={steps === 0} onClick={() => setSteps((v) => (v === 0 ? null : 0))}><ListTree />步骤</Button>
                )}
              </div>
              {selValue?.kind === 'video' ? (
                <Button variant="outline" disabled={!selValue.url} onClick={() => selValue.url && openVideo(selValue.url)}><Play />放大播放</Button>
              ) : <>
                <Button variant="outline" disabled={!selValue?.url} onClick={() => selValue?.url && setPreview({ before: selItem ? sourceOf(selItem)?.url : undefined, after: selValue.url })}><ImageIcon />{selItem && sourceOf(selItem)?.url ? '对比原图' : '查看大图'}</Button>
                <Button disabled={!selValue?.url || selRunning} onClick={() => setQuick(true)}><Wand2 />一句话修改</Button>
              </>}
              <Button variant="outline" disabled={!selValue?.url || faved.includes(selValue.url)} onClick={() => selValue?.url && void favorite(selValue.url)}>
                <Star className={cn(selValue?.url && faved.includes(selValue.url) && 'fill-current')} />{selValue?.url && faved.includes(selValue.url) ? '已收藏' : '收藏到素材库'}
              </Button>
              <DropdownMenu modal={false}>
                <DropdownMenuTrigger asChild>
                  <Button variant="outline" disabled={busy || !selItem || selRunning}><RotateCcw />重跑<ChevronDown /></Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  {selItem && rerunsFor(selItem).map((r) => [
                    r.sep ? <DropdownMenuSeparator key={`s_${r.key}`} /> : null,
                    <DropdownMenuItem key={r.key} onClick={r.run}>{r.label}</DropdownMenuItem>,
                  ])}
                </DropdownMenuContent>
              </DropdownMenu>
            </div>}
          </CoverPanel>

        </PanelStack>

        <PanelStack className="min-w-0">
        <CoverPanel data-name="运行详情">
          <PanelHead title="运行详情" />
          <div className="px-[14px] pb-3">
            <KV rows={[
              ['应用', appLink ? <Link to={appLink} className="hover:underline">{appName}</Link> : appName],
              ['状态', status.label],
              ['进度', <span key="p" className="mono text-[13px]">{single ? `${stepRows.filter((r) => r.st === 'done').length} / ${stepRows.length}` : `${finished} / ${run.total}`}</span>],
              ['结算', joinOnly ? '后台拼接免费' : run.credits && (run.credits.reserved > 0 || run.credits.charged > 0)
                ? <span key="c">已结算 <span className="mono text-[13px]">{formatCredits(run.credits.charged)}</span> 积分{run.credits.held > 0 ? ` · 预留中 ${formatCredits(run.credits.held)}` : run.credits.refunded > 0 ? ` · 已退回 ${formatCredits(run.credits.refunded)}` : ''}</span>
                : '按实际调用结算'],
              ['费用', joinOnly ? formatCost(0) : <span key="f" className="mono text-[13px]">{formatCost(run.cost_usd)} / 预计 {formatCost(run.estimate_usd)} · 上限 {formatCost(run.max_cost_usd)}</span>],
              ...(approved ? [['已通过', `${approved} 项`] as [string, string]] : []),
              ...(webhook ? [['回调', webhook] as [string, string]] : []),
            ]} />
            <HistoryList>
              {stepRows.map((r) => (
                <HistoryRow key={r.key} icon={stateIcon(r.st)} label={r.label} meta={r.meta}
                  onClick={single ? undefined : () => { const it = run.items.find((x) => String(x.index) === r.key); const c = it && cells[run.items.indexOf(it)].find((x) => x.value); if (it && c) setSel({ item: it.index, key: c.key }) }}
                  end={<span className={cn(r.st === 'failed' && 'text-hot', r.st === 'running' && 'text-mark')}>{STEP_STATE_LABEL[r.st]}</span>} />
              ))}
            </HistoryList>
          </div>
        </CoverPanel>
          {finished > 0 && run.status !== 'running' && run.status !== 'queued' && <NextApps run={run} />}
        </PanelStack>
      </AppGrid>

      {params.has('quick') && <RestoreRun app="quick-edit">{edit => {
        const image = edit?.items[0]?.inputs?.image?.[0]
        const index = edit?.meta?.source_item
        if (!edit || edit.meta?.source_run !== run.id || !Number.isInteger(index) || !image?.url ||
            image.kind !== 'image' || typeof edit.meta.instruction !== 'string') {
          return <RestoreError id={params.get('quick')!} />
        }
        return <QuickEditDialog run={run} index={index} value={image} initialText={edit.meta.instruction} open
          onOpenChange={open => { if (!open) navigate('/apps/runs/' + run.id, { replace: true }) }}
          onCreated={() => void reloadEdits()} />
      }}</RestoreRun>}
      {selItem && selValue && (
        <QuickEditDialog run={run} index={selItem.index} value={selValue} open={quick} onOpenChange={setQuick} onCreated={() => void reloadEdits()} />
      )}

      <Dialog open={!!preview} onOpenChange={(o) => !o && setPreview(null)}>
        <DialogContent className="max-w-[min(92vw,1100px)] p-4">
          <DialogTitle className="pr-8 text-[15px]">{preview?.before ? '原图 / 结果对比（拖动分界线）' : '预览'}</DialogTitle>
          <DialogDescription className="sr-only">{preview?.video ? '播放视频' : '预览大图'}</DialogDescription>
          {preview?.video ? (
            <video controls playsInline src={preview.after} className="max-h-[78vh] w-full bg-black"
              onLoadedMetadata={(e) => {
                const player = e.currentTarget
                if (playing.current?.src === player.src && !playing.current.ended) {
                  player.currentTime = playing.current.currentTime
                  player.muted = playing.current.muted
                }
                void player.play().catch(() => {})
              }} />
          ) : preview && (preview.before
            ? <CompareSlider before={preview.before} after={preview.after} className="h-[78vh]" />
            : <img src={imageSrc(preview.after, 1280)} alt="" className="max-h-[78vh] w-full object-contain" />)}
          {preview && !preview.video && (
            <a href={preview.after} target="_blank" rel="noreferrer" className="justify-self-end text-xs hover:underline">访问原图</a>
          )}
        </DialogContent>
      </Dialog>

      {edit && (() => {
        const it = run.items.find((x) => x.index === edit.item)
        return it ? (
          <EditStepDialog run={run} item={it} nodeRef={edit.ref} onClose={() => setEdit(null)}
            onRun={(text) => {
              const n = run.nodes.find((x) => x.ref === edit.ref)!
              const { key } = editablePrompt(n, it)
              const ref = edit.ref
              setEdit(null)
              void act(() => rerunFlowItem(run.id, it.index, { from: ref, overrides: { [ref]: { [key]: text } } }), '已按新提示词重跑')
            }} />
        ) : null
      })()}
    </CoverWrap>
  )
}

function ItemSettings({ run, item, onPreview }: { run: FlowRun; item: FlowItem; onPreview: (url: string) => void }) {
  const source = itemSource(run, item)
  const pictures = Object.values(item.inputs ?? {}).flat().filter((v) => v?.kind === 'image' && v.url && v !== source)
  const fields = run.nodes.flatMap((node) => {
    const patch = item.overrides?.[node.ref]
    const spec = OP_BY_TOOL[node.tool]
    if (!patch || !spec) return []
    return spec.params.flatMap((param) => {
      const value = patch[param.key]
      if (value == null || typeof value === 'object') return []
      const label = param.label.split('（')[0]
      const option = param.type === 'select' || param.type === 'segment' ? param.options.find((o) => String(o.value) === String(value)) : undefined
      return [{ label: `${node.name || spec.title} · ${label}`, value: /(^|_)model$/.test(param.key) ? publicModelText(String(value)) : option?.label || (typeof value === 'boolean' ? (value ? '开' : '关') : String(value) || '已清空') }]
    })
  })
  if (!fields.length && !pictures.length) return null
  return (
    <div className="min-w-0 space-y-3 px-1.5 py-1 text-xs">
      {pictures.length > 0 && (
        <div>
          <p className="mb-1.5 text-mute">参考图 · {pictures.length} 张</p>
          <div className="flex flex-wrap gap-2">
            {pictures.map((v, index) => (
              <button key={index} onClick={() => onPreview(v.url!)} type="button" className="max-w-full text-left" title={v.label}>
                <img src={imageSrc(v.url, 128)} alt={`查看参考图 ${index + 1}`} className="size-14 rounded-md border border-line object-cover" />
                {v.label && <span className="mt-1 block max-w-24 truncate text-[11px] text-mute">{v.label}</span>}
              </button>
            ))}
          </div>
        </div>
      )}
      {!!fields.length && (
        <dl className="space-y-2.5 border-t border-line pt-2.5">
          {fields.map((field, index) => (
            <div key={index}>
              <dt className="text-mute">{field.label}</dt>
              <dd className="mt-0.5 max-h-28 overflow-auto whitespace-pre-wrap font-[550] [overflow-wrap:anywhere]">{field.value}</dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  )
}

const c0 = (cells: Cell[]) => cells.find((c) => c.value)?.value

function EditStepDialog({ run, item, nodeRef, onClose, onRun }: { run: FlowRun; item: FlowItem; nodeRef: string; onClose: () => void; onRun: (text: string) => void }) {
  const n = run.nodes.find((x) => x.ref === nodeRef)
  const sent = item.steps?.findLast((s) => s.ref === nodeRef)
  const prompt = n && editablePrompt(n, item)
  const [text, setText] = useState(prompt?.text ?? '')
  const previous = prompt && sent?.args?.[prompt.key]
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-[720px]">
        <DialogTitle className="pr-8">改「{n?.name || nodeRef}」的提示词</DialogTitle>
        <DialogDescription>只重跑这一步和它的下游。{'{1} {2}'} 是连进来的文本（例如模特身份描述），保留它们的位置。</DialogDescription>
        <textarea value={text} onChange={(e) => setText(e.target.value)} rows={9} className={cn(textareaCls, 'mono text-xs')} />
        {typeof previous === 'string' && previous && <details className="text-xs text-mute"><summary className="cursor-pointer">上一次实际发送</summary><div className="mono mt-2 max-h-40 overflow-auto whitespace-pre-wrap rounded-md border border-field-line bg-recess p-2.5">{previous}</div></details>}
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose}>取消</Button>
          <Button disabled={!text.trim()} onClick={() => onRun(text)}><RotateCcw />重跑这一步</Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}

/**
 * Export one row per item with source name, status, review, full output URL, quality score and credits.
 * Include original row numbers for spreadsheet batches.
 */
function downloadResultCsv(run: FlowRun) {
  const abs = (u?: string) => (!u ? '' : /^https?:/.test(u) ? u : `${window.location.origin}${u}`)
  const rowsOf = (run.meta as any)?.batch?.rows as number[] | undefined
  const head = ['序号', ...(rowsOf ? ['表格行'] : []), '原图', '状态', '审核', '成品链接', '身份', '商品', '真实感', '积分', '失败原因']
  const ST: Record<string, string> = { done: '完成', needs_review: '待审核', failed: '失败', queued: '排队', running: '运行中', cancelled: '已取消' }
  const RV: Record<string, string> = { approved: '通过', rejected: '驳回', pending: '' }
  const lines = run.items.map((it) => {
    const src = itemSource(run, it)
    const qa = (it.qa ?? {}) as Record<string, any>
    return [String(it.index + 1), ...(rowsOf ? [String(itemRow(run, it) ?? '')] : []), src?.label || src?.url?.split('/').pop() || '', ST[it.status] ?? it.status, RV[it.review_status] ?? '',
      (it.final ?? []).map((v) => abs(v.url)).filter(Boolean).join(' '), qa.identity ?? '', qa.product ?? '', qa.realism ?? '', String(costCredits(it.cost_usd)), it.error ? cleanError(it.error) : '']
  })
  const esc = (x: any) => { const v = String(x ?? ''); return /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v }
  const csv = '﻿' + [head, ...lines].map((r) => r.map(esc).join(',')).join('\n')
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }))
  a.download = `${run.title.replace(/[\\/:*?"<>|]/g, '_')}-结果.csv`
  a.click()
  window.setTimeout(() => URL.revokeObjectURL(a.href), 10000)
}
