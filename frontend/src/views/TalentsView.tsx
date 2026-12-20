import { AnimatedEmpty } from '@/components/AnimatedEmpty'
import { DisplayImage } from '@/components/ui/display-image'
import { useEffect, useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { TrailSearch, TrailTabs, TrailTitle } from '@/components/market/Trail'
import { StatusDot } from '@/components/flows/RunParts'
import { ArrowUpRight, UsersRound, Loader2, Plus } from 'lucide-react'
import { ViewGuide } from '@/components/talents/ViewGuide'
import { CreateTalentPage } from '@/components/talents/CreateTalentPage'
import { listTalents, type Talent } from '@/api/talents'
import { useTalentStore, viewCount } from '@/stores/talents'

type Filter = 'all' | 'ai' | 'real' | 'archived'

export const STATUS_LABEL: Record<Talent['status'], string> = {
  draft: '草稿',
  active: '可用',
  disabled: '已停用',
  archived: '已归档',
}

export function ConsentBadge({ t }: { t: Talent }) {
  if (t.source !== 'real') return null
  const map = {
    valid: ['已确认肖像授权', 'idle'],
    expiring: ['授权即将到期', 'warn'],
    expired: ['授权已过期', 'bad'],
    missing: ['缺少授权', 'bad'],
    none: ['', 'idle'],
  } as const
  const [label, tone] = map[t.consent_state]
  return label ? <StatusDot tone={tone} label={label} /> : null
}

/** Talent cards show the type, view count, availability, consent and regeneration status. */
function talentMeta(t: Talent) {
  const parts = [`${t.source === 'real' ? '真人模特' : 'AI 模特'} · ${viewCount(t)} 个视角`]
  if (t.status !== 'active') parts.push(STATUS_LABEL[t.status])
  if (t.source === 'real' && t.consent_state === 'expired') parts.push('授权已过期')
  else if (t.source === 'real' && t.consent_state === 'expiring') parts.push('授权即将到期')
  if (t.stale_views > 0) parts.push(`${t.stale_views} 个需重生成`)
  return parts.join(' · ')
}

function TalentCover({ talent }: { talent: Talent }) {
  const [failed, setFailed] = useState('')
  const { cover_url: url, cover_display_url: display } = talent
  const empty = !url || failed === url
  return (
    <div className="cover tall">
      {empty ? (
        <div className="talent-placeholder">
          <ViewGuide view="front" />
          <span>{url ? '图片加载失败' : '待设置正面基准'}</span>
        </div>
      ) : (
        <DisplayImage original={url} displayUrl={display} variant={480} alt={talent.name}
          onError={() => setFailed(url)} style={{ objectPosition: '50% 25%' }} />
      )}
      <span className="flag">{talent.source === 'real' ? '真人模特' : 'AI 模特'}</span>
    </div>
  )
}

export default function TalentsView() {
  const load = useTalentStore((s) => s.load)
  const [list, setList] = useState<Talent[] | null>(null)
  const [loadError, setLoadError] = useState(false)
  const [reload, setReload] = useState(0)
  const [filter, setFilter] = useState<Filter>('all')
  const [q, setQ] = useState('')
  const [params, setParams] = useSearchParams()
  // Use /talents?new=1 for the full creation page, including entries from Command-K and the talent picker.
  const creating = params.get('new') === '1'
  const archived = filter === 'archived'
  const startCreating = (source: Talent['source']) => setParams(source === 'real' ? { new: '1', type: 'real' } : { new: '1' })

  useEffect(() => {
    if (creating) return
    let current = true
    setList(null)
    setLoadError(false)
    const request = archived ? listTalents({ status: 'archived' }) : load(true)
    request.then(
      (items) => { if (current) setList(items) },
      () => { if (current) setLoadError(true) },
    )
    return () => { current = false }
  }, [archived, load, creating, reload])

  const shown = useMemo(() => {
    const query = q.trim().toLowerCase()
    return (list ?? []).filter((t) => (
      ((filter !== 'ai' && filter !== 'real') || t.source === filter)
      && (!query || t.name.toLowerCase().includes(query))
    ))
  }, [filter, list, q])

  if (creating)
    return (
      <CreateTalentPage
        tab={params.get('type') === 'real' ? 'real' : 'ai'}
        onTabChange={tab => {
          const next = new URLSearchParams(params)
          if (tab === 'real') next.set('type', 'real')
          else next.delete('type')
          setParams(next, { replace: true })
        }}
        onClose={() => setParams({}, { replace: true })}
      />
    )
  return (
    <div className="cape">
      <div className="page" aria-busy={!list && !loadError}>
        <TrailTitle title="模特库" sub="选择人物形象，用于试穿、场景图与视频。">
          <button className="action primary" onClick={() => startCreating(filter === 'real' ? 'real' : 'ai')}>
            <Plus size={16} />
            新建模特
          </button>
        </TrailTitle>
        <div className="col">
          <div className="between filterbar">
            <TrailTabs<Filter>
              label="筛选模特"
              value={filter}
              change={setFilter}
              items={[
                ['all', '全部'],
                ['ai', 'AI 模特'],
                ['real', '真人模特'],
                ['archived', '已归档'],
              ]}
            />
            <TrailSearch label="搜索模特" value={q} change={setQ} />
          </div>
          {loadError ? (
            <div className="sheet center">
              <p role="alert">模特列表加载失败</p>
              <button className="action" onClick={() => setReload((count) => count + 1)}>重试</button>
            </div>
          ) : !list ? (
            <Loader2 className="animate-spin" />
          ) : !shown.length ? (
            <div className="sheet center empty col">
              <AnimatedEmpty scene={q ? 'search' : 'folder'} />
              {q ? '没有匹配的模特' : filter === 'archived' ? '没有归档的模特' : '还没有模特'}
            </div>
          ) : (
            <div className="four">
              {shown.map((t) => (
                <Link key={t.id} to={'/talents/' + t.id} className="tile">
                  <TalentCover talent={t} />
                  <div className="info">
                    <div className="between">
                      <b>{t.name}</b>
                      <ArrowUpRight size={15} />
                    </div>
                    <small>{talentMeta(t)}</small>
                  </div>
                </Link>
              ))}
            </div>
          )}
          <div className="sheet">
            <div className="between filterbar">
              <div className="row gap">
                <div className="badge">
                  <UsersRound size={22} />
                </div>
                <div className="info">
                  <b>创建专属模特</b>
                  <small>使用文字描述生成形象，或上传已获授权的真人照片。</small>
                </div>
              </div>
              <div className="row">
                <Link className="action" to="/talents?new=1&type=real">
                  添加真人模特
                </Link>
                <button className="action primary" onClick={() => startCreating('ai')}>
                  <Plus size={16} />
                  创建 AI 模特
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
