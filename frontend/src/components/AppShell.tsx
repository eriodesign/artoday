import { WorkspacePicker } from './WorkspacePicker'
import { AppsNav, AppPinsProvider } from './market/AppPins'
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { ThemeToggle } from '@/components/shell/Banner'
import { useMediaQuery } from '@/lib/useMediaQuery'
import { imageSrc } from '@/lib/imageUrl'
import { CUSTOM_APPS } from '@/lib/appCatalog'
import { useRecipeStore } from '@/stores/recipes'
import { useTeamQuery, type Notices } from '@/api/work'
import { CanvasMcp } from '@/components/studio/CanvasMcp'
import { useCanvasConnection } from '@/stores/canvasConnection'
import { recordTime, useWorkspacePrefs, useWorkspace, useWorkspaceDirectory, loadWorkspaces } from '@/stores/workspacePrefs'
import { RouteLoading } from '@/components/ui/RouteLoading'
import { Suspense, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Link, useLocation } from 'react-router-dom'
import {
  Bell,
  Building2,
  Menu,
  Blocks,
  BookOpen,
  BookOpenText,
  ChevronRight,
  Folder,
  Flame,
  House,
  History,
  ArrowRight,
  Images,
  Share2,
  ListChecks,
  LayoutDashboard,
  WandSparkles,
  PanelsTopLeft,
  Plus,
  Settings,
  Sparkles,
  Trash2,
  UsersRound,
  Zap,
  type LucideIcon,
} from 'lucide-react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { RunStatusBadge } from '@/components/flows/RunParts'
import { formatCost } from '@/lib/models'
import { CommandPalette } from '@/components/CommandPalette'
import { LanguageSwitcher } from '@/components/ui/LanguageSwitcher'
import { WeChatContact } from '@/components/ui/WeChatContact'
import { editorRoute } from '@/lib/marketEditor'
import { initials, TrailLogo, trailApps } from '@/components/market/Trail'
import { useEngineStore } from '@/stores/engine'
import { useTasksStore } from '@/stores/tasks'
import { useAuthStore } from '@/stores/auth'
import { useBillingStore } from '@/stores/billing'
import { formatCredits } from '@/components/CreditsButton'

export const navigation: [string, string, LucideIcon][] = [
  ['/', '创作首页', House],
  ['/new', '无限画布', PanelsTopLeft],
  ['/projects', '我的项目', Folder],
  ['/apps', '应用中心', Blocks],
  ['/apps/tools', '媒体工具', WandSparkles],
  ['/skills', '技能市场', Sparkles],
  ['/community', '爆款社区', Flame],
  ['/assets', '素材库', Images],
  ['/talents', '模特库', UsersRound],
  ['/prompts', '提示词库', BookOpen],
  ['/tasks', '任务中心', ListChecks],
  ['/help', '文档', BookOpenText],
  ['/settings', '设置', Settings],
]

const collaborationNav: typeof navigation = [
  ['/workspace', '工作台', LayoutDashboard],
  ['/team/overview', '团队动态', UsersRound],
]
function activeNavigation(pathname: string) {
  const teamPath = collaborationNav.find(([to]) => pathname === to || pathname.startsWith(to + '/'))
  if (teamPath) return teamPath
  if (pathname.startsWith('/team/members/')) return collaborationNav[1]
  if (pathname.startsWith('/campaigns/') || pathname === '/reviews' || pathname === '/works' || pathname.startsWith('/works/')) return collaborationNav[0]
  // A nested menu destination (e.g. /apps/tools) takes precedence over its parent.
  return navigation.reduce<(typeof navigation)[number] | undefined>((best, item) => {
    const [to] = item
    return (pathname === to || pathname.startsWith(to + '/')) && to.length > (best?.[0].length ?? 0)
      ? item : best
  }, undefined)
}

