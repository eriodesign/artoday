import { canPickAsset, libraryKind } from './libraryMedia'
import type { LibraryAsset } from '@/api/library'
import { toast } from '@/lib/toast'
import http from '@/lib/http'
import { useBoardStore } from '@/stores/board'
import { placeRow, sizeForNatural, sizeForRatio } from '@/lib/boardLayout'
import { fileMediaKind, normalizeMediaUrl, loadImageSize, loadVideoMeta, uploadFile } from '@/lib/media'
import { clearUploadTask, registerUploadPreview, registerUploadTask, revokePreview } from '@/lib/uploadPreview'
import type { ImageElement, PendingElement, TextElement, VideoElement } from '@/types/board'

/**
 * Show a local blob URL immediately, report upload progress and replace the preview with the remote URL
 * on completion.
 */
export async function addFilesToBoard(files: File[], at?: { x: number; y: number }) {
  const board = useBoardStore.getState()
  const media = files.filter((f) => fileMediaKind(f))
  if (media.length === 0) {
    toast.error('仅支持图片或视频文件')
    return []
  }
  const origin = at ?? board.viewCenter
  const now = Date.now()
  const labels = media.map((f) => board.nextLabel(fileMediaKind(f)!))
  const previewUrls = media.map((f) => {
    try {
      return typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function' ? URL.createObjectURL(f) : undefined
    } catch {
      return undefined
    }
  })
  // Read dimensions locally to place assets at their real proportions without waiting or overlapping.
  const probed = await Promise.all(media.map(async (f, i) => {
    if (fileMediaKind(f) === 'video') {
      const meta = previewUrls[i]
        ? await loadVideoMeta(previewUrls[i]!).catch(() => ({ w: 0, h: 0, duration: 0 }))
        : { w: 0, h: 0, duration: 0 }
      const size = meta.w && meta.h ? sizeForNatural(meta.w, meta.h, 'video') : sizeForRatio(16 / 9, 'video')
      return { size, naturalW: meta.w, naturalH: meta.h, duration: meta.duration }
    }
    try {
      const bmp = await createImageBitmap(f)
      const size = sizeForNatural(bmp.width, bmp.height, 'image')
      const naturalW = bmp.width
      const naturalH = bmp.height
      bmp.close()
      return { size, naturalW, naturalH, duration: 0 }
    } catch {
      return { size: { w: 400, h: 400 }, naturalW: 0, naturalH: 0, duration: 0 }
    }
  }))
  if (useBoardStore.getState().session !== board.session) {
    for (const u of previewUrls) revokePreview(u)
    return []
  }
  const positions = placeRow(useBoardStore.getState().elements, probed.map((p) => p.size), { origin })
  const pendings: PendingElement[] = media.map((f, i) => ({
    id: board.newId(),
    kind: 'pending',
    mediaKind: fileMediaKind(f)!,
    taskId: 'upload',
    previewUrl: previewUrls[i],
    status: 'running',
    title: '上传中',
    name: f.name,
    statusText: f.name,
    progress: 0,
    x: positions[i].x,
    y: positions[i].y,
    w: probed[i].size.w,
    h: probed[i].size.h,
    createdAt: now,
  }))
  board.addElements(pendings)

  const created: string[] = []
  const runUpload = async (pendingId: string, file: File, index: number): Promise<string> => {
    const kind = fileMediaKind(file)!
    const previewUrl = previewUrls[index]
    const localMeta = probed[index]
    let lastPct = -1
    const onProgress = (rawPct: number) => {
      const st = useBoardStore.getState()
      if (st.session !== board.session) return
      const cur = st.get(pendingId)
      if (cur?.kind !== 'pending' || cur.status !== 'running') return
      const mapped = rawPct >= 100 ? 95 : Math.max(1, Math.min(92, Math.round(rawPct * 0.92)))
      if (mapped === lastPct) return
      lastPct = mapped
      st.updateElement(pendingId, {
        progress: mapped,
        statusText: rawPct >= 100 ? '正在保存' : file.name,
      } as Partial<PendingElement>)
    }

    try {
      const asset = await uploadFile(file, board.projectId, file.name, onProgress)
      const st = useBoardStore.getState()
      if (st.session !== board.session) {
        clearUploadTask(pendingId)
        revokePreview(previewUrl)
        return ''
      }
      const current = st.get(pendingId)
      if (current?.kind !== 'pending') {
        clearUploadTask(pendingId)
        revokePreview(previewUrl)
        return ''
      }
      clearUploadTask(pendingId)
      if (kind === 'image') {
        const dims = asset.width && asset.height
          ? { w: asset.width, h: asset.height }
          : localMeta.naturalW && localMeta.naturalH
            ? { w: localMeta.naturalW, h: localMeta.naturalH }
            : await loadImageSize(asset.url).catch(() => ({ w: 1, h: 1 }))
        const size = localMeta.naturalW ? { w: current.w, h: current.h } : sizeForNatural(dims.w, dims.h, 'image')
        if (previewUrl) registerUploadPreview(asset.url, previewUrl)
        const el: ImageElement = {
          id: st.newId(), kind: 'image', url: asset.url, naturalW: dims.w, naturalH: dims.h,
          x: current.x, y: current.y, w: size.w, h: size.h, label: labels[index], name: file.name,
          meta: { op: 'upload', createdAt: Date.now() }, createdAt: Date.now(),
        }
        st.replaceElement(pendingId, [el])
        return el.id
      }
      const meta = localMeta.naturalW && localMeta.naturalH
        ? { w: localMeta.naturalW, h: localMeta.naturalH, duration: localMeta.duration }
        : await loadVideoMeta(asset.url).catch(() => ({ w: 16, h: 9, duration: 0 }))
      const size = localMeta.naturalW ? { w: current.w, h: current.h } : sizeForNatural(meta.w, meta.h, 'video')
      const el: VideoElement = {
        id: st.newId(), kind: 'video', url: asset.url, naturalW: meta.w, naturalH: meta.h, duration: meta.duration,
        x: current.x, y: current.y, w: size.w, h: size.h, label: labels[index], name: file.name,
        meta: { op: 'upload', createdAt: Date.now() }, createdAt: Date.now(),
      }
      st.replaceElement(pendingId, [el])
      revokePreview(previewUrl)
      return el.id
    } catch (err: any) {
      const st = useBoardStore.getState()
      if (st.session !== board.session || !st.get(pendingId)) {
        clearUploadTask(pendingId)
        revokePreview(previewUrl)
        return ''
      }
      st.updateElement(pendingId, {
        status: 'error',
        progress: 0,
        error: err?.message || '上传失败',
      } as Partial<PendingElement>)
      registerUploadTask(pendingId, () => {
        const cur = useBoardStore.getState()
        if (cur.session !== board.session || cur.get(pendingId)?.kind !== 'pending') return
        cur.updateElement(pendingId, {
          status: 'running',
          progress: 0,
          statusText: file.name,
          error: undefined,
        } as Partial<PendingElement>)
        void runUpload(pendingId, file, index).then((id) => {
          if (id && useBoardStore.getState().session === board.session) useBoardStore.getState().saveSoon()
        })
      })
      return ''
    }
  }

  await Promise.all(media.map(async (file, i) => {
    const id = await runUpload(pendings[i].id, file, i)
    if (id) created[i] = id
  }))
  if (useBoardStore.getState().session !== board.session) return []
  if (created.filter(Boolean).length) useBoardStore.getState().saveSoon()
  return created.filter(Boolean)
}

