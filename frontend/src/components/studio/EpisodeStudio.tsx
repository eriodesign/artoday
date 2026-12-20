import { publicStatusText } from '@/lib/brand'
import { createPortal } from 'react-dom'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  Library, BookOpen, Palette, ArrowDown, ArrowLeft, ArrowRight, ArrowUp, AudioLines, Check, ChevronRight, CircleCheck, Clapperboard, Download, Film,
  Image as Picture, ListVideo, LoaderCircle, MapPin, MonitorPlay, Pause, Plus, RefreshCw, Scissors, Sparkles, Trash2, Users, Workflow,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useSearchParams } from 'react-router-dom'
import { closeFilm, findFilm, writePlan } from '@/stores/filmDesk'
import { FilmTrack, Staging, downloadBreakdown } from './FilmDesk'
import '@/styles/film.css'
import { RatioCards } from '@/components/ui/RatioPicker'
import { Switch } from '@/components/ui/switch'
import { createFlowRun, getFlowRun } from '@/api/flows'
import { useBoardStore } from '@/stores/board'
import { useStudioStore } from '@/stores/studio'
import { useEngineStore } from '@/stores/engine'
import { useLocale, useT } from '@/stores/locale'
import { visibleElements } from '@/lib/layers'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Segmented } from '@/components/ui/segmented'
import { runQaSetNode, runTextNode } from '@/lib/filmWriter'
import { episodeFcpxml } from '@/lib/filmExport'
import { episodeReport, nextEpisode } from '@/lib/filmProduction'
import { FilmSelect } from './FilmSelect'
import { Designs, Overview, Storyboard, ReferenceEditor, ScriptBook, ScriptInspector, collection, scriptPages, type ScriptPage, type Series } from './Production'
import '@/styles/production.css'
import { imageSrc } from '@/lib/imageUrl'
import { captureVideoFrame, downloadBlob, normalizeMediaUrl, uploadFile } from '@/lib/media'
import { sizeForNatural } from '@/lib/boardLayout'
import { dialogueFinish, measureShotDialogue, shotCue, type ShotDialogueMeasurement } from '@/lib/episodeVoices'
import { DialogueFinishing, useVoiceMenu, DialogueEditor, DramaModel, FilmAudioModels, SoundMode, ReviewClip, voiceName } from './EpisodeVoices'
import { EpisodeMixPanel } from './EpisodeMixPanel'
import { dialogueText, distinctCast, readDialogue, resolveDialogue } from '@/lib/episodeVoices'
import { ShotControls } from './ShotControls'
import { costLabel, estimateFlow, estimateOpRun, estimateTool } from '@/lib/cost'
import { nodeDefaults } from '@/lib/creationDefaults'
import { needsRun, OP_BY_TOOL, opOutputs, pickedOutput } from '@/lib/opNodes'
import { studioActions } from '@/lib/studioActions'
import {
  ACTION_LIMIT, DRAMA_RATIOS, MAX_SHOTS, emptyShot, readScript, shotTooLong,
} from '@/lib/drama'
import {
  MAX_SCENES, MAX_TAKES, TARGET, filmAsset, continuityChecks, episodeExport, importEpisodeScript, masterSignature, inspectScene, keyframeAudit, languages, newScene,
  pad, sceneConsistencyAudit, sceneReferences, characterImage, sizeScenes, timecode, unwritten, writeEpisode, type Episode, type EpisodeShot, type Scene,
} from '@/lib/episode'
import { videoCaps } from '@/lib/modelCaps'
import { findModel } from '@/lib/models'
import type { FilmElement, ImageElement, VideoElement } from '@/types/board'

const board = useBoardStore.getState
type Stage = 'book' | 'setup' | 'blocking' | 'script' | 'review' | 'export'
type Patch = (patch: Partial<Episode>) => void
type Status = ReturnType<typeof inspectScene>
const field = 'block w-full min-w-0 font-normal'
const card = 'min-w-0 rounded-xl border border-line bg-sheet p-4 sm:p-5'
const hint = 'text-xs font-normal leading-5 text-mute'
const digits = 'font-mono text-xs tabular-nums'

function Setup({ data, patch }: { data: Episode; patch: Patch }) {
  const t = useT()
  const prefs = useStudioStore(s => s.prefs)
  const videoModel = data.videoModel ?? String(nodeDefaults(OP_BY_TOOL.generate_video, prefs).model ?? '')
  return <section className={card + ' space-y-5 text-[13px] font-semibold'}>
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,1fr)_auto]">
      <label>{t('剧名')}<Input className={field + ' mt-2'} maxLength={80} placeholder={t('未命名短剧')} value={data.title} onChange={e => patch({ title: e.target.value })} /></label>
      <div className="grid gap-2">{t('对白语言')}
        <FilmSelect label={t('对白语言')} value={data.language} options={Object.entries(languages)} onChange={code => patch({ language: code as Episode['language'] })} />
      </div>
    </div>
    <label className="block">{t('本集标题')}<Input className={field + ' mt-2'} maxLength={80} value={data.episodeName ?? ''} onChange={e => patch({ episodeName: e.target.value })} /></label>
    <label className="block">{t('故事梗概')}
      <Textarea className={field + ' mt-2'} value={data.premise} rows={5} maxLength={2400} onChange={e => patch({ premise: e.target.value })}
        placeholder={t('写下故事的起因、冲突或结局，AI 会按镜头拆成画面与对白。')} />
    </label>
    <Scale data={data} patch={patch} videoModel={videoModel} />
    <label className="block">{t('视觉风格')}
      <Textarea className={field + ' mt-2'} rows={2} maxLength={450} placeholder={t('写下人物特征、服装、场景和光线，所有镜头共用。')} value={data.style} onChange={e => patch({ style: e.target.value })} />
    </label>
    <div className="space-y-2"><div>{t('画幅比例')}</div>
      <RatioCards label={t('画幅比例')} value={data.ratio} options={DRAMA_RATIOS} onChange={ratio => patch({ ratio })} />
    </div>
    <DramaModel value={videoModel} change={videoModel => patch({ videoModel })} />
    <SoundMode data={data} patch={patch} />
    {data.audio && <FilmAudioModels data={data} patch={patch} />}
    <Switch label={t('对白字幕')} description={t('导出 MP4 时附带可开关的字幕轨。')} checked={data.subtitles} onChange={subtitles => patch({ subtitles })} />
    {!data.dubbing && <p className={hint + ' border-t border-line pt-3'}>{t('参考图和声线描述可减少偏差，无法锁定人脸或音色。')}</p>}
  </section>
}

const SCENE_COUNTS = [1, 2, 3, 4, 5, 6, 8, 10, 12, 15, 20, 24, 30, 40, 50, 60]

// Length of the episode, chosen before anything is written: try one or two scenes before committing to thirty.
function Scale({ data, patch, videoModel }: { data: Episode; patch: Patch; videoModel: string }) {
  const t = useT()
  const models = useEngineStore(s => s.models)
  const open = unwritten(data)
  const first = data.scenes[0].shots
  const scenes = data.scenes.length
  const shots = data.scenes.every(s => s.shots.length === first.length) ? first.length : 0
  const seconds = data.scenes.every(s => s.shots.every(v => v.seconds === first[0].seconds)) ? first[0].seconds : 0
  const takes = data.scenes.reduce((n, s) => n + s.shots.length, 0)
  const total = data.scenes.reduce((n, s) => n + s.shots.reduce((m, v) => m + v.seconds, 0), 0)
  const sh = shots || first.length
  const se = seconds || first[0].seconds
  const fits = (a: number, b: number, c: number) => a * b <= MAX_TAKES && a * b * c <= 3600
  const resize = (a: number, b: number, c: number) => patch({ scenes: sizeScenes(data, a, b, c) })
  const sorted = (list: number[], extra: number) => [...new Set([...list, ...(extra ? [extra] : [])])].sort((a, b) => a - b)
  const counts = sorted(SCENE_COUNTS, scenes)
  const perScene = Array.from({ length: MAX_SHOTS - 1 }, (_, i) => i + 2)
  const durations = sorted(videoCaps(findModel(models, videoModel)).durations, seconds)
  return <div className="space-y-2">
    <div>{t('篇幅')}</div>
    <div className="grid grid-cols-3 gap-2 text-xs font-normal text-mute">
      <div className="grid min-w-0 gap-1.5">{t('场数')}
        <FilmSelect label={t('场数')} disabled={!open} value={String(scenes)} onChange={v => resize(Number(v), sh, se)}
          options={counts.map(n => [String(n), `${n} 场`, !fits(n, sh, se)])} />
      </div>
      <div className="grid min-w-0 gap-1.5">{t('每场镜头')}
        <FilmSelect label={t('每场镜头')} disabled={!open} value={String(shots)} onChange={v => resize(scenes, Number(v), se)}
          options={perScene.map(n => [String(n), `${n} 镜`, !fits(scenes, n, se)])} />
      </div>
      <div className="grid min-w-0 gap-1.5">{t('每镜时长')}
        <FilmSelect label={t('每镜时长')} disabled={!open} value={String(seconds)} onChange={v => resize(scenes, sh, Number(v))}
          options={durations.map(n => [String(n), `${n} 秒`, !fits(scenes, sh, n)])} />
      </div>
    </div>
    <p className={hint}>
      <span className={digits + ' text-editor-text'}>{`${scenes} 场 · ${takes} 镜 · ${timecode(total)}`}</span>
      {'　'}{open ? t('先做一两场看效果，满意后再加场次。') : t('剧本已开始，场次在「场次」里增删，镜头在分集剧本里加减。')}
    </p>
  </div>
}

