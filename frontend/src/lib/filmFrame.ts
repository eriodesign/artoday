import type { VideoSample } from 'mediabunny'
import { cameraAt } from './film/camera'
import { paintCaption, paintLayers, type CaptionStyle } from './film/layers'
import { timelineTransitions, transitionProgress, transitionState, type LayerState, type ResolvedTransition } from './film/transitions'
import { pictureStyle, type arrangeTimeline, type ClipEdit } from './timeline'

type Plan = ReturnType<typeof arrangeTimeline>
type Options = {
  fps?: number
  edits?: readonly (ClipEdit | undefined)[]
  inserts?: readonly { edit?: ClipEdit }[]
  subtitles?: readonly string[]
  captionStyle?: CaptionStyle
}
type Source = HTMLImageElement | HTMLVideoElement | VideoSample
export type FilmPicture = { index: number; overlay: number; position: number; rate: number; elapsed: number }
type Section = { from: number; to: number; index: number; overlay: number; transition?: ResolvedTransition }

function composite(ctx: CanvasRenderingContext2D, layer: HTMLCanvasElement, state: LayerState) {
  const { width, height } = ctx.canvas
  ctx.save()
  if (state.clip) {
    ctx.beginPath()
    if (state.clip.kind === 'circle') {
      const r = state.clip.radius * Math.hypot(width / 2, height / 2)
      ctx.arc(width / 2, height / 2, Math.max(0, r), 0, Math.PI * 2)
    } else {
      const [top, right, bottom, left] = state.clip.hidden
      ctx.rect(left * width, top * height, Math.max(0, (1 - right - left) * width), Math.max(0, (1 - bottom - top) * height))
    }
    ctx.clip()
  }
  ctx.globalAlpha = state.opacity
  const blur = (state.blur + Math.max(state.smear[0], state.smear[1])) * Math.min(width, height)
  if (blur > 0.05) ctx.filter = 'blur(' + Math.min(120, blur).toFixed(2) + 'px)'
  ctx.translate(width / 2 + state.translate[0] * width, height / 2 + state.translate[1] * height)
  if (state.rotate) ctx.rotate(state.rotate * Math.PI / 180)
  if (state.scale !== 1) ctx.scale(state.scale, state.scale)
  ctx.drawImage(layer, -width / 2, -height / 2, width, height)
  ctx.restore()
}

/** Build non-overlapping frame ranges. A cut covered by an insert is invisible,
 * but subtitles and timed layers still follow the main shot under the insert.
 * When long neighbouring transitions overlap, finish the earlier one first. */
function sectionsFor(plan: Plan, opts: Options, fps: number) {
  const transitions = timelineTransitions(plan.main, opts.edits ?? [], fps)
  const cuts = new Set<number>([0])
  const frames = (sec: number) => Math.round(sec * fps)
  for (const span of [...plan.main, ...plan.inserts]) {
    cuts.add(frames(span.at))
    cuts.add(frames(span.at + span.length))
  }
  for (const tr of transitions) {
    if (!tr) continue
    cuts.add(tr.a)
    cuts.add(tr.a + tr.frames)
  }
  const ends = [...cuts].sort((a, b) => a - b)
  const sections: Section[] = []
  let main = 0
  for (let i = 0; i < ends.length - 1; i++) {
    const from = ends[i]
    const to = ends[i + 1]
    while (main + 1 < plan.main.length && frames(plan.main[main + 1].at) <= from) main++
    const overlay = plan.inserts.findIndex(s => from >= frames(s.at) && from < frames(s.at + s.length))
    const index = overlay < 0 ? transitions.findIndex(t => t && t.a <= from && from < t.a + t.frames) : -1
    const previous = sections.at(-1)
    const transition = transitions[index]
    if (transition && previous?.transition === transition) previous.to = to
    else sections.push({ from, to, index: index < 0 ? main : index, overlay, transition })
  }
  return sections
}

/** One drawing path for live rehearsal, MediaRecorder and WebCodecs. No canvas
 * allocation until the first transition. Only one temporary surface is needed. */