export interface LinkImport {
  title: string
  text: string
  source_url: string
  cardTitle?: string
  images: Array<{
    url: string
    width: number
    height: number
    source_url: string
    kind?: 'image' | 'video'
    duration?: number
    poster_url?: string
    name?: string
  }>
}

/**
 * The server imports product images through SSRF-safe requests. Arrange them in a row beside a text card
 * with the title and description for easy mentions.
 */
export async function importLinkToBoard(url: string) {
  const res = await fetchLinkImport(url, useBoardStore.getState().projectId)
  return placeImported(res).count
}

/**
 * Import product photos into the library. Create the project first for links pasted into the home
 * composer.
 */
export async function fetchLinkImport(url: string, projectId?: string | null) {
  const res = await http.post<LinkImport, LinkImport>('/import/link', { url, project_id: projectId || undefined }, { timeout: 60000 })
  if (!res.images?.length) throw new Error('没有找到商品图')
  return res
}

/**
 * Place images in a row beside a product information card. Return ordered image IDs and the total item
 * count for link, bookmarklet and home page imports.
 */
export function placeLibraryMedia(list: LibraryAsset[], origin?: { x: number; y: number }) {
  const images = list.filter(a => canPickAsset(a, true)).map(a => {
    const video = libraryKind(a) === 'video'
    return {
      kind: video ? 'video' as const : 'image' as const,
      url: normalizeMediaUrl(a.url), source_url: '',
      width: a.width || (video ? 1600 : 1000), height: a.height || (video ? 900 : 1000),
    }
  })
  if (!images.length) return { imageIds: [], count: 0 }
  return placeImported({ title: '', text: '', source_url: '', images }, origin)
}

