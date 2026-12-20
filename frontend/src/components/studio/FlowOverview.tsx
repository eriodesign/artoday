import { createContext, useCallback, useContext, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ArrowRight, Check, ChevronLeft, ChevronRight, CircleAlert, Focus, ImageIcon, LayoutGrid, Rows3, Loader2, Maximize2, Search, X } from 'lucide-react'
import { toast } from '@/lib/toast'
import { boardFlows, flowRowLayout, flowStatus, type BoardFlow, type FlowState } from '@/lib/boardFlows'
import { imageSrc } from '@/lib/imageUrl'
import { effectiveHidden, effectiveLocked, frameOwnerMap } from '@/lib/layers'
import { opTitle } from '@/lib/opNodes'
import { cn } from '@/lib/utils'
import { useBoardStore } from '@/stores/board'
import { useStudioUi } from '@/stores/studioUi'
import type { BoardElement } from '@/types/board'

type FocusView = { flow: BoardFlow; existing: Set<string> }
type View = 'board' | 'grid' | FocusView
const pageSize = 36

function useView(project: string) {
  const elements = useBoardStore(s => s.elements)
  const flows = useMemo(() => boardFlows(elements), [elements])
  const key = 'artoday.flowView.' + project
  const [view, setView] = useState<View>(() => {
    let saved
    try { saved = sessionStorage.getItem(key) } catch { /* optional preference */ }
    return flows.length && (saved === 'grid' || (!saved && flows.length >= 24)) ? 'grid' : 'board'
  })
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<'all' | FlowState>('all')
  const [offset, setOffset] = useState(0)
  const scroll = useRef(0)
  const matches = useMemo(() => {
    const term = query.trim().toLowerCase()
    return term ? flows.filter(f => f.search.includes(term)) : flows
  }, [flows, query])
  const filtered = useMemo(() => filter === 'all' ? matches : matches.filter(f => f.status === filter), [matches, filter])
  const page = Math.max(0, Math.min(offset, Math.ceil(filtered.length / pageSize) - 1))
  const focus = typeof view === 'object' ? view : undefined
  // Keep disconnected inputs visible during rewiring. New user-created nodes
  // are editable here too. Background results belong to their own flows.
  const active = focus && (flows.find(f => f.id === focus.flow.id) ?? flows.find(f => f.ids.has(focus.flow.id)))
  const scope = useMemo(() => {
    if (!focus) return
    const ids = new Set([...focus.flow.ids, ...(active?.ids ?? [])])
    const others = new Set<string>()
    for (const el of elements) {
      if (el.kind === 'op' && focus.existing.has(el.id) && !ids.has(el.id)) el.outputIds.forEach(id => others.add(id))
    }
    for (const el of elements) {
      if (focus.existing.has(el.id) || others.has(el.id)) continue
      if (el.kind === 'pending' && el.opId && !ids.has(el.opId)) continue
      ids.add(el.id)
    }
    return ids
  }, [focus, active, elements])
  const targets = useMemo(() => {
    if (view !== 'grid' || (!query.trim() && filter === 'all')) return scope
    const ids = new Set<string>()
    for (const flow of filtered) for (const id of flow.ids) ids.add(id)
    return ids
  }, [scope, view, query, filter, filtered])
  const scoped = useMemo(() => targets ? elements.filter(e => targets.has(e.id)) : elements, [targets, elements])
  const shared = active?.shared ?? focus?.flow.shared
  const selection = useBoardStore(s => s.selectedIds)
  useLayoutEffect(() => {
    if (scope && selection.some(id => !scope.has(id))) {
      useBoardStore.getState().setSelection(selection.filter(id => scope.has(id)))
    }
  }, [scope, selection])
  const go = useCallback((next: 'board' | 'grid' | BoardFlow) => {
    useBoardStore.setState({ selectedIds: [], focusRequest: null })
    useStudioUi.getState().setEditingText(null)
    if (typeof next === 'string') {
      try { sessionStorage.setItem(key, next) } catch { /* optional preference */ }
      setView(next)
    } else {
      setView({ flow: next, existing: new Set(useBoardStore.getState().elements.map(el => el.id)) })
    }
  }, [key])
  // The film desk replaces the board. Return to the full graph, even from a focused flow.
  const filmId = useBoardStore(s => s.filmId)
  useLayoutEffect(() => {
    if (filmId && view !== 'board') {
      setView('board')
      try { sessionStorage.setItem(key, 'board') } catch { /* optional preference */ }
    }
  }, [filmId, key, view])
  const changePage = useCallback((index: number) => {
    scroll.current = 0
    setOffset(index)
  }, [])
  const search = useCallback((next: string) => { setQuery(next); changePage(0) }, [changePage])
  const choose = useCallback((next: FlowState | 'all') => { setFilter(next); changePage(0) }, [changePage])
  // Controls only change with the view. On the full board they stay identical
  // across progress events, so the top bar, sidebar and dock do not re-render.
  const flowCount = flows.length
  const scopedCount = scoped.length
  const current = active ?? focus?.flow
  const grid = view === 'grid'
  const controls = useMemo(() => ({
    grid, go, active: current, scope, shared, targets, page, changePage, search, choose, query, filter, scroll, flowCount, scopedCount,
  }), [grid, go, current, scope, shared, targets, page, changePage, search, choose, query, filter, flowCount, scopedCount])
  const data = useMemo(() => ({ flows, matches, filtered, scoped }), [flows, matches, filtered, scoped])
  return { controls, data }
}

