import { parseRatio, placeRow, sizeForNatural, sizeForRatio } from './boardLayout'
import type { ChoreographyAgent } from './agentChoreography'
import http from './http'
import { effectiveLocked, frameOwnerMap, layerName } from './layers'
import { loadImageSize, loadVideoMeta, normalizeMediaUrl, uploadFile } from './media'
import {
  opSignature,
  opSpecFor,
  opTitle,
  outputKind,
  resolvedPortIds,
  wouldCycle,
} from './opNodes'
import { useBoardStore } from '@/stores/board'
import { newGenerationResults, onStudioStop } from '@/stores/studio'
import type {
  BoardElement,
  GenerationMeta,
  GenerationOp,
  ImageElement,
  OpElement,
  PendingElement,
  TextElement,
  VideoElement,
} from '@/types/board'

export const MAX_EXTERNAL_UPLOAD_BYTES = 24 * 1024 * 1024
const CLAIM_IDLE_TIMEOUT_MS = 10 * 60 * 1000

export interface DecodedMedia {
  blob: Blob
  type: string
  mediaKind: 'image' | 'video' | 'audio'
}

export interface UploadedMediaAsset {
  url: string
  width?: number | null
  height?: number | null
  duration?: number | null
  name?: string
}

interface ExternalClaim {
  claimId: string
  session: number
  opId: string
  agentId: string
  provider: string
  pendingIds: string[]
  prevStatus: OpElement['status']
  prevProgress?: number
  prevStatusText?: string
  prevError?: string
  resolve: (ok: boolean) => void
  timer: ReturnType<typeof setTimeout>
}

const activeClaims = new Map<string, ExternalClaim>()
onStudioStop(opIds => cancelExternalRuns(undefined, opIds))
useBoardStore.subscribe((state, prev) => {
  if (state.session !== prev.session) cancelExternalRuns(prev.session)
})

function activeClaimFor(opId: string, session: number): ExternalClaim | undefined {
  const claim = activeClaims.get(opId)
  if (!claim) return undefined
  if (claim.session !== session) {
    releaseClaim(opId, false)
    return undefined
  }
  return claim
}

function clearErrorPendings(opId: string) {
  const b = useBoardStore.getState()
  const stale = b.elements
    .filter(e => e.kind === 'pending' && e.opId === opId && e.status === 'error')
    .map(e => e.id)
  if (stale.length) b.removeElements(stale)
}

export function decodeUploadMedia(dataBase64: string, maxBytes = MAX_EXTERNAL_UPLOAD_BYTES): DecodedMedia {
  const cleaned = dataBase64.trim().replace(/^data:[^;,\s]+;base64,/i, '').replace(/\s+/g, '')
  let raw: string
  try {
    raw = atob(cleaned)
  } catch {
    throw new Error('文件 base64 编码无效')
  }
  if (!raw.length || raw.length > maxBytes) {
    throw new Error(`文件不能为空且不能超过 ${Math.round(maxBytes / (1024 * 1024))} MiB`)
  }
  const isPng = raw.startsWith('\x89PNG\r\n\x1a\n')
  const isJpeg = raw.startsWith('\xff\xd8\xff')
  const isWebp = raw.startsWith('RIFF') && raw.slice(8, 12) === 'WEBP'
  const isMp4 = raw.length >= 12 && raw.slice(4, 8) === 'ftyp'
  const isWebm = raw.startsWith('\x1a\x45\xdf\xa3')
  const isWav = raw.startsWith('RIFF') && raw.slice(8, 12) === 'WAVE'
  const isMp3 = raw.startsWith('ID3') || (raw.length >= 2 && raw.charCodeAt(0) === 0xff && (raw.charCodeAt(1) & 0xe0) === 0xe0)

  const type = isPng ? 'image/png'
    : isJpeg ? 'image/jpeg'
      : isWebp ? 'image/webp'
        : isMp4 ? 'video/mp4'
          : isWebm ? 'video/webm'
            : isWav ? 'audio/wav'
              : isMp3 ? 'audio/mpeg'
                : ''
  if (!type) {
    throw new Error('仅支持 PNG、JPEG、WebP 图片，MP4、WebM 视频或 MP3、WAV 音频')
  }
  const mediaKind: DecodedMedia['mediaKind'] = type.startsWith('image/')
    ? 'image'
    : type.startsWith('video/')
      ? 'video'
      : 'audio'
  const bytes = Uint8Array.from(raw, c => c.charCodeAt(0))
  return { blob: new Blob([bytes], { type }), type, mediaKind }
}

