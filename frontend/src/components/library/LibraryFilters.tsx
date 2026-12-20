import type { LibraryFilter } from '@/lib/libraryMedia'
import { TrailTabs } from '@/components/market/Trail'
import { useT } from '@/stores/locale'
import { Bookmark, File, FileText, Image, LayoutGrid, Music2, Video } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useTeam } from '@/api/work'
import type { LibraryScope } from '@/api/library'
import './libraryFilters.css'

export type LibraryView = Exclude<LibraryScope, 'trash'> | 'groups'

type LibrarySource = 'mine' | 'team' | 'references'

export function useLibrarySource(initial: LibrarySource = 'mine') {
  const { team } = useTeam()
  const [selected, change] = useState<LibrarySource>(initial)
  const source = !team && selected === 'team' ? 'mine' : selected
  useEffect(() => {
    if (!team && selected === 'team') change('mine')
  }, [team, selected])
  const [searches, setSearches] = useState({ mine: '', team: '', references: '' })
  const search = (q: string) => setSearches(s => ({ ...s, [source]: q }))
  const placeholder = source === 'team' ? '搜索团队素材名称或分类'
    : source === 'references' ? '搜索角色、服装、场景、道具、音效或编号' : '搜索名称、分组或多个标签'
  return { source, team, change, searches, query: searches[source], search, placeholder }
}

export function LibrarySources({ source, team, change }: Pick<ReturnType<typeof useLibrarySource>, 'source' | 'team' | 'change'>) {
  const items: [LibrarySource, string][] = [['mine', '我的素材库']]
  if (team) items.push(['team', '团队素材库'])
  items.push(['references', '灵感图库'])
  return <TrailTabs className="lib-sources" label="素材来源" value={source} items={items} change={change} />
}

const categories = [
  ['all', '全部'], ['photos', '上传与导入'], ['generated', '生成作品'], ['groups', '商品分组'], ['favorites', '收藏作品'],
] as const

const kinds = [
  ['all', '所有类型', LayoutGrid], ['image', '图片', Image], ['video', '视频', Video],
  ['audio', '音频', Music2], ['pdf', 'PDF', FileText], ['other', '其他', File],
] as const

export function LibraryFilters({ view, change, kind, onKind }: {
  view: LibraryView
  change: (next: LibraryView) => void
  kind: LibraryFilter
  onKind: (kind: LibraryFilter) => void
}) {
  const t = useT()
  const [previous, setPrevious] = useState<LibraryView>('all')
  return <div className="lib-filter-bar"><div className="library-filters" role="group" aria-label="我的素材分类">
    {categories.map(([key, label]) => (
      <button key={key} type="button" aria-pressed={view === key} onClick={() => {
        if (view !== 'favorites') setPrevious(view)
        change(key === 'favorites' && key === view ? previous : key)
      }}>
        {key === 'favorites' && <Bookmark size={13} fill={view === key ? 'currentColor' : 'none'} />}
        {label}
      </button>
    ))}
  </div>
  <div className="lib-kinds" role="group" aria-label={t('文件类型')}>
    {kinds.map(([key, label, Icon]) => <button type="button" key={key} aria-pressed={kind === key}
      onClick={() => onKind(key)}><Icon size={14} />{t(label)}</button>)}
  </div></div>
}
