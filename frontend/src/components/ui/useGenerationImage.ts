import { useCallback, useEffect, useState } from 'react'

type Decoded = { url: string; ratio: number }

/** Only animate a slot that was generating. Opening history and zooming must not replay it. */
export function useGenerationImage(url: string | undefined, generating: boolean) {
  const [loaded, setLoaded] = useState<Decoded>()
  const [reveal, setReveal] = useState(generating)
  const finish = useCallback(() => setReveal(false), [])

  useEffect(() => {
    if (!url) setLoaded(undefined)
    if (generating) setReveal(true)
  }, [generating, url])

  const decoded = loaded?.url === url ? loaded : undefined
  async function decode(img: HTMLImageElement) {
    const src = img.currentSrc || img.src
    if (!url || decoded) return
    try { await img.decode() } catch { /* Some browsers already decoded the image. */ }
    if (img.isConnected && img.naturalWidth && img.naturalHeight && src === (img.currentSrc || img.src)) {
      setLoaded({ url, ratio: img.naturalWidth / img.naturalHeight })
    }
  }

  const transition = reveal && decoded ? { finish } : undefined
  return { decode, decoded, reveal, transition, finish }
}