function Writer({ data, index, patch, working }: { data: Episode; index?: number; patch: Patch; working: (v: boolean) => void }) {
  const t = useT()
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const prefs = useStudioStore(s => s.prefs)
  const scene = index == null ? undefined : data.scenes[index]
  const text = scene ? scene.scriptDraft : data.outlineDraft
  const setText = (v?: string) => patch(scene
    ? { scenes: data.scenes.map(s => s === scene ? { ...s, scriptDraft: v } : s) }
    : { outlineDraft: v })
  const lines = (text ?? '').split(/\r?\n/).map(v => v.trim()).filter(Boolean)
  const parsed = readScript(text ?? '')
  const count = scene ? scene.shots.length : data.scenes.length
  const valid = lines.length === count && (scene ? parsed.every(s => s.action.trim() && !shotTooLong(s)) : lines.every(l => l.length <= 600))
  async function write() {
    setBusy(true)
    working(true)
    setFailed(false)
    try {
      setText(await runTextNode('generate_text', t('AI 编剧'), { style: 'drama', instruction: writeEpisode(data, index) }))
    } catch { setFailed(true) } finally {
      setBusy(false)
      working(false)
    }
  }
  function apply() {
    if (!valid) return
    patch({ scenes: data.scenes.map((s, i) => scene ? i === index ? {
      ...s, scriptDraft: undefined, shots: s.shots.map((shot, n) => ({ ...shot, action: parsed[n].action, ...readDialogue(data, parsed[n].dialogue) })),
    } : s : { ...s, beat: lines[i] }), outlineDraft: scene ? data.outlineDraft : undefined })
  }
  return <div className="space-y-2">
    <div className="flex flex-wrap items-center gap-2">
      <Button variant="black" className="h-auto min-h-[35px] max-w-full whitespace-normal py-1" disabled={busy || !(scene ? scene.beat : data.premise).trim()} onClick={write}>
        {busy ? <LoaderCircle className="animate-spin" /> : <Sparkles />}{scene ? t('生成分镜脚本') : t('生成分场大纲')} · {costLabel(estimateTool('generate_text', nodeDefaults(OP_BY_TOOL.generate_text, prefs)))}
      </Button>
      <Button variant="outline" disabled={busy} onClick={() => setText(text == null ? (scene
        ? scene.shots.map(s => s.action ? s.action + ' | ' + dialogueText(data, s) : '').join('\n')
        : data.scenes.map(s => s.beat).join('\n')) : undefined)}>{text != null ? t('取消') : scene ? t('导入剧本') : t('编辑大纲')}</Button>
    </div>
    {failed && <p role="alert" className="text-xs text-hot">{t('剧本未生成，请检查画布上的编剧节点。')}</p>}
    {text != null && <>
      <Textarea className={field + ' font-mono'} rows={7} value={text} onChange={e => setText(e.target.value)}
        placeholder={scene ? t('每行一个镜头，用竖线分隔画面和对白。可先选中画布上的文本再打开这里。') : t('每行一场，按时间顺序填写。')} />
      <div className="flex flex-wrap items-center gap-3">
        <span className={digits}>{lines.length} / {count}</span>
        <span className={hint}>{scene ? t('每镜画面最多 1800 字，对白最多 300 字。') : t('每行一场，按时间顺序填写。')}</span>
        <Button className="ml-auto" disabled={!valid} onClick={apply}>{scene ? t('替换分镜') : t('应用大纲')}</Button>
      </div>
    </>}
  </div>
}

function FullScript({ data, patch }: { data: Episode; patch: Patch }) {
  const t = useT()
  const text = data.importDraft
  const setText = (importDraft?: string) => patch({ importDraft })
  const template = data.scenes.map(scene => scene.shots.map(s =>
    s.action.replace(/[|｜]/g, ' ').replace(/\r?\n/g, ' ') + ' | ' + dialogueText(data, s).replace(/\r?\n/g, ' ')).join('\n')).join('\n\n')
  const scenes = text == null ? undefined : importEpisodeScript(data, text)
  const total = data.scenes.reduce((sum, s) => sum + s.shots.length, 0)
  return <section className="space-y-3 border-t border-line pt-3">
    <div className="flex flex-wrap gap-2">
      <Button variant="outline" onClick={() => setText(text == null ? '' : undefined)}>{text == null ? t('导入全剧脚本') : t('取消')}</Button>
      <Button variant="outline" onClick={() => downloadBlob(new Blob([template], { type: 'text/plain;charset=utf-8' }), (data.title.trim() || 'episode') + '.txt')}>
        <Download />{t('分场脚本')} · TXT
      </Button>
    </div>
    {text != null && <>
      <label className={hint + ' block'}>{t('每行一镜，用竖线分隔画面和对白。按现有场次顺序替换，保留时长和运镜。')}
        <Textarea className={field + ' mt-2 font-mono'} rows={9} value={text} onChange={ev => setText(ev.target.value)} />
      </label>
      <div className="flex flex-wrap items-center gap-3">
        <span className={digits}>{readScript(text).length} / {total}</span>
        <span className={hint}>{t('每镜画面最多 1800 字，对白最多 300 字。')}</span>
        <Button disabled={!scenes} className="ml-auto" onClick={() => {
          if (!scenes) return
          patch({ scenes, importDraft: undefined })
        }}>{t('替换分镜')}</Button>
      </div>
    </>}
  </section>
}

