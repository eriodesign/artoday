import '@/styles/marketForm.css'
import { PersonalRunCopy } from '@/components/work/PersonalRunCopy'
import { activeSteps } from '@/lib/flowItem'
import { marketPath, marketRunPath } from '@/lib/marketEditor'
import { ResultImage } from './ResultImage'
import { imageRatio, marketFrames, type MarketFrame } from '@/lib/marketFrames'
import { DetailStrategy, DetailProgress } from './DetailStrategy'
import { DetailStitch } from './DetailStitch'
import { detailPanels } from '@/lib/marketStitch'
import { ExportArtwork } from './ExportArtwork'
import { openItemInCanvas } from '@/lib/runToBoard'
import { ShotChecks } from './VisionAction'
import { Fragment, useState } from 'react'
import { lookCount, lookPosition, lookStyles, type Look } from '@/lib/lookbook'
import { useQuery } from '@tanstack/react-query'
import { Link, useNavigate } from 'react-router-dom'
import { ArrowUpRight, CircleAlert, Coins, RotateCcw, CopyPlus, History, Download, Loader2, PencilLine, Square, TriangleAlert, Zap } from 'lucide-react'
import { cancelFlowRun, downloadFlowRun, getFlowRun, resumeFlowRun, type FlowRun, type FlowRunSummary } from '@/api/flows'
import { NextApps, startPanoramaStory } from '@/components/flows/RunNext'
import { canRemakeFrame, frameValue, hasPreviewSteps, outfitResults, proofPath } from '@/lib/marketSession'
import { RunStatusBadge } from '@/components/flows/RunParts'
import { imageSizeLabel } from '@/lib/modelCaps'
import { autoSizeError, cleanError, contentRejected } from '@/lib/brand'
import { formatCost } from '@/lib/models'
import { imageSrc } from '@/lib/imageUrl'
import { toast } from '@/lib/toast'
import { useAuthStore } from '@/stores/auth'
import { useT } from '@/stores/locale'
import { recordTime, workspaceRequest } from '@/stores/workspacePrefs'
import { formatCredits } from '@/components/CreditsButton'

export function PreviewNotice({ run, reuse = false }: { run: FlowRun; reuse?: boolean }) {
  const id = run.meta?.workflow
  const output = run.items.find((item) => item.final?.length)?.final?.[0]
  const dimensions = output?.width && output.height ? output.width + ' × ' + output.height : ''
  return <section role="status" className="mk-issue">
    <TriangleAlert size={22} />
    <div>
      <strong>模拟预览{dimensions && ' · ' + dimensions + ' 像素'}</strong>
      <p>{run.app_id === 'market:product_retouch'
        ? '这次任务使用了演示滤镜，未调用精修模型。图像尺寸和细节不代表实际精修效果。'
        : '这次运行包含演示步骤，预览图不代表真实模型的处理结果。'}</p>
      <p>管理员启用平台密钥后，可复用原始素材和参数重新生成。</p>
    </div>
    {reuse && id && run.meta?.input?.assetRoles && run.app_id === 'market:' + id &&
      <Link className="mk-secondary" to={marketPath(id, run.meta.input) + '?reuse=' + encodeURIComponent(run.id)}>复用原图和参数</Link>}
  </section>
}

function RunCost({ run }: { run: FlowRun }) {
  const credits = run.credits
  if (!credits) return <span><Zap size={13} />{formatCost(run.cost_usd)}</span>
  return <>
    {(!credits.refunded || credits.charged > 0) && <span><Zap size={13} />{formatCredits(credits.charged)} 积分</span>}
    {!!credits.refunded && <span className="mk-refund"><Coins size={14} />已退回 {formatCredits(credits.refunded)} 积分</span>}
  </>
}

