import { useT } from '@/stores/locale'
import { DraftInput } from '@/components/ui/DraftField'
import { AnimatedEmpty } from '@/components/AnimatedEmpty'
import { useEffect, useState, useRef } from 'react'
import { Film, Images, ImagePlus, Search, Trash2, Type, Workflow } from 'lucide-react'
import { OP_CATEGORIES, NODE_LIBRARY, PORT_LABEL, compatibleNodes, portOutput, type OpSpec, type PortKind } from '@/lib/opNodes'
import type { Recipe } from '@/lib/recipes'
import { allRecipes, useRecipeStore } from '@/stores/recipes'

/** Group local nodes that produce final images, layouts or videos under Output. */
const OUTPUT_TOOLS = new Set(['stitch_images', 'fit_canvas', 'concat_video'])

/**
 * Group the library by model calls, final outputs and free local processing. Preserve the original
 * category order within each group.
 */
export function libraryGroups(list: OpSpec[], mask?: 'upstream' | 'downstream'): Array<{ title: string; items: OpSpec[] }> {
  const order = (s: OpSpec) => OP_CATEGORIES.indexOf(s.category)
  const preferred = mask ? list.filter((s) => mask === 'upstream' ? portOutput(s) === 'mask' : s.inputs.some((p) => p.mask)) : []
  const sorted = list.filter((s) => !preferred.includes(s)).sort((a, b) => order(a) - order(b))
  return [
    { title: mask === 'upstream' ? '生成遮罩' : '接收遮罩', items: preferred },
    { title: '模型', items: sorted.filter((s) => !s.free) },
    { title: '输出', items: sorted.filter((s) => s.free && OUTPUT_TOOLS.has(s.tool)) },
    { title: '本地处理', items: sorted.filter((s) => s.free && !OUTPUT_TOOLS.has(s.tool)) },
  ].filter((g) => g.items.length)
}

/**
 * Share a searchable node library across the dock, dropped links and selected assets. When onRecipe is
 * set, also list built-in and personal apps.
 */
export const NODE_INPUTS = [
  { key: 'library', kind: 'image', icon: Images, title: '图片库', desc: '从素材库选择图片' },
  { key: 'image', kind: 'image', icon: ImagePlus, title: '上传图片', desc: '上传图片' },
  { key: 'video', kind: 'video', icon: Film, title: '上传视频', desc: '从本地选择视频' },
  { key: 'text', kind: 'text', icon: Type, title: '文本输入', desc: '文本卡：卖点、文案、提示词' },
] as const

export type NodeInput = typeof NODE_INPUTS[number]['key']

const ROW = 'library-row flex min-h-[34px] w-full items-center gap-2 rounded-md px-1.5 py-1 text-left text-[12.5px] font-medium leading-4 text-editor-text/95 transition-colors hover:bg-panel hover:text-editor-text focus-visible:bg-panel'

export function LibraryInputRow({ input, onPick }: { input: typeof NODE_INPUTS[number]; onPick: (key: NodeInput) => void }) {
  return (
    <button type="button" data-choice data-input={input.key} title={input.desc} onClick={() => onPick(input.key)}
      className={input.key === 'library' ? ROW + ' node-image-input' : ROW}>
      <span className="library-icon" data-port-kind={input.kind}><input.icon /></span>
      {input.title}
    </button>
  )
}

export function LibraryNodeRow({ spec, onClick }: { spec: OpSpec; onClick: () => void }) {
  const output = portOutput(spec)
  return (
    <button type="button" data-choice data-tool={spec.tool} className={ROW} onClick={onClick}
      title={`${spec.category} · ${spec.desc}${spec.free ? ' · 本地处理，不耗额度' : ''}`}>
      <span className="library-icon" data-port-kind={output}><spec.icon /></span>
      <span className="min-w-0 flex-1 text-pretty [overflow-wrap:anywhere]">{spec.title}</span>
      <span className="port-tag" data-port-kind={output}>{PORT_LABEL[output]}</span>
      {spec.free && <span className="shrink-0 text-[10px] font-normal text-mute">免费</span>}
    </button>
  )
}

