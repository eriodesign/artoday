import { RestoreError, RestoreRun } from '@/components/flows/RestoreRun'
import { taskInputs } from '@/lib/taskOrigin'
import { AppWorkBar } from '@/components/work/AppWorkBar'
import { recordTime } from '@/stores/workspacePrefs'
import { imageSrc } from '@/lib/imageUrl'
import { useFlowEstimate } from '@/components/flows/useFlowEstimate'
import { AppHeading } from '@/components/market/Trail'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { ArrowLeft, ArrowRight, ImagePlus, Library, Loader2, Play, Upload, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Segmented } from '@/components/ui/segmented'
import { Switch } from '@/components/ui/switch'
import {
  AppGrid,
  AssetCell,
  AssetSquares,
  CoverPanel,
  DocNote,
  FieldLabel,
  FormBlock,
  HistoryList,
  HistoryRow,
  PanelHead,
  PanelStack,
  StepChips,
  SubmitBar,
  SwitchFields,
  UploadZone,
} from '@/components/ui/cover'
import { ModelPicker } from '@/components/studio/ModelPicker'
import { RunStatusBadge } from '@/components/flows/RunParts'
import { FieldSelect, TalentField, fieldCls, textareaCls } from '@/components/flows/FormBits'
import { createFlowRun, listFlowRuns, type FlowRunSummary, type FlowValue } from '@/api/flows'
import { PACK_VIEWS, VIEW_META } from '@/api/talents'
import {
  compileSetSwap, setSwapFromRun,
  DEFAULT_SET_SWAP,
  type Backdrop,
  type LockTarget,
  type SetSwapForm,
  type SwapMode,
} from '@/lib/apps'
import { fileMediaKind, uploadFile } from '@/lib/media'
import { formatCredits } from '@/components/CreditsButton'
import { formatCost } from '@/lib/models'
import { cleanError } from '@/lib/brand'
import { toast } from '@/lib/toast'
import { cn } from '@/lib/utils'
import { useStudioStore } from '@/stores/studio'
import { useT } from '@/stores/locale'
import { isUsableTalent, useTalentStore, viewCount } from '@/stores/talents'
import { useStudioUi } from '@/stores/studioUi'
import { AssetPicker, assetToValue } from '@/components/library/AssetPicker'
import { defaultPreset, useBrandStore } from '@/stores/brand'

const MAX_PHOTOS = 12

/**
 * Replace the person across a set of product photos with one library identity. Run and check each image
 * on the server.
 */
export default function SetSwapAppView() {
  return <RestoreRun app="set-model-swap">{run => {
    const photos = run && taskInputs(run).photo
    if (run && !photos?.length) return <RestoreError id={run.id} />
    return <SwapForm saved={run && setSwapFromRun(run)} initialPhotos={photos} />
  }}</RestoreRun>
}

