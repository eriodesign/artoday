import { useTeamEvents } from '@/components/work/useTeamEvents'
import { useWorkspaceChanges, useWorkspaceDirectory, loadWorkspaces, useWorkspace, useWorkspacePrefs } from '@/stores/workspacePrefs'
import { useCanvasConnectionLifetime } from '@/stores/canvasConnection'
import '@/styles/cape.css'
import '@/styles/trail.css'
import '@/styles/workspace.css'
import '@/styles/teamWork.css'
import { lazy, Suspense, useEffect, type ComponentType } from 'react'
import { RouteLoading, RouteLoadError } from '@/components/ui/RouteLoading'
import { Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom'
import { AppToaster } from '@/components/ui/AppToaster'
import { GlobalBot } from '@/components/ui/GlobalBot'
import { LocaleDomSync } from '@/i18n/LocaleDomSync'
import { SuccessFeedbackLayer } from '@/components/ui/SuccessFeedbackLayer'
import { useThemeStore } from '@/stores/theme'
import { useAuthStore } from '@/stores/auth'
import { useTasksStore } from '@/stores/tasks'
import { useBrandStore } from '@/stores/brand'
import { useSkillsStore } from '@/stores/skills'
import { readImportPayload } from '@/lib/bookmarklet'

// 收藏夹导入：没登录时会跳到登录页、丢掉 # 里的数据，先存一份（readImportPayload 会存进 sessionStorage）
if (location.pathname === '/import' && location.hash.length > 1) readImportPayload()

// Failed imports are cached by React.lazy. Reload the entry point for fresh asset URLs.
function lazyPage<P extends object>(load: () => Promise<{ default: ComponentType<P> }>) {
  return lazy<ComponentType<P>>(() => load().catch(error => {
    console.error('Page import failed', error)
    return { default: RouteLoadError }
  }))
}

const BM = lazyPage(() => import('@/views/BM'))
const AppShell = lazyPage(async () => ({ default: (await import('@/components/AppShell')).AppShell }))
const HomeRoute = lazyPage(async () => ({ default: (await import('@/components/home/HomeRoute')).HomeRoute }))
const NewCanvas = lazyPage(() => import('@/views/NewCanvas'))
const NewApplication = lazyPage(async () => ({ default: (await import('@/views/TrailPages')).NewApplication }))
const PromptPage = lazyPage(() => import('@/views/PromptPage'))
const PageDirectory = lazyPage(async () => ({ default: (await import('@/views/TrailPages')).PageDirectory }))
const TrashPage = lazyPage(async () => ({ default: (await import('@/views/TrailPages')).TrashPage }))
const Messages = lazyPage(() => import('@/views/Messages'))
const Help = lazyPage(() => import('@/views/HelpView'))
const ModelGuide = lazyPage(() => import('@/views/ModelGuideView'))
const Missing = lazyPage(async () => ({ default: (await import('@/views/TrailPages')).Missing }))

const SettingsView = lazyPage(() => import('@/views/SettingsView'))
const LoginView = lazyPage(() => import('@/views/LoginView'))
const RegisterView = lazyPage(() => import('@/views/RegisterView'))
const StudioView = lazyPage(() => import('@/views/StudioView'))
const WorkflowEditorView = lazyPage(() => import('@/views/WorkflowEditorView'))
const AppView = lazyPage(() => import('@/views/AppView'))
const AdminNodeDefinitionsView = lazyPage(() => import('@/views/AdminNodeDefinitionsView'))
const TalentsView = lazyPage(() => import('@/views/TalentsView'))
const ProjectsView = lazyPage(() => import('@/views/ProjectsView'))
const AppIntroView = lazyPage(() => import('@/views/AppIntroView'))
const TalentDetailView = lazyPage(() => import('@/views/TalentDetailView'))
const MediaTools = lazyPage(() => import('@/views/MediaTools'))
const AppsView = lazyPage(() => import('@/views/AppsView'))
const SetSwapAppView = lazyPage(() => import('@/views/SetSwapAppView'))
const ViralVideoAppView = lazyPage(() => import('@/views/ViralVideoAppView'))
const AppRunView = lazyPage(() => import('@/views/AppRunView'))
const ImportView = lazyPage(() => import('@/views/ImportView'))
const EnterpriseInvite = lazyPage(() => import('@/views/EnterpriseInvite'))
const Enterprise = lazyPage(() => import('@/views/Enterprise'))
const TeamWorkspace = lazyPage(() => import('@/views/TeamWorkspace'))
const TemplateAppView = lazyPage(() => import('@/views/TemplateAppView'))
const TasksView = lazyPage(() => import('@/views/TasksView'))
const AppEditorView = lazyPage(() => import('@/views/AppEditorView'))
const ApiSettingsView = lazyPage(() => import('@/views/ApiSettingsView'))
const LibraryView = lazyPage(() => import('@/views/LibraryView'))
const SkillsView = lazyPage(() => import('@/views/SkillsView'))
const CommunityView = lazyPage(() => import('@/views/CommunityView'))

function RequireAuth({ children }: { children: React.JSX.Element }) {
  const token = useAuthStore((s) => s.token)
  const initialized = useAuthStore((s) => s.initialized)
  const loc = useLocation()
  if (!initialized) return <RouteLoading />
  if (!token) {
    const next = encodeURIComponent(loc.pathname + loc.search)
    return <Navigate to={`/login?next=${next}`} replace />
  }
  return children
}

export default function App() {
  useCanvasConnectionLifetime()
  useWorkspaceChanges(useNavigate())
  useTeamEvents()
  const { selected, loaded } = useWorkspaceDirectory()
  const workspace = useWorkspace()
  const location = useLocation()
  const reduce = useWorkspacePrefs(s => s.general.reducedMotion)
  useEffect(() => { document.documentElement.toggleAttribute('data-reduce-motion', reduce) }, [reduce])
  const theme = useThemeStore((st) => st.resolved)
  const user = useAuthStore(s => s.user)
  const ready = useAuthStore((s) => s.initialized)
  // Only standalone owners can switch between the workspace and admin console.
  const adminRoute = /^\/bm(?:\/|$)/.test(location.pathname) ||
    ['/settings/platform', '/settings/platform-engine', '/admin/nodes'].includes(location.pathname)
  const bm = !!user?.is_super_admin && (!user.admin_studio || adminRoute)
  const creator = user && !bm
  const isAdmin = useAuthStore((s) => s.user?.is_admin)
  const checkFailed = useAuthStore(s => s.checkFailed)
  const checking = useAuthStore(s => s.loading)
  const loadMe = useAuthStore((s) => s.loadMe)
  const token = useAuthStore((s) => s.token)

  useEffect(() => { loadMe() }, [loadMe])
  useEffect(() => {
    if (!checkFailed || checking) return
    const retry = () => void loadMe()
    const timer = window.setTimeout(retry, 30000)
    window.addEventListener('online', retry)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('online', retry)
    }
  }, [checkFailed, checking, loadMe])
  // 任务中心：登录后在后台跟踪运行，跑完提示（CLAUDE.md §35 N3）
  useEffect(() => {
    if (creator && user && selected && !loaded) void loadWorkspaces(user.id).catch(() => {})
  }, [creator, user?.id, selected, loaded])
  useEffect(() => (creator && (!selected || loaded) ? useTasksStore.getState().start() : undefined),
    [token, creator, selected, loaded, workspace.collaboration])
  // 品牌预设：画布新建节点、套用应用时也要用（CLAUDE.md §35 N4）
  useEffect(() => { if (creator) void useBrandStore.getState().load() }, [token,creator])
  // Skill 技能库：预加载平台与个人 Skill，画布 /指令与选择器零等待
  useEffect(() => { if (creator) void useSkillsStore.getState().load(true, true) }, [token,creator])

  if (token && !ready && checkFailed) return (
    <main className="grid min-h-screen place-content-center gap-4 bg-canvas text-center text-sm">
      <p role="status">暂时无法验证登录状态，网络恢复后将自动重试。</p>
      <button className="mx-auto rounded-lg bg-lime px-4 py-2 text-mark" disabled={checking} onClick={() => void loadMe()}>
        {checking ? '正在验证…' : '重新连接'}
      </button>
    </main>
  )
  if (token && !ready) return <RouteLoading />
  return (
    <>
      <div id="route-page" data-route-key={location.key} className="h-full">
      <Suspense fallback={<RouteLoading />}>
        {bm ? <Routes>
          <Route path="/help/models" element={<ModelGuide />} />
          <Route path="/bm/:section?" element={<BM />} />
          <Route path="/settings/platform" element={<Navigate to="/bm/defaults" replace />} />
          <Route path="/settings/platform-engine" element={<Navigate to="/bm/engine" replace />} />
          <Route path="/admin/nodes" element={<Navigate to="/bm/nodes" replace />} />
          <Route path="*" element={<Navigate to="/bm" replace />} />
        </Routes> : <Routes>
          <Route path="/bm/*" element={<RequireAuth><Missing forbidden /></RequireAuth>} />
          <Route path="/login" element={<LoginView />} />
          <Route path="/register" element={<RegisterView />} />
          {/* 首页对访客开放：能写需求、附图，按开始才进入登录（设计稿 01–03） */}
          <Route path="/" element={<HomeRoute />} />
          <Route path="/join" element={<EnterpriseInvite />} />
          <Route path="/enterprise" element={<RequireAuth>{user?.enterprise_role === 'manager' ? <AppShell><Enterprise /></AppShell> : <Missing forbidden />}</RequireAuth>} />
          {['/workspace', '/works', '/works/:workId', '/team/overview', '/team/members/:memberId', '/reviews', '/campaigns/:campaignId', '/settings/groups'].map(path =>
            <Route key={path} path={path} element={<RequireAuth>{user?.account_type === 'enterprise' ? <AppShell><TeamWorkspace /></AppShell> : <Navigate to="/" replace />}</RequireAuth>} />
          )}
          <Route path="/new" element={<RequireAuth><AppShell><NewCanvas /></AppShell></RequireAuth>} />
          <Route path="/apps/tools" element={<RequireAuth><AppShell><MediaTools /></AppShell></RequireAuth>} />
          <Route path="/apps/new" element={<RequireAuth><AppShell><NewApplication /></AppShell></RequireAuth>} />
          <Route path="/prompts" element={<RequireAuth><AppShell><PromptPage /></AppShell></RequireAuth>} />
          <Route path="/settings/:section?" element={<RequireAuth><AppShell><SettingsView /></AppShell></RequireAuth>} />
          <Route path="/pages" element={<RequireAuth><AppShell><PageDirectory /></AppShell></RequireAuth>} />
          <Route path="/messages" element={<RequireAuth><AppShell><Messages /></AppShell></RequireAuth>} />
          <Route path="/help" element={<RequireAuth><AppShell><Help /></AppShell></RequireAuth>} />
          <Route path="/help/models" element={token ? <AppShell><ModelGuide /></AppShell> : <ModelGuide />} />
          <Route path="/trash" element={<RequireAuth><AppShell><TrashPage /></AppShell></RequireAuth>} />
          <Route path="/forbidden" element={<RequireAuth><AppShell><Missing forbidden /></AppShell></RequireAuth>} />
          <Route path="/projects" element={<RequireAuth><AppShell><ProjectsView /></AppShell></RequireAuth>} />
          <Route path="/assets" element={<RequireAuth><AppShell><LibraryView /></AppShell></RequireAuth>} />
          <Route path="/skills" element={<RequireAuth><AppShell><SkillsView /></AppShell></RequireAuth>} />
          <Route path="/community" element={<RequireAuth><AppShell><CommunityView /></AppShell></RequireAuth>} />
          <Route path="/tasks" element={<RequireAuth><AppShell><TasksView /></AppShell></RequireAuth>} />
          <Route path="/talents" element={<RequireAuth><AppShell><TalentsView /></AppShell></RequireAuth>} />
          <Route path="/talents/:talentId" element={<RequireAuth><AppShell><TalentDetailView /></AppShell></RequireAuth>} />
          <Route path="/apps" element={<RequireAuth><AppShell><AppsView /></AppShell></RequireAuth>} />
          <Route path="/apps/viral-video" element={<RequireAuth><AppShell><ViralVideoAppView /></AppShell></RequireAuth>} />
          <Route path="/apps/viral-video/run" element={<RequireAuth><AppShell><ViralVideoAppView /></AppShell></RequireAuth>} />
          <Route path="/apps/set-model-swap/run" element={<RequireAuth><AppShell><SetSwapAppView /></AppShell></RequireAuth>} />
          <Route path="/apps/:appId" element={<RequireAuth><AppShell><AppIntroView /></AppShell></RequireAuth>} />
          <Route path="/apps/:appId/edit" element={<RequireAuth><AppShell><AppEditorView /></AppShell></RequireAuth>} />
          <Route path="/settings/api" element={<RequireAuth><AppShell><ApiSettingsView /></AppShell></RequireAuth>} />
          <Route path="/apps/runs/:runId" element={<RequireAuth><AppShell><AppRunView /></AppShell></RequireAuth>} />
          <Route path="/import" element={<RequireAuth><AppShell><ImportView /></AppShell></RequireAuth>} />
          <Route path="/apps/t/:recipeId" element={<RequireAuth><AppShell><TemplateAppView /></AppShell></RequireAuth>} />
          <Route path="/apps/single" element={<RequireAuth><AppShell><TemplateAppView /></AppShell></RequireAuth>} />
          <Route path="/apps/edit/:feature" element={<RequireAuth><AppShell><TemplateAppView /></AppShell></RequireAuth>} />
          {/* 设计画布 / 节点工作流是同一个页面的两个视图（设计稿 17 页面覆盖索引）：同一条路由，切换视图不会重新挂载画布 */}
          <Route
            path="/projects/:projectId/:view?"
            element={
              <RequireAuth>
                <StudioView />
              </RequireAuth>
            }
          />
          {/* 旧的独立工作流编辑器（旧项目数据、项目应用模式的配置在这里） */}
          <Route
            path="/projects/:projectId/workflow/legacy"
            element={
              <RequireAuth>
                <WorkflowEditorView />
              </RequireAuth>
            }
          />
          <Route
            path="/projects/:projectId/app"
            element={
              <RequireAuth>
                <AppView />
              </RequireAuth>
            }
          />
          <Route
            path="/admin/nodes"
            element={
              <RequireAuth>
                {isAdmin ? <AdminNodeDefinitionsView /> : <Missing />}
              </RequireAuth>
            }
          />
          <Route path="*" element={token ? <AppShell><Missing /></AppShell> : <Missing />} />
        </Routes>}
      </Suspense>
      </div>
      <LocaleDomSync />
      <SuccessFeedbackLayer />
      {creator && <GlobalBot key={user.id} />}
      <AppToaster theme={theme} />
    </>
  )
}