type FlowControls = ReturnType<typeof useView>['controls']
type FlowView = FlowControls & ReturnType<typeof useView>['data']

// Keep the context identity stable when Fast Refresh updates the toolbar and provider separately.
const createFlowContext = () => createContext<FlowView | null>(null)
const createControlsContext = () => createContext<FlowControls | null>(null)
const Context: ReturnType<typeof createFlowContext> = import.meta.hot
  ? (import.meta.hot.data.flowContext ??= createFlowContext())
  : createFlowContext()
const ControlsContext: ReturnType<typeof createControlsContext> = import.meta.hot
  ? (import.meta.hot.data.flowControlsContext ??= createControlsContext())
  : createControlsContext()

export function FlowViewProvider({ project, children }: { project: string; children: ReactNode }) {
  const { controls, data } = useView(project)
  const value = useMemo(() => ({ ...controls, ...data }), [controls, data])
  return <ControlsContext.Provider value={controls}><Context.Provider value={value}>{children}</Context.Provider></ControlsContext.Provider>
}

/** Everything, including the flow list and the scoped elements. Changes with every board edit. */
export function useFlowView() {
  const ctx = useContext(Context)
  if (!ctx) throw new Error('FlowViewProvider missing')
  return ctx
}

/** View state and actions only. Stable across progress events on the full board. */
export function useFlowControls() {
  const ctx = useContext(ControlsContext)
  if (!ctx) throw new Error('FlowViewProvider missing')
  return ctx
}

const button = 'inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-md border border-line bg-sheet px-2.5 text-xs font-medium hover:border-mark/60 disabled:pointer-events-none disabled:opacity-35'
const icon = button + ' w-8 px-0'
const tones: Record<FlowState, string> = {
  idle: 'bg-panel text-mute', awaiting: 'bg-amber-100 text-amber-900', running: 'bg-lime text-neutral-900',
  error: 'bg-red-50 text-red-700', success: 'bg-emerald-50 text-emerald-800',
}

function Thumbnail({ el, fallback }: { el?: BoardElement; fallback: string }) {
  const url = el?.kind === 'image' ? imageSrc(el.url, 256, el.remoteUrl) : el?.kind === 'video' ? imageSrc(el.posterUrl, 256) : undefined
  return <div className="relative flex aspect-[4/5] min-w-0 flex-1 flex-col items-center justify-center gap-1.5 overflow-hidden rounded-md bg-panel text-[11px] text-mute">
    {url ? <img src={url} alt={el?.name || el?.label || fallback} loading="lazy" decoding="async" className="absolute inset-0 size-full object-contain" />
      : el?.kind === 'text' ? <span className="line-clamp-5 px-2">{el.text}</span>
      : <><ImageIcon size={19} strokeWidth={1.4} />{fallback}</>}
  </div>
}

