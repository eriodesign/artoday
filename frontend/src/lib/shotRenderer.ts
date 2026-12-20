import {
  ALL_FORMATS, AdtsOutputFormat, AudioBufferSink, AudioBufferSource, BlobSource, BufferTarget, canEncodeAudio, EncodedPacket,
  EncodedAudioPacketSource, EncodedVideoPacketSource, Input, Mp4OutputFormat, NullTarget, Output, VideoSampleSink, type VideoSample,
} from 'mediabunny'
import { arrangeTimeline, scheduleFade, type Range } from './timeline'
import { createFilmPainter } from './filmFrame'
import { stretchAudio } from './filmTempo'
import type { concatVideos, ConcatResult } from './videoConcat'

type Options = NonNullable<Parameters<typeof concatVideos>[1]>
type Chunk = { packet: EncodedPacket; meta?: EncodedVideoChunkMetadata }
const cache = new Map<string, Chunk[]>()
const limit = 64 * 1024 * 1024
let occupied = 0

// GOPs start with a keyframe and have a local clock. A cut can move without
// re-encoding its pixels. Audio is always mixed on the new master clock.
function remember(key: string, chunks: Chunk[]) {
  const bytes = (items: Chunk[]) => items.reduce((n, c) => n + c.packet.byteLength, 0)
  const size = bytes(chunks)
  if (size > limit || cache.has(key)) return
  while (occupied + size > limit && cache.size) {
    const first = cache.keys().next().value!
    occupied -= bytes(cache.get(first)!)
    cache.delete(first)
  }
  cache.set(key, chunks)
  occupied += size
}

async function open(url: string, inputs: Input[]) {
  const controller = new AbortController()
  const timeout = window.setTimeout(() => controller.abort(), 45000)
  let blob: Blob
  try {
    const response = await fetch(url, { signal: controller.signal })
    if (!response.ok) throw new Error()
    blob = await response.blob()
  } catch {
    throw new Error('视频素材已失效，请重新连接')
  } finally { window.clearTimeout(timeout) }
  // A saved asset may be replaced under the same URL. Do not retain signed
  // URLs in the cache or pair old video packets with freshly decoded audio.
  // Avoid copying an entire large input into the JS heap just to cache it.
  const digest = blob.size <= limit / 2 && crypto.subtle
    ? await crypto.subtle.digest('SHA-256', await blob.arrayBuffer()) : null
  const version = digest && Array.from(new Uint8Array(digest)).join('.')
  const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(blob) })
  inputs.push(input)
  const track = await input.getPrimaryVideoTrack()
  if (!track) throw new Error('视频素材已失效，请重新连接')
  const [w, h, end, start, supported] = await Promise.all([
    track.getDisplayWidth(), track.getDisplayHeight(), track.computeDuration(), track.getFirstTimestamp(), track.canDecode(),
  ])
  return { blob, version, input, supported, duration: end - start, w, h, start, sink: new VideoSampleSink(track) }
}
type Media = Awaited<ReturnType<typeof open>>

// Pull only the requested audio region from a long recording. A short trim
// must not materialise the whole MP4 and its entire PCM track on the JS heap.
async function decodeTrim(context: OfflineAudioContext, clip: Media, span: Range) {
  const track = await clip.input.getPrimaryAudioTrack()
  if (!track) return
  const sink = new AudioBufferSink(track)
  const from = clip.start + span.from
  const length = span.length * span.rate
  let result: AudioBuffer | undefined
  for await (const { timestamp, buffer } of sink.buffers(from - .2, from + length)) {
    const { sampleRate, numberOfChannels } = buffer
    const at = Math.round((timestamp - from) * sampleRate)
    if (at + buffer.length <= 0) continue
    result ??= context.createBuffer(numberOfChannels, Math.round(length * sampleRate), sampleRate)
    if (at >= result.length) break
    for (let c = 0; c < Math.min(result.numberOfChannels, numberOfChannels); c++) {
      const samples = buffer.getChannelData(c).subarray(Math.max(0, -at))
      result.copyToChannel(samples, c, Math.max(at, 0))
    }
  }
  return result
}

