import { parseRatio, placeRow, sizeForRatio } from './boardLayout'
import { isLoopbackHostname, mcpEnvironment } from './canvasPairing'
import { needsRun, opSignature, opSpecFor, opTitle, outputKind, upstreamOpIds } from './opNodes'
import { useBoardStore } from '@/stores/board'
import { newGenerationResults } from '@/stores/studio'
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

export interface MockRunOptions {
  durationMs?: number
  text?: string
  fail?: boolean
  origin?: string
}

const mockInflight = new Map<string, Promise<boolean>>()

export function isMockRunAllowed(origin?: string): boolean {
  const raw = typeof origin === 'string' ? origin : (typeof window !== 'undefined' ? window.location.origin : '')
  if (!raw) return false
  try {
    const parsed = new URL(raw)
    if (!isLoopbackHostname(parsed.hostname)) return false
    return mcpEnvironment(parsed.origin).env === 'dev'
  } catch {
    return false
  }
}

function escapeXml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

function clipText(input: string, max: number): string {
  const clean = input.replace(/\s+/g, ' ').trim()
  return clean.length > max ? clean.slice(0, max - 1) + '…' : clean
}

function mockSvgDataUrl(kind: 'image' | 'video', w: number, h: number, title: string, detail: string): string {
  const vw = Math.max(400, Math.round(w * 2))
  const vh = Math.max(300, Math.round(h * 2))
  const isVideo = kind === 'video'
  const bg1 = isVideo ? '#121a28' : '#181c1a'
  const bg2 = isVideo ? '#1d3252' : '#253328'
  const accent = isVideo ? '#59a4ff' : '#c6f135'
  const badge = isVideo ? 'MOCK VIDEO · DEV' : 'MOCK IMAGE · DEV'
  const safeTitle = escapeXml(clipText(title || (isVideo ? '模拟视频' : '模拟图像'), 28))
  const safeDetail = escapeXml(clipText(detail || '仅本机开发模拟 · 未调用模型 · 0 积分', 44))
  const ratioTag = escapeXml(`${vw}×${vh}`)
  const cx = Math.round(vw / 2)
  const cy = Math.round(vh * 0.44)
  const ringR = Math.round(Math.min(vw, vh) * 0.16)
  const playGlyph = isVideo
    ? `<polygon points="${cx - Math.round(ringR * 0.28)},${cy - Math.round(ringR * 0.36)} ${cx + Math.round(ringR * 0.44)},${cy} ${cx - Math.round(ringR * 0.28)},${cy + Math.round(ringR * 0.36)}" fill="${accent}" />`
    : `<rect x="${cx - Math.round(ringR * 0.45)}" y="${cy - Math.round(ringR * 0.35)}" width="${Math.round(ringR * 0.9)}" height="${Math.round(ringR * 0.7)}" rx="10" fill="none" stroke="${accent}" stroke-width="4" />`
      + `<circle cx="${cx - Math.round(ringR * 0.16)}" cy="${cy - Math.round(ringR * 0.1)}" r="${Math.round(ringR * 0.1)}" fill="${accent}" />`
      + `<path d="M ${cx - Math.round(ringR * 0.36)} ${cy + Math.round(ringR * 0.24)} L ${cx - Math.round(ringR * 0.04)} ${cy - Math.round(ringR * 0.02)} L ${cx + Math.round(ringR * 0.16)} ${cy + Math.round(ringR * 0.12)} L ${cx + Math.round(ringR * 0.36)} ${cy - Math.round(ringR * 0.12)}" fill="none" stroke="${accent}" stroke-width="4" stroke-linecap="round" stroke-linejoin="round" />`

  const svg = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${vw}" height="${vh}" viewBox="0 0 ${vw} ${vh}">`,
    '<defs>',
    `<linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="${bg1}"/><stop offset="100%" stop-color="${bg2}"/></linearGradient>`,
    '<pattern id="dots" width="32" height="32" patternUnits="userSpaceOnUse"><circle cx="2" cy="2" r="1.5" fill="rgba(255,255,255,0.08)"/></pattern>',
    '</defs>',
    `<rect width="100%" height="100%" fill="url(#g)"/>`,
    `<rect width="100%" height="100%" fill="url(#dots)"/>`,
    `<rect x="28" y="28" width="210" height="36" rx="18" fill="rgba(0,0,0,0.42)" stroke="${accent}" stroke-opacity="0.6"/>`,
    `<text x="48" y="51" font-family="ui-monospace,SFMono-Regular,Menlo,monospace" font-size="16" font-weight="700" fill="${accent}">${badge}</text>`,
    `<text x="${vw - 32}" y="51" text-anchor="end" font-family="ui-monospace,SFMono-Regular,Menlo,monospace" font-size="15" fill="rgba(255,255,255,0.6)">${ratioTag}</text>`,
    `<circle cx="${cx}" cy="${cy}" r="${ringR}" fill="rgba(255,255,255,0.05)" stroke="${accent}" stroke-opacity="0.45" stroke-width="2.5"/>`,
    playGlyph,
    `<text x="${cx}" y="${Math.round(vh * 0.72)}" text-anchor="middle" font-family="-apple-system,BlinkMacSystemFont,sans-serif" font-size="30" font-weight="700" fill="#ffffff">${safeTitle}</text>`,
    `<text x="${cx}" y="${Math.round(vh * 0.80)}" text-anchor="middle" font-family="-apple-system,BlinkMacSystemFont,sans-serif" font-size="20" fill="rgba(255,255,255,0.72)">${safeDetail}</text>`,
    '</svg>',
  ].join('')
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg)
}

