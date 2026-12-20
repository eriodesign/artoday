export function paintRim(canvas: HTMLCanvasElement) {
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  const motion = matchMedia('(prefers-reduced-motion: reduce)')
  const hues = ['94,123,255', '47,202,249', '161,102,255', '255,108,167', '255,165,99']
  const tau = Math.PI * 2
  let frame = 0
  let previous = -100
  let elapsed = 0

  // Feather each light into transparency before it reaches the page interior.
  const lights = hues.map((rgb) => {
    const light = ctx.createRadialGradient(0, 0, 0, 0, 0, 1)
    light.addColorStop(0, 'rgba(' + rgb + ',.86)')
    light.addColorStop(.23, 'rgba(' + rgb + ',.58)')
    light.addColorStop(.52, 'rgba(' + rgb + ',.19)')
    light.addColorStop(.79, 'rgba(' + rgb + ',.035)')
    light.addColorStop(1, 'rgba(' + rgb + ',0)')
    return light
  })

  // Crossfade adjacent edge lights into a soft quarter-circle at each corner.
  const cornerFade = ctx.createRadialGradient(0, 0, 0, 0, 0, 1)
  cornerFade.addColorStop(0, 'black')
  cornerFade.addColorStop(.42, 'rgba(0,0,0,.87)')
  cornerFade.addColorStop(1, 'transparent')
  const bends = hues.map((rgb) => {
    const light = ctx.createRadialGradient(1, 1, 0, 1, 1, 1.5)
    light.addColorStop(0, 'rgba(' + rgb + ',0)')
    light.addColorStop(.32, 'rgba(' + rgb + ',.012)')
    light.addColorStop(.52, 'rgba(' + rgb + ',.18)')
    light.addColorStop(.71, 'rgba(' + rgb + ',.59)')
    light.addColorStop(1, 'rgba(' + rgb + ',.28)')
    return light
  })

  const corners = bends.map((bend) => {
    const image = document.createElement('canvas')
    image.width = image.height = 96
    const brush = image.getContext('2d')
    if (brush) {
      brush.scale(96, 96)
      brush.fillStyle = bend
      brush.fillRect(0, 0, 1, 1)
      brush.globalCompositeOperation = 'destination-in'
      brush.fillStyle = cornerFade
      brush.fillRect(0, 0, 1, 1)
    }
    return image
  })

  function draw(now: number) {
    if (!ctx) return
    const still = motion.matches || document.documentElement.hasAttribute('data-reduce-motion')
    if (!still) frame = requestAnimationFrame(draw)
    if (!still && now - previous < 32) return
    elapsed += Math.min(60, now - previous) / 1000
    previous = now
    const w = canvas.clientWidth
    const h = canvas.clientHeight
    if (!w || !h) return
    const scale = Math.min(1, 1600 / Math.max(w, h))
    const width = Math.round(w * scale)
    const height = Math.round(h * scale)
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width
      canvas.height = height
    }
    ctx.setTransform(width / w, 0, 0, height / h, 0, 0)
    const depth = Math.min(20, Math.max(13, Math.min(w, h) * .022))
    const brightness = .72
    const radius = depth * 1.55
    const strip = Math.ceil(radius + 3)
    ctx.clearRect(0, 0, w, strip)
    ctx.clearRect(0, h - strip, w, strip)
    ctx.clearRect(0, 0, strip, h)
    ctx.clearRect(w - strip, 0, strip, h)
    for (let side = 0; side < 4; side++) {
      const length = side % 2 ? h : w
      // Staggered lifetimes leave quiet gaps. Light diffuses inward as it fades.
      for (let i = 0; i < 6; i++) {
        const seed = i + side * 6
        const age = (elapsed / (4.2 + .8 * Math.sin(seed * 3)) + i * .618 + side * .31) % 1
        const intensity = Math.sin(age * Math.PI) ** 2
        const drift = .34 * (age - .5) + .055 * Math.sin(elapsed * 1.3 + seed)
        const x = length * ((i + .5) / 6 + drift)
        const y = depth * (.19 * age * age - .08)
        const spread = depth * (.60 + .62 * age + .11 * Math.sin(seed + elapsed * 1.7))
        ctx.save()
        ctx.translate(x, y)
        ctx.scale(length * (.22 + .14 * age), spread)
        ctx.globalAlpha = Math.min(1, intensity * brightness)
        ctx.fillStyle = lights[(side * 2 + i) % lights.length]
        ctx.fillRect(-1, -1, 2, 2)
        ctx.restore()
      }
      ctx.translate(length, 0)
      ctx.rotate(tau / 4)
    }
    for (let side = 0; side < 4; side++) {
      const phase = elapsed * 1.45 + side * 2.4
      ctx.save()
      const r = radius * (.96 + .04 * Math.sin(phase))
      ctx.scale(r, r)
      ctx.globalCompositeOperation = 'destination-out'
      ctx.globalAlpha = .84
      ctx.fillStyle = cornerFade
      ctx.fillRect(0, 0, 1, 1)
      ctx.globalCompositeOperation = 'source-over'
      const blend = .5 + .5 * Math.sin(phase * .73)
      const strength = .74 + .23 * Math.cos(phase)
      ctx.globalAlpha = strength * (1 - blend)
      ctx.drawImage(corners[(side * 2 + 3) % hues.length], 0, 0, 1, 1)
      ctx.globalAlpha = strength * blend
      ctx.drawImage(corners[(side * 2 + 1) % hues.length], 0, 0, 1, 1)
      ctx.restore()
      ctx.translate(side % 2 ? h : w, 0)
      ctx.rotate(tau / 4)
    }
  }

  function restart() {
    cancelAnimationFrame(frame)
    previous = performance.now() - 50
    draw(performance.now())
  }
  restart()
  window.addEventListener('resize', restart)
  motion.addEventListener('change', restart)
  return () => {
    cancelAnimationFrame(frame)
    window.removeEventListener('resize', restart)
    motion.removeEventListener('change', restart)
  }
}