function defaultProvider(agent?: ChoreographyAgent, explicit?: unknown): string {
  const custom = typeof explicit === 'string' ? explicit.trim().slice(0, 80) : ''
  if (custom) return custom
  const name = agent?.name?.trim().slice(0, 80)
  return name || '外部助手'
}

function agentKey(agent?: ChoreographyAgent): string {
  return agent?.id?.trim() || 'mcp-default'
}

function guardOpEditable(op: OpElement) {
  const b = useBoardStore.getState()
  const owners = frameOwnerMap(b.elements)
  if (effectiveLocked(op, owners)) {
    throw new Error(`「${layerName(op)}」或其所在编组已锁定，请先解锁`)
  }
}

function releaseClaim(opId: string, ok: boolean) {
  const claim = activeClaims.get(opId)
  if (!claim) return undefined
  activeClaims.delete(opId)
  clearTimeout(claim.timer)
  claim.resolve(ok)
  return claim
}

function armWatchdog(claim: ExternalClaim) {
  clearTimeout(claim.timer)
  claim.timer = setTimeout(() => {
    if (activeClaims.get(claim.opId) !== claim) return
    cancelExternalRuns(claim.session, [claim.opId])
  }, CLAIM_IDLE_TIMEOUT_MS)
}

export function hasExternalClaim(opId: string): boolean {
  return activeClaims.has(opId)
}

export function cancelExternalRuns(session?: number, opIds?: string[]) {
  const filter = opIds ? new Set(opIds) : null
  const b = useBoardStore.getState()
  for (const [opId, claim] of [...activeClaims]) {
    if (session !== undefined && claim.session !== session) continue
    if (filter && !filter.has(opId)) continue
    releaseClaim(opId, false)
    if (b.session !== claim.session) continue
    const pendings = claim.pendingIds.filter(pid => b.get(pid)?.kind === 'pending')
    if (pendings.length) b.removeElements(pendings)
    const cur = b.get(opId)
    if (cur?.kind === 'op' && cur.status === 'running' && !cur.nodeJob) {
      const restored = claim.prevStatus === 'success' ? 'success' : 'idle'
      b.updateElement(opId, {
        status: restored,
        progress: restored === 'success' ? 100 : 0,
        statusText: undefined,
        error: undefined,
      } as Partial<BoardElement>, { derived: true })
    }
  }
}

/**
 * Safely resolve connected upstream inputs for an external agent without exposing signed URLs.
 */
export function resolveOpInputsForAgent(op: OpElement, getEl: (id: string) => BoardElement | undefined) {
  const spec = opSpecFor(op)
  const resolved: Array<Record<string, unknown>> = []
  for (const port of spec.inputs) {
    const ids = resolvedPortIds(op, port, getEl)
    for (const elId of ids) {
      const el = getEl(elId)
      if (!el) continue
      if (el.kind === 'text') {
        resolved.push({
          port: port.key,
          portLabel: port.label,
          elementId: el.id,
          kind: 'text',
          label: el.label,
          name: el.name,
          title: el.title,
          text: el.text.slice(0, 8000),
        })
      } else if (el.kind === 'image' || el.kind === 'video') {
        resolved.push({
          port: port.key,
          portLabel: port.label,
          elementId: el.id,
          kind: el.kind,
          label: el.label,
          name: el.name,
          w: el.w,
          h: el.h,
          naturalW: el.naturalW,
          naturalH: el.naturalH,
          ...(el.kind === 'video' && el.duration !== undefined ? { duration: el.duration } : {}),
          ...(el.meta?.prompt ? { prompt: el.meta.prompt.slice(0, 1000) } : {}),
        })
      }
    }
    // Also surface secondary text channels from upstream OpElements connected via fromOp.
    for (const link of op.inputs) {
      if (link.port !== port.key || !link.fromOp) continue
      const up = getEl(link.fromOp)
      if (up?.kind === 'op' && up.outputText && !ids.includes(up.id)) {
        resolved.push({
          port: port.key,
          portLabel: port.label,
          fromOp: up.id,
          kind: 'text',
          title: opTitle(up),
          text: up.outputText.slice(0, 8000),
        })
      }
    }
  }
  return resolved
}

