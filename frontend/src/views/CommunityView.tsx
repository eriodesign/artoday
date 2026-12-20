import { useEffect, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  ArrowUpRight, BadgeCheck, Bookmark, Check, ChevronDown, CircleUserRound, Copy, ExternalLink,
  Image as ImageIcon, Layers, Link2, Loader2, PanelsTopLeft, Play, Plus, Search, Trash2, Zap,
} from 'lucide-react'
import { communityFeed, remixPost, removePost, revokeRemix, savePost, type CommunityPost } from '@/api/community'
import type { Locale } from '@/i18n'
import { PostMedia } from '@/components/community/PostMedia'
import PublishPost from '@/components/community/PublishPost'
import { TrailTabs } from '@/components/market/Trail'
import { Button } from '@/components/ui/button'
import { useConfirm } from '@/components/ui/confirm'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { useAuthStore } from '@/stores/auth'
import { useLocale, useT } from '@/stores/locale'
import { recordTime, switchWorkspace, usePersonalWorkspace, useWorkspace } from '@/stores/workspacePrefs'
import { toast } from '@/lib/toast'
import '@/styles/community.css'

const scopes: [string, string][] = [['', '发现'], ['saved', '我的收藏'], ['mine', '我的发布']]
const types: [string, string][] = [['', '全部'], ['image', '图文'], ['video', '视频'], ['text', '文案与链接']]
const sources = [['', '全部来源'], ['system', '系统采集'], ['user', '用户发布']]
const modes = [['', '复刻权限'], ['remix', '可复刻'], ['free', '免费复刻'], ['paid', '积分复刻'], ['reference', '仅供参考']]

function Filter({ options, value, change }: { options: string[][]; value: string; change: (v: string) => void }) {
  return <label className="cm-filter">
    <select aria-label={options[0][1]} value={value} onChange={e => change(e.target.value)}>
      {options.map(([key, text]) => <option key={key} value={key}>{text}</option>)}
    </select>
    <ChevronDown size={14} aria-hidden />
  </label>
}

function Author({ post }: { post: CommunityPost }) {
  return post.source === 'system'
    ? <span className="cm-author"><BadgeCheck size={15} />系统采集</span>
    : <span className="cm-author"><CircleUserRound size={15} />用户{post.author && <span data-i18n-skip=""> · {post.author}</span>}</span>
}

function Access({ post }: { post: CommunityPost }) {
  const t = useT()
  return <span className="cm-access" data-mode={post.access}>
    {post.access === 'reference' ? '仅供参考' : post.access === 'free' ? <><Layers size={13} />免费复刻</>
      : <><Zap size={13} />{t(post.price + ' 积分复刻')}</>}
  </span>
}

function TextPreview({ post }: { post: CommunityPost }) {
  return <span className="cm-text" data-i18n-skip="">
    {post.link && <span><Link2 size={16} />{sourceHost(post.link)}</span>}
    <strong>{post.title}</strong>
    <span>{post.body}</span>
  </span>
}

function sourceHost(link: string) {
  try { return new URL(link).hostname } catch { return '' }
}

function localized(post: CommunityPost, locale: Locale) {
  return { ...post, ...post.translations?.[locale] }
}

