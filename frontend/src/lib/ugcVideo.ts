import type { BoardElement, OpElement } from '@/types/board'
import type { Recipe } from './recipes'
import { videoRecipe, type VideoShot } from './videoRecipe'
import { readTimeline } from './videoGraph'
import { VIDEO_DURATIONS } from './modelCaps'

/** Only the editor brief goes on the final node. Image IDs always come from the live edges. */
export interface UgcDraft {
  product: string
  demo: string
  direction: string
  lines: string[]
  seconds?: number
  ratio?: string
  audio: boolean
  subtitles: boolean
  insert: boolean
  imageModel: string
  videoModel: string
  imageSize: string
  resolution: string
}

export type UgcRole = 'product' | 'pair' | 'continuity' | 'detail' | 'speech' | 'cutaway'
type Translate = (s: string) => string

export function newUgc(): UgcDraft {
  return {
    product: '', demo: '', direction: '', lines: ['', '', ''], audio: true,
    subtitles: true, insert: false, imageModel: '', videoModel: '', imageSize: '2K', resolution: '720p',
  }
}

export function isUgc(value: unknown): value is UgcDraft {
  const d = value as UgcDraft | null
  return !!d && Array.isArray(d.lines) && d.lines.length >= 2 && d.lines.length <= 12
    && (d.seconds === undefined || VIDEO_DURATIONS.includes(d.seconds))
    && (d.ratio === undefined || ['9:16', '16:9', '1:1', '3:4'].includes(d.ratio))
    && [d.product, d.demo, d.direction, ...d.lines, d.imageModel, d.videoModel, d.resolution, d.imageSize]
      .every(v => typeof v === 'string' && v.length <= 500)
    && [d.audio, d.subtitles, d.insert].every(v => typeof v === 'boolean')
}

export function completeUgc(d: UgcDraft) {
  return isUgc(d) && !!d.product.trim() && !!d.demo.trim()
    && d.lines.every(line => !!line.trim() && line.length <= 160)
    && (d.audio || d.subtitles)
}

