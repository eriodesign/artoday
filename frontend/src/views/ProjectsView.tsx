import { DraftInput } from '@/components/ui/DraftField'
import { useMemo, useState, type DragEvent } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import {
  ArrowUpDown, Check, ChevronRight, Copy, Flame, Folder, FolderInput, FolderPlus,
  LayoutGrid, List, Loader2, Pencil, Plus, Search, Trash2, X,
} from 'lucide-react'
import { AnimatedEmpty } from '@/components/AnimatedEmpty'
import { relTime } from '@/components/ProjectTile'
import { useConfirm } from '@/components/ui/confirm'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import * as api from '@/api/projects'
import { useWorkspace, useWorkspaceDirectory } from '@/stores/workspacePrefs'
import { useAuthStore } from '@/stores/auth'
import type { Project, ProjectFolder } from '@/types/project'
import { ProjectCard, ProjectPicture, ProjectMenu, isProjectListView, projectViewKey } from '@/components/ProjectCard'
import { toast } from '@/lib/toast'
import { intlLocaleFor } from '@/i18n'
import { currentLocale } from '@/stores/locale'

const sorting = { updated_at: '最近编辑', created_at: '最近创建', name: '按名称' }
type Sort = keyof typeof sorting
type Edit = { kind: 'create' } | { kind: 'folder'; item: ProjectFolder } | { kind: 'project' | 'move'; item: Project }
const dragType = 'application/x-creator-project'

function FolderPicture({ projects, list }: { projects: Project[]; list: boolean }) {
  return <span className="pj-folder-art" aria-hidden>
    <span className="pj-back" />
    {projects.slice(0, 3).reverse().map((p) => <span key={p.id} className="pj-paper"><ProjectPicture project={p} compact={list} /></span>)}
    <span className="pj-front" />
  </span>
}