export function TrailNav({ studio = false, mobile = false }: { studio?: boolean; mobile?: boolean }) {
  const { pathname } = useLocation()
  const workspace = useWorkspace()
  const user = useAuthStore((s) => s.user)
  const name = user?.name || user?.email || '个人资料'
  const credits = useBillingStore((s) => s.summary)
  const active = useTasksStore((s) => s.active)
  useEffect(() => {
    void useBillingStore
      .getState()
      .loadSummary()
      .catch(() => {})
  }, [user?.id, active])
  const low = useWorkspacePrefs((s) => s.notices.lowBalance) && !!credits && credits.available < 100
  useEffect(() => {
    const reload = () => {
      void useBillingStore
        .getState()
        .loadSummary()
        .catch(() => {})
    }
    window.addEventListener('focus', reload)
    window.addEventListener('credits:refresh', reload)
    return () => {
      window.removeEventListener('focus', reload)
      window.removeEventListener('credits:refresh', reload)
    }
  }, [])
  const activePath = activeNavigation(pathname)?.[0]
  const seeMember = pathname === '/workspace' && workspace.member_library && workspace.owner_id !== user?.id
  const items = navigation.map(([to, title, Icon]) => {
    const memberLibrary = seeMember && ['/assets', '/talents', '/prompts'].includes(to)
    const current = studio
      ? to === '/new'
      : activePath === to ||
        (to === '/assets' && ['/import', '/trash'].includes(pathname)) ||
        (to === '/settings' && pathname === '/admin/nodes')
    if (to === '/apps' && !studio) return (
      <AppsNav key={to} mobile={mobile} title={title} current={current}><Icon size={18} /></AppsNav>
    )
    return (
      <Link
        key={to}
        to={memberLibrary ? '/workspace?view=library&kind=' + to.slice(1) : studio && current ? pathname : to}
        title={memberLibrary ? workspace.name + ' · ' + title : title}
        className={current ? 'current' : ''}
        aria-current={current ? 'page' : undefined}
      >
        <Icon size={18} />
        <span className="navlabel">
          {title}
          {to === '/tasks' && active > 0 && ' · ' + active}
        </span>
      </Link>
    )
  })
  const resources = navigation.findIndex(([to]) => to === '/assets')
  const footer = navigation.findIndex(([to]) => to === '/help')
  return (
    <div className="menu" data-team={!!workspace.id && !!workspace.collaboration} role="navigation" aria-label="主导航">
      {mobile ? (
        <div className="drawer-heading">
          <TrailLogo />
          <LanguageSwitcher variant="compact" className="h-10" />
        </div>
      ) : <TrailLogo />}
      {items.slice(0, resources)}
      {workspace.id && workspace.collaboration && <>
        <small>团队协作</small>
        {collaborationNav.map(([to, title, Icon]) => (
          <Link key={to} to={to} title={title} className={activePath === to ? 'current' : ''} aria-current={activePath === to ? 'page' : undefined}>
            <Icon size={18} /><span className="navlabel">{title}</span>
          </Link>
        ))}
      </>}
      {user?.enterprise_role === 'supervisor' && user.enterprise_id && <Link to="/settings/team" title="邀请员工" className={pathname === '/settings/team' ? 'current' : ''}>
        <UsersRound size={18} /><span className="navlabel">邀请员工</span>
      </Link>}
      {user?.enterprise_role === 'manager' && <Link to="/enterprise" title="企业管理" className={pathname === '/enterprise' ? 'current' : ''}>
        <Building2 size={18} /><span className="navlabel">企业管理</span>
      </Link>}
      <small>{seeMember ? '成员资源' : '资源管理'}</small>
      {items.slice(resources, footer)}
      <div className="spacer" />
      {items.slice(footer)}
      {mobile && <div className="mobile-links">
        <Link to="/messages"><Bell size={18} />消息中心</Link>
        <Link to="/trash"><Trash2 size={18} />回收站</Link>
      </div>}
      <div className="rule" />
      <div className="account-foot">
        <Link to="/settings/profile" className="profile" title={name}>
          {user?.avatar_url ? (
            <img src={imageSrc(user.avatar_url, 128)} className="avatar" alt="" />
          ) : (
            <span className="avatar">{initials(name)}</span>
          )}
          <span>
            {name}
            <small>{workspace.name}</small>
          </span>
        </Link>
        <Link
          to="/settings/usage"
          className={'credit-pin' + (low ? ' debt' : '')}
          title={
            credits
              ? '可用积分 ' +
                formatCredits(credits.available) +
                ' · 余额 ' +
                formatCredits(credits.balance) +
                ' · 预留 ' +
                formatCredits(credits.reserved)
              : '积分与用量'
          }
          aria-label={'剩余积分 ' + formatCredits(credits?.available)}
        >
          <Zap size={12} />
          {formatCredits(credits?.available)}
        </Link>
      </div>
    </div>
  )
}

