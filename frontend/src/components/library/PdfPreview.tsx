import { useEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, Loader2, ZoomIn, ZoomOut } from 'lucide-react'
import { getDocument, GlobalWorkerOptions, type PDFDocumentProxy } from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { useT } from '@/stores/locale'

GlobalWorkerOptions.workerSrc = workerUrl

// Only loaded for the selected PDF. Rendering a single page also works on phones
// with no inline PDF viewer. Blobs, data URLs and third-party viewers aren't needed.
export default function PdfPreview({ url, failed }: { url: string; failed: () => void }) {
  const t = useT()
  const canvas = useRef<HTMLCanvasElement>(null)
  const [doc, setDoc] = useState<PDFDocumentProxy>()
  const [page, setPage] = useState(1)
  const [zoom, setZoom] = useState(1)
  const [busy, setBusy] = useState(true)
  useEffect(() => {
    let live = true
    const task = getDocument({ url, useSystemFonts: true })
    void task.promise.then(pdf => { if (live) setDoc(pdf) }).catch(() => { if (live) failed() })
    return () => { live = false; void task.destroy() }
  }, [url, failed])

  useEffect(() => {
    if (!doc) return
    let live = true
    let cancel: (() => void) | undefined
    setBusy(true)
    void doc.getPage(page).then(async pdfPage => {
      if (!live || !canvas.current) return
      const box = pdfPage.getViewport({ scale: 1 })
      const scale = Math.min(1500 / box.width, 2400 / box.height)
      const viewport = pdfPage.getViewport({ scale })
      const el = canvas.current
      el.width = Math.ceil(viewport.width)
      el.height = Math.ceil(viewport.height)
      const render = pdfPage.render({ canvas: el, viewport })
      cancel = () => render.cancel()
      await render.promise
      if (live) { setBusy(false); el.parentElement?.scrollTo(0, 0) }
    }).catch(() => { if (live) failed() })
    return () => { live = false; cancel?.() }
  }, [doc, page, failed])
  return <div className="library-pdf">
    <div><canvas ref={canvas} aria-label={t('PDF 预览')} style={{ width: zoom * 100 + '%', opacity: busy ? 0 : 1 }} /></div>
    {busy && <Loader2 className="animate-spin" />}
    <nav>
      <button type="button" aria-label={t('上一页')} disabled={page === 1} onClick={() => setPage(page - 1)}><ChevronLeft /></button>
      <span>{page} / {doc?.numPages || '…'}</span>
      <button type="button" aria-label={t('下一页')} disabled={!doc || page >= doc.numPages} onClick={() => setPage(page + 1)}><ChevronRight /></button>
      <button type="button" aria-label={t('缩小')} disabled={zoom <= 1} onClick={() => setZoom(zoom - .5)}><ZoomOut /></button>
      <button type="button" aria-label={t('放大')} disabled={zoom >= 3} onClick={() => setZoom(zoom + .5)}><ZoomIn /></button>
    </nav>
  </div>
}
