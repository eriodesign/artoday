import { useMediaTools } from '@/api/mediaTools'
import { MediaToolArt } from '@/components/home/MediaToolArt'
import { toolDesign } from '@/components/ToolIcon'
import { useWorkspace } from '@/stores/workspacePrefs'
import { ParticleTitle } from '@/components/home/ParticleTitle'
import { ProjectCard, ProjectMenu, isProjectListView } from '@/components/ProjectCard'
import { AppActions, PinnedApps } from '@/components/market/AppPins'
import { trailApps, Cover, TrailLogo, TileInfo } from '@/components/market/Trail'
import { useEffect, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { ArrowRight, Copy, Play, Trash2 } from 'lucide-react'
import { RouteLoading } from '@/components/ui/RouteLoading'
import { SmartStart } from '@/components/home/SmartStart'
import { ArtodayBot } from '@/components/ui/ArtodayBot'
import { LanguageSwitcher } from '@/components/ui/LanguageSwitcher'
import { WeChatContact } from '@/components/ui/WeChatContact'
import { DropdownMenuItem, DropdownMenuSeparator } from '@/components/ui/dropdown-menu'
import { useConfirm } from '@/components/ui/confirm'
import { toast } from '@/lib/toast'
import { useEngineStore } from '@/stores/engine'
import { useStudioStore, type StudioMode } from '@/stores/studio'
import { useTalentStore } from '@/stores/talents'
import { useRecipeStore } from '@/stores/recipes'
import * as projectsApi from '@/api/projects'
import type { Project, ProjectFolder } from '@/types/project'

const hotApps = [
  ['text_to_image', '用文字描述想要的画面'],
  ['single', '换装、换品、翻译与改比例'],
  ['extreme_detail', '逐屏策划商品详情长图'],
  ['clone_detail', '参考版式，换成自己的产品'],
  ['product_main', '封面、场景、特写与白底图'],
  ['garment_visual', '多张画面统一人物'],
  ['product_poster', '为新品设计首发海报'],
  ['sku', '展示不同颜色与规格'],
].map(([id, subtitle]) => ({ ...trailApps.get(id)!, subtitle }))

export default function HomeView({ guest }: { guest?: boolean }) {
  const workspace = useWorkspace()
  const shared = !guest && (workspace.role === 'viewer' || workspace.role === 'editor')
  const navigate = useNavigate()
  const queueLaunch = useStudioStore((s) => s.queueLaunch)
  const [params, setParams] = useSearchParams()
  const [loadingProjects, setLoadingProjects] = useState(!guest)
  const [projects, setProjects] = useState<Project[]>([])
  const [folders, setFolders] = useState<ProjectFolder[]>([])
  const [list] = useState(isProjectListView)
  const [launching, setLaunching] = useState(false)
  const [seed, setSeed] = useState<{ text: string; n: number } | null>(null)
  const [ask, confirmDialog] = useConfirm()

  useEffect(() => {
    if (guest) return
    void (async () => {
      try {
        const items = await projectsApi.listProjects()
        setProjects(items)
        if (items.some((p) => p.folder_id)) {
          void projectsApi.listFolders().then(setFolders).catch(() => {})
        }
      } catch (err: any) {
        toast.error(err?.message || '加载项目失败')
      } finally {
        setLoadingProjects(false)
      }
    })()
    void useEngineStore.getState().load()
    void useTalentStore.getState().load()
    if (!useRecipeStore.getState().loaded) void useRecipeStore.getState().load()
  }, [guest])

  // Create a canvas from the Command-K menu.
  useEffect(() => {
    if (guest || params.get('new') !== '1') return
    setParams({}, { replace: true })
    void launch('', 'agent')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params, guest])

  const launch = async (text: string, m: StudioMode) => {
    const p = text.trim()
    if (launching) return
    setLaunching(true)
    try {
      const name = p ? (p.length > 16 ? `${p.slice(0, 16)}…` : p) : '未命名画布'
      const proj = await projectsApi.createProject({ name, description: p || undefined })
      if (p) queueLaunch({ prompt: p, mode: m })
      navigate(`/projects/${proj.id}`)
    } catch (err: any) {
      toast.error(err?.message || '创建项目失败')
      setLaunching(false)
    }
  }

  const duplicate = async (p: Project) => {
    try {
      const copy = await projectsApi.duplicateProject(p.id)
      setProjects((list) => [copy, ...list])
      toast.success('已复制项目')
    } catch (err: any) {
      toast.error(err?.message || '复制失败')
    }
  }

  const remove = async (p: Project) => {
    if (
      !(await ask({
        title: `删除「${p.name}」？`,
        description: '画布和对话记录将一起移入回收站，可在我的项目中恢复。',
        confirm: '移入回收站',
        danger: true,
      }))
    )
      return
    try {
      await projectsApi.deleteProject(p.id)
      setProjects((list) => list.filter((x) => x.id !== p.id))
    } catch (err: any) {
      toast.error(err?.message || '删除失败')
    }
  }

  const pickStarter = (app: (typeof hotApps)[number]) => {
    if (!guest) {
      navigate('/apps/' + app.id)
      return
    }
    setSeed({ text: app.brief, n: Date.now() })
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }
  if (launching) return <RouteLoading label="正在创建画布…" />
  const recentProjects = projects.slice(0, 4)
  const body = (
    <>
      <div className="cape">
        <div className="page">
          {shared ? <div className="sheet between wrap">
            <div><h2>{workspace.name}</h2><small>你可以{workspace.role === 'editor' ? '编辑' : '查看'}此空间的画布。新建项目请切换到自己的空间。</small></div>
            <Link to="/projects" className="action primary">查看共享项目</Link>
          </div> : <div className="start" aria-busy={loadingProjects}>
            <div className="pointer-events-none mb-1 flex justify-center select-none" aria-hidden="true" data-bot-placement="home">
              {/* BotAvatar tracks the pointer on the document. This decoration remains click-through. */}
              <ArtodayBot size={72} />
            </div>
            <ParticleTitle />
            <div className="native">
              <SmartStart guest={guest} seed={seed} onRequireAuth={() => navigate('/login')} />
            </div>
          </div>}
          {!guest && <PinnedApps />}
          <div className="between">
            <h2>热门应用</h2>
            <Link to="/apps">
              查看全部
              <ArrowRight size={15} />
            </Link>
          </div>
          <div className="four home-starters">
            {hotApps.map(app => (
              <div key={app.id} data-app-card className="card-holder">
                <button data-starter={app.id} className="tile" onClick={() => pickStarter(app)}>
                  <Cover pic={app.picture} />
                  <TileInfo title={app.title} sub={app.subtitle} />
                </button>
                {!guest && <AppActions id={app.id} title={app.title} variant="home" />}
              </div>
            ))}
          </div>
          {!guest && <HomeMediaTools />}
          {!guest && recentProjects.length > 0 && (
            <section className="recent-projects" data-name="最近项目">
              <div className="between">
                <h2>最近项目</h2>
                <Link to="/projects" title={`全部 ${projects.length} 个项目`}>
                  全部项目
                  <ArrowRight size={15} />
                </Link>
              </div>
              <div className={'native pj-recent' + (list ? ' pj-list' : '')}>
                <div className="pj-items">
                  {recentProjects.map((p) => (
                    <ProjectCard
                      key={p.id}
                      project={p}
                      recent
                      list={list}
                      folderName={folders.find((folder) => folder.id === p.folder_id)?.name}
                    >
                      {!shared && <ProjectMenu name={p.name}>
                        <DropdownMenuItem onSelect={() => void duplicate(p)}><Copy />复制项目</DropdownMenuItem>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem className="text-hot" onSelect={() => void remove(p)}>
                          <Trash2 />移入回收站
                        </DropdownMenuItem>
                      </ProjectMenu>}
                    </ProjectCard>
                  ))}
                </div>
              </div>
            </section>
          )}
        </div>
      </div>
      {confirmDialog}
    </>
  )

  if (!guest) return body

  return (
    <div className="cape">
      <div className="guest">
        <header>
          <TrailLogo />
          <div className="spacer" />
          <WeChatContact variant="guest" />
          <LanguageSwitcher variant="guest" />
          <Link to="/login">登录</Link>
          <Link to="/register" className="action primary">
            免费注册
          </Link>
        </header>
        <div className="native">{body}</div>
      </div>
    </div>
  )
}

const featuredTools = ['cutout', 'white', 'color', 'upscale', 'erase', 'fill', 'translate', 'video_upscale']

const toolCovers: Record<string, string> = {
  cutout: 'batch_cutout-cover', white: 'tools/white-cover', color: 'tools/color-cover',
  upscale: 'batch_upscale-example', erase: 'tools/erase-cover', fill: 'tools/fill-cover',
  translate: 'presets/translate-cover', video_upscale: 'tools/video_upscale-cover',
  standard: 'product_views-cover', watermark: 'remove_watermark-cover', remove_text: 'remove_watermark-example',
  try_on: 'presets/outfit-example', scene: 'product_poster-example', video_watermark: 'buyer_show-example',
  video_background: 'garment_visual-example', video_erase: 'text_to_image-example',
}

function HomeMediaTools() {
  const { data } = useMediaTools()
  const available = data?.items?.filter((tool) => tool.available) ?? []
  const order = [...new Set([...featuredTools, ...available.map((tool) => tool.id)])]
  const tools = available.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id)).slice(0, 8)
  if (!tools.length) return null
  return <section className="home-media" aria-label="媒体工具">
    <div className="between">
      <h2>媒体工具</h2>
      <Link to="/apps/tools">查看全部<ArrowRight size={15} /></Link>
    </div>
    <div className="home-media-grid">
      {tools.map(({ id, name }) => (
        <Link key={id} to={'/apps/tools?tool=' + encodeURIComponent(id)} title={toolDesign[id]?.[1]}>
          <div className="media-cover" data-tool={id}>
            <img src={'/market/' + (toolCovers[id] ?? 'single-example') + '-sm.webp'} loading="lazy" alt="" />
            {id.startsWith('video_') && <Play size={22} fill="currentColor" aria-hidden />}
          </div>
          <span><MediaToolArt id={id} />{name}</span>
        </Link>
      ))}
    </div>
  </section>
}