function AppRunHistory() {
  const recent = useTasksStore(s => s.runs)
  const loaded = useTasksStore(s => s.loaded)
  const failed = useTasksStore(s => s.loadFailed)
  const runs = recent.filter(run => !run.app_id?.startsWith('talent:')).slice(0, 6)
  return <DropdownMenu>
    <DropdownMenuTrigger className="run-history" aria-label="历史运行" title="历史运行">
      <History size={17} /><span>历史运行</span>
    </DropdownMenuTrigger>
    <DropdownMenuContent align="end" className="max-h-[var(--radix-dropdown-menu-content-available-height)] w-[min(360px,92vw)] overflow-y-auto p-2">
      <div className="px-2 py-2 text-sm font-semibold">最近运行</div>
      {!runs.length && <p className="px-2 py-5 text-center text-xs text-mute">{failed ? '运行记录加载失败' : loaded ? '暂无运行记录' : '正在读取运行记录…'}</p>}
      {runs.map(run => <DropdownMenuItem key={run.id} asChild>
        <Link to={'/apps/runs/' + encodeURIComponent(run.id)} className="gap-3 py-2">
          {run.preview?.[0] ? <img className="size-10 rounded-md object-cover" alt="" src={imageSrc(run.preview[0], 128)} />
            : <span className="grid size-10 shrink-0 place-items-center rounded-md bg-panel text-mute"><Images size={17} /></span>}
          <span className="grid min-w-0 flex-1 gap-0.5">
            <b className="truncate text-[13px]">{run.title}</b>
            <span className="text-[11px] tabular-nums text-mute">
              {recordTime(run.created_at).slice(5, 16)} · {run.done_count}/{run.total} · {formatCost(run.cost_usd)}
              {!!run.failed_count && ' · 失败 ' + run.failed_count}
            </span>
          </span>
          <RunStatusBadge status={run.status} />
        </Link>
      </DropdownMenuItem>)}
      <DropdownMenuSeparator />
      <DropdownMenuItem asChild><Link to="/tasks" className="justify-center py-2">全部任务<ArrowRight /></Link></DropdownMenuItem>
    </DropdownMenuContent>
  </DropdownMenu>
}

function MobileMenu() {
  const [open, setOpen] = useState(false)
  const location = useLocation()
  useEffect(() => setOpen(false), [location.key])
  return <Dialog open={open} onOpenChange={setOpen}>
    <DialogTrigger className="nav-trigger" aria-label="主导航"><Menu size={20} /></DialogTrigger>
    <DialogContent className="mobile-menu-dialog" aria-describedby={undefined}>
      <DialogTitle className="sr-only">主导航</DialogTitle>
      <div className="cape mobile-drawer" onClick={e => {
        if (e.target instanceof Element && e.target.closest('a,[data-pin-video]')) setOpen(false)
      }}>
        <TrailNav mobile />
      </div>
    </DialogContent>
  </Dialog>
}