function generationOpFor(op: OpElement, mediaKind: 'image' | 'video' | 'text'): GenerationOp {
  if (mediaKind === 'video') return 'video'
  if (mediaKind === 'image') return op.tool === 'edit_image' ? 'edit' : 'generate'
  return op.tool === 'analyze_image' || op.tool === 'analyze_video' ? 'analyze' : 'text'
}

function sourceIdsFor(op: OpElement, getEl: (id: string) => BoardElement | undefined): string[] {
  const spec = opSpecFor(op)
  const out: string[] = []
  for (const port of spec.inputs) {
    for (const id of resolvedPortIds(op, port, getEl)) {
      if (!out.includes(id)) out.push(id)
    }
  }
  return out
}

function verifyClaimAccess(op: OpElement, claim: ExternalClaim | undefined, args: Record<string, unknown>, agent?: ChoreographyAgent) {
  if (!claim) {
    if (op.status === 'running') throw new Error('节点正在运行其他任务，请等待完成')
    return
  }
  if (claim.agentId !== agentKey(agent)) {
    throw new Error(`节点正由「${claim.provider}」接管运行中`)
  }
  if (typeof args.claimId === 'string' && args.claimId && args.claimId !== claim.claimId) {
    throw new Error('接管令牌 claimId 不匹配')
  }
}

function ensureOpSupportsKind(op: OpElement, kind: 'image' | 'video' | 'text') {
  const spec = opSpecFor(op)
  const expected = outputKind(op)
  if (spec.output === 'score') return
  if (expected && expected !== kind) {
    const names = { image: '图片', video: '视频', text: '文本' }
    throw new Error(`节点「${opTitle(op)}」要求产出${names[expected]}，不能回填${names[kind]}`)
  }
}

function commitOutputsToOp(
  op: OpElement,
  claim: ExternalClaim | undefined,
  newElements: BoardElement[],
  attachedIds: string[],
  opts: {
    provider: string
    summary?: string
    outputText?: string
  },
) {
  const b = useBoardStore.getState()
  const getEl = (id: string) => b.get(id)
  const pendingIds = claim?.pendingIds ?? []
  const placedIds: string[] = []

  newElements.forEach((el, i) => {
    const slotId = pendingIds[i]
    const slot = slotId ? b.get(slotId) : undefined
    if (slot?.kind === 'pending') {
      b.replaceElement(slot.id, [{ ...el, x: slot.x, y: slot.y }])
    } else {
      const anchor = placedIds.length
        ? b.get(placedIds[placedIds.length - 1])
        : (pendingIds.length ? b.get(pendingIds[pendingIds.length - 1]) : undefined) ?? op
      const [pos] = placeRow(b.elements, [{ w: el.w, h: el.h }], {
        anchor: anchor ? { x: anchor.x, y: anchor.y, w: anchor.w, h: anchor.h } : undefined,
        origin: b.viewCenter,
      })
      b.addElements([{ ...el, x: pos.x, y: pos.y }])
    }
    placedIds.push(el.id)
  })

  const leftovers = pendingIds.filter(pid => b.get(pid)?.kind === 'pending')
  if (leftovers.length) b.removeElements(leftovers)
  clearErrorPendings(op.id)

  const createdIds = [...placedIds, ...attachedIds]
  const latest = b.get(op.id)
  if (latest?.kind === 'op') {
    const spec = opSpecFor(latest)
    // Snapshot concrete upstream asset IDs onto inputs so deleting an upstream op preserves provenance.
    const resolvedInputs = latest.inputs.map(i => {
      if (!i.fromOp) return i
      const port = spec.inputs.find(p => p.key === i.port)
      if (!port || port.allOutputs) return i
      const resolved = resolvedPortIds(latest, port, getEl)
      const up = b.get(i.fromOp)
      const picked = up?.kind === 'op' ? resolved.find(x => up.outputIds.includes(x)) : undefined
      return picked ? { ...i, elementId: picked } : i
    })
    const merged = [...latest.outputIds.filter(oid => b.get(oid))]
    for (const cid of createdIds) if (!merged.includes(cid)) merged.push(cid)
    b.updateElement(op.id, {
      inputs: resolvedInputs,
      outputIds: merged,
      lastRun: createdIds.length ? createdIds : latest.lastRun,
      pick: undefined,
      ...(opts.outputText !== undefined ? { outputText: opts.outputText } : {}),
      status: 'success',
      awaiting: undefined,
      error: undefined,
      statusText: undefined,
      progress: 100,
      costUsd: 0,
      summary: opts.summary || `由 ${opts.provider} 完成 · 0 积分`,
    } as Partial<BoardElement>)
    const after = b.get(op.id)
    if (after?.kind === 'op') {
      b.updateElement(op.id, { runSig: opSignature(after, getEl) } as Partial<BoardElement>, { derived: true })
    }
  }
  if (createdIds.length) {
    b.focus([op.id, ...createdIds], true)
  }
  b.saveSoon()
  if (claim) releaseClaim(op.id, true)
  return createdIds
}