function SwapForm({ saved, initialPhotos }: { saved?: SetSwapForm; initialPhotos?: FlowValue[] }) {
  const navigate = useNavigate()
  const tr = useT()
  const [params, setParams] = useSearchParams()
  const swapMode = useRef<SwapMode>('faithful')
  const loadingTalents = useTalentStore(s => s.loading)
  const talents = useTalentStore((s) => s.list)
  const imageModel = useStudioStore((s) => s.prefs.imageModels[0])
  const [photos, setPhotos] = useState<FlowValue[]>(initialPhotos ?? [])
  const [readOnly, setReadOnly] = useState(false)
  const [uploading, setUploading] = useState(0)
  const [form, setForm] = useState<SetSwapForm>(saved ?? {
    ...DEFAULT_SET_SWAP,
    mode: params.get('mode') === 'wig' ? 'wig' : DEFAULT_SET_SWAP.mode,
    talentId: params.get('talent') ?? defaultPreset(useBrandStore.getState().presets)?.metadata_json?.talent_id ?? '',
  })
  const [starting, setStarting] = useState(false)
  const [runs, setRuns] = useState<FlowRunSummary[]>([])
  const fileRef = useRef<HTMLInputElement>(null)
  const [picking, setPicking] = useState(false)
  const [drag, setDrag] = useState(false)
  const [dragIdx, setDragIdx] = useState<number | null>(null)
  const wig = form.mode === 'wig'
  const photoLabel = wig ? tr('假发实拍图') : tr('实拍组图')
  const chooseMode = (mode: 'swap' | 'wig') => {
    if (wig === (mode === 'wig')) return
    if (!wig) swapMode.current = form.mode
    setForm(current => ({ ...current, mode: mode === 'wig' ? 'wig' : swapMode.current }))
    const query = new URLSearchParams(params)
    if (mode === 'wig') query.set('mode', 'wig')
    else query.delete('mode')
    setParams(query, { replace: true })
  }
  const talent = talents.find((t) => t.id === form.talentId)
  const set = <K extends keyof SetSwapForm>(k: K, v: SetSwapForm[K]) => setForm((f) => ({ ...f, [k]: v }))

  useEffect(() => {
    // Wait for the brand preset to load before prefilling its preferred person.
    if (!saved && !params.get('talent') && !useBrandStore.getState().loaded) {
      void useBrandStore
        .getState()
        .load()
        .then(() => {
          const t = defaultPreset(useBrandStore.getState().presets)?.metadata_json?.talent_id
          if (t) setForm((f) => (f.talentId ? f : { ...f, talentId: t }))
        })
    }
    listFlowRuns({ app_id: 'set-model-swap', limit: 6 })
      .then(setRuns)
      .catch(() => {})
    // Photos and talent passed from the home composer or a sample.
    const pf = useStudioUi.getState().pendingForm
    if (!saved && pf?.recipeId === 'set-model-swap') {
      useStudioUi.getState().setPendingForm(null)
      if (pf.values.photo?.length) setPhotos(pf.values.photo.slice(0, MAX_PHOTOS))
      if (pf.talentId) setForm((f) => ({ ...f, talentId: pf.talentId! }))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const { graph, compileError } = useMemo(() => {
    if (!form.talentId) return { graph: null }
    try {
      return { graph: compileSetSwap(form, m => m === 'image' ? imageModel : undefined) }
    } catch (err) {
      return { graph: null, compileError: cleanError(err instanceof Error ? err.message : '') || '无法生成流程' }
    }
  }, [form, imageModel])

  const needsView = !!talent && (wig ? !talent.views?.front : viewCount(talent) === 0 && !talent.views?.source_photo)
  const issue = readOnly ? '只读'
    : !form.talentId ? '先选择模特'
    : !talent && loadingTalents ? '正在加载…'
    : !talent || !isUsableTalent(talent) ? '请重新选择可用的模特'
    : needsView ? '请先设置正面基准'
    : uploading ? '正在上传…'
    : !photos.length ? (wig ? '请上传假发实拍图' : '再上传实拍组图')
    : compileError
  const bindings = useMemo(() => ({ photo: photos }), [photos])
  const meta = {
    talent_id: form.talentId,
    talent_name: talent?.name,
    mode: form.mode,
    // Each wig may be a different product, so only check individual results.
    ...(wig ? { recipe_name: '假发试戴' } : { lock: form.lock, accessories: form.accessories }),
    ...(!wig && form.lock === 'hair' && { wardrobe: form.wardrobe }),
    ...(form.mode === 'studio' && { background: form.background,
      ...(form.background === 'custom' && { background_text: form.backgroundText }) }),
    set_qa: !wig && photos.length > 1,
  }
  const { estimate, estErr, retry } = useFlowEstimate('set-model-swap', graph, bindings, !issue, meta)

  const addFiles = async (files: FileList | File[]) => {
    const all = Array.from(files)
    const matched = all.filter((f) => fileMediaKind(f) === 'image')
    const rejected = all.length - matched.length
    const room = Math.max(0, MAX_PHOTOS - photos.length - uploading)
    const list = matched.slice(0, room)
    if (rejected > 0) toast.error(`已忽略 ${rejected} 个非图片文件`)
    if (matched.length > room) toast.message(`实拍组图最多 ${MAX_PHOTOS} 张，已截取前 ${room} 张`)
    if (!list.length) return
    setUploading((n) => n + list.length)
    for (let i = 0; i < list.length; i += 3) {
      const batch = list.slice(i, i + 3)
      const results = await Promise.allSettled(batch.map(f => uploadFile(f, null, f.name)))
      const added: FlowValue[] = []
      results.forEach((result, index) => {
        const label = batch[index].name
        if (result.status === 'rejected') {
          toast.error(label + ' 上传失败：' + (result.reason?.message || ''))
          return
        }
        const up = result.value
        added.push({ kind: 'image', url: up.url, width: up.width ?? undefined, height: up.height ?? undefined, label })
      })
      setPhotos(current => [...current, ...added].slice(0, MAX_PHOTOS))
      setUploading(n => n - batch.length)
    }
  }
  // Dragging cells changes output order.
  const moveTo = (from: number, to: number) =>
    setPhotos((list) => {
      if (from === to) return list
      const next = [...list]
      const [x] = next.splice(from, 1)
      next.splice(to, 0, x)
      return next
    })

  const start = async () => {
    if (!graph || !talent || !canStart) return
    setStarting(true)
    try {
      const res = await createFlowRun({
        app_id: 'set-model-swap',
        title: `${wig ? '假发试戴' : '组图换模特'} · ${talent.name} · ${photos.length} 张`,
        graph,
        bindings,
        meta,
      })
      navigate(`/apps/runs/${res.id}`)
    } catch (err: any) {
      toast.error(cleanError(err?.message) || '启动失败')
      setStarting(false)
    }
  }

  // Workflow for each image.
  const steps = wig ? ['正面基准', '假发试戴', '质检'].map(tr) : [
    '模特身份包',
    form.lock === 'outfit' ? '只留服装' : form.lock === 'hair' ? '只留头发' : '只留商品',
    '幕布转遮罩',
    '补画新模特',
    '原图商品贴回',
    ...(form.mode === 'studio' ? ['棚拍重光'] : []),
    '质检',
  ]
  const missing = talent
    ? PACK_VIEWS.filter((v) => v !== 'smile' && v !== 'face_closeup' && v !== 'full_body' && !talent.views?.[v])
    : []
  const studio = form.mode === 'studio'
  const canStart = !issue && !!estimate && !!graph && !starting

  return (
    <div className="cape">
      <AppWorkBar onLock={setReadOnly} app="set-model-swap" title="组图换模特" path="/apps/set-model-swap/run"
        data={{ photos, form: { ...form, talentId: undefined } }} restore={v => {
          if (Array.isArray(v.photos)) setPhotos(v.photos)
          if (v.form) setForm(current => ({ ...current, ...v.form, talentId: current.talentId }))
        }} />
      <div className="page">
        <AppHeading id="set-model-swap" title="组图换模特" run="/apps/set-model-swap/run" form />
        {saved && <Link to={'/apps/runs/' + params.get('restore')} className="text-sm underline">返回原任务</Link>}
        <fieldset className="native" disabled={readOnly}>
          <div className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-2">
            <Segmented
              aria-label={tr('创作方式')}
              value={wig ? 'wig' : 'swap'}
              options={[{ value: 'swap', label: tr('组图换模特') }, { value: 'wig', label: tr('假发试戴') }]}
              onChange={chooseMode}
            />
            <p className="text-[13px] leading-relaxed text-mute">
              {tr(wig ? '保留模特的正面基准照，每张实拍图试戴一款假发。' : '保留实拍图的姿势和商品，替换出镜人物。')}
            </p>
          </div>
          <AppGrid variant="wide">
            <PanelStack className="max-[59.375rem]:contents">
              <CoverPanel data-name="实拍组图">
                <PanelHead
                  title={photoLabel}
                  right={
                    photos.length ? (
                      <span className="mono text-mute">
                        {photos.length} / {MAX_PHOTOS}
                      </span>
                    ) : undefined
                  }
                />
                <input
                  ref={fileRef}
                  type="file"
                  accept="image/*"
                  multiple
                  hidden
                  onChange={(e) => {
                    if (e.target.files) void addFiles(e.target.files)
                    e.target.value = ''
                  }}
                />
                <AssetPicker
                  open={picking}
                  onOpenChange={setPicking}
                  max={Math.max(1, MAX_PHOTOS - photos.length - uploading)}
                  label={photoLabel}
                  onPick={(a) => setPhotos((cur) => [...cur, ...a.map(assetToValue)].slice(0, MAX_PHOTOS))}
                />
                {(photos.length > 0 || uploading > 0) && (
                  <div className="p-[14px]">
                    <AssetSquares>
                      {photos.map((p, i) => (
                        <div
                          key={`${p.url}-${i}`}
                          draggable
                          onDragStart={() => setDragIdx(i)}
                          onDragEnd={() => setDragIdx(null)}
                          onDragOver={(e) => {
                            if (dragIdx != null) e.preventDefault()
                          }}
                          onDrop={(e) => {
                            if (dragIdx != null) {
                              e.preventDefault()
                              e.stopPropagation()
                              moveTo(dragIdx, i)
                              setDragIdx(null)
                            }
                          }}
                          className={cn('min-w-0 cursor-grab', dragIdx === i && 'opacity-40')}
                        >
                          <AssetCell
                            src={p.url}
                            title={`原图 ${i + 1}`}
                            meta={p.width ? `${p.width}×${p.height}` : '按拖拽顺序输出'}
                            actions={
                              <span className="flex items-center gap-0.5">
                                {i > 0 && (
                                  <button
                                    type="button"
                                    aria-label={`将原图 ${i + 1} 前移`}
                                    onClick={() => moveTo(i, i - 1)}
                                    className="grid size-5 place-items-center rounded-[3px] border border-line bg-sheet text-editor-text"
                                  >
                                    <ArrowLeft className="size-3" />
                                  </button>
                                )}
                                {i < photos.length - 1 && (
                                  <button
                                    type="button"
                                    aria-label={`将原图 ${i + 1} 后移`}
                                    onClick={() => moveTo(i, i + 1)}
                                    className="grid size-5 place-items-center rounded-[3px] border border-line bg-sheet text-editor-text"
                                  >
                                    <ArrowRight className="size-3" />
                                  </button>
                                )}
                                <button
                                  type="button"
                                  aria-label="移除"
                                  onClick={() => setPhotos((list) => list.filter((_, j) => j !== i))}
                                  className="grid size-5 place-items-center rounded-[3px] border border-line bg-sheet text-editor-text"
                                >
                                  <X className="size-3" />
                                </button>
                              </span>
                            }
                          />
                        </div>
                      ))}
                      {Array.from({ length: uploading }).map((_, i) => (
                        <div
                          key={`u${i}`}
                          className="ad-stripes flex min-h-[124px] items-center justify-center rounded-md border border-field-line"
                        >
                          <Loader2 className="size-4 animate-spin text-mute" />
                        </div>
                      ))}
                    </AssetSquares>
                  </div>
                )}
                <FormBlock title={photos.length ? '继续添加' : '添加实拍图'} data-name="继续添加">
                  <UploadZone
                    dragging={drag}
                    onDragOver={() => setDrag(true)}
                    onDragLeave={() => setDrag(false)}
                    onDrop={(f) => {
                      setDrag(false)
                      void addFiles(f)
                    }}
                    thumbs={<ImagePlus className="size-[15px] shrink-0 text-mute" aria-hidden />}
                    title="拖入图片或点击上传"
                    desc={wig ? tr('优先选择能看清发际线和发尾的正面或微侧面照片，最多 12 张。') : `同一位模特的不同角度 · 最多 ${MAX_PHOTOS} 张`}
                    actions={
                      <>
                        <Button
                          variant="outline"
                          disabled={photos.length + uploading >= MAX_PHOTOS}
                          onClick={() => fileRef.current?.click()}
                        >
                          <Upload />
                          上传
                        </Button>
                        <Button variant="outline" disabled={photos.length + uploading >= MAX_PHOTOS} onClick={() => setPicking(true)}>
                          <Library />
                          素材库
                        </Button>
                      </>
                    }
                  />
                </FormBlock>
              </CoverPanel>

              <CoverPanel data-name="每张图的流程" className="max-[59.375rem]:order-last">
                <PanelHead title="每张图的流程" />
                <div className="p-[14px]">
                  <StepChips steps={steps} />
                  <p className="mt-2.5 text-xs leading-[1.6] text-mute">
                    {tr(wig
                      ? '试戴会按头型调整假发，发色、卷度和长度可能有细微差异。'
                      : '锁定区域会贴回原图像素。每张图单独质检，不达标自动重试一次。')}
                  </p>
                </div>
              </CoverPanel>

              {runs.length > 0 && (
                <CoverPanel data-name="最近运行" className="max-[59.375rem]:order-last">
                  <PanelHead
                    title="最近运行"
                    right={
                      <Link to="/tasks" className="text-xs font-[650] text-mute hover:text-editor-text">
                        全部任务
                      </Link>
                    }
                  />
                  <div className="px-[14px] py-2">
                    <HistoryList>
                      {runs.map((r) => (
                        <HistoryRow
                          key={r.id}
                          onClick={() => navigate(`/apps/runs/${r.id}`)}
                          icon={
                            r.preview?.[0] ? (
                              <img
                                src={imageSrc(r.preview[0], 256)}
                                alt=""
                                className="size-[29px] rounded-sm border border-line object-cover"
                              />
                            ) : undefined
                          }
                          label={r.title.replace(/^组图换模特 · /, '')}
                          meta={
                            <span className="mono">
                              {recordTime(r.created_at).slice(5)} · {r.done_count}/{r.total} · {formatCost(r.cost_usd)}
                            </span>
                          }
                          end={<RunStatusBadge status={r.status} />}
                        />
                      ))}
                    </HistoryList>
                  </div>
                </CoverPanel>
              )}
            </PanelStack>

            <CoverPanel data-name="换模特设置" className="min-[59.375rem]:sticky min-[59.375rem]:top-[90px]">
              <PanelHead title={tr(wig ? '试戴设置' : '换模特设置')} />
              <FormBlock title={wig ? undefined : tr('身份和锁定')} data-name="身份和锁定">
                <SwitchFields className={wig ? 'sm:grid-cols-1 lg:grid-cols-1' : ''}>
                  <FieldLabel grouped label={tr(wig ? '正面基准' : '模特')}>
                    {params.has('work') && <small>模特为个人授权，协作者需自行选择。</small>}
                    <TalentField previewFront={wig} value={form.talentId} onChange={(id) => set('talentId', id)} />
                    {needsView && talent && (
                      <Link className="text-xs text-editor-text underline" to={'/talents/' + talent.id}>{tr('设置正面基准')}</Link>
                    )}
                  </FieldLabel>
                  {!wig && (
                    <>
                      <FieldLabel label="锁定内容">
                        <FieldSelect
                          aria-label="锁定内容"
                          value={form.lock}
                          onChange={(v) => set('lock', v as LockTarget)}
                          options={[
                            { value: 'hair_outfit', label: '头发 + 服装' },
                            { value: 'hair', label: '只锁头发' },
                            { value: 'outfit', label: '只锁服装' },
                          ]}
                        />
                      </FieldLabel>
                      <FieldLabel label="输出模式">
                        <FieldSelect
                          aria-label="输出模式"
                          value={form.mode}
                          onChange={(v) => set('mode', v as SwapMode)}
                          options={[
                            { value: 'faithful', label: '像素锁定' },
                            { value: 'studio', label: '棚拍升级' },
                          ]}
                        />
                      </FieldLabel>
                    </>
                  )}
                </SwitchFields>
                {!wig && (
                  <>
                    {talent && missing.length > 0 && (
                      <DocNote className="mt-0">
                        这位模特还缺 {missing.map((v) => VIEW_META[v].label).join('、')}；侧面 /
                        背面照会退回用最接近的视图，建议先在模特库补齐。
                      </DocNote>
                    )}
                    <FieldLabel full label="服装（选填）" hint={form.lock === 'hair' ? '整组共用' : '锁定服装时沿用原图'}>
                      <textarea
                        rows={2}
                        value={form.lock === 'hair' ? form.wardrobe : ''}
                        disabled={form.lock !== 'hair'}
                        onChange={(e) => set('wardrobe', e.target.value)}
                        placeholder={form.lock === 'hair' ? '例如：黑色修身圆领 T 恤；留空 = 和原图一样' : '沿用原图服装'}
                        className={cn(textareaCls, 'min-h-[58px] font-normal disabled:opacity-60')}
                      />
                    </FieldLabel>
                    <Switch
                      label={<span className="text-xs font-[610]">锁定配饰</span>}
                      description={<span className="text-xs">眼镜、耳环、项链、发饰按原图保留；关掉后由新模特决定</span>}
                      checked={form.accessories}
                      onChange={(v) => set('accessories', v)}
                    />
                  </>
                )}
              </FormBlock>

              <FormBlock title="生成和质检" data-name="生成和质检">
                <SwitchFields className={wig ? 'lg:grid-cols-2' : ''}>
                  {!wig && (
                    <FieldLabel label="棚拍背景">
                      <FieldSelect
                        aria-label="棚拍背景"
                        disabled={!studio}
                        value={studio ? form.background : 'keep'}
                        onChange={(v) => set('background', v as Backdrop)}
                        options={[
                          { value: 'keep', label: '原图背景' },
                          { value: 'seamless', label: '浅灰无缝' },
                          { value: 'custom', label: '自定义' },
                        ]}
                      />
                    </FieldLabel>
                  )}
                  <FieldLabel label="质检及格线">
                    <input
                      type="number"
                      aria-label="质检及格线"
                      min={5}
                      max={9}
                      step={0.5}
                      value={form.threshold}
                      onChange={(e) => set('threshold', Math.min(9, Math.max(5, Number(e.target.value) || 5)))}
                      className={cn(fieldCls, 'h-9')}
                    />
                  </FieldLabel>
                  <FieldLabel label="改图模型">
                    <ModelPicker
                      modalities={['image']}
                      value={form.model ? [form.model] : []}
                      onChange={(c) => set('model', c[0] || undefined)}
                      autoLabel="默认模型"
                      side="bottom"
                      className={cn(fieldCls, 'h-9 max-w-none justify-between gap-1.5 hover:border-mark hover:bg-field')}
                    />
                  </FieldLabel>
                  {!wig && (
                    <FieldLabel label="幕布颜色">
                      <FieldSelect
                        aria-label="幕布颜色"
                        value={form.screen}
                        onChange={(v) => set('screen', v as 'green' | 'blue')}
                        options={[
                          { value: 'green', label: '绿色' },
                          { value: 'blue', label: '蓝色' },
                        ]}
                      />
                    </FieldLabel>
                  )}
                </SwitchFields>
                {studio && form.background === 'custom' && (
                  <FieldLabel full label="自定义背景">
                    <input
                      value={form.backgroundText}
                      onChange={(e) => set('backgroundText', e.target.value)}
                      placeholder="例如：暖米色纸质背景，右侧一束窗光"
                      className={cn(fieldCls, 'h-9 font-normal')}
                    />
                  </FieldLabel>
                )}
                <p className="text-xs leading-[1.6] text-mute">
                  {wig
                    ? tr('逐张检查模特相似度、假发还原度和真实感。未达标时自动重试一次。')
                    : <>
                        {studio
                          ? '棚拍升级：先保真换人，再重做光影和背景；发型由对齐和视觉质检把关，可能有细微偏差，需要人工审核。'
                          : '像素锁定：商品像素锁定，光影和背景沿用原片。'}
                        质检的身份、商品、真实感每一项都不低于及格线（0–10）才算通过；衣服或背景偏绿时用蓝色幕布。
                      </>}
                </p>
              </FormBlock>

              <SubmitBar
                title={
                  estimate ? (
                    <>
                      预计 {estimate.credits != null ? formatCredits(estimate.credits) : formatCost(estimate.total_usd, false)}{' '}
                      积分
                    </>
                  ) : (
                    <span role="status" className="flex items-center gap-1.5 break-words text-[13px] font-[650] text-mute">
                      {((!issue && !estErr) || uploading > 0) && <Loader2 aria-hidden className="size-4 shrink-0 animate-spin" />}
                      {tr(issue || estErr || '估算中…')}
                    </span>
                  )
                }
                caption={
                  estimate
                    ? `${estimate.items} 张 · 约 ${Math.max(1, Math.round(estimate.minutes))} 分钟 · 上限 ${formatCost(estimate.max_cost_usd)}`
                    : '提交后可在任务中查看进度'
                }
              >
                {estErr && (
                  <Button variant="outline" onClick={retry}>
                    重新估价
                  </Button>
                )}
                <Button disabled={!canStart} onClick={() => void start()}>
                  {starting ? <Loader2 className="animate-spin" /> : <Play />}{tr(wig ? '开始试戴' : '开始换模特')}
                  {photos.length > 1 ? ` · ${params.has('target') ? 1 : photos.length} 张` : ''}
                </Button>
              </SubmitBar>
            </CoverPanel>
          </AppGrid>
        </fieldset>
      </div>
    </div>
  )
}
