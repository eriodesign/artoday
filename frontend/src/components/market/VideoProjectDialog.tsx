import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { ChevronRight, Folder, Loader2, Plus } from 'lucide-react'
import { createProject, listProjects } from '@/api/projects'
import { useT } from '@/stores/locale'
import { recordTime, useWorkspace } from '@/stores/workspacePrefs'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { useAuthStore } from '@/stores/auth'
import type { VideoEntry } from '@/components/video/entries'

export function VideoProjectDialog({ choice, close }: { choice?: VideoEntry; close: () => void }) {
  const [busy, setBusy] = useState(false)
  return <Dialog open={!!choice} onOpenChange={value => { if (!busy && !value) close() }}>
    {choice && <ProjectPicker entry={choice} busy={busy} setBusy={setBusy} />}
  </Dialog>
}

function ProjectPicker({ entry, busy, setBusy }: { entry: VideoEntry; busy: boolean; setBusy: (value: boolean) => void }) {
  const t = useT()
  const navigate = useNavigate()
  const { role, id } = useWorkspace()
  const user = useAuthStore(s => s.user?.id)
  const { data: projects, isError, refetch } = useQuery({
    queryKey: ['video-projects', user, id],
    queryFn: () => listProjects(),
    select: rows => rows.filter(p => p.team_role !== 'viewer').sort((a, b) => b.updated_at.localeCompare(a.updated_at)),
    enabled: role !== 'viewer',
  })
  const [name, rename] = useState(entry.title)
  const [failed, setFailed] = useState(false)
  const canCreate = role !== 'viewer' && role !== 'editor'
  const open = (pid: string) => navigate('/projects/' + encodeURIComponent(pid) + '?video=' + encodeURIComponent(entry.id))
  async function create() {
    if (busy || !canCreate || !name.trim()) return
    setBusy(true)
    setFailed(false)
    try { open((await createProject({ name: name.trim() })).id) }
    catch { setFailed(true) }
    finally { setBusy(false) }
  }
  return <DialogContent className="native max-h-[90dvh] max-w-lg gap-4 overflow-auto bg-sheet!">
    <DialogTitle className="flex items-center gap-2 pr-6"><entry.icon size={19} />{entry.title}</DialogTitle>
    <DialogDescription>{t('视频和分镜保存在项目画布中，可随时继续剪辑。')}</DialogDescription>
    {canCreate && <form className="flex flex-wrap gap-2" onSubmit={event => { event.preventDefault(); void create() }}>
      <input className="min-w-32 flex-1 rounded-lg border border-line bg-panel px-3 text-sm" aria-label={t('项目名称')}
        value={name} maxLength={80} disabled={busy} onChange={event => rename(event.target.value)} />
      <Button type="submit" disabled={busy || !name.trim()}>
        {busy ? <><Loader2 className="animate-spin" />{t('正在创建…')}</> : <><Plus />{t('新建项目')}</>}
      </Button>
    </form>}
    {failed && <p role="alert" className="text-sm text-hot">{t('新建项目失败')}</p>}
    {role === 'viewer' ? <p className="text-sm text-mute">{t('你可以查看此空间的画布。新建项目请切换到自己的空间')}</p>
      : isError ? <Button variant="outline" onClick={() => void refetch()}>{t('加载失败，点击重试')}</Button>
        : !projects ? <span role="status">{t('加载中')}</span>
          : projects.length ? <div className="space-y-2">
            <h3 className="text-xs font-medium text-mute">{t('打开已有项目')}</h3>
            <div className="max-h-[40dvh] divide-y divide-line overflow-y-auto">
              {projects.map(project => <button key={project.id} type="button" onClick={() => open(project.id)} disabled={busy}
                className="flex w-full items-center gap-2.5 rounded-md px-2 py-3 text-left text-sm hover:bg-panel">
                <Folder size={16} className="shrink-0 text-mark" /><span className="flex-1 truncate">{project.name}</span>
                <span className="text-xs text-mute">{recordTime(project.updated_at)}</span><ChevronRight size={15} />
              </button>)}
            </div>
          </div> : !canCreate && <p>{t('你可以编辑此空间的画布。新建项目请切换到自己的空间')}</p>}
  </DialogContent>
}
