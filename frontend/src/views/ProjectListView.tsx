import { useConfirm } from '@/components/ui/confirm'
import { recordDate } from '@/lib/recordTime'
import { recordTime } from '@/stores/workspacePrefs'
import { imageSrc } from '@/lib/imageUrl'
import { FormEvent, useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  ArrowRight, Copy, Cpu, Database, FileText, Film, Image as ImageIcon,
  Layers, Loader2, LogOut, Moon, Plus, Search, Sparkles, Sun, Trash2,
  Wand2, Workflow,
} from 'lucide-react'
import { showPageSuccess, toast } from '@/lib/toast'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger,
} from '@/components/ui/dialog'
import { useAuthStore } from '@/stores/auth'
import { useAgentStore, type AgentModeHint } from '@/stores/agent'
import { useNodeCatalogStore } from '@/stores/nodeCatalog'
import { useThemeStore } from '@/stores/theme'
import { ProviderCredentialsDialog } from '@/components/workflow/ProviderCredentialsDialog'
import * as projectsApi from '@/api/projects'
import * as templatesApi from '@/api/templates'
import type { Project } from '@/types/project'
import type { WorkflowTemplate } from '@/api/templates'
import { cn } from '@/lib/utils'

const HERO_MODES: Array<{ key: AgentModeHint; label: string; icon: any }> = [
  { key: 'auto', label: '全能创作', icon: Sparkles },
  { key: 'image', label: '商业生图', icon: ImageIcon },
  { key: 'video', label: 'AI 视频', icon: Film },
  { key: 'text', label: '爆款文案', icon: FileText },
  { key: 'workflow', label: '自动编排', icon: Workflow },
]

const HERO_IDEAS = [
  { label: '轻奢精华液 3:4 电商主图', prompt: '生成一张轻奢磨砂玻璃精华液瓶的 3:4 商业摄影主图，北欧冷白大理石台面，清晨柔光水珠，极简高级感', hint: 'image' as AgentModeHint },
  { label: '小红书种草图文套件', prompt: '帮我写一篇法式复古香薰蜡烛的小红书爆款种草文案，并生成一张温暖木质桌面氛围感配图', hint: 'auto' as AgentModeHint },
  { label: '赛博朋克 5s 广告视频', prompt: '生成一段 5 秒电影感慢动作商业广告视频：霓虹雨夜中的悬浮无线耳机，镜头 360 度缓慢环绕特写', hint: 'video' as AgentModeHint },
  { label: '电商主图全自动工作流', prompt: '帮我在画布上搭建一条电商主图全自动流水线工作流：需求输入 -> Rust AI 提示词扩写 -> 图像生成 -> 视觉质检', hint: 'workflow' as AgentModeHint },
]

const COVER_GRADIENTS = [
  'from-sky-600/35 via-teal-600/25 to-pink-500/20',
  'from-emerald-600/30 via-teal-600/20 to-cyan-500/20',
  'from-amber-500/30 via-orange-600/25 to-rose-500/20',
  'from-sky-500/30 via-sky-600/25 to-zinc-500/20',
  'from-rose-600/30 via-teal-600/20 to-sky-500/20',
]

function formatRelative(dateStr?: string): string {
  if (!dateStr) return ''
  const d = recordDate(dateStr)
  if (Number.isNaN(d.getTime())) return dateStr
  const diffMin = Math.floor((Date.now() - d.getTime()) / 60000)
  if (diffMin < 1) return '刚刚'
  if (diffMin < 60) return `${diffMin} 分钟前`
  const diffHr = Math.floor(diffMin / 60)
  if (diffHr < 24) return `${diffHr} 小时前`
  const diffDay = Math.floor(diffHr / 24)
  if (diffDay < 30) return `${diffDay} 天前`
  return recordTime(dateStr).slice(0, 10)
}