function stagesFor(mediaKind: 'image' | 'video' | 'text') {
  return [
    { pct: 12, text: '解析输入与参数…' },
    { pct: 34, text: mediaKind === 'video' ? '模拟渲染关键帧…' : mediaKind === 'image' ? '模拟采样出图…' : '模拟推理生成…' },
    { pct: 60, text: mediaKind === 'video' ? '模拟合成动态帧…' : mediaKind === 'image' ? '模拟细节精修…' : '模拟润色文案…' },
    { pct: 84, text: '模拟后处理中…' },
    { pct: 96, text: '写入画布…' },
  ]
}

function wait(ms: number) {
  return new Promise<void>(resolve => setTimeout(resolve, ms))
}

function defaultMockText(op: OpElement, upstreamLabels: string[]): string {
  const prompt = clipText(String(op.args.prompt ?? op.args.instruction ?? op.args.brief ?? ''), 120)
  const sources = upstreamLabels.length ? `参考输入：${upstreamLabels.join('、')}\n` : ''
  return [
    `[开发模拟 · ${opTitle(op)}]`,
    sources.trim(),
    prompt ? `指令摘要：${prompt}` : '已跳过真实模型调用，零积分验证节点进度条与下游连线。',
    '模拟输出：主视觉构图稳定、光线通透、可直接接入下游出图或视频节点继续联调。',
  ].filter(Boolean).join('\n')
}

function trackMock(opId: string, work: Promise<boolean>): Promise<boolean> {
  mockInflight.set(opId, work)
  return work.finally(() => {
    if (mockInflight.get(opId) === work) mockInflight.delete(opId)
  })
}