function FlowCard({ flow, open }: { flow: BoardFlow; open: () => void }) {
  const { source, result, status, title, ops, completed } = flow
  const last = ops.find(op => op.status === 'error' || op.status === 'running') ?? ops[ops.length - 1]
  return <button type="button" onClick={open} title={title} className="group min-w-0 rounded-xl border border-line bg-sheet p-2 text-left transition hover:border-mark/60 hover:shadow-sm">
    <div className="relative flex gap-1">
      <Thumbnail el={source} fallback="无原图" />
      <Thumbnail el={result} fallback={status === 'success' ? '查看结果' : flowStatus[status]} />
      <span className="absolute left-1/2 top-1/2 grid size-6 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full border border-line bg-sheet shadow-xs group-hover:bg-lime group-hover:text-neutral-900"><ArrowRight size={13} /></span>
    </div>
    <div className="mt-2.5 flex items-center justify-between gap-2 px-1">
      <span className="truncate text-[13px] font-semibold">{title}</span>
      <span className={cn('inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium', tones[status])}>
        {status === 'running' && <Loader2 size={12} className="animate-spin" />}
        {status === 'success' && <Check size={12} />}
        {status === 'error' && <CircleAlert size={12} />}
        {flowStatus[status]}
      </span>
    </div>
    <div className="mt-1 flex justify-between gap-2 px-1 pb-1 text-[11px] text-mute">
      <span className="truncate">{opTitle(last)}</span><span className="shrink-0 tabular-nums">{completed} / {ops.length} 步</span>
    </div>
  </button>
}

export function FlowSummary({ onPick }: { onPick?: () => void }) {
  const { go, flows, filtered, targets } = useFlowView()
  const done = flows.filter(flow => flow.status === 'success').length
  function arrange() {
    const st = useBoardStore.getState()
    const { patches, count, first } = flowRowLayout(st.elements, filtered)
    if (!count) {
      toast.message('没有可以移动的流程，请检查编组、锁定和运行状态')
      return
    }
    if (Object.keys(patches).length) {
      st.updateMany(patches, { history: true })
      const history = useBoardStore.getState().past.at(-1)
      toast.success('已分行排列 ' + count + ' 条流程', { action: { label: '撤销', onClick: () => {
        if (useBoardStore.getState().session === st.session && useBoardStore.getState().past.at(-1) === history) st.undo()
      } } })
    }
    go('board')
    st.focus(first)
    onPick?.()
  }
  return <div className="space-y-4 p-3 text-xs">
    <div className="space-y-2">
      <h3 className="flex items-center justify-between font-semibold">流程进度<span className="font-mono font-normal text-mute">{done} / {flows.length}</span></h3>
      <div className="h-1.5 overflow-hidden rounded bg-panel"><div className="h-full rounded bg-emerald-500" style={{ width: (done * 100 / (flows.length || 1)) + '%' }} /></div>
      <p className="leading-relaxed text-mute">每张卡片左侧是输入，右侧是结果。点击卡片可单独编辑。</p>
    </div>
    <div className="space-y-2 border-t border-line pt-3">
      <button type="button" className={cn(button, 'w-full')} disabled={!filtered.length} onClick={arrange}>
        <Rows3 size={14} />{targets ? '按筛选结果分行' : '按流程分行排列'}
      </button>
      <p className="text-[11px] leading-relaxed text-mute">将修改画布排版，可撤销。共用素材、锁定、隐藏、编组和运行中的流程保留原位。</p>
      <button type="button" className={cn(button, 'w-full')} onClick={() => { go('board'); onPick?.() }}>查看全部图层</button>
    </div>
  </div>
}

