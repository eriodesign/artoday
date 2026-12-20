import { nanoid } from 'nanoid'
import { createFlowRun, getFlowRun } from '@/api/flows'
import { listTalents, VIEW_META } from '@/api/talents'
import {
  analyzeVideo, buildEpisodeFromAnalysis, getMotionRules, getMotionTemplate,
  listMotionTemplates, measureVideoCurve,
} from '@/api/videoAnalysis'
import { useBoardStore } from '@/stores/board'
import { findFilm, openFilm, writePlan } from '@/stores/filmDesk'
import { currentLocale } from '@/stores/locale'
import { useStudioStore } from '@/stores/studio'
import type { BoardElement, FilmElement, ImageElement } from '@/types/board'
import type { Locale } from '@/i18n'
import { placeRow, sizeForNatural, sizeForRatio } from './boardLayout'
import { DRAMA_RATIOS, MAX_SHOTS, emptyShot, readScript, shotTooLong } from './drama'
import {
  CHARACTER_VIEWS, MAX_CAST, MAX_SCENES, MAX_TAKES, autoCrossfadeMusicCues, continuityChecks,
  duration, episodeExport, filmAsset, importEpisodeScript, inspectScene, isEpisode, keyframeAudit,
  languages, masterSignature, newEpisode, newReference, newScene, pad, sceneConsistencyAudit,
  timecode, type AudioCue, type Blocking, type CharacterView, type Episode, type EpisodeShot,
  type ProgramMix, type Reference, type Scene,
} from './episode'
import {
  dialogueFinish, distinctCast, measureShotDialogue, readDialogue, shotCue, toggleDubbing,
  type VoiceMenu,
} from './episodeVoices'
import { episodeFcpxml } from './filmExport'
import { dialogueBook, episodeReport, nextEpisode, sheetPrompt, type Collection } from './filmProduction'
import { runQaSetNode, runTextNode } from './filmWriter'
import { nodeDefaults } from './creationDefaults'
import http from './http'
import { effectiveLocked, frameOwnerMap } from './layers'
import { captureVideoFrame, normalizeMediaUrl, uploadFile } from './media'
import { VIDEO_DURATIONS } from './modelCaps'
import { OP_BY_TOOL, VIDEO_CAMERAS, pickedOutput } from './opNodes'
import { studioActions } from './studioActions'
import { framings } from './videoRecipe'

type Args = Record<string, unknown>
type CueBus = 'musicCues' | 'ambienceCues' | 'sfxCues'