async function mixAudio(media: Map<string, Media>, tracks: { url: string; span: Range }[], duration: number) {
  if (!tracks.some(t => t.span.gain > 0)) return
  const context = new OfflineAudioContext(2, Math.round(duration * 48000), 48000)
  const buffers = new Map<string, AudioBuffer>()
  let audible = false
  for (const { url, span } of tracks) {
    if (!span.gain) continue
    const clip = media.get(url)!
    let original = buffers.get(url)
    let offset = span.from
    if (!original) {
      const track = await clip.input.getPrimaryAudioTrack()
      if (!track) continue
      if ((clip.blob.size > limit / 2 || clip.duration > 2 * span.length * span.rate) && await track.canDecode()) {
        original = await decodeTrim(context, clip, span)
        if (!original) continue
        offset = 0
      } else {
        original = await context.decodeAudioData(await clip.blob.arrayBuffer())
        buffers.set(url, original)
      }
    }
    const source = context.createBufferSource()
    if (span.rate === 1) source.buffer = original
    else {
      const { sampleRate, numberOfChannels } = original
      const start = Math.round(offset * sampleRate)
      const end = Math.min(original.length, Math.round((offset + span.length * span.rate) * sampleRate))
      if (start >= end) continue
      const buffer = context.createBuffer(numberOfChannels, Math.max(1, Math.round((end - start) / span.rate)), sampleRate)
      const channels = Array.from({ length: numberOfChannels }, (_, i) => i)
      await stretchAudio(channels.map(c => original!.getChannelData(c).subarray(start, end)),
        channels.map(c => buffer.getChannelData(c)), span.rate, sampleRate)
      source.buffer = buffer
      offset = 0
    }
    const volume = context.createGain()
    scheduleFade(volume.gain, span)
    source.connect(volume).connect(context.destination)
    source.start(span.at, offset, span.length)
    audible = true
  }
  return audible ? context.startRendering() : undefined
}

// Preserve the encoder's priming timestamps but trim AAC padding to the
// video frame clock. Otherwise each exported take can gain a few extra
// hundredths when re-imported or concatenated.
async function addAudio(dest: EncodedAudioPacketSource, mixed: AudioBuffer, duration: number) {
  const packets: { packet: EncodedPacket; meta?: EncodedAudioChunkMetadata }[] = []
  const encoder = new AudioBufferSource({
    codec: 'aac', bitrate: 128000,
    onEncodedPacket(packet, meta) {
      const remaining = duration - packet.timestamp
      if (remaining <= 0) return
      packets.push({ packet: remaining < packet.duration ? packet.clone({ duration: remaining }) : packet, meta })
    },
  })
  const sink = new Output({ format: new AdtsOutputFormat(), target: new NullTarget() })
  sink.addAudioTrack(encoder)
  try {
    await sink.start()
    await encoder.add(mixed)
    await sink.finalize()
    for (const { packet, meta } of packets) await dest.add(packet, meta)
    dest.close()
  } finally {
    if (sink.state === 'started') await sink.cancel()
  }
}

type Painter = ReturnType<typeof createFilmPainter>
type Section = Painter['sections'][number]

/** Encode a contiguous run from one picture source, or two during a transition.
 * Decode in timestamp order and release each sample as soon as it is drawn;
 * a long transition must not pin hundreds of full-resolution decoded frames. */
async function encodeSection(ctx: CanvasRenderingContext2D, config: VideoEncoderConfig,
  painter: Painter, section: Section, clips: Media[], opts: Options, total: number) {
  const chunks: Chunk[] = []
  const fps = config.framerate ?? 30
  const frames = section.to - section.from
  let failure: Error | undefined
  const encoder = new VideoEncoder({
    output: (chunk, meta) => chunks.push({ packet: EncodedPacket.fromEncodedChunk(chunk), meta }),
    error: error => { failure = error },
  })
  const streams = clips.map((clip, i) => {
    const timestamps = Array.from({ length: frames }, (_, k) =>
      clip.start + Math.min(clip.duration - .00001, painter.at((section.from + k) / fps)[i].position + .00001))
    return clip.sink.samplesAtTimestamps(timestamps)
  })
  try {
    encoder.configure(config)
    for (let k = 0; k < frames; k++) {
      const n = section.from + k
      const samples: VideoSample[] = []
      try {
        for (const stream of streams) {
          const { value } = await stream.next()
          if (!value) throw new Error('视频素材已失效，请重新连接')
          samples.push(value)
        }
        painter.paint(ctx, n / fps, picture => samples[section.transition && picture.index === section.index ? 1 : 0])
      } finally { samples.forEach(sample => sample.close()) }
      const timestamp = Math.round(k * 1e6 / fps)
      const frame = new VideoFrame(ctx.canvas, { timestamp, duration: Math.round((k + 1) * 1e6 / fps) - timestamp })
      try { encoder.encode(frame, { keyFrame: k === 0 }) } finally { frame.close() }
      while (!failure && encoder.encodeQueueSize > 6) await new Promise(resolve => setTimeout(resolve, 4))
      if (failure) throw failure
      if (k % 12 === 0) opts.onProgress?.(n / fps, total)
    }
    await encoder.flush()
    if (failure || chunks.length !== frames || chunks[0]?.packet.type !== 'key') throw failure ?? new Error('生成失败，请稍后重试')
    return chunks
  } finally {
    if (encoder.state !== 'closed') encoder.close()
    await Promise.all(streams.map(stream => stream.return()))
  }
}

