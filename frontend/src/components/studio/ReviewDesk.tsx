import { FilmSelect } from './FilmSelect'
import '@/styles/review.css'
import { ChevronLeft, ChevronRight, Clapperboard, Clock3, Layers, Link2, LocateFixed, Video } from 'lucide-react'
import { imageSrc } from '@/lib/imageUrl'
import { restoreShotRun, shotDuration, shotState, shotVersion, switchShotRun } from '@/lib/shotReview'
import { FrameReview, ReviewLinks, useReviewLinks } from './FrameReview'
import { useEffect, useRef, useState } from 'react'
import http from '@/lib/http'
import { useQuery, useQueries } from '@tanstack/react-query'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { createFlowRun, estimateFlowRun, getFlowRun, type CreateFlowRun, type FlowEstimate } from '@/api/flows'
import { useBoardStore } from '@/stores/board'
import { useStudioStore } from '@/stores/studio'
import type { FrameElement, ImageElement, StoryShot } from '@/types/board'
import { formatCost } from '@/lib/models'
import { concatVideos } from '@/lib/videoConcat'
import { loadVideoMeta, normalizeMediaUrl, uploadFile } from '@/lib/media'
import { toast } from '@/lib/toast'
import { focusOnBoard } from './shell/focus'

const board = useBoardStore.getState

function ClipReview({ clip, shot, save }: { clip: string; shot: StoryShot; save: (comments: StoryShot['comments']) => void }) {
  const player = useRef<HTMLVideoElement>(null)
  const [note, setNote] = useState('')
  const comments = shot.comments ?? []
  return <div className="grid min-w-0 gap-2">
    <video ref={player} controls preload="metadata" className="max-h-40 w-full rounded-md bg-black" src={normalizeMediaUrl(clip)} />
    <div className="flex min-w-0 flex-wrap gap-2">
      <input className={field + ' flex-1'} maxLength={500} placeholder="暂停在要批注的画面，输入意见" value={note} onChange={(e) => setNote(e.target.value)} />
      <Button size="xs" variant="outline" disabled={!note.trim()} onClick={() => {
        if (!shot.runId || shot.item == null || !player.current) return
        player.current.pause()
        save([...comments, { runId: shot.runId, item: shot.item, clip, text: note.trim(), seconds: player.current.currentTime }])
        setNote('')
      }}>标记时间点</Button>
    </div>
    {comments.map((c, i) => c.runId === shot.runId && c.item === shot.item && c.clip === clip
      ? <button className="break-all text-left" key={i} onClick={() => { if (player.current) player.current.currentTime = c.seconds }}>{c.seconds.toFixed(2)} 秒　{c.text}</button>
      : <span className="break-all text-mute" key={i}>旧版 · {c.seconds.toFixed(2)} 秒　{c.text}</span>)}
  </div>
}
const field = 'min-w-0 rounded-md border border-line bg-sheet px-2 py-1 text-xs'
type ShotImage = ImageElement & { meta: { shot: StoryShot } }

