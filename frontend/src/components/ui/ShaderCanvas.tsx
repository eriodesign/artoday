import { useEffect, useRef } from 'react'
import { useWorkspacePrefs } from '@/stores/workspacePrefs'

const vertexSource = `
attribute vec2 position;
void main() { gl_Position = vec4(position, 0., 1.); }
`

function renderer(canvas: HTMLCanvasElement, source: string) {
  const gl = canvas.getContext('webgl', { alpha: false, antialias: false, depth: false })
  if (!gl) return
  const program = gl.createProgram()
  if (!program) return
  const attach = (type: number, code: string) => {
    const shader = gl.createShader(type)
    if (!shader) return
    gl.shaderSource(shader, code)
    gl.compileShader(shader)
    gl.attachShader(program, shader)
    gl.deleteShader(shader)
  }
  attach(gl.VERTEX_SHADER, vertexSource)
  attach(gl.FRAGMENT_SHADER, source)
  gl.linkProgram(program)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    console.warn('Shader unavailable', gl.getProgramInfoLog(program))
    gl.deleteProgram(program)
    return
  }
  gl.useProgram(program)
  const triangle = gl.createBuffer()
  gl.bindBuffer(gl.ARRAY_BUFFER, triangle)
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW)
  const position = gl.getAttribLocation(program, 'position')
  gl.enableVertexAttribArray(position)
  gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0)
  const size = gl.getUniformLocation(program, 'size')
  const time = gl.getUniformLocation(program, 'time')
  return {
    draw(seconds: number) {
      gl.viewport(0, 0, canvas.width, canvas.height)
      gl.uniform2f(size, canvas.width, canvas.height)
      gl.uniform1f(time, seconds)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
    },
    dispose() {
      gl.deleteBuffer(triangle)
      gl.deleteProgram(program)
      gl.getExtension('WEBGL_lose_context')?.loseContext()
    },
  }
}

// Batch previews share one render pass, even if dozens of outputs are visible.
const batches = new Map<string, ReturnType<typeof createBatch>>()
function createBatch(source: string) {
  const surface = document.createElement('canvas')
  const targets = new Set<CanvasRenderingContext2D>()
  const motion = matchMedia('(prefers-reduced-motion: reduce)')
  let gpu = renderer(surface, source)
  let frame = 0
  let last = -Infinity
  let elapsed = 0
  function paint(now: number) {
    if (document.hidden || !targets.size || !gpu) return
    if (!motion.matches && !useWorkspacePrefs.getState().general.reducedMotion) {
      frame = requestAnimationFrame(paint)
    }
    if (now - last < 1000 / 30 - 1) return
    if (Number.isFinite(last)) elapsed += Math.min(now - last, 100) / 1000
    last = now
    let width = 0, height = 0
    for (const { canvas } of targets) {
      width = Math.max(width, canvas.width)
      height = Math.max(height, canvas.height)
    }
    if (surface.width !== width) surface.width = width
    if (surface.height !== height) surface.height = height
    gpu.draw(elapsed)
    for (const ctx of targets) {
      ctx.drawImage(surface, 0, 0, ctx.canvas.width, ctx.canvas.height)
      if (!ctx.canvas.hasAttribute('data-painted')) ctx.canvas.setAttribute('data-painted', '')
    }
  }
  function refresh() {
    cancelAnimationFrame(frame)
    last = -Infinity
    frame = requestAnimationFrame(paint)
  }
  surface.addEventListener('webglcontextlost', (event) => {
    event.preventDefault()
    cancelAnimationFrame(frame)
    for (const ctx of targets) ctx.canvas.removeAttribute('data-painted')
    gpu = undefined
  })
  surface.addEventListener('webglcontextrestored', () => {
    gpu = renderer(surface, source)
    refresh()
  })
  document.addEventListener('visibilitychange', refresh)
  motion.addEventListener('change', refresh)
  return {
    targets, refresh,
    dispose() {
      cancelAnimationFrame(frame)
      document.removeEventListener('visibilitychange', refresh)
      motion.removeEventListener('change', refresh)
      gpu?.dispose()
      batches.delete(source)
    },
  }
}

export function ShaderCanvas({ source, limit = 720 }: { source: string; limit?: number }) {
  const ref = useRef<HTMLCanvasElement>(null)
  const reduced = useWorkspacePrefs(s => s.general.reducedMotion)
  useEffect(() => {
    const canvas = ref.current!
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    let batch: ReturnType<typeof createBatch> | undefined
    const resize = new ResizeObserver(([{ contentRect: { width, height } }]) => {
      if (!width || !height) return
      const scale = Math.min(devicePixelRatio, limit / Math.max(width, height))
      canvas.width = Math.max(1, Math.round(width * scale))
      canvas.height = Math.max(1, Math.round(height * scale))
      batch?.refresh()
    })
    const release = () => {
      if (!batch) return
      batch.targets.delete(ctx)
      if (batch.targets.size === 0) batch.dispose()
      batch = undefined
    }
    const visibility = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return release()
      batch = batches.get(source) ?? createBatch(source)
      batches.set(source, batch)
      // Vary neighboring previews without extra shader passes or rotating their text.
      const index = batch.targets.size
      canvas.style.scale = ['1', '-1 1', '1 -1', '-1 -1'][index % 4]
      batch.targets.add(ctx)
      batch.refresh()
    })
    resize.observe(canvas)
    visibility.observe(canvas)
    return () => {
      visibility.disconnect()
      resize.disconnect()
      release()
    }
  }, [source, limit, reduced])
  return <canvas ref={ref} aria-hidden data-dw-skip />
}