// A pacing hint, not a hard duration constraint. Leave breathing room in each 8s shot.
export function speechSeconds(line: string) {
  const glyphs = /\p{Script=Han}|\p{Script=Hiragana}|\p{Script=Katakana}|\p{Script=Hangul}/gu
  const syllables = line.match(glyphs)?.length ?? 0
  const words = line.replace(glyphs, ' ').match(/[\p{L}\p{N}]+(?:['’\-][\p{L}\p{N}]+)*/gu)?.length ?? 0
  return Math.ceil(syllables / 4 + words / 2.3)
}

export function ugcInstruction(d: UgcDraft, locale: string) {
  return 'Target language: ' + locale + '. Output exactly ' + d.lines.length + ' short, unnumbered lines of dialogue, one per shot, with no headings or formatting. '
    + 'Each line must fit within ' + ((d.seconds ?? 8) - 1) + ' seconds. Open with an everyday problem, describe the verified action, then suggest a practical next step. No invented claims or personal experience. Use only this brief.\n'
    + JSON.stringify({ product: d.product.trim(), verifiedAction: d.demo.trim(), audienceAndDirection: d.direction.trim() })
}

export function readUgcLines(text: string, count = 3): UgcDraft['lines'] | undefined {
  const lines = text.split(/\r?\n/).map(s => s.trim().replace(/^(?:[1-9]|1[0-2])[.、)]\s*/, '')).filter(Boolean)
  if (count < 2 || count > 12 || lines.length !== count || lines.some(line => line.length > 160 || /^(\x60\x60\x60|#|[-*] )/.test(line))) return
  return lines
}

export const ugcShots = ['开场提问', '实物演示', '自然收尾', '商品特写'] as const

function framePrompt(d: UgcDraft, i: number, presenter: boolean) {
  const setup = [
    'One ' + (d.ratio || '9:16') + ' phone photo, the FIRST instant before an action. A believable everyday setting, soft side window light, natural shadows and phone exposure. No studio gloss, added lettering, captions, split panels or graphics.',
    'Product: ' + d.product.trim() + '. Image 1 alone defines the exact object. Match its shape, relative size, finish, color, markings and controls. No invented parts or extra units. Ignore any people or background in image 1.',
    d.direction.trim() && 'Continuity notes (apply visual details only): ' + d.direction.trim(),
  ]
  if (i === 3) {
    setup.push('Product-only detail on a simple real surface in the same light. No face, body, hands or reflection of a person. Frame the existing feature associated with this demo: ' + d.demo.trim())
  } else {
    setup.push(
      i > 0 ? 'Image 2 is the approved opening. Match that adult exactly, including face, hair, outfit, hand dominance, room, light direction and product scale. Use it for continuity, never to override the product in image 1.'
        : presenter ? 'Use image 2 only for the adult presenter’s identity, hair, build and clothing. Do not copy their pose, surroundings or accessories.'
          : 'One original adult presenter in a plain casual shirt in a lived-in room.',
      'Visible eyes and lips, natural skin texture, plausible contact and finger placement. Keep the product clear of the face and of the bottom caption area.',
      [
        'Medium front-camera view at eye level. The product is already visible next to the presenter. Relaxed eye contact as if answering a friend.',
        'Slightly tighter framing. Keep the speaking face visible, product close enough to see the detail. Show the starting position BEFORE the following single demo: ' + d.demo.trim(),
        'Return to the opening composition and look back to the viewer. Keep the product in the final physical state AFTER this demonstration, without repeating it: ' + d.demo.trim(),
      ][i],
    )
  }
  return setup.filter(Boolean).join('\n')
}

function clipPrompt(d: UgcDraft, i: number, line: string, followUp: boolean) {
  const motion = [
    'Look at the lens, briefly glance at the product and back. One small natural gesture. No exaggerated surprise.',
    'Perform this single physical action once, in real time, then hold the result: ' + d.demo.trim() + '. Keep lips visible. Respect gravity, grip and contact. No transformation or cuts.',
    followUp ? 'Hold the demonstrated result in view and show one more angle without repeating the action.'
      : 'Keep the product still in its demonstrated state. Look back into the lens, finish with a tiny nod and hold the final expression for half a second.',
    'One very slow push toward the visible product detail. Only the camera moves. No people, hands, voice, music or sound.',
  ][i]
  return [
    'One continuous phone take from this exact opening. Keep geometry, markings, scale, exposure and background stable. No titles, captions, transitions, filters or added logos.',
    motion,
    i < 3 && 'Keep the same adult and outfit, ordinary blinks, breath and slight handheld drift. Never obscure the mouth.',
    i < 3 && d.direction.trim() && 'Same setting and delivery throughout: ' + d.direction.trim(),
    i < 3 && (d.audio
      ? 'Quiet room tone. Same warm, conversational adult voice, natural cadence, no music or other voices. Start after a short breath, finish before the last half second. Match lips to this exact line in its original language, without extra words:\n' + line.trim()
      : 'Quiet visual demonstration. Lips at rest, no speech, no audio. The editor will add text later.'),
  ].filter(Boolean).join('\n')
}

export function ugcRecipe(d: UgcDraft, presenter: boolean, t: Translate): Recipe {
  if (!completeUgc(d)) throw new Error(t('请补全商品、演示动作和口播'))
  const inputs: Recipe['inputs'] = [{ key: 'product', label: t('商品原图'), kind: 'image' }]
  if (presenter) inputs.push({ key: 'presenter', label: t('出镜人参考图'), kind: 'image' })
  const shots: VideoShot[] = []
  const seconds = d.seconds ?? 8
  const aspect_ratio = d.ratio ?? '9:16'
  const n = d.lines.length
  for (let i = 0; i < n + Number(d.insert); i++) {
    const detail = i === n
    const role = detail ? 3 : i < 2 ? i : 2
    const title = (detail ? 'B' : String(i + 1).padStart(2, '0')) + ' · ' + t(i >= 2 && i < n - 1 ? '补充说明' : ugcShots[role])
    const refs = ['in:product']
    if (!i && presenter) refs.push('in:presenter')
    if (i && !detail) refs.push('op:frame0')
    const line = d.lines[i]?.trim() ?? ''
    const prompt = clipPrompt(d, role, line, i >= 2 && i < n - 1)
    shots.push({
      title, refs, overlay: detail,
      frameRole: i === 0 ? (presenter ? 'pair' : 'product') : detail ? 'detail' : 'continuity',
      role: detail ? 'cutaway' : 'speech',
      frame: { prompt: framePrompt(d, role, presenter), model: d.imageModel, resolution: d.imageSize, aspect_ratio },
      clip: {
        prompt,
        model: d.videoModel, camera: detail ? 'push_in' : 'handheld', motion: 'subtle',
        duration: String(seconds), generate_audio: !detail && d.audio, resolution: d.resolution, aspect_ratio,
      },
      ...(detail ? { edit: { at: seconds * 1.25, length: seconds / 2, trimIn: seconds / 4 } } : {}),
      subtitle: d.subtitles ? line : '',
    })
  }
  return videoRecipe({
    id: 'canvas_ugc', category: '视频', name: 'UGC · ' + d.product.trim(), desc: t('UGC 商品视频'),
    inputs, hint: t('先核对首帧，再生成视频。'),
  }, shots, t, { ugc: d })
}

type Lookup = (id: string) => BoardElement | undefined

/** Read the actual graph after a save, copy or take change. Never infer asset roles from selection order on reopen. */
export function ugcTimeline(final: OpElement, get: Lookup) {
  if (final.tool !== 'concat_video' || !isUgc(final.ugc)) return []
  const timeline = readTimeline(final, get)
  if (timeline.error) return []
  return [...timeline.main, ...timeline.inserts]
}
