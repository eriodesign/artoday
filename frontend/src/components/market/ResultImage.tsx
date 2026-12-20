import { useGenerationImage } from '@/components/ui/useGenerationImage'
import { GenerationLoading } from '@/components/ui/GenerationLoading'
import { useState, type ReactNode } from 'react'
import { ArrowUpRight, ImageOff, RotateCw } from 'lucide-react'
import type { FlowValue } from '@/api/flows'
import { imageSrc } from '@/lib/imageUrl'
import { imageRatio, type MarketFrame } from '@/lib/marketFrames'

type Props = {
  frame?: MarketFrame
  value?: FlowValue
  title: string
  large?: boolean
  preview?: boolean
  pending?: string
  progress?: number
  children?: ReactNode
}

export function ResultImage({ frame, value, title, large, preview, pending, progress, children }: Props) {
  const url = value?.url
  const { decode, decoded, reveal, transition } = useGenerationImage(url, !url)
  const [retry, setRetry] = useState<{ url?: string; attempt: number }>()
  const attempt = retry && retry.url === url ? retry.attempt : 0
  const width = large ? 1280 : 800
  const sources = [...new Set([imageSrc(url, width, value?.remote_url), imageSrc(url, width)])].filter(Boolean)
  const src = sources[attempt]
  const failed = !!url && !src
  const ratio = decoded?.ratio ?? (frame?.label ? frame.ratio : imageRatio(value) ?? frame?.ratio ?? 1)
  const open = preview ? '查看预览图' : '查看原图'
  const size = value?.width && value.height ? value.width + ' × ' + value.height : frame?.label

  return <figure className="mk-output-item">
    <div className="mk-frame" style={{ aspectRatio: ratio, width: 'min(100%, calc(var(--frame-limit) * ' + ratio + '))' }}>
      {src && <a href={url} target="_blank" rel="noreferrer" aria-label={title + ' · ' + open} data-ready={!!decoded}>
        <img key={src} src={src} alt={title} decoding="async" onError={() => setRetry({ url, attempt: attempt + 1 })}
          onLoad={event => decode(event.currentTarget)} />
      </a>}
      {failed ? <div className="mk-frame-state" role="alert">
        <ImageOff size={22} />预览加载失败
        <button type="button" className="mk-secondary" onClick={() => setRetry(undefined)}><RotateCw size={14} />重新加载</button>
      </div> : (!decoded || reveal) && <GenerationLoading className="mk-frame-state" transition={transition}
        label={url ? '正在加载图片' : pending} progress={url ? undefined : progress} />}
    </div>
    <figcaption>
      <b>{title}</b>
      {size && <small>{size}</small>}
      {url && <a href={url} rel="noreferrer" target="_blank">{open}<ArrowUpRight size={14} /></a>}
    </figcaption>
    {children}
  </figure>
}
