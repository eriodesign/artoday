import { elementsInFrame } from '@/lib/layers'
import { textStyleOf } from '@/lib/layers'
import type { BoardElement, FrameElement, ImageElement, TextElement, VideoElement } from '@/types/board'

/**
 * Export one slide or Word section per artboard, preserving editable text, image placement and
 * backgrounds as the format permits. Treat the selection as one page when no artboards exist.
 */

type Page = { title: string; fill?: string; box: { x: number; y: number; w: number; h: number }; els: BoardElement[] }

/** Export selected artboards or all if none are selected, ordered top to bottom and left to right. */
export function pagesFor(selectedIds: string[], elements: BoardElement[]): Page[] {
  const frames = elements.filter((e): e is FrameElement => e.kind === 'frame' && !e.hidden)
  const picked = frames.filter((f) => selectedIds.includes(f.id))
  const use = (picked.length ? picked : frames).slice().sort((a, b) => (Math.abs(a.y - b.y) > 40 ? a.y - b.y : a.x - b.x))
  if (use.length) {
    return use.map((f) => ({ title: f.title, fill: f.fill, box: { x: f.x, y: f.y, w: f.w, h: f.h }, els: elementsInFrame(f, elements).filter((e) => !e.hidden) }))
  }
  // Treat selected elements as one page when there are no artboards.
  const els = elements.filter((e) => selectedIds.includes(e.id) && !e.hidden && (e.kind === 'image' || e.kind === 'video' || e.kind === 'text'))
  if (!els.length) return []
  const x = Math.min(...els.map((e) => e.x))
  const y = Math.min(...els.map((e) => e.y))
  const w = Math.max(...els.map((e) => e.x + e.w)) - x
  const h = Math.max(...els.map((e) => e.y + e.h)) - y
  return [{ title: '导出', box: { x, y, w, h }, els }]
}

async function toDataUrl(url: string): Promise<string> {
  const res = await fetch(url)
  if (!res.ok) throw new Error('图片读取失败')
  const blob = await res.blob()
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(String(r.result))
    r.onerror = () => reject(new Error('图片读取失败'))
    r.readAsDataURL(blob)
  })
}

function naturalSize(src: string): Promise<[number, number]> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve([img.naturalWidth || 1, img.naturalHeight || 1])
    img.onerror = () => reject(new Error('图片读取失败'))
    img.src = src
  })
}