type SceneProps = { data: Episode; index: number; edit: (p: Partial<Scene>) => void }
function Script({ data, index, edit, patch, start, working }: SceneProps & { patch: Patch; start: number; working: (v: boolean) => void }) {
  const t = useT()
  const s = data.scenes[index]
  const members = sceneReferences(data, s).cast
  const checks = continuityChecks(data, s)
  const articles = useRef<(HTMLElement | null)[]>([])
  const [measuring, setMeasuring] = useState(false)
  const [measured, setMeasured] = useState<Record<number, ShotDialogueMeasurement>>({})
  const [measureErr, setMeasureErr] = useState('')
  const canMeasure = !!data.dubbing && distinctCast(data) && s.shots.some(sh => !!shotCue(data, sh))
  const adjustableCount = Object.entries(measured).filter(([idx, m]) => s.shots[Number(idx)] && s.shots[Number(idx)].seconds !== m.recommendedSeconds).length
  async function measureAll() {
    if (measuring || !canMeasure) return
    setMeasuring(true)
    setMeasureErr('')
    working(true)
    const next: Record<number, ShotDialogueMeasurement> = {}
    try {
      for (let i = 0; i < s.shots.length; i++) {
        if (!shotCue(data, s.shots[i])) continue
        const res = await measureShotDialogue(data, s.shots[i])
        if (res) next[i] = res
      }
      setMeasured(next)
    } catch (e) {
      setMeasureErr(e instanceof Error ? e.message : t('对白测算失败'))
    } finally {
      setMeasuring(false)
      working(false)
    }
  }
  function alignAllSeconds() {
    if (!adjustableCount) return
    edit({
      shots: s.shots.map((sh, i) => measured[i] ? { ...sh, seconds: measured[i].recommendedSeconds } : sh),
    })
  }
  function move(from: number, to: number) {
    const shots = s.shots.slice()
    shots.splice(to, 0, ...shots.splice(from, 1))
    edit({ shots })
  }
  let clock = start
  return <div className="space-y-4">
    <section className={card + ' space-y-3'}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="mr-auto text-base font-semibold">{t('场次')} {pad(index + 1)}</span>
        <MapPin size={15} className="text-mute" />
        <div className="max-w-[50%]"><FilmSelect label={t('场景')} value={s.location} onChange={location => edit({ location })}
          options={data.sets.map((set, i) => [set.id, set.name || t('场景') + ' ' + pad(i + 1)])} /></div>
      </div>
      {!!data.cast.length && <div className="flex flex-wrap items-center gap-2">
        <span className={hint}>{t('出镜角色')}</span>
        {data.cast.map((r, i) => {
          const on = !s.excluded.includes(r.id)
          return <button key={r.id} aria-pressed={on} className="inline-flex max-w-full items-center gap-1 rounded-full border border-line px-3 py-1 text-xs aria-pressed:border-mark/40 aria-pressed:bg-lime/15"
            onClick={() => edit({ excluded: on ? [...s.excluded, r.id] : s.excluded.filter(id => id !== r.id) })}>
            {on && <Check size={12} />}<span className="truncate">{r.name || t('角色') + ' ' + pad(i + 1)}</span>
          </button>
        })}
      </div>}
      <Textarea className={field} rows={2} maxLength={600} aria-label={t('本场剧情')} placeholder={t('本场剧情')} value={s.beat} onChange={e => edit({ beat: e.target.value })} />
      <Input className={field} maxLength={420} placeholder={t('接戏备注，例如左手拿着上一场的信')} value={s.notes} onChange={e => edit({ notes: e.target.value })} />
      <Writer data={data} index={index} patch={patch} working={working} />
    </section>
    <div className="flex flex-wrap items-center gap-2 text-xs">
      <span className="mr-auto font-semibold">{t('连戏检查')}</span>
      {canMeasure && <Button type="button" size="sm" variant="outline" disabled={measuring} onClick={measureAll}>
        {measuring ? <LoaderCircle size={13} className="animate-spin" /> : <AudioLines size={13} />}
        {measuring ? t('测算中') : t('实测对白节奏')}
      </Button>}
      {adjustableCount > 0 && <Button type="button" size="sm" onClick={alignAllSeconds}>
        <Check size={13} />{t('一键对齐秒数')} ({adjustableCount})
      </Button>}
      {checks.map((check, i) => {
        const warn = Object.values(check).some(Boolean)
        return <button key={i} className={'inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 font-mono hover:border-mark ' +
          (warn ? 'border-orange-400/35 bg-orange-400/10 text-orange-700 dark:text-orange-300' : 'border-line bg-sheet text-mark')}
          aria-label={t('镜头') + ' ' + pad(i + 1)} onClick={() => articles.current[i]?.scrollIntoView({ block: 'center' })}>
          <span className="size-1.5 rounded-full bg-current" />{pad(i + 1)}
        </button>
      })}
    </div>
    {measureErr && <p role="alert" className="text-xs text-hot">{measureErr}</p>}
    {s.shots.map((shot, i) => {
      const change = (changes: Partial<EpisodeShot>) => edit({ shots: s.shots.map((item, j) => j === i ? { ...item, ...changes } : item) })
      const warn = checks[i]
      const probe = measured[i]
      const selected = shot.castIds ?? members.map(r => r.id)
      const at = clock
      clock += shot.seconds
      return <article key={i} data-film-shot={i} ref={el => { articles.current[i] = el }} className={card + ' space-y-2.5 focus-within:border-mark/60'}>
        <header className="flex flex-wrap items-center gap-1">
          <h4 className="mr-auto flex items-center gap-2 text-sm font-semibold">{t('镜头')} {pad(i + 1)} <span className={digits + ' text-mute'}>{timecode(at)}</span></h4>
          <Button variant="ghost" size="icon" aria-label={t('上移镜头')} disabled={!i} onClick={() => move(i, i - 1)}><ArrowUp /></Button>
          <Button variant="ghost" size="icon" aria-label={t('下移镜头')} disabled={i === s.shots.length - 1} onClick={() => move(i, i + 1)}><ArrowDown /></Button>
          <Button variant="ghost" size="icon" aria-label={t('删除镜头')} disabled={s.shots.length <= 2}
            onClick={() => edit({ shots: s.shots.filter((_, j) => i !== j) })}><Trash2 /></Button>
        </header>
        <ShotControls shot={shot} index={i} change={change} />
        {!!members.length && <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <span className="mr-1 text-mute">{t('本镜出镜')}</span>
          {members.map(r => {
            const active = selected.includes(r.id)
            const img = board().get(characterImage(r, shot))
            return <button key={r.id} aria-pressed={active}
              className="inline-flex max-w-full items-center gap-1 rounded-full border border-line px-2 py-1 aria-pressed:border-mark/50 aria-pressed:bg-lime/15"
              onClick={() => change({ castIds: members.filter(a => a === r ? !active : selected.includes(a.id)).map(a => a.id) })}>
              {img?.kind === 'image' && <img src={imageSrc(img.url, 128, img.remoteUrl)} alt="" className="size-5 shrink-0 rounded-full object-cover" />}
              <span className="truncate">{r.name || t('角色') + ' ' + pad(data.cast.indexOf(r) + 1)}</span>
              {active && <Check size={12} />}
            </button>
          })}
          {!members.some(r => selected.includes(r.id)) && <span className="text-mark">{t('空镜')}</span>}
          {shot.castIds && <button className="ml-auto text-mute hover:text-mark" onClick={() => change({ castIds: undefined })}>{t('沿用本场')}</button>}
        </div>}
        <Textarea rows={2} className={field} maxLength={ACTION_LIMIT} aria-label={t('画面与动作')} placeholder={t('画面与动作')} value={shot.action} onChange={e => change({ action: e.target.value })} />
        <DialogueEditor data={data} shot={shot} change={change} />
        {probe && <div className={'flex flex-wrap items-center gap-2 rounded-md border px-2.5 py-1.5 text-xs ' +
          (!probe.fitsCurrent ? 'border-orange-400/50 bg-orange-400/10 text-orange-700 dark:text-orange-300' : 'border-line bg-panel text-mute')}>
          <span className="font-mono tabular-nums">{t('实测')} {probe.speechSeconds}s / {shot.seconds}s · {t('建议')} {probe.recommendedSeconds}s</span>
          {probe.recommendedSeconds !== shot.seconds && <button type="button" className="ml-auto font-medium text-mark hover:underline"
            onClick={() => change({ seconds: probe.recommendedSeconds })}>{t('对齐')} {probe.recommendedSeconds}s</button>}
        </div>}
        <ContinuityNotes check={warn} language={data.language} />
      </article>
    })}
    <Button className="w-full border-dashed" variant="outline" disabled={s.shots.length >= MAX_SHOTS || data.scenes.reduce((n, scene) => n + scene.shots.length, 0) >= MAX_TAKES} onClick={() => edit({ shots: [...s.shots, { ...emptyShot(), seconds: 10 }] })}>
      <Plus />{t('添加镜头')}
    </Button>
  </div>
}

function ContinuityNotes({ check, language }: {
  check: ReturnType<typeof continuityChecks>[number]
  language: Episode['language']
}) {
  const t = useT()
  const notes = [
    check.reference && t('缺少角色或场景参考图，跨镜头外观可能变化。'),
    check.unbound && t('每镜只选一位说话角色，台词中无需填写角色名。'),
    check.voice && t('说话角色未填写声线。'),
    check.language && t('请核对台词语言') + ' · ' + languages[language],
    check.speaker && t('说话人未出镜，请核对姓名或确认是画外音。'),
    check.replaced && t('替换视频后需手动核对衔接。'),
    check.crowded && t('单镜角色超过 3 人，建议拆为正反打以提高面部一致性。'),
  ].filter(Boolean)
  return notes.length ? <p className="text-xs leading-5 text-orange-700 dark:text-orange-300">{notes.join(' ')}</p> : null
}

function KeyframeReview({ data, scene, status, focus, busy, working }: {
  data: Episode; scene: Scene; status: Status; focus: number; busy: boolean; working: (value: boolean) => void
}) {
  const t = useT()
  const locale = useLocale()
  const prefs = useStudioStore(s => s.prefs)
  const [checking, setChecking] = useState(false)
  const [failed, setFailed] = useState(false)
  const { frame, image, shot, ready, replacement } = status.rows[focus]
  const previous = status.rows[focus - 1]
  if (!frame || !image || !ready || replacement) return null
  const { question, inputs } = keyframeAudit(data, scene, shot, image.id,
    previous?.ready && !previous.replacement ? previous.image?.id : undefined, locale)
  const { get, elements } = board()
  // The canvas node is the record. Do not cache a parallel report in the episode.
  const audit = elements.find(el => el.kind === 'op' && el.tool === 'analyze_image' && el.args.question === question
    && el.inputs.length === inputs.length && el.inputs.every((l, i) => l.port === inputs[i].port && l.elementId === inputs[i].elementId)
    && !needsRun(el, get))
  const report = audit?.kind === 'op' && get(pickedOutput(audit, get))
  const candidates = opOutputs(frame, get).flatMap(id => {
    const el = get(id)
    return el?.kind === 'image' ? [el] : []
  })
  async function check() {
    setFailed(false)
    setChecking(true)
    working(true)
    try { await runTextNode('analyze_image', t('检查关键帧'), { task: 'describe', question }, inputs) }
    catch { setFailed(true) }
    finally { setChecking(false); working(false) }
  }
  return <div className="space-y-2">
    {candidates.length > 1 && <div className="flex flex-wrap items-center gap-2">
      <span className={hint}>{t('选用关键帧')}</span>
      {candidates.map((el, i) => <button key={el.id} disabled={busy} aria-pressed={el.id === image.id}
        className="overflow-hidden rounded-md ring-offset-2 ring-offset-sheet aria-pressed:ring-2 aria-pressed:ring-mark"
        onClick={() => studioActions.pickOutput(frame.id, el.id)}>
        <img src={imageSrc(el.url, 128, el.remoteUrl)} className="size-14 object-cover" alt={t('关键帧') + ' ' + pad(i + 1)} />
      </button>)}
    </div>}
    {report && report.kind === 'text' ? <details open className={card + ' text-[13px] leading-6'}>
      <summary className="cursor-pointer font-semibold">{t('关键帧连戏建议')}</summary>
      <p className="mt-1 whitespace-pre-wrap break-words">{report.text}</p>
    </details> : <Button variant="outline" size="sm" disabled={busy} onClick={check}>
      {checking ? <LoaderCircle className="animate-spin" /> : <Sparkles />}{t('检查关键帧')} · {costLabel(estimateTool('analyze_image', nodeDefaults(OP_BY_TOOL.analyze_image, prefs)))}
    </Button>}
    {failed && <p className="text-xs text-hot" role="alert">{t('关键帧检查失败，请查看图像解析节点。')}</p>}
  </div>
}

