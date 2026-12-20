import { displayWidth, imageSrc } from '@/lib/imageUrl'
import { useCallback, useEffect, useRef, useState } from 'react'
import { callPrice, estimateTool } from '@/lib/cost'
import { Link, useNavigate, useParams } from 'react-router-dom'
import {
  ArrowLeft, Check, Clock3, Columns2, Film, Loader2, Maximize2, MoreHorizontal, Play, Plus, ShieldCheck, SlidersHorizontal, Sparkle, Trash2, Upload,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DisplayImage } from '@/components/ui/display-image'
import { PhotoStrip, VersionDialog, activePhoto as currentOf, photoStatus, viewName } from '@/components/talents/TalentPhotos'
import { ViewGuide } from '@/components/talents/ViewGuide'
import { TalentProfileFields, type TalentProfile } from '@/components/talents/TalentProfileFields'
import { useT } from '@/stores/locale'
import '@/components/talents/talentDetail.css'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Pixels } from '@/components/ui/status'
import { Segmented } from '@/components/ui/segmented'
import { useConfirm } from '@/components/ui/confirm'
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { CoverWrap, DocNote } from '@/components/ui/cover'
import { TalentHistory } from '@/components/talents/TalentHistory'
import { UseTalentMenu } from '@/components/talents/UseTalentMenu'
import { ModelPicker } from '@/components/studio/ModelPicker'
import { isActive } from '@/components/flows/RunParts'
import { STATUS_LABEL } from '@/views/TalentsView'
import {
  deleteTalent, deleteTalentAsset, generateTalent, getTalent, listTalentRuns, PACK_VIEWS, updateTalent, updateTalentAsset, uploadTalentAsset, VIEW_META,
  type Talent, type TalentAsset, type TalentView, type TalentInput,
} from '@/api/talents'
import type { FlowRun, FlowRunSummary } from '@/api/flows'
import { RestoreRun } from '@/components/flows/RestoreRun'
import { taskArgs } from '@/lib/taskOrigin'
import { useTalentStore } from '@/stores/talents'
import { toast } from '@/lib/toast'
import { formatCost } from '@/lib/models'
import { cleanError } from '@/lib/brand'

const SIDE_VIEWS: TalentView[] = PACK_VIEWS.filter((v) => v !== 'front')
type DetailTab = 'views' | 'profile' | 'history' | 'video'

export default function TalentDetailView() {
  const { talentId } = useParams()
  return <RestoreRun app={'talent:' + talentId}>{run =>
    <TalentDetails key={talentId} id={talentId ?? ''} restored={run} />
  }</RestoreRun>
}

