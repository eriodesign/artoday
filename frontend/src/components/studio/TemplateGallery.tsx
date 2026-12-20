import { DraftInput } from '@/components/ui/DraftField'
import { AnimatedEmpty } from '@/components/AnimatedEmpty'
import { useEffect, useMemo, useState } from 'react'
import { Search, ChevronRight, Workflow } from 'lucide-react'
import { Segmented } from '@/components/ui/segmented'
import { AppCard } from '@/components/AppCard'
import { recipeEntry } from '@/lib/appCatalog'
import { TEMPLATE_CATEGORIES, type Recipe, type TemplateCategory } from '@/lib/recipes'
import { allRecipes, useRecipeStore } from '@/stores/recipes'
import { cn } from '@/lib/utils'

export { recipeCost } from '@/components/TemplateCard'

/**
 * Shared canvas and workflow app picker. Group built-in apps by category and open a form on selection.
 * limit truncates the initial home page list until expanded.
 */
export function TemplateGallery({ onPick, compact, limit }: { onPick: (r: Recipe) => void; compact?: boolean; limit?: number }) {
  const mine = useRecipeStore((s) => s.mine)
  const loaded = useRecipeStore((s) => s.loaded)
  useEffect(() => { if (!loaded) void useRecipeStore.getState().load() }, [loaded])
  const [cat, setCat] = useState<TemplateCategory | '全部'>('全部')
  const [q, setQ] = useState('')
  const [expanded, setExpanded] = useState(false)
  const list = useMemo(() => allRecipes(mine).map((r) => ({ ...r, category: r.builtin ? r.category ?? '流程工具' : '我的应用' as TemplateCategory })), [mine])
  const cats = TEMPLATE_CATEGORIES.filter((c) => list.some((r) => r.category === c))
  const kw = q.trim().toLowerCase()
  const matched = list.filter((r) => (cat === '全部' || r.category === cat) && (!kw || `${r.name}${r.desc}`.toLowerCase().includes(kw)))
  const capped = limit && !expanded && !kw && cat === '全部' ? matched.slice(0, limit) : matched

  return (
    <div className={cn('flex flex-col', compact ? 'max-h-[min(680px,76vh)] w-full' : 'w-full')}>
      <div className={cn('flex flex-wrap items-center gap-2', compact ? 'border-b border-line px-[18px] pb-3 pt-1' : 'pb-4')}>
        <div className="min-w-0 max-w-full overflow-x-auto">
          <Segmented<TemplateCategory | '全部'> aria-label="应用分类" value={cat} onChange={setCat} options={[{ value: '全部', label: '全部' }, ...cats.map((c) => ({ value: c, label: c }))]} />
        </div>
        <label className="ml-auto flex h-[33px] w-44 items-center gap-[7px] rounded-md border border-line bg-panel px-[9px] text-mute focus-within:border-mark">
          <Search className="size-[15px] shrink-0" />
          <DraftInput value={q} onCommit={setQ} onKeyDown={(e) => e.stopPropagation()} placeholder="搜索应用" className="min-w-0 flex-1 bg-transparent text-[13px] text-editor-text placeholder:text-faint" />
        </label>
      </div>
      <div className={cn('grid gap-3', compact ? 'min-h-0 flex-1 auto-rows-max grid-cols-1 gap-2.5 overflow-y-auto px-[18px] py-3 sm:grid-cols-2' : 'grid-cols-1 min-[480px]:grid-cols-2 lg:grid-cols-3')}>
        {capped.map((r) => compact ? (
          <button key={r.id} type="button" onClick={() => onPick(r)}
            className="group flex min-w-0 items-center gap-3 rounded-xl border border-line bg-sheet p-2 text-left transition-colors hover:border-mark hover:bg-panel">
            {r.marketForm
              ? <img src={'/market/' + r.id + '-cover-sm.webp'} alt="" className="size-16 shrink-0 rounded-lg object-cover" decoding="async" />
              : <span className="grid size-16 shrink-0 place-items-center rounded-lg bg-panel text-mute"><Workflow size={22} /></span>}
            <span className="grid min-w-0 flex-1 gap-1">
              <strong className="truncate text-[14px] font-[650]">{r.name}</strong>
              <span className="line-clamp-2 text-xs leading-[1.45] text-mute">{r.desc || '我的应用'}</span>
            </span>
            <ChevronRight size={15} className="shrink-0 text-faint group-hover:text-editor-text" />
          </button>
        ) : <AppCard key={r.id} app={recipeEntry(r)} onClick={() => onPick(r)} />)}
        {matched.length === 0 && <div className="col-span-full p-6 text-center text-[13px] text-mute"><AnimatedEmpty width={94} scene="search" />没有匹配的应用</div>}
      </div>
      {capped.length < matched.length && (
        <button type="button" onClick={() => setExpanded(true)} className="mt-4 self-start text-[13px] font-[650] text-editor-text underline decoration-line underline-offset-4 hover:decoration-editor-text">
          显示全部 {matched.length} 个应用
        </button>
      )}
      {compact && <p className="border-t border-line px-[18px] py-2.5 text-xs leading-relaxed text-mute">可先添加流程调整参数，确认预计积分后再运行。</p>}
    </div>
  )
}
