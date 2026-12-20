import { DraftInput } from '@/components/ui/DraftField'
import { AnimatedEmpty } from '@/components/AnimatedEmpty'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { ArrowRight, BookOpen, RotateCcw, Search, Trash2 } from 'lucide-react'
import { listProjects } from '@/api/projects'
import { listLibrary, updateLibraryAsset, type LibraryAsset } from '@/api/library'
import { useRecipeStore } from '@/stores/recipes'
import { useAuthStore } from '@/stores/auth'
import { useConfirm } from '@/components/ui/confirm'
import { navigation } from '@/components/AppShell'
import { marketTemplate } from '@/lib/marketBoard'
import { discoverApps, mediaShortcuts } from '@/lib/market'
import { TrailGallery, TrailTitle, trailApps } from '@/components/market/Trail'
import { toast } from '@/lib/toast'
import http from '@/lib/http'
import type { Project } from '@/types/project'

function Page({ children }: { children: ReactNode }) {
  return (
    <div className="cape">
      <div className="page">{children}</div>
    </div>
  )
}

function SearchBox({ q, set, label }: { q: string; set: (s: string) => void; label: string }) {
  return (
    <label className="row search">
      <Search size={16} />
      <DraftInput delay={260} type="search" value={q} onCommit={set} placeholder={'搜索' + label} />
    </label>
  )
}

export function NewApplication() {
  const [params] = useSearchParams()
  const [id, setId] = useState(params.get('from') || 'product_main')
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const navigate = useNavigate()
  const recipe = useMemo(() => trailApps.has(id) ? marketTemplate(id).recipe : undefined, [id])
  const selected = trailApps.get(id)
  const templates = selected && !discoverApps.includes(selected) ? [...discoverApps, selected] : discoverApps
  const title = selected?.title ?? ''
  const save = async () => {
    if (!recipe || busy) return
    setBusy(true)
    const copy = await useRecipeStore
      .getState()
      .save(
        { ...recipe, builtin: false, publication: 'draft', sourceAppId: recipe.id, name: name.trim() || title + '副本' },
        '复制自' + title,
      )
    if (copy) navigate('/apps/' + copy.id + '/edit', { replace: true })
    setBusy(false)
  }
  return (
    <Page>
      <TrailTitle title={params.has('from') ? '复制内置应用' : '新建应用'} sub="我的应用">
        <Link className="action" to="/apps">
          取消
        </Link>
      </TrailTitle>
      <div className="split reverse">
        <TrailGallery key={id} id={id} />
        <div className="sheet col">
          <h2>{title || '选择模板'}</h2>
          <label className="field">
            起始模板
            <select value={id} onChange={(e) => setId(e.target.value)}>
              {templates.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.title}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            应用名称
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder={title + '副本'} maxLength={100} />
          </label>
          <label className="field">
            保存位置
            <select>
              <option>我的应用</option>
            </select>
          </label>
          {recipe && <div className="hint">
            将复制 {recipe.nodes.length} 个流程节点和默认参数到个人草稿，不包含已上传的素材。副本可独立编辑和试运行。
          </div>}
          <button className="action primary" disabled={!recipe || busy} onClick={() => void save()}>
            创建副本
            <ArrowRight size={16} />
          </button>
          <Link className="action" to="/?new=1">
            从空白画布搭建流程
          </Link>
        </div>
      </div>
    </Page>
  )
}

export function TrashPage() {
  const [projects, setProjects] = useState<Project[]>([])
  const [assets, setAssets] = useState<LibraryAsset[]>([])
  const [cursor, setCursor] = useState<string | null>(null)
  const [pending, setPending] = useState(true)
  const [error, setError] = useState(false)
  const load = async (before?: string) => {
    setPending(true)
    try {
      const [list, files] = await Promise.all([
        before ? null : listProjects('trash'),
        listLibrary({ scope: 'trash', before_id: before }),
      ])
      if (list) setProjects(list)
      setAssets((old) => (before ? old.concat(files.items) : files.items))
      setCursor(files.next_before_id)
      setError(false)
    } catch {
      setError(true)
    } finally {
      setPending(false)
    }
  }
  useEffect(() => {
    void load()
  }, [])
  const restore = async (id: string, project: boolean) => {
    setPending(true)
    try {
      if (project) {
        await http.post('/projects/' + id + '/restore')
        setProjects((rows) => rows.filter((r) => r.id !== id))
      } else {
        await updateLibraryAsset(id, { hidden: false })
        setAssets((rows) => rows.filter((r) => r.id !== id))
      }
      toast.success('已恢复到' + (project ? '我的项目' : '素材库'))
    } catch {
      toast.error('恢复失败')
    } finally {
      setPending(false)
    }
  }
  return (
    <Page>
      <TrailTitle title="回收站" sub="可恢复已移入回收站的项目和从素材库移除的素材。">
        <Link className="action" to="/projects">
          返回项目
        </Link>
      </TrailTitle>
      <div className="sheet col">
        {projects.map((p) => (
          <div className="setting" key={p.id}>
            <div className="info">
              <b>{p.name}</b>
              <small>项目</small>
            </div>
            <button className="action" disabled={pending} onClick={() => void restore(p.id, true)}>
              <RotateCcw size={16} />
              恢复
            </button>
          </div>
        ))}
        {assets.map((a) => (
          <div className="setting" key={'a' + a.id}>
            <div className="info">
              <b>{a.name}</b>
              <small>素材</small>
            </div>
            <button className="action" disabled={pending} onClick={() => void restore(a.id, false)}>
              <RotateCcw size={16} />
              恢复
            </button>
          </div>
        ))}
        {!pending && !error && !projects.length && !assets.length && <div className="center empty col"><AnimatedEmpty scene="folder" /><p>回收站为空</p></div>}
        {(cursor || error) && (
          <button disabled={pending} className="action" onClick={() => void load(cursor ?? undefined)}>
            {error ? '重新加载' : '加载更多'}
          </button>
        )}
      </div>
    </Page>
  )
}

