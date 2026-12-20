import type { BoardElement, OpElement } from '@/types/board'
import { directSpeech, parseLine, type Performance } from './speechDirection'
import { VIDEO_DURATIONS } from './modelCaps'
import { VIDEO_CAMERAS } from './opNodes'
import type { Recipe } from './recipes'
import { framings, videoRecipe, type ShotDirection, type VideoShot } from './videoRecipe'

export const MAX_SHOTS = 12
export const MAX_CAST = 3
export const ACTION_LIMIT = 1800
export const DIALOGUE_LIMIT = 300
export const DRAMA_RATIOS = ['9:16', '16:9', '1:1', '3:4']

export interface DramaShot extends ShotDirection, Performance {
  action: string
  dialogue: string
  seconds: number
  camera: string
}

export interface DramaDraft {
  title: string
  direction: string
  ratio: string
  audio: boolean
  videoModel?: string
  subtitles: boolean
  shots: DramaShot[]
}

export function emptyShot(): DramaShot {
  return { action: '', dialogue: '', seconds: 5, camera: 'auto' }
}

export function newDrama(): DramaDraft {
  return { title: '', direction: '', ratio: '9:16', audio: true, subtitles: true, shots: [emptyShot(), emptyShot()] }
}

export function readScript(script: string): DramaShot[] {
  return script.split(/\r?\n/).map(line => line.trim()).filter(Boolean).map(line => {
    const split = line.search(/[|｜]/)
    return {
      ...emptyShot(),
      action: (split < 0 ? line : line.slice(0, split)).trim(),
      dialogue: split < 0 ? '' : line.slice(split + 1).trim(),
    }
  })
}

export function dramaInstruction(premise: string, count: number, draft: DramaDraft): string {
  return [
    'Write exactly ' + count + ' shots. Use the language of the premise for both action and dialogue.',
    'Premise: ' + premise.trim(),
    draft.title.trim() && 'Title: ' + draft.title.trim(),
    draft.direction.trim() && 'Cast and direction: ' + draft.direction.trim(),
    draft.audio && 'One speaker per shot. Describe their expression and delivery in the action. Frame their face clearly. No overlapping dialogue.',
    'Framing: ' + draft.ratio + '. One shot per line: action | speaker: dialogue',
  ].filter(Boolean).join('\n')
}

export function shotTooLong(shot: DramaShot) {
  return shot.action.length > ACTION_LIMIT || shot.dialogue.length > DIALOGUE_LIMIT
}

export function isDrama(value: unknown): value is DramaDraft {
  const draft = value as DramaDraft | undefined
  return !!draft && typeof draft.title === 'string' && typeof draft.direction === 'string'
    && draft.title.length <= 80 && draft.direction.length <= 1200
    && (draft.videoModel === undefined || (typeof draft.videoModel === 'string' && draft.videoModel.length <= 180))
    && typeof draft.audio === 'boolean' && typeof draft.subtitles === 'boolean' && DRAMA_RATIOS.includes(draft.ratio)
    && Array.isArray(draft.shots) && draft.shots.length >= 2 && draft.shots.length <= MAX_SHOTS
    && draft.shots.every(s => s && typeof s.action === 'string' && typeof s.dialogue === 'string'
      && (s.delivery === undefined || (typeof s.delivery === 'string' && s.delivery.length <= 140))
      && (s.offscreen === undefined || typeof s.offscreen === 'boolean')
      && (s.framing === undefined || (typeof s.framing === 'string' && Object.hasOwn(framings, s.framing)))
      && (s.join === undefined || s.join === 'match' || s.join === 'reference')
      && !shotTooLong(s) && VIDEO_DURATIONS.includes(s.seconds) && VIDEO_CAMERAS.some(c => c.value === s.camera))
}

