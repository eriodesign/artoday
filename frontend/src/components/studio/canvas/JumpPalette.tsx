import { useMemo, useRef, useState } from 'react'
import { CornerDownLeft } from 'lucide-react'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { useStudioUi } from '@/stores/studioUi'
import { useT } from '@/stores/locale'
import { visibleElements } from '@/lib/layers'
import { layerDisplayName, layerMatches } from '@/lib/layerSearch'
import { cn } from '@/lib/utils'
import { useFlowView } from '../FlowOverview'
import { focusOnBoard } from '../shell/focus'

const KIND: Record<string, string> = { image: '图片', video: '视频', text: '文本', op: '节点', frame: '画板', film: '影片' }

/** Command-K or slash searches by element name or number. Enter selects and reveals the result. */
export function JumpPalette() {
  const open = useStudioUi((s) => s.jumpOpen)
  // Mounted only while open: the list reads the whole board.
  return open ? <JumpDialog /> : null
}

function JumpDialog() {
  const t = useT()
  const { scoped } = useFlowView()
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const list = useRef<HTMLDivElement>(null)
  const close = () => useStudioUi.getState().setJumpOpen(false)
  // Top layer first, as in the layers panel. Folded steps are included: picking one unfolds it.
  const items = useMemo(() => visibleElements(scoped).filter((el) => el.kind !== 'pending').reverse()
    .map((el) => ({ el, name: layerDisplayName(el) })), [scoped])
  const q = query.trim().toLowerCase()
  // Rank exact names and numbers before prefixes, preserving layer order within each group.
  const results = useMemo(() => {
    const rank = ({ el, name }: { el: { label?: string }; name: string }) => {
      const keys = [name.toLowerCase(), el.label?.toLowerCase()]
      return keys.includes(q) ? 0 : keys.some((k) => k?.startsWith(q)) ? 1 : 2
    }
    const hits = items.filter(({ el, name }) => layerMatches(q, el, name, t(name)))
    return (q ? hits.sort((a, b) => rank(a) - rank(b)) : hits).slice(0, 60)
  }, [items, q, t])
  const index = Math.min(active, Math.max(0, results.length - 1))
  const pick = (id: string) => {
    close()
    focusOnBoard([id])
  }
  const move = (d: number) => {
    if (!results.length) return
    const next = (index + d + results.length) % results.length
    setActive(next)
    list.current?.querySelector<HTMLElement>(`[data-index="${next}"]`)?.scrollIntoView({ block: 'nearest' })
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open) close() }}>
      <DialogContent className="max-w-[min(520px,94vw)] gap-2 p-3">
        <DialogTitle className="sr-only">跳到画布元素</DialogTitle>
        <DialogDescription className="sr-only">输入名字或编号，上下键选择，回车定位</DialogDescription>
        <input
          autoFocus
          value={query}
          onChange={(e) => { setQuery(e.target.value); setActive(0) }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return
            if (e.key === 'ArrowDown') { e.preventDefault(); move(1) }
            else if (e.key === 'ArrowUp') { e.preventDefault(); move(-1) }
            else if (e.key === 'Enter' && results[index]) { e.preventDefault(); pick(results[index].el.id) }
          }}
          role="combobox"
          aria-expanded="true"
          aria-controls="jump-results"
          aria-activedescendant={results[index] ? 'jump-' + results[index].el.id : undefined}
          placeholder="跳到…（名字或编号，如「图3」）"
          className="h-10 w-full rounded-md border border-field-line bg-field px-3 pr-10 text-[13px] outline-none placeholder:text-faint focus:border-mark"
        />
        <div ref={list} id="jump-results" role="listbox" aria-label="画布元素" className="max-h-[min(420px,55vh)] overflow-y-auto">
          {results.map(({ el, name }, i) => (
            <button
              key={el.id}
              id={'jump-' + el.id}
              type="button"
              role="option"
              aria-selected={i === index}
              data-index={i}
              onMouseMove={() => { if (i !== index) setActive(i) }}
              onClick={() => pick(el.id)}
              className={cn('flex h-9 w-full items-center gap-2 rounded-md px-2.5 text-left text-[13px]', i === index && 'bg-panel')}
            >
              <span className="min-w-0 flex-1 truncate" data-i18n-skip="">{name}</span>
              {el.label && el.label !== name && <span className="mono shrink-0 text-mute">{el.label}</span>}
              <span className="shrink-0 text-[11px] text-mute">{KIND[el.kind] ?? el.kind}</span>
              {i === index && <CornerDownLeft className="size-3.5 shrink-0 text-mute" aria-hidden />}
            </button>
          ))}
          {!results.length && <div className="px-2.5 py-6 text-center text-xs text-mute">没有匹配的元素</div>}
        </div>
      </DialogContent>
    </Dialog>
  )
}