function TalentDetails({ id, restored }: { id: string; restored?: FlowRun }) {
  const tr = useT()
  const [settings] = useState(() => restored ? taskArgs(restored) : {})
  const videoKind = restored?.meta?.video_kind
  const [tab, setTab] = useState<DetailTab>(videoKind ? 'video' : 'views')
  const [compare, setCompare] = useState(false)
  const navigate = useNavigate()
  const [t, setT] = useState<Talent | null>(null)
  const [loadFailed, setLoadFailed] = useState(false)
  const [runs, setRuns] = useState<FlowRunSummary[]>([])
  const [model, setModel] = useState<string | undefined>(settings.gen?.model)
  const [videoModel, setVideoModel] = useState<string | undefined>(settings.video?.model)
  const [duration, setDuration] = useState<'5' | '8' | '10'>(settings.video?.duration === 10 ? '10' : settings.video?.duration === 8 ? '8' : '5')
  const [threshold, setThreshold] = useState(String(settings.qa?.threshold ?? 6.5))
  const [slot, setSlot] = useState<TalentView | null>(null)
  const [pickedCand, setPickedCand] = useState<string | null>()
  const [editing, setEditing] = useState(false)
  const [busy, setBusy] = useState(false)
  const [frontRequest, setFrontRequest] = useState<'submitting' | 'queued' | null>(null)
  const [ask, confirmDialog] = useConfirm()
  const [draft, setDraft] = useState<string | null>(null)
  const uploadRef = useRef<HTMLInputElement>(null)
  const uploadView = useRef<TalentView>('source_photo')

  const lastRequest = useRef(0)
  const refresh = useCallback(async () => {
    const request = ++lastRequest.current
    try {
      const [talent, rs] = await Promise.all([getTalent(id), listTalentRuns(id)])
      if (request !== lastRequest.current) return
      setT(talent)
      setRuns(rs)
      setFrontRequest(state => state === 'queued' ? null : state)
      useTalentStore.getState().upsert(talent)
    } catch (err: any) {
      if (request !== lastRequest.current) return
      setLoadFailed(true)
      toast.error(cleanError(err?.message) || '加载失败')
    }
  }, [id])

  useEffect(() => { void refresh() }, [refresh])
  // Polling can deliver a new spec while a draft is being edited.
  const savedSpec = t?.identity_spec ?? ''
  const spec = draft ?? savedSpec
  const pendingViews = new Set(runs.flatMap((r) =>
    isActive(r.status) && Array.isArray(r.meta?.views) ? r.meta.views : [],
  ))
  const frontRun = runs.find(r => isActive(r.status) && (
    r.meta?.kind === 'candidates' || r.meta?.kind === 'front_from_photos' ||
    (Array.isArray(r.meta?.views) && r.meta.views.includes('front'))
  ))
  const generating = runs.some((r) => isActive(r.status))
  useEffect(() => {
    if (busy || (!generating && frontRequest !== 'queued')) return
    // Wait for each refresh so a slow response can still settle the button.
    let stopped = false
    const poll = async () => {
      if (!document.hidden) await refresh()
      if (!stopped) timer = window.setTimeout(poll, 3000)
    }
    let timer = window.setTimeout(poll, 3000)
    const onVisible = () => {
      if (document.hidden || stopped) return
      window.clearTimeout(timer)
      void poll()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      stopped = true
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [busy, generating, frontRequest, refresh])

  const assets = t?.assets ?? []
  const visible = !!t && t.status !== 'disabled' && t.consent_state !== 'expired' && t.consent_state !== 'missing'
  const usable = visible && t.status !== 'archived'
  const front = currentOf(assets, 'front')
  const frontPhotos = assets.filter((a) => a.view === 'front' && a.kind === 'image')
  const sourcePhotos = assets.filter((a) => a.view === 'source_photo' && a.kind === 'image')
  const versions = t?.source === 'real' || !frontPhotos.length ? [...frontPhotos, ...sourcePhotos] : frontPhotos
  const choices = versions.filter((a) => a.status !== 'rejected')
  const originals = t?.source === 'real' ? choices.filter(a => a.status === 'approved' && !a.run_id) : []
  // Only select an original still available in the current, authorized profile.
  const source = pickedCand === undefined && restored?.items[0]?.inputs?.photo?.[0]?.url
  const match = source && originals.find(a => a.url.split('?')[0] === source.split('?')[0])
  const preview = choices.find(a => a.id === pickedCand) ?? (match || front || choices[0])
  const selectedOriginal = originals.find(a => a.id === preview?.id)
  const pending = assets.filter((a) => a.status === 'candidate' && SIDE_VIEWS.includes(a.view) && a.kind === 'image')
  const stale = SIDE_VIEWS.filter((v) => { const c = currentOf(assets, v); return c && c.spec_version < (t?.spec_version ?? 1) })
  // Never charge for an angle already in the queue or awaiting review.
  const available = SIDE_VIEWS.filter((v) => !pendingViews.has(v) && !pending.some((a) => a.view === v && a.spec_version === t?.spec_version))
  const missing = available.filter((v) => !currentOf(assets, v))
  const passing = SIDE_VIEWS.map((v) => pending.find((a) => a.view === v))
    .filter((a): a is TalentAsset => !!a?.qa?.pass && a.spec_version === t?.spec_version && !pendingViews.has(a.view))
  const done = PACK_VIEWS.filter((v) => currentOf(assets, v)).length
  const turntable = assets.find((a) => a.view === 'turntable' && a.kind === 'video')
  const motion = assets.find((a) => a.view === 'motion' && a.kind === 'video')
  const shown = (v: TalentView) => currentOf(assets, v) ?? assets.find((a) => a.view === v && a.status === 'candidate' && a.kind === 'image')

  const act = async (fn: () => Promise<unknown>, ok?: string) => {
    setBusy(true)
    try {
      await fn()
      if (ok) toast.success(ok)
      await refresh()
      return true
    } catch (err: any) {
      toast.error(cleanError(err?.message) || '操作失败')
      return false
    } finally {
      setBusy(false)
    }
  }
  const thr = Number(threshold) > 0 ? Math.max(0.5, Math.min(10, Number(threshold))) : undefined
  const generate = (body: Parameters<typeof generateTalent>[1], ok: string) => act(() => generateTalent(id, body), ok)
  const generateFront = async (kind: 'candidates' | 'front_from_photos') => {
    setFrontRequest('submitting')
    const ok = await act(async () => {
      await generateTalent(id, { kind, model, reference_asset_id: kind === 'front_from_photos' ? selectedOriginal?.id : undefined })
      // Keep submission locked if the first status refresh fails after the server accepted it.
      setFrontRequest('queued')
    })
    if (!ok) setFrontRequest(null)
  }
  // Quote one text call and four images for candidates. Each extra view costs one image and one identity check.
  const candCost = callPrice('text') + callPrice('image', model) * 4
  const viewCost = callPrice('image', model) + callPrice('vision')
  const videoCost = estimateTool('generate_video', { model: videoModel, duration: Number(duration) }).usd
  const genCandidates = () => void generateFront('candidates')
  // For real people, derive front views from original photos using one visual analysis and four image generations.
  const photoCost = callPrice('vision') + callPrice('image', model, undefined, '2K', 5, Math.min(originals.length, 4)) * 4
  const genFromPhotos = () => void generateFront('front_from_photos')
  const restoredViews: TalentView[] = Array.isArray(restored?.meta?.views)
    ? restored.meta.views.filter((v: TalentView) => PACK_VIEWS.includes(v)) : []
  const toGenerate = restoredViews.length ? restoredViews : missing.length ? missing : stale.filter(v => available.includes(v))
  const pendingSelection = toGenerate.some(v => pendingViews.has(v) || v === 'front' && !!frontRun ||
    pending.some(a => a.view === v && a.spec_version === t?.spec_version))
  const genViews = () => void generate({ kind: 'views', views: toGenerate, model, threshold: thr }, `正在生成 ${toGenerate.length} 个视图`)
  const genVideo = (k: 'turntable' | 'motion') => void generate({ kind: 'video', video_kind: k, model: videoModel, duration: Number(duration) }, `正在生成${VIEW_META[k].label}视频`)

  if (!t && loadFailed) return <button className="m-6" onClick={() => { setLoadFailed(false); void refresh() }}>模特加载失败，点击重试</button>
  if (!t) return <div aria-busy="true" className="flex h-[60vh] items-center justify-center"><Loader2 className="size-5 animate-spin text-mute" /></div>

  const sourceLabel = t.source === 'real' ? '真人模特' : 'AI 模特'
  const upload = (view: TalentView) => {
    uploadView.current = view
    const input = uploadRef.current
    if (!input) return
    input.multiple = view === 'source_photo'
    input.click()
  }
  const approve = (photo: TalentAsset) => {
    const asFront = photo.view === 'front' || photo.view === 'source_photo'
    void act(() => updateTalentAsset(id, photo.id, {
      view: asFront ? 'front' : photo.view, is_canonical: true,
    }), asFront ? '已设为正面基准' : '已设为当前').then((ok) => {
      if (!ok) return
      if (asFront) setPickedCand(null)
      setSlot(null)
    })
  }
  const openFront = (compare = false) => { setCompare(compare); setSlot('front') }
  const viewList = slot === 'front' ? versions : assets.filter((a) => a.view === slot && a.kind === 'image')
  const reviewing = preview && preview.id !== front?.id
  const frontRunning = !!frontRequest || !!frontRun
  const frontProgress = (
    <>
      <Loader2 aria-hidden className="motion-safe:animate-spin" />
      <span role="status">{frontRequest === 'submitting' ? tr('正在提交') + '…'
        : frontRequest === 'queued' || frontRun?.status === 'queued' ? tr('排队中')
        : frontRun?.meta?.kind === 'views' ? tr('生成中') : tr('正在生成正面候选')}</span>
    </>
  )
  const canGenerate = usable && !!front && !reviewing
  const videoRunning = (kind: string) => runs.some((r) => isActive(r.status) && r.meta?.video_kind === kind)
  const candidateMenu = (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild><Button size="icon" variant="outline" aria-label="候选操作"><MoreHorizontal /></Button></DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {t.source === 'ai' && <DropdownMenuItem disabled={busy || !usable || frontRunning} onClick={genCandidates}>
          <Sparkle />生成 4 张候选 · ≈ {formatCost(candCost)}
        </DropdownMenuItem>}
        <DropdownMenuItem disabled={busy || !usable} onClick={() => upload('front')}><Upload />上传正面照</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )

  return (
    <CoverWrap className="talent-detail">
      <Link to="/talents" className="td-back"><ArrowLeft size={16} />模特库</Link>
      <header className="td-header">
        <div className="td-name">
          <h1 data-i18n-skip>{t.name}</h1>
          <span>{sourceLabel}</span>
          {t.status !== 'active' && <small>{STATUS_LABEL[t.status]}</small>}
        </div>
        <div className="td-actions">
          <Button variant="outline" onClick={() => setEditing(true)}><SlidersHorizontal />编辑资料</Button>
          {usable && <UseTalentMenu talent={t} hasFront={!!front} />}
          <DropdownMenu modal={false}>
            <DropdownMenuTrigger asChild><Button size="icon" variant="outline" aria-label="更多操作" className="size-[35px]"><MoreHorizontal /></Button></DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem disabled={!usable || busy} onClick={() => upload('source_photo')}><Upload />上传原始照片</DropdownMenuItem>
              <DropdownMenuItem onClick={() => void act(() => updateTalent(id, { status: t.status === 'archived' ? 'active' : 'archived' }), t.status === 'archived' ? '已恢复' : '已归档')}>
                <Clock3 />{t.status === 'archived' ? '恢复' : '归档'}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem className="text-hot focus:text-hot" onClick={() => {
                void ask({ title: `删除模特「${t.name}」？`, description: '全部照片、视图和视频会一起删除，不能恢复。使用记录会保留。', confirm: '删除模特', danger: true })
                  .then((yes) => { if (yes) void deleteTalent(id).then(() => { useTalentStore.getState().remove(id); navigate('/talents') }) })
              }}><Trash2 />删除模特</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </header>
      {restored && <DocNote className="mb-4 mt-0">
        <span data-i18n-skip>{restored.title}</span> · {tr('已恢复生成设置，模特资料沿用当前版本。')}
        {!!restoredViews.length && <span> {restoredViews.map(v => tr(viewName(v))).join(' · ')} </span>}
        {source && !match && <span role="alert">{tr('原任务的素材不完整，请重新选择素材')}</span>}
        <Link className="ml-2 underline" to={'/apps/runs/' + restored.id}>{tr('返回原任务')}</Link>
      </DocNote>}
      {!usable && <DocNote className="mb-4 mt-0 text-hot">{t.status === 'archived' ? '已归档' : '这位模特已停用（授权过期或被停用）：照片链接已失效，不能用于生成。请在肖像授权中重新确认。'}</DocNote>}
      {generating && (
        <div role="status" className="td-running">
          <Pixels live />
          {runs.filter((r) => isActive(r.status)).map((r) => <span key={r.id}>{r.title.split('·').pop()?.trim()} ({r.done_count}/{r.total})</span>)}
          <span className="text-mute">关掉页面也会继续</span>
        </div>
      )}
      <div className="td-layout">
        <section className="td-portrait">
          <div className="td-hero">
            {preview && visible ? <>
              <button type="button" className="td-enlarge" aria-label={tr('查看原图')} onClick={() => openFront()}>
                <DisplayImage key={preview.id} original={preview.url} displayUrl={preview.display_url} variant={displayWidth(480)} alt={t.name} />
                <span className="td-label">{!reviewing && <Check size={14} />}{photoStatus(preview, front)} · v{preview.version}</span>
                <span className="td-expand"><Maximize2 size={16} /></span>
              </button>
              {choices.length > 1 && <PhotoStrip photos={choices} selected={preview} current={front} onSelect={(photo) => setPickedCand(photo.id)} />}
            </> : <div className="td-empty">
              {frontRunning ? frontProgress : <>
                <ViewGuide view="front" />
                {usable && <><Button variant="outline" disabled={busy} onClick={() => upload('front')}><Upload />上传正面照</Button>
                  {t.source === 'ai' && <Button disabled={busy} onClick={genCandidates}><Sparkle />生成 4 张候选 · ≈ {formatCost(candCost)}</Button>}</>}
              </>}
            </div>}
          </div>
          <div className="td-caption">
            <h2>{reviewing ? selectedOriginal ? '原始照片' : '正面候选' : '正面基准'}</h2>
            {visible && versions.length > 0 && <Button variant="outline" onClick={() => openFront(versions.length > 1)}>
              <Columns2 />{versions.length > 1 ? '比较版本' : '查看版本'}
            </Button>}
            {reviewing && usable && <Button variant={selectedOriginal ? 'outline' : 'default'} disabled={busy} onClick={() => approve(preview)}><Check />设为基准</Button>}
            {candidateMenu}
          </div>
          {usable && preview && (originals.length > 0 || frontRunning) && (
            <Button size="lg" className="td-candidates" aria-busy={frontRunning}
              variant={reviewing && !selectedOriginal ? 'black' : 'default'}
              disabled={busy || frontRunning || !!source && !match} onClick={genFromPhotos}>
              {frontRunning ? frontProgress : <>
                <Sparkle aria-hidden />
                <span>{selectedOriginal ? tr('用这张原照生成 4 张正面候选') : tr('用原照生成 4 张正面候选')}</span>
                <span className="td-cost">≈ {formatCost(photoCost)}</span>
              </>}
            </Button>
          )}
          {front && reviewing && <button className="td-restore" onClick={() => setPickedCand(null)}><ArrowLeft size={14} />返回当前基准</button>}
          {visible && t.source === 'ai' && sourcePhotos.length > 0 && frontPhotos.length > 0 && (
            <section className="td-sources">
              <h3>原始照片</h3>
              <div>{sourcePhotos.map((a) => <a key={a.id} href={a.url} target="_blank" rel="noopener" aria-label={tr('查看原图')}>
                <DisplayImage original={a.url} variant={256} alt="" />
              </a>)}</div>
            </section>
          )}
        </section>

        <section className="td-panel">
          <Segmented<DetailTab> aria-label={tr('模特资料')} className="td-tabs" value={tab} onChange={setTab} options={[
            { value: 'views', label: '标准视图' }, { value: 'video', label: '视频' },
            { value: 'profile', label: '身份资料' }, { value: 'history', label: '生成记录' },
          ]} />
          {tab === 'views' && <>
            <div className="td-toolbar">
              <div>
                <h2>标准视图 <small>{done} / {PACK_VIEWS.length}</small></h2>
                <p>{!front ? '先选一张正面照作为基准。' : reviewing ? '设为基准或返回当前基准后再生成。' : '点选视图可单独生成、上传或比较版本。'}</p>
              </div>
              <div className="td-actions">
                {passing.length > 0 && <Button variant="outline" disabled={busy || !canGenerate} onClick={() => void act(() => Promise.all(passing.map((a) => updateTalentAsset(id, a.id, { is_canonical: true }))), '已通过')}>
                  <Check />通过合格照片 ({passing.length})
                </Button>}
                {toGenerate.length > 0 && <Button disabled={busy || !canGenerate || pendingSelection} onClick={genViews}>
                  <Sparkle />{restoredViews.length ? tr('重新生成') : missing.length ? tr('补齐视图') : tr('按新描述重生成')} ({toGenerate.length}) · ≈ {formatCost(toGenerate.length * viewCost)}
                </Button>}
              </div>
            </div>
            <div className="td-grid">
              {SIDE_VIEWS.map((v) => {
                const photo = shown(v)
                const running = pendingViews.has(v)
                const count = pending.filter((a) => a.view === v).length
                return (
                  <button key={v} type="button" disabled={!visible} onClick={() => { setCompare(false); setSlot(v) }}>
                    <span className="td-tile">
                      {photo && visible ? <DisplayImage original={photo.url} displayUrl={photo.display_url} variant={480} alt="" /> : <ViewGuide view={v} />}
                      {running ? <span className="td-plus"><Loader2 className="animate-spin" size={16} /></span> :
                        !photo ? <span className="td-plus"><Plus size={16} /></span> :
                        count > 0 ? <span className="td-count">{count} {tr('待审核')}</span> : null}
                    </span>
                    <span className="td-tag">{viewName(v)}
                      <small>{running ? '生成中' : stale.includes(v) ? <span className="text-hot">需重生成</span> : photo?.status === 'approved' ? '已通过' : ''}</small>
                    </span>
                  </button>
                )
              })}
            </div>
            {t.avg_identity != null && <p className="mt-4 text-xs text-mute">平均身份 {t.avg_identity.toFixed(1)} · 用过 {t.usage_count ?? 0} 次</p>}
          </>}
          {tab === 'video' && (
            <div className="td-videos">
              {(videoKind === 'motion' ? ['motion', 'turntable'] as const : ['turntable', 'motion'] as const).map((kind) => {
                const video = kind === 'turntable' ? turntable : motion
                return <div key={kind}>
                  <h2>{VIEW_META[kind].label}</h2>
                  {video && visible ? <video src={video.url} poster={video.poster_url ? imageSrc(video.poster_url, 480) : undefined} controls muted loop playsInline preload="metadata" /> :
                    <div className="td-video-empty"><Film size={28} />{!canGenerate ? '先设定正面基准' : '待生成'}</div>}
                  <div className="td-actions">
                    {video?.status === 'candidate' && <Button variant="outline" disabled={busy || !usable} onClick={() => void act(() => updateTalentAsset(id, video.id, { status: 'approved' }), '已通过')}><Check />通过</Button>}
                    <Button variant="outline" disabled={busy || !canGenerate || videoRunning(kind)} onClick={() => genVideo(kind)}>
                      <Play />{videoRunning(kind) ? '生成中' : video ? '重新生成' : '生成'} · {formatCost(videoCost)}
                    </Button>
                  </div>
                </div>
              })}
            </div>
          )}
          {tab === 'profile' && <div className="td-profile">
            {t.source === 'real' && <ConsentBlock t={t} photos={originals.length} busy={busy}
              onRenew={() => void act(() => updateTalent(id, { consent: { third_party_ai_processing: true } }), '授权已更新')} />}
            <div className="td-info-heading">
              <h2><label htmlFor="identity-spec">身份描述</label></h2>
              <span>第 {t.spec_version} 版</span>
            </div>
            <p id="identity-hint">补充稳定的面部特征和体型，避免写入发型或服装。</p>
            <Textarea id="identity-spec" aria-describedby="identity-hint" rows={4}
              value={spec} disabled={busy} onChange={e => setDraft(e.target.value === savedSpec ? null : e.target.value)}
              placeholder={tr('生成正面候选后会自动填写，也可以手动补充')} />
            {draft !== null && <div className="td-save">
              <span>{!spec.trim() ? '身份描述不能为空' : '保存后已有视图会标记为需重生成'}</span>
              <Button variant="ghost" disabled={busy} onClick={() => setDraft(null)}>取消</Button>
              <Button disabled={busy || !spec.trim() || spec.trim() === savedSpec.trim()} onClick={() =>
                void act(() => updateTalent(id, { identity_spec: spec.trim() }), '已保存，已有视图会标记为「需重生成」')
                  .then(ok => { if (ok) setDraft(null) })}>保存描述</Button>
            </div>}

            <div className="td-info-heading td-settings-title">
              <h2>生成设置</h2>
              {!restored && <span>刷新后恢复默认</span>}
            </div>
            <div className="td-settings">
              <div>
                <span className="talent-label">图像模型 <small>· 3:4</small></span>
                <ModelPicker fieldLabel={tr('图像模型')} modalities={['image']} value={model ? [model] : []}
                  onChange={c => setModel(c[0])} autoLabel="默认" side="bottom" />
              </div>
              <div>
                <label className="talent-label" htmlFor="view-threshold">质检及格线</label>
                <div className="relative">
                  <Input id="view-threshold" type="number" min={0.5} max={10} step={0.5} value={threshold} className="pr-14"
                    onChange={e => setThreshold(e.target.value)} onBlur={() => setThreshold(String(thr ?? 6.5))} />
                  <small className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2">/ 10</small>
                </div>
              </div>
              <div>
                <span className="talent-label">视频模型</span>
                <ModelPicker fieldLabel={tr('视频模型')} modalities={['video']} filter={m => m.maxRefs > 0}
                  value={videoModel ? [videoModel] : []} onChange={c => setVideoModel(c[0])} autoLabel="默认" side="bottom" />
              </div>
              <div>
                <span className="talent-label">视频时长</span>
                <Segmented<'5' | '8' | '10'> aria-label={tr('视频时长')} value={duration} onChange={setDuration}
                  options={[{ value: '5', label: '5 秒' }, { value: '8', label: '8 秒' }, { value: '10', label: '10 秒' }]} />
              </div>
            </div>
          </div>}
          {tab === 'history' && <TalentHistory runs={runs} done={done} turntable={turntable} motion={motion} />}
        </section>
      </div>

      <input ref={uploadRef} type="file" accept="image/*" hidden onChange={(e) => {
        const files = Array.from(e.target.files ?? [])
        e.target.value = ''
        if (!files.length) return
        const view = uploadView.current
        void act(async () => {
          for (const f of files) {
            const up = await uploadTalentAsset(id, f, view)
            if (view === 'front' && !front) await updateTalentAsset(id, up.id, { is_canonical: true })
            if (view === 'front') setPickedCand(up.id)
          }
        }, '已上传').then((ok) => { if (ok) setSlot(null) })
      }} />
      {confirmDialog}
      {editing && <EditDialog t={t} busy={busy} onClose={() => setEditing(false)} onSave={(body) => void act(() => updateTalent(id, body), '已保存').then((ok) => { if (ok) setEditing(false) })} />}
      {slot && <VersionDialog
        view={slot} real={t.source === 'real'} photos={viewList} current={currentOf(assets, slot)} compare={compare}
        initial={slot === 'front' ? preview : pending.find((a) => a.view === slot) ?? shown(slot)}
        specVersion={t.spec_version} busy={busy} canEdit={usable} canGenerate={!!front && usable && !pendingViews.has(slot) && (slot === 'front' ? !frontRunning : !reviewing)}
        cost={formatCost(viewCost)} onClose={() => setSlot(null)}
        onGenerate={() => void generate({ kind: 'views', views: [slot], model, threshold: thr }, '正在生成' + VIEW_META[slot].label).then((ok) => { if (ok) setSlot(null) })}
        onUpload={() => upload(slot)}
        onApprove={approve}
        onReject={(a) => void act(() => updateTalentAsset(id, a.id, { status: 'rejected' }), '已驳回').then((ok) => { if (ok) setSlot(null) })}
        onDelete={(a) => void act(() => deleteTalentAsset(id, a.id), '已删除').then((ok) => { if (ok) setSlot(null) })}
      />}
    </CoverWrap>
  )
}

function ConsentBlock({ t, photos, busy, onRenew }: { t: Talent; photos: number; busy: boolean; onRenew: () => void }) {
  const confirmed = t.consent_state === 'valid' && !!t.consent?.third_party_ai_processing
  return (
    <div className="td-source">
      <div>
        <strong>原始照片 · {photos} 张</strong>
        <p>真人模特以原始照片为准</p>
      </div>
      {confirmed ? <span className="td-authorized"><ShieldCheck size={15} />已确认肖像授权</span> :
        <label className="flex items-start gap-2">
          <input type="checkbox" className="mt-1" checked={false} disabled={busy} onChange={onRenew} />
          我已获得模特的肖像授权，并确认其同意由第三方 AI 服务处理照片
        </label>}
    </div>
  )
}

function EditDialog({ t, busy, onClose, onSave }: {
  t: Talent
  busy: boolean
  onClose: () => void
  onSave: (body: TalentInput) => void
}) {
  const real = t.source === 'real'
  const [profile, setProfile] = useState<TalentProfile>(() => ({
    name: t.name, attributes: t.attributes ?? {}, notes: t.notes ?? '', base_hair: t.base_hair ?? '',
  }))
  const name = profile.name.trim()
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose() }}>
      <DialogContent className="talent-edit max-w-[620px]">
        <DialogHeader className="pr-8">
          <DialogTitle>编辑资料</DialogTitle>
          <DialogDescription>{real ? '真人模特以原始照片为准，修改资料不会改变已有照片。' : '资料用于下次生成正面候选，已有照片保持不变。'}</DialogDescription>
        </DialogHeader>
        <fieldset className="talent-fields" disabled={busy}>
          <TalentProfileFields value={profile} onChange={setProfile} busy={busy} source={t.source} />
        </fieldset>
        <div className="flex justify-end gap-2">
          <Button variant="outline" disabled={busy} onClick={onClose}>取消</Button>
          <Button disabled={busy || !name || profile.attributes.age === ''} onClick={() => onSave({ ...profile, name, base_hair: profile.base_hair.trim() })}>
            {busy && <Loader2 className="animate-spin" />}保存
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
