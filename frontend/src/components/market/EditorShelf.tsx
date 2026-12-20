import { Link } from 'react-router-dom'
import { ArrowRight, ArrowUpRight, Image, Layers } from 'lucide-react'
import { editorGroups } from '@/lib/marketEditor'
import { Cover } from './Trail'
import { AppActions } from './AppPins'
import './editorShelf.css'

type Group = ReturnType<typeof editorGroups>[number]

const popular = ['outfit', 'ghost', 'extract', 'background']

export function EditorShelf({ groups, expand }: {
  groups: Group[]
  expand?: () => void
}) {
  const visible = expand ? popular.flatMap(key => groups.filter(g => g.key === key)) : groups
  return <section className="edit-shelf" aria-label="图片编辑">
    <div className="between">
      <h2>图片编辑</h2>
      {expand
        ? <button type="button" onClick={expand}>查看全部 {groups.length} 项功能 <ArrowRight size={15} /></button>
        : <small>共 {groups.length} 项功能 · 支持单张与批量</small>}
    </div>
    <div className="edit-cards" data-featured={!!expand}>
      {visible.map(({ key, title, picture, links }) => (
        <article key={key} data-app-card className="tile">
          <Link to={links[0].to} className="edit-head" aria-label={links[0].title}>
            <Cover pic={picture} />
            <div className="between"><b>{title}</b><ArrowUpRight size={15} /></div>
          </Link>
          <div className="edit-options">
            {links.map(({ key, title, to }) => {
              const batch = key.startsWith('batch-')
              const Icon = batch ? Layers : Image
              return <div key={key}>
                <Link to={to} aria-label={'打开' + title}><Icon size={14} />{links.length === 1 ? '开始编辑' : batch ? '批量' : '单张'}</Link>
                <AppActions id={to} title={title} variant="inline" />
              </div>
            })}
          </div>
        </article>
      ))}
    </div>
  </section>
}