export function createFilmPainter(plan: Plan, opts: Options) {
  const fps = opts.fps ?? 30
  const sections = sectionsFor(plan, opts, fps)
  const starts = plan.main.map(s => Math.round(s.at * fps))
  const ends = plan.main.map(s => Math.round((s.at + s.length) * fps))
  const insetStarts = plan.inserts.map(s => Math.round(s.at * fps))
  const last = ends.at(-1)! - 1
  let scratch: CanvasRenderingContext2D | undefined
  let cursor = 0
  function frameAt(time: number) {
    const frame = Math.max(0, Math.min(last, Math.floor(time * fps + 1e-6)))
    while (cursor > 0 && frame < sections[cursor].from) cursor--
    while (cursor < sections.length - 1 && frame >= sections[cursor].to) cursor++
    return { frame, section: sections[cursor] }
  }
  function request(frame: number, index: number, overlay: number): FilmPicture {
    // Hold the first/last included frame across a transition. Never reveal
    // discarded material before trimIn or after trimOut.
    const elapsed = (Math.max(starts[index], Math.min(frame, ends[index] - 1)) - starts[index]) / fps
    const span = plan.inserts[overlay] ?? plan.main[index]
    const local = overlay < 0 ? elapsed : (frame - insetStarts[overlay]) / fps
    return { index, overlay, rate: span.rate, position: span.from + local * span.rate, elapsed }
  }
  function at(time: number): FilmPicture[] {
    const { frame, section: { index, overlay, transition } } = frameAt(time)
    const next = request(frame, index, overlay)
    return transition ? [request(frame, index - 1, -1), next] : [next]
  }
  function draw(ctx: CanvasRenderingContext2D, frame: number, picture: FilmPicture, source: Source | undefined) {
    const { width, height } = ctx.canvas
    ctx.fillStyle = '#000'
    ctx.fillRect(0, 0, width, height)
    const { index, overlay, elapsed } = picture
    const span = plan.main[index]
    const edit = opts.edits?.[index]
    if (source) {
      const target = plan.inserts[overlay] ?? span
      const visual = overlay < 0 ? edit : opts.inserts?.[overlay]?.edit
      const local = overlay < 0 ? elapsed : (frame - insetStarts[overlay]) / fps
      const srcW = 'draw' in source ? source.displayWidth : 'videoWidth' in source ? source.videoWidth : source.naturalWidth
      const srcH = 'draw' in source ? source.displayHeight : 'videoHeight' in source ? source.videoHeight : source.naturalHeight
      if (srcW && srcH) {
        const scale = Math.min(width / srcW, height / srcH)
        const w = srcW * scale
        const h = srcH * scale
        const style = pictureStyle(visual?.look, target, local)
        const cam = cameraAt(visual?.camera, local, target.length, fps)
        ctx.save()
        try {
          ctx.globalAlpha = style.opacity
          ctx.filter = style.filter
          ctx.translate(width / 2 + cam.translate[0] * width, height / 2 + cam.translate[1] * height)
          ctx.scale(cam.scale, cam.scale)
          ctx.translate(-width / 2, -height / 2)
          if ('draw' in source) source.draw(ctx, (width - w) / 2, (height - h) / 2, w, h)
          else ctx.drawImage(source, (width - w) / 2, (height - h) / 2, w, h)
        } finally { ctx.restore() }
      }
    }
    paintLayers(ctx, edit?.layers, elapsed)
    paintCaption(ctx, opts.subtitles?.[index], elapsed, span.length, { style: opts.captionStyle, span, words: edit?.spokenWords })
  }
  function paint(ctx: CanvasRenderingContext2D, time: number, get: (picture: FilmPicture) => Source | undefined) {
    const { frame, section: { index, overlay, transition } } = frameAt(time)
    if (!transition) {
      const picture = request(frame, index, overlay)
      draw(ctx, frame, picture, get(picture))
      return
    }
    const { width, height } = ctx.canvas
    if (!scratch) scratch = document.createElement('canvas').getContext('2d', { alpha: false })!
    if (scratch.canvas.width !== width) scratch.canvas.width = width
    if (scratch.canvas.height !== height) scratch.canvas.height = height
    const state = transitionState(transition, transitionProgress(transition, frame), { width, height })
    ctx.fillStyle = '#000'
    ctx.fillRect(0, 0, width, height)
    const side = (layer: LayerState, clip: number) => {
      if (layer.opacity <= 0.001) return
      const picture = request(frame, clip, -1)
      draw(scratch!, frame, picture, get(picture))
      composite(ctx, scratch!.canvas, layer)
    }
    if (state.next.z < state.old.z) {
      side(state.next, index)
      side(state.old, index - 1)
    } else {
      side(state.old, index - 1)
      side(state.next, index)
    }
    if (state.overlay && state.overlay.opacity > 0) {
      ctx.save()
      ctx.globalAlpha = Math.min(1, state.overlay.opacity)
      ctx.fillStyle = state.overlay.color
      ctx.fillRect(0, 0, width, height)
      ctx.restore()
    }
  }
  return { at, paint, sections }
}