export function FlowOverview() {
  const { go, flows, query, search, matches, filtered, filter, choose, page, changePage, scroll } = useFlowView()
  const list = useRef<HTMLDivElement>(null)
  const pages = Math.ceil(filtered.length / pageSize)
  useLayoutEffect(() => {
    if (list.current) list.current.scrollTop = scroll.current
  }, [page, filter, query, scroll])
  useLayoutEffect(() => {
    function key(e: KeyboardEvent) {
      if (e.defaultPrevented || e.isComposing || e.repeat || document.querySelector('[role="dialog"],[role="alertdialog"],[role="menu"]') ||
        (e.target instanceof Element && e.target.closest('input,textarea,select,[contenteditable]'))) return
      if (e.key === 'Escape' || (e.shiftKey && e.code === 'Digit3' && !e.metaKey && !e.ctrlKey)) {
        e.preventDefault()
        go('board')
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [go])
  return <section className="flex h-full min-w-0 flex-col bg-canvas" aria-label="流程总览">
    <div className="space-y-3 border-b border-line bg-sheet px-4 py-3">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="mr-auto flex items-center gap-2 text-sm font-semibold"><LayoutGrid size={17} />流程总览 <span className="font-mono text-xs text-mute">{flows.length}</span></h2>
        <label className="flex h-8 min-w-0 items-center gap-2 rounded-md border border-line px-2 text-xs text-mute focus-within:border-mark">
          <Search size={14} />
          <input type="search" aria-label="搜索流程" value={query} placeholder="文件名、图层或节点" className="w-36 bg-transparent text-editor-text outline-none" onChange={e => search(e.target.value)} />
        </label>
        <button type="button" className={button} onClick={() => go('board')} title="返回完整画布（Shift + 3）"><Maximize2 size={14} />完整画布</button>
      </div>
      <div className="flex flex-wrap items-center gap-1">
        {(['all', ...Object.keys(flowStatus)] as (FlowState | 'all')[]).map(state => {
          const n = state === 'all' ? matches.length : matches.filter(f => f.status === state).length
          return <button type="button" key={state} aria-pressed={filter === state} onClick={() => choose(state)}
            className={cn('flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs', filter === state ? 'bg-editor-text text-sheet' : 'text-mute hover:bg-panel')}>
            {state === 'all' ? '全部' : flowStatus[state]} <span className="font-mono text-[11px] opacity-75">{n}</span>
          </button>
        })}
        {pages > 1 && <div className="ml-auto flex items-center gap-2 text-xs tabular-nums">
          <button type="button" className={icon} disabled={!page} onClick={() => changePage(page - 1)} aria-label="上一页"><ChevronLeft size={14} /></button>
          {page + 1} / {pages}
          <button type="button" className={icon} disabled={page + 1 >= pages} onClick={() => changePage(page + 1)} aria-label="下一页"><ChevronRight size={14} /></button>
        </div>}
      </div>
    </div>
    <div ref={list} onScroll={e => { scroll.current = e.currentTarget.scrollTop }} className="min-h-0 flex-1 overflow-auto p-4">
      <div className="grid gap-3" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 218px), 1fr))' }}>
        {filtered.slice(page * pageSize, (page + 1) * pageSize).map(f => <FlowCard key={f.id} flow={f} open={() => go(f)} />)}
      </div>
      {!filtered.length && <div className="flex h-full flex-col items-center justify-center gap-3 text-sm text-mute">
        <LayoutGrid size={24} />{flows.length ? '没有符合条件的流程' : '添加处理节点后，就能在这里按流程查看'}
        <button type="button" className={button} onClick={() => flows.length ? (search(''), choose('all')) : go('board')}>{flows.length ? '清空筛选' : '返回画布'}</button>
      </div>}
    </div>
  </section>
}

export function FocusBar() {
  const { active, go, scoped, shared, filtered, changePage, page } = useFlowView()
  function selectFlow() {
    const st = useBoardStore.getState()
    const owners = frameOwnerMap(st.elements)
    const local = scoped.filter(el => !shared?.has(el.id) && el.kind !== 'pending' &&
      !effectiveHidden(el, owners) && !effectiveLocked(el, owners))
    st.setSelection(local.map(el => el.id))
    st.focus(local.map(el => el.id), true)
  }
  if (!active) return null
  const index = filtered.indexOf(active)
  function jump(i: number) {
    if (page !== Math.floor(i / pageSize)) changePage(Math.floor(i / pageSize))
    go(filtered[i])
  }
  return <div className="flex shrink-0 items-center gap-2 border-b border-line bg-sheet px-3 py-2 text-xs max-sm:gap-1 max-sm:px-1">
    <button type="button" className={button} onClick={() => go('grid')}><LayoutGrid size={14} />总览</button>
    <button type="button" className={icon} aria-label="上一条流程" disabled={index <= 0} onClick={() => jump(index - 1)}><ChevronLeft size={15} /></button>
    {index >= 0 && <span className="shrink-0 font-mono text-[11px] text-mute max-sm:hidden">{index + 1} / {filtered.length}</span>}
    <button type="button" className={icon} aria-label="下一条流程" disabled={index < 0 || index + 1 >= filtered.length} onClick={() => jump(index + 1)}><ChevronRight size={15} /></button>
    <strong title={active.title} className="mr-auto truncate">{active.title}</strong>
    {!!shared?.size && <button type="button" title="定位共用素材，编辑会影响引用它的其他流程" className="shrink-0 text-mute hover:text-mark max-md:hidden"
      onClick={() => useBoardStore.getState().focus([...shared])}>共用素材 {shared.size}</button>}
    <button type="button" className={button} onClick={selectFlow}
      title="选择本流程独有的图层，保留共用素材的引用"><Focus size={14} /><span className="max-sm:sr-only">选中流程</span></button>
    <button type="button" className={icon} onClick={() => go('board')} aria-label="返回完整画布" title="返回完整画布"><X size={15} /></button>
  </div>
}
