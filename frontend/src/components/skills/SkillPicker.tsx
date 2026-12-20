import type { Skill } from '@/api/skills'
import { useT } from '@/stores/locale'
import { AnimatedEmpty } from '@/components/AnimatedEmpty'
import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { BookOpen, Check, Pin, Settings2, Shield, User } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Chip } from '@/components/ui/chip'
import { PickerDialog } from '@/components/ui/picker'
import { SearchInput } from '@/components/ui/search-field'
import { Segmented } from '@/components/ui/segmented'
import { categoryLabel, useSkillsStore } from '@/stores/skills'
import { cn } from '@/lib/utils'

const TRIGGER_LABEL: Record<string, string> = {
  auto: '自动',
  always: '始终生效',
  manual: '手动',
}

/**
 * Attach up to five skills to a canvas conversation or open /skills to manage system and personal skills.
 */
type NodePicker = {
  current?: Pick<Skill, 'slug' | 'version' | 'instructions'>
  onPick: (skill: Skill) => void
}

export function SkillPicker({ className, home, node }: { className?: string; home?: boolean; node?: NodePicker }) {
  const translate = useT()
  const items = useSkillsStore((s) => s.items)
  const categories = useSkillsStore((s) => s.categories)
  const loaded = useSkillsStore((s) => s.loaded)
  const selectedIds = useSkillsStore((s) => s.selectedIds)
  const toggleSelect = useSkillsStore((s) => s.toggleSelect)
  const clearSelected = useSkillsStore((s) => s.clearSelected)

  const [open, setOpen] = useState(false)
  const [scope, setScope] = useState<'all' | 'system' | 'user'>('all')
  const [q, setQ] = useState('')

  useEffect(() => {
    if (open) void useSkillsStore.getState().load(true, true)
  }, [open])

  const enabledItems = useMemo(
    () => items.filter((s) => s.enabled && s.global_enabled && (!node || s.instructions?.trim())),
    [items, node],
  )
  const alwaysCount = useMemo(
    () => enabledItems.filter((s) => s.trigger_mode === 'always').length,
    [enabledItems],
  )

  const filtered = useMemo(() => {
    const kw = q.trim().toLowerCase()
    return enabledItems.filter((s) => {
      if (scope !== 'all' && s.scope !== scope) return false
      if (!kw) return true
      return s.name.toLowerCase().includes(kw) || (s.scope === 'system' && [s.name, s.description, ...s.triggers].some(text => translate(text).toLowerCase().includes(kw)))
        || s.slug.toLowerCase().includes(kw)
        || s.description.toLowerCase().includes(kw)
        || s.triggers.some((t) => t.toLowerCase().includes(kw))
    })
  }, [enabledItems, scope, q, translate])

  const activeCount = node ? 0 : selectedIds.length
  const action = node?.current ? translate('更换技能') : translate('选择技能')

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        title={home || node ? action : activeCount > 0 ? `已挂载 ${activeCount} 个 Skill（输入 / 也可快速调用）` : '挂载 Skill 技能规范（输入 / 也可快速调用）'}
        aria-label={action}
        className={cn(className, activeCount > 0 && 'bg-panel text-mark')}
        data-testid={node ? 'node-skill-trigger' : 'skill-picker-trigger'}
      >
        {!node?.current && <BookOpen />}
        {node ? action : translate('技能')}
        {activeCount > 0 && <span className="mono text-[10px] font-bold text-mark">{activeCount}</span>}
      </button>

      <PickerDialog
        open={open}
        onOpenChange={setOpen}
        title={action}
        desc={node ? translate('指令随画布保存，运行时只追加到此节点的提示词。') : home ? translate('选好技能后添加参考图或输入需求，画布会一起接收。') : '选中的 Skill 会立即指导本轮创作；输入框直接输入 / 也可快捷调用。'}
        tools={(
          <div className="flex w-full flex-wrap items-center gap-2" onKeyDown={(e) => e.stopPropagation()}>
            <SearchInput value={q} onChange={setQ} placeholder={translate('搜索技能')} autoFocus className="min-w-[140px] flex-1 max-sm:basis-full" />
            <Segmented<'all' | 'system' | 'user'>
              aria-label="Skill 作用域"
              size="sm"
              value={scope}
              onChange={setScope}
              options={[
                { value: 'all', label: '全部' },
                { value: 'system', label: '平台' },
                { value: 'user', label: '我的' },
              ]}
            />
          </div>
        )}
        footer={node ? (
          <Link to="/skills" target="_blank" rel="noopener noreferrer" className="flex items-center gap-2 text-xs text-mark">
            <Settings2 size={14} />{translate('管理技能')}
          </Link>
        ) : (
          <div className="flex w-full items-center justify-between gap-2 text-xs">
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2 text-mute">
              <span>已选 {activeCount} / 5{alwaysCount > 0 ? ` · 另有 ${alwaysCount} 个始终生效` : ''}</span>
              {activeCount > 0 && (
                <button type="button" onClick={clearSelected} className="font-[650] text-editor-text hover:text-mark">
                  清空
                </button>
              )}
            </div>
            <Link
              to="/skills"
              onClick={() => setOpen(false)}
              title={translate('管理技能')}
              aria-label={translate('管理技能')}
              className="inline-flex size-9 shrink-0 items-center justify-center rounded-lg text-mute hover:bg-panel hover:text-mark"
            >
              <Settings2 className="size-4" />
            </Link>
            <Button type="button" data-testid="skill-picker-done" onClick={() => setOpen(false)}>
              {translate('完成')}
            </Button>
          </div>
        )}
      >
        <div className="grid gap-[7px]" onKeyDown={(e) => e.stopPropagation()}>
          {loaded && filtered.length === 0 && (
            <div className="rounded-md border border-dashed border-line px-4 py-8 text-center text-xs text-mute">
              <AnimatedEmpty width={114} scene={q ? 'search' : 'folder'} />{q ? '没有匹配的 Skill' : '暂无已启用的 Skill，可前往「Skill 技能库」启用或新建。'}
            </div>
          )}
          {filtered.map((sk) => {
            const selected = node
              ? node.current?.slug === sk.slug && node.current.version === sk.version && node.current.instructions === sk.instructions
              : selectedIds.includes(sk.id)
            const isAlways = sk.trigger_mode === 'always'
            return (
              <button
                key={sk.id}
                type="button"
                aria-pressed={selected}
                disabled={!selected && activeCount >= 5}
                onClick={() => {
                  if (!node) return toggleSelect(sk.id)
                  if (!selected) node.onPick(sk)
                  setOpen(false)
                }}
                className={cn(
                  'group flex w-full items-start gap-2.5 rounded-lg border p-2.5 text-left transition-colors',
                  selected ? 'border-mark bg-panel' : 'border-line bg-sheet hover:border-mark/60',
                )}
              >
                <span
                  className={cn(
                    'mt-0.5 grid size-4 shrink-0 place-items-center border transition-colors',
                    node ? 'rounded-full' : 'rounded-xs',
                    selected ? 'border-mark bg-mark text-canvas' : 'border-line bg-canvas text-transparent',
                  )}
                >
                  <Check className="size-3" />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[13px] font-[680] text-editor-text">{sk.name}</span>
                    <code className="mono text-[11px] text-mute">/{sk.slug}</code>
                    {sk.pinned && <Pin className="size-3 text-mark" />}
                    <Chip tone="panel" className="ml-auto px-1.5 py-0 text-[10px]">
                      {sk.scope === 'system' ? <><Shield />平台</> : <><User />我的</>}
                    </Chip>
                    {node ? <span className="text-xs tabular-nums text-mute">v{sk.version}</span> :
                      <Chip tone={isAlways ? 'live' : 'default'} className="px-1.5 py-0 text-[10px]">
                        {TRIGGER_LABEL[sk.trigger_mode] ?? '自动'}
                      </Chip>}
                  </div>
                  {sk.description && (
                    <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-mute">{sk.description}</p>
                  )}
                  <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[10px] text-faint">
                    <span>{categoryLabel(sk.category, categories)}</span>
                    {sk.triggers.slice(0, 4).map((t) => (
                      <span key={t} className="rounded-xs bg-panel px-1.5 py-0.5 text-mute">{t}</span>
                    ))}
                  </div>
                </div>
              </button>
            )
          })}
        </div>
      </PickerDialog>
    </>
  )
}
