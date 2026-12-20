import { useEffect, useState } from 'react'
import { Film, Loader2, Play, Search, Sparkles } from 'lucide-react'
import type { CommunityPost } from '@/api/community'
import { listCommunityVideoTemplates } from '@/api/viralVideo'
import type { ViralVideoRef } from '@/lib/viralVideo'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { cleanError } from '@/lib/brand'
import { normalizeMediaUrl } from '@/lib/media'
import { useT } from '@/stores/locale'

export function CommunityVideoPickerDialog({
  open,
  onOpenChange,
  onSelect,
  onSwitchLink,
  onSwitchUpload,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onSelect: (ref: ViralVideoRef, post: CommunityPost) => void
  onSwitchLink?: () => void
  onSwitchUpload?: () => void
}) {
  const t = useT()
  const [query, setQuery] = useState('')
  const [items, setItems] = useState<CommunityPost[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!open) return
    let active = true
    setLoading(true)
    setError('')
    const timer = window.setTimeout(() => {
      listCommunityVideoTemplates(query)
        .then((list) => {
          if (active) setItems(list)
        })
        .catch((err: any) => {
          if (active) setError(cleanError(err?.message) || t('爆款社区模板加载失败'))
        })
        .finally(() => {
          if (active) setLoading(false)
        })
    }, query ? 220 : 0)
    return () => {
      active = false
      window.clearTimeout(timer)
    }
  }, [open, query, t])

  const pickPost = (post: CommunityPost) => {
    const videoMedia = (post.preview ?? []).find((m) => m.type === 'video')
    const posterMedia = (post.preview ?? []).find((m) => m.type === 'image')
    if (!videoMedia?.url) return
    onSelect({
      url: normalizeMediaUrl(videoMedia.url),
      posterUrl: posterMedia?.url ? normalizeMediaUrl(posterMedia.url) : undefined,
      name: post.title || t('爆款社区模板'),
      author: post.author,
      transcript: post.body || undefined,
      sourceUrl: post.link || undefined,
      sourceKind: 'community',
    }, post)
    onOpenChange(false)
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="native flex max-h-[88dvh] max-w-4xl flex-col gap-4 bg-sheet!">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 pr-8 text-[17px]">
            <Film size={18} className="text-mark" />
            {t('复刻爆款社区模板')}
          </DialogTitle>
          <DialogDescription>
            {t('挑选社区里已验证的爆款带货视频模板，直接复用其钩子与运镜节奏。')}
          </DialogDescription>
        </DialogHeader>

        <div className="relative">
          <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-mute" />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('搜索品类、风格或爆款卖点，例如：美妆、开箱、3C…')}
            className="pl-9"
          />
        </div>

        <div className="min-h-[260px] flex-1 overflow-y-auto pr-1">
          {loading ? (
            <div className="flex h-52 items-center justify-center gap-2 text-sm text-mute">
              <Loader2 size={18} className="animate-spin" />
              {t('正在加载爆款社区模板…')}
            </div>
          ) : error ? (
            <div className="rounded-xl border border-hot/30 bg-hot/10 p-4 text-sm text-hot">{error}</div>
          ) : items.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-line px-6 py-12 text-center">
              <Sparkles size={24} className="text-mute" />
              <div className="space-y-1">
                <p className="text-sm font-semibold text-editor-text">
                  {query ? t('没有找到匹配的社区视频模板') : t('爆款社区暂未发布视频模板')}
                </p>
                <p className="text-xs text-mute">
                  {t('支持抖音、TikTok、Instagram Reels 和视频直链。有公开字幕时一并导入。')}
                </p>
              </div>
              <div className="flex flex-wrap justify-center gap-2 pt-1">
                {onSwitchLink && (
                  <Button type="button" size="sm" onClick={() => { onOpenChange(false); onSwitchLink() }}>
                    {t('粘贴链接')}
                  </Button>
                )}
                {onSwitchUpload && (
                  <Button type="button" size="sm" variant="outline" onClick={() => { onOpenChange(false); onSwitchUpload() }}>
                    {t('上传本地视频')}
                  </Button>
                )}
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 md:grid-cols-3">
              {items.map((post) => {
                const video = (post.preview ?? []).find((m) => m.type === 'video')
                const poster = (post.preview ?? []).find((m) => m.type === 'image')
                if (!video) return null
                return (
                  <div
                    key={post.id}
                    className="group flex flex-col overflow-hidden rounded-xl border border-line bg-panel/50 transition hover:border-mark/50"
                  >
                    <div className="relative aspect-[9/14] w-full overflow-hidden bg-black">
                      <video
                        src={normalizeMediaUrl(video.url)}
                        poster={poster ? normalizeMediaUrl(poster.url) : undefined}
                        muted
                        playsInline
                        preload="metadata"
                        onMouseEnter={(e) => { void e.currentTarget.play().catch(() => {}) }}
                        onMouseLeave={(e) => { e.currentTarget.pause(); e.currentTarget.currentTime = 0 }}
                        className="h-full w-full object-cover"
                      />
                      <span className="pointer-events-none absolute right-2 top-2 inline-flex items-center gap-1 rounded-full bg-black/60 px-2 py-0.5 text-[11px] text-white backdrop-blur-sm">
                        <Play size={10} fill="currentColor" />
                        {post.remixes > 0 ? `${post.remixes} ${t('次复刻')}` : t('爆款模板')}
                      </span>
                    </div>
                    <div className="flex flex-1 flex-col gap-2 p-3">
                      <div className="line-clamp-1 text-sm font-semibold text-editor-text">{post.title}</div>
                      {post.body && <p className="line-clamp-2 text-xs leading-relaxed text-mute">{post.body}</p>}
                      <div className="mt-auto flex items-center justify-between pt-1">
                        <span className="truncate text-[11px] text-mute">{post.author}</span>
                        <Button type="button" size="xs" onClick={() => pickPost(post)}>
                          {t('选作参考')}
                        </Button>
                      </div>
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
