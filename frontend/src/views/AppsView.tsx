import { DraftInput } from '@/components/ui/DraftField'
import { AnimatedEmpty } from '@/components/AnimatedEmpty'
import { SharedApps } from '@/components/flows/SharedApps'
import { Cover, TrailTitle } from '@/components/market/Trail'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { WandSparkles, ArrowRight, ArrowUpRight, Upload, Folder, Plus, Search, Pin } from 'lucide-react'
import { useMarketQuery } from '@/components/market/useMarketQuery'
import { MarketAppCard } from '@/components/market/MarketAppCard'
import { EditorShelf } from '@/components/market/EditorShelf'
import { toolDesign } from '@/components/ToolIcon'
import { editorGroups } from '@/lib/marketEditor'
import { appGroups, editorCategory, videoCategory, marketApps, matchingTools } from '@/lib/market'
import { PinnedApps, usePinnedIds } from '@/components/market/AppPins'
import { VideoShelf } from '@/components/market/VideoShelf'
import { matchVideos, videoEntries } from '@/components/video/entries'
import { useT } from '@/stores/locale'
import { appCatalog } from '@/lib/appCatalog'
import { allRecipes, useRecipeStore } from '@/stores/recipes'
import { parseRecipeJson } from '@/lib/recipeJson'
import { toast } from '@/lib/toast'

import '@/styles/inbox.css'

const editorGroupCount = editorGroups('').length