export function PageDirectory() {
  const [q, setQ] = useState('')
  const admin = useAuthStore((s) => s.user?.is_admin)
  const bm = useAuthStore((s) => s.user?.is_super_admin)
  const groups = [
    {
      title: '创作与资源',
      links: [
        ...navigation.map(([to, title]) => [to, title]),
        ['/import', '商品链接导入'],
        ['/messages', '消息中心'],
        ['/trash', '回收站'],
        ['/prompts?new=1', '新建提示词'],
      ],
    },
    {
      title: '应用与开发',
      links: [
        ['/apps?tab=mine', '我的应用'],
        ['/apps/new', '新建应用'],
        ['/settings/api', '开放 API'],
        ...(admin ? [['/admin/nodes', '节点定义']] : []),
      ],
    },
    {
      title: '设置与账户',
      links: [
        ['profile', '个人资料'],
        ['general', '通用偏好'],
        ['canvas', '画布设置'],
        ['defaults', '生成默认值'],
        ['models', '模型与节点'],
        ...(bm ? [['platform', '平台管理'], ['platform-engine', '平台引擎']] : []),
        ['notifications', '通知设置'],
        ['security', '账号与安全'],
        ['usage', '套餐与用量'],
        ['ledger', '积分明细'],
        ['brand', '品牌资产'],
      ].map(([id, name]) => ['/settings/' + id, name]),
    },
    { title: '媒体工具', links: mediaShortcuts.map((item) => [item.to, item.title]) },
    ...Array.from(new Set(discoverApps.map((a) => a.category)), (category) => ({
      title: category,
      links: discoverApps
        .filter((a) => a.category === category)
        .map((a) => ['/apps/' + a.id, a.title]),
    })),
  ]
  const filtered = groups
    .map((g) => ({
      ...g,
      links: g.links.filter(([, label]) => (g.title + label).toLowerCase().includes(q.trim().toLowerCase())),
    }))
    .filter((g) => g.links.length)
  return (
    <Page>
      <TrailTitle title="全部页面" sub="按业务流程浏览，点击页面名称进入对应界面。">
        <SearchBox q={q} set={setQ} label="页面名称" />
      </TrailTitle>
      <div className="col">
        {filtered.length ? (
          filtered.map((g) => (
            <div key={g.title} className="sheet col">
              <h2>{g.title}</h2>
              <div className="toc">
                {g.links.map(([url, label]) => (
                  <Link key={url} to={url}>
                    {label}
                  </Link>
                ))}
              </div>
            </div>
          ))
        ) : (
          <div className="center empty col"><AnimatedEmpty scene="search" /><p>没有匹配的页面</p></div>
        )}
      </div>
    </Page>
  )
}

export function Missing({ forbidden = false }: { forbidden?: boolean }) {
  const loggedIn = useAuthStore((s) => s.token)
  return (
    <Page>
      <div className="sheet col center empty">
        <h1>{forbidden ? '没有访问权限' : '找不到这个页面'}</h1>
        <p>{forbidden ? '请检查当前账号权限。' : '项目可能已移入回收站，或当前链接已经失效。'}</p>
        <div className="row">
          <Link className="action primary" to={loggedIn ? '/projects' : '/'}>
            {loggedIn ? '返回我的项目' : '返回首页'}
          </Link>
          {loggedIn && (
            <Link className="action" to="/trash">
              查看回收站
            </Link>
          )}
        </div>
      </div>
    </Page>
  )
}