function Review({ monitor, data, index, edit, status, states, working, next, focus, setFocus }: SceneProps & { monitor: HTMLDivElement | null; focus: number; setFocus: (v: number) => void; status: Status; states: Status[]; working: (v: boolean) => void; next: () => void }) {
  const t = useT()
  const [compare, setCompare] = useState('')
  const [playing, setPlaying] = useState('')
  const [rendering, setRendering] = useState(false)
  const [auditing, setAuditing] = useState(false)
  const [capturingHandoff, setCapturingHandoff] = useState(false)
  const [sceneQa, setSceneQa] = useState('')
  const [error, setError] = useState('')
  const [stopping, setStopping] = useState(false)
  const stop = useRef(false)
  const scene = data.scenes[index]
  const row = status.rows[focus]
  const prevRow = focus > 0 ? status.rows[focus - 1] : undefined
  const { images, set, cast } = sceneReferences(data, scene, row.shot)
  const handoffImg = row.shot.handoffFrame ? board().get(row.shot.handoffFrame) : undefined
  const refs = [...images.flatMap(r => {
    const el = board().get(r.image)
    return el?.kind === 'image' ? [el] : []
  }), ...(handoffImg?.kind === 'image' ? [handoffImg] : [])]
  const previous = states.flatMap((s, i) => s.rows.flatMap((r, j) =>
    r.approved && r.video && (i < index || (i === index && j < focus))
      ? [{ key: pad(i + 1) + ' / ' + pad(j + 1), url: r.video.url, shot: r.shot, dialogue: dialogueText(data, r.shot), cue: r.cue, seconds: r.shot.seconds }] : []))
  const speaker = data.audio && !data.dubbing && row.shot.dialogue.trim() && resolveDialogue(data, row.shot, cast).actor
  const reference = speaker && previous.find(v => v.shot.dialogue.trim() && resolveDialogue(data, v.shot).actor?.id === speaker.id)
  const take = previous.find(v => v.key === compare)
  const checks = continuityChecks(data, scene)
  const pending = status.rows.filter(r => !r.done && !r.replacement && r.clip)
  const videos = visibleElements(board().elements).filter((el): el is VideoElement => el.kind === 'video' && filmAsset(el.url.split(/[?#]/)[0]))
  function replace(id: string) {
    setError('')
    setPlaying('')
    edit({ replacements: status.rows.map((r, i) => i === focus ? id : r.replacement ?? '') })
  }
  function applyHandoffFrame(frameId?: string) {
    const nextShots = scene.shots.map((sh, i) => i === focus ? { ...sh, handoffFrame: frameId } : sh)
    const nextPlan: Episode = { ...data, scenes: data.scenes.map((s, i) => i === index ? { ...s, shots: nextShots } : s) }
    const live = inspectScene(nextPlan, index, board().get, t)
    if (live.reusable && live.patches.every(p => !p?.el.locked)) {
      const updates = Object.fromEntries(live.patches.flatMap(p => p?.changed ? [[p.el.id, { inputs: p.inputs, args: p.args }]] : []))
      if (Object.keys(updates).length) board().updateMany(updates, { history: true })
    }
    edit({ shots: nextShots })
  }
  async function capturePreviousEndFrame() {
    if (busy || !prevRow?.video?.url || !row.frame) return
    setCapturingHandoff(true)
    working(true)
    setError('')
    try {
      const { blob, w, h } = await captureVideoFrame(normalizeMediaUrl(prevRow.video.url), 'last')
      const st = board()
      const asset = await uploadFile(blob, st.projectId, `sc${pad(index + 1)}-shot${pad(focus)}-last.jpg`)
      const size = sizeForNatural(w, h, 'image')
      const img: ImageElement = {
        id: st.newId(),
        kind: 'image',
        url: asset.url,
        naturalW: w,
        naturalH: h,
        x: row.frame.x - size.w - 40,
        y: row.frame.y,
        w: size.w,
        h: size.h,
        label: st.nextLabel('image'),
        name: `SC${pad(index + 1)}-${pad(focus)} · ${t('上一镜尾帧')}`,
        meta: { op: 'frame', sourceIds: [prevRow.video.id], createdAt: Date.now() },
        createdAt: Date.now(),
      }
      st.addElements([img], { select: false })
      applyHandoffFrame(img.id)
    } catch (e) {
      setError(e instanceof Error ? e.message : t('截取上一镜尾帧失败'))
    } finally {
      setCapturingHandoff(false)
      working(false)
    }
  }
  const busy = rendering || auditing || capturingHandoff || status.busy
  // Count a linked frame only once, even when it feeds two shots.
  const cost = (frames: boolean) => estimateFlow(board().elements,
    new Set(pending.flatMap(r => (frames ? r.frame : r.clip)?.id ?? [])))
  const frames = cost(true)
  useEffect(() => () => { stop.current = true }, [])
  async function render(only?: number, frame = false) {
    const session = board().session
    stop.current = false
    setStopping(false)
    setRendering(true)
    working(true)
    setError('')
    try {
      for (let i = 0; i < scene.shots.length; i++) {
        if (stop.current || board().session !== session || !ownsPlan(data)) break
        if (only != null && only !== i) continue
        const live = inspectScene(data, index, board().get, t)
        const current = live.rows[i]
        if (!live.synced || live.busy) break
        if (current.replacement || (only == null && (frame ? current.ready : current.done))) continue
        const op = frame ? current.frame : current.clip
        setFocus(i)
        setPlaying('')
        if (!op || !(await useStudioStore.getState().runOp(op.id))) {
          const failed = board().get(op?.id)
          throw new Error(failed?.kind === 'op' && failed.error || t('生成失败'))
        }
        if (session !== board().session) break
        board().saveSoon()
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : t('生成失败'))
    } finally { setRendering(false); working(false) }
  }
  function approve() {
    if (busy || !row.signature || (!row.approved && playing !== row.signature)) return
    edit({ approved: status.rows.map((r, i) => i === focus ? r.approved ? '' : r.signature : r.approved ? r.signature : '') })
    if (!row.approved) {
      const unreviewed = status.rows.findIndex((r, i) => i !== focus && !r.approved)
      if (unreviewed >= 0) setFocus(unreviewed)
    }
  }
  if (!status.synced) return <section className={card + ' space-y-4'}>
    <h3 className="flex items-center gap-2 text-sm font-semibold"><Workflow size={16} />{t('请先将本场脚本同步到画布。')}</h3>
    {scene.nodes.length > 0 && <p className={hint}>{t('同步后请复核受影响的镜头，其他场次的审核记录会保留。')}</p>}
    {scene.shots.map((shot, i) => {
      const stale = !status.reusable || status.patches[2 * i]?.changed || status.patches[2 * i + 1]?.changed
      return <div key={i} className="flex items-start gap-3 border-t border-line pt-3 text-xs">
        <b className={digits}>{pad(index + 1)}-{pad(i + 1)}</b>
        <span className="min-w-0 flex-1 break-words leading-5">{shot.action || t('待生成')}</span>
        {stale && <span className="rounded-md bg-lime/20 px-2 py-1 text-mark">{t('待同步')}</span>}
      </div>
    })}
  </section>
  const viewer = <div className="fp-viewer">
          {row.video && row.done ? <ReviewClip key={row.signature || row.video.url} className="max-h-[50dvh] w-full"
            src={row.video.url} data={data} seconds={row.shot.seconds} cue={row.cue} onPlay={ok => setPlaying(ok ? row.signature : '')} /> :
            row.image ? <img className="max-h-[50dvh] w-full object-contain" src={row.image.url} alt={t('关键帧')} /> :
              <div className="flex flex-col items-center gap-3 text-xs text-white/70">
                {busy ? <LoaderCircle className="animate-spin text-lime" /> : <MonitorPlay className="text-lime" />}
                {publicStatusText(row.frame?.statusText) || t('待生成')}
              </div>}
        </div>
  return <div className="space-y-4">
    <div className="flex flex-wrap items-center gap-2">
      {status.rows.map((r, i) => <button key={i} className="flex items-center gap-2 rounded-lg border border-line bg-sheet px-3 py-2 font-mono text-xs aria-pressed:border-mark aria-pressed:bg-lime/20"
        disabled={auditing} aria-pressed={focus === i} onClick={() => { setFocus(i); setError('') }}>
        {r.image && r.ready && <img alt="" className="h-9 w-10 rounded object-cover" src={imageSrc(r.image.url, 128, r.image.remoteUrl)} />}
        {r.approved ? <CircleCheck className="text-mark" size={14} /> : r.done ? <Film size={14} /> : <span className="size-2 rounded-full bg-faint/50" />}{pad(i + 1)}
      </button>)}
    </div>
    <div className="grid min-w-0 gap-4">
      <div className="min-w-0 space-y-2">
        {monitor ? createPortal(viewer, monitor) : viewer}
        <KeyframeReview key={row.image?.id ?? focus} data={data} scene={scene} status={status} focus={focus} busy={busy}
          working={value => { setAuditing(value); working(value) }} />
        {!!previous.length && <label className="block text-xs text-mute">{t('对照已审核镜头')}
          <FilmSelect label={t('对照已审核镜头')} value={take?.key ?? ''} onChange={setCompare}
            options={[[ '', t('选择镜头') ], ...previous.slice().reverse().map((r): [string,string] => [r.key, r.key + ' ' + r.dialogue.slice(0, 36)])]} />
        </label>}
        {reference && <Button size="sm" variant="outline" onClick={() => setCompare(reference.key)}>
          <MonitorPlay />{t('对照同角色原声')} · {reference.key}
        </Button>}
        {take && <ReviewClip className="max-h-64 w-full rounded-lg bg-black" key={take.key} src={take.url} data={data} seconds={take.seconds} cue={take.cue} />}
      </div>
      <div className={card + ' space-y-3'}>
        <div className="flex items-center gap-2 text-sm font-semibold">{t('镜头')} {pad(focus + 1)}
          <span className={digits + ' ml-auto text-mute'}>{languages[data.language]} · {row.shot.seconds}s</span>
        </div>
        <ContinuityNotes check={checks[focus]} language={data.language} />
        <p className="whitespace-pre-wrap break-words text-[13px] leading-6">{row.shot.action}</p>
        {row.shot.dialogue && <p className="break-words rounded-md bg-panel p-3 text-[13px]">{dialogueText(data, row.shot)}</p>}
        <div className="flex flex-wrap gap-2">
          {refs.map(ref => <img key={ref.id} src={imageSrc(ref.url, 128, ref.remoteUrl)} className="size-14 rounded-md object-cover" alt={ref.name || t('参考图')} />)}
        </div>
        <p className={hint}>{[set.name, ...cast.map(r => [r.name, data.dubbing ? voiceName(r.voiceId || '') : r.voice].filter(Boolean).join(' · ')), scene.notes].filter(Boolean).join(' / ')}</p>
        <div className="flex flex-wrap gap-2">
          <label className={hint + ' w-full'}>{t('替换为画布视频')}
            <FilmSelect label={t('替换为画布视频')} disabled={busy} value={row.replacement || ''} onChange={replace}
              options={[[ '', t('使用生成结果') ],
                ...(row.replacement && !videos.some(v => v.id === row.replacement) ? [[row.replacement, t('视频加载失败')] as [string, string]] : []),
                ...videos.map((v): [string, string] => [v.id, (v.name || v.label || v.id) + (v.duration ? ' · ' + v.duration + 's' : '')])]} />
          </label>
          {row.replacement && <p className={hint}>{t('保留替换视频的原声。修改剧本后请重新核对。')}</p>}
          {!row.replacement && [row.frame, row.clip].map((op, i) => op && <Button key={op.id} variant="outline" size="sm" disabled={busy}
            onClick={() => render(focus, !i)}><RefreshCw />{i ? t('生成视频') : t('关键帧')} · {costLabel(estimateOpRun(op, board().get))}</Button>)}
          {!row.replacement && row.frame && prevRow?.video?.url && <Button variant="outline" size="sm" disabled={busy}
            onClick={capturePreviousEndFrame}>
            {capturingHandoff ? <LoaderCircle className="animate-spin" /> : <Scissors />}
            {capturingHandoff ? t('正在截取尾帧') : t('抽上一镜尾帧作参考')}
          </Button>}
          {!row.replacement && row.shot.handoffFrame && <Button variant="ghost" size="sm" disabled={busy}
            onClick={() => applyHandoffFrame(undefined)}>
            {t('移除尾帧参考')}
          </Button>}
        </div>
        {row.shot.handoffFrame && <p className="text-xs text-mark">{t('已绑定上一镜尾帧')}</p>}
        <p className={hint}>{row.done && !row.local ? t('请使用已保存到本平台的视频。') : !row.match ? t('素材时长与镜头设定不符') :
          t('播放后核对人物、场景、语言和声线，再确认本镜。')}</p>
        <Button variant={row.approved ? 'outline' : 'default'} disabled={busy || !row.signature || (!row.approved && playing !== row.signature)}
          onClick={approve}><Check />{row.approved ? t('撤销审核') : t('确认本镜')}</Button>
      </div>
    </div>
    {error && <p role="alert" className="text-sm text-hot">{error}</p>}
    <div className="flex flex-wrap items-center gap-3 [&>button]:h-auto [&>button]:min-h-[35px] [&>button]:max-w-full [&>button]:whitespace-normal">
      {rendering ? <Button variant="outline" disabled={stopping} onClick={() => { stop.current = true; setStopping(true) }}><Pause />{t('本镜完成后暂停')}</Button> :
        pending.length > 0 && <>
          {!!frames.toRun.length && <Button variant="outline" disabled={busy} onClick={() => render(undefined, true)}>
            <Picture />{t('先生成本场关键帧')} · {costLabel(frames)}
          </Button>}
          <Button disabled={busy} onClick={() => render()}><Film />{t('生成本场剩余镜头')} · {costLabel(cost(false))}</Button>
        </>}
      {busy && <span className={hint}>{publicStatusText(row.frame?.status === 'running' ? row.frame.statusText : row.clip?.statusText)}</span>}
      {status.rows.filter(r => r.ready && r.image).length >= 2 && <Button variant="outline" size="sm" disabled={busy} onClick={async () => {
        const readyImgs = status.rows.flatMap(r => r.ready && r.image ? [r.image.id] : [])
        const { args, inputs } = sceneConsistencyAudit(readyImgs)
        setError('')
        setAuditing(true)
        working(true)
        try {
          const summary = await runQaSetNode(t('整场连戏质检') + ' · SC ' + pad(index + 1), args, inputs)
          if (summary) setSceneQa(summary)
        } catch {
          setError(t('整场连戏质检失败'))
        } finally {
          setAuditing(false)
          working(false)
        }
      }}>
        <Sparkles />{t('整场连戏质检')}
      </Button>}
      {status.approved && <Button onClick={next}>{t('下一步')}<ChevronRight /></Button>}
    </div>
    {sceneQa && <div className={card + ' text-xs leading-5'}>
      <strong className="mr-2">{t('整场连戏质检')}</strong>{sceneQa}
    </div>}
  </div>
}

function exportStage(text: string | undefined, t: (key: string) => string) {
  if (!text) return t('排队中')
  const shot = /^(角色配音|口型同步) · 第 (\d+) 镜 · (\d+ \/ \d+)$/.exec(text)
  if (shot) return [t(shot[1]), t('镜头') + ' ' + shot[2], shot[3]].join(' · ')
  const count = /^(转码|声纹与口型) (\d+ \/ \d+)$/.exec(text)
  return count ? t(count[1]) + ' ' + count[2] : t(text)
}

function Delivery({ monitor, data, states, starts, seconds, jump, working, patch }: { monitor: HTMLDivElement | null; patch: Patch; data: Episode; states: Status[]; starts: number[]; seconds: number; jump: (i: number) => void; working: (v: boolean) => void }) {
  const t = useT()
  const [posting, setPosting] = useState(false)
  const [error, setError] = useState('')
  const id = data.master?.id
  const query = useQuery({
    queryKey: ['episode-export', board().projectId, id], queryFn: ({ signal }) => getFlowRun(id!, signal), enabled: !!id,
    refetchInterval: q => (q.state.error && q.state.fetchFailureCount >= 3) ? false : (q.state.error || ['running', 'queued'].includes(q.state.data?.status ?? '') ? 3000 : false),
    refetchIntervalInBackground: false,
  })
  const item = query.data?.items[0]
  const url = item?.final?.find(v => v.kind === 'video')?.url
  const pending = !!id && (query.isLoading || ['running', 'queued'].includes(query.data?.status ?? ''))
  const rows = states.flatMap(s => s.rows)
  const finish = dialogueFinish(data, rows)
  const menu = useVoiceMenu()
  const canSync = !!menu.data?.sync
  const signature = masterSignature(rows, finish, data.mix, {
    speechModel: data.speechModel,
    lipsyncModel: data.lipsyncModel,
    dubbingLipsync: data.dubbingLipsync,
  })
  const [uploading, setUploading] = useState(false)
  const unavailable = !!finish.guides && (!menu.data?.available || !menu.data.voices[data.language]?.length)
  const blocked = uploading || (!!finish.sync && finish.lines.length > 0 && (!canSync || !!finish.error || unavailable))
  const next = states.findIndex(s => !s.approved || !s.complete || s.busy)
  const limits = seconds > 3600 || rows.length > MAX_TAKES
  async function submit() {
    const id = board().filmId
    const session = board().session
    setPosting(true)
    working(true)
    setError('')
    try {
      await board().save()
      if (session !== board().session || !ownsPlan(data)) return
      const payload = episodeExport(data, board().projectId!, board().get, t)
      const result = await createFlowRun(payload)
      const target = id && board().get(id)
      if (session === board().session && target && target.kind === 'film') {
        writePlan(target.id, data, { master: { id: result.id, signature } })
      }
    } catch (e) { setError(e instanceof Error ? t(e.message) : t('短剧合成失败')) } finally {
      working(false)
      setPosting(false)
    }
  }
  return <section className={card + ' space-y-5'}>
    <header className="flex flex-wrap items-center gap-3">
      <div className="mr-auto">
        <h2 className="text-lg font-semibold">{data.title || t('未命名短剧')}</h2>
        <p className={hint}>{timecode(seconds)} · {rows.length} {t('镜头')} · {data.ratio} · {languages[data.language]} · MP4 · H.264 / AAC · {data.dubbing ? t('固定旁白') : data.audio ? t('同期对白') : t('静音')}{data.subtitles ? ' · ' + t('对白字幕') : ''}</p>
      </div>
      <Button disabled={next !== -1 || limits || pending || posting || blocked} onClick={submit}>{pending || posting ? <LoaderCircle className="animate-spin" /> : <Film />}{t('导出本集')}</Button>
    </header>
    {(posting || pending) && <div className="sticky top-0 z-10 space-y-2 rounded-lg border border-line bg-sheet p-3 text-xs shadow-sm" role="status">
      <div className="flex items-center gap-2"><LoaderCircle className="size-4 animate-spin" />
        <span className="min-w-0 flex-1">{posting ? t('正在提交') : exportStage(item?.progress?.text, t)}</span>
        {item?.progress && !posting && <strong className="tabular-nums">{item.progress.pct}%</strong>}
      </div>
      <progress className="block h-1.5 w-full accent-mark" max={100} value={posting ? undefined : item?.progress?.pct} />
    </div>}
    <div className="grid grid-cols-4 gap-2 sm:grid-cols-6">
      {states.map((s, i) => <button key={i} className="flex flex-col items-center gap-1 rounded-lg border border-line p-2 text-xs hover:border-mark aria-pressed:border-mark/30 aria-pressed:bg-lime/20"
        aria-pressed={s.approved} onClick={() => jump(i)}>
        <span className="flex items-center gap-1 font-mono">{s.approved && <Check size={13} />}{pad(i + 1)}</span>
        <span className={digits + ' text-mute'}>{s.rows.filter(r => r.approved).length}/{s.rows.length}</span>
      </button>)}
    </div>
    {(data.dubbing || (finish.sync && finish.lines.length > 0)) && (
      <FilmAudioModels data={data} patch={patch} locked={pending || posting} />
    )}
    {finish.lines.length > 0 && <DialogueFinishing finish={finish} available={canSync} menu={menu.data} language={data.language} onUploading={setUploading} locked={pending || posting}
      reviewed={next < 0} change={sync => patch({ sync })} />}
    <EpisodeMixPanel mix={data.mix} states={states} starts={starts} seconds={seconds} locked={pending || posting}
      change={mix => patch({ mix })} onUploading={setUploading} />
    {unavailable && <p className="text-xs text-hot" role="alert">{t('固定配音服务不可用')}</p>}
    {limits && <p className="text-xs text-hot">{t('每部最多 450 镜，时长不超过 60 分钟。')}</p>}
    {next >= 0 && <Button variant="outline" onClick={() => jump(next)}>{t('请先审核全部镜头')} · {pad(next + 1)}<ArrowRight /></Button>}
    {seconds !== TARGET && <p className={hint}>{t('按实际时长导出，不会自动补足 30 分钟。')}</p>}

    {(error || query.isError || item?.error || query.data?.error) && <p role="alert" className="text-sm text-hot">{error || t(item?.error || query.data?.error || '短剧合成失败')}</p>}
    {url && <div className="space-y-3">
      {signature !== data.master?.signature && <p className={hint}>{t('这是上一次导出的版本。')}</p>}
      {monitor ? createPortal(<video controls preload="metadata" className="mb-5 w-full" src={normalizeMediaUrl(url)} />, monitor) :
        <video controls preload="metadata" className="max-h-[35dvh] w-full rounded-lg bg-black" src={normalizeMediaUrl(url)} />}
      <Button asChild variant="outline"><a href={normalizeMediaUrl(url)} download={[data.title.trim() || 'episode', data.episodeName].filter(Boolean).join('-') + '.mp4'}><Download />{t('下载成片')}</a></Button>
    </div>}
  </section>
}

const sections = ['项目', '角色', '场景', '道具', '分场大纲'] as const
function readCursor(key: string) {
  try { return JSON.parse(localStorage.getItem(key) || '{}') ?? {} } catch { return {} }
}

function ownsPlan(data: Episode) {
  const film = findFilm(board())
  return film && (film.plan === data || film.chapters?.includes(data))
}

type FilmView = { film: FilmElement }
export function EpisodeStudio({ film }: FilmView) {
  const scope = useBoardStore(s => s.draftScope || s.projectId)
  const key = 'film:chapter:' + scope + ':' + film.id
  const [cursor, setChapter] = useState(() => {
    try { return Number(localStorage.getItem(key)) } catch { return 0 }
  })
  const plans = [film.plan, ...film.chapters ?? []]
  const part = Number.isInteger(cursor) && cursor >= 0 ? Math.min(cursor, plans.length - 1) : 0
  function select(i: number) {
    setChapter(i)
    try { localStorage.setItem(key, String(i)) } catch { /* view preference */ }
  }
  function add() {
    const st = board()
    if (st.get(film.id) !== film || st.teamRole === 'viewer' || st.loading) return
    st.updateElement(film.id, { chapters: [...plans.slice(1), nextEpisode(plans[part], st.get)] }, { history: true })
    st.saveSoon()
    select(plans.length)
  }
  return <EpisodeWorkspace key={part} film={film} series={{ part, plans, select, add }} />
}

function EpisodeWorkspace({ film, series }: FilmView & { series: Series }) {
  const t = useT()
  const { part, plans } = series
  const data = plans[part]
  const elements = useBoardStore(s => s.elements)
  const saveFailed = useBoardStore(s => s.saveFailed)
  const saving = useBoardStore(s => s.dirty || s.saving)
  useEngineStore(s => s.models)
  const scope = useBoardStore(s => s.draftScope || s.projectId)
  const key = 'film:cursor:' + scope + ':' + film.id + (part ? ':' + part : '')
  const [saved] = useState(() => readCursor(key))
  const [section, setSection] = useState<number>(Number.isInteger(saved.section) && sections[saved.section] ? saved.section : 0)
  const [cursor, setIndex] = useState(() => Math.max(0, data.scenes.findIndex(s => s.id === saved.scene)))
  const index = Math.min(cursor, data.scenes.length - 1)
  const [shot, setFocus] = useState<number>(Number.isInteger(saved.shot) && saved.shot >= 0 ? saved.shot : 0)
  const focus = Math.min(shot, data.scenes[index].shots.length - 1)
  const [stage, setStage] = useState<Stage>(['setup', 'book', 'blocking', 'script', 'review', 'export'].includes(saved.stage)
    ? saved.stage : data.master ? 'export' : 'setup')
  const [busy, setBusy] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [issue, setIssue] = useState('')
  const states = useMemo(() => {
    const map = new Map(elements.map(el => [el.id, el]))
    return data.scenes.map((_, i) => inspectScene(data, i, id => map.get(id), t))
  }, [elements, data, t])
  const status = states[index]
  const current = data.scenes[index]
  const seconds = states.reduce((n, s) => n + s.seconds, 0)
  const reviewed = states.reduce((n, s) => n + s.reviewed, 0)
  const count = states.reduce((n, s) => n + s.rows.length, 0)
  const starts: number[] = []
  states.forEach((s, i) => starts.push(i ? starts[i - 1] + states[i - 1].seconds : 0))
  const patch: Patch = changes => writePlan(film.id, data, changes)
  function edit(changes: Partial<Scene>) {
    if (changes.shots && current.replacements && (changes.shots.length !== current.shots.length || changes.shots.some((v, i) => current.shots.indexOf(v) !== -1 && current.shots.indexOf(v) !== i))) {
      changes.replacements = changes.shots.map(v => current.replacements?.[current.shots.indexOf(v)] ?? '')
    }
    patch({ scenes: data.scenes.map((s, i) => i === index ? { ...s, ...changes } : s) })
  }
  const lock = setBusy
  const content = useRef<HTMLDivElement>(null)
  const [refId, choose] = useState<string>(saved.refId ?? '')
  const [book, show] = useState<ScriptPage>(scriptPages.includes(saved.book) ? saved.book : '时长仪表')
  useEffect(() => {
    try { localStorage.setItem(key, JSON.stringify({ stage, section, scene: current.id, shot: focus, book, refId })) } catch { /* view only */ }
  }, [key, stage, section, current.id, focus, book, refId])
  const report = useMemo(() => episodeReport(data), [data])
  const lib = collection(data, section === 1 ? 'cast' : section === 3 ? 'props' : 'sets', refId, choose, patch)
  const library = stage === 'setup' && section > 0 && section < 4
  const steps = [
    ['setup', t('项目'), Clapperboard, 0], ['setup', t('角色设定集'), Users, 1], ['setup', t('美术设定集'), Palette, 2],
    ['book', t('剧本'), BookOpen, 0], ['blocking', t('场面调度'), MapPin, 0], ['script', t('分镜'), Film, 0],
    ['review', t('逐镜审核'), MonitorPlay, 0], ['export', t('成片导出'), ListVideo, 0],
  ] as const
  const currentStep = stage === 'setup' ? (section === 4 ? 0 : Math.min(2, section)) : steps.findIndex(s => s[0] === stage)
  function switchEpisode(i: number) {
    if (busy || part === i) return
    const dest = 'film:cursor:' + scope + ':' + film.id + (i ? ':' + i : '')
    try { localStorage.setItem(dest, JSON.stringify({ ...readCursor(dest), stage, section, book, refId })) } catch { /* view only */ }
    series.select(i)
  }
  function navigate(n: number) {
    const [to,,, panel] = steps[n]
    if (to === 'setup') setSection(panel)
    go(to)
  }
  function go(to: Stage, i = index) {
    setIssue('')
    setDeleting(false)
    if (i !== index) {
      setFocus(Math.max(0, states[i]?.rows.findIndex(r => !r.approved) ?? 0))
      const scene = data.scenes[i]
      if (scene?.nodes.length) board().focus(scene.nodes)
    }
    setIndex(i)
    setStage(to)
    if (content.current) content.current.scrollTop = 0
  }
  function jump(i: number) {
    go(states[i].synced ? 'review' : 'script', i)
  }
  function sync() {
    if (status.synced) { go('review'); return }
    if (busy || !status.complete || status.missing || status.busy) return
    let nodes = current.nodes
    if (status.reusable && status.patches.every(p => !p?.el.locked)) {
      board().updateMany(Object.fromEntries(status.patches.flatMap(p => p?.changed ? [[p.el.id, { inputs: p.inputs, args: p.args }]] : [])), { history: true })
    } else {
      nodes = studioActions.applyRecipe(status.recipe, { inputIds: status.ids, slotIds: status.slots })
      if (!nodes.length) { setIssue(t('请检查分镜脚本')); return }
    }
    writePlan(film.id, data, { scenes: data.scenes.map(s => s === current ? { ...s, nodes, sources: status.sources } : s) }, true)
    const expanded = nodes.filter(id => {
      const node = board().get(id)
      return node?.kind === 'op' && node.collapsed
    })
    if (expanded.length) board().updateMany(Object.fromEntries(expanded.map(id => [id, { collapsed: false }])))
    board().setSelection([])
    board().focus(nodes)
    go('review')
  }
  const weak = stage === 'script' && continuityChecks(data, current).some(check => check.reference)
  const active = current.shots[focus]
  const [params, setParams] = useSearchParams()
  function returnToBoard() {
    if (params.has('video')) {
      const next = new URLSearchParams(params)
      next.delete('video')
      setParams(next, { replace: true })
    }
    closeFilm()
  }
  const [monitor, setMonitor] = useState<HTMLDivElement | null>(null)
  const paperRef = useRef<HTMLElement>(null)
  useEffect(() => {
    if (stage === 'book' && book !== '时长仪表') {
      paperRef.current?.querySelector('.fp-beat[aria-current=true]')?.scrollIntoView({ block: 'nearest' })
    }
  }, [stage, book, index, focus])
  function chooseShot(i: number, j: number) {
    if (busy) return
    if (stage !== 'script') jump(i)
    setFocus(j)
    requestAnimationFrame(() => content.current?.querySelector('[data-film-shot="' + j + '"]')?.scrollIntoView({ block: 'start' }))
  }
  return <>
    <header data-film-desk="" className="production-bar">
      <div className="flex shrink-0 items-center gap-1">
        <FilmSelect label={t('分集')} value={String(part)} options={plans.map((e, i) => [String(i), 'EP ' + pad(i + 1) + '　' + (e.episodeName || e.title || t('未命名短剧'))])}
          disabled={busy} onChange={value => switchEpisode(Number(value))} />
        <Button size="icon" variant="ghost" disabled={busy} title={t('继承本集设定')} aria-label={t('新增剧集')} onClick={series.add}><Plus /></Button>
      </div>
      <nav>{steps.map(([, label, Icon], n) =>
        <button key={n} disabled={busy} aria-current={currentStep === n} onClick={() => navigate(n)}><Icon size={15} />{label}</button>)}</nav>
      <div className="ml-auto flex shrink-0 items-center gap-1">
        <Button asChild variant="ghost" size="icon" title={t('影视制作')}>
          <a href="/skills?tab=system&category=film" target="_blank" rel="noopener noreferrer" aria-label={t('影视制作') + ' · ' + t('技能市场')}><Library /></a>
        </Button>
        <Button variant="secondary" className="film-return" onClick={returnToBoard} disabled={busy} aria-label={t('返回画布')}>
          <ArrowLeft />{t('返回画布')}
        </Button>
      </div>
    </header>
    <section ref={paperRef} data-film-desk="" className="production-paper" key={stage + section + book}>
      {stage === 'setup' && (library ? <Designs lib={lib} part={part} switchArt={setSection} disabled={busy} /> :
        <Overview {...series} select={switchEpisode} add={() => { if (!busy) series.add() }} />)}
      {stage === 'book' && <ScriptBook {...series} select={switchEpisode} report={report} page={book} show={show} active={active} pick={r => { go('book', r.i); setFocus(r.j); if (book === '时长仪表') show('分集剧本') }} />}
      {stage === 'blocking' && <div className="fp-spread">
        <div className="fp-heading"><div><small>EP {pad(part + 1)}　/　SC {pad(index + 1)}</small><h1>{current.beat || t('场面调度')}</h1></div></div>
        <Staging data={data} index={index} edit={edit} mode="floor" />
      </div>}
      {(stage === 'script' || stage === 'review' || stage === 'export') && <div className="fp-spread fp-screen">
        <div className="fp-heading">
          <div><small>EP {pad(part + 1)}　/　{stage === 'export' ? data.ratio : 'SC ' + pad(index + 1)}</small>
            <h1>{stage === 'export' ? data.episodeName || data.title || t('成片导出') : current.beat || t('分镜')}</h1>
          </div>
          <small>{stage === 'export' ? timecode(seconds) : timecode(starts[index]) + '　/　' + timecode(starts[index] + status.seconds)}</small>
        </div>
        <div ref={setMonitor} />
        {(stage !== 'review' || !status.synced) &&
          <Storyboard data={data} report={report} states={states} scene={stage === 'export' ? undefined : index}
            active={stage === 'export' ? undefined : active} pick={r => chooseShot(r.i, r.j)} />}
      </div>}
    </section>
    <aside data-film-desk="" className="film-desk" aria-label={t('影视工作台')}>
      <header>
        <strong className="mr-auto truncate">{stage === 'book' ? t(book) : steps[currentStep][1]}</strong>
        {saveFailed ? <Button variant="outline" size="sm" onClick={() => board().save().catch(() => {})}>{t('重试')}</Button>
          : <span className="flex shrink-0 items-center gap-1 text-xs text-mute">{!saving && <Check size={14} />}{saving ? t('保存中') : t('已保存')}</span>}
      </header>
      {states.some(s => s.busy) && <div role="status" className="border-b border-line bg-panel px-5 py-2 text-xs">
        {states.map((state, scene) => {
          if (!state.busy) return null
          const ops = state.rows.flatMap((row, j) => [row.frame, row.clip].map(op => ({ op, j })))
          const active = ops.find(({ op }) => op?.status === 'running')
          const done = state.rows.filter(r => r.done).length
          return <div key={scene}>
            <div className="flex gap-2"><b>SC {pad(scene + 1)}{active && ' / ' + pad(active.j + 1)}</b>
              <span className="min-w-0 flex-1 truncate">{publicStatusText(active?.op?.statusText) || t('生成中')}</span>
              <span>{t('完成')} {done} / {state.rows.length}</span></div>
            <progress className="mt-1 h-1.5 w-full accent-mark" max={100} value={active?.op?.progress || undefined} />
          </div>
        })}
      </div>}
      {stage === 'setup' && !library && <div className="px-5 pt-4"><Segmented aria-label={t('项目')} value={String(section)} onChange={v => { setSection(Number(v)); go('setup') }}
        options={[{ value: '0', label: t('本集设定'), disabled: busy }, { value: '4', label: t('分场大纲'), disabled: busy }]} /></div>}
      {stage !== 'setup' && (stage !== 'book' || book === '分集剧本' || book === '场次总表') && stage !== 'export' && <div className="film-scenes">
          <div className="min-w-0 flex-1"><FilmSelect label={t('场次')} value={String(index)} disabled={busy} onChange={v => go(stage, Number(v))}
            options={data.scenes.map((s, i) => [String(i), pad(i + 1) + ' · ' + (s.beat || t('场次') + ' ' + pad(i + 1))])} /></div>
          <span className={digits}>{timecode(starts[index])} · {status.seconds}s</span>
          <Button size="sm" variant="outline" disabled={busy || states.length >= MAX_SCENES || count + 6 > MAX_TAKES} onClick={() => {
            patch({ scenes: [...data.scenes, newScene(current.location)] })
            go(stage === 'book' ? 'book' : 'script', states.length)
          }}><Plus />{t('场次')}</Button>
        </div>}
      <div className="fp-scroll min-h-0 min-w-0 flex-1 overflow-auto p-5" ref={content}>
        <div className="mx-auto max-w-[800px]">
          {stage === 'setup' && <fieldset disabled={busy} className="min-w-0 space-y-4">
            {section === 0 && <Setup data={data} patch={patch} />}
            {library && <ReferenceEditor key={lib.r?.id} lib={lib} working={lock} />}
            {section === 4 && <section className={card + ' space-y-3'}><h3 className="text-sm font-semibold">{t('分场大纲')}</h3>
              <Writer data={data} patch={patch} working={lock} />
              <FullScript data={data} patch={patch} />
              <ol className="divide-y divide-line">
                {data.scenes.map((scene, i) => {
                  const location = data.sets.find(r => r.id === scene.location)
                  return <li key={scene.id}>
                    <button className="flex w-full items-center gap-3 py-3 text-left hover:text-mark" onClick={() => go('script', i)}>
                      <span className="rounded-md bg-panel px-2 py-1.5 font-mono text-xs">{pad(i + 1)}</span>
                      <span className="min-w-0 flex-1">
                        <strong className="block truncate text-sm">{scene.beat || t('场次') + ' ' + pad(i + 1)}</strong>
                        <span className={hint}>{location?.name}　{scene.shots.length} {t('镜头')} · {states[i].seconds}s</span>
                      </span>
                      {states[i].approved && <CircleCheck size={15} className="text-mark" />}
                      <span className={digits}>{timecode(starts[i])}</span><ChevronRight size={15} />
                    </button>
                  </li>
                })}
              </ol>
            </section>}
          </fieldset>}
          {stage === 'book' && (book === '场次总表' ? <section className="fp-form">
            <label>{t('本场剧情')}<Textarea rows={4} value={current.beat} maxLength={600} onChange={e => edit({ beat: e.target.value })} /></label>
            <label>{t('场景')}<FilmSelect label={t('场景')} value={current.location} onChange={location => edit({ location })}
              options={data.sets.map((set, i) => [set.id, set.name || t('场景') + ' ' + pad(i + 1)])} /></label>
            <label>{t('光线与时段')}<Input value={current.lighting ?? ''} maxLength={180} onChange={e => edit({ lighting: e.target.value })} /></label>
            <label>{t('接戏备注')}<Textarea rows={3} value={current.notes} maxLength={420} onChange={e => edit({ notes: e.target.value })} /></label>
            <Button variant="outline" onClick={() => show('分集剧本')}>{t('分集剧本')}<ArrowRight /></Button>
          </section> : <>
            <ScriptInspector data={data} patch={patch} report={report} active={active} dashboard={book === '时长仪表'}
              change={p => edit({ shots: current.shots.map(v => v === active ? { ...v, ...p } : v) })} />
            {book === '分集剧本' && <Button className="mt-6 w-full border-dashed" variant="outline" disabled={current.shots.length >= MAX_SHOTS || count >= MAX_TAKES}
              onClick={() => {
                edit({ shots: [...current.shots, { ...emptyShot(), seconds: 10 }] })
                setFocus(current.shots.length)
              }}><Plus />{t('添加镜头')}</Button>}
          </>)}
          {stage === 'blocking' && <Staging mode="controls" key={current.id} data={data} index={index} edit={edit} />}
          {stage === 'script' && <fieldset key={current.id} disabled={busy} className="min-w-0 space-y-3">
            <Script data={data} index={index} edit={edit} patch={patch} start={starts[index]} working={lock} />
            <div className="flex items-center justify-end gap-2">
              {deleting && <Button variant="outline" onClick={() => setDeleting(false)}>{t('取消')}</Button>}
              <Button variant="destructive" size="sm" disabled={states.length <= 1 || status.busy} onClick={() => {
                if (!deleting) { setDeleting(true); return }
                patch({ scenes: data.scenes.filter(s => s !== current) })
                go('script', Math.min(index, states.length - 2))
              }}><Trash2 />{deleting ? t('确认删除') : t('删除本场')}</Button>
            </div>
          </fieldset>}
          {stage === 'review' && <Review monitor={monitor} key={current.id} focus={focus} setFocus={setFocus} data={data} edit={edit} index={index} status={status} states={states} working={lock}
            next={() => { const i = states.findIndex(s => !s.approved); if (i < 0) go('export'); else jump(i) }} />}
          {stage === 'export' && <Delivery monitor={monitor} patch={patch} data={data} states={states} starts={starts} seconds={seconds} jump={jump} working={lock} />}
        </div>
      </div>
      <footer className="flex shrink-0 flex-wrap items-center justify-end gap-3 border-t border-line bg-sheet px-5 py-3">
        <span className={hint + ' mr-auto min-w-0 sm:flex-1 ' + (saveFailed || issue || (stage === 'script' && status.missing) ? 'max-sm:w-full' : 'hidden sm:block')}>
          {saveFailed || issue ? <span className="text-hot">{issue || t('保存失败')}</span> :
            !distinctCast(data) ? t('请为每个角色设置不同的名字和音色。') :
            stage === 'script' && status.missing ? t('图片已失效') :
              stage === 'script' && weak ? t('缺少角色或场景参考图，跨镜头外观可能变化。') :
                stage === 'review' && status.synced ? data.sync ? t('固定声纹与口型同步') : data.dubbing ? t('每个角色使用独立音色。审核和导出时替换原声，不做口型同步。') : t('参考图和声线描述可减少偏差，无法锁定人脸或音色。') :
                  stage === 'book' ? t('预计时长') + ' · ' + timecode(Math.round(report.estimated)) : library ? t('参考图') + ' · ' + lib.items.filter(r => r.image).length + ' / ' + lib.items.length : stage === 'setup' ? t('分场大纲') + ' · ' + data.scenes.filter(s => s.beat.trim()).length + ' / ' + states.length : stage === 'export' ? t('每部最多 450 镜，时长不超过 60 分钟。') :
                    t('添加节点不扣积分，运行时计费。')}
        </span>
        {(stage === 'setup' || stage === 'book') && <Button disabled={busy} onClick={() => navigate(currentStep + 1)}>{steps[currentStep + 1][1]}<ArrowRight /></Button>}
        {stage === 'blocking' && <Button onClick={() => go('script')}>{t('分场脚本')}<ArrowRight /></Button>}
        {stage === 'script' && <>
          <span className={digits}>{current.shots.filter(s => s.action.trim()).length} / {current.shots.length}</span>
          <Button disabled={busy || status.busy || !status.complete || status.missing} onClick={sync}><Workflow />{status.synced ? t('逐镜审核') : t('同步本场到画布')}</Button>
        </>}
        {stage === 'review' && <Button variant="outline" disabled={busy} onClick={() => go('script')}>{t('分场脚本')}</Button>}
        {stage === 'review' && !status.synced && <Button disabled={busy || status.busy || !status.complete || status.missing} onClick={sync}><Workflow />{t('同步本场到画布')}</Button>}
        {stage === 'review' && status.synced && <Button disabled={busy} onClick={() => go('export')}><ListVideo />{t('成片导出')}</Button>}
        {stage === 'export' && <>
          <Button variant="outline" disabled={busy} onClick={() => downloadBlob(new Blob([episodeFcpxml(data, states)], { type: 'application/xml;charset=utf-8' }), (data.title.trim() || 'film') + '.fcpxml')}>
            <Download />{t('后期工程')} · FCPXML
          </Button>
          <Button variant="outline" disabled={busy} onClick={() => downloadBreakdown(data, states)}><Download />{t('分镜表')} · JSON</Button>
        </>}
      </footer>
    </aside>
    {stage !== 'setup' && stage !== 'book' && <FilmTrack {...{ data, states, starts, seconds, reviewed, count, index, focus, busy }}
      selectScene={i => go(stage === 'export' ? 'script' : stage, i)}
      selectShot={i => {
        chooseShot(index, i)
        const row = status.rows[i]
        const target = row.video || row.image || row.clip || row.frame
        if (target) {
          board().setSelection([target.id])
          board().focus([target.id])
        }
      }} />}
  </>
}