export function OpPalette({ kinds, onPick, onRecipe, upstream, onSource, onClose, mask }: {
  kinds?: PortKind[]
  mask?: boolean
  upstream?: string
  onPick: (tool: string, port?: string) => void
  onSource?: (kind: NodeInput) => void
  onClose?: () => void
  onRecipe?: (recipe: Recipe) => void
}) {
  const mine = useRecipeStore((s) => s.mine)
  const loaded = useRecipeStore((s) => s.loaded)
  useEffect(() => {
    if (onRecipe && !loaded) void useRecipeStore.getState().load()
  }, [onRecipe, loaded])

  const [q, setQ] = useState('')
  const t = useT()
  const query = q.trim().toLowerCase()
  const match = (...texts: string[]) => !query || texts.some(text => text.toLowerCase().includes(query) || t(text).toLowerCase().includes(query))
  const list = (kinds ? compatibleNodes(NODE_LIBRARY, upstream ? 'upstream' : 'downstream', kinds) : NODE_LIBRARY)
    .filter((s) => match(s.title, s.desc, s.category, s.tool, PORT_LABEL[portOutput(s)]))
  const sources = onSource ? NODE_INPUTS.filter(input =>
    (!kinds || (upstream && kinds.includes(input.kind))) && match(input.title, input.desc, input.kind, PORT_LABEL[input.kind])
  ) : []
  const container = useRef<HTMLDivElement>(null)
  const [active, setActive] = useState(-1)
  const choices = () => Array.from(container.current?.querySelectorAll<HTMLButtonElement>('[data-choice]') ?? [])
  useEffect(() => {
    const controls = choices()
    controls.forEach((b, i) => b.toggleAttribute('data-highlighted', active === i))
    controls[active]?.scrollIntoView({ block: 'nearest' })
  }, [active])
  const sections = libraryGroups(list, mask ? (upstream ? 'upstream' : 'downstream') : undefined)
  const recipes = onRecipe
    ? allRecipes(mine).filter((r) => (!kinds?.length || r.inputs.some((i) => kinds.includes(i.kind))) && match(r.name, r.desc))
    : []
  const groups = [
    { title: '应用', items: recipes.filter((r) => r.builtin) },
    { title: '我的应用', items: recipes.filter((r) => !r.builtin) },
  ].filter((g) => g.items.length)

  return (
    <div ref={container} className="node-palette flex max-h-[min(600px,74vh,var(--palette-height,100vh))] w-[min(300px,calc(100vw-28px))] max-w-full flex-col overflow-hidden bg-sheet p-2" onKeyDown={(e) => {
      if (e.key === 'Escape' && onClose) {
        e.stopPropagation()
        onClose()
      }
    }}>
      {kinds && (
        <div className="flex shrink-0 items-center gap-1.5 px-1 pb-2 text-xs font-[650]">
          {upstream ? '添加上游' : '添加下游'}
          <span className="min-w-0 flex-1 truncate text-mute">{upstream ? '→ ' + upstream : ''}</span>
          {kinds.map((k) => <span className="port-tag" data-port-kind={mask ? 'mask' : k} key={k}>{mask ? '遮罩' : PORT_LABEL[k]}</span>)}
        </div>
      )}
      <label className="mb-1 flex h-[35px] shrink-0 items-center gap-[7px] rounded-md border border-field-line bg-field px-[9px] text-mute focus-within:border-mark">
        <Search className="size-[15px] shrink-0" />
        <DraftInput
          autoFocus
          value={q}
          onCommit={(v) => { setQ(v); setActive(-1) }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229 || e.key === 'Escape') return
            e.stopPropagation()
            const all = choices()
            if (!all.length) return
            if (e.key === 'Enter') {
              e.preventDefault()
              all[Math.max(active, 0)]?.click()
            } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault()
              const next = e.key === 'ArrowDown' ? active + 1 : active <= 0 ? all.length - 1 : active - 1
              setActive(next % all.length)
            }
          }}
          placeholder={onRecipe ? '搜索节点或应用' : kinds ? '搜索可连接的节点' : '搜索节点'}
          className="h-full min-w-0 flex-1 bg-transparent text-[13px] text-editor-text placeholder:text-faint"
        />
      </label>
      <div className="min-h-0 overflow-y-auto overscroll-contain">
        {sources.length > 0 && <section className="grid gap-0.5 pb-1">
          <div className="px-[7px] py-1.5 text-[11px] font-medium text-mute">输入</div>
          {onSource && sources.map(input => <LibraryInputRow key={input.key} input={input} onPick={onSource} />)}
        </section>}
        {sections.map((g) => (
          <div key={g.title}>
            <div className="px-[7px] pb-1 pt-2 text-[11px] font-medium text-mute">{g.title}</div>
            {g.items.map((s) => {
              if (!kinds) return <LibraryNodeRow key={s.tool} spec={s} onClick={() => onPick(s.tool)} />
              const ports = !upstream && kinds?.length === 1 ? s.inputs.filter((p) => p.accepts.includes(kinds[0])) : []
              return (
                <div key={s.tool}>
                  <PaletteRow icon={s.icon} title={s.title} description={s.desc} output={portOutput(s)} free={s.free}
                    onClick={() => onPick(s.tool, (mask && ports.find((p) => p.mask)?.key) || ports[0]?.key)} />
                  {ports.length > 1 && (
                    <div className="flex flex-wrap gap-1 pb-1 pl-[44px]">
                      {ports.map((p) => <button type="button" key={p.key} data-choice title={'连接到' + p.label}
                        onClick={() => onPick(s.tool, p.key)}
                        className="rounded border border-line px-1.5 py-0.5 text-[11px] text-mute hover:border-mark hover:text-mark">{p.label}</button>)}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        ))}
        {!sources.length && !sections.length && !groups.length && <div className="px-2 py-6 text-center text-xs text-mute"><AnimatedEmpty width={94} scene="search" />没有匹配的节点</div>}

        {groups.map((g) => (
          <div key={g.title}>
            <div className="mx-2 my-1.5 h-px bg-line" />
            <div className="px-[7px] pb-1.5 pt-0.5 text-[11px] font-[650] text-mute">{g.title}</div>
            {g.items.map((r) => (
              <div key={r.id} className="group/recipe relative">
                <button
                  type="button"
                  data-choice
                  onClick={() => onRecipe?.(r)}
                  className="flex w-full items-center gap-2.5 rounded-sm px-[7px] py-1.5 text-left hover:bg-panel"
                >
                  <span className="grid size-7 shrink-0 place-items-center rounded-sm border border-line bg-panel">
                    <Workflow className="size-[15px]" />
                  </span>
                  <span className="min-w-0 pr-5">
                    <span className="block truncate text-xs font-[650]">{r.name}</span>
                    <span className="block truncate text-[11px] text-mute">{r.desc}</span>
                  </span>
                </button>
                {!r.builtin && (
                  <button
                    type="button"
                    onClick={() => void useRecipeStore.getState().remove(r)}
                    className="absolute right-1.5 top-1/2 hidden -translate-y-1/2 rounded-xs p-1 text-mute hover:bg-hot/10 hover:text-hot group-hover/recipe:block"
                    title="删除我的应用"
                  >
                    <Trash2 className="size-3" />
                  </button>
                )}
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  )
}

function PaletteRow({ icon: Icon, title, description, output, free, onClick }: {
  icon: OpSpec['icon']
  title: string
  description: string
  output: keyof typeof PORT_LABEL
  free?: boolean
  onClick: () => void
}) {
  return (
    <button type="button" data-choice onClick={onClick}
      className="flex w-full items-center gap-2.5 rounded-sm px-[7px] py-1.5 text-left hover:bg-panel">
      <span className={free ? 'grid size-7 shrink-0 place-items-center rounded-sm border border-line bg-panel text-editor-text' : 'grid size-7 shrink-0 place-items-center rounded-sm bg-onyx text-lime'}>
        <Icon className="size-[15px]" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-1.5 text-xs font-medium">
          {title}
          {free && <span className="rounded-xs border border-line px-1 text-[9px] font-normal text-mute">免费</span>}
          <span className="port-tag ml-auto" data-port-kind={output}>→ {PORT_LABEL[output]}</span>
        </span>
        <span className="block truncate text-[11px] text-mute">{description}</span>
      </span>
    </button>
  )
}