function PostDetails({ post, management, close, saving, save, refresh }: {
  post: CommunityPost; management: boolean; close: () => void; saving: boolean; save: () => void; refresh: () => void
}) {
  const [index, setIndex] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [ask, confirmation] = useConfirm()
  const workspace = useWorkspace()
  const personal = usePersonalWorkspace()
  const navigate = useNavigate()
  const user = useAuthStore(s => s.user?.id)
  const t = useT()
  const price = post.unlocked || post.mine ? 0 : post.price
  const item = post.preview[index]

  async function remix() {
    if (busy || !user) return
    if (price && !await ask({
      title: '确认积分复刻',
      description: t('本次扣除 ' + price + ' 积分。同一作品只扣一次，运行模型另计费。'),
      confirm: t('支付 ' + price + ' 积分'),
    })) return
    setBusy(true)
    setError('')
    try {
      const { project_id, charged } = post.copy_id ? { project_id: post.copy_id, charged: 0 } : await remixPost(post.id, price)
      if (charged) window.dispatchEvent(new Event('credits:refresh'))
      refresh()
      const path = '/projects/' + project_id
      if (workspace.id) switchWorkspace(navigate, user, personal, '已切换到我的工作空间', path)
      else navigate(path)
    } catch (e) {
      setError(e instanceof Error ? e.message : '复刻失败')
      setBusy(false)
    }
  }

  async function withdraw(snapshotOnly: boolean) {
    if (!await ask(snapshotOnly
      ? { title: '停止复刻？', description: '将永久移除复刻快照，保留公开展示的内容和已有副本。', confirm: '停止复刻', danger: true }
      : { title: '下架作品？', description: '下架后将停止展示和复刻，已创建的副本会保留。', confirm: '下架', danger: true })) return
    setBusy(true)
    try {
      if (snapshotOnly) await revokeRemix(post.id)
      else await removePost(post.id, management)
      close()
      refresh()
    } catch (e) {
      setError(e instanceof Error ? e.message : '下架失败')
      setBusy(false)
    }
  }

  return <Dialog open onOpenChange={open => { if (!open && !busy) close() }}>
    <DialogContent aria-describedby={undefined} className={'cm-dialog cm-details' + (item ? '' : ' cm-no-media')}>
      {item && <div className="cm-stage">
        <PostMedia key={item.url} item={item} full />
        {post.preview.length > 1 && <div className="cm-strip">
          {post.preview.map((media, i) => <button key={i} aria-label={String(i + 1)} aria-pressed={index === i} onClick={() => setIndex(i)}>
            <PostMedia item={media} />
          </button>)}
        </div>}
      </div>}
      <section>
        <div className="cm-meta"><Author post={post} /><Access post={post} /></div>
        <DialogTitle data-i18n-skip="">{post.title}</DialogTitle>
        {post.body && <p data-i18n-skip="" className="cm-copy">{post.body}</p>}
        {post.link && sourceHost(post.link) && <a className="cm-source" href={post.link} target="_blank" rel="noopener noreferrer nofollow ugc">
          <ExternalLink size={15} />查看来源<span data-i18n-skip="">{sourceHost(post.link)}</span>
        </a>}
        {post.example_app && !management && <Link className="cm-source" to={'/apps/' + post.example_app}><ArrowUpRight size={16} />查看相关应用</Link>}
        <small>{recordTime(post.created_at).slice(0, 10)}</small>
        {post.access !== 'reference' && <div className="cm-package">
          <b><PanelsTopLeft size={16} />Artoday 画布</b>
          <span>{t(post.elements + ' 个元素 · ' + post.media + ' 份素材')}</span>
          <p>含输入与输出，副本保存到个人工作空间。运行模型另计费。</p>
          {!management && <Button disabled={busy} className="w-full" onClick={() => void remix()}>
            {busy ? <Loader2 className="animate-spin" /> : <Copy />}
            {post.copy_id ? '打开我的副本' : <>{t('一键复刻')} · {price ? t(price + ' 积分') : t(post.mine && post.price ? '作者免费' : '免费')}</>}
          </Button>}
        </div>}
        {error && <p role="alert" className="text-hot">{error}</p>}
        <div className="cm-detail-actions">
          {!management && <Button disabled={saving || busy} variant="outline" aria-pressed={post.saved} onClick={save}>
            {post.saved ? <Check /> : <Bookmark />}{post.saved ? '已收藏' : '收藏'} {post.saves || ''}
          </Button>}
          <Button variant="outline" onClick={() => void navigator.clipboard.writeText(location.origin + '/community?post=' + post.id)
            .then(() => toast.success('已复制链接')).catch(() => toast.error('无法写入剪贴板'))}>
            <Link2 />复制链接
          </Button>
          {post.mine && post.access !== 'reference' && <Button variant="ghost" disabled={busy} onClick={() => void withdraw(true)}>停止复刻</Button>}
          {(management || post.mine) && <Button variant="ghost" disabled={busy} onClick={() => void withdraw(false)}><Trash2 />下架</Button>}
        </div>
      </section>
      {confirmation}
    </DialogContent>
  </Dialog>
}

