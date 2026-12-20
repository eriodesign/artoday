import { useEffect, useRef, useState } from 'react'
import { ImageOff } from 'lucide-react'
import { imageSrc, originalImageSrc } from '@/lib/imageUrl'
import type { CommunityMedia } from '@/api/community'

function LazyFeedVideo({ url, onError }: { url: string; onError: () => void }) {
  const ref = useRef<HTMLVideoElement | null>(null)
  const [visible, setVisible] = useState(typeof IntersectionObserver === 'undefined')

  useEffect(() => {
    if (visible || !ref.current || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setVisible(true)
          observer.disconnect()
        }
      },
      { rootMargin: '200px' },
    )
    observer.observe(ref.current)
    return () => observer.disconnect()
  }, [visible])

  return (
    <video
      ref={ref}
      playsInline
      muted
      preload={visible ? 'metadata' : 'none'}
      src={visible ? url + '#t=0.1' : undefined}
      onError={onError}
    />
  )
}

export function PostMedia({ item, full = false }: { item: CommunityMedia; full?: boolean }) {
  const [failed, setFailed] = useState('')
  if (item.url === failed) return <ImageOff aria-label="预览不可用" size={24} />
  if (item.type === 'video') {
    if (!full) return <LazyFeedVideo url={item.url} onError={() => setFailed(item.url)} />
    return <video playsInline controls muted={false} preload="metadata"
      src={item.url + '#t=0.1'} onError={() => setFailed(item.url)} />
  }
  const src = full ? originalImageSrc(item.url) : item.url.startsWith('/market/')
    ? item.url.replace('-example.webp', '-example-sm.webp') : imageSrc(item.url, 480)
  return <img src={src} loading={full ? 'eager' : 'lazy'} decoding="async" alt="" draggable={false} onError={() => setFailed(item.url)} />
}
