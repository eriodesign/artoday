import type { AppEntry } from '@/lib/appCatalog'
import { currentLocale, t } from '@/stores/locale'
import catalog from './capeApps.json'

const entries = new Map(catalog.map((app, order) => [app.id, { ...app, order }]))
// Keep the advanced schemas registered for saved forms, canvas nodes and old runs.
// Discovery and global search send one-click operations to the media workspace.
const mediaTools = [
  { recipe: 'remove_watermark', tool: 'watermark', aliases: '去除水印 消除水印 一键去水印' },
  { recipe: 'batch_upscale', tool: 'upscale', aliases: '增强高清 高清放大 超分 变清晰' },
  { recipe: 'batch_cutout', tool: 'cutout', aliases: '透明抠图 去背景 去底 透明背景 智能抠图' },
] as const
const extraMediaTools = [
  { tool: 'white', title: '一键白底', aliases: '纯白底 白底图 商品白底 去底' },
  { tool: 'color', title: '纯色换底', aliases: '换底色 证件底 背景色' },
  { tool: 'standard', title: '主图规范', aliases: '规范尺寸 留白 居中 电商主图尺寸' },
  { tool: 'erase', title: '精准消除', aliases: '涂抹消除 去路人 去瑕疵 橡皮擦' },
  { tool: 'fill', title: '局部重绘', aliases: '涂抹重绘 局部修改 补画' },
  { tool: 'remove_text', title: '一键去字', aliases: '去文字 清除文字 抹字' },
  { tool: 'translate', title: '图片翻译', aliases: '多语言 翻译文字 跨境翻译' },
  { tool: 'try_on', title: '虚拟试衣', aliases: '试穿 换装 上身' },
  { tool: 'scene', title: '场景替换', aliases: '换场景 换背景 棚拍场景' },
  { tool: 'video_upscale', title: '视频高清', aliases: '视频超分 视频增强 清晰度' },
  { tool: 'video_watermark', title: '视频去水印', aliases: '去除视频水印 视频抹标' },
  { tool: 'video_background', title: '视频换背景', aliases: '视频抠图 视频去背' },
  { tool: 'video_erase', title: '视频消除', aliases: '视频去物体 视频去人' },
] as const
export const mediaShortcuts = mediaTools.map((item) => ({
  ...item,
  title: entries.get(item.recipe)!.title,
  to: '/apps/tools?tool=' + item.tool,
}))
export const allMediaShortcuts = [
  ...mediaShortcuts,
  ...extraMediaTools.map((item) => ({
    ...item,
    recipe: '' as const,
    to: '/apps/tools?tool=' + item.tool,
  })),
]
// EditorShelf already lists all 13 image editing tools under Discover.
// Keep single out of the main feed while preserving /apps/single, /apps/t/single, /apps/edit/* and canvas node compatibility.
export const discoverApps = catalog.filter(
  (app) => app.id !== 'single' && !mediaTools.some(({ recipe }) => recipe === app.id),
)
const discoverIds = new Set(discoverApps.map((app) => app.id))
export const editorCategory = '图片编辑'
export const videoCategory = '视频制作'
export const videoLibrary = '/apps?group=' + encodeURIComponent(videoCategory)
export const appGroups = ['全部', editorCategory, videoCategory, ...new Set(discoverApps.map((app) => app.category))]

export function matchingTools(query: string) {
  const terms = query.trim().toLowerCase().split(/\s+/)
  if (!terms[0]) return []
  const localized = currentLocale() !== 'zh'
  return allMediaShortcuts.filter(({ title, aliases }) => {
    const tokens = localized
      ? ['媒体工具', t('媒体工具'), title, t(title), aliases].join(' ').toLowerCase()
      : ('媒体工具 ' + title + ' ' + aliases).toLowerCase()
    return terms.every((term) => tokens.includes(term))
  })
}

export function marketApps(apps: AppEntry[], tab: string, group: string, query: string, saved: string[]) {
  const pinsOnly = tab === 'pinned' || tab === 'saved'
  const terms = query.toLowerCase().trim().split(/\s+/)
  const localized = currentLocale() !== 'zh'
  const rank = (id: string) => entries.get(id)?.order ?? catalog.length
  return apps
    .filter((app) => {
      const entry = entries.get(app.id)
      if (tab === 'mine' && app.category !== '我的应用') return false
      if (pinsOnly && !saved.includes(app.id)) return false
      if (tab === 'discover' && !discoverIds.has(app.id)) return false
      if (tab === 'discover' && group !== '全部' && group !== 'all' && entry?.category !== group) return false
      const tags = app.outputs.some((o) => o.kind === 'video')
        ? app.needs.length
          ? '图生视频'
          : '文生视频'
        : app.id === 'text_to_image'
          ? '文生图'
          : ''
      const text = [
        entry?.title,
        localized && entry?.title ? t(entry.title) : '',
        entry?.keywords,
        entry?.category,
        localized && entry?.category ? t(entry.category) : '',
        app.title,
        localized ? t(app.title) : '',
        app.desc,
        localized ? t(app.desc) : '',
        app.category,
        ...app.needs,
        app.outputsText,
        tags,
        mediaShortcuts.find(({ recipe }) => recipe === app.id)?.aliases,
        app.run ? '' : '画布专用',
      ]
        .join(' ')
        .toLowerCase()
      return terms.every((term) => text.includes(term))
    })
    .sort((a, b) => (pinsOnly ? saved.indexOf(a.id) - saved.indexOf(b.id) : rank(a.id) - rank(b.id)))
}
