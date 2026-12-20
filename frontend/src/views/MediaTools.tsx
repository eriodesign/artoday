import { RestoreError, RestoreRun } from '@/components/flows/RestoreRun'
import { taskArgs, taskInputs } from '@/lib/taskOrigin'
import { AppWorkBar } from '@/components/work/AppWorkBar'
import { ScrubField } from '@/components/ui/ScrubField'
import { Segmented } from '@/components/ui/segmented'
import { PropertyChoice } from '@/components/ui/PropertyChoice'
import { mediaControls } from '@/schemas/mediaControls'
import '@/styles/creation.css'
import { DraftTextarea } from '@/components/ui/DraftField'
import { useState, useRef, useEffect, useMemo, type PointerEvent } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { LockKeyhole, RefreshCw, Upload, ArrowLeft, ArrowRight, Image as ImageIcon, ImagePlus, Video } from 'lucide-react'
import { uploadAsset } from '@/api/engine'
import { estimateFlowRun, createFlowRun, type CreateFlowRun, type FlowRun, type FlowValue } from '@/api/flows'
import { useMediaTools, type Tool } from '@/api/mediaTools'
import { ColorField } from '@/components/market/ColorField'
import { imageSrc } from '@/lib/imageUrl'
import { mediaShortcuts } from '@/lib/market'
import { useStudioUi } from '@/stores/studioUi'
import { TrailTitle } from '@/components/market/Trail'
import { ToolIcon, toolDesign } from '@/components/ToolIcon'
import { Choice } from './MediaRoutes'
import { useAuthStore } from '@/stores/auth'
import { costCredits } from '@/lib/models'
import { useT } from '@/stores/locale'
import '@/styles/mediaTools.css'
import '@/styles/mediaWorkspace.css'

const toolOrder = new Map(Object.keys(toolDesign).map((id, index) => [id, index]))