export function ReviewDesk() {
  const elements = useBoardStore((s) => s.elements)
  const pid = useBoardStore((s) => s.projectId)
  const [open, setOpen] = useState(false)
  const [section, setSection] = useState('frames')
  const [frameId, setFrameId] = useState<string>()
  const frames = elements.filter((el): el is FrameElement => el.kind === 'frame').sort((a,b) => (a.reviewOrder ?? Infinity) - (b.reviewOrder ?? Infinity))
  useEffect(() => {
    const locate = () => {
      const id = new URLSearchParams(location.hash.slice(1)).get('frame')
      if (id && board().get(id)?.kind === 'frame') focusOnBoard([id])
    }
    const timer = setTimeout(locate, 250)
    window.addEventListener('hashchange', locate)
    return () => { clearTimeout(timer); window.removeEventListener('hashchange', locate) }
  }, [pid, !!frames.length])
  const grants = useReviewLinks()
  if (!frames.length && !grants.data?.length) return null
  const move = (i: number, to: number) => {
    const order = [...frames]
    order.splice(to, 0, ...order.splice(i, 1))
    board().updateMany(Object.fromEntries(order.map((f, reviewOrder) => [f.id, { reviewOrder }])), { history: true })
  }
  const sections = [
    { key: 'frames', label: '画板', count: frames.length },
    { key: 'links', label: '只读链接', count: grants.data?.length ?? 0 },
  ].filter((item) => item.count)
  const active = sections.find((item) => item.key === section) ?? sections[0]
  const frame = frames.find((f) => f.id === frameId) ?? frames[0]
  const index = frames.indexOf(frame)
  const copyLocation = async () => {
    const url = new URL(location.href)
    url.hash = new URLSearchParams({ frame: frame.id }).toString()
    try { await navigator.clipboard.writeText(url.href); toast.success('已复制定位链接') }
    catch { toast.error('无法写入剪贴板') }
  }
  return <Dialog open={open} onOpenChange={setOpen}>
    <Button size="sm" variant="flat" aria-label="画板与批注" title="画板与批注" onClick={() => {
      const selected = board().selectedIds
      const target = frames.find((f) => selected.includes(f.id) || f.memberIds?.some((id) => selected.includes(id)))
      setFrameId(target?.id ?? frames[0]?.id)
      setSection(target ? 'frames' : sections[0].key)
      setOpen(true)
    }}><Layers size={15} /><span className="wide-canvas-label">画板与批注</span></Button>
    <DialogContent className="review-desk">
      <div className="rd-head">
        <div className="rd-row">
          <span className="rd-logo"><Layers size={18} /></span>
          <DialogTitle>画板与批注</DialogTitle>
        </div>
        <DialogDescription className="sr-only">选择画板查看快照与批注，管理分享链接。</DialogDescription>
        {sections.length > 1 && <div className="rd-switch">
          {sections.map((item) => <button key={item.key}
            aria-pressed={active.key === item.key} onClick={() => setSection(item.key)}>
            {item.label} {item.count}
          </button>)}
        </div>}
      </div>
      {active.key === 'links' && <div className="rd-scroll rd-share content-start">
        <h3 className="text-sm font-semibold">本项目的只读链接</h3>
        <ReviewLinks />
      </div>}
      {active.key === 'frames' && frame && <div className="rd-body">
        {frames.length > 1 && <div className="rd-picker" aria-label="画板顺序">
          {frames.map((f, i) => {
            const thumb = f.reviews?.at(-1)?.url
            return <button key={f.id} className="rd-row" aria-pressed={frame.id === f.id}
              onClick={() => setFrameId(f.id)} draggable
              onDragStart={(e) => e.dataTransfer.setData('application/x-creator-frame', f.id)}
              onDragOver={(e) => e.preventDefault()} onDrop={(e) => {
                e.preventDefault()
                const from = frames.findIndex((x) => x.id === e.dataTransfer.getData('application/x-creator-frame'))
                if (from >= 0 && from !== i) move(from, i)
              }}>
              {thumb && <img src={imageSrc(thumb, 128)} alt="" draggable={false} />}
              <span className="max-w-44 truncate">{i + 1}　{f.name || f.title || '画板'}</span>
            </button>
          })}
        </div>}
        <FrameReview key={frame.id} frame={frame} tools={<>
          <strong className="truncate" title={frame.name || frame.title}>{frame.name || frame.title || '画板'}</strong>
          {frames.length > 1 && <>
            <Button variant="icon" size="icon" aria-label="前移画板" title="前移画板" disabled={!index} onClick={() => move(index, index - 1)}><ChevronLeft /></Button>
            <Button variant="icon" size="icon" aria-label="后移画板" title="后移画板" disabled={index === frames.length - 1} onClick={() => move(index, index + 1)}><ChevronRight /></Button>
          </>}
          <Button variant="outline" onClick={() => { setOpen(false); focusOnBoard([frame.id]) }}><LocateFixed />定位画板</Button>
          <Button variant="outline" title="复制定位链接，沿用项目权限" onClick={copyLocation}><Link2 />复制定位链接</Button>
        </>} />
      </div>}
    </DialogContent>
  </Dialog>
}

export function ShotReview({ onWorking }: { onWorking: (working: boolean) => void }) {
  const shots = useBoardStore(s => s.elements).filter((el): el is ShotImage => el.kind === 'image' && !!el.meta?.shot)
  return <div className="rd-shots"><div className="rd-shot-list"><Shots shots={shots} onWorking={onWorking} /></div></div>
}