function hex(c?: string) {
  if (!c) return undefined
  const m = c.trim().match(/^#?([0-9a-f]{6}|[0-9a-f]{3})$/i)
  if (!m) return undefined
  const v = m[1].length === 3 ? m[1].split('').map((ch) => ch + ch).join('') : m[1]
  return v.toUpperCase()
}

const FONT_FACE: Record<string, string> = {
  sans: 'PingFang SC', serif: 'Songti SC', kai: 'Kaiti SC', rounded: 'Yuanti SC', display: 'Impact', mono: 'Menlo',
}

function mediaUrl(e: ImageElement | VideoElement) {
  return e.kind === 'image' ? e.url : e.posterUrl
}

/** Create one slide per artboard. The first artboard determines the presentation size and aspect ratio. */
export async function exportPptx(pages: Page[], name: string) {
  if (!pages.length) throw new Error('没有可导出的画板：先选中画板，或在画布上建一个画板')
  const { default: PptxGenJS } = await import('pptxgenjs')
  const pptx = new PptxGenJS()
  const first = pages[0].box
  const W = 13.333
  const H = Math.max(2, Math.min(30, (W * first.h) / first.w))
  pptx.defineLayout({ name: 'BOARD', width: W, height: H })
  pptx.layout = 'BOARD'
  pptx.title = name
  for (const p of pages) {
    const slide = pptx.addSlide()
    const s = Math.min(W / p.box.w, H / p.box.h)
    const ox = (W - p.box.w * s) / 2
    const oy = (H - p.box.h * s) / 2
    const bg = hex(p.fill)
    if (bg) slide.background = { color: bg }
    for (const e of p.els) {
      const x = ox + (e.x - p.box.x) * s
      const y = oy + (e.y - p.box.y) * s
      const w = e.w * s
      const h = e.h * s
      if (e.kind === 'image' || e.kind === 'video') {
        const url = mediaUrl(e)
        if (!url) continue
        const data = await toDataUrl(url)
        // Pass the image's natural ratio to pptxgenjs and the target box in sizing to match object-cover cropping.
        const [nw, nh] = e.naturalW && e.naturalH ? [e.naturalW, e.naturalH] : await naturalSize(data).catch(() => [e.w, e.h])
        slide.addImage({ data, x, y, w, h: (w * nh) / nw, rotate: e.rotation || undefined, flipH: e.flipX || undefined, flipV: e.flipY || undefined, transparency: e.opacity != null ? Math.round((1 - e.opacity) * 100) : undefined, sizing: { type: 'cover', w, h } })
      } else if (e.kind === 'text') {
        const st = textStyleOf(e as TextElement)
        // Convert canvas pixels to inches and points so type scales with the artboard.
        const pt = Math.max(6, st.fontSize * s * 72)
        slide.addText((e as TextElement).text, {
          x, y, w, h,
          fontFace: FONT_FACE[st.font] ?? 'PingFang SC',
          fontSize: Math.round(pt * 10) / 10,
          bold: st.fontWeight >= 600,
          italic: !!st.italic,
          color: hex(st.color) ?? '121212',
          align: st.align,
          valign: 'top',
          lineSpacingMultiple: st.lineHeight || 1.3,
          charSpacing: st.letterSpacing ? st.letterSpacing * s * 72 : undefined,
          fill: hex(st.background) ? { color: hex(st.background)! } : undefined,
          rotate: e.rotation || undefined,
          margin: 0,
          fit: 'none',
        })
      }
    }
  }
  await pptx.writeFile({ fileName: `${name}.pptx` })
}

/**
 * Start each Word section on a new page. Order text vertically, use large text as headings and scale
 * images to the available width.
 */
export async function exportDocx(pages: Page[], name: string) {
  if (!pages.length) throw new Error('没有可导出的内容：先选中画板或文字、图片')
  const { Document, Packer, Paragraph, TextRun, ImageRun, HeadingLevel, AlignmentType, PageBreak } = await import('docx')
  const children: any[] = []
  const MAX_W = 600
  for (let i = 0; i < pages.length; i++) {
    const p = pages[i]
    if (i > 0) children.push(new Paragraph({ children: [new PageBreak()] }))
    const items = p.els.filter((e) => e.kind === 'text' || e.kind === 'image' || e.kind === 'video').slice().sort((a, b) => (Math.abs(a.y - b.y) > 12 ? a.y - b.y : a.x - b.x))
    for (const e of items) {
      if (e.kind === 'text') {
        const t = e as TextElement
        const st = textStyleOf(t)
        const heading = st.fontSize >= 40 ? HeadingLevel.HEADING_1 : st.fontSize >= 26 ? HeadingLevel.HEADING_2 : undefined
        const align = st.align === 'center' ? AlignmentType.CENTER : st.align === 'right' ? AlignmentType.RIGHT : AlignmentType.LEFT
        for (const line of t.text.split('\n')) {
          const bullet = /^\s*[-•·]\s+/.test(line)
          children.push(new Paragraph({
            heading,
            alignment: align,
            bullet: bullet ? { level: 0 } : undefined,
            children: [new TextRun({ text: line.replace(/^\s*[-•·]\s+/, ''), bold: !heading && st.fontWeight >= 600, italics: !!st.italic, color: hex(st.color) && hex(st.color) !== 'FFFFFF' ? hex(st.color) : undefined })],
          }))
        }
      } else {
        const url = mediaUrl(e as ImageElement | VideoElement)
        if (!url) continue
        const res = await fetch(url)
        if (!res.ok) continue
        const buf = await res.arrayBuffer()
        // Keep the entire image at its natural aspect ratio in Word.
        const media = e as ImageElement | VideoElement
        const ratio = media.naturalW && media.naturalH ? media.naturalH / media.naturalW : e.h / e.w
        const w = Math.min(MAX_W, Math.round(e.w))
        const type = /png/i.test(res.headers.get('content-type') ?? url) ? 'png' : 'jpg'
        children.push(new Paragraph({ alignment: AlignmentType.CENTER, children: [new ImageRun({ type, data: buf, transformation: { width: w, height: Math.round(w * ratio) } })] }))
      }
    }
  }
  const doc = new Document({ title: name, sections: [{ children }] })
  const blob = await Packer.toBlob(doc)
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `${name}.docx`
  a.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 4000)
}