export function startMockCanvasRun(
  session: number,
  id: string,
  check: () => void,
  opts: MockRunOptions = {},
): { finished: Promise<boolean> } {
  if (!isMockRunAllowed(opts.origin)) {
    throw new Error('仅本机开发环境支持模拟运行（mock）')
  }
  const b = () => useBoardStore.getState()
  const op = b().get(id)
  if (op?.kind !== 'op') throw new Error('请指定可运行的节点')
  if (op.status === 'running' || mockInflight.has(id)) throw new Error('节点已在运行')
  if (opts.durationMs !== undefined && (!Number.isFinite(opts.durationMs) || opts.durationMs < 400 || opts.durationMs > 15000)) {
    throw new Error('mockDurationMs 应在 400 到 15000 毫秒之间')
  }
  if (opts.text !== undefined && opts.text.length > 4000) {
    throw new Error('mockText 最多 4000 字')
  }
  check()

  const durationMs = Math.round(opts.durationMs ?? 2400)
  const customText = opts.text?.trim() || ''
  const shouldFail = opts.fail === true
  const getEl = (elId: string) => b().get(elId)

  async function runMockOp(opId: string, isTarget: boolean, visiting: Set<string>): Promise<boolean> {
    if (b().session !== session || visiting.has(opId)) return false
    visiting.add(opId)
    let cur = b().get(opId)
    if (cur?.kind !== 'op') return false

    const ups = upstreamOpIds(cur, getEl).filter(uId => {
      const u = b().get(uId)
      return u?.kind === 'op' && (mockInflight.has(uId) || (u.status !== 'running' && needsRun(u, getEl)))
    })
    if (ups.length) {
      b().updateElement(opId, {
        status: 'running',
        awaiting: undefined,
        error: undefined,
        progress: 3,
        statusText: `等待上游 ${ups.length} 个节点…`,
      } as Partial<BoardElement>, { derived: true })
      const res = await Promise.all(
        ups.map(uId => mockInflight.get(uId) ?? trackMock(uId, runMockOp(uId, false, new Set(visiting)))),
      )
      if (b().session !== session) return false
      if (res.some(ok => !ok)) {
        b().updateElement(opId, {
          status: 'error',
          error: '上游模拟运行失败',
          progress: 0,
          statusText: undefined,
        } as Partial<BoardElement>)
        return false
      }
      cur = b().get(opId)
      if (cur?.kind !== 'op') return false
    }

    const spec = opSpecFor(cur)
    const staleErrors = b().elements
      .filter(e => e.kind === 'pending' && e.opId === opId && e.status === 'error')
      .map(e => e.id)
    if (staleErrors.length) b().removeElements(staleErrors)
    const outKind = outputKind(cur)
    const mediaKind: 'image' | 'video' | 'text' = outKind === 'video' ? 'video' : outKind === 'image' ? 'image' : 'text'
    const ratio = parseRatio(String(cur.args.aspect_ratio ?? ''))
      ?? (mediaKind === 'video' ? 16 / 9 : mediaKind === 'image' ? 3 / 4 : 1)
    const size = mediaKind === 'text' ? sizeForRatio(1, 'text') : sizeForRatio(ratio, mediaKind)
    let pendingId: string | undefined

    if (spec.output !== 'score') {
      const [pos] = placeRow(b().elements, [size], {
        anchor: { x: cur.x, y: cur.y, w: cur.w, h: cur.h },
        origin: b().viewCenter,
      })
      const pending: PendingElement = {
        id: b().newId(),
        kind: 'pending',
        mediaKind,
        taskId: `mock_${opId}_${Date.now()}`,
        opId,
        status: 'running',
        title: `${opTitle(cur)}（模拟）`,
        progress: 5,
        statusText: '准备中…',
        modelLabel: 'Mock · 开发模拟',
        x: pos.x,
        y: pos.y,
        w: size.w,
        h: size.h,
        createdAt: Date.now(),
      }
      pendingId = pending.id
      b().addElements([pending])
      b().focus([opId, pending.id], true)
    }

    b().updateElement(opId, {
      status: 'running',
      awaiting: undefined,
      error: undefined,
      progress: 5,
      statusText: '准备中…',
    } as Partial<BoardElement>, { derived: true })

    const stages = stagesFor(mediaKind)
    const stepMs = Math.max(60, Math.round(durationMs / stages.length))
    for (const stage of stages) {
      await wait(stepMs)
      if (b().session !== session || b().get(opId)?.kind !== 'op') {
        if (pendingId && b().get(pendingId)?.kind === 'pending') b().removeElements([pendingId])
        return false
      }
      b().updateElement(opId, {
        status: 'running',
        progress: stage.pct,
        statusText: stage.text,
      } as Partial<BoardElement>, { derived: true })
      if (pendingId && b().get(pendingId)?.kind === 'pending') {
        b().updateElement(pendingId, {
          progress: stage.pct,
          statusText: stage.text,
        } as Partial<PendingElement>, { derived: true })
      }
    }

    if (b().session !== session) return false
    const latest = b().get(opId)
    if (latest?.kind !== 'op') {
      if (pendingId && b().get(pendingId)?.kind === 'pending') b().removeElements([pendingId])
      return false
    }

    if (isTarget && shouldFail) {
      const error = customText || '模拟运行失败（开发测试）'
      if (pendingId && b().get(pendingId)?.kind === 'pending') {
        b().updateElement(pendingId, {
          status: 'error',
          error,
          progress: 0,
          statusText: undefined,
        } as Partial<PendingElement>)
      }
      b().updateElement(opId, {
        status: 'error',
        error,
        progress: 0,
        statusText: undefined,
      } as Partial<BoardElement>)
      return false
    }

    if (spec.output === 'score') {
      b().updateElement(opId, {
        status: 'success',
        awaiting: undefined,
        error: undefined,
        statusText: undefined,
        progress: 100,
        summary: '模拟评分完成（0 积分）',
      } as Partial<BoardElement>)
      const after = b().get(opId)
      if (after?.kind === 'op') {
        b().updateElement(opId, { runSig: opSignature(after, getEl) } as Partial<BoardElement>, { derived: true })
      }
      return true
    }

    const slot = pendingId ? b().get(pendingId) : undefined
    const fallbackPos = slot
      ? { x: slot.x, y: slot.y, w: slot.w, h: slot.h }
      : { ...placeRow(b().elements, [size], { anchor: { x: latest.x, y: latest.y, w: latest.w, h: latest.h }, origin: b().viewCenter })[0], ...size }
    const now = Date.now()
    const upstreamLabels = latest.inputs
      .map(i => b().get(i.fromOp || i.elementId))
      .map(el => (el?.kind === 'op' ? opTitle(el) : el?.label || el?.name))
      .filter((x): x is string => Boolean(x))
    const promptText = String(latest.args.prompt ?? latest.args.instruction ?? latest.args.brief ?? '')
    const detail = (isTarget && customText) ? customText : promptText
    const meta: GenerationMeta = {
      op: (mediaKind === 'video' ? 'video' : mediaKind === 'image' ? (latest.tool === 'edit_image' ? 'edit' : 'generate') : (latest.tool === 'analyze_image' || latest.tool === 'analyze_video' ? 'analyze' : 'text')) as GenerationOp,
      toolName: latest.tool,
      args: latest.args,
      prompt: detail || undefined,
      model: 'mock',
      aspectRatio: typeof latest.args.aspect_ratio === 'string' ? latest.args.aspect_ratio : undefined,
      createdAt: now,
    }

    let created: BoardElement
    if (mediaKind === 'image') {
      const el: ImageElement = {
        id: b().newId(),
        kind: 'image',
        url: mockSvgDataUrl('image', fallbackPos.w, fallbackPos.h, opTitle(latest), detail),
        naturalW: Math.max(400, Math.round(fallbackPos.w * 2)),
        naturalH: Math.max(300, Math.round(fallbackPos.h * 2)),
        x: fallbackPos.x,
        y: fallbackPos.y,
        w: fallbackPos.w,
        h: fallbackPos.h,
        label: b().nextLabel('image'),
        name: `${opTitle(latest)} · 模拟图`,
        meta,
        createdAt: now,
      }
      newGenerationResults.add(el)
      created = el
    } else if (mediaKind === 'video') {
      const duration = Number(latest.args.duration) || 5
      const el: VideoElement = {
        id: b().newId(),
        kind: 'video',
        url: '',
        posterUrl: mockSvgDataUrl('video', fallbackPos.w, fallbackPos.h, opTitle(latest), detail || `模拟视频 · ${duration}s · 0 积分`),
        naturalW: Math.max(400, Math.round(fallbackPos.w * 2)),
        naturalH: Math.max(300, Math.round(fallbackPos.h * 2)),
        duration,
        x: fallbackPos.x,
        y: fallbackPos.y,
        w: fallbackPos.w,
        h: fallbackPos.h,
        label: b().nextLabel('video'),
        name: `${opTitle(latest)} · 模拟视频`,
        meta,
        createdAt: now,
      }
      created = el
    } else {
      const el: TextElement = {
        id: b().newId(),
        kind: 'text',
        title: `${opTitle(latest)} · 模拟结果`,
        text: (isTarget && customText) ? customText : defaultMockText(latest, upstreamLabels),
        tone: 'card',
        x: fallbackPos.x,
        y: fallbackPos.y,
        w: fallbackPos.w,
        h: Math.max(fallbackPos.h, 220),
        label: b().nextLabel('text'),
        meta,
        createdAt: now,
      }
      created = el
    }

    if (slot?.kind === 'pending') b().replaceElement(slot.id, [created])
    else b().addElements([created])

    const afterReplace = b().get(opId)
    if (afterReplace?.kind === 'op') {
      const outputIds = [...afterReplace.outputIds.filter(oid => b().get(oid)), created.id]
      b().updateElement(opId, {
        status: 'success',
        awaiting: undefined,
        error: undefined,
        statusText: undefined,
        progress: 100,
        outputIds,
        lastRun: [created.id],
        summary: `模拟完成（${(durationMs / 1000).toFixed(1)}s · 0 积分）`,
      } as Partial<BoardElement>)
      const finalOp = b().get(opId)
      if (finalOp?.kind === 'op') {
        b().updateElement(opId, { runSig: opSignature(finalOp, getEl) } as Partial<BoardElement>, { derived: true })
      }
    }
    return true
  }

  // Mark target running immediately before returning so synchronous canvas_inspect sees running state.
  b().updateElement(id, {
    status: 'running',
    awaiting: undefined,
    error: undefined,
    progress: 3,
    statusText: '准备中…',
  } as Partial<BoardElement>, { derived: true })

  const finished = trackMock(id, runMockOp(id, true, new Set()).catch(() => {
    if (b().session === session && b().get(id)?.kind === 'op') {
      b().updateElement(id, { status: 'error', error: '模拟运行异常终止', progress: 0, statusText: undefined } as Partial<BoardElement>)
    }
    return false
  }))
  return { finished }
}
