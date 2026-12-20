import { recordDate } from '@/lib/recordTime'
import { recordTime } from '@/stores/workspacePrefs'
import { imageSrc } from '@/lib/imageUrl'
import { MoreHorizontal, Copy, Trash2 } from 'lucide-react'
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { ItemCard } from '@/components/ui/cards'
import type { Project } from '@/types/project'

export function relTime(s?: string) {
  if (!s) return ''
  const d = recordDate(s)
  if (Number.isNaN(d.getTime())) return s
  const m = Math.floor((Date.now() - d.getTime()) / 60000)
  if (m < 1) return '刚刚'
  if (m < 60) return `${m} 分钟前`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h} 小时前`
  const day = Math.floor(h / 24)
  if (day < 30) return `${day} 天前`
  return recordTime(s).slice(0, 10)
}

const WEEK = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']

/** Format updates as just now, hours ago, yesterday, weekday, last week or a date. */
export function updatedLabel(s?: string) {
  if (!s) return ''
  const d = recordDate(s)
  if (Number.isNaN(d.getTime())) return s
  const now = new Date()
  const m = Math.floor((now.getTime() - d.getTime()) / 60000)
  if (m < 10) return '刚刚更新'
  if (m < 60) return `${m} 分钟前更新`
  const dayStamp = (value: string) => Date.parse(recordTime(value).slice(0, 10))
  const day = dayStamp(s)
  const days = (dayStamp(now.toISOString()) - day) / 86400000
  if (days <= 0) return `${Math.floor(m / 60)} 小时前更新`
  if (days <= 1) return '昨天更新'
  if (days < 7) return `${WEEK[new Date(day).getUTCDay()]}更新`
  if (days < 14) return '上周更新'
  return `${recordTime(s).slice(0, 10)} 更新`
}

/**
 * Project card with a 174 px cover, title, description, update time and hover menu for duplication or
 * deletion. tall uses a portrait preview.
 */
export function ProjectTile({ p, tall, onOpen, onDuplicate, onRemove }: { p: Project; tall?: boolean; onOpen: () => void; onDuplicate: () => void; onRemove: () => void }) {
  const kind = p.description?.trim() || '画布项目'
  return (
    <ItemCard
      title={p.name}
      meta={`${kind} · ${updatedLabel(p.updated_at)}`}
      onClick={onOpen}
      imageHeight={tall ? 260 : 174}
      media={p.cover_url
        ? <img src={imageSrc(p.cover_url, 480)} alt="" loading="lazy" draggable={false} className="block size-full object-cover object-[50%_30%]" />
        : <span className="flex size-full items-center justify-center text-[40px] font-bold tracking-[-0.06em] text-faint/60">{p.name.slice(0, 1)}</span>}
      actions={(
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              onClick={(e) => e.stopPropagation()}
              className="grid size-7 place-items-center rounded-sm border border-line bg-sheet text-editor-text hover:border-mark"
              aria-label={`「${p.name}」的更多操作`}
            >
              <MoreHorizontal className="size-[15px]" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" onClick={(e) => e.stopPropagation()}>
            <DropdownMenuItem onClick={onDuplicate}><Copy />复制</DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem className="text-hot focus:text-hot" onClick={onRemove}><Trash2 />删除</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    />
  )
}
