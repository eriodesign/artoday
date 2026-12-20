import type { Episode, EpisodeShot, Reference, inspectScene } from './episode'
import http from './http'
import { VIDEO_DURATIONS } from './modelCaps'
import { parseLine } from './speechDirection'

export type VoiceMenu = {
  sync?: boolean
  available: boolean
  voices: Partial<Record<Episode['language'], string[]>>
  labels?: Record<string, string>
  cloud?: {
    gateway?: boolean
    minimax?: boolean
    elevenlabs?: boolean
    design?: boolean
    clone?: boolean
    lipsync?: boolean
    speech?: string[]
    lipsync_list?: string[]
    clone_list?: string[]
    design_list?: string[]
    dubbing_list?: string[]
  }
}
export type Cue = { speaker: string; line: string; voice: string }

export function isCloudVoice(voiceId: string | undefined) {
  return !!voiceId && (voiceId.startsWith('minimax:') || voiceId.startsWith('elevenlabs:'))
}

export function validVoiceForLanguage(voiceId: string | undefined, language: Episode['language']) {
  if (!voiceId) return false
  if (voiceId.startsWith('minimax:')) return /^minimax:(?:custom:)?[A-Za-z0-9_-]{3,80}$/.test(voiceId)
  if (voiceId.startsWith('elevenlabs:')) return /^elevenlabs:(?:custom:)?[A-Za-z0-9_-]{3,80}$/.test(voiceId)
  const prefix = language === 'zh' ? 'z' : language === 'en' ? 'a' : ''
  return !!prefix && voiceId.startsWith(prefix)
}

// Only infer a role at text import. Editing a character name never reroutes speech.
export function readDialogue(e: Episode, dialogue: string): Pick<EpisodeShot, 'speakerId' | 'dialogue'> {
  const { name, line } = parseLine(dialogue)
  const matches = name ? e.cast.filter(r => r.name.trim() === name) : e.cast
  if (!dialogue.trim() || matches.length !== 1 || (!name && !e.dubbing)) return { dialogue, speakerId: undefined }
  return { speakerId: matches[0].id, dialogue: line }
}

// Older boards store a name prefix. Never reassign a deleted speaker to a bystander.
export function resolveDialogue(e: Episode, shot: EpisodeShot, visible: Reference[] = e.cast) {
  const parsed = shot.speakerId ? { name: '', line: shot.dialogue.trim() } : parseLine(shot.dialogue)
  const matches = shot.speakerId ? e.cast.filter(r => r.id === shot.speakerId)
    : parsed.name ? e.cast.filter(r => r.name.trim() === parsed.name) : visible
  const actor = matches.length === 1 ? matches[0] : undefined
  const absent = actor ? !visible.some(r => r.id === actor.id) : !!shot.speakerId || (!visible.length && !!shot.castIds)
  return { actor, line: parsed.line, name: actor?.name.trim() || parsed.name, offscreen: !!shot.offscreen || absent }
}

export function dialogueText(e: Episode, shot: EpisodeShot) {
  const actor = shot.speakerId && e.cast.find(r => r.id === shot.speakerId)
  return actor && shot.dialogue.trim() ? actor.name.trim() + (e.language === 'zh' ? '：' : ': ') + shot.dialogue : shot.dialogue
}

export function toggleDubbing(e: Episode, dubbing: boolean): Partial<Episode> {
  return {
    dubbing,
    scenes: e.scenes.map(scene => ({
      ...scene, shots: scene.shots.map(shot => shot.speakerId ? shot
        : { ...shot, ...readDialogue({ ...e, dubbing }, shot.dialogue) }),
    })),
  }
}

export function distinctCast(e: Episode) {
  if (!e.dubbing) return true
  const unique = (key: (r: Reference) => string | undefined) => new Set(e.cast.map(key)).size === e.cast.length
  return e.cast.length > 0 && unique(r => r.id) && unique(r => r.name.trim()) && unique(r => r.voiceId)
    && e.cast.every(r => r.name.trim() && !/[:：]/.test(r.name) && validVoiceForLanguage(r.voiceId, e.language))
}

