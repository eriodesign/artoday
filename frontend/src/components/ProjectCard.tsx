import { useState, type DragEventHandler, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { Ellipsis, PanelsTopLeft } from 'lucide-react'
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { relTime } from '@/components/ProjectTile'
import { imageSrc } from '@/lib/imageUrl'
import type { Project } from '@/types/project'
import '@/styles/projects.css'

export const projectViewKey = 'artoday.projects.view'
export const isProjectListView = () => localStorage.getItem(projectViewKey) === 'list'

export function ProjectPicture({ project, compact }: { project: Project; compact?: boolean }) {
  const [failed, setFailed] = useState<string>()
  const src = project.cover_url ? imageSrc(project.cover_url, compact ? 128 : 480) : undefined
  if (src && failed !== src) return <img src={src} alt="" loading="lazy" decoding="async" draggable={false} onError={() => setFailed(src)} />
  return <span className="pj-placeholder"><PanelsTopLeft size={compact ? 20 : 32} /></span>
}

export function ProjectMenu({ name, disabled, children }: { name: string; disabled?: boolean; children: ReactNode }) {
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <button type="button" className="pj-more" disabled={disabled} aria-label={name + '的更多操作'}>
          <Ellipsis size={17} />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">{children}</DropdownMenuContent>
    </DropdownMenu>
  )
}

type ProjectCardProps = {
  project: Project
  folderName?: string
  list: boolean
  recent?: boolean
  onDragStart?: DragEventHandler<HTMLElement>
  onDragEnd?: DragEventHandler<HTMLElement>
  children: ReactNode
}

export function ProjectCard({ project, folderName, list, recent, onDragStart, onDragEnd, children }: ProjectCardProps) {
  return (
    <article
      className="pj-card pj-project"
      data-recent-project={recent ? project.id : undefined}
      draggable={!!onDragStart}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
    >
      <Link className="pj-open" to={'/projects/' + project.id} draggable={!onDragStart} title={project.name}>
        <span className="pj-thumb"><ProjectPicture project={project} compact={list} /></span>
        <span className="pj-caption">
          <span>
            <small>{folderName || project.description || '画布项目'}</small>
            <strong>{project.name}</strong>
          </span>
          <time dateTime={project.updated_at}>{relTime(project.updated_at)}</time>
        </span>
      </Link>
      {children}
    </article>
  )
}