export function AppShell({ children }: { children: ReactNode }) {
  const mobile = useMediaQuery('(max-width: 700px)')
  const user = useAuthStore(s => s.user)
  const enterprise = user?.account_type === 'enterprise'
  const spaceConnected = useCanvasConnection(s => s.grant?.scope === 'workspace')
  const workspace = useWorkspace()
  const shared = user?.enterprise_role !== 'manager' && (workspace.role === 'viewer' || workspace.role === 'editor')
  const userId = useAuthStore((s) => s.user?.id)
  const { selected, loaded } = useWorkspaceDirectory()
  const [failedOwner, setFailedOwner] = useState<string>()
  useEffect(() => {
    if (userId && !loaded && failedOwner !== userId) void loadWorkspaces(userId).catch(() => setFailedOwner(userId))
  }, [userId, loaded, failedOwner])
  const [searchOpen, setSearchOpen] = useState(false)
  const { pathname, search } = useLocation()
  // BrowserRouter transitions can lag one render behind the external workspace
  // store. Don't remount the previous route with the destination's team header.
  const renderedSpace = useRef(workspace.id)
  const switching = renderedSpace.current !== workspace.id && (window.location.pathname !== pathname || window.location.search !== search)
  useLayoutEffect(() => { if (!switching) renderedSpace.current = workspace.id }, [workspace.id, switching])
  const teamLink = pathname.startsWith('/apps/') && new URLSearchParams(search).has('work')
  const messages = useTeamQuery<Notices>('/notifications?limit=1&images=all', true, 15000)
  const unseen = useTasksStore((s) => s.unseen.length) + (messages.data?.unread || 0)
  const label =
    ({ '/projects': '项目空间', '/settings/api': '开放 API', '/talents/new': '新建模特' } as Record<string, string>)[
      pathname
    ] ??
    activeNavigation(pathname)?.[1] ??
    (
      { '/import': '商品链接导入', '/messages': '消息中心', '/trash': '回收站', '/admin/nodes': '节点定义' } as Record<
        string,
        string
      >
    )[pathname] ??
    'Artoday'
  const mine = useRecipeStore((s) => s.mine)
  const app = (() => {
    const editFeature = pathname.match(/^\/apps\/edit\/([^/]+)$/)?.[1]
    if (editFeature) return editorRoute(decodeURIComponent(editFeature))
    const m = pathname.match(/^\/apps\/(?:t\/)?([^/]+)(?:\/(edit|run))?$/)
    if (!m) return undefined
    const id = decodeURIComponent(m[1])
    if (['tools', 'new', 'runs', 'edit'].includes(id)) return undefined
    const suffix = m[2] === 'edit' ? ' · 编辑表单' : ''
    const built = trailApps.get(id)
    if (built) return { title: built.title + suffix }
    const custom = CUSTOM_APPS.find((c) => c.id === id)
    if (custom) return { title: custom.title + suffix }
    const personal = mine.find((r) => r.id === id)
    if (personal) return { title: personal.name + suffix }
    return undefined
  })()
  useEffect(() => {
    if (
      /^\/(apps(?:\/|$)|talents(?:\/|$)|settings\/(defaults|models|platform|security)$|admin\/nodes$|projects\/[^/]+\/app$)/.test(
        pathname,
      )
    ) {
      void useEngineStore.getState().load()
    }
  }, [pathname])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setSearchOpen((v) => !v)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  useEffect(() => {
    window.scrollTo(0, 0)
  }, [pathname])
  const shell = (
    <div className="cape workspace-root" aria-busy={!!selected && !loaded && failedOwner !== userId}>
      {!mobile && <TrailNav />}
      <div className="shell">
        <header>
          {mobile && <MobileMenu />}
          <WorkspacePicker />
          <span className="line" />
          <b>
            {app ? (
              <>
                <Link to="/apps">应用中心</Link>
                <ChevronRight size={14} />
                {app.title}
              </>
            ) : (
              pathname === '/enterprise' ? '企业管理' : label
            )}
          </b>
          <div className="spacer" />
          {(pathname === '/projects' || spaceConnected) && <CanvasMcp />}
          {(pathname === '/apps' || pathname.startsWith('/apps/')) && <AppRunHistory />}
          <WeChatContact variant="header" />
          <ThemeToggle className="theme-toggle" />
          {!mobile && <LanguageSwitcher variant="header" />}
          <Link to="/messages" className="ico" title="消息中心">
            <Bell size={17} />
            {unseen > 0 && unseen}
          </Link>
          <span className="line" />
          {enterprise && shared ? (
            <Link className="action" to="/settings/team">团队成员 · {workspace.role === 'viewer' ? '查看者' : '编辑者'}</Link>
          ) : pathname === '/projects' ? (
            <>
              <Link to="/trash" className="action">
                <Trash2 size={16} />
                回收站
              </Link>
              {enterprise && <Link to="/settings/team" className="action">
                <Share2 size={16} />
                团队协作
              </Link>}
            </>
          ) : (
            <Link to="/new" aria-label="新建创作" className="action primary">
              <Plus size={16} />
              <span>新建创作</span>
            </Link>
          )}
        </header>
        <div key={workspace.id} className="native trail-content">
          {switching || selected && !loaded ? failedOwner === userId
            ? <div className="tw-loading"><button onClick={() => setFailedOwner(undefined)}>重新连接</button></div>
            : <RouteLoading />
            : enterprise && teamLink && !workspace.collaboration ? <div className="tw-loading">请切换到这项工作所属的团队空间</div> : <>
              {workspace.collaboration && <div id="team-application-tools" />}
              <Suspense fallback={<RouteLoading />}>{children}</Suspense>
            </>}
        </div>
      </div>
      <CommandPalette open={searchOpen} onOpenChange={setSearchOpen} />
    </div>
  )
  return <AppPinsProvider key={userId}>{shell}</AppPinsProvider>
}