export function RunProblem({ run, embedded = false }: { run: FlowRun; embedded?: boolean }) {
  const failed = run.items.find((item) => item.error || item.status === 'failed')
  const step = failed?.steps?.find((s) => s.status === 'failed')
  const message = step?.error || failed?.error || run.error
  const rejected = [message, failed?.error, run.error].some(contentRejected)
  const automatic = !rejected && autoSizeError(message)
  const source = failed?.inputs?.primary_1?.[0]?.url
  const workflow = run.meta?.workflow
  const detail = rejected ? '模型未说明是原图还是提示词触发了审核。请检查素材和描述，修改后再提交。'
    : automatic ? '重试时会保留画幅比例，由模型决定输出尺寸。'
    : cleanError(message) || '请查看任务步骤，检查输入后再试。'
  return <section role="alert" className="mk-problem">
    {source && <img src={imageSrc(source, 128)} alt="原图" />}
    <div className="mk-problem-copy">
      <strong><CircleAlert size={16} aria-hidden="true" />
        {rejected ? '内容审核未通过' : automatic ? cleanError(message) : step?.name || '生成失败'}
        {(automatic || rejected) && run.graph?.nodes?.length > 1 && step?.name && <small>{step.name}</small>}
      </strong>
      <p>{detail}</p>
      {!embedded && <div className="mk-result-meta"><RunCost run={run} /></div>}
    </div>
    {!embedded && workflow && run.meta?.input?.assetRoles && run.app_id === 'market:' + workflow &&
      <Link className="mk-secondary" to={marketPath(workflow, run.meta.input) + '?reuse=' + encodeURIComponent(run.id)}>
        <PencilLine size={15} />带回表单修改
      </Link>}
  </section>
}

function OutfitGrid({ run, looks, active, frames }: { run: FlowRun; frames: MarketFrame[]; looks: ReturnType<typeof outfitResults>; active: boolean }) {
  const [references, setReferences] = useState(false)
  return <section className="mk-looks">
    <div className="mk-row">
      <div className="mk-inline">
        <strong>试穿对照 · {looks.filter(look => look.image).length} / {looks.length} 套</strong>
        {looks.length > 1 && <Link className="mk-prompt-link" to={'/apps/edit/outfit-compare?reuse=' + run.id}>复用整组</Link>}
      </div>
      <div className="mk-look-switch" role="group" aria-label="对照内容">
        <button type="button" aria-pressed={!references} onClick={() => setReferences(false)}>上身效果</button>
        <button type="button" aria-pressed={references} onClick={() => setReferences(true)}>服装参考</button>
      </div>
    </div>
    <div className="mk-output-grid" data-count={looks.length}>{looks.map(({ image, source, failed }, i) => {
      const value = references ? source : image
      const title = '第 ' + (i + 1) + ' 套'
      const state = failed ? '生成失败' : active ? '生成中' : '未生成'
      const label = source.label?.replace(/\.\w+$/, '').replace(/^(写实服装|动漫服装)-[^-]+-/, '')
      return <div key={i} className="mk-look-item">
        {value || (active && !failed)
          ? <ResultImage value={value} title={title + (references ? ' · 服装参考' : ' · 上身效果')} frame={frames[i]} large={looks.length === 1} />
          : <div className="mk-look-missing" role="status">{title} · {state}</div>}
        <div className="mk-row mk-look-caption">
          <img src={imageSrc(source.url, 128, source.remote_url)} alt="" />
          <small title={source.label}>{label || '服装 ' + (i + 1)}</small>
          {!active && <Link className="mk-secondary" aria-label={(image ? '只重做' : '单独生成') + title}
            to={'/apps/edit/outfit-compare?' + new URLSearchParams({ reuse: run.id, outfit: String(i + 1) })}>
            <PencilLine size={13} />{image ? '只重做这套' : '单独生成'}
          </Link>}
        </div>
      </div>
    })}</div>
  </section>
}

export function MarketHistory({ runs }: { runs: FlowRunSummary[] }) {
  const [failed, setFailed] = useState(false)
  const issues = runs.filter(run => run.failed_count || run.status === 'failed' || run.status === 'interrupted')
  const list = failed && issues.length ? issues : runs
  return <>
    {!!issues.length && <div className="mk-look-switch" role="group" aria-label="任务筛选">
      <button type="button" aria-pressed={!failed} onClick={() => setFailed(false)}>全部 {runs.length}</button>
      <button type="button" aria-pressed={failed} onClick={() => setFailed(true)}>未完成 {issues.length}</button>
    </div>}
    {list.map((run, i) => {
      const time = recordTime(run.created_at)
      const day = time.slice(0, 10)
      const path = marketRunPath(run)
      const target = run.work_id ? '/apps/runs/' + run.id : path + '?run=' + encodeURIComponent(run.id)
      return <div key={run.id}>
        {(!i || day !== recordTime(list[i - 1].created_at).slice(0, 10)) && <h3>{day}</h3>}
        <article>
          <Link className="mk-record" to={target}>
            {run.preview?.[0] ? <img src={imageSrc(run.preview[0], 128)} alt="" /> : <History size={17} />}
            <b>{run.title || '查看流程'}</b>
            <time>{time.slice(11, 16)}</time>
            <span>{run.credits ? formatCredits(run.credits.charged) + ' 积分' : formatCost(run.cost_usd)}</span>
            <RunStatusBadge status={run.status} />
          </Link>
          {run.work_id ? <Link className="mk-inline" to={'/works/' + run.work_id}>工作详情</Link> : proofPath(run) ? <Link className="mk-inline" to={proofPath(run)}>继续确认首图</Link> : run.meta?.stage === 'image' &&
            <Link className="mk-inline" to={path + '?reuse=' + encodeURIComponent(run.id)}><CopyPlus size={14} />复用参数</Link>}
        </article>
      </div>
    })}
  </>
}