function Shots({ shots, onWorking }: { shots: ShotImage[]; onWorking: (working: boolean) => void }) {
  const capability = useQuery({ queryKey: ['video-join'], queryFn: () => http.get<any, { available: boolean }>('/video-join'), staleTime: 60000 })
  const background = capability.data?.available
  const joins = [...new Set(shots.flatMap((s) => s.meta.shot.joinRuns ?? []))]
  const [mode, setMode] = useState<'generate' | 'join'>('generate')
  const [joinIds, setJoinIds] = useState<string[]>([])
  const [busy, setBusy] = useState('')
  const summary = useRef<HTMLParagraphElement>(null)
  const [offer, setOffer] = useState<{ request: CreateFlowRun; estimate: FlowEstimate; ids: string[]; versions: string[] }>()
  useEffect(() => {
    if (offer) summary.current?.scrollIntoView({ block: 'start' })
  }, [offer])
  const model = useStudioStore((s) => s.prefs.videoModels[0])
  const ids = [...new Set(shots.map((s) => s.meta.shot.runId).filter((id): id is string => !!id))]
  const runs = useQueries({ queries: ids.map((id) => ({
    queryKey: ['shot-run', board().projectId, id], queryFn: () => getFlowRun(id),
    refetchInterval: (q: { state: { data?: { status: string } } }) => ['running','queued'].includes(q.state.data?.status ?? '') ? 4000 : false as const,
  })) })
  const rows = shots.map((image) => {
    const shot = image.meta.shot
    const run = runs[ids.indexOf(shot.runId ?? '')]
    const item = run?.data?.items.find((x) => x.index === shot.item)
    const state = shotState(image.url, shot, item)
    const pending = !!shot.runId && (run?.isError || !item || item.status === 'queued' || item.status === 'running')
    const allowed = !pending && (mode === 'join' ? state.reusable : !state.reusable && !!shot.motion.trim())
    return { image, shot, ...state, item, pending, allowed, error: run?.isError, reload: run?.refetch }
  })
  const selected = mode === 'join' ? joinIds : rows.filter((r) => r.confirmed).map((r) => r.image.id)
  const select = (ids: string[]) => {
    if (mode === 'join') return setJoinIds(ids)
    const changes = rows.flatMap(({ image, shot }) => {
      const confirmedKey = ids.includes(image.id) ? shotVersion(image.url, shot) : undefined
      if (confirmedKey === shot.confirmedKey) return []
      return [[image.id, { meta: { ...image.meta, shot: { ...shot, confirmedKey } } }]]
    })
    board().updateMany(Object.fromEntries(changes))
    board().saveSoon()
  }
  const active = rows.filter((r) => r.allowed && selected.includes(r.image.id))
  const ready = rows.filter((r) => r.reusable && !r.error).length
  const seconds = active.reduce((n, r) => n + shotDuration(r.shot), 0)
  const failed = rows.filter((r) => r.retryable && r.allowed)
  const eligible = rows.filter((r) => r.allowed)
  const toggleMode = (next: typeof mode) => {
    setOffer(undefined)
    setJoinIds([])
    setMode(next)
  }
  const patch = (image: ShotImage, changes: Partial<StoryShot>) => {
    board().updateElement(image.id, { meta: { ...image.meta, shot: { ...image.meta.shot, ...changes } } })
  }
  async function execute(join = false, server = false) {
    const { projectId: pid, session } = board()
    if (busy || !pid || !active.length) return
    if (join && (mode !== 'join' || active.length < 2)) return
    if (!join && (mode !== 'generate' || active.length > 12)) return
    onWorking(true)
    try {
      if (join && server) {
        if (!background || active.length > 12) return
        setBusy('正在提交后台拼接')
        const { id } = await createFlowRun({
          app_id: 'storyboard-join', project_id: pid, title: '分镜成片 · ' + active.length + ' 镜',
          graph: { version: 1, slots: [{ key: 'clips', kind: 'video', list: true }],
            nodes: [{ ref: 'join', tool: 'concat_video', args: {}, inputs: [{ arg: 'clips', from: 'slot:clips', multi: true }] }],
            outputs: { final: 'node:join' } },
          bindings: { clips: active.map((r) => ({ kind: 'video', url: r.clip! })) },
          meta: { frames: active.map((r) => r.image.id) },
        })
        if (session !== board().session) return
        select([])
        const first = board().get(active[0].image.id)
        if (first?.kind === 'image' && first.meta?.shot) {
          patch(first as ShotImage, { joinRuns: [id, ...(first.meta.shot.joinRuns ?? [])].slice(0, 5) })
          try { await board().save() }
          catch { toast.error('已提交成片任务，画布保存失败。请在任务中心查看。'); return }
        }
        toast.success('已提交后台拼接，可关闭页面')
        return
      }
      if (join) {
        setBusy('正在本地拼接，请保持此页打开')
        const video = await concatVideos(active.map((r) => normalizeMediaUrl(r.clip!)))
        const asset = await uploadFile(video.blob, pid, '分镜成片.' + video.ext)
        if (session !== board().session) return
        const id = board().newId()
        const { x, y } = board().viewCenter
        board().addElements([{ kind: 'video', id, label: '分镜成片', x, y, w: 480, h: 480 * video.h / video.w, url: normalizeMediaUrl(asset.url), createdAt: Date.now() }])
        toast.success('已将成片放到画布')
        return
      }
      if (offer) {
        if (offer.request.graph.nodes[0].args?.model !== model || offer.ids.length !== active.length || active.some(({ image, shot }, i) =>
          image.id !== offer.ids[i] || shotVersion(image.url, shot) !== offer.versions[i])) {
          setOffer(undefined)
          toast.error('镜头已变化，请重新核价')
          return
        }
        setBusy('正在提交')
        const { id } = await createFlowRun(offer.request)
        if (session !== board().session) return
        offer.ids.forEach((key, item) => {
          const current = board().get(key)
          if (current?.kind !== 'image' || !current.meta?.shot) return
          patch(current as ShotImage, switchShotRun(current.meta.shot, { runId: id, item, versionKey: offer.versions[item] }))
        })
        setOffer(undefined)
        try {
          await board().save()
          toast.success('已提交所选镜头，进度可在任务中心查看')
        } catch { toast.error('任务已提交，画布保存失败。请从任务中心查看，不要重复提交。') }
        return
      }
      setBusy('正在核价')
      const request: CreateFlowRun = {
        app_id: 'storyboard-clips', project_id: pid, title: '分镜短片 · ' + active.length + ' 镜',
        graph: { version: 1, slots: [{ key: 'frame', kind: 'image', list: true }], fanout: ['frame'],
          nodes: [{ ref: 'clip', tool: 'generate_video', args: { model, resolution: '720p', generate_audio: true },
            inputs: [{ arg: 'first_frame', from: 'slot:frame' }] }], outputs: { final: 'node:clip' } },
        bindings: { frame: active.map(({ image }) => ({ kind: 'image', url: image.url, label: image.label })) },
        item_overrides: active.map(({ shot }) => ({ clip: { prompt: shot.motion.trim(), duration: shotDuration(shot) } })),
        meta: { frames: active.map(({ image }) => image.id) },
      }
      const { estimate } = await estimateFlowRun(request)
      if (session !== board().session) return
      if (estimate.items !== active.length) throw new Error('报价镜头数不一致，请重新核价')
      setOffer({ request: { ...request, max_cost_usd: estimate.max_cost_usd }, estimate, ids: active.map((r) => r.image.id), versions: active.map((r) => shotVersion(r.image.url, r.shot)) })
    } catch (err: any) {
      toast.error(err?.response?.data?.message || err?.message || '操作失败')
    } finally { setBusy(''); onWorking(false) }
  }
  const edit = (image: ShotImage, changes: Partial<StoryShot>) => {
    const shot = image.meta.shot
    patch(image, {
      ...changes, confirmedKey: undefined,
      versionKey: shot.versionKey ?? (shot.runId ? shotVersion(image.url, shot) : undefined),
    })
    board().saveSoon()
  }
  return <>
    <fieldset disabled={!!busy || !!offer} className="grid min-w-0 gap-3">
      {offer ? <p ref={summary} className="text-sm font-semibold">本次生成 {offer.ids.length} 镜 · 其余 {rows.length - offer.ids.length} 镜保持不变</p> : <>
        <div className="flex flex-wrap items-center gap-3">
          <div className="rd-switch">
            <button aria-pressed={mode === 'generate'} onClick={() => toggleMode('generate')}><Video />待生成 {rows.filter((r) => !r.pending && !r.reusable).length}</button>
            <button aria-pressed={mode === 'join'} onClick={() => toggleMode('join')}><Clapperboard />拼接成片 {ready}</button>
          </div>
          <button className="ml-auto text-xs font-semibold" onClick={() => select(eligible.slice(0, mode === 'generate' ? 12 : undefined).map((r) => r.image.id))}>{mode === 'generate' ? '确认待生成镜头（最多 12 镜）' : '全选可拼接片段'}</button>
          {mode === 'generate' && failed.length > 0 && <button className="text-xs underline" onClick={() => select(failed.slice(0, 12).map((r) => r.image.id))}>只选失败或取消 · {failed.length}</button>}
          <button className="text-xs text-mute" onClick={() => select([])}>清空</button>
        </div>
        <p className="text-xs text-mute">可用片段 {ready} / {rows.length}　{mode === 'generate' ? '勾选确认静帧，随画布保存。修改运镜或时长后需重新确认。' + (model || '默认视频模型') + ' · 720p' : background ? '按下方顺序拼接。后台支持 2–12 镜，每镜最多 60 秒，总计最多 3 分钟。选择本地拼接时请保持页面打开。' : '仅本地拼接可用。按下方顺序拼接，请保持页面打开。'}</p>
      </>}
      {offer && <p className="text-xs text-mute">{model || '默认视频模型'} · 720p · 含声音。确认后提交到任务中心，已有片段可在历史任务中查看。</p>}
      {mode === 'join' && joins.map((id) => <JoinResult key={id} id={id} />)}
      {rows.map(({ image, shot, clip, item, pending, stale, rejected, allowed, error, reload }, index) => {
        if (offer && !offer.ids.includes(image.id)) return null
        const name = shot.title || image.label || '镜头 ' + (index + 1)
        const checked = allowed && selected.includes(image.id)
        const price = offer?.estimate.item_usd?.[offer.ids.indexOf(image.id)]
        const label = item && ({ failed: '失败', queued: '排队', running: '生成中', done: '已完成', cancelled: '已取消', needs_review: '待审' })[item.status]
        return <div key={image.id} className={'rd-shot grid min-w-0 gap-3 rounded-lg border p-3 text-xs ' + (checked ? 'border-mark bg-panel' : 'border-line')}>
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <label className="flex min-w-0 basis-28 grow cursor-pointer items-center gap-2 font-bold">
              <input type="checkbox" aria-label={(mode === 'join' ? '拼接片段 ' : '确认静帧 ') + name}
                disabled={!allowed || (mode === 'generate' && active.length >= 12 && !checked)} checked={checked}
                onChange={(e) => select(e.target.checked ? [...selected, image.id] : selected.filter((id) => id !== image.id))} />
              <span className="font-mono text-mute">{String(index + 1).padStart(2, '0')}</span><span>{name}</span>
            </label>
            {shot.runId && <a href={'/apps/runs/' + shot.runId} target="_blank" rel="noreferrer" className="underline">{item ? (rejected ? '已否决' : label) + (item.cost_usd != null ? ' · ' + formatCost(item.cost_usd) : '') : '查看任务'}</a>}
            {checked && mode === 'generate' && <b className="text-mark">{price == null ? '静帧已确认' : '本次预计 ' + formatCost(price)}</b>}
            {stale && <span className="text-hot">{clip ? '已修改 · 旧片段不参与拼接' : '已修改'}</span>}
          </div>
          <div className={'grid min-w-0 items-start gap-3 sm:grid-cols-[144px_minmax(0,1fr)] ' + (clip ? 'lg:grid-cols-[144px_minmax(0,1fr)_308px]' : '')}>
            <img src={imageSrc(image.url, 480)} alt={name} className="max-h-40 w-full rounded-md bg-canvas object-contain sm:aspect-video" />
            <div className="grid min-w-0 gap-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-mute">镜头运动</span>
                <FilmSelect label={'时长 ' + name} className="w-24" disabled={pending || mode === 'join'} value={String(shotDuration(shot))}
                  onChange={v => edit(image, { duration: Number(v) })} options={Array.from({ length: 12 }, (_, i) => [String(i + 4), (i + 4) + ' 秒'])} />
              </div>
              <textarea className={field + ' w-full resize-y'} rows={3} aria-label={'镜头运动 ' + name} disabled={pending || mode === 'join'}
                placeholder="填写镜头运动后确认静帧" value={shot.motion} onChange={(e) => edit(image, { motion: e.target.value })} />
              {error && <button onClick={() => void reload?.()}>进度读取失败，点击重新读取</button>}
              {item?.error && !offer && <span className="text-hot">{item.error}</span>}
              {!offer && !!shot.previous?.length && <ShotHistory image={image} disabled={pending || mode === 'join'} restore={(old) => { patch(image, old); board().saveSoon() }} />}
            </div>
            {clip && <ClipReview key={clip} clip={clip} shot={shot} save={(comments) => patch(image, { comments })} />}
          </div>
        </div>
      })}
    </fieldset>
    <div className="rd-shot-footer sticky bottom-0 flex flex-wrap items-center justify-end gap-3 border-t border-line bg-sheet text-xs">
      <span className="rd-row mr-auto" role="status"><Clock3 size={15} />已选 {active.length} 镜 · {seconds} 秒</span>
      {offer && <><span>预计 {formatCost(offer.estimate.total_usd)} · 上限 {formatCost(offer.estimate.max_cost_usd)}</span><Button disabled={!!busy} variant="outline" onClick={() => setOffer(undefined)}>返回</Button></>}
      {mode === 'generate' && <Button disabled={!!busy || !active.length || active.length > 12 || active.some((r) => r.pending || !r.shot.motion.trim())} onClick={() => void execute()}>{busy || (offer ? '确认生成' : '核价') + ' · ' + active.length + ' 镜'}</Button>}
      {mode === 'join' && background && <Button disabled={!!busy || active.length < 2 || active.length > 12} onClick={() => void execute(true, true)}>后台拼接 · {active.length}</Button>}
      {mode === 'join' && <Button variant="outline" disabled={!!busy || active.length < 2 || active.some((r) => !r.clip)} onClick={() => void execute(true)}>{busy || '本地拼接 · ' + active.length}</Button>}
    </div>
  </>
}