export default function ProjectsView() {
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()
  const current = params.get('folder')
  const history = !!useAuthStore(s => s.user?.enterprise_id) && params.has('personal')
  const enterprise = !!useAuthStore(s => s.user?.enterprise_id)
  const { role } = useWorkspace()
  const accountRole = useAuthStore(s => s.user?.enterprise_role)
  const shared = history || accountRole !== 'manager' && (role === 'editor' || role === 'viewer')
  const { selected } = useWorkspaceDirectory()
  const user = useAuthStore((s) => s.user?.id)
  const [list, setList] = useState(isProjectListView)
  const [q, setQ] = useState('')
  const [sort, setSort] = useState<Sort>('updated_at')
  const [edit, setEdit] = useState<Edit | null>(null)
  const [name, setName] = useState('')
  const [saving, setSaving] = useState(false)
  const [creating, setCreating] = useState(false)
  const busy = saving || creating
  const [dragOver, setDragOver] = useState('')
  const [ask, confirmation] = useConfirm()
  const { data, isPending, isError, refetch } = useQuery({
    queryKey: ['project-directory', user, selected, history],
    queryFn: async () => {
      if (history) return { projects: (await api.priorProjects()).map(p => ({ ...p, folder_id: null })), folders: [] }
      const [projects, folders] = await Promise.all([api.listProjects(), api.listFolders()])
      return { projects, folders }
    },
    retry: 1,
    refetchOnMount: 'always',
  })
  const folders = data?.folders || []
  const projects = data?.projects || []
  const folder = folders.find((item) => item.id === current)
  const contents = useMemo(() => {
    const byFolder = new Map<string, Project[]>()
    for (const p of projects) {
      if (!p.folder_id) continue
      if (!byFolder.has(p.folder_id)) byFolder.set(p.folder_id, [])
      byFolder.get(p.folder_id)!.push(p)
    }
    return byFolder
  }, [projects])
  const keyword = q.trim().toLowerCase()
  const { groups, cards, folderNames } = useMemo(() => {
    const loc = intlLocaleFor(currentLocale())
    const order = (a: ProjectFolder, b: ProjectFolder) => sort === 'name'
      ? a.name.localeCompare(b.name, loc, { numeric: true })
      : b[sort].localeCompare(a[sort])
    const groups = current ? [] : folders.filter((v) => v.name.toLowerCase().includes(keyword))
      .map((v) => ({ ...v, updated_at: [v.updated_at, contents.get(v.id)?.[0]?.updated_at || ''].sort()[1] }))
      .sort(order)
    const cards = projects.filter((p) => {
      if (current || !keyword) {
        if ((p.folder_id || null) !== current) return false
      }
      return (p.name + ' ' + (p.description || '')).toLowerCase().includes(keyword)
    }).sort(order)
    const folderNames = new Map(folders.map((f) => [f.id, f.name]))
    return { groups, cards, folderNames }
  }, [current, folders, contents, projects, keyword, sort])
  const enter = (id?: string) => {
    setQ('')
    setParams(id ? { folder: id } : {})
  }
  const perform = async (fn: () => Promise<unknown>, success?: string) => {
    if (busy) return
    setSaving(true)
    try {
      await fn()
      setEdit(null)
      if (success) toast.success(success)
      await refetch()
    } catch (e: any) {
      toast.error(e.message || '操作失败，请重试')
    } finally { setSaving(false) }
  }
  const addProject = async () => {
    if (busy) return
    setCreating(true)
    try {
      const p = await api.createProject({ name: '未命名画布', folder_id: current })
      navigate('/projects/' + p.id)
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '新建项目失败')
      setCreating(false)
    }
  }
  const createLabel = creating ? <><Loader2 size={18} className="animate-spin" />正在创建…</> : <><Plus size={18} />新建项目</>
  const showDialog = (action: Edit) => {
    setName(action.kind === 'create' ? '' : action.item.name)
    setEdit(action)
  }
  const saveName = () => {
    const title = name.trim()
    if (!title || !edit || busy) return
    if (edit.kind === 'create') return perform(async () => {
      await api.createFolder(title)
      setQ('')
    }, '文件夹已创建')
    if (edit.kind === 'folder') return perform(() => api.renameFolder(edit.item.id, title), '文件夹已重命名')
    return perform(() => api.updateProject(edit.item.id, { name: title }), '项目已重命名')
  }
  const move = (p: Project, to: string | null) => {
    if ((p.folder_id || null) === to) return
    void perform(() => api.moveProject(p.id, to), to ? '项目已移入文件夹' : '项目已移回我的项目')
  }
  const target = (id: string) => ({
    onDragOver: (e: DragEvent) => {
      if (!e.dataTransfer.types.includes(dragType)) return
      e.preventDefault()
      e.dataTransfer.dropEffect = 'move'
      setDragOver((prev) => (prev === id ? prev : id))
    },
    onDragLeave: (e: DragEvent) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragOver('')
    },
    onDrop: (e: DragEvent) => {
      e.preventDefault()
      setDragOver('')
      const p = projects.find((p) => p.id === e.dataTransfer.getData(dragType))
      if (p) move(p, id === 'root' ? null : id)
    },
  })
  const remove = async (item: ProjectFolder, isFolder: boolean) => {
    const ok = await ask({
      title: '删除「' + item.name + '」？',
      description: isFolder ? '文件夹将被删除，里面的项目会保留在「我的项目」中。' : '画布和对话记录会移入回收站，可以随时恢复。',
      confirm: isFolder ? '删除文件夹' : '移入回收站', danger: true,
    })
    if (ok) void perform(async () => {
      if (!isFolder) return api.deleteProject(item.id)
      await api.deleteFolder(item.id)
      if (current === item.id) enter()
    }, isFolder ? '已删除文件夹，项目已保留' : '已移入回收站')
  }
  const actions = (item: ProjectFolder | Project) => {
    if (shared) return null
    const project = 'user_id' in item ? item : undefined
    return <ProjectMenu name={item.name} disabled={busy}>
      <DropdownMenuItem onSelect={() => showDialog(project ? { kind: 'project', item: project } : { kind: 'folder', item })}><Pencil />重命名</DropdownMenuItem>
      {project && <>
        <DropdownMenuItem onSelect={() => showDialog({ kind: 'move', item: project })}><FolderInput />移动到…</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => void perform(() => api.duplicateProject(project.id), '项目已复制')}><Copy />复制项目</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => navigate('/community?project=' + project.id)}><Flame />发布到爆款社区</DropdownMenuItem>
      </>}
      <DropdownMenuSeparator />
      <DropdownMenuItem className="text-hot" onSelect={() => void remove(item, !project)}><Trash2 />{project ? '移入回收站' : '删除文件夹'}</DropdownMenuItem>
    </ProjectMenu>
  }
  const toggleView = (asList: boolean) => {
    setList(asList)
    localStorage.setItem(projectViewKey, asList ? 'list' : 'grid')
  }
  return <main className={'pj-page' + (list ? ' pj-list' : '')} aria-busy={isPending || busy}>
    <svg width="0" height="0" aria-hidden style={{ position: 'absolute' }}>
      <defs>
        <clipPath id="pj-tab" clipPathUnits="objectBoundingBox"><path d="M0 1V.11Q0 0 .08 0H.34C.42 0 .4 .1 .49 .1H.93Q1 .1 1 .2V1Z" /></clipPath>
        <clipPath id="pj-pocket" clipPathUnits="objectBoundingBox"><path d="M0 1V.25Q0 .12 .075 .12H.41C.51 .12 .45 0 .57 0H.925Q1 0 1 .14V1Z" /></clipPath>
      </defs>
    </svg>
    <header className="pj-tools">
      <h1>{current ? <>
        <button onClick={() => enter()} className={dragOver === 'root' ? 'pj-drop' : ''} {...target('root')}>我的项目</button>
        <ChevronRight size={20} /><span>{folder?.name || '文件夹'}</span>{folder && actions(folder)}
      </> : history ? '原有个人项目' : '我的项目'}</h1>
      <div className="pj-controls">
        {enterprise && !current && <button className="pj-button" onClick={() => { setQ(''); setParams(history ? {} : { personal: '1' }) }}>{history ? '返回企业项目' : '原有个人项目'}</button>}
        <label className="pj-search"><Search size={16} /><DraftInput delay={260} type="search" placeholder={current ? '搜索文件夹内项目' : '搜索项目和文件夹'} value={q} onCommit={setQ} />
          {q && <button aria-label="清空搜索" onClick={() => setQ('')}><X size={14} /></button>}</label>
        {!shared && !current && <button className="pj-button" disabled={busy} onClick={() => showDialog({ kind: 'create' })}><FolderPlus size={17} />新建文件夹</button>}
        {!shared && <button className="pj-button pj-create" onClick={addProject} disabled={busy || !!current && !folder}>{createLabel}</button>}
        <div className="pj-switch" role="group" aria-label="项目视图">
          <button aria-label="网格视图" aria-pressed={!list} onClick={() => toggleView(false)}><LayoutGrid size={16} /></button>
          <button aria-label="列表视图" aria-pressed={list} onClick={() => toggleView(true)}><List size={18} /></button>
        </div>
      </div>
    </header>
    <div className="pj-sub">
      <span>{[keyword && '搜索结果', !current && groups.length > 0 && `${groups.length} 个文件夹`, `${cards.length} 个项目`].filter(Boolean).join(' · ')}</span>
      <DropdownMenu><DropdownMenuTrigger asChild><button aria-label="排序"><ArrowUpDown size={14} />{sorting[sort]}</button></DropdownMenuTrigger>
        <DropdownMenuContent align="end">{(Object.keys(sorting) as Sort[]).map((key) =>
          <DropdownMenuItem key={key} onSelect={() => setSort(key)}>{sorting[key]}{sort === key && <Check className="ml-auto" />}</DropdownMenuItem>)}</DropdownMenuContent>
      </DropdownMenu>
    </div>
    {isPending ? <div className="pj-empty"><Loader2 size={22} className="animate-spin" />加载中…</div>
      : isError ? <div className="pj-empty">读取项目失败<Button onClick={() => refetch()}>重试</Button></div>
        : current && !folder ? <div className="pj-empty"><AnimatedEmpty scene="search" />找不到这个文件夹<Button onClick={() => enter()}>返回我的项目</Button></div>
          : !groups.length && !cards.length ? <div className="pj-empty">
            <AnimatedEmpty scene={keyword ? 'search' : 'folder'} />
            <h2>{keyword ? '没有找到匹配的项目' : current ? '文件夹还是空的' : history ? '没有原有个人项目' : shared ? '暂无共享项目' : '创建你的第一个项目'}</h2>
            <p>{keyword ? '换个名称，或清空搜索查看全部内容。' : history ? '加入企业前的个人画布仅本人可见。' : shared ? '等待所有者添加项目。' : current ? '在这里新建项目，或从项目列表移动已有项目。' : '从空白画布开始，或新建文件夹整理素材与项目。'}</p>
            {keyword ? <Button variant="outline" onClick={() => setQ('')}>清空搜索</Button>
              : !shared && <Button disabled={busy} onClick={addProject}>{createLabel}</Button>}
          </div> : <div className="pj-items">
            {groups.map((item) => {
              const entries = contents.get(item.id) || []
              return <article className={'pj-card pj-folder' + (item.id === dragOver ? ' pj-drop' : '')} key={'f' + item.id} {...target(item.id)}>
                <button className="pj-open" onClick={() => enter(item.id)}>
                  <FolderPicture projects={entries} list={list} />
                  <span className="pj-caption"><span><small>{entries.length} 个项目</small><strong>{item.name}</strong></span>
                    <time>{relTime(item.updated_at)}</time></span>
                </button>
                {actions(item)}
              </article>
            })}
            {cards.map((p) => (
              <ProjectCard
                key={p.id}
                project={p}
                list={list}
                folderName={p.folder_id ? folderNames.get(p.folder_id) : undefined}
                onDragStart={shared ? undefined : (e) => {
                  e.dataTransfer.setData(dragType, p.id)
                  e.dataTransfer.effectAllowed = 'move'
                }}
                onDragEnd={() => setDragOver('')}
              >
                {actions(p)}
              </ProjectCard>
            ))}
          </div>}
    {confirmation}
    <Dialog open={!!edit} onOpenChange={(v) => { if (!v && !busy) setEdit(null) }}>
      <DialogContent className="max-w-[410px]">
        <DialogTitle>{edit?.kind === 'move' ? '移动项目' : edit?.kind === 'create' ? '新建文件夹' : '重命名'}</DialogTitle>
        {edit?.kind === 'move' ? <>
          <DialogDescription>为「{edit.item.name}」选择目标位置。</DialogDescription>
          <div className="grid max-h-[45vh] gap-1 overflow-y-auto">
            {[{ id: '', name: '我的项目' }, ...folders].map((dest) => {
              const here = dest.id === (edit.item.folder_id || '')
              return <Button key={dest.id} variant="ghost" className="justify-start" disabled={busy || here} onClick={() => move(edit.item, dest.id || null)}>
                <Folder /><span className="truncate">{dest.name}</span>{here && <Check className="ml-auto" />}</Button>
            })}
            {!folders.length && <p className="text-xs text-mute">请先在「我的项目」中新建文件夹。</p>}
          </div>
        </> : <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); saveName() }}>
          <DialogDescription>{edit?.kind === 'project' ? '项目名称' : '文件夹名称'}</DialogDescription>
          <Input autoFocus aria-label="名称" value={name} maxLength={edit?.kind === 'project' ? 120 : 80} placeholder="输入名称" onChange={(e) => setName(e.target.value)} />
          <DialogFooter><Button type="button" variant="outline" onClick={() => setEdit(null)}>取消</Button>
            <Button type="submit" disabled={busy || !name.trim()}>{edit?.kind === 'create' ? '创建' : '保存'}</Button></DialogFooter>
        </form>}
      </DialogContent>
    </Dialog>
  </main>
}
