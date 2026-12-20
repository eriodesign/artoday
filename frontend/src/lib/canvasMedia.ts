import { uploadAsset } from '@/api/engine'
import { listLibrary } from '@/api/library'
import { listTalents, PACK_VIEWS } from '@/api/talents'
import { useBoardStore } from '@/stores/board'
import type { ChoreographyAgent } from './agentChoreography'
import { placeRow, sizeForNatural, sizeForRatio } from './boardLayout'
import { fetchLinkImport, placeLibraryImages } from './boardUpload'
import { attachUploadedMediaToOp, decodeUploadMedia, validateOpUploadTarget } from './canvasExternalRun'
import {
  AUDIO_COLLECTIONS, availableCharacterViews, characterViews, collections, filterReferences,
  loadReferences, referenceMediaUrl, referenceName, saveReference, visualCollections,
  type CharacterView, type Collection,
} from './referenceLibrary'
import { studioActions } from './studioActions'
import { loadVideoMeta, normalizeMediaUrl, uploadFile } from './media'
import http from './http'
import type { VideoElement } from '@/types/board'

type Picture = { url: string; width?: number | null; height?: number | null }

export async function canvasMedia(
  name: string,
  args: Record<string, unknown>,
  check: () => void,
  session?: number,
  agent?: ChoreographyAgent,
) {
  const { source, id, url } = args
  const b = useBoardStore.getState()
  const search = name === 'canvas_search'
  const query = String(args.query ?? '').trim()
  const start = Number(args.offset) || 0
  function place(images: Picture[]) {
    check()
    if (!images.length || images.some(i => !i.url)) throw new Error('没有可导入的图片')
    return placeLibraryImages(images)
  }
  if (name === 'canvas_upload') {
    const decoded = decodeUploadMedia(String(args.data ?? ''))
    const filename = String(args.name || (decoded.mediaKind === 'video' ? 'upload.mp4' : decoded.mediaKind === 'audio' ? 'upload.mp3' : 'upload.png'))
    const opId = typeof args.opId === 'string' && args.opId.trim() ? args.opId.trim() : undefined
    const claimId = typeof args.claimId === 'string' && args.claimId.trim() ? args.claimId.trim() : undefined
    if (opId) {
      validateOpUploadTarget(opId, decoded.mediaKind, agent, claimId)
    }
    if (decoded.mediaKind === 'audio') {
      const asset = await uploadAsset(decoded.blob, b.projectId, filename)
      check()
      if (asset.type !== 'audio') throw new Error('音频上传失败')
      return { assetId: asset.id, url: asset.url.split(/[?#]/)[0], type: 'audio', name: filename }
    }
    const uploaded = await uploadFile(decoded.blob, b.projectId, filename)
    check()
    if (opId) {
      return attachUploadedMediaToOp(
        session ?? b.session,
        opId,
        decoded.mediaKind,
        { url: uploaded.url, width: uploaded.width, height: uploaded.height, duration: uploaded.duration, name: filename },
        {
          claimId,
          provider: typeof args.provider === 'string' ? args.provider : undefined,
          model: typeof args.model === 'string' ? args.model : undefined,
          summary: typeof args.summary === 'string' ? args.summary : undefined,
          prompt: typeof args.prompt === 'string' ? args.prompt : undefined,
        },
        check,
        agent,
      )
    }
    if (decoded.mediaKind === 'video') {
      const normalized = normalizeMediaUrl(uploaded.url)
      const meta = uploaded.width && uploaded.height
        ? { w: uploaded.width, h: uploaded.height, duration: Number(uploaded.duration) || 0 }
        : await loadVideoMeta(normalized).catch(() => ({ w: 0, h: 0, duration: Number(uploaded.duration) || 0 }))
      const size = meta.w && meta.h ? sizeForNatural(meta.w, meta.h, 'video') : sizeForRatio(16 / 9, 'video')
      const [pos] = placeRow(useBoardStore.getState().elements, [size], { origin: useBoardStore.getState().viewCenter })
      const now = Date.now()
      const video: VideoElement = {
        id: b.newId(),
        kind: 'video',
        url: normalized,
        ...(meta.w && meta.h ? { naturalW: meta.w, naturalH: meta.h } : {}),
        ...(meta.duration > 0 ? { duration: meta.duration } : {}),
        x: pos.x,
        y: pos.y,
        w: size.w,
        h: size.h,
        label: b.nextLabel('video'),
        name: filename,
        meta: { op: 'upload', createdAt: now },
        createdAt: now,
      }
      b.addElements([video], { select: true })
      b.focus([video.id])
      b.saveSoon()
      return { videoIds: [video.id] }
    }
    return place([uploaded])
  }
  if (!search && (source === 'page' || source === 'image')) {
    if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) throw new Error('请提供商品页或图片的 HTTP(S) 链接')
    if (source === 'page') {
      const res = await fetchLinkImport(url, b.projectId)
      return { ...place(res.images.slice(0, Number(args.count) || 1)), title: res.title, available: res.images.length }
    }
    const [result] = await http.post<unknown, { ok: boolean; asset?: Picture }[]>('/import/urls', { urls: [url] })
    if (!result?.ok || !result.asset) throw new Error('无法导入图片直链')
    return place([result.asset])
  }
  if (!search && !id) throw new Error('请传入图库条目 id')
  if (source === 'talents') {
    const talents = await listTalents({ usable: true })
    if (search) {
      const rows = talents.filter(t => (t.id + ' ' + t.name).toLowerCase().includes(query.toLowerCase()))
      return { total: rows.length, items: rows.slice(start, start + 50).map(t => ({ id: t.id, name: t.name, views: PACK_VIEWS.filter(v => t.views?.[v]) })) }
    }
    const talent = talents.find(t => t.id === id)
    const views = PACK_VIEWS.filter(v => talent?.views?.[v] && (!args.view || v === args.view))
    if (!talent || !views.length) throw new Error('模特或视图不可用')
    check()
    const before = new Set(useBoardStore.getState().elements.map(e => e.id))
    studioActions.addTalentToBoard(talent, views.slice(0, Number(args.count) || 1))
    return { imageIds: useBoardStore.getState().elements.filter(e => !before.has(e.id)).map(e => e.id) }
  }
  if (typeof source === 'string' && AUDIO_COLLECTIONS.has(source as Collection)) {
    const group = source as Collection
    const rows = await loadReferences(group)
    if (search) {
      const matches = filterReferences(rows, query.replace(collections[group], '').replace('·', '').trim(), '', '')
      return {
        total: matches.length,
        items: matches.slice(start, start + 50).map(row => ({
          id: row[0], category: row[1], title: row[2],
          ...(row[7]?.d ? { duration: row[7].d } : {}),
        })),
      }
    }
    const row = rows.find(r => r[0] === id)
    if (!row) throw new Error('音频库未找到该编号')
    const mediaUrl = referenceMediaUrl(group, row, { large: true })
    if (!mediaUrl) throw new Error('未能读取音频')
    const resp = await fetch(mediaUrl, { referrerPolicy: 'no-referrer' })
    if (!resp.ok) throw new Error('未能读取音频')
    const blob = await resp.blob()
    const filename = referenceName(group, row)
    const asset = await uploadAsset(blob, b.projectId, filename)
    check()
    if (asset.type !== 'audio') throw new Error('音频导入失败')
    return { assetId: asset.id, url: asset.url.split(/[?#]/)[0], type: 'audio', name: row[2] || filename }
  }
  if (typeof source === 'string' && visualCollections.includes(source as Collection)) {
    const group = source as Collection
    const rows = await loadReferences(group)
    if (search) {
      const matches = filterReferences(rows, query.replace(collections[group], '').replace('·', '').trim(), '', '')
      return {
        total: matches.length,
        items: matches.slice(start, start + 50).map(row => ({
          id: row[0], category: row[1], title: row[2],
          ...(group === 'characters' ? { views: availableCharacterViews(row) } : {}),
        })),
      }
    }
    const row = rows.find(r => r[0] === id)
    if (!row) throw new Error('灵感图库未找到该编号')
    check()
    const view = typeof args.view === 'string' && args.view in characterViews ? args.view as CharacterView : undefined
    return place([await saveReference(group, row, false, view)])
  }
  if (source !== 'photos' && source !== 'generated' && source !== 'favorites') throw new Error('请指定图库来源')
  const page = await listLibrary({ scope: source, q: query || undefined, before_id: args.before as string | undefined, limit: 100, type: 'image' })
  if (search) return { next: page.next_before_id, items: page.items.map(({ id, name, group, width, height }) => ({ id, name, group, width, height })) }
  const item = page.items.find(a => a.id === id)
  if (!item) throw new Error('请用 canvas_search 核对素材编号、查询词和分页条件')
  return place([item])
}
