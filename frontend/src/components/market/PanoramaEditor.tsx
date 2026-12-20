import { ScrubField } from '@/components/ui/ScrubField'
import { useEffect, useRef, useState, type PointerEvent } from 'react'
import { Move, RotateCcw } from 'lucide-react'
import { imageSrc } from '@/lib/imageUrl'
import { cameraParams, cameraRatio, defaultCamera, projectView, type CameraView } from '@/lib/panorama'
import type { FlowValue } from '@/api/flows'

// Share one decoded display texture between the inspector and up to six shots.
// Release it when the last view goes away. No original image download on drag.
const textures = new Map<string, { promise: Promise<ImageData>; users: number }>()

async function texture(url: string) {
  const img = new Image()
  img.crossOrigin = 'anonymous'
  img.src = url
  await img.decode()
  if (Math.abs(img.naturalWidth / img.naturalHeight - 2) > .02) throw new Error('ratio')
  const buffer = document.createElement('canvas')
  const w = buffer.width = Math.min(img.naturalWidth, 1280)
  const h = buffer.height = Math.round(w / 2)
  const ctx = buffer.getContext('2d')!
  ctx.drawImage(img, 0, 0, w, h)
  return ctx.getImageData(0, 0, w, h)
}

type FrameProps = { file?: FlowValue; view: CameraView; ratio: string }
export function CameraPreview({ file, view, ratio }: FrameProps) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const url = imageSrc(file?.url, 1280, file?.remote_url)
  const [source, setSource] = useState<{ url: string; data?: ImageData; error?: string }>()
  useEffect(() => {
    if (!url) return
    const entry = textures.get(url) ?? { promise: texture(url), users: 0 }
    textures.set(url, entry)
    entry.users++
    let current = true
    entry.promise.then(data => {
      if (current) setSource({ url, data })
    }, err => {
      if (current) setSource({ url, error: err.message === 'ratio' ? '请选择 2:1 全景图' : '预览读取失败，请重新选择图片' })
    })
    return () => {
      current = false
      if (--entry.users === 0) textures.delete(url)
    }
  }, [url])
  const data = source?.url === url ? source?.data : undefined
  const { yaw, pitch, fov } = view
  useEffect(() => {
    const el = canvas.current
    if (!el || !data) return
    const id = requestAnimationFrame(() => {
      const aspect = cameraRatio(ratio)
      const w = Math.round(440 * Math.min(1, aspect))
      const h = Math.round(440 / Math.max(1, aspect))
      if (el.width !== w || el.height !== h) { el.width = w; el.height = h }
      const ctx = el.getContext('2d')!
      const dst = ctx.createImageData(w, h)
      projectView(data, dst, { yaw, pitch, fov })
      ctx.putImageData(dst, 0, 0)
    })
    return () => cancelAnimationFrame(id)
  }, [data, yaw, pitch, fov, ratio])
  if (!data) return <div className="grid size-full place-items-center px-3 text-center text-xs text-mute">
    {!url ? '添加 2:1 全景图后可拖动取景' : source?.url === url && source.error || '载入全景图…'}
  </div>
  return <canvas ref={canvas} className="block size-full object-contain" role="img" aria-label={'取景预览 · 方向 ' + yaw + '° · 俯仰 ' + pitch + '° · 视场 ' + fov + '°'} />
}

type CameraProps = FrameProps & { change: (next: CameraView) => void }
export function CameraEditor({ file, view, ratio, change }: CameraProps) {
  const [draft, setDraft] = useState<CameraView>()
  const drag = useRef<{ x: number; y: number; view: CameraView } | undefined>(undefined)
  const shown = draft ?? view
  const move = (e: PointerEvent<HTMLDivElement>, end = false) => {
    const start = drag.current
    if (!start || !e.currentTarget.hasPointerCapture(e.pointerId)) return
    const k = start.view.fov / e.currentTarget.getBoundingClientRect().width
    const raw = Math.round(start.view.yaw + (start.x - e.clientX) * k)
    const yaw = raw >= -180 && raw <= 180 ? raw : ((raw % 360 + 540) % 360) - 180
    const pitch = Math.max(-90, Math.min(90, Math.round(start.view.pitch + (e.clientY - start.y) * k)))
    const next = { ...start.view, yaw, pitch }
    if (end) {
      drag.current = undefined
      setDraft(undefined)
      if (pitch !== view.pitch || yaw !== view.yaw) change(next)
    } else setDraft(next)
  }
  return <div className="nodrag nopan space-y-3 text-xs">
    <div className="flex justify-center overflow-hidden rounded-xl bg-panel">
      <div style={{ aspectRatio: cameraRatio(ratio), width: 'min(100%, ' + Math.round(cameraRatio(ratio) * 275) + 'px)' }}
        className="relative cursor-grab touch-none select-none active:cursor-grabbing"
        onPointerDown={e => {
          if (!file?.url || e.button !== 0 || !e.isPrimary) return
          drag.current = { x: e.clientX, y: e.clientY, view }
          e.currentTarget.setPointerCapture(e.pointerId)
        }}
        onPointerMove={e => move(e)} onPointerUp={e => move(e, true)}
        onLostPointerCapture={() => { drag.current = undefined; setDraft(undefined) }}>
        <CameraPreview file={file} view={shown} ratio={ratio} />
        {file?.url && <span className="pointer-events-none absolute inset-0 m-auto grid size-6 place-items-center rounded-full border border-white/90 bg-black/10 text-white"><Move size={13} /></span>}
      </div>
    </div>
    {cameraParams.map(({ key, label, min, max }) =>
      <ScrubField key={key} label={label} min={min} max={max} value={shown[key]} suffix="°"
        onChange={angle => change({ ...view, [key]: angle })} />)}
    <div className="flex items-center justify-between gap-2 text-mute">
      <span>拖动画面转向，视场越小越近</span>
      <button type="button" className="inline-flex items-center gap-1" onClick={() => change({ ...defaultCamera })}><RotateCcw size={13} />回正</button>
    </div>
  </div>
}

export function PanoramaEditor({ file, views, ratio, count, change }: {
  file?: FlowValue; views: CameraView[]; ratio: string; count: number; change: (next: CameraView[]) => void
}) {
  const [selected, select] = useState(0)
  const current = Math.max(0, Math.min(selected, count - 1))
  return <section className="space-y-3" data-field="views" aria-label="调整机位">
    <div className="flex items-center justify-between"><b>调整机位</b><span className="text-xs text-mute">长边 1920 px</span></div>
    {count > 1 && <div className="grid grid-cols-3 gap-1.5">
      {views.slice(0, count).map((view, i) => <button type="button" key={i} aria-pressed={i === current} onClick={() => select(i)}
        className="rounded-lg border border-line bg-panel py-2 text-xs aria-pressed:border-mark aria-pressed:bg-lime/25">
        机位 {i + 1} · {view.yaw}°
      </button>)}
    </div>}
    <CameraEditor key={current} file={file} ratio={ratio} view={views[current] ?? defaultCamera}
      change={next => change(views.map((v, i) => i === current ? next : v))} />
  </section>
}
