import { Box, Clapperboard, Film, Flame, Layers, Plus, Scissors, Shirt, Smartphone, SquarePlay } from 'lucide-react'
import { videoPresets } from '@/lib/videoRecipe'
import { videoCategory } from '@/lib/market'

// Keep IDs stable for project links and local bookmarks. No workspace mutations here.
export function videoEntries(t: (s: string) => string, inStudio = false) {
  return [
    {
      id: 'viral_clone',
      route: '/apps/viral-video',
      aliases: 'tiktok 抖音 带货 爆款 复刻 同款 viral ecommerce clone video',
      icon: Flame,
      title: t('TikTok 带货视频爆款复刻'),
      desc: [t('参考视频'), t('画面来源'), t('逐镜控制')].join(' · '),
    },
    { id: 'episode', aliases: '30分钟 长视频 电视剧 连续剧 long form series', icon: Film, title: t('长剧制作'), desc: [t('全剧设定'), t('分场脚本'), t('同期对白'), t('固定旁白'), t('逐镜审核'), 'MP4'].join(' · ') },
    { id: 'drama', aliases: '短剧制作 短视频 剧本 short drama', icon: Clapperboard, title: t('视频短剧'), desc: t('AI 编剧') + ' · ' + t('分镜脚本') },
    { id: 'ugc', aliases: '商品口播 带货 短视频', icon: Smartphone, title: t('UGC 商品视频'), desc: [t('开场提问'), t('实物演示'), t('自然收尾')].join(' · ') },
    { id: 'media', aliases: '视频剪辑 视频拼接 video editing', icon: Scissors, title: t('从已有素材剪辑'), desc: t('上传') + ' / ' + t('画布') },
    { id: 'home', aliases: '时间轴 剪辑 timeline', icon: Plus, title: inStudio ? t('自由分镜') : t('视频创作'),
      desc: inStudio ? t('从空白时间轴开始') : t('自由分镜') + ' · ' + t('继续剪辑') },
    ...videoPresets(t).map((recipe, i) => ({
      id: recipe.id, recipe, icon: [SquarePlay, Shirt, Box][i] ?? Film, title: recipe.name, desc: recipe.desc,
    })),
    { id: 'story_film', icon: Layers, title: t('分镜短片'), desc: t('一句创意生成分镜') },
  ]
}
export type VideoEntry = ReturnType<typeof videoEntries>[number]

export function matchVideos(entries: VideoEntry[], q: string, category: string, saved?: string[]) {
  const terms = q.trim().toLowerCase().split(/\s+/)
  return entries.filter(entry => {
    if (saved && !saved.includes('video:' + entry.id)) return false
    const text = [category, videoCategory, 'video', entry.id, entry.title, entry.desc, 'aliases' in entry && entry.aliases || ''].join(' ').toLowerCase()
    return terms.every(term => text.includes(term))
  })
}
