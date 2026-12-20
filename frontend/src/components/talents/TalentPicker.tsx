import { AnimatedEmpty } from '@/components/AnimatedEmpty'
import { DisplayImage } from '@/components/ui/display-image'
import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { Check, ChevronsUpDown, Plus, UserRound } from 'lucide-react'
import { PickerCard, PickerDialog } from '@/components/ui/picker'
import { SearchInput } from '@/components/ui/search-field'
import { PACK_VIEWS, type Talent } from '@/api/talents'
import { isUsableTalent, useTalentStore, viewCount } from '@/stores/talents'
import { cn } from '@/lib/utils'

// A real talent is usable before a studio front exists: show their source photo instead of a blank card.
export const talentFace = (t: Talent) => t.cover_url || t.views?.source_photo || ''

export function talentMeta(t: Talent) {
  if (t.source === 'real' && !viewCount(t) && t.views?.source_photo) return '真人模特 · 用原始照片'
  return `${t.source === 'real' ? '真人模特' : 'AI 模特'} · ${viewCount(t)}/${PACK_VIEWS.length} 个视角`
}

/**
 * Search active talent in two columns of 153 px previews. Exclude expired or disabled entries, mark
 * selected people and close after onPick.
 */
export function TalentPickerDialog({ open, onOpenChange, selected = [], onPick, desc = '选中的模特会作为身份参考。' }: {
  open: boolean
  onOpenChange: (v: boolean) => void
  selected?: string[]
  onPick: (t: Talent) => void
  desc?: string
}) {
  const list = useTalentStore((s) => s.list)
  const loaded = useTalentStore((s) => s.loaded)
  const [q, setQ] = useState('')
  useEffect(() => {
    if (open) void useTalentStore.getState().load()
  }, [open])
  const usable = useMemo(() => list.filter(isUsableTalent), [list])
  const shown = q.trim() ? usable.filter((t) => t.name.toLowerCase().includes(q.trim().toLowerCase())) : usable

  return (
    <PickerDialog open={open} onOpenChange={onOpenChange} title="选择模特" desc={desc}
      tools={<SearchInput value={q} onChange={setQ} placeholder="搜索模特" />}>
      {loaded && usable.length === 0 ? (
        <div className="rounded-md border border-dashed border-line px-4 py-8 text-center text-xs text-mute">
          <AnimatedEmpty width={110} />模特库里还没有可用的模特
          <Link to="/talents?new=1" onClick={() => onOpenChange(false)} className="mt-2 flex items-center justify-center gap-1 font-[650] text-editor-text"><Plus className="size-3.5" />新建模特</Link>
        </div>
      ) : shown.length === 0 ? (
        <div className="px-4 py-8 text-center text-xs text-mute">{loaded ? <><AnimatedEmpty scene="search" width={105} />没有匹配的模特</> : '正在加载…'}</div>
      ) : (
        <div className="grid grid-cols-2 gap-[7px]">
          {shown.map((t) => {
            const on = selected.includes(t.id)
            return (
              <PickerCard key={t.id} image={talentFace(t)} displayUrl={t.cover_url ? t.cover_display_url : undefined} imageHeight={153} imagePosition="center 22%" title={t.name} meta={talentMeta(t)} selected={on}
                badge={on ? <Check className="size-4 rounded-full bg-lime p-0.5 text-lime-ink" aria-label="已选" /> : undefined}
                onClick={() => { onPick(t); onOpenChange(false) }} />
            )
          })}
        </div>
      )}
    </PickerDialog>
  )
}

/** Shared picker for app forms and canvas talent nodes. Show the current person on the trigger. */
export function TalentPicker({ value, onChange, compact }: { value?: string | number; onChange: (id: string) => void; compact?: boolean }) {
  const list = useTalentStore((s) => s.list)
  const [open, setOpen] = useState(false)
  useEffect(() => {
    void useTalentStore.getState().load()
  }, [])
  // Compare IDs as strings to support legacy numeric IDs and newer public IDs.
  const cur = value ? list.find((t) => t.id === String(value)) : undefined

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className={cn(
          'nodrag flex w-full items-center gap-2.5 rounded-md border border-line bg-sheet text-left transition-colors hover:border-mark',
          compact ? 'h-8 px-1.5 text-[11px]' : 'h-14 px-2 text-[13px]',
        )}
      >
        {cur && talentFace(cur)
          ? <DisplayImage original={talentFace(cur)} displayUrl={cur.cover_url ? cur.cover_display_url : undefined} variant={128} alt="" className={cn('shrink-0 rounded-[3px] object-cover object-top', compact ? 'size-6' : 'h-10 w-[30px]')} />
          : <span className={cn('flex shrink-0 items-center justify-center rounded-[3px] bg-panel text-mute', compact ? 'size-6' : 'size-10')}><UserRound className="size-4" /></span>}
        <span className="min-w-0 flex-1">
          <span className="block truncate font-[650]">{cur ? cur.name : '选择模特'}</span>
          {!compact && cur && <span className="block truncate text-[11px] text-mute">{talentMeta(cur)}</span>}
        </span>
        <ChevronsUpDown className="size-3.5 shrink-0 text-mute" />
      </button>
      <TalentPickerDialog open={open} onOpenChange={setOpen} selected={cur ? [cur.id] : []} onPick={(t) => onChange(t.id)} />
    </>
  )
}
