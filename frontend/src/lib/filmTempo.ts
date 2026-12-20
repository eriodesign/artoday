/**
 * WSOLA for rate-adjusted dialogue. Align short overlapping windows near
 * their target source time, without resampling the voice. Search once for
 * all channels to preserve stereo phase. The caller supplies only the trim.
 */
export async function stretchAudio(input: readonly Float32Array[], output: readonly Float32Array[],
  rate: number, sampleRate: number) {
  const available = input[0].length
  const total = output[0].length
  const hop = Math.min(Math.round(sampleRate * .02), Math.floor(Math.min(available, total) / 2))
  if (!hop) return
  const windowSize = hop * 2
  const radius = Math.round(hop * .6)
  const stride = Math.max(1, Math.round(sampleRate / 12000))
  const weights = Float32Array.from({ length: hop }, (_, i) => .5 - .5 * Math.cos(Math.PI * i / hop))
  for (let c = 0; c < input.length; c++) output[c].set(input[c].subarray(0, windowSize))
  let last = performance.now()
  for (let at = hop; at + hop < total; at += hop) {
    if (performance.now() - last > 12) {
      await new Promise(resolve => setTimeout(resolve, 0))
      last = performance.now()
    }
    const size = Math.min(windowSize, total - at)
    const end = available - size
    const target = Math.min(end, Math.round(at * rate))
    const low = Math.max(0, target - radius)
    const high = Math.min(end, target + radius)
    // Use the loudest output channel in the overlap (e.g. right-only voice).
    let channel = 0
    let power = 0
    for (let c = 0; c < output.length; c++) {
      let level = 0
      for (let i = 0; i < hop; i += stride) level += output[c][at + i] ** 2
      if (level > power) { power = level; channel = c }
    }
    let best = target
    if (power > 1e-7) {
      const src = input[channel]
      const prev = output[channel]
      let score = -Infinity
      const inspect = (pos: number) => {
        let dot = 0
        let energy = 0
        for (let i = 0; i < hop; i += stride * 2) {
          const v = src[pos + i]
          dot += prev[at + i] * v
          energy += v * v
        }
        // Prefer a nearby match on sustained notes and repeated syllables.
        const value = dot / Math.sqrt(energy + 1e-10) * (1 - .08 * Math.abs(pos - target) / radius)
        if (value > score) { score = value; best = pos }
      }
      inspect(target)
      for (let pos = low; pos <= high; pos += stride) inspect(pos)
      const coarse = best
      for (let pos = Math.max(low, coarse - stride + 1); pos <= Math.min(high, coarse + stride - 1); pos++) inspect(pos)
    }
    for (let c = 0; c < input.length; c++) {
      const src = input[c]
      const dest = output[c]
      for (let i = 0; i < hop; i++) dest[at + i] += weights[i] * (src[best + i] - dest[at + i])
      dest.set(src.subarray(best + hop, best + size), at + hop)
    }
  }
}
