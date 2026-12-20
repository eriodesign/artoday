import { TeamUpload } from '@/components/work/TeamFiles'
import { useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { CheckSquare, Image, Link as LinkIcon, Upload } from 'lucide-react'
import type { LibraryFilter } from '@/lib/libraryMedia'
import { TrailSearch, TrailTabs, TrailTitle } from '@/components/market/Trail'
import { ReferenceGallery } from '@/components/library/ReferenceGallery'
import {
  LibraryManager,
  TeamLibrary,
  type LibraryManagerHandle,
  type LibraryView as View,
} from '@/components/library/LibraryBrowser'
import { LibraryFilters, LibrarySources, useLibrarySource } from '@/components/library/LibraryFilters'

export default function LibraryView() {
  const library = useLibrarySource()
  const { source, query, search, placeholder } = library
  const mine = source === 'mine'
  const [columns, setColumns] = useState(() => localStorage.getItem('creator.library.columns') === '6' ? 6 : 8)
  const [kind, setKind] = useState<LibraryFilter>('all')
  const [view, setView] = useState<View>('all')
  const [selecting, setSelecting] = useState(false)
  const ref = useRef<LibraryManagerHandle>(null)

  return (
    <div className="cape">
      <div className="page asset-page">
        <TrailTitle title="素材库" sub={source === 'team' ? '这里的素材对当前团队成员可见，可在应用和画布中使用。' : '整理参考图和生成作品，也可以从灵感图库挑选素材。'}>
          <div className="row">
            {source === 'team' ? <TeamUpload /> : <Link to="/import" className="action"><LinkIcon size={16} />链接导入</Link>}
            {mine && <>
              <button className="action" onClick={() => ref.current?.detail()}><Image size={16} />素材详情</button>
              <button className="action primary" onClick={() => ref.current?.upload()}><Upload size={16} />上传素材</button>
            </>}
          </div>
        </TrailTitle>
        <div className="resource-toolbar">
          <LibrarySources {...library} change={next => {
            if (source !== next) setSelecting(false)
            library.change(next)
          }} />
          <div className="resource-tools">
            {mine && <button className="resource-toggle" aria-pressed={selecting} onClick={() => setSelecting((v) => !v)}>
              <CheckSquare size={16} />{selecting ? '完成多选' : '多选'}
            </button>}
            <TrailSearch key={source} value={query} change={search} label={placeholder} />
            <TrailTabs<number> className="resource-density" label="每行素材数量" value={columns}
              change={count => { setColumns(count); localStorage.setItem('creator.library.columns', String(count)) }}
              items={[6, 8].map(count => {
                const n = count === 6 ? 4 : 6
                return [count, <svg width="18" height="18" viewBox="0 0 20 20" stroke="currentColor" strokeWidth="1.5" fill="none" aria-hidden>
                  {Array.from({ length: n }, (_, i) => <rect key={i} x={2 + (i % (n / 2)) * (n === 4 ? 9.5 : 6)}
                    y={2 + Math.floor(i / (n / 2)) * 9.5} width={n === 4 ? 6.5 : 4} height="6.5" rx="1" />)}
                </svg>, count === 6 ? '大图视图' : '紧凑视图']
              })}
            />
          </div>
        </div>
        {mine && <LibraryFilters view={view} change={setView} kind={kind} onKind={setKind} />}
        <div className="native asset-list lib-list" data-columns={columns}>
          {source === 'references' ? <ReferenceGallery search={query} clearSearch={() => search('')} columns={columns} />
            : source === 'team' ? <TeamLibrary key={query} query={query} />
            : <LibraryManager ref={ref} kind={kind} view={view} q={query} selecting={selecting} onSelectingChange={setSelecting} />}
        </div>
      </div>
    </div>
  )
}
