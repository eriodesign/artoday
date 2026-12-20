import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronDown, ChevronRight, MoreHorizontal, Pin, PinOff, Workflow } from 'lucide-react'
import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import { videoEntries, type VideoEntry } from '@/components/video/entries'
import { appCatalog } from '@/lib/appCatalog'
import http from '@/lib/http'
import { editorGroups } from '@/lib/marketEditor'
import { toast } from '@/lib/toast'
import { useMediaQuery } from '@/lib/useMediaQuery'
import { useAuthStore } from '@/stores/auth'
import { useT } from '@/stores/locale'
import { allRecipes, useRecipeStore } from '@/stores/recipes'
import { Photo, trailApps } from './Trail'
import { VideoProjectDialog } from './VideoProjectDialog'
import './appPins.css'

type Shortcut = { id: string; title: string; picture?: string | number; icon?: any } & ({ to: string } | { video: VideoEntry })
type PinList = { ids: string[] }
const TouchMode = createContext(false)
const Pins = createContext<{
  entries: Shortcut[]
  pinnedSet: Set<string>
  pending: Set<string>
  toggle: (id: string) => void
  choose: (entry: VideoEntry) => void
} | null>(null)

async function writePin(id: string, pinned: boolean, signal?: AbortSignal) {
  const result = await http.put<never, { pinned: boolean }>('/me/app-pins', { id, pinned }, { signal, working: false })
  if (result.pinned !== pinned) throw new Error('app_pin_not_confirmed')
}

// Legacy favorites were per browser and account. Import only on that account's
// authenticated read. A failed or aborted write stays on disk for the next visit.
async function loadPins(account: string, signal: AbortSignal): Promise<PinList> {
  const current = await http.get<never, PinList>('/me/app-pins', { signal })
  const key = 'creator.market.favorites.' + account
  let raw, saved: unknown
  try {
    raw = localStorage.getItem(key)
    if (!raw) return current
    saved = JSON.parse(raw)
  } catch { return current }
  if (!Array.isArray(saved)) return current
  const ids = new Set(current.ids)
  const missing = [...new Set(saved)].filter((id): id is string =>
    typeof id === 'string' && id.length <= 128 && /^(video:|\/apps\/edit\/)?[a-zA-Z0-9_-]+$/.test(id) && !ids.has(id))
  for (const id of missing.reverse()) {
    if (signal.aborted || useAuthStore.getState().user?.id !== account) return current
    try {
      await writePin(id, true, signal)
      current.ids.unshift(id)
      ids.add(id)
    } catch { break }
  }
  try {
    if (!signal.aborted && localStorage.getItem(key) === raw) {
      const remaining = saved.filter(id => !ids.has(id))
      if (remaining.length) localStorage.setItem(key, JSON.stringify(remaining))
      else localStorage.removeItem(key)
    }
  } catch { /* The next read will deduplicate already imported ids. */ }
  return current
}

export function usePinnedIds() {
  return useContext(Pins)?.entries.map(entry => entry.id) ?? []
}