type Files = Record<string, FlowValue[]>
const languages = [
  ['english', '英语'],
  ['chinese', '中文'],
  ['japanese', '日语'],
  ['korean', '韩语'],
  ['french', '法语'],
  ['german', '德语'],
  ['spanish', '西班牙语'],
  ['portuguese', '葡萄牙语'],
  ['russian', '俄语'],
  ['italian', '意大利语'],
] as [string, string][]
export default function MediaTools() {
  const q = useMediaTools()
  const [params, setParams] = useSearchParams()
  const selected = params.get('tool')
  const choose = (tool: string) => setParams({ tool }, { replace: true, preventScrollReset: true })
  const tools = [...(q.data?.items || [])].sort(
    (a, b) => (toolOrder.get(a.id) ?? toolOrder.size) - (toolOrder.get(b.id) ?? toolOrder.size),
  )
  const active = selected ? tools.find((t) => t.id === selected) : tools.find((t) => t.available) || tools[0]
  const shortcut = mediaShortcuts.find((s) => s.tool === (selected || active?.id))
  const groups = [false, true].map(video => ({
    value: video ? 'video' : 'image', label: video ? '视频工具' : '图片工具',
    items: tools.filter(t => t.id.startsWith('video_') === video),
  })).filter(group => group.items.length)
  const current = groups.find(group => group.items.includes(active!)) ?? groups[0]
  return (
    <div className="cape">
      <div className="page">
        <TrailTitle title="媒体工具" sub="批量处理商品素材，结果保存在任务中心。">
          <Link className="action" to="/apps">
            <ArrowLeft size={16} />
            应用中心
          </Link>
        </TrailTitle>
        <div className={tools.length ? 'mtx mtx-studio' : 'mtx'}>
          {q.isLoading && <div className="tool-offline" role="status">正在加载媒体工具…</div>}
          {tools.length > 0 && (
            <nav className="mtx-picker" aria-label="选择媒体工具">
              <Segmented aria-label="媒体类型" className="mtx-tabs" size="sm" value={current.value}
                options={groups.map(({ value, label }) => ({
                  value,
                  title: label,
                  icon: value === 'video' ? <Video aria-hidden="true" /> : <ImageIcon aria-hidden="true" />,
                  label: <span className="sr-only">{label}</span>,
                }))}
                onChange={value => {
                  const group = groups.find(g => g.value === value)!
                  if (group !== current) choose((group.items.find(t => t.available) || group.items[0]).id)
                }} />
              <div className="mtx-group">
                {current.items.map(t => (
                  <button key={t.id} aria-pressed={active?.id === t.id} onClick={() => choose(t.id)}>
                    <ToolIcon id={t.id} />{t.name}
                    {!t.available && <small>未开通</small>}
                  </button>
                ))}
              </div>
            </nav>
          )}
          {active?.available ? (
            <RestoreRun app={'media:' + active.id}>{run => {
              if (run && (!run.items[0].inputs?.image?.length || run.graph.nodes[0]?.args?.media_tool !== active.id)) {
                return <RestoreError id={run.id} />
              }
              return <Workbench key={active.id} tool={active} restored={run} refresh={() => void q.refetch()} />
            }}</RestoreRun>
          ) : !q.isLoading && (
            <section className="tool-offline" aria-label="工具状态">
              <div className="offline-mark">
                <ToolIcon id={active?.id ?? selected ?? ''} />
                <LockKeyhole size={13} />
              </div>
              <h2>{q.isError ? '无法加载媒体工具' : (active?.name || shortcut?.title || '媒体工具') + (active ? '暂未开通' : '暂不可用')}</h2>
              <p>{q.isError ? '请检查网络连接后重试。' : active
                ? '当前账号无法使用此工具。可联系管理员开通' + (shortcut ? '，或查看高级表单。' : '。')
                : '工具可能已下线或尚未配置，请刷新状态或联系管理员。'}</p>
              <div className="offline-actions">
                <button className="action" disabled={q.isFetching} onClick={() => void q.refetch()}>
                  <RefreshCw size={15} />{q.isFetching ? '正在刷新…' : '刷新状态'}
                </button>
                {shortcut && <Link className="action primary" to={'/apps/t/' + shortcut.recipe}>打开高级表单<ArrowRight size={15} /></Link>}
              </div>
              {tools.some((t) => t.available) && (
                <div className="offline-options">
                  <small>可用工具</small>
                  {tools.filter((t) => t.available).slice(0, 3).map((t) => (
                    <button key={t.id} onClick={() => choose(t.id)}><ToolIcon id={t.id} />{t.name}</button>
                  ))}
                </div>
              )}
            </section>
          )}
        </div>
      </div>
    </div>
  )
}
function Workbench({ tool, restored, refresh }: { tool: Tool; restored?: FlowRun; refresh: () => void }) {
  const [args] = useState(() => restored ? taskArgs(restored)[restored.graph.nodes[0].ref] : {})
  const t = useT()
  const { id } = tool
  const video = id.startsWith('video_')
  const masked = ['erase', 'fill'].includes(id)
  const single = video || masked
  const [scope] = useSearchParams()
  const [files, replace] = useState<Files>(() => restored ? taskInputs(restored) : {})
  const [readOnly, setReadOnly] = useState(false)
  const [busy, work] = useState(false)
  const [error, fail] = useState('')
  const [language, lang] = useState<string>(args.target_language ?? 'english')
  const [prompt, type] = useState<string>(args.prompt ?? '')
  const [color, tint] = useState<string>(args.color ?? '#ffffff')
  const [side, size] = useState<number>(args.side ?? 1600)
  const [padding, pad] = useState<number>(args.padding ?? 8)
  const [resolution, res] = useState<string>(
    args.resolution ?? (tool.options?.includes(tool.resolution) ? tool.resolution : tool.options?.[0] || ''),
  )
  const [duration, seconds] = useState<number>(args.duration ?? 0)
  const [painted, paint] = useState(false)
  const [brush, diameter] = useState(30)
  const canvas = useRef<HTMLCanvasElement>(null)
  const navigate = useNavigate()
  const [aspect, setAspect] = useState<string>(args.output_aspect ?? 'original')
  const userId = useAuthStore((s) => s.user?.id)
  const original = files.image?.[0]
  const advanced = mediaShortcuts.find((s) => s.tool === id)
  const openAdvanced = () => {
    if (!advanced || busy) return
    if (files.image?.length) {
      const size = resolution.toUpperCase()
      useStudioUi.getState().setPendingForm({
        recipeId: advanced.recipe,
        values: { primary: files.image },
        overrides: { image: size === '2K' || size === '4K' ? { resolution: size } : {} },
        from: '媒体工具',
      })
    }
    navigate('/apps/t/' + advanced.recipe)
  }
  const drawing = useRef(false)
  const changed = () => {
    fail('')
  }
  function stroke(e: PointerEvent<HTMLCanvasElement>, start = false) {
    const c = e.currentTarget,
      b = c.getBoundingClientRect(),
      ctx = c.getContext('2d')!
    if (start) {
      drawing.current = true
      c.setPointerCapture(e.pointerId)
    }
    if (!drawing.current) return
    const x = ((e.clientX - b.left) * c.width) / b.width,
      y = ((e.clientY - b.top) * c.height) / b.height
    if (start) {
      ctx.beginPath()
      ctx.moveTo(x, y)
    }
    ctx.lineCap = 'round'
    ctx.strokeStyle = 'white'
    ctx.lineWidth = (brush * c.width) / b.width
    ctx.lineTo(x, y)
    ctx.stroke()
    paint(true)
    changed()
  }
  useEffect(() => {
    if (!original) paint(false)
  }, [original])
  async function upload(key: string, list: FileList, max: number) {
    if (!list.length) return
    if (list.length > max) {
      fail('最多可选 ' + max + ' 个文件')
      return
    }
    changed()
    work(true)
    try {
      const items: FlowValue[] = []
      for (const file of Array.from(list)) {
        const clip = video && key === 'image'
        if (
          file.size > 20 * 1024 * 1024 ||
          !(clip ? file.type === 'video/mp4' : /^image\/(png|jpeg|webp)$/.test(file.type))
        )
          throw new Error('请检查文件格式和大小，每个文件不超过 20 MB')
        const f = await uploadAsset(file)
        items.push({
          url: f.url,
          label: file.name,
          width: f.width || undefined,
          height: f.height || undefined,
          kind: clip ? 'video' : 'image',
        })
      }
      if (key === 'image') {
        seconds(0)
        paint(false)
      }
      const updated = { ...files, [key]: items }
      if (key === 'image') delete updated.mask
      replace(updated)
    } catch (e) {
      fail((e as Error).message)
    } finally {
      work(false)
    }
  }
  const input = (key: string, label: string, max = 1) => (
    <label
      className={key === 'image' && !original ? 'mtx-drop mtx-zone' : 'mtx-drop'}
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault()
        if (!busy) void upload(key, e.dataTransfer.files, max)
      }}
    >
      {key === 'image' && !original && (
        <>
          <span className="mtx-art">{video ? <Video size={34} /> : <ImagePlus size={34} />}</span>
          <strong>{video ? '拖放视频到这里' : '拖放图片到这里'}</strong>
          <small>{video ? 'MP4 · 最多 20 MB' : 'PNG、JPEG 或 WebP · 每张最多 20 MB'}</small>
        </>
      )}
      <span className={key === 'image' && !original ? 'action primary' : 'row'}>
        <Upload size={17} />
        {label}
      </span>
      <input
        aria-label={label}
        type="file"
        multiple={max > 1}
        accept={key === 'image' && video ? 'video/mp4' : 'image/png,image/jpeg,image/webp'}
        onChange={(e) => {
          if (e.target.files) void upload(key, e.target.files, max)
          e.target.value = ''
        }}
      />
    </label>
  )
  const valid =
    side >= 256 && side <= 4096 && original &&
    (!masked || painted || !!files.mask?.[0]?.url) &&
    (!video || duration > 0) &&
    (id !== 'try_on' || files.reference_images?.length) &&
    (!['scene', 'fill', 'video_erase'].includes(id) || prompt.trim())
  // A dry run prices the input slots. Only upload the user's mask on submission.
  const buildRequest = useMemo(() => (mask?: FlowValue): CreateFlowRun => {
    const bindings = mask ? { ...files, mask: [mask] } : files
    const keys = Object.keys(bindings).filter((k) => bindings[k]?.length)
    return {
      app_id: 'media:' + id,
      title: tool.name,
      bindings,
      graph: {
        version: 1,
        fanout: ['image'],
        slots: keys.map((key) => ({
          key,
          kind: key === 'image' && video ? 'video' : 'image',
          list: key === 'image' || key === 'reference_images',
        })),
        nodes: [
          {
            ref: 'process',
            name: tool.name,
            tool: video ? 'generate_video' : 'edit_image',
            args: {
              media_tool: id,
              output_aspect: aspect,
              resolution,
              prompt,
              color,
              side,
              padding,
              duration,
              target_language: id === 'translate' ? language : undefined,
            },
            inputs: keys.map((k) => ({ arg: k, multi: k === 'reference_images', from: 'slot:' + k })),
          },
        ],
        outputs: { final: 'node:process' },
      },
    }
  }, [files, id, tool.name, video, aspect, resolution, prompt, color, side, padding, duration, language])
  const request = useMemo(() => buildRequest(), [buildRequest])
  const garments = id === 'try_on' ? files.reference_images?.length || 1 : 0
  const unit = tool.unit_prices?.find((p) => p.resolution === resolution && p.garments === garments)
  const count = scope.has('target') ? 1 : files.image?.length || 1
  // Actual video duration can change the available route and ceiling.
  const custom = video && duration > 3
  const videoPrice = useQuery({
    queryKey: ['media-video-price', userId, id, resolution, duration, scope.get('work'), scope.get('target')],
    enabled: !readOnly && custom,
    queryFn: async ({ signal }) => (await estimateFlowRun(request, signal)).estimate,
    staleTime: 60_000,
    refetchOnWindowFocus: false,
    retry: false,
  })
  const quote = custom ? videoPrice.data : unit && {
    total_usd: Math.round(unit.usd * count * 1e6) / 1e6,
    credits: unit.credits * count,
  }
  const estimateError = custom ? videoPrice.error?.message : !unit
    ? id === 'try_on' ? '当前档位不支持此服饰数量，请减少服饰图或切换分辨率。' : '暂无报价，请刷新工具。'
    : ''
  const unitLabel = !original ? video ? '起' : '/张' : ''
  async function run() {
    if (!valid || !quote || busy) return
    work(true)
    fail('')
    try {
      let submission = request
      if (masked && painted) {
        const c = canvas.current!
        const mask = document.createElement('canvas')
        mask.width = c.width
        mask.height = c.height
        const ctx = mask.getContext('2d')!
        ctx.fillStyle = 'black'
        ctx.fillRect(0, 0, c.width, c.height)
        if (files.mask?.[0]?.url) {
          const base = new Image()
          base.crossOrigin = 'anonymous'
          base.src = files.mask[0].url
          await base.decode()
          ctx.drawImage(base, 0, 0, c.width, c.height)
        }
        ctx.drawImage(c, 0, 0)
        const blob = await new Promise<Blob>((resolve, reject) =>
          mask.toBlob((b) => (b ? resolve(b) : reject(new Error('生成遮罩失败')))),
        )
        const f = await uploadAsset(blob, null, 'mask.png')
        submission = buildRequest({ kind: 'image', url: f.url })
      }
      const result = await createFlowRun({ ...submission, max_cost_usd: quote.total_usd })
      navigate('/apps/runs/' + result.id)
    } catch (e) {
      fail((e as Error).message)
      if (custom) void videoPrice.refetch()
      else refresh()
    } finally {
      work(false)
    }
  }
  return (
    <fieldset className="mtx-work" disabled={readOnly || busy} onChange={changed}>
      <AppWorkBar onLock={setReadOnly} app={'media:' + id} title={tool.name} path={'/apps/tools?tool=' + id}
        data={{ files, prompt, language, color, side, padding, resolution, duration, aspect }} restore={v => {
          if (!v.files || !Object.values(v.files).every(Array.isArray)) return
          replace(v.files)
          type(v.prompt || '')
          lang(v.language || 'english')
          tint(v.color || '#ffffff')
          size(v.side || 1600)
          pad(v.padding ?? 8)
          res(v.resolution || '')
          seconds(v.duration || 0)
          setAspect(v.aspect || 'original')
          paint(false)
        }} />
      <div className="mtx-card mtx-stage">
        {input(
          'image',
          video
            ? '选择 MP4 视频'
            : id === 'try_on'
              ? '上传人物照片'
              : single
                ? '选择原图'
                : '选择原图（最多 12 张）',
          single ? 1 : 12,
        )}
        {masked && original ? (
          <>
            <div className="mtx-mask">
              <img src={original.url} alt="原图" />
              {files.mask?.[0]?.url && <img src={files.mask[0].url} alt="" className="absolute inset-0 h-full! w-full mix-blend-screen opacity-70" />}
              <canvas
                ref={canvas}
                width={original.width}
                height={original.height}
                key={original.url}
                onPointerDown={(e) => stroke(e, true)}
                onPointerMove={(e) => stroke(e)}
                onLostPointerCapture={() => (drawing.current = false)}
              />
            </div>
            <div className="row">
              <ScrubField className="min-w-32 flex-1" label="涂抹选区" min={4} max={100} value={brush} suffix="px" onChange={diameter} />
              <button
                className="action"
                onClick={() => {
                  const c = canvas.current!
                  c.getContext('2d')?.clearRect(0, 0, c.width, c.height)
                  paint(false)
                  if (files.mask?.length) replace({ ...files, mask: [] })
                  changed()
                }}
              >
                清除选区
              </button>
            </div>
          </>
        ) : video && original ? (
          <video
            controls
            key={original.url}
            src={original.url}
            onLoadedMetadata={(e) => seconds(Math.max(3, Math.ceil(e.currentTarget.duration)))}
            onError={() => fail('无法读取视频，请使用普通 MP4')}
          />
        ) : original && (
          <div className="mtx-grid">
            {files.image?.map((f) => (
              <img key={f.url} src={imageSrc(f.url, files.image.length === 1 ? 1280 : 480, f.remote_url)} alt={f.label} />
            ))}
          </div>
        )}
      </div>
      <div className="mtx-card mtx-panel">
        <h2><ToolIcon id={id} />{tool.name}</h2>
        {restored && <Link to={'/apps/runs/' + restored.id} className="text-sm underline">返回原任务</Link>}
        {toolDesign[id] && <p>{toolDesign[id][1]}</p>}
        {video && <p>按整秒向上计费，最低 3 秒。</p>}
        {id === 'try_on' && input('reference_images', '选择 1–3 张服饰图', 3)}
        {id === 'video_background' && input('background', '上传替换背景（可选）')}
        {['reference_images', 'background'].map((k) =>
          files[k]?.length ? (
            <div key={k} className="mtx-grid">
              {files[k].map((f) => (
                <img key={f.url} src={imageSrc(f.url, 256, f.remote_url)} alt={f.label} />
              ))}
              <button
                className="action"
                onClick={() => {
                  replace({ ...files, [k]: [] })
                  changed()
                }}
              >
                移除
              </button>
            </div>
          ) : null,
        )}
        <div className="mtx-aspect prop-field">
          {mediaControls.aspect.label}
          <PropertyChoice label={mediaControls.aspect.label} value={aspect} display={mediaControls.aspect.display}
            options={mediaControls.aspect.options.map((v) => ({ value: v, label: v === mediaControls.aspect.display.automatic ? '原比例' : v }))}
            change={(v) => { setAspect(v); changed() }}
          />
          <small>{aspect === 'original' ? video ? '跟随原视频画幅。' : '按每张原图分别匹配。' : '等比适配，必要时补边，不裁切主体。'}</small>
        </div>
        {tool.options && tool.options.length > 1 && (
          <div className="prop-field">
            {['translate', 'try_on', 'watermark'].includes(id) ? '生成分辨率' : '输出分辨率'}
            <PropertyChoice label="输出分辨率" value={resolution} display={mediaControls.resolution.display}
              options={tool.options.map((v) => ({ value: v, label: v.toUpperCase() }))}
              change={(v) => { res(v); changed() }}
            />
          </div>
        )}
        {id === 'translate' && (
          <label>
            目标语言
            <Choice
              label="目标语言"
              value={language}
              options={languages}
              onChange={(v) => {
                lang(v)
                changed()
              }}
            />
          </label>
        )}
        {['color', 'standard'].includes(id) && (
          <div className="mtx-color">
            背景色
            <ColorField background label="背景色" value={color} change={tint} />
          </div>
        )}
        {id === 'standard' && (
          <>
            <label>
              输出长边（256–4096 像素）
              <input type="number" min="256" max="4096" value={side} onChange={(e) => size(+e.target.value)} />
            </label>
            <ScrubField label="四周留白" min={0} max={40} value={padding} suffix="%" onChange={pad} />
          </>
        )}
        {['try_on', 'scene', 'fill', 'video_erase', 'erase'].includes(id) && (
          <label>
            处理说明
            <DraftTextarea
              rows={4}
              value={prompt}
              placeholder={id === 'video_erase' ? '描述要移除的对象和所在位置' : '描述期望效果'}
              onCommit={type}
            />
          </label>
        )}
        {original && <p className="mtx-cost">
          {video ? duration : files.image.length} {video ? '个计费秒' : '张原图'}
        </p>}
        {error && <p role="alert">{error}</p>}
        {estimateError && <p role="alert">{estimateError}</p>}
        <button type="button" className="action primary mtx-submit" aria-live="polite"
          disabled={busy || videoPrice.isFetching || (!estimateError && (!valid || !quote))}
          onClick={() => {
            if (!estimateError) void run()
            else if (custom) void videoPrice.refetch()
            else refresh()
          }}>
          {busy ? '处理中…' : estimateError ? '刷新报价' : '开始处理'}
          {!estimateError && <span className="mtx-price">
            {quote ? t('预计 ' + (quote.credits ?? costCredits(quote.total_usd)) + ' 积分' + unitLabel)
              : '估算中…'}
          </span>}
        </button>
        {advanced && <button type="button" className="action" onClick={openAdvanced}>
          高级参数与画布 <ArrowRight size={15} />
        </button>}
      </div>
    </fieldset>
  )
}