function ShotHistory({ image, disabled, restore }: { image: ShotImage; disabled: boolean; restore: (shot: StoryShot) => void }) {
  const [open, setOpen] = useState(false)
  const shot = image.meta.shot
  const previous = shot.previous ?? []
  const runs = useQueries({ queries: previous.map(({ runId }) => ({
    queryKey: ['shot-run', board().projectId, runId], queryFn: () => getFlowRun(runId), enabled: open,
  })) })
  return <details onToggle={(e) => setOpen(e.currentTarget.open)}>
    <summary className="cursor-pointer">历史任务 · {previous.length}</summary>
    {open && previous.map((v, i) => {
      const item = runs[i].data?.items.find((x) => x.index === v.item)
      const restored = restoreShotRun(image.url, shot, v)
      const state = restored && shotState(image.url, restored, item)
      return <div key={v.runId + '-' + v.item} className="mt-2 grid gap-1">
        <a className="underline" href={'/apps/runs/' + v.runId} target="_blank" rel="noreferrer">{`历史任务 ${i + 1} · 第 ${v.item + 1} 项`}</a>
        {state?.reusable && restored && <>
          <video controls className="max-h-32 w-full" preload="none" src={normalizeMediaUrl(state.clip!)} />
          <span>{`${shotDuration(restored)} 秒`} · {restored.motion}</span>
          <Button size="xs" variant="outline" disabled={disabled || runs[i].isError} onClick={() => restore(restored)}>恢复此版运镜和片段 · 免费</Button>
        </>}
      </div>
    })}
  </details>
}

