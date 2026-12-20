import schema from '@/schemas/apps/panorama.json'

export type CameraView = { yaw: number; pitch: number; fov: number }
export const cameraParams = [
  { key: 'yaw', label: '水平方向', min: -180, max: 180 },
  { key: 'pitch', label: '俯仰角', min: -90, max: 90 },
  { key: 'fov', label: '水平视场', min: 30, max: 120 },
] as const
export const panoramaRatios = schema.ratios
export const defaultCamera = schema.fields[0].d[0]

export function validCamera(view?: CameraView): view is CameraView {
  return !!view && cameraParams.every(({ key, min, max }) => Number.isInteger(view[key]) && view[key] >= min && view[key] <= max)
}

export function cameraFromArgs(args: Record<string, any>): CameraView {
  return { yaw: args.yaw ?? 0, pitch: args.pitch ?? 0, fov: args.fov ?? defaultCamera.fov }
}

export function cameraArgs(view: CameraView, ratio: string) {
  return { operation: 'panorama', yaw: view.yaw, pitch: view.pitch, fov: view.fov, aspect_ratio: ratio }
}

export function cameraRatio(ratio: string) {
  const [w, h] = (panoramaRatios.includes(ratio) ? ratio : panoramaRatios[0]).split(':').map(Number)
  return w / h
}

// Mirror the server projection. Sample the small display texture only, using
// the horizontal field of view so portrait and landscape frames agree.
export function projectView(src: Pick<ImageData, 'data' | 'width' | 'height'>, dst: Pick<ImageData, 'data' | 'width' | 'height'>, view: CameraView) {
  const { width: w, height: h, data } = src
  const pitch = view.pitch * Math.PI / 180
  const s = Math.sin(pitch), c = Math.cos(pitch)
  const scale = 2 * Math.tan(view.fov * Math.PI / 360) / dst.width
  const offset = (.5 + view.yaw / 360) * w - .5
  let pos = 0
  for (let y = 0; y < dst.height; y++) {
    const up = (dst.height / 2 - y - .5) * scale
    const vy = s + c * up, vz = c - s * up
    for (let x = 0; x < dst.width; x++) {
      const vx = (x + .5 - dst.width / 2) * scale
      const u = offset + Math.atan2(vx, vz) * w / (2 * Math.PI)
      const v = Math.min(h - 1, Math.max(0, (h - 1) / 2 - Math.atan2(vy, Math.sqrt(vx * vx + vz * vz)) * h / Math.PI))
      const dx = u - Math.floor(u), dy = v - Math.floor(v)
      const left = (Math.floor(u) + w) % w, right = (left + 1) % w
      const top = Math.floor(v) * w, bottom = Math.min(h - 1, Math.floor(v) + 1) * w
      for (let ch = 0; ch < 4; ch++) {
        const a = data[4 * (top + left) + ch] * (1 - dx) + data[4 * (top + right) + ch] * dx
        const b = data[4 * (bottom + left) + ch] * (1 - dx) + data[4 * (bottom + right) + ch] * dx
        dst.data[pos++] = Math.round(a * (1 - dy) + b * dy)
      }
    }
  }
}
