import type { ImgHTMLAttributes } from 'react'
import { imageSrc, originalImageSrc } from '@/lib/imageUrl'

type Props = Omit<ImgHTMLAttributes<HTMLImageElement>, 'src' | 'srcSet'> & {
  original: string
  displayUrl?: string
  variant?: Parameters<typeof imageSrc>[1]
}

/** Use the public mirror when supplied by the API. A missing variant or CDN
 * failure must never make the signed original inaccessible. */
export function DisplayImage({ original, displayUrl, variant, alt, loading = 'lazy', decoding = 'async', onError, ...props }: Props) {
  const preferred = displayUrl || original
  const full = originalImageSrc(original)
  const primary = variant ? imageSrc(preferred, variant) : originalImageSrc(preferred)
  const backup = variant ? imageSrc(original, variant) : full
  return <img {...props} alt={alt} loading={loading} decoding={decoding} src={primary} onError={(event) => {
    const img = event.currentTarget
    const src = img.getAttribute('src')
    if (src === primary && backup && primary !== backup) img.src = backup
    else if (src === backup && full && backup !== full) img.src = full
    else onError?.(event)
  }} />
}