export function AppPinsProvider({ children }: { children: ReactNode }) {
  const t = useT()
  const touch = useMediaQuery('(hover: none)')
  const account = useAuthStore(s => s.user?.id)
  const mine = useRecipeStore(s => s.mine)
  const client = useQueryClient()
  const queryKey = ['app-pins', account]
  const { data } = useQuery({
    queryKey,
    enabled: !!account,
    queryFn: ({ signal }) => loadPins(account!, signal),
    retry: 1,
  })
  const [choice, choose] = useState<VideoEntry>()
  const [pending, setPending] = useState(new Set<string>())
  const inflight = useRef(new Set<string>())
  useEffect(() => {
    const store = useRecipeStore.getState()
    if (!store.loaded && data?.ids.some(id => id.startsWith('tpl_'))) void store.load()
  }, [data])

  // Only follow known catalogue destinations. Private or retired entries may disappear.
  const entries = useMemo(() => {
    if (!data?.ids.length) return []
    const byId = new Map<string, Shortcut>()
    for (const app of appCatalog(allRecipes(mine))) {
      const entry = trailApps.get(app.id)
      const picture = (entry ?? trailApps.get(app.recipe?.sourceAppId ?? ''))?.picture
      byId.set(app.id, { id: app.id, to: app.intro, title: entry?.title ?? app.title, picture })
    }
    for (const group of editorGroups('')) for (const link of group.links) {
      byId.set(link.to, { id: link.to, to: link.to, title: link.title, picture: group.picture })
    }
    for (const video of videoEntries(t)) {
      const id = 'video:' + video.id
      byId.set(id, 'route' in video && video.route
        ? { id, to: video.route, title: video.title, icon: video.icon }
        : { id, title: video.title, video })
    }
    return data.ids.flatMap(id => byId.get(id) ?? [])
  }, [data, mine, t])

  async function toggle(id: string) {
    if (!data || inflight.current.has(id)) return
    const pinned = !data.ids.includes(id)
    inflight.current.add(id)
    setPending(new Set(inflight.current))
    try {
      await writePin(id, pinned)
      if (account !== useAuthStore.getState().user?.id) return
      await client.cancelQueries({ queryKey })
      client.setQueryData<PinList>(queryKey, current => {
        const ids = (current ?? data).ids.filter(key => key !== id)
        return { ids: pinned ? [id, ...ids] : ids }
      })
      toast.success(t(pinned ? '已添加到我的常用' : '已从我的常用移除'))
    } catch {
      toast.error(t('更新常用应用失败，请重试'))
    } finally {
      inflight.current.delete(id)
      setPending(new Set(inflight.current))
    }
  }

  const pinnedSet = useMemo(() => new Set(entries.map((entry) => entry.id)), [entries])
  const contextValue = useMemo(
    () => (data ? { entries, pinnedSet, pending, toggle, choose } : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [data, entries, pinnedSet, pending],
  )

  return <Pins.Provider value={contextValue}>
    <TouchMode.Provider value={touch}>{children}</TouchMode.Provider>
    <VideoProjectDialog choice={choice} close={() => choose(undefined)} />
  </Pins.Provider>
}

export function AppActions({ id, title, variant = 'card' }: {
  id: string
  title: string
  variant?: 'card' | 'home' | 'video' | 'inline'
}) {
  const pins = useContext(Pins)
  const menu = useContext(TouchMode)
  const t = useT()
  if (!pins) return null
  const pinned = pins.pinnedSet.has(id)
  const label = t(pinned ? '取消常用' : '添加到我的常用')
  const name = label + ' · ' + t(title)
  const Icon = pinned && variant === 'inline' ? PinOff : Pin
  const icon = <Icon size={variant === 'inline' ? 15 : 16} fill={pinned && Icon === Pin ? 'currentColor' : 'none'} />
  const disabled = pins.pending.has(id)
  const toggle = () => pins.toggle(id)
  return <div className={'app-actions actions-' + variant}>
    {menu ? <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" data-app-more={id} aria-label={t('更多操作') + ' · ' + t(title)}>
          <MoreHorizontal size={18} />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem data-pin={id} className="min-h-11" disabled={disabled} onSelect={toggle}>
          {icon}{label}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu> : (
      <button type="button" data-pin={id} title={name} aria-label={name} aria-pressed={pinned}
        disabled={disabled} onClick={toggle}>{icon}</button>
    )}
  </div>
}

function ShortcutList({ nav = false, close }: { nav?: boolean; close?: () => void }) {
  const pins = useContext(Pins)
  const t = useT()
  return <div className={nav ? 'pin-list' : 'pin-grid'}>
    {pins?.entries.map(entry => {
      const Icon = 'video' in entry ? entry.video.icon : entry.icon ?? Workflow
      const body = <>
        <span className="pin-art">{entry.picture != null ? <Photo pic={entry.picture} /> : <Icon size={18} />}</span>
        <span className="pin-name">{t(entry.title)}</span>
      </>
      return <div data-app-card className="pin-item" key={entry.id}>
        {'video' in entry
          ? <button type="button" data-pin-video className="pin-open" onClick={() => { close?.(); pins.choose(entry.video) }}>{body}</button>
          : <Link className="pin-open" to={entry.to} onClick={close}>{body}</Link>}
        {!nav && <AppActions variant="inline" id={entry.id} title={entry.title} />}
      </div>
    })}
  </div>
}

export function PinnedApps() {
  const pins = useContext(Pins)
  const t = useT()
  if (!pins?.entries.length) return null
  return <section className="pinned-apps" aria-label={t('我的常用')}>
    <h2>{t('我的常用')}</h2>
    <ShortcutList />
  </section>
}

export function AppsNav({ title, mobile, current, children }: {
  title: string; mobile: boolean; current: boolean; children: ReactNode
}) {
  const count = useContext(Pins)?.entries.length ?? 0
  const t = useT()
  const touch = useContext(TouchMode)
  const [open, setOpen] = useState(false)
  const timer = useRef<number | undefined>(undefined)
  const keyboard = useRef(false)
  const trigger = useRef<HTMLAnchorElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const location = useLocation()
  const cancel = () => window.clearTimeout(timer.current)
  const close = () => { cancel(); setOpen(false) }
  const leave = () => {
    cancel()
    if (!keyboard.current) timer.current = window.setTimeout(close, 220)
  }
  useEffect(() => {
    setOpen(false)
    return cancel
  }, [location, count, mobile])
  const label = t('我的常用')
  const flyout = !!count && !mobile
  const link = <Link to="/apps" title={t(title)} ref={trigger} onClick={close}
    className={current ? 'current' : ''} aria-current={current ? 'page' : undefined}
    aria-expanded={flyout ? open : undefined} aria-haspopup={flyout ? 'dialog' : undefined}
    onPointerEnter={e => {
      if (!flyout || e.pointerType !== 'mouse') return
      cancel()
      keyboard.current = false
      setOpen(true)
    }} onPointerLeave={leave}
    onKeyDown={e => {
      if (flyout && e.key === 'ArrowRight') {
        e.preventDefault()
        cancel()
        keyboard.current = true
        setOpen(true)
        if (open) panel.current?.querySelector<HTMLElement>('.pin-open')?.focus()
      }
    }}>
    {children}<span className="navlabel">{t(title)}</span>
    {flyout && !touch && <ChevronRight className="pin-arrow" size={14} />}
  </Link>
  if (!count) return link
  if (mobile) return <>
    {link}
    <button className="pin-expand" type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
      <Pin size={15} />{label} · {count}<ChevronDown size={15} />
    </button>
    {open && <ShortcutList nav close={close} />}
  </>
  return <Popover open={open} onOpenChange={setOpen}>
    <PopoverAnchor asChild>{link}</PopoverAnchor>
    {touch && <button className="pin-expand" type="button" aria-label={label} aria-expanded={open}
      onClick={() => setOpen(!open)}><Pin size={16} /><span className="navlabel">{label}</span></button>}
    <PopoverContent ref={panel} side="right" align="start" sideOffset={10} collisionPadding={12}
      className="app-pin-flyout" aria-label={label}
      onOpenAutoFocus={e => {
        e.preventDefault()
        if (keyboard.current) panel.current?.querySelector<HTMLElement>('.pin-open')?.focus()
      }}
      onEscapeKeyDown={() => { if (keyboard.current) trigger.current?.focus() }}
      onCloseAutoFocus={e => e.preventDefault()}
      onPointerEnter={cancel} onPointerLeave={leave} onFocusCapture={cancel}>
      <div className="pin-heading"><Pin size={14} />{label}<span>{count}</span></div>
      <ShortcutList nav close={close} />
    </PopoverContent>
  </Popover>
}