export function shotCue(e: Episode, shot: EpisodeShot): Cue | undefined {
  if (!e.dubbing || !shot.dialogue.trim()) return
  const actor = e.cast.find(r => r.id === shot.speakerId)
  const line = shot.dialogue.trim()
  if (!actor?.voiceId || !/[\p{L}\p{N}]/u.test(line) || e.cast.some(r =>
    r.name.trim() && line.match(/^([^:：]+)[:：]/u)?.[1].trim() === r.name.trim())) return
  return { speaker: actor.id, line, voice: actor.voiceId }
}

export const audioAnchorKey = (url: string) => 'audio:' + url

// Bind to the reviewed media or uploaded persona audio, never to a mutable shot number.
// Resolve positions only at export, so moving scenes cannot change the sound of a character.
export function dialogueFinish(e: Episode, rows: ReturnType<typeof inspectScene>['rows']) {
  const sync = e.audio && !e.dubbing ? e.sync : undefined
  const lines = rows.flatMap(({ speaker, video, take, approved }, i) => speaker
    ? [{ ...speaker, take, index: i + 1, seconds: rows[i].shot.seconds, url: approved ? video?.url : undefined }] : [])
  const roles = e.cast.flatMap(actor => {
    const choices: Array<{ take: string; index: number; seconds: number; line: string; url: string; audioOnly?: boolean }> =
      lines.filter(l => l.actor?.id === actor.id && l.url)
        .map(({ take, index, seconds, line, url }) => ({ take, index, seconds, line, url: url!.split(/[?#]/)[0] }))
    if (!choices.length) return []
    if (actor.sample && !choices.some(c => c.take === actor.sample?.take)) choices.unshift({ ...actor.sample, index: 0 })
    if (actor.voiceSample) {
      choices.unshift({ take: audioAnchorKey(actor.voiceSample.url), index: -1, seconds: 0, line: actor.voiceSample.name, url: actor.voiceSample.url, audioOnly: true })
    }
    const anchor = choices.find(c => c.take === sync?.anchors[actor.id])
    return [{ actor, choices, anchor }]
  })
  const defaults = Object.fromEntries(roles.map(({ actor, choices }) => [actor.id, choices[0].take]))
  // Bind once per speaking role. Extra inputs are voice-only and never join the film.
  const samples = roles.flatMap(r => r.anchor?.index === 0 ? [r.anchor] : [])
  const audioSamples: Record<string, string> = {}
  const jobs: Record<number, { role: string; reference: number; face: string }> = {}
  let error = ''
  if (sync) {
    for (const line of lines) {
      const role = line.actor?.id
      if (!role || !line.line) {
        error = '请在剧本中为每段对白指定说话人'
        break
      }
      const sample = roles.find(r => r.actor.id === role)?.anchor
      if (!sample || roles.some(r => r.actor.id !== role && r.anchor?.url === sample.url)) {
        error = '请为每位说话角色选择独立的已审核样音'
        break
      }
      if (sample.audioOnly) {
        audioSamples[role] = sample.url
        jobs[line.index - 1] = { role, reference: 0, face: line.offscreen ? 'off' : sync.faces[line.take] || 'auto' }
      } else {
        const reference = sample.index || rows.length + samples.indexOf(sample) + 1
        jobs[line.index - 1] = { role, reference, face: line.offscreen ? 'off' : sync.faces[line.take] || 'auto' }
      }
    }
  }
  const readings: Record<number, string> = {}
  const guides: Record<string, string> | undefined = sync?.mix?.clean && sync.guides && lines.length ? {} : undefined
  if (guides && sync) {
    const used = new Set<string>()
    for (const { actor } of roles) {
      const voice = sync.guides?.[actor.id]
      if (!voice || used.has(voice) || !validVoiceForLanguage(voice, e.language)) {
        error ||= '请为每个角色选择不同的发音人'
        break
      }
      used.add(voice)
      guides[actor.id] = voice
    }
    for (const l of lines) {
      const reading = sync.readings?.[l.take]
      readings[l.index - 1] = reading?.line === l.line && reading.text.trim() ? reading.text.trim() : l.line
    }
  }
  return { sync, roles, lines, jobs, samples, audioSamples, defaults, guides, readings, error }
}

/**
 * Parse the exact duration (seconds) from a WAV base64 data URL by inspecting
 * the RIFF/WAVE `fmt ` byteRate and `data` chunk size directly.
 */
export function wavDurationFromDataUrl(src: string): number {
  const match = /^data:audio\/(?:x-)?wav;base64,([A-Za-z0-9+/=\s]+)$/i.exec(src.trim())
  if (!match) return 0
  try {
    const raw = atob(match[1].replace(/\s+/g, ''))
    if (raw.length < 44 || raw.slice(0, 4) !== 'RIFF' || raw.slice(8, 12) !== 'WAVE') return 0
    const bytes = Uint8Array.from(raw, c => c.charCodeAt(0))
    const view = new DataView(bytes.buffer)
    let offset = 12
    let byteRate = 0
    let dataSize = 0
    while (offset + 8 <= bytes.length) {
      const id = raw.slice(offset, offset + 4)
      const size = view.getUint32(offset + 4, true)
      if (id === 'fmt ' && size >= 12 && offset + 8 + 12 <= bytes.length) {
        byteRate = view.getUint32(offset + 8 + 8, true)
      } else if (id === 'data') {
        dataSize = Math.min(size, bytes.length - (offset + 8))
      }
      offset += 8 + size + (size % 2)
    }
    return byteRate > 0 && dataSize > 0 ? dataSize / byteRate : 0
  } catch {
    return 0
  }
}

/** Snap a measured dialogue duration to the smallest supported clip duration with natural headroom. */
export function recommendedShotSeconds(speechSeconds: number, margin = 0.6): number {
  const needed = Math.max(0, speechSeconds) + margin
  return VIDEO_DURATIONS.find(d => d >= needed) ?? VIDEO_DURATIONS[VIDEO_DURATIONS.length - 1]
}

export type ShotDialogueMeasurement = {
  speechSeconds: number
  recommendedSeconds: number
  naturalFit: boolean
  fitsCurrent: boolean
  fitsMax: boolean
  delta: number
  src: string
}

type VoicePreviewFn = (payload: {
  language: Episode['language']
  voice: string
  line: string
  seconds: number
  delivery?: string
  speech_model?: string
}) => Promise<{ src: string }>

const defaultPreview: VoicePreviewFn = payload =>
  http.post<never, { src: string }>('/episode-voices/preview', payload, { working: false, timeout: 60_000 })

/**
 * Audio-first pacing probe: render the shot's dialogue at natural 1.0x speed
 * (using the 15s ceiling so backend atempo stays 1.0) and subtract the 0.3s
 * preview pre-roll to get exact speech duration and recommended clip seconds.
 */
export async function measureShotDialogue(
  e: Episode,
  shot: EpisodeShot,
  preview: VoicePreviewFn = defaultPreview,
): Promise<ShotDialogueMeasurement | null> {
  const cue = shotCue(e, shot)
  if (!cue) return null
  const cloudVoice = isCloudVoice(cue.voice)
  const { src } = await preview({
    language: e.language,
    voice: cue.voice,
    line: cue.line,
    seconds: 15,
    ...(cloudVoice && shot.delivery?.trim() ? { delivery: shot.delivery.trim() } : {}),
    ...(e.speechModel ? { speech_model: e.speechModel } : {}),
  })
  const rawSeconds = wavDurationFromDataUrl(src)
  const speechSeconds = rawSeconds > 0 ? Math.max(0.1, Number((rawSeconds - 0.3).toFixed(2))) : 0
  const recommendedSeconds = recommendedShotSeconds(speechSeconds)
  const naturalFit = speechSeconds <= shot.seconds - 0.5
  const fitsCurrent = speechSeconds <= (shot.seconds - 0.5) * 1.2
  const fitsMax = speechSeconds <= (15 - 0.5) * 1.2
  const delta = Number((speechSeconds - (shot.seconds - 0.5)).toFixed(2))
  return { speechSeconds, recommendedSeconds, naturalFit, fitsCurrent, fitsMax, delta, src }
}