export function validateOpUploadTarget(opId: string, mediaKind: 'image' | 'video' | 'audio', agent?: ChoreographyAgent, claimId?: string) {
  const b = useBoardStore.getState()
  const op = b.get(opId)
  if (op?.kind !== 'op') throw new Error('请指定可回填的画布节点 opId')
  guardOpEditable(op)
  if (mediaKind === 'audio') throw new Error('画布节点暂不支持直接回填音频产出')
  ensureOpSupportsKind(op, mediaKind)
  const claim = activeClaimFor(opId, b.session)
  verifyClaimAccess(op, claim, { claimId }, agent)
  return { op, claim }
}

export async function attachUploadedMediaToOp(
  session: number,
  opId: string,
  mediaKind: 'image' | 'video',
  asset: UploadedMediaAsset,
  opts: {
    claimId?: string
    provider?: string
    model?: string
    summary?: string
    prompt?: string
  },
  check: () => void,
  agent?: ChoreographyAgent,
) {
  check()
  const b = useBoardStore.getState()
  if (b.session !== session) throw new Error('画布已切换，无法回填节点产出')
  const { op, claim } = validateOpUploadTarget(opId, mediaKind, agent, opts.claimId)
  const provider = defaultProvider(agent, opts.provider ?? claim?.provider)
  const model = (typeof opts.model === 'string' && opts.model.trim()) ? opts.model.trim().slice(0, 80) : provider
  const url = normalizeMediaUrl(asset.url)
  const now = Date.now()
  const meta: GenerationMeta = {
    op: generationOpFor(op, mediaKind),
    toolName: op.tool,
    args: op.args,
    prompt: opts.prompt || String(op.args.prompt ?? op.args.instruction ?? op.args.brief ?? '') || undefined,
    model,
    aspectRatio: typeof op.args.aspect_ratio === 'string' ? op.args.aspect_ratio : undefined,
    costUsd: 0,
    sourceIds: sourceIdsFor(op, id => b.get(id)),
    createdAt: now,
  }

  let el: BoardElement
  if (mediaKind === 'image') {
    const dims = asset.width && asset.height
      ? { w: asset.width, h: asset.height }
      : await loadImageSize(url).catch(() => ({ w: 0, h: 0 }))
    const fallbackRatio = parseRatio(String(op.args.aspect_ratio ?? '')) ?? 3 / 4
    const size = dims.w && dims.h ? sizeForNatural(dims.w, dims.h, 'image') : sizeForRatio(fallbackRatio, 'image')
    const img: ImageElement = {
      id: b.newId(),
      kind: 'image',
      url,
      ...(dims.w && dims.h ? { naturalW: dims.w, naturalH: dims.h } : {}),
      x: 0,
      y: 0,
      w: size.w,
      h: size.h,
      label: b.nextLabel('image'),
      name: asset.name || `${opTitle(op)} · ${provider}`,
      meta,
      createdAt: now,
    }
    newGenerationResults.add(img)
    el = img
  } else {
    const vmeta = asset.width && asset.height
      ? { w: asset.width, h: asset.height, duration: Number(asset.duration) || 0 }
      : await loadVideoMeta(url).catch(() => ({ w: 0, h: 0, duration: Number(asset.duration) || 0 }))
    const fallbackRatio = parseRatio(String(op.args.aspect_ratio ?? '')) ?? 16 / 9
    const size = vmeta.w && vmeta.h ? sizeForNatural(vmeta.w, vmeta.h, 'video') : sizeForRatio(fallbackRatio, 'video')
    const vid: VideoElement = {
      id: b.newId(),
      kind: 'video',
      url,
      ...(vmeta.w && vmeta.h ? { naturalW: vmeta.w, naturalH: vmeta.h } : {}),
      ...(vmeta.duration > 0 ? { duration: vmeta.duration } : {}),
      x: 0,
      y: 0,
      w: size.w,
      h: size.h,
      label: b.nextLabel('video'),
      name: asset.name || `${opTitle(op)} · ${provider}`,
      meta,
      createdAt: now,
    }
    el = vid
  }

  check()
  const outputIds = commitOutputsToOp(op, claim, [el], [], {
    provider,
    summary: opts.summary,
  })
  return { id: op.id, status: 'success', provider, outputIds, costUsd: 0 }
}