export default function ProjectListView() {
  const [ask, confirmDialog] = useConfirm()
  const navigate = useNavigate()
  const user = useAuthStore((s) => s.user)
  const logout = useAuthStore((s) => s.logout)
  const rustStatus = useNodeCatalogStore((s) => s.rustStatus)
  const queueLaunchPrompt = useAgentStore((s) => s.queueLaunchPrompt)
  const theme = useThemeStore((s) => s.resolved)
  const toggleTheme = useThemeStore((s) => s.toggle)

  const [projects, setProjects] = useState<Project[]>([])
  const [templates, setTemplates] = useState<WorkflowTemplate[]>([])
  const [loading, setLoading] = useState(true)
  const [search, setSearch] = useState('')

  // Hero instant creation
  const [heroPrompt, setHeroPrompt] = useState('')
  const [heroMode, setHeroMode] = useState<AgentModeHint>('image')
  const [launching, setLaunching] = useState(false)
  const [instantiatingId, setInstantiatingId] = useState<string | null>(null)

  // Blank project dialog
  const [creating, setCreating] = useState(false)
  const [createOpen, setCreateOpen] = useState(false)
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')

  async function refresh() {
    setLoading(true)
    try {
      const [projs, tpls] = await Promise.all([
        projectsApi.listProjects(),
        templatesApi.listTemplates().catch(() => [] as WorkflowTemplate[]),
      ])
      setProjects(projs)
      setTemplates(tpls)
    } catch (err: any) {
      toast.error(err?.message || '加载工作室数据失败')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => { refresh() }, [])

  const filteredProjects = useMemo(() => {
    const q = search.trim().toLowerCase()
    if (!q) return projects
    return projects.filter(
      (p) => p.name.toLowerCase().includes(q) || (p.description ?? '').toLowerCase().includes(q),
    )
  }, [projects, search])

  async function onHeroLaunch(promptText?: string, modeOverride?: AgentModeHint) {
    const prompt = (promptText ?? heroPrompt).trim()
    if (!prompt || launching) return
    setLaunching(true)
    try {
      const shortTitle = prompt.length > 18 ? `${prompt.slice(0, 18)}…` : prompt
      const proj = await projectsApi.createProject({
        name: shortTitle,
        description: prompt,
      })
      queueLaunchPrompt(prompt, modeOverride ?? heroMode)
      navigate(`/projects/${proj.id}/workflow`)
    } catch (err: any) {
      toast.error(err?.message || '启动创作失败')
      setLaunching(false)
    }
  }

  async function onUseTemplate(tpl: WorkflowTemplate) {
    if (instantiatingId != null) return
    setInstantiatingId(tpl.id)
    try {
      const res = await templatesApi.instantiateTemplate(tpl.id, { name: tpl.name })
      showPageSuccess(`已基于模板创建：${tpl.name}`)
      navigate(`/projects/${res.project_id}/workflow`)
    } catch (err: any) {
      toast.error(err?.message || '应用模板失败')
    } finally {
      setInstantiatingId(null)
    }
  }

  async function onCreate(e: FormEvent) {
    e.preventDefault()
    if (!name.trim()) return
    setCreating(true)
    try {
      const proj = await projectsApi.createProject({ name: name.trim(), description: description.trim() || undefined })
      setCreateOpen(false)
      setName('')
      setDescription('')
      navigate(`/projects/${proj.id}/workflow`)
    } catch (err: any) {
      toast.error(err?.message || '创建项目失败')
    } finally {
      setCreating(false)
    }
  }

  async function onDuplicate(p: Project) {
    try {
      const copy = await projectsApi.duplicateProject(p.id)
      setProjects((prev) => [copy, ...prev])
      toast.success(`已复制项目「${copy.name}」`)
    } catch (err: any) {
      toast.error(err?.message || '复制失败')
    }
  }

  async function onDelete(p: Project) {
    if (!await ask({ title: '删除项目？', description: `「${p.name}」将被永久删除，无法恢复。`, confirm: '删除项目', danger: true })) return
    try {
      await projectsApi.deleteProject(p.id)
      setProjects((prev) => prev.filter((x) => x.id !== p.id))
      toast.success('项目已删除')
    } catch (err: any) {
      toast.error(err?.message || '删除失败')
    }
  }

  async function onLogout() {
    await logout()
    navigate('/login', { replace: true })
  }

  return (
    <div className="studio-mesh-bg min-h-screen text-ink">
      {confirmDialog}
      {/* Sticky Glass Header */}
      <header className="studio-glass sticky top-0 z-30 border-b border-card-border/70">
        <div className="mx-auto flex h-14 max-w-7xl items-center justify-between gap-4 px-6">
          <div className="flex items-center gap-3">
            <div className="flex size-8 items-center justify-center rounded-xl bg-[#f5ff8f] text-black shadow-xs">
              <Sparkles className="size-4" />
            </div>
            <div className="flex items-baseline gap-2.5">
              <h1 className="font-display text-lg font-bold tracking-tight text-ink">Creator Studio</h1>
              <span className="hidden rounded-full border border-sky-500/30 bg-sky-500/10 px-2 py-0.5 font-mono text-[10px] text-sky-300 sm:inline">
                AG-UI 1.0 · Go + Rust AI
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2 text-xs">
            <ProviderCredentialsDialog>
              <button
                type="button"
                className="inline-flex h-8 items-center gap-1.5 rounded-full border border-sky-500/30 bg-sky-500/10 px-3 text-[11.5px] font-medium text-sky-300 transition-colors hover:bg-sky-500/20"
              >
                <Cpu className="size-3.5" />
                <span>积分与引擎</span>
                <span className={cn('size-1.5 rounded-full', rustStatus?.online ? 'bg-emerald-400' : 'bg-amber-400')} />
                {rustStatus?.total_models ? (
                  <span className="hidden font-mono text-[10.5px] text-sky-200/80 md:inline">
                    {rustStatus.total_models} 模型 · {rustStatus.latency_ms ?? 0}ms
                  </span>
                ) : null}
              </button>
            </ProviderCredentialsDialog>

            <Button variant="ghost" size="icon" onClick={toggleTheme} title={theme === 'dark' ? '亮色模式' : '暗色模式'}>
              {theme === 'dark' ? <Sun className="size-4" /> : <Moon className="size-4" />}
            </Button>

            {user?.is_admin && <Button variant="ghost" size="sm" onClick={() => navigate('/admin/nodes')}>
              <Database className="mr-1.5 size-3.5" />
              <span className="hidden sm:inline">节点管理</span>
            </Button>}

            <div className="hidden h-4 w-px bg-card-border sm:block" />
            <span className="hidden max-w-[160px] truncate text-editor-muted sm:inline">{user?.email}</span>
            <Button variant="ghost" size="icon" onClick={onLogout} title="退出登录">
              <LogOut className="size-4" />
            </Button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl space-y-12 px-6 pb-16 pt-10">
        {/* Hero: One-Sentence Instant Multimodal Studio Launch */}
        <section className="mx-auto max-w-3xl text-center">
          <div className="mb-3 inline-flex items-center gap-1.5 rounded-full border border-[#f5ff8f]/30 bg-[#f5ff8f]/10 px-3 py-1 text-[11px] font-medium text-[#f5ff8f]">
            <Wand2 className="size-3" />
            <span>一句话流式生成文字 · 图片 · 视频 · 多节点自动化画布</span>
          </div>
          <h2 className="font-display text-3xl font-bold tracking-tight text-ink sm:text-4xl">
            今天想创作什么？
          </h2>
          <p className="mt-2.5 text-sm text-editor-muted">
            输入想法直接进入画布并由流式 AI Agent 自动创作；随时切换沉浸画廊或无限节点精调，100% 灵活可控。
          </p>

          <div className="mt-6 rounded-2xl border border-card-border/90 bg-editor-surface/90 p-2.5 shadow-[0_24px_60px_-26px_rgba(0,0,0,0.75)] backdrop-blur-xl focus-within:border-[#f5ff8f]/65">
            <div className="mb-2 flex flex-wrap items-center gap-1 px-1">
              {HERO_MODES.map((m) => (
                <button
                  key={m.key}
                  type="button"
                  onClick={() => setHeroMode(m.key)}
                  className={cn(
                    'inline-flex items-center gap-1 rounded-full px-3 py-1 text-xs font-medium transition-colors',
                    heroMode === m.key
                      ? 'bg-[#f5ff8f] text-black'
                      : 'text-editor-muted hover:bg-white/6 hover:text-ink',
                  )}
                >
                  <m.icon className="size-3.5" />
                  <span>{m.label}</span>
                </button>
              ))}
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault()
                void onHeroLaunch()
              }}
              className="flex items-center gap-2 px-1"
            >
              <input
                value={heroPrompt}
                onChange={(e) => setHeroPrompt(e.target.value)}
                placeholder="例如：帮我写一套轻奢护肤品小红书种草文案，并生成 3:4 电影感商业主图…"
                className="h-11 min-w-0 flex-1 bg-transparent px-2 text-sm text-ink placeholder:text-editor-muted/75 focus:outline-hidden"
              />
              <Button
                type="submit"
                disabled={!heroPrompt.trim() || launching}
                className="h-10 shrink-0 rounded-xl bg-[#f5ff8f] px-5 text-xs font-semibold text-black hover:bg-[#e8f377]"
              >
                {launching ? (
                  <Loader2 className="mr-1.5 size-4 animate-spin" />
                ) : (
                  <Sparkles className="mr-1.5 size-4" />
                )}
                立即创作
              </Button>
            </form>
          </div>

          {/* 1-Click Inspiration Pills */}
          <div className="mt-3.5 flex flex-wrap items-center justify-center gap-2">
            {HERO_IDEAS.map((idea) => (
              <button
                key={idea.label}
                type="button"
                disabled={launching}
                onClick={() => onHeroLaunch(idea.prompt, idea.hint)}
                className="inline-flex items-center gap-1.5 rounded-full border border-card-border/75 bg-editor-surface/70 px-3 py-1 text-[11.5px] text-editor-muted transition-all hover:border-[#f5ff8f]/45 hover:bg-editor-surface hover:text-ink"
              >
                <span>{idea.label}</span>
                <ArrowRight className="size-3 opacity-60" />
              </button>
            ))}
          </div>
        </section>

        {/* Curated Rust AI Workflow Templates */}
        {templates.length > 0 && (
          <section className="space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Layers className="size-4 text-[#f5ff8f]" />
                <h3 className="text-base font-semibold text-ink">精选多模态模板（1 键复刻）</h3>
              </div>
              <span className="text-xs text-editor-muted">点击立即克隆到独立画布并可自由二次修改</span>
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
              {templates.slice(0, 4).map((tpl, idx) => {
                const nodeCount = tpl.workflow_json?.nodes?.length ?? 0
                const busy = instantiatingId === tpl.id
                return (
                  <article
                    key={tpl.id}
                    className="studio-card-hover group flex flex-col justify-between overflow-hidden rounded-2xl border border-card-border/80 bg-editor-surface/85"
                  >
                    <div className={cn('relative h-28 bg-linear-to-br p-4', COVER_GRADIENTS[idx % COVER_GRADIENTS.length])}>
                      <div className="flex flex-wrap gap-1.5">
                        {(tpl.tags ?? [tpl.category]).slice(0, 3).map((tag) => (
                          <span
                            key={tag}
                            className="rounded-full bg-black/40 px-2 py-0.5 text-[10px] font-medium text-white/90 backdrop-blur-sm"
                          >
                            {tag}
                          </span>
                        ))}
                      </div>
                      <div className="absolute bottom-3 left-4 flex items-center gap-1.5 text-[11px] font-mono text-white/80">
                        <Workflow className="size-3.5" />
                        <span>{nodeCount} 节点自动化流水线</span>
                      </div>
                    </div>

                    <div className="flex flex-1 flex-col justify-between gap-3 p-4">
                      <div>
                        <h4 className="line-clamp-1 text-sm font-semibold text-ink">{tpl.name}</h4>
                        {tpl.description && (
                          <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-editor-muted">
                            {tpl.description}
                          </p>
                        )}
                      </div>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy}
                        onClick={() => onUseTemplate(tpl)}
                        className="h-8 w-full rounded-lg border-card-border/90 text-xs group-hover:border-[#f5ff8f]/50 group-hover:text-[#f5ff8f]"
                      >
                        {busy ? <Loader2 className="mr-1.5 size-3.5 animate-spin" /> : <Sparkles className="mr-1.5 size-3.5" />}
                        使用此模板
                      </Button>
                    </div>
                  </article>
                )
              })}
            </div>
          </section>
        )}

        {/* My Projects Section */}
        <section className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <h3 className="text-base font-semibold text-ink">我的创作空间</h3>
              <span className="rounded-full bg-editor-surface-2 px-2 py-0.5 font-mono text-[11px] text-editor-muted">
                {projects.length}
              </span>
            </div>

            <div className="flex items-center gap-2">
              <div className="relative">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-editor-muted" />
                <Input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="搜索项目…"
                  className="h-8 w-48 rounded-lg bg-editor-surface pl-8 text-xs sm:w-56"
                />
              </div>

              <Dialog open={createOpen} onOpenChange={setCreateOpen}>
                <DialogTrigger asChild>
                  <Button variant="pill" size="sm" className="h-8 rounded-lg px-3 text-xs">
                    <Plus className="mr-1 size-3.5" />
                    新建空白画布
                  </Button>
                </DialogTrigger>
                <DialogContent>
                  <DialogHeader>
                    <DialogTitle>新建空白创作画布</DialogTitle>
                    <DialogDescription>创建独立项目，包含无限工作流画布、AI Agent 与素材库。</DialogDescription>
                  </DialogHeader>
                  <form onSubmit={onCreate} className="space-y-4">
                    <div className="space-y-1.5">
                      <Label htmlFor="proj-name">项目名称</Label>
                      <Input
                        id="proj-name"
                        autoFocus
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        placeholder="例：夏季新品视觉企划"
                        required
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="proj-desc">描述（可选）</Label>
                      <Textarea
                        id="proj-desc"
                        value={description}
                        onChange={(e) => setDescription(e.target.value)}
                        rows={3}
                        placeholder="品牌调性、受众与产出目标…"
                      />
                    </div>
                    <DialogFooter>
                      <Button type="button" variant="outline" onClick={() => setCreateOpen(false)}>取消</Button>
                      <Button type="submit" variant="pill" disabled={creating}>
                        {creating ? '创建中…' : '创建并进入'}
                      </Button>
                    </DialogFooter>
                  </form>
                </DialogContent>
              </Dialog>
            </div>
          </div>

          {loading ? (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {[1, 2, 3].map((k) => (
                <div key={k} className="h-56 animate-pulse rounded-2xl border border-card-border/50 bg-editor-surface/60" />
              ))}
            </div>
          ) : filteredProjects.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-card-border/80 bg-editor-surface/40 p-14 text-center">
              <Sparkles className="mx-auto mb-3 size-7 text-[#f5ff8f]/75" />
              <p className="text-sm font-medium text-ink">
                {search ? '没有匹配的项目' : '还没有创作项目'}
              </p>
              <p className="mt-1 text-xs text-editor-muted">
                在上方输入框说一句话，或点击任意精选模板立即开始创作
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {filteredProjects.map((p, idx) => (
                <article
                  key={p.id}
                  onClick={() => navigate(`/projects/${p.id}/workflow`)}
                  className="studio-card-hover group cursor-pointer overflow-hidden rounded-2xl border border-card-border/80 bg-editor-surface/85"
                >
                  <div className={cn(
                    'relative aspect-16/10 w-full overflow-hidden bg-linear-to-br',
                    COVER_GRADIENTS[idx % COVER_GRADIENTS.length],
                  )}>
                    {p.cover_url ? (
                      <img
                        src={imageSrc(p.cover_url, 480)}
                        alt={p.name}
                        className="size-full object-cover transition-transform duration-500 group-hover:scale-[1.04]"
                      />
                    ) : (
                      <div className="flex size-full flex-col items-center justify-center gap-1.5 text-white/60">
                        <Workflow className="size-7 opacity-60" />
                        <span className="font-mono text-[10px] uppercase tracking-wider opacity-70">AI Canvas #{p.id}</span>
                      </div>
                    )}
                    <div className="absolute right-2.5 top-2.5 flex items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100">
                      <button
                        type="button"
                        onClick={(e) => { e.stopPropagation(); void onDuplicate(p) }}
                        className="flex size-7 items-center justify-center rounded-lg bg-black/70 text-white/90 backdrop-blur-sm hover:bg-black"
                        title="复制项目"
                      >
                        <Copy className="size-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={(e) => { e.stopPropagation(); void onDelete(p) }}
                        className="flex size-7 items-center justify-center rounded-lg bg-black/70 text-white/90 backdrop-blur-sm hover:bg-red-500/90"
                        title="删除项目"
                      >
                        <Trash2 className="size-3.5" />
                      </button>
                    </div>
                  </div>

                  <div className="flex items-start justify-between gap-3 p-4">
                    <div className="min-w-0 flex-1">
                      <h4 className="truncate text-sm font-semibold text-ink group-hover:text-[#f5ff8f]">
                        {p.name}
                      </h4>
                      <p className="mt-0.5 truncate text-xs text-editor-muted">
                        {p.description || '无限画布与流式 AI Agent 工作台'}
                      </p>
                    </div>
                    <span className="shrink-0 pt-0.5 text-[11px] text-editor-muted">
                      {formatRelative(p.updated_at)}
                    </span>
                  </div>
                </article>
              ))}
            </div>
          )}
        </section>
      </main>
    </div>
  )
}