// Resolve the original reference slots through actual links, including after a duplicate/paste.
export function dramaCast(final: OpElement, get: (id: string) => BoardElement | undefined): string[] {
  const clip = get(final.inputs[0]?.fromOp ?? '')
  if (clip?.kind !== 'op') return []
  const frame = get(clip.inputs.find(i => i.port === 'first')?.fromOp ?? '')
  if (frame?.kind !== 'op') return []
  return frame.inputs.filter(i => i.port === 'refs' && !i.fromOp && get(i.elementId)?.kind === 'image')
    .map(i => i.elementId).slice(0, MAX_CAST)
}

type Translate = (key: string) => string

export function exampleDrama(t: Translate): DramaDraft {
  return {
    ...newDrama(),
    title: t('末班车'),
    direction: t('小林穿黄色雨衣。雨夜的空车站，蓝色霓虹，悬疑电影质感。'),
    shots: [
      { ...emptyShot(), camera: 'tracking', action: t('小林跑上站台，空荡的列车刚刚停下。') },
      { ...emptyShot(), camera: 'push_in', offscreen: true, action: t('车门打开，车厢里传来小林自己的声音。'), dialogue: t('小林的声音：别上车！') },
      { ...emptyShot(), camera: 'pull_out', action: t('小林后退，车窗里的倒影却留在原地。'), dialogue: t('小林：你是谁？') },
    ],
  }
}

// One set of render settings for short drafts and multi-scene episodes.
export function dramaClip(plan: Pick<DramaDraft, 'videoModel' | 'audio' | 'ratio'> & { dubbing?: boolean; videoResolution?: string },
  shot: DramaShot, prompt: string): VideoShot['clip'] {
  return {
    prompt, camera: shot.camera, motion: 'medium', duration: String(shot.seconds),
    generate_audio: plan.audio && !plan.dubbing, raw: true, aspect_ratio: plan.ratio,
    ...(plan.videoModel !== undefined && { model: plan.videoModel }),
    ...(plan.videoResolution && { resolution: plan.videoResolution }),
  }
}

/** Only native nodes. The script snapshot is board metadata, never part of the model payload. */
export function dramaRecipe(draft: DramaDraft, castCount: number, t: Translate): Recipe {
  if (!isDrama(draft) || draft.shots.some(s => !s.action.trim()) || !Number.isInteger(castCount)
    || castCount < 0 || castCount > MAX_CAST) throw new Error(t('请检查分镜脚本'))
  const inputs = Array.from({ length: castCount }, (_, i) => ({
    key: 'cast' + i, label: t('角色参考图') + ' ' + (i + 1), kind: 'image' as const,
  }))
  const shots: VideoShot[] = []
  const name = draft.title.trim() || t('视频短剧')
  const direction = draft.direction.trim()
  const aspect_ratio = draft.ratio
  draft.shots.forEach((shot, i) => {
    const num = String(i + 1).padStart(2, '0')
    const action = shot.action.trim()
    const dialogue = shot.dialogue.trim()
    const speech = draft.audio && directSpeech({ ...parseLine(dialogue), delivery: shot.delivery, offscreen: shot.offscreen })
    const refs = inputs.length ? inputs.map(input => 'in:' + input.key)
      : i && shot.join !== 'reference' ? ['op:frame0'] : []
    const frame = [
      'Single opening frame of a cinematic scene. No collage, subtitles or graphic overlays.',
      direction, refs.length && 'Use references for recurring character identities, outfits and style. Follow the new staging, not the reference poses.',
      action, speech && speech.frame,
    ].filter(Boolean).join('\n')
    const video = [
      'One continuous shot from the supplied first frame. Preserve faces, wardrobe, lighting and screen direction. No on-screen text.',
      direction, action,
      speech ? speech.audio : 'Silent shot, no speech.',
    ].filter(Boolean).join('\n')
    shots.push({
      title: num + ' · ' + t('镜头'), refs, join: shot.join, framing: shot.framing,
      frame: { prompt: frame, aspect_ratio },
      clip: dramaClip(draft, shot, video),
      subtitle: draft.subtitles ? dialogue : '',
    })
  })
  return videoRecipe({ id: 'canvas_drama', name, desc: t('视频短剧'), category: '视频', inputs }, shots, t, { drama: draft })
}