export default function AppsView() {
  const t = useT()
  const mine = useRecipeStore((s) => s.mine)
  const { params, change, q } = useMarketQuery()
  const tab = params.get('tab') === 'saved' ? 'pinned' : params.get('tab') || 'discover'
  const group = params.get('group') || '全部'
  const pinned = usePinnedIds()
  const [sharedCount, setSharedCount] = useState(0)
  const navigate = useNavigate()
  const fileRef = useRef<HTMLInputElement>(null)
  // 导入应用（CLAUDE.md §35 T4）：别处「导出 JSON」的应用，导入后成为我的应用
  const importApp = async (f: File) => {
    const r = parseRecipeJson(await f.text())
    if (!r) {
      toast.error('不是有效的应用文件（需要「导出 JSON」得到的 .creator-app.json）')
      return
    }
    const imported = await useRecipeStore.getState().save(r, `从文件导入：${f.name}`)
    if (imported) navigate(`/apps/${encodeURIComponent(imported.id)}/edit`)
  }
  useEffect(() => {
    if (!useRecipeStore.getState().loaded) void useRecipeStore.getState().load()
  }, [])
  const apps = useMemo(() => appCatalog(allRecipes(mine)), [mine])
  const shown = marketApps(apps, tab, group, q, pinned)
  const editors = tab === 'pinned' ? editorGroups(q, pinned)
    : tab === 'discover' && (group === editorCategory || group === '全部' || (group === '基础创作' && q))
      ? editorGroups(q) : []
  const entries = useMemo(() => videoEntries(t), [t])
  const videos = tab === 'pinned' ? matchVideos(entries, q, t(videoCategory), pinned)
    : tab === 'discover' && (group === videoCategory || group === '全部') ? matchVideos(entries, q, t(videoCategory)) : []
  const tools = tab === 'discover' && group !== editorCategory && group !== videoCategory ? matchingTools(q) : []
  const featured = tab === 'discover' && group === '全部' && !q.trim()
  const reset = () => change({ tab: '', group: '', q: '' })
  return (
    <div className="cape">
      <div className="page app-directory">
        <TrailTitle
          title={tab === 'mine' ? '我的应用' : tab === 'pinned' ? '我的常用' : '应用中心'}
          sub={tab === 'mine' ? '管理草稿和副本，或导入已保存的应用文件。' : '选择想要的成品，查看示例，再按需填写参数。'}
        >
          <div className="row app-directory-actions">
            <input
              ref={fileRef}
              type="file"
              accept=".json,application/json"
              hidden
              onChange={(e) => {
                const f = e.target.files?.[0]
                if (f) void importApp(f)
                e.target.value = ''
              }}
            />
            {tab === 'mine' && (
              <button type="button" className="action" onClick={() => fileRef.current?.click()}>
                <Upload size={16} />
                导入应用
              </button>
            )}
            {tab !== 'pinned' && (
              <Link className="action" title="我的常用" to="/apps?tab=pinned">
                <Pin size={16} />
                我的常用{pinned.length > 0 ? ` (${pinned.length})` : ''}
              </Link>
            )}
            {tab === 'discover' ? (
              <Link className="action" to="/apps?tab=mine">
                <Folder size={16} />
                我的应用
              </Link>
            ) : (
              <Link className="action" to="/apps">
                应用中心
              </Link>
            )}
            <Link className="action" to="/apps/tools"><WandSparkles size={16} />媒体工具</Link>
            <Link className="action primary" to="/apps/new">
              <Plus size={16} />
              新建应用
            </Link>
          </div>
        </TrailTitle>
        {featured && <PinnedApps />}
        {tab === 'mine' && <SharedApps query={q} onCount={setSharedCount} />}
        <div className="col">
          {featured && (
            <div className="hero">
              <div className="col">
                <h2>产品主图</h2>
                <p>按平台选择主图类型，逐张安排商品、人物和文案。</p>
                <Link to="/apps/product_main" className="action">
                  <ArrowRight size={16} />
                  查看应用
                </Link>
              </div>
              <Cover pic="/market/product_main-cover.webp" />
            </div>
          )}
          <div className="between filterbar">
            <div className="wrap">
              {tab === 'discover' &&
                appGroups.map((g) => (
                  <button
                    type="button"
                    key={g}
                    className={group === g ? 'pill active' : 'pill'}
                    aria-pressed={group === g}
                    onClick={() => change({ group: g })}
                  >
                    {t(g)}{g === videoCategory && <span>{entries.length}</span>}{g === editorCategory && <span>{editorGroupCount}</span>}
                  </button>
                ))}
            </div>
            <label className="row search">
              <Search size={16} />
              <DraftInput delay={260} type="search" value={q} aria-label="搜索应用" placeholder="搜索应用或媒体工具" onCommit={(q) => change({ q })} />
            </label>
          </div>
          {videos.length > 0 && <VideoShelf entries={videos}
            expand={featured ? () => change({ group: videoCategory }) : undefined} />}
          {editors.length > 0 && <EditorShelf groups={editors}
            expand={featured ? () => change({ group: editorCategory }) : undefined} />}
          {tools.length > 0 && (
            <section className="tool-hits" aria-label="匹配的媒体工具">
              {tools.map(({ tool, to, title }) => {
                const entry = toolDesign[tool]
                const Icon = entry?.[0] ?? WandSparkles
                const description = entry?.[1] ?? '在媒体工具工作台打开并处理素材。'
                return (
                  <Link key={tool} className="tool-hit" to={to}>
                    <span className="hit-icon"><Icon size={21} aria-hidden /></span>
                    <span><small>媒体工具</small><b>{title}</b><small>{description}</small></span>
                    <ArrowUpRight size={18} aria-hidden />
                  </Link>
                )
              })}
            </section>
          )}
          {featured && <h2>全部应用</h2>}
          {shown.length ? (
            <div className={tab === 'mine' ? 'three' : 'four catalog'}>
              {shown.map((app) => (
                <MarketAppCard key={app.id} app={app} />
              ))}
            </div>
          ) : !tools.length && !editors.length && !videos.length && !(tab === 'mine' && sharedCount > 0) && (
            <div className="sheet col center empty">
              <AnimatedEmpty scene={q ? 'search' : 'folder'} />
              <h2>{q ? '没有匹配的应用' : tab === 'mine' ? '还没有自己的应用' : tab === 'pinned' ? '还没有常用应用' : '暂无应用'}</h2>
              <p>
                {tab === 'pinned' && !q ? t('悬停应用卡片点击图钉，或在「⋯」中添加常用应用。') : '换一个关键词，或从现有应用复制一份。'}
              </p>
              <button type="button" className="action primary" onClick={reset}>
                浏览应用
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
