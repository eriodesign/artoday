import { useDeferredValue, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { ArrowUpRight, BookOpen, FileImage, Images, Play, Search, UserRound } from 'lucide-react'
import { useTeamQuery } from '@/api/work'
import { Blank, Loading, Modal, Paginator, when } from './common'

const kinds = [
  ['assets', '素材库', Images], ['talents', '模特库', UserRound], ['prompts', '提示词库', BookOpen],
] as const
type Entry = {
  id: string; name: string; kind: string; views?: string[]; source?: string; url?: string; created_at: string
  width?: number; height?: number; content?: string; group_name?: string; status?: string
}
type Page = { items: Entry[]; total: number }
const limit = 24

export function LibraryTabs({ open, active }: { open: (kind: string) => void; active?: string }) {
  return <div className="tw-tabs desk-library-tabs">
    {kinds.map(([key, label, Icon]) => <button key={key} aria-pressed={active === key} onClick={() => open(key)}>
      <Icon size={15} />{label}
    </button>)}
  </div>
}

const caption = (v: Entry) => v.kind === 'talent' ? v.source === 'real' ? '真人模特' : 'AI 模特'
  : v.kind === 'prompt' ? '提示词' : v.source === 'upload' ? '上传' : v.source === 'ai_generated' ? '生成' : '素材'

function Preview({ item, large }: { item: Entry; large?: boolean }) {
  if (item.kind === 'prompt') return <p data-i18n-skip>{item.content}</p>
  if (large && item.views?.length) return <div className="desk-views">{item.views.map((url, i) => <img key={url} loading="lazy" src={url} alt={item.name + ' ' + (i + 1)} />)}</div>
  if (large && item.kind === 'talent') return <p>暂无已授权、已通过审核的生成视图</p>
  if (!item.url) return item.kind === 'talent' ? <UserRound size={30} /> : <FileImage size={30} />
  if (item.kind === 'video') return large ? <video controls src={item.url} /> : <><video muted preload="metadata" src={item.url} /><Play size={22} /></>
  if (item.kind === 'audio') return large ? <audio controls src={item.url} /> : <Play size={22} />
  return <img loading="lazy" src={item.url} alt={item.name} />
}

export function DeskLibrary() {
  const [params, set] = useSearchParams()
  const [kind, label] = kinds.find(([k]) => k === params.get('kind')) || kinds[0]
  const [input, type] = useState('')
  const [entry, inspect] = useState<Entry>()
  const offset = Math.max(0, Number(params.get('offset')) || 0)
  const source = kind === 'assets' ? params.get('source') || '' : ''
  const q = useDeferredValue(input.trim())
  const query = new URLSearchParams({ kind, source, q, limit: String(limit), offset: String(offset) })
  const result = useTeamQuery<Page>('/team/library?' + query)
  const page = (n: number) => set({ view: 'library', kind, source, offset: String(n) }, { replace: true })
  return <>
    <div className="desk-tools">
      <LibraryTabs active={kind} open={next => { type(''); set({ view: 'library', kind: next }) }} />
      {kind === 'assets' && <select aria-label="素材来源" value={source} onChange={e => set({ view: 'library', kind, source: e.target.value })}>
        <option value="">全部来源</option><option value="ai_generated">生成素材</option><option value="upload">上传素材</option>
      </select>}
      <label className="tw-search"><Search size={15} /><input value={input} placeholder="搜索名称或内容" onChange={e => { type(e.target.value); if (offset) page(0) }} /></label>
    </div>
    <section className="tw-box desk-list">
      <div className="tw-section-heading"><h2>{label}<small>{result.data?.total ?? ''}</small></h2><div className="tw-line tw-wrap"><small>仅本人和本企业经理可查看</small><Link to={'/' + kind} className="tw-link">我的{label}<ArrowUpRight size={13} /></Link></div></div>
      {result.isError ? <Blank error action={<button className="tw-btn" onClick={() => result.refetch()}>重新加载</button>}>{result.error.message}</Blank>
        : !result.data ? <Loading /> : !result.data.items.length ? <Blank>{q || source ? '没有符合条件的记录' : '这位成员尚未添加资源'}</Blank>
        : <div className={'desk-gallery ' + kind}>{result.data.items.map(item =>
          <button key={item.id} onClick={() => inspect(item)}>
            <div className="desk-media"><Preview item={item} /></div>
            <b data-i18n-skip>{item.name || caption(item)}</b>
            <small>{caption(item)} · {when(item.created_at)}</small>
          </button>)}</div>}
      <Paginator total={result.data?.total || 0} limit={limit} offset={offset} set={page} />
    </section>
    {entry && <Modal title={entry.name || caption(entry)} wide close={() => inspect(undefined)}>
      <div className="desk-media desk-preview"><Preview item={entry} large /></div>
      <div className="tw-line tw-wrap">
        <small>{caption(entry)} · {when(entry.created_at)}</small>
        {!!entry.width && !!entry.height && <small>{entry.width} × {entry.height}</small>}
        {entry.group_name && <span data-i18n-skip>{entry.group_name}</span>}
      </div>
    </Modal>}
  </>
}