function JoinResult({ id }: { id: string }) {
  const pid = useBoardStore((s) => s.projectId)
  const run = useQuery({
    queryKey: ['shot-run', pid, id], queryFn: () => getFlowRun(id),
    refetchInterval: (q) => ['running', 'queued'].includes(q.state.data?.status ?? '') ? 4000 : false,
  })
  const item = run.data?.items[0]
  const url = item?.final?.find((v) => v.kind === 'video')?.url
  async function place() {
    if (!url) return
    try {
      const src = normalizeMediaUrl(url)
      const meta = await loadVideoMeta(src)
      if (board().projectId !== pid) return
      const existing = board().elements.find((el) => el.kind === 'video' && el.url === src)
      if (existing) { focusOnBoard([existing.id]); toast.success('已定位到已有成片'); return }
      const { x, y } = board().viewCenter
      board().addElements([{ kind: 'video', id: board().newId(), label: '分镜成片', x, y, w: 480, h: 480 * meta.h / meta.w, naturalW: meta.w, naturalH: meta.h, duration: meta.duration, url: src, createdAt: Date.now() }])
      try { await board().save() }
      catch { toast.error('成片已添加，画布保存失败，请重试保存'); return }
      toast.success('成片已放回画布')
    } catch { toast.error('成片读取失败，请在任务中心检查') }
  }
  return <div className="flex flex-wrap items-center gap-3 rounded border border-line p-2 text-xs">
    <a className="underline" href={'/apps/runs/' + id} target="_blank" rel="noreferrer">后台拼接 · {id.slice(-6)}</a>
    {run.isError ? <button onClick={() => void run.refetch()}>读取失败，点击重试</button>
      : url ? <><video controls className="max-h-32 max-w-full" preload="metadata" src={normalizeMediaUrl(url)} /><Button size="xs" onClick={place}>放回画布</Button></>
        : <span>{item?.error || run.data?.status || '正在读取'}</span>}
  </div>
}