export async function canvasFulfill(
  session: number,
  args: Record<string, unknown>,
  check: () => void,
  onRun?: (finished: Promise<boolean>) => void,
  agent?: ChoreographyAgent,
) {
  const b = () => useBoardStore.getState()
  const opId = typeof args.id === 'string' ? args.id.trim() : ''
  const action = String(args.action || '')
  if (!opId || opId.length > 128) throw new Error('请指定节点 id')
  const op = b().get(opId)
  if (op?.kind !== 'op') throw new Error('请指定画布上的 AI 节点')
  guardOpEditable(op)

  const existing = activeClaimFor(opId, session)
  const spec = opSpecFor(op)

  if (action === 'start') {
    verifyClaimAccess(op, existing, args, agent)
    if (existing) {
      throw new Error('该节点已被当前助手接管运行，请更新进度或提交结果')
    }
    if (op.status === 'running') {
      throw new Error('节点正在运行其他任务，请等待完成')
    }
    check()
    clearErrorPendings(op.id)

    const provider = defaultProvider(agent, args.provider)
    const statusText = typeof args.statusText === 'string' && args.statusText.trim()
      ? args.statusText.trim().slice(0, 120)
      : `由 ${provider} 执行中…`
    const progress = typeof args.progress === 'number' && Number.isFinite(args.progress)
      ? Math.max(0, Math.min(99, Math.round(args.progress)))
      : 6
    const count = typeof args.count === 'number' && Number.isInteger(args.count)
      ? Math.max(1, Math.min(8, args.count))
      : 1
    const claimId = `ext_${b().newId()}`
    const outKind = outputKind(op)
    const mediaKind: 'image' | 'video' | 'text' = outKind === 'video' ? 'video' : outKind === 'image' ? 'image' : 'text'
    const ratio = parseRatio(String(op.args.aspect_ratio ?? ''))
      ?? (mediaKind === 'video' ? 16 / 9 : mediaKind === 'image' ? 3 / 4 : 1)
    const size = mediaKind === 'text' ? sizeForRatio(1, 'text') : sizeForRatio(ratio, mediaKind)
    const pendingIds: string[] = []

    if (spec.output !== 'score') {
      const sizes = Array.from({ length: count }, () => size)
      const positions = placeRow(b().elements, sizes, {
        anchor: { x: op.x, y: op.y, w: op.w, h: op.h },
        origin: b().viewCenter,
      })
      const now = Date.now()
      const pendings: PendingElement[] = positions.map((pos, i) => ({
        id: b().newId(),
        kind: 'pending',
        mediaKind,
        taskId: claimId,
        opId: op.id,
        status: 'running',
        title: count > 1 ? `${opTitle(op)} ${i + 1}/${count}` : opTitle(op),
        progress,
        statusText,
        modelLabel: provider,
        x: pos.x,
        y: pos.y,
        w: sizes[i].w,
        h: sizes[i].h,
        createdAt: now,
      }))
      b().addElements(pendings)
      pendingIds.push(...pendings.map(p => p.id))
      b().focus([op.id, ...pendingIds], true)
    }

    let settle!: (ok: boolean) => void
    const finished = new Promise<boolean>(resolve => { settle = resolve })
    const claim: ExternalClaim = {
      claimId,
      session,
      opId: op.id,
      agentId: agentKey(agent),
      provider,
      pendingIds,
      prevStatus: op.status,
      prevProgress: op.progress,
      prevStatusText: op.statusText,
      prevError: op.error,
      resolve: settle,
      timer: setTimeout(() => {}, 0),
    }
    armWatchdog(claim)
    activeClaims.set(op.id, claim)

    b().updateElement(op.id, {
      status: 'running',
      awaiting: undefined,
      error: undefined,
      progress,
      statusText,
    } as Partial<BoardElement>, { derived: true })
    onRun?.(finished)

    return {
      claimId,
      id: op.id,
      status: 'running',
      tool: op.tool,
      expectedOutput: spec.output,
      provider,
      pendingIds,
      args: op.args,
      resolvedInputs: resolveOpInputsForAgent(op, id => b().get(id)),
    }
  }

  if (action === 'progress') {
    if (!existing) throw new Error('节点尚未进入外部接管运行状态，请先调用 action="start"')
    verifyClaimAccess(op, existing, args, agent)
    check()
    armWatchdog(existing)
    const progress = typeof args.progress === 'number' && Number.isFinite(args.progress)
      ? Math.max(0, Math.min(99, Math.round(args.progress)))
      : (op.progress ?? 10)
    const statusText = typeof args.statusText === 'string' && args.statusText.trim()
      ? args.statusText.trim().slice(0, 120)
      : op.statusText

    b().updateElement(op.id, {
      status: 'running',
      progress,
      statusText,
    } as Partial<BoardElement>, { derived: true })
    for (const pid of existing.pendingIds) {
      if (b().get(pid)?.kind === 'pending') {
        b().updateElement(pid, { progress, statusText } as Partial<PendingElement>, { derived: true })
      }
    }
    return { id: op.id, claimId: existing.claimId, status: 'running', progress, statusText }
  }

  if (action === 'cancel') {
    if (!existing) throw new Error('节点当前没有外部接管运行中的任务')
    verifyClaimAccess(op, existing, args, agent)
    check()
    const restored = existing.prevStatus === 'success' ? 'success' : 'idle'
    cancelExternalRuns(session, [op.id])
    return { id: op.id, status: restored, cancelled: true }
  }

  if (action === 'fail') {
    verifyClaimAccess(op, existing, args, agent)
    check()
    const error = typeof args.error === 'string' && args.error.trim()
      ? args.error.trim().slice(0, 500)
      : '外部助手执行失败'
    if (existing) {
      for (const pid of existing.pendingIds) {
        if (b().get(pid)?.kind === 'pending') {
          b().updateElement(pid, { status: 'error', error, progress: 0, statusText: undefined } as Partial<PendingElement>)
        }
      }
      releaseClaim(op.id, false)
    }
    b().updateElement(op.id, {
      status: 'error',
      error,
      progress: 0,
      statusText: undefined,
    } as Partial<BoardElement>)
    return { id: op.id, status: 'error', error }
  }

  if (action === 'complete') {
    verifyClaimAccess(op, existing, args, agent)
    check()

    const provider = defaultProvider(agent, args.provider ?? existing?.provider)
    const model = typeof args.model === 'string' && args.model.trim() ? args.model.trim().slice(0, 80) : provider
    const summary = typeof args.summary === 'string' && args.summary.trim() ? args.summary.trim().slice(0, 500) : undefined
    const outputText = typeof args.outputText === 'string' ? args.outputText.slice(0, 20000) : undefined
    const now = Date.now()
    const sourceIds = sourceIdsFor(op, id => b().get(id))
    const newElements: BoardElement[] = []
    const attachedIds: string[] = []

    const images = Array.isArray(args.images) ? args.images as Array<Record<string, unknown>> : []
    const videos = Array.isArray(args.videos) ? args.videos as Array<Record<string, unknown>> : []
    const elementIds = Array.isArray(args.elementIds) ? args.elementIds.map(String) : []
    const textVal = typeof args.text === 'string' ? args.text : undefined

    if (images.length) ensureOpSupportsKind(op, 'image')
    if (videos.length) ensureOpSupportsKind(op, 'video')
    if (textVal !== undefined) ensureOpSupportsKind(op, 'text')

    // 1. Validate & attach existing elementIds (e.g., already uploaded via --upload or canvas_import).
    for (const elId of elementIds) {
      const target = b().get(elId)
      if (!target || (target.kind !== 'image' && target.kind !== 'video' && target.kind !== 'text')) {
        throw new Error(`找不到可挂载的素材图层 ${elId}`)
      }
      ensureOpSupportsKind(op, target.kind)
      if (wouldCycle(elId, op.id, b().elements)) {
        throw new Error(`图层 ${elId} 属于当前节点上游，不能挂载为产出`)
      }
      if (!attachedIds.includes(elId)) attachedIds.push(elId)
    }

    // 2. Materialize image outputs (base64 data -> uploadFile, url -> /import/urls, or existing elementId).
    for (let i = 0; i < images.length; i++) {
      const item = images[i]
      if (typeof item.elementId === 'string' && item.elementId) {
        const target = b().get(item.elementId)
        if (target?.kind !== 'image') throw new Error(`找不到图片图层 ${item.elementId}`)
        if (wouldCycle(item.elementId, op.id, b().elements)) throw new Error(`图片 ${item.elementId} 属于当前节点上游，不能挂载为产出`)
        if (!attachedIds.includes(item.elementId)) attachedIds.push(item.elementId)
        continue
      }
      let uploaded: UploadedMediaAsset
      const itemName = typeof item.name === 'string' && item.name.trim() ? item.name.trim().slice(0, 120) : `${opTitle(op)}_${i + 1}.png`
      if (typeof item.data === 'string' && item.data) {
        const decoded = decodeUploadMedia(item.data)
        if (decoded.mediaKind !== 'image') throw new Error('images[].data 必须为 PNG、JPEG 或 WebP 图片')
        const saved = await uploadFile(decoded.blob, b().projectId, itemName)
        check()
        uploaded = { url: saved.url, width: saved.width, height: saved.height, name: itemName }
      } else if (typeof item.url === 'string' && /^https?:\/\//i.test(item.url)) {
        const [imported] = await http.post<unknown, Array<{ ok: boolean; asset?: UploadedMediaAsset }>>('/import/urls', { urls: [item.url] })
        check()
        if (!imported?.ok || !imported.asset?.url) throw new Error('无法导入远程图片链接')
        uploaded = { ...imported.asset, name: itemName }
      } else {
        throw new Error('每项 image 必须提供 data（base64）、url 或 elementId')
      }
      const url = normalizeMediaUrl(uploaded.url)
      const dims = uploaded.width && uploaded.height
        ? { w: uploaded.width, h: uploaded.height }
        : await loadImageSize(url).catch(() => ({ w: 0, h: 0 }))
      const ratio = parseRatio(String(op.args.aspect_ratio ?? '')) ?? 3 / 4
      const size = dims.w && dims.h ? sizeForNatural(dims.w, dims.h, 'image') : sizeForRatio(ratio, 'image')
      const meta: GenerationMeta = {
        op: generationOpFor(op, 'image'),
        toolName: op.tool,
        args: op.args,
        prompt: (typeof item.prompt === 'string' && item.prompt) || String(op.args.prompt ?? op.args.instruction ?? '') || undefined,
        model,
        aspectRatio: typeof op.args.aspect_ratio === 'string' ? op.args.aspect_ratio : undefined,
        costUsd: 0,
        sourceIds,
        createdAt: now,
      }
      const img: ImageElement = {
        id: b().newId(),
        kind: 'image',
        url,
        ...(dims.w && dims.h ? { naturalW: dims.w, naturalH: dims.h } : {}),
        x: 0,
        y: 0,
        w: size.w,
        h: size.h,
        label: b().nextLabel('image'),
        name: typeof item.name === 'string' && item.name.trim() ? item.name.trim().slice(0, 120) : `${opTitle(op)} · ${provider}`,
        meta,
        createdAt: now,
      }
      newGenerationResults.add(img)
      newElements.push(img)
    }

    // 3. Materialize video outputs (base64 data -> uploadFile, optional posterData, or existing elementId).
    for (let i = 0; i < videos.length; i++) {
      const item = videos[i]
      if (typeof item.elementId === 'string' && item.elementId) {
        const target = b().get(item.elementId)
        if (target?.kind !== 'video') throw new Error(`找不到视频图层 ${item.elementId}`)
        if (wouldCycle(item.elementId, op.id, b().elements)) throw new Error(`视频 ${item.elementId} 属于当前节点上游，不能挂载为产出`)
        if (!attachedIds.includes(item.elementId)) attachedIds.push(item.elementId)
        continue
      }
      if (typeof item.data !== 'string' || !item.data) {
        throw new Error('每项 video 必须提供 data（base64）或 elementId')
      }
      const itemName = typeof item.name === 'string' && item.name.trim() ? item.name.trim().slice(0, 120) : `${opTitle(op)}_${i + 1}.mp4`
      const decoded = decodeUploadMedia(item.data)
      if (decoded.mediaKind !== 'video') throw new Error('videos[].data 必须为 MP4 或 WebM 视频')
      const saved = await uploadFile(decoded.blob, b().projectId, itemName)
      check()
      let posterUrl: string | undefined
      if (typeof item.posterData === 'string' && item.posterData) {
        const poster = decodeUploadMedia(item.posterData)
        if (poster.mediaKind !== 'image') throw new Error('posterData 必须为图片')
        const savedPoster = await uploadFile(poster.blob, b().projectId, `${itemName}.png`)
        check()
        posterUrl = normalizeMediaUrl(savedPoster.url)
      }
      const url = normalizeMediaUrl(saved.url)
      const vmeta = saved.width && saved.height
        ? { w: saved.width, h: saved.height, duration: Number(item.duration ?? saved.duration) || 0 }
        : await loadVideoMeta(url).catch(() => ({ w: 0, h: 0, duration: Number(item.duration ?? saved.duration) || 0 }))
      const ratio = parseRatio(String(op.args.aspect_ratio ?? '')) ?? 16 / 9
      const size = vmeta.w && vmeta.h ? sizeForNatural(vmeta.w, vmeta.h, 'video') : sizeForRatio(ratio, 'video')
      const meta: GenerationMeta = {
        op: 'video',
        toolName: op.tool,
        args: op.args,
        prompt: (typeof item.prompt === 'string' && item.prompt) || String(op.args.prompt ?? '') || undefined,
        model,
        aspectRatio: typeof op.args.aspect_ratio === 'string' ? op.args.aspect_ratio : undefined,
        duration: vmeta.duration || undefined,
        costUsd: 0,
        sourceIds,
        createdAt: now,
      }
      const vid: VideoElement = {
        id: b().newId(),
        kind: 'video',
        url,
        ...(posterUrl ? { posterUrl } : {}),
        ...(vmeta.w && vmeta.h ? { naturalW: vmeta.w, naturalH: vmeta.h } : {}),
        ...(vmeta.duration > 0 ? { duration: vmeta.duration } : {}),
        x: 0,
        y: 0,
        w: size.w,
        h: size.h,
        label: b().nextLabel('video'),
        name: typeof item.name === 'string' && item.name.trim() ? item.name.trim().slice(0, 120) : `${opTitle(op)} · ${provider}`,
        meta,
        createdAt: now,
      }
      newElements.push(vid)
    }

    // 4. Materialize text output card.
    if (textVal !== undefined && spec.output !== 'score') {
      const size = sizeForRatio(1, 'text')
      const meta: GenerationMeta = {
        op: generationOpFor(op, 'text'),
        toolName: op.tool,
        args: op.args,
        prompt: String(op.args.prompt ?? op.args.instruction ?? '') || undefined,
        model,
        costUsd: 0,
        sourceIds,
        createdAt: now,
      }
      const txt: TextElement = {
        id: b().newId(),
        kind: 'text',
        title: typeof args.title === 'string' && args.title.trim() ? args.title.trim().slice(0, 120) : `${opTitle(op)} · ${provider}`,
        text: textVal.slice(0, 20000),
        tone: 'card',
        x: 0,
        y: 0,
        w: size.w,
        h: Math.max(size.h, 220),
        label: b().nextLabel('text'),
        meta,
        createdAt: now,
      }
      newElements.push(txt)
    }

    if (spec.output !== 'score' && !newElements.length && !attachedIds.length) {
      throw new Error('完成节点时请提供至少一项产出（text、images、videos 或 elementIds）')
    }

    check()
    if (b().session !== session) throw new Error('画布已切换，无法回填节点产出')
    const outputIds = commitOutputsToOp(op, existing, newElements, attachedIds, {
      provider,
      summary: summary || (spec.output === 'score' && textVal ? textVal.slice(0, 240) : undefined),
      outputText,
    })
    return { id: op.id, status: 'success', provider, outputIds, costUsd: 0 }
  }

  throw new Error('未知 action，仅支持 start、progress、complete、fail 或 cancel')
}