function PreparingResult({ title, frames }: { title: string; frames: MarketFrame[] }) {
  return <div className="mk-output">
    <div className="mk-result-bar"><h2>{title}</h2><span role="status">正在读取任务…</span></div>
    <div className="mk-output-grid" data-count={frames.length}>
      {frames.map((frame, i) => <ResultImage key={i} frame={frame} title={'第 ' + (i + 1) + ' 张'} pending="正在准备预览" />)}
    </div>
  </div>
}

export function useMarketOutput(workflow: string, id: string | null, original?: FlowRun) {
  const user = useAuthStore((s) => s.user?.id)
  const space = workspaceRequest()?.headers['X-Workspace-ID']
  return useQuery({
    enabled: !!id,
    queryKey: ['market-output', user, space, workflow, id],
    initialData: original?.id === id ? original : undefined,
    staleTime: original?.id === id ? 1500 : 0,
    queryFn: async ({ signal }) => {
      const result = await getFlowRun(id!, signal)
      if (result.app_id !== 'market:' + workflow) throw new Error('任务不属于当前应用')
      return result
    },
    retry: 1,
    refetchInterval: ({ state }) => ['running', 'queued'].includes(state.data?.status || '') ? 2200 : state.data?.work_id ? 240000 : false,
  })
}

export function MarketRun({ query, title, initialFrames, edit, canvas }: {
  query: ReturnType<typeof useMarketOutput>; title: string; initialFrames: MarketFrame[]; edit?: () => void; canvas: boolean
}) {
  const navigate = useNavigate()
  const [busy, setBusy] = useState(false)
  const t = useT()
  const { data: run, isError, refetch } = query
  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true)
    try { await fn() } catch (err: any) { toast.error(cleanError(err?.message) || '操作未完成，请重试') } finally { setBusy(false) }
  }
  if (!run && isError) return <button type="button" className="mk-secondary" onClick={() => refetch()}>无法读取任务，点击重试</button>
  if (!run && canvas) return <div className="mk-flow-bar" role="status">正在读取任务…</div>
  if (!run) return <PreparingResult title={title} frames={initialFrames} />
  const id = run.id
  const preview = hasPreviewSteps(run)
  const active = run.status === 'running' || run.status === 'queued'
  const resumable = ['interrupted', 'cancelled', 'budget', 'failed'].includes(run.status)
  const live = run.items.flatMap(activeSteps)
  const outputs = run.items.flatMap((item) => (item.final || []).filter((v) => v.kind === 'image' && v.url))
  const frames = run.graph?.nodes?.length || run.meta?.input
    ? marketFrames(run.graph, run.items[0]?.inputs ?? {}, run.meta?.input)
    : [...initialFrames]
  const looks = outfitResults(run)
  const panels = active ? [] : detailPanels(run)
  const formats = run.meta?.workflow === 'promo_banner' && run.meta?.input?.multiPlacement && run.graph?.nodes?.length
    ? run.graph.nodes : []
  const wig = run.meta?.workflow === 'wig_tryon'
  const groups: Look[] = (wig && run.meta?.input?.seriesMode || run.meta?.workflow === 'outfit_series') &&
    lookCount(run.meta!.input) === frames.length ? run.meta!.input.looks : []
  const proof = run.meta?.phase === 'rest' && !(wig && run.meta.remake) ? run.items[0]?.inputs.anchor_1?.[0] : undefined
  if (proof?.url) {
    outputs.unshift(proof)
    frames.unshift({ ratio: imageRatio(proof) ?? 1 })
  }
  const seriesCover = wig && proof?.url && !active && run.status === 'done' && run.items[0]?.review_status !== 'rejected' ? proof.url : undefined
  const remake = canRemakeFrame(run)
  const ordered = run.items.length === 1 && frames.length > 0 && run.meta?.stage === 'image' &&
    frames.every((frame, index) => frame.ref || (index === 0 && proof?.url))
  const count = ordered ? frames.length : active ? Math.max(frames.length, outputs.length) : outputs.length
  // Stitching produces a free composite, separate from the requested screens.
  const stitched = ordered && frames.some(frame => frame.ref === 'long')
  const long = stitched ? frameValue(run, 'long') : undefined
  const screens = stitched ? frames.filter(frame => frame.ref !== 'long') : frames
  const amount = stitched && long?.url ? t(screens.length + ' 屏 + 长图') : (stitched ? screens.length : count) + ' 张'
  const ratio = screens[0]?.label
  const problem = run.status === 'failed' || !!run.failed_count
  const size = run.meta?.input?.resolution || run.graph?.nodes?.[0]?.args?.resolution
  const format = [ratio && screens.every(f => f.label === ratio) ? ratio : '', run.meta?.workflow === 'panorama' ? '长边 1920 px' : run.meta?.workflow === 'tone_curve' ? '原尺寸' : imageSizeLabel(size), count && amount].filter(Boolean)
  const frameProgress = (i: number) => ordered ? live.find(p => p.ref === frames[i]?.ref) : undefined
  const visibleImage = (i: number) => {
    if (frameProgress(i)) return
    return ordered && frames[i]?.ref ? frameValue(run, frames[i].ref!) : outputs[i]
  }
  const pending = run.status === 'queued' ? (run.queue_position ? `排队第 ${run.queue_position} 位` : '正在排队') : '正在生成'
  const complete = run.items.reduce((count, item) => count + new Set(item.steps?.filter(s => s.status === 'done').map(s => s.ref)).size, 0)
  const total = (run.graph?.nodes?.length || run.nodes.length) * run.items.length
  return <div className={canvas ? 'mk-output mk-flow-bar' : 'mk-output'}>
    <div className="mk-result-bar" data-problem={problem || undefined}>
      <div className="mk-result-title">
        <div className="mk-inline">
          <h2>{run.title || title}</h2>
          {preview && !active ? <strong>模拟预览</strong> : <RunStatusBadge status={run.status} />}
        </div>
        <div className="mk-result-meta">
          {format.length > 0 && <span>{format.join(' · ')}</span>}
          {run.own_run === false ? null : problem ? <RunCost run={run} /> : <span><Zap size={13} />{run.credits?.charged != null ? formatCredits(run.credits.charged) + ' 积分' : formatCost(run.cost_usd)}</span>}
        </div>
      </div>
      <div className="mk-inline">
        <Link to={'/apps/runs/' + id} className="mk-details-link">{run.status === 'awaiting_confirmation' ? '确认文案' : '任务详情'}<ArrowUpRight size={15} /></Link>
        <PersonalRunCopy key={run.id} run={run} />
        {!run.work_id && proofPath(run) && <Link className="mk-primary" to={proofPath(run)}>继续确认首图</Link>}
        {edit && <button type="button" className="mk-secondary" onClick={edit}>{problem ? <><PencilLine size={14} />修改输入</> : '返回输入'}</button>}
        {resumable && !active && (!run.work_id || run.own_run && !run.done_count) && <button type="button" className={problem ? 'mk-primary' : 'mk-secondary'} disabled={busy}
          onClick={() => act(async () => { await resumeFlowRun(id); await refetch() })}>
          {problem ? <>{busy ? <Loader2 size={14} className="motion-safe:animate-spin" /> : <RotateCcw size={14} />}重试</> : '继续运行'}</button>}
        {!run.work_id && !active && outputs.length > 0 && <button type="button" className="mk-secondary" disabled={busy}
          onClick={() => act(async () => navigate(await openItemInCanvas(run, run.items[0])))}>{run.meta?.input?.layerCopy ? '新建画布编辑文字' : '在无限画布继续'}</button>}
        {active && run.own_run !== false && <button type="button" className="mk-secondary" disabled={busy} onClick={() => act(async () => { await cancelFlowRun(id); await refetch() })}><Square size={12} />停止</button>}
        {canvas && !preview && run.app_id === 'market:panorama' && run.status === 'done' && outputs.length > 0 &&
          run.items[0]?.review_status !== 'rejected' && <button type="button" className="mk-primary"
            onClick={() => startPanoramaStory(run, navigate)}>用机位做分镜</button>}
        {panels.length >= 2 && <DetailStitch key={run.id + panels.map(p => p.image.url).join('|')} panels={panels}
          boardEnabled={run.meta?.workflow === 'product_detail' && panels.length >= 3} original={long} />}
        <DetailStrategy key={run.id} run={run} />
        {!run.work_id && !active && outputs.length > 0 && <ExportArtwork images={outputs} />}
        {outputs.length > 0 && <button type="button" className="mk-download" disabled={busy} onClick={() => act(() => downloadFlowRun(id, false, seriesCover))}><Download size={15} />{seriesCover ? '下载整组原图' : proof ? '下载本次新增图片' : '打包下载'}</button>}
      </div>
    </div>
    {isError && <button type="button" className="mk-secondary" onClick={() => refetch()}>进度刷新失败，点击重试</button>}
    {preview && <PreviewNotice run={run} reuse />}
    {problem && <RunProblem run={run} embedded />}
    {!canvas && (looks.length > 0 ? <OutfitGrid key={run.id} {...{ run, looks, active, frames }} /> : count > 0 &&
      <div className="mk-output-grid" data-count={count}>
        {Array.from({ length: count }, (_, i) => {
          const row = groups.length ? lookPosition(groups, i) : null
          return <Fragment key={i}>
            {row && !row.j && <div className="lb-result">
              <strong data-i18n-skip>{String(row.group + 1).padStart(2, '0')}　{row.look.name || t(lookStyles[row.look.style]?.[0] || '自定义')}</strong>
              <span>{t(row.look.shots.length + ' 张')}</span>
              {remake && !run.work_id && groups.length > 1 && <Link className="mk-secondary"
                to={marketPath(run.meta!.workflow, run.meta?.input) + '?' + new URLSearchParams({ reuse: id, look: String(row.group + 1) })}>
                <RotateCcw size={14}/>{t('只重做这套')}
              </Link>}
            </div>}
            {!active && !visibleImage(i)?.url ? <div className="mk-look-missing" key={i}>第 {i + 1} 张 · 未生成
            {remake && frames[i]?.ref && frames[i].ref !== 'long' && <Link className="mk-secondary" to={marketPath(run.meta!.workflow, run.meta?.input) + '?' + new URLSearchParams({ reuse: id, frame: frames[i].ref! })}>单独生成</Link>}
            {formats.length > 1 && run.meta?.input?.placements?.[i] && <Link className="mk-secondary" to={'/apps/t/promo_banner?' + new URLSearchParams({ reuse: id, placement: run.meta.input.placements[i] })}>单独生成</Link>}
          </div> : <ResultImage key={i} value={visibleImage(i)} progress={frameProgress(i)?.pct} frame={frames[i]} large={count === 1}
            title={wig || run.meta?.workflow === 'outfit_series' ? run.graph.nodes.find(node => node.ref === frames[i]?.ref)?.name || '棚拍定妆'
              : frames[i]?.ref === 'long' ? '拼接长图' : formats[i]?.name || '第 ' + (i + 1) + ' 张'} preview={preview} pending={ordered && run.items[0]?.active_steps && run.status === 'running' &&
              !frameProgress(i) ? '等待执行' : pending}>
            {remake && frames[i]?.ref && frames[i].ref !== 'long' && <Link className="mk-secondary" aria-label={'只重做第 ' + (i + 1) + ' 张'}
              to={marketPath(run.meta!.workflow, run.meta?.input) + '?' + new URLSearchParams({ reuse: id, frame: frames[i].ref! })}>
              <PencilLine size={14} />只重做这张
            </Link>}
            {formats.length > 1 && !active && run.meta?.input?.placements?.[i] && <Link className="mk-secondary"
              aria-label={'只重做这张 · ' + formats[i].name}
              to={'/apps/t/promo_banner?' + new URLSearchParams({ reuse: id, placement: run.meta.input.placements[i] })}>
              <PencilLine size={14} />只重做这张
            </Link>}
          </ResultImage>}
          </Fragment>
        })}
      </div>)}
    {active && <div className="mk-progress" role="status">
      <div className="mk-row">
        <span className="mk-inline"><Loader2 className="motion-safe:animate-spin" size={16} />{live.length > 1 ? live.length + ' 个节点并行执行' : <DetailProgress run={run} fallback={live[0]?.text || (run.status === 'queued' ? (run.queue_position ? `前面还有 ${run.queue_position - 1} 个任务排队` : '等待分配任务') : '生成进度')} />}</span>
        <small>完成 {Math.min(complete, total)} / {total} 步</small>
      </div>
      <progress aria-label="任务进度" value={Math.min(complete, total)} max={total || 1} />
      <p>离开页面后任务会继续运行</p>
    </div>}
    {!canvas && !preview && !active && run.graph?.nodes?.some(n => n.args?.market_screen) && <ShotChecks key={run.id} run={run} />}
    {!canvas && !preview && !active && outputs.length > 0 && <NextApps run={run} compact />}
    {!active && !outputs.length && run.status !== 'failed' && <p>{cleanError(run.error) || '请打开任务详情查看步骤。'}</p>}
  </div>
}