export function placeLibraryImages(list: Array<{ url: string; width?: number | null; height?: number | null }>, origin?: { x: number; y: number }) {
  return placeImported({
    title: '', text: '', source_url: '',
    images: list.map((a) => ({
      url: normalizeMediaUrl(a.url), width: a.width ?? 1000, height: a.height ?? 1000, source_url: '',
    })),
  }, origin)
}

export function placeImported(res: LinkImport, origin?: { x: number; y: number }): { imageIds: string[]; mediaIds: string[]; count: number } {
  const st = useBoardStore.getState()
  const sizes = res.images.map((im) => sizeForNatural(im.width || 1, im.height || 1, im.kind ?? 'image'))
  const textSize = sizeForRatio(1, 'text')
  const positions = placeRow(st.elements, [...sizes, ...(res.title || res.text ? [textSize] : [])], { origin: origin ?? st.viewCenter })
  const now = Date.now()
  const els: Array<ImageElement | VideoElement | TextElement> = res.images.map((im, i) => {
    const kind = im.kind ?? 'image'
    const base = {
      id: st.newId(),
      url: im.url,
      naturalW: im.width,
      naturalH: im.height,
      x: positions[i].x,
      y: positions[i].y,
      w: sizes[i].w,
      h: sizes[i].h,
      label: st.nextLabel(kind),
      name: im.name || (res.title ? `${res.title.slice(0, 24)} · ${i + 1}` : undefined),
      meta: { op: 'upload', createdAt: now, source: im.source_url || res.source_url } as any,
      createdAt: now,
    }
    if (kind === 'video') {
      return {
        ...base,
        kind: 'video' as const,
        duration: im.duration,
        posterUrl: im.poster_url,
      }
    }
    return { ...base, kind: 'image' as const }
  })
  if (res.title || res.text) {
    const p = positions[positions.length - 1]
    els.push({
      id: st.newId(), kind: 'text', tone: 'card', title: res.cardTitle || '商品信息', text: [res.title, res.text, res.source_url].filter(Boolean).join('\n\n'),
      x: p.x, y: p.y, w: textSize.w, h: textSize.h, label: st.nextLabel('text'), createdAt: now,
    })
  }
  st.addElements(els, { select: true })
  st.focus(els.map((e) => e.id))
  st.saveSoon()
  return {
    imageIds: els.filter((e) => e.kind === 'image').map((e) => e.id),
    mediaIds: els.filter((e) => e.kind === 'image' || e.kind === 'video').map((e) => e.id),
    count: els.length,
  }
}
