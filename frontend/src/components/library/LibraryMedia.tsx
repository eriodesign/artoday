import { lazy, Suspense, useCallback, useEffect, useRef, useState, type CSSProperties } from 'react'
import { File, FileArchive, FileText, ImageOff, Loader2, Play, RefreshCw } from 'lucide-react'
import type { LibraryAsset } from '@/api/library'
import { imageSrc } from '@/lib/imageUrl'
import { fileExtension, libraryKind } from '@/lib/libraryMedia'
import { normalizeMediaUrl } from '@/lib/media'
import { useT } from '@/stores/locale'

// Keep the original-file action available if a browser cannot load the PDF viewer.
function PdfUnavailable({ failed }: { failed: () => void }) {
  useEffect(failed, [failed])
  return <Loader2 className="animate-spin" />
}

const PdfPreview = lazy<React.ComponentType<{ url: string; failed: () => void }>>(
  () => import('./PdfPreview').catch(() => ({ default: PdfUnavailable })),
)
// Preview plain text as text only, with bounded reads even on a server that ignores Range.
function TextPreview({ url, failed }: { url: string; failed: () => void }) {
  const [content, setContent] = useState<string>()
  useEffect(() => {
    const controller = new AbortController()
    const limit = 65536
    const read = async () => {
      const res = await fetch(url, { signal: controller.signal, headers: { Range: 'bytes=0-65536' } })
      if (!res.ok || !res.body) throw new Error()
      const reader = res.body.getReader()
      const bytes = new Uint8Array(limit)
      let length = 0
      while (length <= limit) {
        const { done, value } = await reader.read()
        if (done) break
        bytes.set(value.subarray(0, limit - length), length)
        length += value.length
      }
      void reader.cancel()
      if (!controller.signal.aborted) {
        setContent(new TextDecoder().decode(bytes.subarray(0, length)) + (length > limit ? '\n…' : ''))
      }
    }
    void read().catch(() => { if (!controller.signal.aborted) failed() })
    return () => controller.abort()
  }, [url, failed])
  return content === undefined ? <Loader2 className="animate-spin" /> : <pre className="library-text">{content}</pre>
}

const bars = [8, 16, 25, 11, 33, 24, 42, 20, 12, 29, 50, 33, 22, 39, 17, 25, 42, 26, 13, 24, 9]

function SoundArt() {
  return <span aria-hidden className="library-wave">{bars.map((h, i) => <i key={i} style={{ height: h }} />)}</span>
}

function VideoPoster({ url, posterUrl }: { url: string; posterUrl?: string }) {
  const host = useRef<HTMLSpanElement>(null)
  const [visible, show] = useState(false)
  const [posterFailed, setPosterFailed] = useState(false)
  useEffect(() => {
    if (!host.current || !window.IntersectionObserver) { show(true); return }
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) { show(true); observer.disconnect() }
    })
    observer.observe(host.current)
    return () => observer.disconnect()
  }, [])
  const poster = posterUrl && !posterFailed ? imageSrc(normalizeMediaUrl(posterUrl), 256) : ''
  return <span className="library-frame" ref={host}>
    {visible && (poster
      ? <img src={poster} alt="" draggable={false} loading="lazy" onError={() => setPosterFailed(true)} />
      : <video src={url} muted playsInline preload="metadata" onError={e => { e.currentTarget.hidden = true }} />)}
  </span>
}

export function LibraryMedia({ asset, large = false }: { asset: LibraryAsset; large?: boolean }) {
  const [status, setStatus] = useState<'loading' | 'ready' | 'failed'>('loading')
  const [attempt, retry] = useState(0)
  const [original, useOriginal] = useState(false)
  const [naturalRatio, setNaturalRatio] = useState<number>()
  const fail = useCallback(() => setStatus('failed'), [])
  const t = useT()
  const kind = libraryKind(asset)
  const suffix = fileExtension(asset)
  const FileIcon = suffix === 'ZIP' ? FileArchive : suffix === 'TXT' ? FileText : File
  const url = normalizeMediaUrl(asset.url)
  const image = imageSrc(url, large ? 1280 : 256)
  const play = <span className="library-play"><Play fill="currentColor" size={15} /></span>
  const visual = large && (kind === 'image' || kind === 'video')
  const storedRatio = asset.width && asset.height && asset.width > 0 && asset.height > 0
    ? asset.width / asset.height : undefined
  const ratio = visual ? naturalRatio ?? storedRatio : undefined
  const ready = (width?: number, height?: number) => {
    if (visual && width && height) setNaturalRatio(width / height)
    setStatus('ready')
  }
  const fallback = status === 'failed' || !url || (kind === 'image' && !image)
  const loading = status === 'loading' && (kind === 'image' || (large && ['video', 'audio'].includes(kind)))
  return <span className="library-media" data-kind={kind} data-large={large} data-ext={suffix} key={attempt}
    data-sized={ratio && !fallback ? true : undefined} style={ratio ? { '--preview-ratio': ratio } as CSSProperties : undefined}>
    {fallback
      ? <span className="library-fallback">
          {kind === 'file' ? <File /> : <ImageOff />}
          {large ? <>{t('暂时无法预览此文件')}
            <button type="button" onClick={() => { retry(attempt + 1); setStatus('loading') }}><RefreshCw size={14} />{t('重试')}</button>
          </> : fileExtension(asset) || t('文件')}
        </span>
      : <>
        {loading && <span className="library-shimmer" aria-hidden />}
        {kind === 'image' && <img loading={large ? 'eager' : 'lazy'} decoding="async" alt={large ? asset.name : ''} draggable={false}
          src={original ? url : image} style={{ opacity: loading ? 0 : 1 }} onLoad={e => ready(e.currentTarget.naturalWidth, e.currentTarget.naturalHeight)}
          onError={() => { if (!original && image !== url) useOriginal(true); else fail() }} />}
        {kind === 'video' && (large
          ? <video src={url} poster={asset.poster_url ? normalizeMediaUrl(asset.poster_url) : undefined} controls playsInline
              onLoadedMetadata={e => ready(e.currentTarget.videoWidth, e.currentTarget.videoHeight)} onError={fail} />
          : <><VideoPoster url={url} posterUrl={asset.poster_url} />{play}</>)}
        {kind === 'audio' && <><SoundArt />{large
          ? <audio src={url} controls preload="metadata" onLoadedMetadata={() => ready()} onError={fail} />
          : play}</>}
        {kind === 'file' && (large && suffix === 'TXT'
          ? <TextPreview url={url} failed={fail} />
          : <span className="library-page-icon"><FileIcon strokeWidth={1.4} size={31} />{suffix || t('文件')}</span>)}
        {kind === 'pdf' && (large
          ? <Suspense fallback={<Loader2 className="animate-spin" />}><PdfPreview url={url} failed={fail} /></Suspense>
          : <span className="library-page-icon"><FileText strokeWidth={1.4} size={31} />PDF</span>)}
      </>}
  </span>
}