const identity = (s: string) => s
const round1 = (n: number) => Math.max(0, Math.round(n * 10) / 10)
const stripQuery = (url: string) => url.split(/[?#]/)[0]
const safePublicUrl = (url?: string) => {
  if (!url) return undefined
  const clean = stripQuery(url)
  return filmAsset(clean) ? clean : undefined
}

function asStr(v: unknown, limit: number, label: string) {
  if (typeof v !== 'string' || v.length > limit) throw new Error(`${label} 格式或长度无效`)
  return v
}

function asIndex(v: unknown, max: number, label: string) {
  const n = Number(v)
  if (!Number.isInteger(n) || n < 0 || n >= max) throw new Error(`${label} 超出范围 (0..${Math.max(0, max - 1)})`)
  return n
}

function getPlans(film: FilmElement): Episode[] {
  return [film.plan, ...(film.chapters ?? [])]
}

function resolveFilm(args: Args): { film: FilmElement; plans: Episode[]; episodeIndex: number; plan: Episode } {
  const b = useBoardStore.getState()
  const films = b.elements.filter((el): el is FilmElement => el.kind === 'film')
  const film = typeof args.filmId === 'string' && args.filmId
    ? films.find(f => f.id === args.filmId)
    : findFilm(b) || films.find(f => b.selectedIds.includes(f.id)) || films[0]
  if (!film) throw new Error('当前画布没有影视项目，请先调用 film_open 创建。')
  const plans = getPlans(film)
  const episodeIndex = args.episodeIndex === undefined ? 0 : asIndex(args.episodeIndex, plans.length, 'episodeIndex')
  return { film, plans, episodeIndex, plan: plans[episodeIndex] }
}

function assertUnlockedFilm(film: FilmElement) {
  const b = useBoardStore.getState()
  if (effectiveLocked(film, frameOwnerMap(b.elements))) throw new Error('该影视节点已被锁定，请先解锁后再编辑。')
}

function commitPlan(film: FilmElement, before: Episode, next: Episode, sync = false) {
  assertUnlockedFilm(film)
  if (!isEpisode(next)) throw new Error('影视方案校验未通过，请检查字段范围、时长、语言或参考资产。')
  writePlan(film.id, before, next, sync)
}

function findRefByIdOrName(list: Reference[], key: string): Reference | undefined {
  return list.find(r => r.id === key) || list.find(r => r.name.trim() && r.name.trim() === key.trim())
}

function resolveCharacterId(plan: Episode, raw: unknown): string | undefined {
  if (typeof raw !== 'string' || !raw.trim()) return undefined
  const hit = findRefByIdOrName(plan.cast, raw)
  if (!hit) throw new Error(`未找到角色：${raw}`)
  return hit.id
}

function resolveSetId(plan: Episode, raw: unknown): string {
  if (typeof raw !== 'string' || !raw.trim()) return plan.sets[0].id
  const hit = findRefByIdOrName(plan.sets, raw)
  if (!hit) throw new Error(`未找到场景：${raw}`)
  return hit.id
}

function sanitizeImageId(raw: unknown): string {
  if (raw === '' || raw === null) return ''
  const id = asStr(raw, 128, '图片图层 ID')
  const el = useBoardStore.getState().get(id)
  if (el?.kind !== 'image') throw new Error(`画布上不存在图片图层：${id}`)
  return id
}

function normalizeShotPatch(plan: Episode, base: EpisodeShot, patch: Record<string, unknown>): EpisodeShot {
  const next: EpisodeShot = { ...base }
  if (patch.action !== undefined) next.action = asStr(patch.action, 1800, 'action')
  if (patch.dialogue !== undefined) {
    const line = asStr(patch.dialogue, 300, 'dialogue')
    if (patch.speakerId === undefined && patch.speaker === undefined) {
      const parsed = readDialogue(plan, line)
      next.dialogue = parsed.dialogue
      if (parsed.speakerId) next.speakerId = parsed.speakerId
      else if (!line.trim()) next.speakerId = undefined
    } else {
      next.dialogue = line
    }
  }
  if (patch.speakerId !== undefined || patch.speaker !== undefined) {
    const rawSpeaker = patch.speakerId !== undefined ? patch.speakerId : patch.speaker
    if (rawSpeaker === '' || rawSpeaker === null) next.speakerId = undefined
    else next.speakerId = resolveCharacterId(plan, rawSpeaker)
  }
  if (patch.seconds !== undefined) {
    const sec = Number(patch.seconds)
    if (!VIDEO_DURATIONS.includes(sec)) throw new Error(`镜头秒数必须为 ${VIDEO_DURATIONS.join('/')} 之一`)
    next.seconds = sec
  }
  if (patch.camera !== undefined) {
    const cam = asStr(patch.camera, 64, 'camera')
    if (!VIDEO_CAMERAS.some(c => c.value === cam)) throw new Error(`不支持的运镜：${cam}`)
    next.camera = cam
  }
  if (patch.framing !== undefined) {
    if (patch.framing === '' || patch.framing === null) next.framing = undefined
    else {
      const fr = asStr(patch.framing, 32, 'framing')
      if (!Object.hasOwn(framings, fr)) throw new Error(`不支持的景别：${fr}`)
      next.framing = fr as EpisodeShot['framing']
    }
  }
  if (patch.join !== undefined) {
    if (patch.join === '' || patch.join === null) next.join = undefined
    else if (patch.join === 'match' || patch.join === 'reference') next.join = patch.join
    else throw new Error('join 仅支持 match 或 reference')
  }
  if (patch.offscreen !== undefined) next.offscreen = !!patch.offscreen
  if (patch.delivery !== undefined) {
    next.delivery = patch.delivery === null || patch.delivery === '' ? undefined : asStr(patch.delivery, 140, 'delivery')
  }
  if (patch.castIds !== undefined) {
    if (patch.castIds === null) {
      next.castIds = undefined
    } else if (Array.isArray(patch.castIds)) {
      next.castIds = [...new Set(patch.castIds.map(v => resolveCharacterId(plan, v)!).filter(Boolean))]
    } else {
      throw new Error('castIds 必须是数组或 null')
    }
  }
  if (patch.actionSeconds !== undefined) {
    next.actionSeconds = patch.actionSeconds === null ? undefined : Number(patch.actionSeconds)
  }
  if (patch.pauseSeconds !== undefined) {
    next.pauseSeconds = patch.pauseSeconds === null ? undefined : Number(patch.pauseSeconds)
  }
  if (patch.handoffFrame !== undefined) {
    next.handoffFrame = patch.handoffFrame === null || patch.handoffFrame === '' ? undefined : sanitizeImageId(patch.handoffFrame)
  }
  if (patch.face !== undefined) {
    if (patch.face === null || patch.face === '') next.face = undefined
    else if (['auto', 'left', 'right', 'off'].includes(String(patch.face))) next.face = patch.face as EpisodeShot['face']
    else throw new Error('face 仅支持 auto、left、right 或 off')
  }
  return next
}

function applySetupPatch(plan: Episode, args: Args): Episode {
  let next: Episode = { ...plan }
  if (args.title !== undefined) next.title = asStr(args.title, 80, 'title')
  if (args.episodeName !== undefined) next.episodeName = args.episodeName === null ? undefined : asStr(args.episodeName, 80, 'episodeName')
  if (args.premise !== undefined) next.premise = asStr(args.premise, 2400, 'premise')
  if (args.hook !== undefined) next.hook = args.hook === null ? undefined : asStr(args.hook, 300, 'hook')
  if (args.ending !== undefined) next.ending = args.ending === null ? undefined : asStr(args.ending, 300, 'ending')
  if (args.style !== undefined) next.style = asStr(args.style, 450, 'style')
  if (args.language !== undefined) {
    const lang = asStr(args.language, 16, 'language')
    if (!Object.hasOwn(languages, lang)) throw new Error(`不支持的语言：${lang}`)
    next.language = lang as Locale
  }
  if (args.ratio !== undefined) {
    const ratio = asStr(args.ratio, 16, 'ratio')
    if (!DRAMA_RATIOS.includes(ratio)) throw new Error(`不支持的画幅比例：${ratio}`)
    next.ratio = ratio
  }
  if (args.subtitles !== undefined) next.subtitles = !!args.subtitles
  if (args.audio !== undefined) next.audio = !!args.audio
  if (args.videoModel !== undefined) next.videoModel = args.videoModel ? asStr(args.videoModel, 180, 'videoModel') : undefined
  if (args.videoResolution !== undefined) {
    if (args.videoResolution === null || args.videoResolution === '') next.videoResolution = undefined
    else if (args.videoResolution === '480p' || args.videoResolution === '720p' || args.videoResolution === '1080p') next.videoResolution = args.videoResolution
    else throw new Error('videoResolution 仅支持 480p、720p 或 1080p')
  }
  if (args.speechModel !== undefined) next.speechModel = args.speechModel ? asStr(args.speechModel, 180, 'speechModel') : undefined
  if (args.lipsyncModel !== undefined) next.lipsyncModel = args.lipsyncModel ? asStr(args.lipsyncModel, 180, 'lipsyncModel') : undefined
  if (args.dubbingLipsync !== undefined) next.dubbingLipsync = !!args.dubbingLipsync
  if (args.targetSeconds !== undefined) next.targetSeconds = args.targetSeconds === null ? undefined : Number(args.targetSeconds)
  if (args.charsPerSecond !== undefined) next.charsPerSecond = args.charsPerSecond === null ? undefined : Number(args.charsPerSecond)
  if (args.dubbing !== undefined) {
    next = { ...next, ...toggleDubbing(next, !!args.dubbing) }
  }
  return next
}

function summarizeRef(r: Reference, kind: Collection) {
  return {
    id: r.id,
    name: r.name,
    detail: r.detail,
    anchors: r.anchors,
    image: r.image || undefined,
    ...(kind === 'cast' ? {
      identity: r.identity,
      motive: r.motive,
      arc: r.arc,
      voice: r.voice || undefined,
      voiceId: r.voiceId,
      voiceSample: r.voiceSample ? { name: r.voiceSample.name, url: safePublicUrl(r.voiceSample.url) } : undefined,
      portrait: r.portrait || undefined,
      fullBody: r.fullBody || undefined,
      talentId: r.talentId,
      views: r.views,
    } : {
      intent: r.intent,
      variant: r.variant,
      scale: r.scale,
    }),
    sheetOp: r.sheetOp,
  }
}

function sceneTimeline(plan: Episode) {
  const b = useBoardStore.getState()
  const states = plan.scenes.map((_, i) => inspectScene(plan, i, b.get, identity))
  const starts: number[] = []
  states.forEach((s, i) => starts.push(i ? starts[i - 1] + states[i - 1].seconds : 0))
  const totalSeconds = states.reduce((sum, s) => sum + s.seconds, 0)
  return { states, starts, totalSeconds }
}

function handleOpen(args: Args) {
  const b = useBoardStore.getState()
  const films = b.elements.filter((el): el is FilmElement => el.kind === 'film')
  if (args.newEpisode) {
    const { film, plans } = resolveFilm(args)
    assertUnlockedFilm(film)
    const fromIdx = args.fromEpisodeIndex === undefined ? plans.length - 1 : asIndex(args.fromEpisodeIndex, plans.length, 'fromEpisodeIndex')
    let created = nextEpisode(plans[fromIdx], b.get)
    created = applySetupPatch(created, args)
    if (!isEpisode(created)) throw new Error('新分集参数校验失败')
    b.updateElement(film.id, { chapters: [...plans.slice(1), created] }, { history: true })
    b.saveSoon()
    openFilm(undefined, film.id)
    return { filmId: film.id, episodeIndex: plans.length, episodes: plans.length + 1, createdEpisode: true }
  }
  const existing = typeof args.filmId === 'string' && args.filmId
    ? films.find(f => f.id === args.filmId)
    : findFilm(b) || films.find(f => b.selectedIds.includes(f.id)) || films[0]
  if (args.create || !existing) {
    const lang = typeof args.language === 'string' && Object.hasOwn(languages, args.language)
      ? args.language as Locale : currentLocale()
    let plan = newEpisode(lang)
    const scenesCount = args.scenesCount === undefined ? 4 : Number(args.scenesCount)
    const shotsPerScene = args.shotsPerScene === undefined ? 4 : Number(args.shotsPerScene)
    if (!Number.isInteger(scenesCount) || scenesCount < 1 || scenesCount > MAX_SCENES) throw new Error(`scenesCount 应为 1..${MAX_SCENES}`)
    if (!Number.isInteger(shotsPerScene) || shotsPerScene < 2 || shotsPerScene > MAX_SHOTS) throw new Error(`shotsPerScene 应为 2..${MAX_SHOTS}`)
    const setId = plan.sets[0].id
    plan.scenes = Array.from({ length: scenesCount }, () => ({
      ...newScene(setId),
      shots: Array.from({ length: shotsPerScene }, () => ({ ...emptyShot(), seconds: 5 })),
    }))
    plan = applySetupPatch(plan, args)
    if (!isEpisode(plan)) throw new Error('新建影视项目参数校验失败')
    openFilm(plan)
    const opened = findFilm(useBoardStore.getState())
    if (!opened) throw new Error('无法打开新建的影视工作台')
    return {
      filmId: opened.id,
      created: true,
      episodeIndex: 0,
      episodes: 1,
      scenes: plan.scenes.length,
      shots: plan.scenes.reduce((n, s) => n + s.shots.length, 0),
    }
  }
  openFilm(undefined, existing.id)
  return {
    filmId: existing.id,
    created: false,
    episodeIndex: 0,
    episodes: getPlans(existing).length,
    title: existing.plan.title,
  }
}

async function handleInspect(args: Args) {
  const view = typeof args.view === 'string' ? args.view : 'summary'
  if (view === 'skills') {
    const { useSkillsStore } = await import('@/stores/skills')
    const store = useSkillsStore.getState()
    if (!store.items.length) await store.load(true, true)
    const filmSkills = useSkillsStore.getState().items.filter(s => s.category === 'film' && s.enabled)
    const slug = typeof args.slug === 'string' ? args.slug.trim() : ''
    if (slug) {
      const found = filmSkills.find(s => s.slug === slug)
      if (!found) throw new Error(`未找到系统影视 Skill：${slug}`)
      return {
        slug: found.slug,
        name: found.name,
        description: found.description,
        triggers: found.triggers,
        instructions: found.instructions,
      }
    }
    return {
      total: filmSkills.length,
      skills: filmSkills.map(s => ({ slug: s.slug, name: s.name, description: s.description, triggers: s.triggers })),
    }
  }
  const { film, plans, episodeIndex, plan } = resolveFilm(args)
  const { states, starts, totalSeconds } = sceneTimeline(plan)
  const report = episodeReport(plan)
  if (view === 'fcpxml') {
    const filename = (plan.title.trim() || 'film') + (plan.episodeName ? '-' + plan.episodeName.trim() : '') + '.fcpxml'
    return { filmId: film.id, episodeIndex, filename, xml: episodeFcpxml(plan, states) }
  }
  if (view === 'dialogue_book') {
    return {
      filmId: film.id,
      episodeIndex,
      scheduled: report.scheduled,
      target: report.target,
      estimated: Number(report.estimated.toFixed(2)),
      onBudget: report.onBudget,
      flagged: report.flagged.map(r => ({ shot: r.number, name: r.name, line: r.line, estimated: Number(r.total.toFixed(2)), planned: r.shot.seconds })),
      roles: dialogueBook(plan),
    }
  }
  if (view === 'scene') {
    const si = args.sceneIndex === undefined ? 0 : asIndex(args.sceneIndex, plan.scenes.length, 'sceneIndex')
    const scene = plan.scenes[si]
    const st = states[si]
    const checks = continuityChecks(plan, scene)
    const set = plan.sets.find(r => r.id === scene.location)
    return {
      filmId: film.id,
      episodeIndex,
      sceneIndex: si,
      id: scene.id,
      beat: scene.beat,
      location: scene.location,
      locationName: set?.name || '',
      lighting: scene.lighting,
      notes: scene.notes,
      excluded: scene.excluded,
      props: scene.props,
      blocking: scene.blocking,
      start: starts[si],
      seconds: st.seconds,
      synced: st.synced,
      reusable: st.reusable,
      complete: st.complete,
      approved: st.approved,
      busy: st.busy,
      missing: st.missing,
      nodes: scene.nodes,
      shots: st.rows.map((r, j) => ({
        shotIndex: j,
        action: r.shot.action,
        dialogue: r.shot.dialogue,
        speakerId: r.shot.speakerId,
        speakerName: r.shot.speakerId ? plan.cast.find(c => c.id === r.shot.speakerId)?.name : undefined,
        offscreen: !!r.shot.offscreen,
        delivery: r.shot.delivery,
        seconds: r.shot.seconds,
        camera: r.shot.camera,
        framing: r.shot.framing,
        join: r.shot.join,
        castIds: r.shot.castIds,
        handoffFrame: r.shot.handoffFrame,
        frameOpId: r.frame?.id,
        frameStatus: r.frame?.status,
        frameReady: !!r.ready,
        imageId: r.image?.id,
        clipOpId: r.clip?.id,
        clipStatus: r.clip?.status,
        clipDone: !!r.done,
        videoId: r.video?.id,
        videoDuration: r.video?.duration,
        replacement: r.replacement || undefined,
        voiceReady: r.voiceReady,
        approved: r.approved,
        warnings: Object.entries(checks[j]).filter(([, v]) => v).map(([k]) => k),
      })),
    }
  }
  const setup = {
    title: plan.title,
    episodeName: plan.episodeName,
    premise: plan.premise,
    hook: plan.hook,
    ending: plan.ending,
    style: plan.style,
    language: plan.language,
    ratio: plan.ratio,
    audio: plan.audio,
    subtitles: plan.subtitles,
    dubbing: !!plan.dubbing,
    dubbingLipsync: !!plan.dubbingLipsync,
    videoModel: plan.videoModel,
    videoResolution: plan.videoResolution,
    speechModel: plan.speechModel,
    lipsyncModel: plan.lipsyncModel,
    targetSeconds: plan.targetSeconds,
    charsPerSecond: plan.charsPerSecond,
  }
  const sceneList = plan.scenes.map((s, i) => {
    const st = states[i]
    const checks = continuityChecks(plan, s)
    const set = plan.sets.find(r => r.id === s.location)
    return {
      sceneIndex: i,
      id: s.id,
      beat: s.beat,
      location: s.location,
      locationName: set?.name || '',
      lighting: s.lighting,
      notes: s.notes,
      start: starts[i],
      seconds: st.seconds,
      shotsCount: s.shots.length,
      synced: st.synced,
      complete: st.complete,
      approved: st.approved,
      busy: st.busy,
      missing: st.missing,
      readyFrames: st.rows.filter(r => r.ready).length,
      doneClips: st.rows.filter(r => r.done).length,
      approvedShots: st.rows.filter(r => r.approved).length,
      warningsCount: checks.filter(c => Object.values(c).some(Boolean)).length,
      ...(view === 'full' ? {
        excluded: s.excluded,
        props: s.props,
        blocking: s.blocking,
        shots: s.shots,
      } : {}),
    }
  })
  return {
    filmId: film.id,
    episodeIndex,
    episodes: plans.length,
    totalSeconds,
    timecode: timecode(totalSeconds),
    setup,
    distinctCast: distinctCast(plan),
    cast: plan.cast.map(r => summarizeRef(r, 'cast')),
    sets: plan.sets.map(r => summarizeRef(r, 'sets')),
    props: (plan.props ?? []).map(r => summarizeRef(r, 'props')),
    scenes: sceneList,
    report: {
      scheduled: report.scheduled,
      target: report.target,
      speech: Number(report.speech.toFixed(2)),
      action: Number(report.action.toFixed(2)),
      estimated: Number(report.estimated.toFixed(2)),
      onBudget: report.onBudget,
      hookFound: report.hookFound,
      flaggedCount: report.flagged.length,
    },
    mix: plan.mix ? {
      loudnorm: !!plan.mix.loudnorm,
      smoothDuck: plan.mix.smoothDuck !== false,
      musicCues: (plan.mix.musicCues ?? []).map(c => ({ ...c, url: safePublicUrl(c.url) })),
      ambienceCues: (plan.mix.ambienceCues ?? []).map(c => ({ ...c, url: safePublicUrl(c.url) })),
      sfxCues: (plan.mix.sfxCues ?? []).map(c => ({ ...c, url: safePublicUrl(c.url) })),
    } : undefined,
    sync: plan.sync ? {
      enabled: true,
      clean: !!plan.sync.mix?.clean,
      anchors: plan.sync.anchors,
      faces: plan.sync.faces,
      guides: plan.sync.guides,
    } : undefined,
    master: plan.master,
  }
}

async function handleBible(args: Args, check: () => void, onRun?: (finished: Promise<boolean>) => void) {
  const { film, plan } = resolveFilm(args)
  const kind = args.kind as Collection
  if (!['cast', 'sets', 'props'].includes(kind)) throw new Error('kind 仅支持 cast、sets 或 props')
  const action = String(args.action || 'upsert')
  const items = [...(plan[kind] ?? [])]
  const limit = { cast: MAX_CAST, sets: MAX_SCENES, props: 12 }[kind]

  if (action === 'upsert') {
    const existing = typeof args.id === 'string' && args.id
      ? items.find(r => r.id === args.id)
      : (typeof args.name === 'string' && args.name.trim() && items.find(r => r.name.trim() === args.name!.toString().trim())) || undefined
    if (!existing && items.length >= limit) throw new Error(`${kind} 数量已达上限 (${limit})`)
    const r: Reference = existing ? { ...existing } : newReference()
    if (args.name !== undefined) r.name = asStr(args.name, 50, 'name')
    if (args.detail !== undefined) r.detail = asStr(args.detail, 240, 'detail')
    if (args.anchors !== undefined) r.anchors = args.anchors === null ? undefined : asStr(args.anchors, 240, 'anchors')
    if (args.voice !== undefined) r.voice = asStr(args.voice, 140, 'voice')
    if (args.voiceId !== undefined) r.voiceId = args.voiceId === null || args.voiceId === '' ? undefined : asStr(args.voiceId, 100, 'voiceId')
    if (args.voiceSample !== undefined) {
      if (args.voiceSample === null) {
        r.voiceSample = undefined
      } else {
        const vs = args.voiceSample as Record<string, unknown>
        const url = stripQuery(asStr(vs?.url, 1024, 'voiceSample.url'))
        if (!filmAsset(url)) throw new Error('voiceSample.url 必须是本平台已上传的公有音频路径')
        r.voiceSample = { url, name: asStr(vs?.name ?? 'voice.wav', 120, 'voiceSample.name') }
      }
    }
    if (args.identity !== undefined) r.identity = args.identity === null ? undefined : asStr(args.identity, 240, 'identity')
    if (args.motive !== undefined) r.motive = args.motive === null ? undefined : asStr(args.motive, 240, 'motive')
    if (args.arc !== undefined) r.arc = args.arc === null ? undefined : asStr(args.arc, 240, 'arc')
    if (args.intent !== undefined) r.intent = args.intent === null ? undefined : asStr(args.intent, 240, 'intent')
    if (args.variant !== undefined) r.variant = args.variant === null ? undefined : asStr(args.variant, 240, 'variant')
    if (args.scale !== undefined) r.scale = args.scale === null ? undefined : asStr(args.scale, 240, 'scale')
    if (args.imagePrompt !== undefined) r.imagePrompt = args.imagePrompt === null || args.imagePrompt === '' ? undefined : asStr(args.imagePrompt, 3000, 'imagePrompt')
    if (args.image !== undefined) {
      r.image = sanitizeImageId(args.image)
      r.sheetOp = undefined
    }
    if (args.portrait !== undefined) r.portrait = sanitizeImageId(args.portrait) || undefined
    if (args.fullBody !== undefined) r.fullBody = sanitizeImageId(args.fullBody) || undefined
    const nextList = existing ? items.map(v => v.id === existing.id ? r : v) : [...items, r]
    const nextPlan: Episode = { ...plan, [kind]: nextList }
    commitPlan(film, plan, nextPlan)
    return { kind, id: r.id, created: !existing, item: summarizeRef(r, kind) }
  }

  const target = typeof args.id === 'string' ? findRefByIdOrName(items, args.id)
    : typeof args.name === 'string' ? findRefByIdOrName(items, args.name) : undefined
  if (!target) throw new Error(`未找到目标 ${kind} 条目，请传入 id 或 name`)

  if (action === 'delete') {
    if (kind === 'sets' && items.length <= 1) throw new Error('至少保留一个场景')
    const used = plan.scenes.some(s =>
      kind === 'sets' ? s.location === target.id
        : kind === 'cast' ? s.shots.some(shot => shot.speakerId === target.id || shot.castIds?.includes(target.id))
          : Object.hasOwn(s.props ?? {}, target.id))
    if (used) throw new Error('该条目正在被场次或镜头引用，无法删除')
    const nextPlan: Episode = { ...plan, [kind]: items.filter(v => v.id !== target.id) }
    commitPlan(film, plan, nextPlan)
    return { deleted: target.id, kind }
  }

  if (action === 'bind_talent') {
    if (kind !== 'cast') throw new Error('仅角色支持绑定演员库多视角')
    const talentId = typeof args.talentId === 'string' ? args.talentId : ''
    if (!talentId) {
      const nextList = items.map(v => v.id === target.id ? { ...v, talentId: undefined, views: undefined } : v)
      commitPlan(film, plan, { ...plan, cast: nextList })
      return { id: target.id, unbound: true }
    }
    const talents = await listTalents({ usable: true })
    check()
    const talent = talents.find(t => t.id === talentId)
    if (!talent) throw new Error(`未找到可用演员：${talentId}`)
    const fresh = resolveFilm(args)
    const freshTarget = fresh.plan.cast.find(v => v.id === target.id)
    if (!freshTarget) throw new Error('角色已不存在')
    const st = useBoardStore.getState()
    const availableViews = CHARACTER_VIEWS.filter(v => !!talent.views?.[v])
    const existingMap = new Map<CharacterView, string>()
    const toCreate: CharacterView[] = []
    for (const v of availableViews) {
      const match = st.elements.find(el => el.kind === 'image' && el.meta?.talent?.id === talent.id && el.meta?.talent?.view === v)
      if (match) existingMap.set(v, match.id)
      else toCreate.push(v)
    }
    if (toCreate.length) {
      const sizes = toCreate.map(() => sizeForRatio(3 / 4, 'image'))
      const pos = placeRow(st.elements, sizes, { origin: st.viewCenter })
      const now = Date.now()
      const created: ImageElement[] = toCreate.map((v, i) => ({
        id: st.newId(),
        kind: 'image',
        url: talent.views[v]!,
        x: pos[i].x,
        y: pos[i].y,
        w: sizes[i].w,
        h: sizes[i].h,
        label: st.nextLabel('image'),
        name: `${talent.name} · ${VIEW_META[v].label}`,
        meta: { op: 'talent', talent: { id: talent.id, view: v, group: `talent:${talent.id}` }, createdAt: now },
        createdAt: now,
      }))
      st.addElements(created)
      st.saveSoon()
      toCreate.forEach((v, i) => existingMap.set(v, created[i].id))
    }
    const views: Partial<Record<CharacterView, string>> = Object.fromEntries(existingMap.entries())
    const updated: Reference = {
      ...freshTarget,
      talentId: talent.id,
      views: Object.keys(views).length ? views : undefined,
      image: views.front || Object.values(views)[0] || freshTarget.image,
      portrait: views.face_closeup || freshTarget.portrait,
      fullBody: views.full_body || freshTarget.fullBody,
      ...(!freshTarget.name.trim() ? { name: talent.name } : {}),
      ...(!freshTarget.detail.trim() && talent.identity_spec ? { detail: talent.identity_spec.slice(0, 240) } : {}),
    }
    commitPlan(fresh.film, fresh.plan, { ...fresh.plan, cast: fresh.plan.cast.map(v => v.id === freshTarget.id ? updated : v) })
    return { id: updated.id, talentId: talent.id, views, imageIds: Object.values(views) }
  }

  if (action === 'generate_sheet') {
    const b = useBoardStore.getState()
    const prefs = useStudioStore.getState().prefs
    const spec = OP_BY_TOOL.generate_image
    const prompt = target.imagePrompt?.trim() || sheetPrompt(kind, target, plan.style)
    if (!prompt.trim() && !target.image) throw new Error('请先填写外观描述或绑定参考图')
    const id = studioActions.createOp('generate_image', { inputIds: target.image ? [target.image] : [], select: false })
    const node = id && b.get(id)
    if (!node || node.kind !== 'op') throw new Error('创建设定图节点失败')
    b.updateElement(node.id, {
      name: (target.name || kind) + ' · 设定图',
      args: { ...node.args, ...spec.defaults, ...nodeDefaults(spec, prefs), raw: true, text: '', prompt, aspect_ratio: '16:9', count: 1 },
    }, { history: false })
    const nextPlan: Episode = { ...plan, [kind]: items.map(v => v.id === target.id ? { ...v, sheetOp: node.id } : v) }
    commitPlan(film, plan, nextPlan)
    if (args.run) {
      const { finished } = await useStudioStore.getState().startCanvasRun(node.id, check)
      onRun?.(finished)
      return { id: target.id, sheetOp: node.id, started: true, poll: 'canvas_inspect' }
    }
    return { id: target.id, sheetOp: node.id, started: false }
  }

  if (action === 'adopt_sheet') {
    const b = useBoardStore.getState()
    const op = target.sheetOp ? b.get(target.sheetOp) : undefined
    if (op?.kind !== 'op' || op.status !== 'success') throw new Error('设定图尚未生成完成')
    const candidate = pickedOutput(op, b.get)
    if (!candidate || b.get(candidate)?.kind !== 'image') throw new Error('未找到可用的设定图输出')
    const nextPlan: Episode = {
      ...plan,
      [kind]: items.map(v => v.id === target.id ? { ...v, image: candidate, sheetOp: undefined } : v),
    }
    commitPlan(film, plan, nextPlan)
    return { id: target.id, image: candidate }
  }

  throw new Error(`未知 film_bible 操作：${action}`)
}

function handleScene(args: Args) {
  const { film, plan } = resolveFilm(args)
  const action = String(args.action || 'update')

  if (action === 'import_outline') {
    const text = asStr(args.text, 40000, 'text')
    const lines = text.split(/\r?\n/).map(v => v.trim()).filter(Boolean)
    if (!lines.length || lines.length > MAX_SCENES || lines.some(l => l.length > 600)) {
      throw new Error(`大纲行数应为 1..${MAX_SCENES} 行，每行不超过 600 字`)
    }
    if (!args.resize && lines.length !== plan.scenes.length) {
      throw new Error(`大纲行数 (${lines.length}) 与当前场次数 (${plan.scenes.length}) 不一致；如需自动增减场次请传 resize=true`)
    }
    const baseLocation = plan.sets[0].id
    const nextScenes: Scene[] = lines.map((beat, i) => {
      const prev = plan.scenes[i]
      return prev ? { ...prev, beat } : { ...newScene(baseLocation), beat, shots: Array.from({ length: 4 }, () => ({ ...emptyShot(), seconds: 5 })) }
    })
    const totalShots = nextScenes.reduce((n, s) => n + s.shots.length, 0)
    if (totalShots > MAX_TAKES) throw new Error(`总镜头数 (${totalShots}) 超过上限 (${MAX_TAKES})`)
    commitPlan(film, plan, { ...plan, scenes: nextScenes, outlineDraft: undefined })
    return { scenes: nextScenes.length, totalShots }
  }

  if (action === 'import_script') {
    const text = asStr(args.text, 200000, 'text')
    if (args.sceneIndex !== undefined) {
      const si = asIndex(args.sceneIndex, plan.scenes.length, 'sceneIndex')
      const parsed = readScript(text)
      if (parsed.length < 2 || parsed.length > MAX_SHOTS || parsed.some(s => !s.action || shotTooLong(s))) {
        throw new Error(`单场脚本需 2..${MAX_SHOTS} 行有效分镜（动作 | 角色：对白）`)
      }
      const scene = plan.scenes[si]
      const shots: EpisodeShot[] = parsed.map((line, i) => {
        const old = scene.shots[i] ?? { ...emptyShot(), seconds: 5 }
        return { ...old, action: line.action, ...readDialogue(plan, line.dialogue) }
      })
      const nextScenes = plan.scenes.map((s, i) => i === si ? { ...s, shots, scriptDraft: undefined } : s)
      commitPlan(film, plan, { ...plan, scenes: nextScenes })
      return { sceneIndex: si, shots: shots.length }
    }
    const nextScenes = importEpisodeScript(plan, text)
    if (!nextScenes) throw new Error('全剧脚本行数必须与当前全部镜头数一致，且每行需有画面动作')
    commitPlan(film, plan, { ...plan, scenes: nextScenes, importDraft: undefined })
    return { scenes: nextScenes.length, shots: nextScenes.reduce((n, s) => n + s.shots.length, 0) }
  }

  if (action === 'add') {
    if (plan.scenes.length >= MAX_SCENES) throw new Error(`场次已达上限 (${MAX_SCENES})`)
    const loc = args.location !== undefined ? resolveSetId(plan, args.location) : plan.scenes.at(-1)?.location || plan.sets[0].id
    const rawShots = Array.isArray(args.shots) ? args.shots : undefined
    const shotCount = rawShots ? rawShots.length : (args.shotCount === undefined ? 4 : Number(args.shotCount))
    if (!Number.isInteger(shotCount) || shotCount < 2 || shotCount > MAX_SHOTS) throw new Error(`单场镜头数应为 2..${MAX_SHOTS}`)
    const existingTakes = plan.scenes.reduce((n, s) => n + s.shots.length, 0)
    if (existingTakes + shotCount > MAX_TAKES) throw new Error(`总镜头数超过上限 (${MAX_TAKES})`)
    const shots: EpisodeShot[] = rawShots
      ? rawShots.map(item => normalizeShotPatch(plan, { ...emptyShot(), seconds: 5 }, (item ?? {}) as Record<string, unknown>))
      : Array.from({ length: shotCount }, () => ({ ...emptyShot(), seconds: 5 }))
    const created: Scene = {
      ...newScene(loc),
      beat: args.beat !== undefined ? asStr(args.beat, 600, 'beat') : '',
      notes: args.notes !== undefined ? asStr(args.notes, 420, 'notes') : '',
      lighting: args.lighting !== undefined ? asStr(args.lighting, 180, 'lighting') : undefined,
      shots,
    }
    const nextScenes = [...plan.scenes, created]
    commitPlan(film, plan, { ...plan, scenes: nextScenes })
    return { sceneIndex: nextScenes.length - 1, id: created.id, shots: created.shots.length, seconds: duration(created) }
  }

  const si = asIndex(args.sceneIndex ?? 0, plan.scenes.length, 'sceneIndex')
  const scene = plan.scenes[si]

  if (action === 'delete') {
    if (plan.scenes.length <= 1) throw new Error('至少保留一场')
    const nextScenes = plan.scenes.filter((_, i) => i !== si)
    commitPlan(film, plan, { ...plan, scenes: nextScenes })
    return { deletedSceneIndex: si, scenes: nextScenes.length }
  }

  if (action === 'reorder') {
    const to = asIndex(args.toIndex, plan.scenes.length, 'toIndex')
    const nextScenes = plan.scenes.slice()
    const [moved] = nextScenes.splice(si, 1)
    nextScenes.splice(to, 0, moved)
    commitPlan(film, plan, { ...plan, scenes: nextScenes })
    return { from: si, to, scenes: nextScenes.length }
  }

  if (action === 'set_shots') {
    if (args.shotIndex !== undefined && args.shot && typeof args.shot === 'object') {
      const ji = asIndex(args.shotIndex, scene.shots.length, 'shotIndex')
      const nextShots = scene.shots.map((sh, j) => j === ji ? normalizeShotPatch(plan, sh, args.shot as Record<string, unknown>) : sh)
      const nextScenes = plan.scenes.map((s, i) => i === si ? { ...s, shots: nextShots } : s)
      commitPlan(film, plan, { ...plan, scenes: nextScenes })
      return { sceneIndex: si, shotIndex: ji, shot: nextShots[ji], seconds: duration(nextScenes[si]) }
    }
    if (!Array.isArray(args.shots) || args.shots.length < 2 || args.shots.length > MAX_SHOTS) {
      throw new Error(`shots 数组需包含 2..${MAX_SHOTS} 个镜头`)
    }
    const otherTakes = plan.scenes.reduce((n, s, i) => i === si ? n : n + s.shots.length, 0)
    if (otherTakes + args.shots.length > MAX_TAKES) throw new Error(`总镜头数超过上限 (${MAX_TAKES})`)
    const nextShots = args.shots.map((item, idx) =>
      normalizeShotPatch(plan, scene.shots[idx] ?? { ...emptyShot(), seconds: 5 }, (item ?? {}) as Record<string, unknown>))
    const nextScenes = plan.scenes.map((s, i) => i === si ? { ...s, shots: nextShots } : s)
    commitPlan(film, plan, { ...plan, scenes: nextScenes })
    return { sceneIndex: si, shots: nextShots.length, seconds: duration(nextScenes[si]) }
  }

  if (action === 'update') {
    const next: Scene = { ...scene }
    if (args.beat !== undefined) next.beat = asStr(args.beat, 600, 'beat')
    if (args.notes !== undefined) next.notes = asStr(args.notes, 420, 'notes')
    if (args.lighting !== undefined) next.lighting = args.lighting === null ? undefined : asStr(args.lighting, 180, 'lighting')
    if (args.transition !== undefined) {
      if (args.transition === null || args.transition === '') next.transition = undefined
      else if (['cut', 'dissolve', 'fade_black'].includes(String(args.transition))) next.transition = args.transition as Scene['transition']
      else throw new Error('transition 仅支持 cut、dissolve 或 fade_black')
    }
    if (args.location !== undefined) next.location = resolveSetId(plan, args.location)
    if (args.excluded !== undefined) {
      if (!Array.isArray(args.excluded)) throw new Error('excluded 必须是数组')
      next.excluded = [...new Set(args.excluded.map(v => resolveCharacterId(plan, v)!).filter(Boolean))]
    }
    if (args.props !== undefined) {
      if (args.props === null) next.props = undefined
      else if (typeof args.props === 'object' && !Array.isArray(args.props)) {
        const mapped: Record<string, string> = {}
        for (const [k, v] of Object.entries(args.props as Record<string, unknown>)) {
          const prop = findRefByIdOrName(plan.props ?? [], k)
          if (!prop) throw new Error(`未找到道具：${k}`)
          mapped[prop.id] = asStr(v ?? '', 240, 'props value')
        }
        next.props = mapped
      } else throw new Error('props 必须是对象')
    }
    if (args.blocking !== undefined) {
      if (args.blocking === null) next.blocking = undefined
      else if (typeof args.blocking === 'object' && !Array.isArray(args.blocking)) {
        const mapped: Record<string, Blocking> = {}
        for (const [k, v] of Object.entries(args.blocking as Record<string, unknown>)) {
          const cid = resolveCharacterId(plan, k)!
          const b = v as Record<string, unknown>
          mapped[cid] = {
            x: Number(b?.x),
            y: Number(b?.y),
            angle: Number(b?.angle),
            pose: String(b?.pose) as Blocking['pose'],
          }
        }
        next.blocking = mapped
      } else throw new Error('blocking 必须是对象')
    }
    if (Array.isArray(args.shots)) {
      if (args.shots.length < 2 || args.shots.length > MAX_SHOTS) throw new Error(`shots 数组需包含 2..${MAX_SHOTS} 个镜头`)
      next.shots = args.shots.map((item, idx) =>
        normalizeShotPatch(plan, scene.shots[idx] ?? { ...emptyShot(), seconds: 5 }, (item ?? {}) as Record<string, unknown>))
    }
    const nextScenes = plan.scenes.map((s, i) => i === si ? next : s)
    commitPlan(film, plan, { ...plan, scenes: nextScenes })
    return { sceneIndex: si, id: next.id, shots: next.shots.length, seconds: duration(next) }
  }

  throw new Error(`未知 film_scene 操作：${action}`)
}

async function handleVoices(args: Args, check: () => void) {
  const action = String(args.action || 'catalog')
  if (action === 'catalog') {
    const menu = await http.get<never, VoiceMenu>('/episode-voices', { working: false })
    check()
    return menu
  }

  const { film, plan } = resolveFilm(args)

  if (action === 'design') {
    const actor = args.characterId ? findRefByIdOrName(plan.cast, String(args.characterId)) : undefined
    if (args.characterId && !actor) throw new Error(`未找到角色：${args.characterId}`)
    const prompt = typeof args.prompt === 'string' && args.prompt.trim()
      ? args.prompt.trim()
      : actor?.voice.trim() || ''
    if (!prompt) throw new Error('请提供声线描述 prompt，或先在角色设定中填写声线描述')
    const previewText = typeof args.previewText === 'string' && args.previewText.trim()
      ? args.previewText.trim()
      : (plan.language === 'zh' ? '下一站，去看看明天的日出。' : 'At the next stop, let’s watch the sunrise.')
    const res = await http.post<never, { voice_id: string; src?: string }>('/episode-voices/design', {
      prompt,
      preview_text: previewText,
      ...(typeof args.model === 'string' && args.model ? { model: args.model } : {}),
    }, { working: false, timeout: 60_000 })
    check()
    if (!res?.voice_id) throw new Error('未返回生成的 Voice ID')
    if (actor) {
      const fresh = resolveFilm(args)
      const nextCast = fresh.plan.cast.map(c => c.id === actor.id ? { ...c, voiceId: res.voice_id } : c)
      commitPlan(fresh.film, fresh.plan, { ...fresh.plan, cast: nextCast })
    }
    return { voiceId: res.voice_id, characterId: actor?.id, bound: !!actor }
  }

  if (action === 'clone') {
    if (args.consent !== true) throw new Error('声音克隆必须显式确认合法授权：consent=true')
    const actor = args.characterId ? findRefByIdOrName(plan.cast, String(args.characterId)) : undefined
    if (args.characterId && !actor) throw new Error(`未找到角色：${args.characterId}`)
    const rawUrl = typeof args.audioUrl === 'string' && args.audioUrl.trim() ? args.audioUrl.trim() : actor?.voiceSample?.url || ''
    const audioUrl = stripQuery(rawUrl)
    if (!audioUrl || !filmAsset(audioUrl)) throw new Error('请先通过 canvas_upload 上传角色干声（MP3/WAV）或绑定 voiceSample')
    const previewText = typeof args.previewText === 'string' && args.previewText.trim()
      ? args.previewText.trim()
      : (plan.language === 'zh' ? '下一站，去看看明天的日出。' : 'At the next stop, let’s watch the sunrise.')
    const res = await http.post<never, { voice_id: string; src?: string }>('/episode-voices/clone', {
      audio_url: audioUrl,
      consent: true,
      preview_text: previewText,
      ...(typeof args.model === 'string' && args.model ? { model: args.model } : {}),
    }, { working: false, timeout: 60_000 })
    check()
    if (!res?.voice_id) throw new Error('未返回克隆的 Voice ID')
    if (actor) {
      const fresh = resolveFilm(args)
      const nextCast = fresh.plan.cast.map(c => c.id === actor.id ? { ...c, voiceId: res.voice_id } : c)
      commitPlan(fresh.film, fresh.plan, { ...fresh.plan, cast: nextCast })
    }
    return { voiceId: res.voice_id, characterId: actor?.id, bound: !!actor }
  }

  if (action === 'measure') {
    if (!plan.dubbing) throw new Error('实测对白节奏仅适用于固定旁白/云端配音模式 (dubbing=true)')
    if (!distinctCast(plan)) throw new Error('请先为每个角色设置不重复的名字和有效 Voice ID')
    const sceneIndices = args.sceneIndex !== undefined
      ? [asIndex(args.sceneIndex, plan.scenes.length, 'sceneIndex')]
      : plan.scenes.map((_, i) => i)
    const results: Array<{
      sceneIndex: number
      shotIndex: number
      speaker: string
      line: string
      plannedSeconds: number
      speechSeconds: number
      recommendedSeconds: number
      naturalFit: boolean
      fitsCurrent: boolean
      fitsMax: boolean
    }> = []
    let budget = 16
    for (const si of sceneIndices) {
      const scene = plan.scenes[si]
      for (let ji = 0; ji < scene.shots.length; ji++) {
        const shot = scene.shots[ji]
        const cue = shotCue(plan, shot)
        if (!cue) continue
        if (budget <= 0) break
        budget--
        const m = await measureShotDialogue(plan, shot)
        check()
        if (!m) continue
        const speakerName = plan.cast.find(c => c.id === cue.speaker)?.name || cue.speaker
        results.push({
          sceneIndex: si,
          shotIndex: ji,
          speaker: speakerName,
          line: cue.line,
          plannedSeconds: shot.seconds,
          speechSeconds: m.speechSeconds,
          recommendedSeconds: m.recommendedSeconds,
          naturalFit: m.naturalFit,
          fitsCurrent: m.fitsCurrent,
          fitsMax: m.fitsMax,
        })
      }
      if (budget <= 0) break
    }
    let adjusted = 0
    if (args.autoFit && results.length) {
      const fresh = resolveFilm(args)
      const map = new Map(results.map(r => [`${r.sceneIndex}:${r.shotIndex}`, r.recommendedSeconds]))
      const nextScenes = fresh.plan.scenes.map((s, si) => ({
        ...s,
        shots: s.shots.map((sh, ji) => {
          const rec = map.get(`${si}:${ji}`)
          if (rec && rec !== sh.seconds) {
            adjusted++
            return { ...sh, seconds: rec }
          }
          return sh
        }),
      }))
      if (adjusted > 0) commitPlan(fresh.film, fresh.plan, { ...fresh.plan, scenes: nextScenes })
    }
    return { measured: results.length, adjusted, shots: results }
  }

  throw new Error(`未知 film_voices 操作：${action}`)
}

function handleMix(args: Args) {
  const { film, plan } = resolveFilm(args)
  const { states, starts, totalSeconds } = sceneTimeline(plan)
  const action = String(args.action || 'configure')
  const current: ProgramMix = { smoothDuck: true, loudnorm: true, ...(plan.mix ?? {}) }

  if (action === 'configure') {
    const nextMix: ProgramMix = {
      ...current,
      ...(args.loudnorm !== undefined ? { loudnorm: !!args.loudnorm } : {}),
      ...(args.smoothDuck !== undefined ? { smoothDuck: !!args.smoothDuck } : {}),
    }
    commitPlan(film, plan, { ...plan, mix: nextMix })
    return { loudnorm: !!nextMix.loudnorm, smoothDuck: nextMix.smoothDuck !== false }
  }

  if (action === 'auto_crossfade') {
    const cues = current.musicCues ?? []
    if (!cues.length) throw new Error('当前没有连续背景音乐音轨 (musicCues)')
    const overlap = args.overlap === undefined ? 2.0 : Number(args.overlap)
    const aligned = autoCrossfadeMusicCues(cues, totalSeconds, overlap)
    commitPlan(film, plan, { ...plan, mix: { ...current, musicCues: aligned } })
    return { musicCues: aligned.map(c => ({ ...c, url: safePublicUrl(c.url) })) }
  }

  if (action === 'set_sync') {
    if (args.enabled === false) {
      commitPlan(film, plan, { ...plan, sync: undefined })
      return { enabled: false }
    }
    const rows = states.flatMap(s => s.rows)
    const finish = dialogueFinish(plan, rows)
    const nextSync: NonNullable<Episode['sync']> = {
      anchors: { ...(plan.sync?.anchors ?? finish.defaults) },
      faces: { ...(plan.sync?.faces ?? {}) },
      ...(plan.sync?.guides ? { guides: { ...plan.sync.guides } } : {}),
      ...(plan.sync?.readings ? { readings: { ...plan.sync.readings } } : {}),
      mix: { clean: args.clean !== undefined ? !!args.clean : (plan.sync?.mix?.clean ?? true), ...(plan.sync?.mix?.music ? { music: plan.sync.mix.music } : {}), ...(plan.sync?.mix?.effects ? { effects: plan.sync.mix.effects } : {}) },
    }
    if (args.anchors && typeof args.anchors === 'object' && !Array.isArray(args.anchors)) {
      for (const [k, v] of Object.entries(args.anchors as Record<string, unknown>)) {
        const cid = resolveCharacterId(plan, k)!
        nextSync.anchors[cid] = asStr(v, 512, 'anchor')
      }
    }
    if (args.faces && typeof args.faces === 'object' && !Array.isArray(args.faces)) {
      for (const [take, face] of Object.entries(args.faces as Record<string, unknown>)) {
        if (face === 'left' || face === 'right' || face === 'off') nextSync.faces[take] = face
        else delete nextSync.faces[take]
      }
    }
    if (args.guides !== undefined) {
      if (args.guides === null) delete nextSync.guides
      else if (typeof args.guides === 'object' && !Array.isArray(args.guides)) {
        const guides: Record<string, string> = {}
        for (const [k, v] of Object.entries(args.guides as Record<string, unknown>)) {
          guides[resolveCharacterId(plan, k)!] = asStr(v, 100, 'guide voice')
        }
        nextSync.guides = guides
      }
    }
    commitPlan(film, plan, { ...plan, sync: nextSync })
    return { enabled: true, sync: nextSync }
  }

  const bus = (args.bus || 'musicCues') as CueBus
  if (!['musicCues', 'ambienceCues', 'sfxCues'].includes(bus)) throw new Error('bus 仅支持 musicCues、ambienceCues 或 sfxCues')
  const list = [...(current[bus] ?? [])]

  if (action === 'remove_cue') {
    const cueId = asStr(args.cueId, 128, 'cueId')
    const next = list.filter(c => c.id !== cueId)
    if (next.length === list.length) throw new Error(`未找到音轨：${cueId}`)
    commitPlan(film, plan, { ...plan, mix: { ...current, [bus]: next.length ? next : undefined } })
    return { removed: cueId, bus, count: next.length }
  }

  const resolveRange = (existing?: AudioCue) => {
    let start = existing?.start ?? 0
    let end = existing?.end ?? totalSeconds
    if (args.startScene !== undefined) {
      const si = asIndex(args.startScene, states.length, 'startScene')
      start = Math.max(0, round1(starts[si] - (Number(args.jCut) || 0)))
    } else if (args.start !== undefined) {
      start = Math.max(0, round1(Number(args.start)))
    }
    if (args.endScene !== undefined) {
      const ei = asIndex(args.endScene, states.length, 'endScene')
      end = Math.min(totalSeconds, round1(starts[ei] + states[ei].seconds + (Number(args.lCut) || 0)))
    } else if (args.end !== undefined) {
      end = Math.min(totalSeconds, round1(Number(args.end)))
    } else if (!existing && bus === 'sfxCues') {
      end = Math.min(totalSeconds, round1(start + 4))
    }
    if (end <= start) end = Math.min(totalSeconds, round1(start + 1))
    return { start, end }
  }

  if (action === 'add_cue') {
    const url = stripQuery(asStr(args.url, 1024, 'url'))
    if (!filmAsset(url)) throw new Error('url 必须是本平台已上传的公有音频路径（可先调用 canvas_upload 或 canvas_import source=sfx）')
    const { start, end } = resolveRange()
    const isMusic = bus === 'musicCues'
    const isAmb = bus === 'ambienceCues'
    const cue: AudioCue = {
      id: nanoid(),
      url,
      name: asStr(args.name ?? (isMusic ? 'BGM' : isAmb ? 'Ambience' : 'SFX'), 120, 'name'),
      start,
      end,
      level: args.level !== undefined ? Math.round(Number(args.level)) : (isMusic ? 38 : isAmb ? 26 : 65),
      loop: args.loop !== undefined ? !!args.loop : (isMusic || isAmb),
      fadeIn: args.fadeIn !== undefined ? round1(Number(args.fadeIn)) : (isMusic ? 1.5 : isAmb ? 1.0 : 0.05),
      fadeOut: args.fadeOut !== undefined ? round1(Number(args.fadeOut)) : (isMusic ? 2.5 : isAmb ? 1.2 : 0.15),
      ...(args.sourceOffset !== undefined ? { sourceOffset: round1(Number(args.sourceOffset)) } : {}),
    }
    const next = [...list, cue]
    commitPlan(film, plan, { ...plan, mix: { ...current, [bus]: next } })
    return { bus, cue: { ...cue, url: safePublicUrl(cue.url) }, count: next.length }
  }

  if (action === 'update_cue') {
    const cueId = asStr(args.cueId, 128, 'cueId')
    const existing = list.find(c => c.id === cueId)
    if (!existing) throw new Error(`未找到音轨：${cueId}`)
    const { start, end } = resolveRange(existing)
    const updated: AudioCue = {
      ...existing,
      ...(args.name !== undefined ? { name: asStr(args.name, 120, 'name') } : {}),
      ...(args.url !== undefined ? { url: stripQuery(asStr(args.url, 1024, 'url')) } : {}),
      start,
      end,
      ...(args.level !== undefined ? { level: Math.round(Number(args.level)) } : {}),
      ...(args.loop !== undefined ? { loop: !!args.loop } : {}),
      ...(args.fadeIn !== undefined ? { fadeIn: round1(Number(args.fadeIn)) } : {}),
      ...(args.fadeOut !== undefined ? { fadeOut: round1(Number(args.fadeOut)) } : {}),
      ...(args.sourceOffset !== undefined ? { sourceOffset: round1(Number(args.sourceOffset)) } : {}),
    }
    const next = list.map(c => c.id === cueId ? updated : c)
    commitPlan(film, plan, { ...plan, mix: { ...current, [bus]: next } })
    return { bus, cue: { ...updated, url: safePublicUrl(updated.url) } }
  }

  throw new Error(`未知 film_mix 操作：${action}`)
}

async function handleProduce(args: Args, check: () => void, onRun?: (finished: Promise<boolean>) => void) {
  const { film, plan } = resolveFilm(args)
  const action = String(args.action || 'sync')
  const b = useBoardStore.getState()

  if (action === 'sync') {
    const indices = args.all ? plan.scenes.map((_, i) => i) : [asIndex(args.sceneIndex ?? 0, plan.scenes.length, 'sceneIndex')]
    const nextScenes = plan.scenes.slice()
    const syncedScenes: Array<{ sceneIndex: number; nodes: string[]; reused: boolean; shotOps: Array<{ shotIndex: number; frameOpId?: string; clipOpId?: string }> }> = []
    for (const si of indices) {
      const current = nextScenes[si]
      const tempPlan: Episode = { ...plan, scenes: nextScenes }
      const status = inspectScene(tempPlan, si, b.get, identity)
      if (!status.complete) throw new Error(`第 ${si + 1} 场脚本或角色配音未完整，无法同步`)
      if (status.missing) throw new Error(`第 ${si + 1} 场有失效参考图，请先重新绑定`)
      if (status.busy) throw new Error(`第 ${si + 1} 场有节点正在运行，请等待完成后再同步`)
      let nodes = current.nodes
      let reused = false
      if (status.synced) {
        reused = true
      } else if (status.reusable && status.patches.every(p => !p?.el.locked)) {
        const updates = Object.fromEntries(status.patches.flatMap(p => p?.changed ? [[p.el.id, { inputs: p.inputs, args: p.args }]] : []))
        if (Object.keys(updates).length) b.updateMany(updates, { history: true })
        reused = true
      } else {
        nodes = studioActions.applyRecipe(status.recipe, { inputIds: status.ids, slotIds: status.slots })
        if (!nodes.length) throw new Error(`第 ${si + 1} 场同步失败，请检查分镜脚本`)
      }
      nextScenes[si] = { ...current, nodes, sources: status.sources }
      const freshStatus = inspectScene({ ...plan, scenes: nextScenes }, si, useBoardStore.getState().get, identity)
      syncedScenes.push({
        sceneIndex: si,
        nodes,
        reused,
        shotOps: freshStatus.rows.map((r, j) => ({ shotIndex: j, frameOpId: r.frame?.id, clipOpId: r.clip?.id })),
      })
    }
    commitPlan(film, plan, { ...plan, scenes: nextScenes }, true)
    return { syncedScenes }
  }

  if (action === 'export') {
    await b.save()
    check()
    const fresh = resolveFilm(args)
    const liveBoard = useBoardStore.getState()
    const states = fresh.plan.scenes.map((_, i) => inspectScene(fresh.plan, i, liveBoard.get, identity))
    const rows = states.flatMap(s => s.rows)
    const finish = dialogueFinish(fresh.plan, rows)
    const signature = masterSignature(rows, finish, fresh.plan.mix, {
      speechModel: fresh.plan.speechModel,
      lipsyncModel: fresh.plan.lipsyncModel,
      dubbingLipsync: fresh.plan.dubbingLipsync,
    })
    const payload = episodeExport(fresh.plan, liveBoard.projectId!, liveBoard.get, identity)
    const result = await createFlowRun(payload)
    check()
    const after = resolveFilm(args)
    commitPlan(after.film, after.plan, { ...after.plan, master: { id: result.id, signature } })
    return { masterId: result.id, signature, poll: 'film_produce(export_status)' }
  }

  if (action === 'export_status') {
    const masterId = typeof args.masterId === 'string' && args.masterId ? args.masterId : plan.master?.id
    if (!masterId) throw new Error('尚未提交成片导出，请先调用 film_produce action=export')
    const run = await getFlowRun(masterId)
    check()
    const item = run.items[0]
    const rawVideo = item?.final?.find(v => v.kind === 'video')?.url
    return {
      masterId,
      status: run.status,
      progress: item?.progress,
      error: item?.error || run.error || undefined,
      videoUrl: safePublicUrl(rawVideo),
    }
  }

  const si = asIndex(args.sceneIndex ?? 0, plan.scenes.length, 'sceneIndex')
  const scene = plan.scenes[si]
  const status = inspectScene(plan, si, b.get, identity)

  if (action === 'qa_scene') {
    const readyImgs = status.rows.flatMap(r => r.ready && r.image ? [r.image.id] : [])
    if (readyImgs.length < 2) throw new Error('至少需要 2 张已生成的关键帧才能进行整场连戏质检')
    const threshold = args.threshold === undefined ? 7.0 : Number(args.threshold)
    const { args: qaArgs, inputs } = sceneConsistencyAudit(readyImgs, threshold)
    const summary = await runQaSetNode(`整场连戏质检 · SC ${pad(si + 1)}`, qaArgs, inputs)
    check()
    return { sceneIndex: si, imageIds: readyImgs, summary }
  }

  if (action === 'approve') {
    if (!status.synced) throw new Error('本场尚未同步到画布，无法审核')
    const approveFlag = args.approved !== false
    const targets = args.all ? status.rows.map((_, j) => j) : [asIndex(args.shotIndex ?? 0, status.rows.length, 'shotIndex')]
    const nextApproved = status.rows.map((r, j) => r.approved ? r.signature : '')
    const skipped: Array<{ shotIndex: number; reason: string }> = []
    for (const ji of targets) {
      const r = status.rows[ji]
      if (!approveFlag) {
        nextApproved[ji] = ''
      } else if (r.signature) {
        nextApproved[ji] = r.signature
      } else {
        const reason = !r.voiceReady ? 'voice_not_ready' : !r.done ? 'video_missing' : !r.local ? 'not_local_asset' : !r.match ? 'duration_mismatch' : 'not_ready'
        skipped.push({ shotIndex: ji, reason })
      }
    }
    if (!args.all && skipped.length) throw new Error(`镜头 ${skipped[0].shotIndex + 1} 尚不可确认：${skipped[0].reason}`)
    const nextScenes = plan.scenes.map((s, i) => i === si ? { ...s, approved: nextApproved } : s)
    commitPlan(film, plan, { ...plan, scenes: nextScenes })
    return { sceneIndex: si, approvedCount: nextApproved.filter(Boolean).length, total: status.rows.length, skipped }
  }

  const ji = asIndex(args.shotIndex ?? 0, status.rows.length, 'shotIndex')
  const row = status.rows[ji]

  if (action === 'render') {
    if (!status.synced) throw new Error('本场尚未同步到画布，请先调用 film_produce action=sync')
    if (row.replacement) throw new Error('该镜头已手动替换为画布视频，无需重新生成')
    const targetKind = args.target === 'frame' ? 'frame' : 'clip'
    const op = targetKind === 'frame' ? row.frame : row.clip
    if (!op) throw new Error('未找到对应的画布节点')
    const { finished } = await useStudioStore.getState().startCanvasRun(op.id, check)
    onRun?.(finished)
    return { started: true, sceneIndex: si, shotIndex: ji, target: targetKind, opId: op.id, poll: 'film_inspect' }
  }

  if (action === 'qa_keyframe') {
    if (!row.frame || !row.image || !row.ready || row.replacement) throw new Error('该镜头尚未生成可质检的关键帧')
    const prev = status.rows[ji - 1]
    const { question, inputs } = keyframeAudit(plan, scene, row.shot, row.image.id,
      prev?.ready && !prev.replacement ? prev.image?.id : undefined, currentLocale())
    const report = await runTextNode('analyze_image', '检查关键帧', { task: 'describe', question }, inputs)
    check()
    return { sceneIndex: si, shotIndex: ji, imageId: row.image.id, report }
  }

  if (action === 'pick_keyframe') {
    if (!row.frame) throw new Error('未找到该镜头的关键帧节点')
    const elementId = asStr(args.elementId, 128, 'elementId')
    if (!row.frame.outputIds.includes(elementId)) throw new Error('指定的图片不是该关键帧节点的候选产出')
    studioActions.pickOutput(row.frame.id, elementId)
    return { sceneIndex: si, shotIndex: ji, frameOpId: row.frame.id, picked: elementId }
  }

  if (action === 'replace_shot') {
    const elementId = args.elementId === null || args.elementId === '' ? '' : asStr(args.elementId, 128, 'elementId')
    if (elementId) {
      const vid = b.get(elementId)
      if (vid?.kind !== 'video' || !filmAsset(stripQuery(vid.url))) throw new Error('请指定画布上已保存到本平台的视频图层 ID')
    }
    const replacements = status.rows.map((r, j) => j === ji ? elementId : r.replacement ?? '')
    const nextScenes = plan.scenes.map((s, i) => i === si ? { ...s, replacements } : s)
    commitPlan(film, plan, { ...plan, scenes: nextScenes })
    return { sceneIndex: si, shotIndex: ji, replacement: elementId || null }
  }

  if (action === 'capture_handoff') {
    if (args.clear) {
      const nextShots = scene.shots.map((sh, j) => j === ji ? { ...sh, handoffFrame: undefined } : sh)
      const nextPlan: Episode = { ...plan, scenes: plan.scenes.map((s, i) => i === si ? { ...s, shots: nextShots } : s) }
      const live = inspectScene(nextPlan, si, b.get, identity)
      if (live.reusable && live.patches.every(p => !p?.el.locked)) {
        const updates = Object.fromEntries(live.patches.flatMap(p => p?.changed ? [[p.el.id, { inputs: p.inputs, args: p.args }]] : []))
        if (Object.keys(updates).length) b.updateMany(updates, { history: true })
      }
      commitPlan(film, plan, nextPlan)
      return { sceneIndex: si, shotIndex: ji, handoffFrame: null }
    }
    let imageId = ''
    if (typeof args.elementId === 'string' && args.elementId) {
      imageId = sanitizeImageId(args.elementId)
    } else {
      if (ji <= 0) throw new Error('首个镜头没有上一镜，可直接传 elementId 指定参考帧')
      const prevVideo = status.rows[ji - 1]?.video
      if (!prevVideo?.url) throw new Error('上一镜尚未生成视频，无法抽取尾帧')
      const { blob, w, h } = await captureVideoFrame(normalizeMediaUrl(prevVideo.url), 'last')
      check()
      const asset = await uploadFile(blob, useBoardStore.getState().projectId, `sc${pad(si + 1)}-shot${pad(ji)}-last.jpg`)
      check()
      const st = useBoardStore.getState()
      const size = sizeForNatural(w, h, 'image')
      const anchor = row.frame ?? { x: st.viewCenter.x, y: st.viewCenter.y }
      const img: ImageElement = {
        id: st.newId(),
        kind: 'image',
        url: asset.url,
        naturalW: w,
        naturalH: h,
        x: anchor.x - size.w - 40,
        y: anchor.y,
        w: size.w,
        h: size.h,
        label: st.nextLabel('image'),
        name: `SC${pad(si + 1)}-${pad(ji)} · 上一镜尾帧`,
        meta: { op: 'frame', sourceIds: [prevVideo.id], createdAt: Date.now() },
        createdAt: Date.now(),
      }
      st.addElements([img], { select: false })
      imageId = img.id
    }
    const fresh = resolveFilm(args)
    const freshScene = fresh.plan.scenes[si]
    const nextShots = freshScene.shots.map((sh, j) => j === ji ? { ...sh, handoffFrame: imageId } : sh)
    const nextPlan: Episode = { ...fresh.plan, scenes: fresh.plan.scenes.map((s, i) => i === si ? { ...s, shots: nextShots } : s) }
    const live = inspectScene(nextPlan, si, useBoardStore.getState().get, identity)
    if (live.reusable && live.patches.every(p => !p?.el.locked)) {
      const updates = Object.fromEntries(live.patches.flatMap(p => p?.changed ? [[p.el.id, { inputs: p.inputs, args: p.args }]] : []))
      if (Object.keys(updates).length) useBoardStore.getState().updateMany(updates, { history: true })
    }
    commitPlan(fresh.film, fresh.plan, nextPlan)
    return { sceneIndex: si, shotIndex: ji, handoffFrame: imageId }
  }

  throw new Error(`未知 film_produce 操作：${action}`)
}

function resolveVideoRef(args: Args, idKey: string, urlKey: string): { url: string; label?: string } {
  const b = useBoardStore.getState()
  if (typeof args[idKey] === 'string' && args[idKey]) {
    const el = b.get(asStr(args[idKey], 128, idKey))
    if (el?.kind !== 'video' || !el.url) throw new Error(`画布上不存在可用视频图层：${String(args[idKey])}`)
    return { url: stripQuery(el.url), label: el.name || el.label }
  }
  if (typeof args[urlKey] === 'string' && args[urlKey]) {
    const url = stripQuery(asStr(args[urlKey], 2048, urlKey))
    return { url }
  }
  throw new Error(`请传入画布视频图层 ID (${idKey}) 或已上传视频地址 (${urlKey})`)
}

async function handleVideoAnalyze(args: Args, check: () => void) {
  const b = useBoardStore.getState()
  const ref = resolveVideoRef(args, 'videoId', 'videoUrl')
  const res = await analyzeVideo({
    video_url: ref.url,
    project_id: b.projectId || undefined,
    include_motion: args.includeMotion === undefined ? true : Boolean(args.includeMotion),
    include_palette: args.includePalette === undefined ? true : Boolean(args.includePalette),
    min_shot_s: typeof args.minShotSec === 'number' ? args.minShotSec : undefined,
    cut_threshold: typeof args.cutThreshold === 'number' ? args.cutThreshold : undefined,
    max_motion_shots: typeof args.maxMotionShots === 'number' ? args.maxMotionShots : undefined,
  })

  const out: Record<string, unknown> = { ...res }
  if (args.applyToFilm) {
    check()
    const lang = typeof args.language === 'string' && Object.hasOwn(languages, args.language)
      ? args.language as Locale : currentLocale()
    const plan = buildEpisodeFromAnalysis(res, {
      title: typeof args.title === 'string' && args.title.trim() ? args.title : `${ref.label || '参考视频'} · 同款分镜`,
      brief: typeof args.brief === 'string' ? args.brief : undefined,
      language: lang,
    })
    openFilm(plan)
    const opened = findFilm(useBoardStore.getState())
    out.appliedToFilm = true
    if (opened) {
      out.filmId = opened.id
      out.filmScenes = opened.plan.scenes.length
      out.filmShots = opened.plan.scenes.reduce((n, s) => n + s.shots.length, 0)
    }
  }
  if (args.createNotes) {
    check()
    const st = useBoardStore.getState()
    const x = st.elements.reduce((right, e) => Math.max(right, e.x + e.w + 80), st.viewCenter.x - 150)
    const y = st.viewCenter.y - 130
    const createdAt = Date.now()
    const notes: BoardElement[] = res.shots.slice(0, 24).map((sh, i) => ({
      id: st.newId(),
      kind: 'text',
      label: st.nextLabel('text'),
      tone: 'note',
      title: `镜 #${sh.index} · ${sh.start.toFixed(1)}–${sh.end.toFixed(1)}s (${sh.transition_in})`,
      text: [
        `时长 ${sh.duration.toFixed(2)}s · 入场转场: ${sh.transition_in}${sh.transition?.direction ? ` (${sh.transition.direction})` : ''}`,
        sh.motion?.events.length ? `动效事件(${sh.motion.events.length}): ` + sh.motion.events.slice(0, 4).map(e => `${e.t0}-${e.t1}s ${e.kind}/${e.easing}${e.slide ? '/' + e.slide : ''}${e.sweep ? '/' + e.sweep : ''}`).join('; ') : '',
        sh.motion?.sequences?.length ? `交错序列: ${sh.motion.sequences.map(s => `${s.n}项 间隔${s.interval}s`).join(', ')}` : '',
        sh.palette?.colours?.length ? `主色: ${sh.palette.colours.slice(0, 4).map(c => c.hex).join(' ')}` : '',
      ].filter(Boolean).join('\n'),
      x: x + (i % 4) * 352,
      y: y + Math.floor(i / 4) * 260,
      w: 320,
      h: 224,
      createdAt,
    }))
    if (notes.length) {
      st.addElements(notes, { select: true })
      out.noteIds = notes.map(n => n.id)
    }
  }
  return out
}

async function handleVideoMeasureCurve(args: Args) {
  const b = useBoardStore.getState()
  const ref = resolveVideoRef(args, 'videoId', 'videoUrl')
  const roiRaw = Array.isArray(args.roi) && args.roi.length === 4
    ? args.roi.map(Number) as [number, number, number, number]
    : [0, 0, 1, 1] as [number, number, number, number]
  let compareUrl: string | undefined
  if (args.compareVideoId || args.compareVideoUrl) {
    compareUrl = resolveVideoRef(args, 'compareVideoId', 'compareVideoUrl').url
  }
  return measureVideoCurve({
    video_url: ref.url,
    project_id: b.projectId || undefined,
    start: typeof args.start === 'number' ? args.start : 0,
    seconds: typeof args.seconds === 'number' ? args.seconds : 2,
    roi: roiRaw,
    normalized_roi: args.normalizedRoi === undefined ? true : Boolean(args.normalizedRoi),
    bg: Array.isArray(args.bg) && args.bg.length === 3 ? args.bg.map(Number) as [number, number, number] : undefined,
    thr: typeof args.thr === 'number' ? args.thr : undefined,
    compare_video_url: compareUrl,
    compare_start: typeof args.compareStart === 'number' ? args.compareStart : undefined,
  })
}

async function handleMotionTemplates(args: Args) {
  const action = typeof args.action === 'string' ? args.action : 'search'
  if (action === 'rules') {
    const topic = typeof args.topic === 'string' && ['all', 'motion', 'sound', 'remake'].includes(args.topic)
      ? args.topic as 'all' | 'motion' | 'sound' | 'remake' : 'all'
    return getMotionRules(topic)
  }
  if (action === 'get') {
    const id = asStr(args.id, 128, 'id')
    return getMotionTemplate(id)
  }
  return listMotionTemplates({
    q: typeof args.query === 'string' ? args.query : undefined,
    category: typeof args.category === 'string' ? args.category : undefined,
    tag: typeof args.tag === 'string' ? args.tag : undefined,
    offset: typeof args.offset === 'number' ? args.offset : 0,
    limit: typeof args.limit === 'number' ? args.limit : 20,
  })
}

export const FILM_COMMANDS = [
  'film_open', 'film_inspect', 'film_setup', 'film_bible',
  'film_scene', 'film_voices', 'film_mix', 'film_produce',
  'video_analyze', 'video_measure_curve', 'motion_templates',
] as const

export async function canvasFilm(
  name: string,
  args: Args,
  check: () => void,
  onRun?: (finished: Promise<boolean>) => void,
) {
  switch (name) {
    case 'film_open': return handleOpen(args)
    case 'film_inspect': return handleInspect(args)
    case 'film_setup': {
      const { film, plan } = resolveFilm(args)
      const next = applySetupPatch(plan, args)
      commitPlan(film, plan, next)
      return { filmId: film.id, title: next.title, episodeName: next.episodeName, ratio: next.ratio, language: next.language, dubbing: !!next.dubbing, dubbingLipsync: !!next.dubbingLipsync }
    }
    case 'film_bible': return handleBible(args, check, onRun)
    case 'film_scene': return handleScene(args)
    case 'film_voices': return handleVoices(args, check)
    case 'film_mix': return handleMix(args)
    case 'film_produce': return handleProduce(args, check, onRun)
    case 'video_analyze': return handleVideoAnalyze(args, check)
    case 'video_measure_curve': return handleVideoMeasureCurve(args)
    case 'motion_templates': return handleMotionTemplates(args)
    default: throw new Error(`未知影视工具：${name}`)
  }
}