export default function CommunityView({ management = false }: { management?: boolean }) {
  const user = useAuthStore(s => s.user?.id)
  const [params, setParams] = useSearchParams()
  const [scope, setScope] = useState('')
  const [kind, setKind] = useState('')
  const [source, setSource] = useState('')
  const [access, setAccess] = useState('')
  const [search, setSearch] = useState('')
  const [q, setQ] = useState('')
  const [saving, setSaving] = useState('')
  const locale = useLocale()
  const client = useQueryClient()
  const refresh = () => void client.invalidateQueries({ queryKey: ['community', user] })
  const close = () => setParams({}, { replace: true })
  const postId = params.get('post')
  useEffect(() => {
    const timer = window.setTimeout(() => setQ(search.trim()), 220)
    return () => clearTimeout(timer)
  }, [search])
  const feed = useInfiniteQuery({
    queryKey: ['community', user, { scope, kind, source, access, q }],
    queryFn: ({ pageParam }) => communityFeed({ scope, kind, source, access, q, before: pageParam }),
    initialPageParam: '',
    getNextPageParam: page => page.more ? page.items.at(-1)?.id : undefined,
    retry: 1,
  })
  const posts = feed.data?.pages.flatMap(page => page.items) ?? []
  const detail = useQuery({
    queryKey: ['community', user, 'post', postId], enabled: !!postId,
    queryFn: async () => (await communityFeed({ id: postId! })).items[0] ?? null,
    placeholderData: posts.find(item => item.id === postId),
    retry: 1, gcTime: 0,
  })
  async function save(post: CommunityPost) {
    if (saving) return
    setSaving(post.id)
    try {
      await savePost(post.id, !post.saved)
      await client.invalidateQueries({ queryKey: ['community', user] })
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '收藏失败')
    } finally { setSaving('') }
  }

  return <main className="cm-page">
    <div className="cm-heading">
      <h1>爆款社区</h1>
      <div className="cm-controls">
        <label className="cm-search"><Search size={16} /><input type="search" placeholder="搜索作品、作者和正文" value={search} onChange={e => setSearch(e.target.value)} /></label>
        <Button className="cm-new" onClick={() => setParams({ publish: '1' })}><Plus />{management ? '系统采集' : '采集 / 发布'}</Button>
      </div>
    </div>
    <div className="cm-filters">
      <div className="cm-tab-groups">
        {!management && <TrailTabs className="cm-tabs" label="爆款社区" items={scopes} value={scope} change={setScope} />}
        <TrailTabs className="cm-kinds" label="媒体类型" items={types} value={kind} change={setKind} />
      </div>
      <div className="cm-controls">
        <Filter options={sources} value={source} change={setSource} />
        <Filter options={modes} value={access} change={setAccess} />
      </div>
    </div>
    <div className="cm-feed" aria-busy={feed.isFetching}>
      {posts.map(raw => {
        const post = localized(raw, locale)
        const item = post.preview[0]
        return <article key={post.id} className="cm-card">
          <button className="cm-open" onClick={() => setParams({ post: post.id })}>
            <span className="cm-cover">
              {item ? <PostMedia item={item} /> : <TextPreview post={post} />}
              {post.kind === 'video' && <span className="cm-count"><Play size={14} fill="currentColor" />视频</span>}
              {post.kind === 'image' && post.preview.length > 1 && <span className="cm-count"><ImageIcon size={14} />{post.preview.length}</span>}
            </span>
            <strong data-i18n-skip="">{post.title}</strong>
            <span className="cm-meta"><Author post={post} /><Access post={post} /></span>
          </button>
          {!management && <button className="cm-bookmark" disabled={!!saving} aria-pressed={post.saved}
            aria-label={post.saved ? '取消收藏' : '收藏作品'} onClick={() => void save(post)}>
            <Bookmark size={17} fill={post.saved ? 'currentColor' : 'none'} />
          </button>}
        </article>
      })}
    </div>
    <div className="cm-more">
      {feed.isPending ? <Loader2 className="animate-spin" /> : feed.isError
        ? <Button variant="outline" onClick={() => void feed.refetch()}>重试</Button>
        : !posts.length ? <p>{scope === 'saved' && !q && !source && !access && !kind ? '点击作品上的收藏图标，随时回来查看。' : '暂无符合条件的作品'}</p>
        : feed.hasNextPage && <Button variant="outline" disabled={feed.isFetching} onClick={() => void feed.fetchNextPage()}>加载更多</Button>}
    </div>
    {postId && (detail.data
      ? <PostDetails key={postId} post={localized(detail.data, locale)} management={management} close={close}
        saving={!!saving} save={() => void save(detail.data!)} refresh={refresh} />
      : <Dialog open onOpenChange={close}><DialogContent aria-describedby={undefined}>
        <DialogTitle>{detail.isPending ? '加载中…' : detail.isError ? '加载数据失败，请稍后重试' : '作品不存在或已下架'}</DialogTitle>
      </DialogContent></Dialog>)}
    {(params.has('publish') || params.has('project')) && <PublishPost management={management}
      initialProject={params.get('project') || undefined} close={close} published={id => {
        refresh()
        setParams({ post: id }, { replace: true })
      }} />}
  </main>
}