export async function renderFilm(urls: string[], opts: Options): Promise<ConcatResult | undefined> {
  if (!globalThis.VideoEncoder || !globalThis.VideoDecoder) return
  const inserts = opts.inserts ?? (opts.cutaway ? [{ url: opts.cutaway.url, edit: undefined }] : [])
  const inputs: Input[] = []
  const media = new Map<string, Media>()
  try {
    const sources = [...new Set([...urls, ...inserts.map(i => i.url), ...(opts.soundtrack ? [opts.soundtrack.url] : [])])]
    // Limit concurrent downloads and wait for all opened Inputs before disposal.
    for (let i = 0; i < sources.length; i += 3) {
      const batch = await Promise.allSettled(sources.slice(i, i + 3).map(url => open(url, inputs)))
      batch.forEach((entry, j) => {
        if (entry.status === 'rejected') throw entry.reason
        media.set(sources[i + j], entry.value)
      })
    }
    if ([...media.values()].some(m => !m.supported)) return
    const first = media.get(urls[0])!
    const scale = Math.min(1, (opts.maxSide ?? 1920) / Math.max(first.w, first.h))
    const width = Math.round(first.w * scale / 2) * 2
    const height = Math.round(first.h * scale / 2) * 2
    const fps = opts.fps ?? 30
    const config: VideoEncoderConfig = {
      codec: 'avc1.420028', width, height, framerate: fps, bitrate: Math.round(width * height * 5),
      latencyMode: 'realtime', avc: { format: 'avc' },
    }
    if (!(await VideoEncoder.isConfigSupported(config)).supported) return
    const plan = arrangeTimeline(
      urls.map((url, i) => ({ duration: media.get(url)!.duration, edit: opts.edits?.[i] })),
      inserts.map(({ url, edit }) => ({ duration: media.get(url)!.duration, edit })),
      opts.soundtrack && { duration: media.get(opts.soundtrack.url)!.duration, edit: opts.soundtrack.edit },
    )
    if (plan.duration > 120.25 || plan.duration < .5 / fps) return
    const painter = createFilmPainter(plan, { ...opts, inserts })
    const tracks = opts.muteAudio ? [] : plan.main.map((span, i) => ({ url: urls[i], span }))
    if (plan.sound && opts.soundtrack) tracks.push({ url: opts.soundtrack.url, span: plan.sound })
    const duration = Math.round(plan.duration * fps) / fps
    let mixed: AudioBuffer | undefined
    try { mixed = await mixAudio(media, tracks, duration) }
    catch (error) {
      if (error instanceof DOMException && ['EncodingError', 'NotSupportedError'].includes(error.name)) return
      throw error
    }
    if (mixed && !await canEncodeAudio('aac', { numberOfChannels: 2, sampleRate: 48000, bitrate: 128000 })) return
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d', { alpha: false })!
    const output = new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target: new BufferTarget() })
    const video = new EncodedVideoPacketSource('avc')
    output.addVideoTrack(video, { frameRate: fps })
    const audio = mixed && new EncodedAudioPacketSource('aac')
    if (audio) output.addAudioTrack(audio)
    await output.start()

    async function append(chunks: Chunk[], offset: number) {
      for (const { packet, meta } of chunks) {
        await video.add(packet.clone({ timestamp: (offset + Math.round(packet.timestamp * fps)) / fps, duration: 1 / fps }), meta)
      }
    }

    async function pictures() {
      for (const section of painter.sections) {
        const { from, to, index, overlay, transition } = section
        const sources = painter.at(from / fps)
        const clips = sources.map(p => media.get(p.overlay >= 0 ? inserts[p.overlay].url : urls[p.index])!)
        // Cache only standalone shots. An insert or transition depends on
        // multiple source clocks, so a single shot key would serve stale pixels.
        const { transitionIn: _transition, gain: _audioGain, ...edit } = opts.edits?.[index] ?? {}
        const key = !transition && overlay < 0 && clips[0].version
          ? JSON.stringify([clips[0].version, config, edit, opts.captionStyle, opts.subtitles?.[index], sources[0].elapsed, to - from]) : null
        const hit = key ? cache.get(key) : undefined
        const chunks = hit ?? await encodeSection(ctx, config, painter, section, clips, opts, duration)
        if (key && !hit) remember(key, chunks)
        opts.onShot?.(index, !!hit)
        await append(chunks, from)
        opts.onProgress?.(to / fps, duration)
      }
      video.close()
    }
    try {
      await Promise.all([pictures(), audio && mixed && addAudio(audio, mixed, duration)])
      await output.finalize()
    } catch (e) {
      if (output.state === 'started') await output.cancel()
      throw e
    }
    const blob = new Blob([output.target.buffer!], { type: 'video/mp4' })
    return { blob, ext: 'mp4', w: width, h: height, duration }
  } finally { inputs.forEach(input => input.dispose()) }
}
