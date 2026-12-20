import { modelNameForCode, normalizeModels, type Modality } from '@/lib/models'
import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import http from '@/lib/http'
import { toast } from '@/lib/toast'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Check, RotateCw } from 'lucide-react'
import { ToolIcon } from '@/components/ToolIcon'
import { TrailTitle } from '@/components/market/Trail'
import '@/styles/mediaTools.css'
import '@/styles/bmRouting.css'

type Route = {
  id: string
  native: string
  name: string
  enabled: boolean
  primary: string
  fallback: string
  resolution: string
  limit: number
  prompt: string
}
type Model = {
  id: string
  code: string
  channel?: string
  media_tool?: string
  modality: Modality
  estimated_usd: number
  max_seconds?: number
  pricing: {
    ref?: number
    input?: number
    output?: number
    image?: Record<string, number>
    second?: Record<string, number>
  }
}
type Data = { selected?: Record<string, string[]>; items: Route[]; defaults: Route[]; models: Model[] }
export function Choice({
  value,
  options,
  onChange,
  label,
}: {
  value: string
  options: [string, string][]
  onChange: (v: string) => void
  label: string
}) {
  return (
    <Select value={value || '__none'} onValueChange={(v) => onChange(v === '__none' ? '' : v)}>
      <SelectTrigger aria-label={label}>
        <SelectValue placeholder={label} />
      </SelectTrigger>
      <SelectContent className="max-w-[calc(100vw-24px)]">
        {options.map(([id, text]) => (
          <SelectItem key={id} value={id || '__none'}>
            {text}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}
export function MediaRoutes() {
  const q = useQuery({
    queryKey: ['bm-media-routes'],
    queryFn: () => http.get<never, Data>('/bm/media-tools?refresh=1'),
    refetchOnWindowFocus: false,
  })
  const [selectedId, choose] = useState('cutout')
  const [saving, setSaving] = useState(false)
  const [drafts, setDrafts] = useState<Record<string, Route>>({})
  const items = q.data?.items ?? []
  const saved = items.find((x) => x.id === selectedId) ?? items[0]
  const id = saved?.id
  const route = saved && (drafts[id] ?? saved)
  if (!route || !q.data)
    return (
      <button className="action" onClick={() => q.refetch()}>
        {q.isFetching ? '加载中…' : '重新加载工具配置'}
      </button>
    )
  const update = (patch: Partial<Route>) => setDrafts({ ...drafts, [id]: { ...route, ...patch } })
  const reset = () => setDrafts((prev) => {
    const next = { ...prev }
    delete next[id]
    return next
  })
  const video = id.startsWith('video_')
  const general = !route.native || ['try_on', 'translate', 'watermark'].includes(id)
  const seen = new Set<string>()
  const models = (q.data.models ?? []).filter((m) => {
    if (m.modality !== (video ? 'video' : 'image') || seen.has(m.code)) return false
    if (m.media_tool ? m.media_tool !== route.native : !general || m.pricing?.input || m.pricing?.output) return false
    seen.add(m.code)
    return true
  })
  const costs = (m: Model) => {
    const tiers = video ? m.pricing?.second : m.pricing?.image
    const label = tiers
      ? Object.entries(tiers)
          .map(([k, v]) => k.toUpperCase() + ' $' + v)
          .join('　')
      : '$' + m.estimated_usd
    const unit = video ? ' / 秒' : ' / 张'
    const extra = m.pricing?.ref ? '　每张参考图另计 $' + m.pricing.ref : ''
    const limit = video && m.max_seconds ? '　最长 ' + m.max_seconds + ' 秒' : ''
    return label + unit + extra + limit
  }
  const catalog = normalizeModels(q.data.models ?? [])
  const nameOf = (code: string) => modelNameForCode(catalog, code)
  const opts: [string, string][] = models.map((m) => {
    const tiers = Object.values((video ? m.pricing?.second : m.pricing?.image) || {})
    const min = tiers.length ? Math.min(...tiers) : m.estimated_usd
    return [m.code, nameOf(m.code) + ' · $' + min + (tiers.length > 1 ? ' 起' : '') + (video ? ' / 秒' : ' / 张')]
  })
  for (const m of models) {
    if (!m.id || seen.has(m.id)) continue
    seen.add(m.id)
    opts.push([m.id, nameOf(m.id) + ' · 自动'])
  }
  for (const key of [route.primary, route.fallback]) {
    if (key && !opts.some(([k]) => k === key)) opts.push([key, nameOf(key) + ' · 暂不可用'])
  }
  const primary = models.find((x) => x.id === route.primary || x.code === route.primary)
  const fallback = route.fallback && models.find((x) => x.id === route.fallback || x.code === route.fallback)
  const sizes = video
    ? id === 'video_upscale'
      ? ['720p', '1080p', '2k', '4k']
      : ['1080p']
    : id === 'upscale'
      ? ['2k', '4k', '8k']
      : ['1k', '2k', '4k']
  const sizeOptions: [string, string][] = sizes.map((x) => [x, x.toUpperCase()])
  if (id === 'watermark') sizeOptions.unshift(['', '跟随原图（仅原生处理）'])
  async function save() {
    setSaving(true)
    try {
      await http.put('/bm/media-tools', route)
      await q.refetch()
      reset()
      toast.success('工具配置已更新')
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setSaving(false)
    }
  }
  const { selected, defaults } = q.data
  const recommended = defaults.find((x) => x.id === id)
  const active = (r: Route) => !r.enabled ? '已停用'
    : !selected ? nameOf(r.primary) : selected[r.id]?.map(nameOf).join(' → ') || '暂无可用线路'
  const groups = [false, true].map((isVideo) => items.filter((r) => r.id.startsWith('video_') === isVideo))
  return (
    <>
      <TrailTitle title="媒体工具路由" sub="配置图片和视频工具的模型与费用上限。应用沿用节点默认模型。">
        <button className="action" disabled={saving || q.isFetching} onClick={() => q.refetch()}>
          <RotateCw size={16} className={q.isFetching ? 'animate-spin' : ''} />刷新目录
        </button>
      </TrailTitle>
      {q.error && <p role="alert">刷新失败，当前显示上次加载的配置。</p>}
      <div className="br-layout">
        <nav className="sheet br-picker" aria-label="媒体工具">
          <div className="br-tabs">
            {groups.map((group, index) => (
              <button key={index} disabled={saving || !group.length} aria-pressed={Number(video) === index}
                onClick={() => choose(group[0].id)}>
                {index ? '视频' : '图片'}<small>{group.length}</small>
              </button>
            ))}
          </div>
          {groups[Number(video)].map((r) => (
            <button key={r.id} className="br-item" title={active(r)} disabled={saving}
              aria-pressed={id === r.id} onClick={() => choose(r.id)}>
              <ToolIcon id={r.id} />{r.name}
              <small>{drafts[r.id] ? '未保存' : !r.enabled ? '已停用'
                : selected && !selected[r.id]?.length ? '不可用' : r.id === id ? '当前' : ''}</small>
            </button>
          ))}
        </nav>
        <fieldset className="sheet br-editor" disabled={saving} key={id}>
          <div className="br-head">
            <div className="br-identity">
              <span className="br-symbol"><ToolIcon id={id} /></span>
              <div><h2>{route.name}</h2><small>当前线路 · {active(saved)}</small></div>
            </div>
            <label className="row">自动路由
              <input className="switch" type="checkbox" checked={route.enabled} onChange={(e) => update({ enabled: e.target.checked })} />
            </label>
          </div>
          <div className="br-flow">
            <div className="br-step" data-step="1">
              <b>主模型</b>
              <Choice label="主模型" value={route.primary} options={opts} onChange={(primary) => update({ primary })} />
              {primary ? <small>{costs(primary)}</small> : <span role="alert" className="danger">主线路不可用，请检查工具授权或更换模型。</span>}
            </div>
            <div className="br-step" data-step="2">
              <b>备用模型</b>
              <Choice label="备用模型" value={route.fallback} options={[['', '不自动切换'], ...opts]}
                onChange={(fallback) => update({ fallback })} />
              {fallback && <small>{costs(fallback)}</small>}
              {route.fallback && !fallback && <span className="danger" role="alert">备用线路不可用，请更换模型或关闭自动切换。</span>}
              <small>仅在主线路不可用或明确失败时切换。预留按可用线路中较高的报价计算。</small>
            </div>
          </div>
          <div className="br-options">
            <label className="field">单次调用上限（美元）
              <input type="number" step="0.000001" min={0} value={route.limit}
                onChange={(e) => update({ limit: Number(e.target.value) })} />
              <small>0 表示不限额</small>
            </label>
            {(general || id === 'upscale' || id === 'video_upscale') && (
              <div className="field">默认分辨率
                <Choice label="分辨率" value={route.resolution} options={sizeOptions}
                  onChange={(resolution) => update({ resolution })} />
                {general && route.native && <small>仅用于生成线路，原生工具由上游决定。</small>}
              </div>
            )}
          </div>
          {(general || ['fill', 'erase', 'video_erase'].includes(id)) && (
            <label className="field">补充指令
              <textarea rows={3} value={route.prompt} onChange={(e) => update({ prompt: e.target.value })} />
            </label>
          )}
          <div className="br-actions">
            <button className="action" disabled={!recommended} onClick={() => recommended && update(recommended)}>载入推荐值</button>
            <div className="row">
              <button className="action" disabled={!drafts[id]} onClick={reset}>还原</button>
              <button className="action primary" disabled={!drafts[id] || route.limit < 0} onClick={save}>
                <Check size={16} />{saving ? '保存中…' : '保存配置'}
              </button>
            </div>
          </div>
        </fieldset>
      </div>
    </>
  )
}
