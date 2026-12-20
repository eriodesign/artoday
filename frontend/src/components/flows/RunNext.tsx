import { GenerationLoading } from '@/components/ui/GenerationLoading'
import { imageSrc } from '@/lib/imageUrl'
import { useEffect, useMemo, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { LayoutGrid, Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { CatalogLinks, CatalogTile, CoverPanel, PanelHead } from '@/components/ui/cover'
import { createFlowRun, listFlowRuns, type FlowRun, type FlowRunSummary, type FlowValue } from '@/api/flows'
import type { ServerGraph } from '@/lib/flowGraph'
import { formSpecs } from '@/lib/marketKit'
import { findApp, type AppEntry } from '@/lib/appCatalog'
import { panoramaScenes } from '@/lib/storyFrames'
import { prefillTemplate } from '@/lib/templateApp'
import { estimateTool } from '@/lib/cost'
import { formatCost } from '@/lib/models'
import { cleanError } from '@/lib/brand'
import { toast } from '@/lib/toast'
import { allRecipes, useRecipeStore } from '@/stores/recipes'
import { useStudioUi } from '@/stores/studioUi'
import { cn } from '@/lib/utils'

// Single-instruction edits.
// Create a one-step server edit for the selected result and attach the new version below it. Keep the original intact.

export const QUICK_EDIT_APP = 'quick-edit'
const QUICK_IDEAS = ['背景换成纯白', '去掉画面里的文字和水印', '光线更明亮通透', '让模特表情更自然', '整体色调更暖', '商品更清晰、细节更锐利']

// In live tests, asking for a beige background sometimes changed the framing or reduced the output to 1440 px.
// Marketplaces may require a 2000 px square. Preserve composition unless the user asks to change framing, proportions or distance.
// Match the original resolution tier (2K from 1800 px and 4K from 3000 px), then resize locally to the exact source dimensions.
const FRAMING_WORDS = /构图|取景|比例|裁|放大|缩小|拉远|拉近|全身|半身|特写|横版|竖版|方图|\d+\s*[:：]\s*\d+/
export function quickEditGraph(instruction: string, source?: { width?: number; height?: number }): ServerGraph {
  const text = FRAMING_WORDS.test(instruction) ? instruction : `${instruction.replace(/[。.\s]+$/, '')}。其余保持不变：构图、取景、画面比例和主体的大小、位置都和原图完全一样，不要放大或重新裁切。`
  const keepFrame = text !== instruction
  const long = Math.max(source?.width ?? 0, source?.height ?? 0)
  const resolution = long >= 3000 ? '4K' : long >= 1800 ? '2K' : 'auto'
  const restore = keepFrame && !!source?.width && !!source?.height
  return {
    version: 1,
    slots: [{ key: 'image', kind: 'image', list: true, label: '要改的图' }],
    fanout: ['image'],
    nodes: [
      { ref: 'e1', tool: 'edit_image', name: '一句话修改', args: { mode: 'edit', instruction: text, resolution }, inputs: [{ arg: 'image', from: 'slot:image' }] },
      ...(restore ? [{ ref: 'r1', tool: 'transform_image', name: '恢复原尺寸', args: { operation: 'resize', width: source!.width, height: source!.height }, inputs: [{ arg: 'image', from: 'node:e1' }] }] : []),
    ],
    outputs: { final: restore ? 'node:r1' : 'node:e1' },
  }
}

export function QuickEditDialog({ run, index, value, open, onOpenChange, onCreated, initialText }: {
  initialText?: string
  run: FlowRun
  index: number
  value: FlowValue
  open: boolean
  onOpenChange: (o: boolean) => void
  onCreated: () => void
}) {
  const [text, setText] = useState(initialText ?? '')
  const [busy, setBusy] = useState(false)
  const cost = estimateTool('edit_image', { mode: 'edit' })
  const submit = async () => {
    if (!text.trim() || !value.url) return
    setBusy(true)
    try {
      await createFlowRun({
        app_id: QUICK_EDIT_APP,
        title: `一句话修改 · ${run.title.replace(/^组图换模特 · /, '')} 第 ${index + 1} 张`,
        graph: quickEditGraph(text.trim(), value),
        bindings: { image: [{ kind: 'image', url: value.url, width: value.width, height: value.height }] },
        meta: { source_run: run.id, source_item: index, source_url: value.url, instruction: text.trim(), recipe_name: '一句话修改' },
      })
      toast.success('已开始修改，好了会出现在这张下面')
      setText('')
      onOpenChange(false)
      onCreated()
    } catch (err: any) {
      toast.error(cleanError(err?.response?.data?.data?.message || err?.message) || '没能开始')
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-[640px]">
        <DialogHeader>
          <DialogTitle>一句话修改第 {index + 1} 张</DialogTitle>
          <DialogDescription>说清楚想改哪里，其余保持不变。改好的图作为新版本放在这张下面，原结果不动。</DialogDescription>
        </DialogHeader>
        <div className="grid gap-4 sm:grid-cols-[140px_minmax(0,1fr)]">
          {value.url && <img src={imageSrc(value.url, 480)} alt="" className="rounded-[3px] aspect-3/4 w-full bg-panel object-cover" />}
          <div className="flex min-w-0 flex-col gap-2.5">
            <textarea autoFocus rows={4} value={text} onChange={(e) => setText(e.target.value)} placeholder="例如：背景换成浅米色，去掉右下角的文字"
              onKeyDown={(e) => { if (!e.nativeEvent.isComposing && e.keyCode !== 229 && e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void submit() }}
              className="w-full resize-none rounded-md border border-field-line bg-field px-2.5 py-2 text-[13px] leading-[1.6] outline-none placeholder:text-faint focus:border-mark" />
            <div className="flex flex-wrap gap-1.5">
              {QUICK_IDEAS.map((t) => (
                <button key={t} type="button" onClick={() => setText((v) => (v.trim() ? `${v.trim()}，${t}` : t))}
                  className="rounded-sm border border-line px-[7px] py-[3px] text-[11px] font-[620] leading-[17px] text-mute hover:border-mark hover:text-editor-text">{t}</button>
              ))}
            </div>
          </div>
        </div>
        <div className="flex items-center gap-3 pt-1">
          <span className="text-xs text-mute">预计 {formatCost(cost.usd)} · 1 次改图 · 约 1–2 分钟 · 尺寸和原图一样</span>
          <span className="ml-auto flex gap-2">
            <Button variant="outline" onClick={() => onOpenChange(false)}>取消</Button>
            <Button disabled={busy || !text.trim()} onClick={() => void submit()}>{busy && <Loader2 className="animate-spin" />}开始修改</Button>
          </span>
        </div>
      </DialogContent>
    </Dialog>
  )
}

/** Look up edit versions for each output by meta.source_run and source_item. */
export function useQuickEdits(runId: string) {
  const [list, setList] = useState<FlowRunSummary[]>([])
  const load = () => listFlowRuns({ app_id: QUICK_EDIT_APP, limit: 60 }).then((all) => setList(all.filter((r) => r.meta?.source_run === runId))).catch(() => {})
  useEffect(() => {
    void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runId])
  const hasActive = list.some((r) => r.status === 'queued' || r.status === 'running')
  // Poll every four seconds while edits are active. Depend only on hasActive to avoid recreating the timer on refresh.
  useEffect(() => {
    if (!hasActive) return
    const t = window.setInterval(() => { if (!document.hidden) void load() }, 4000)
    const onVisible = () => { if (!document.hidden) void load() }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      window.clearInterval(t)
      document.removeEventListener('visibilitychange', onVisible)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasActive, runId])
  return { edits: list, reload: load }
}

export function QuickEditVersions({ edits, onPreview }: { edits: FlowRunSummary[]; onPreview: (url: string) => void }) {
  if (!edits.length) return null
  return (
    <div className="mt-1">
      <div className="text-[11px] font-[650] text-mute">修改版本</div>
      <div className="mt-1.5 flex flex-wrap gap-2">
        {[...edits].reverse().map((r, i) => {
          const url = r.preview?.[0]
          const busy = r.status === 'queued' || r.status === 'running'
          return (
            <div key={r.id} className="w-[84px]" data-quick-edit>
              {url ? (
                <button type="button" onClick={() => onPreview(url)} className="block w-full"><img src={imageSrc(url, 480)} alt="" className="rounded-[3px] aspect-3/4 w-full bg-panel object-cover" /></button>
              ) : (
                <Link to={`/apps/runs/${r.id}`} className={cn('flex aspect-3/4 w-full items-center justify-center overflow-hidden rounded-[3px] text-[11px]', busy ? 'bg-panel text-mute' : 'bg-panel text-hot')}>
                  {busy ? <GenerationLoading compact label={r.status === 'running' ? '正在生成' : '排队中'} /> : '失败'}
                </Link>
              )}
              <div className="mt-1 line-clamp-2 text-[11px] leading-[1.4] text-mute" title={String(r.meta?.instruction ?? '')}>v{i + 2} · {String(r.meta?.instruction ?? '')}</div>
            </div>
          )
        })}
      </div>
    </div>
  )
}

// Continue with another app.
// Recommend a common next step and populate its form with the current outputs.

const NEXT_BY_APP: Record<string, string[]> = {
  story_frames: ['tone_curve', 'single', 'sticker_studio'],
  panorama: ['story_frames', 'tone_curve', 'single'],
  tone_curve: ['single', 'product_views', 'product_poster'],
  sketch_render: ['product_views', 'material_study', 'sticker_studio'],
  product_views: ['single', 'product_detail', 'product_poster'],
  sticker_studio: ['batch_cutout', 'single', 'product_poster'],
  product_retouch: ['product_recolor', 'label_retype', 'product_detail'],
  label_retype: ['product_retouch', 'product_main', 'product_poster'],
  material_study: ['product_views', 'product_main', 'sku'],
  product_recolor: ['sku', 'product_main', 'promo_banner'],
  garment_flatlay: ['garment_visual', 'garment_detail', 'product_recolor'],
  product_main: ['product_detail', 'sku', 'promo_banner'],
  garment_visual: ['garment_detail', 'buyer_show', 'product_main'],
  garment_detail: ['single', 'product_main', 'promo_banner'],
  product_detail: ['product_main', 'single', 'promo_banner'],
  product_poster: ['single', 'product_main', 'promo_banner'],
  promo_banner: ['single', 'product_main', 'sku'],
}
const NEXT_DEFAULT = ['product_main', 'product_detail', 'promo_banner']

export function startPanoramaStory(run: FlowRun, navigate: ReturnType<typeof useNavigate>) {
  const images = run.items.flatMap(item => item.review_status === 'rejected' ? [] : item.final ?? [])
    .filter(v => v.kind === 'image' && v.url)
  if (!images.length) return
  const prefill = panoramaScenes(images, run.meta?.input?.aspectRatio)
  useStudioUi.getState().setPendingForm({ recipeId: 'story_frames', ...prefill, from: '全景取景' })
  navigate('/apps/t/story_frames')
}

export function NextApps({ run, compact }: { run: FlowRun; compact?: boolean }) {
  const navigate = useNavigate()
  const mine = useRecipeStore((s) => s.mine)
  useEffect(() => { if (!useRecipeStore.getState().loaded) void useRecipeStore.getState().load() }, [])
  // Prefer approved results. If none have been reviewed, use those without a rejection.
  const images = useMemo(() => {
    const ok = run.items.filter((i) => i.review_status === 'approved')
    const pool = ok.length ? ok : run.items.filter((i) => i.review_status !== 'rejected' && (i.status === 'done' || i.status === 'needs_review'))
    return pool.flatMap((i) => i.final ?? []).filter((v) => v.kind === 'image' && v.url)
  }, [run.items])
  const appId = run.app_id.replace(/^(?:market|tpl):/, '')
  const apps = useMemo(() => {
    const recipes = allRecipes(mine)
    return (NEXT_BY_APP[appId] ?? NEXT_DEFAULT).filter((id) => id !== appId)
      .map((id) => findApp(recipes, id)).filter((a): a is AppEntry => !!a?.run && !!a.recipe).slice(0, 3)
  }, [appId, mine])
  if (!images.length || !apps.length) return null

  const start = (app: AppEntry) => {
    if (appId === 'panorama' && app.id === 'story_frames') return startPanoramaStory(run, navigate)
    const pre = prefillTemplate(app.recipe!, images.map((v) => ({ url: v.url!, width: v.width, height: v.height, label: v.label })), '', {})
    useStudioUi.getState().setPendingForm({ recipeId: app.recipe!.id, values: pre.values as any, overrides: pre.overrides, from: '上一步结果' })
    navigate(`/apps/t/${encodeURIComponent(app.recipe!.id)}`)
  }
  return (
    <CoverPanel data-name="接着做" className={compact ? 'mk-next' : undefined}>
      <PanelHead title="接着做" right={<span className="text-xs text-mute">{images.length} 张{run.items.some((i) => i.review_status === 'approved') ? '已通过的' : ''}结果可用</span>} />
      <div className="p-[13px]" data-next-apps>
        <CatalogLinks className={compact ? 'mk-next-links' : 'min-[59.375rem]:grid-cols-1'}>
          {apps.map((a) => {
            const limit = appId === 'panorama' && a.id === 'story_frames' ? 6 : formSpecs.get(a.id)?.assets.find((s) => s.zone === 'primary')?.max ?? images.length
            const count = images.length > limit ? '前 ' + limit : images.length
            return <CatalogTile key={a.id} thumb={a.example?.outputs[0] ?? null} icon={<LayoutGrid />}
              title={a.title} meta={'带入 ' + count + ' 张' + (compact ? '' : ' · ' + (a.outputsText || a.desc))} onClick={() => start(a)} />
          })}
        </CatalogLinks>
      </div>
    </CoverPanel>
  )
}
