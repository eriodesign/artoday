import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ArrowUpRight, Check, Download, Film, Image as Picture, LoaderCircle, Plus, Sparkles, Trash2 } from 'lucide-react'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Button } from '@/components/ui/button'
import { Segmented } from '@/components/ui/segmented'
import { GenerationLoading } from '@/components/ui/GenerationLoading'
import { FilmSelect } from './FilmSelect'
import { useAuthStore } from '@/stores/auth'
import { useBoardStore } from '@/stores/board'
import { useStudioStore } from '@/stores/studio'
import { useT } from '@/stores/locale'
import { uploadAsset } from '@/api/engine'
import { listTalents, VIEW_META, type Talent } from '@/api/talents'
import { studioActions } from '@/lib/studioActions'
import { placeRow, sizeForRatio } from '@/lib/boardLayout'
import { visibleElements } from '@/lib/layers'
import { imageSrc } from '@/lib/imageUrl'
import { costLabel, estimateTool } from '@/lib/cost'
import { nodeDefaults } from '@/lib/creationDefaults'
import { OP_BY_TOOL, pickedOutput } from '@/lib/opNodes'
import { CHARACTER_VIEWS, MAX_CAST, MAX_SCENES, newReference, pad, timecode, type CharacterView, type Episode, type Reference, type EpisodeShot, type inspectScene } from '@/lib/episode'
import { runTextNode } from '@/lib/filmWriter'
import { designBrief, designDefaults, dialogueBook, episodeReport, sheetPrompt, type Collection } from '@/lib/filmProduction'
import { downloadBlob, normalizeMediaUrl } from '@/lib/media'
import { ACTION_LIMIT } from '@/lib/drama'
import http from '@/lib/http'
import { DialogueEditor, useVoiceMenu, voiceName, VoicePicker } from './EpisodeVoices'
import type { ImageElement } from '@/types/board'

const board = useBoardStore.getState
type Patch = (changes: Partial<Episode>) => void
export type Series = {
  part: number
  plans: Episode[]
  select: (i: number) => void
  add: () => void
}

function still(id: string, size: 128 | 256 | 1280 = 1280) {
  const img = board().get(id)
  return img?.kind === 'image' ? imageSrc(img.url, size, img.remoteUrl) : ''
}

export function Overview({ part, plans, select, add }: Series) {
  const t = useT()
  const active = plans[part]
  const hero = (e: Episode) => still(e.sets.find(r => r.image)?.image || e.cast.find(r => r.image)?.image || '')
  return <div className="fp-spread">
    <div className="fp-hero">
      {hero(active) && <img src={hero(active)} alt="" />}
      <div><small>EP {pad(part + 1)}　 /　 {active.ratio}</small>
        <h1>{active.title || t('未命名短剧')}</h1>
        <h2>{active.episodeName}</h2><p>{active.premise}</p>
      </div>
    </div>
    <div className="fp-heading"><h2>{t('分集总览')} <small> / {pad(plans.length)}</small></h2>
      <Button size="sm" variant="outline" onClick={add}><Plus />{t('继承本集设定')}</Button></div>
    <div className="fp-episodes">{plans.map((e, i) => {
      const { rows, scheduled } = episodeReport(e)
      const written = rows.filter(r => r.shot.action.trim()).length
      return <button key={i} aria-current={part === i} onClick={() => select(i)}>
        <div>{hero(e) ? <img alt="" src={hero(e)} /> : <Film />}<b>EP {pad(i + 1)}</b><em>{timecode(scheduled)}</em></div>
        <strong>{e.episodeName || t('分集剧本')}<ArrowUpRight size={16} /></strong>
        <p>{e.scenes.length} {t('场次')}　·　{written} / {rows.length} {t('镜头')}</p>
        <span><i style={{ width: written / rows.length * 100 + '%' }} /></span>
      </button>
    })}</div>
  </div>
}

type Library = {
  kind: Collection; items: Reference[]; r?: Reference; choose: (id: string) => void; add: () => void
  full: boolean; edit: (changes: Partial<Reference>) => void; remove: () => void; data: Episode
}
export function collection(data: Episode, kind: Collection, selected: string, choose: Library['choose'], patch: Patch): Library {
  const items = data[kind] ?? []
  const r = items.find(r => r.id === selected) ?? items[0]
  const full = items.length >= { cast: MAX_CAST, sets: MAX_SCENES, props: 12 }[kind]
  return {
    data, kind, items, r, choose, full,
    add() {
      if (full) return
      const ref = newReference()
      patch({ [kind]: [...items, ref] })
      choose(ref.id)
    },
    edit: changes => patch({ [kind]: items.map(v => v === r ? { ...v, ...changes } : v) }),
    remove: () => patch({ [kind]: items.filter(v => v !== r) }),
  }
}

export function Designs({ lib, part, switchArt, disabled }: { disabled: boolean; lib: Library; part: number; switchArt: (n: number) => void }) {
  const t = useT()
  const { kind, r, items, full, choose, add, edit } = lib
  const category = { cast: t('角色'), sets: t('场景'), props: t('道具') }[kind]
  const op = r?.sheetOp && board().get(r.sheetOp)
  const pending = op && op.kind === 'op' && op.status === 'running'
  const result = op && op.kind === 'op' && op.status === 'success' && pickedOutput(op, board().get)
  const candidate = result && result !== r?.image && still(result, 1280) ? result : ''
  const source = r && board().get(candidate || r.image)
  const image = r && still(candidate || r.image, 1280)
  const facts = r && (kind === 'cast' ? [[t('人物动机'), r.motive], [t('角色弧光'), r.arc], [t('声线'), r.voice || r.voiceId]]
    : [[kind === 'sets' ? t('空间布局、光线与固定道具') : t('外观与材质'), r.detail], [t('固定特征'), r.anchors], [t('状态变化'), r.variant]])
  return <div className="fp-spread">
    <div className="fp-heading">
      <div><small>EP {pad(part + 1)}　/　{kind === 'cast' ? t('角色设定集') : t('美术设定集')}</small>
        <h1>{r?.name || category}<span>{r?.identity || r?.scale}</span></h1>
      </div>
      {kind !== 'cast' && <Segmented aria-label={t('美术设定集')} value={kind} onChange={v => switchArt(v === 'sets' ? 2 : 3)}
        options={[{ value: 'sets', disabled, label: t('场景') }, { value: 'props', disabled, label: t('道具') }]} />}
    </div>
    <div className="fp-shelf">
      <nav>{items.map((item, i) => <button disabled={disabled} aria-pressed={item === r} key={item.id} onClick={() => choose(item.id)}>
        {still(item.image, 256) ? <img alt="" src={still(item.image, 256)} /> : <Picture size={18} />}
        <span>{item.name || category + pad(i + 1)}</span></button>)}
        {!full && <button disabled={disabled} onClick={add}><Plus size={18} />{t('添加') + category}</button>}
      </nav>
      <div className="min-w-0">
        <figure className="fp-art">
          {pending ? <GenerationLoading label={t('生成中')} className="absolute inset-0" /> : image ?
            <img src={image} alt={r?.name} /> : <div className="grid justify-items-center gap-3 text-sm text-mute">
              <Picture size={34} strokeWidth={1.25} />
              {r ? t('选择画布图片，或根据设定生成新图') : <Button variant="outline" onClick={add}><Plus />{t('添加') + category}</Button>}
            </div>}
        </figure>
        <div className="fp-caption"><span>{kind === 'cast' ? t('角色三视图') : kind === 'sets' ? t('场景与局部细节') : t('道具与状态图')}</span>
          {candidate && <><Button disabled={disabled} size="sm" variant="outline" onClick={() => edit({ sheetOp: undefined })}>{t('保留原图')}</Button>
            <Button disabled={disabled} size="sm" onClick={() => edit({ image: candidate, sheetOp: undefined })}><Check />{t('采用设定图')}</Button></>}
          {image && source?.kind === 'image' && <a href={source.url} target="_blank" rel="noreferrer">{t('查看原图')} <ArrowUpRight size={14} /></a>}
        </div>
        {r && <dl className="fp-facts">{facts?.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v || '—'}</dd></div>)}</dl>}
      </div>
    </div>
  </div>
}

export function ReferenceEditor({ lib, working }: { lib: Library; working: (v: boolean) => void }) {
  const { kind, data, r, edit, add, remove, items } = lib
  const t = useT()
  const elements = useBoardStore(s => s.elements)
  const images = useMemo(() => visibleElements(elements).filter((e): e is ImageElement => e.kind === 'image'), [elements])
  const prefs = useStudioStore(s => s.prefs)
  const [error, setError] = useState(false)
  const [writing, setWriting] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const [uploadingSample, setUploadingSample] = useState(false)
  const [sampleError, setSampleError] = useState('')
  const [cloneConsent, setCloneConsent] = useState(false)
  const [cloning, setCloning] = useState(false)
  const [clonePreview, setClonePreview] = useState('')
  const projectId = useBoardStore(s => s.projectId)
  const voiceMenu = useVoiceMenu().data
  const userId = useAuthStore(s => s.user?.id)
  const talentsQuery = useQuery({
    queryKey: ['talents', 'usable', userId],
    queryFn: () => listTalents({ usable: true }),
    enabled: kind === 'cast' && !!userId,
    staleTime: 60_000,
    retry: false,
  })
  if (!r) return <Button variant="outline" onClick={add}><Plus />{t('添加')}</Button>

  function bindTalent(talentId: string) {
    if (!r) return
    if (!talentId) {
      edit({ talentId: undefined, views: undefined })
      return
    }
    const talent: Talent | undefined = talentsQuery.data?.find(x => x.id === talentId)
    if (!talent) return
    const st = board()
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
    // Use original photos as identity references until a real person has generated views.
    let photo: string | undefined
    if (!availableViews.length && talent.views?.source_photo) {
      photo = st.elements.find(el => el.kind === 'image' && el.meta?.talent?.id === talent.id && el.meta?.talent?.view === 'source_photo')?.id
      if (!photo) {
        const [label] = studioActions.addTalentToBoard(talent, ['source_photo'])
        photo = board().elements.find(el => el.label === label)?.id
      }
    }
    edit({
      talentId: talent.id,
      views: Object.keys(views).length ? views : undefined,
      image: views.front || Object.values(views)[0] || photo || r.image,
      portrait: views.face_closeup || r.portrait,
      fullBody: views.full_body || r.fullBody,
      ...(!r.name.trim() ? { name: talent.name } : {}),
      ...(!r.detail.trim() && talent.identity_spec ? { detail: talent.identity_spec.slice(0, 240) } : {}),
    })
  }

  async function uploadVoiceSample(file: File) {
    if (uploadingSample || !projectId) return
    setSampleError('')
    setUploadingSample(true)
    try {
      const asset = await uploadAsset(file, projectId)
      if (asset.type !== 'audio') throw new Error()
      edit({ voiceSample: { url: asset.url.split(/[?#]/)[0], name: file.name } })
      setClonePreview('')
    } catch {
      setSampleError(t('音轨上传失败，请使用 MP3 或 WAV'))
    } finally {
      setUploadingSample(false)
    }
  }

  async function cloneVoiceSample() {
    if (!r?.voiceSample || cloning || !cloneConsent) return
    setSampleError('')
    setCloning(true)
    try {
      const line = data.language === 'zh' ? '下一站，去看看明天的日出。' : 'At the next stop, let’s watch the sunrise.'
      const res = await http.post<never, { voice_id: string; src?: string }>('/episode-voices/clone',
        { audio_url: r.voiceSample.url, consent: true, preview_text: line }, { working: false, timeout: 90_000 })
      if (res?.voice_id) {
        edit({ voiceId: res.voice_id })
        setClonePreview(res.src || '')
      }
    } catch (e) {
      setSampleError(e instanceof Error ? e.message : t('克隆角色音色失败'))
    } finally {
      setCloning(false)
    }
  }
  async function complete() {
    if (!r || writing) return
    working(true)
    setWriting(true)
    setError(false)
    try {
      const response = await runTextNode('generate_text', t('补全设定'), { style: 'drama', instruction: designBrief(data, kind, r) })
      if (!response) return
      const fields = designDefaults(kind, r, response)
      if (Object.keys(fields).length) edit(fields)
      else setError(true)
    } catch { setError(true) } finally { working(false); setWriting(false) }
  }
  const actor = kind === 'cast'
  const set = kind === 'sets'
  const used = data.scenes.some(s => set ? s.location === r.id : actor ? s.shots.some(shot => shot.speakerId === r.id || shot.castIds?.includes(r.id)) : Object.hasOwn(s.props ?? {}, r.id))
  const picker = (key: 'image' | 'portrait' | 'fullBody', label: string) => {
    const options: [string, string][] = [['', key === 'image' ? t('参考图') : t('使用主参考图')]]
    const id = r[key] || ''
    if (id && !images.some(image => image.id === id)) options.push([id, t('图片已失效')])
    images.forEach((img, n) => options.push([img.id, img.name || img.label || t('图片') + (n + 1)]))
    return <FilmSelect label={label} value={id} onChange={keyId => edit({ [key]: keyId, ...(key === 'image' && { sheetOp: undefined }) })} options={options} />
  }
  const prompt = sheetPrompt(kind, r, data.style)
  const op = r.sheetOp && board().get(r.sheetOp)
  const pending = !!op && op.kind === 'op' && op.status === 'running'
  const spec = OP_BY_TOOL.generate_image
  const params = {
    ...spec.defaults, ...nodeDefaults(spec, prefs), raw: true, text: '',
    prompt: r.imagePrompt?.trim() || prompt, aspect_ratio: '16:9', count: 1,
  }
  async function generate() {
    if (!r || pending) return
    setError(false)
    const id = studioActions.createOp('generate_image', { inputIds: r.image ? [r.image] : [], select: false })
    const node = id && board().get(id)
    if (!node || node.kind !== 'op') { setError(true); return }
    board().updateElement(node.id, { name: r.name + ' · ' + t('设定图'), args: { ...node.args, ...params } }, { history: false })
    edit({ sheetOp: node.id })
    try {
      if (!await useStudioStore.getState().runOp(node.id)) setError(true)
    } catch { setError(true) }
  }
  const line = (key: Exclude<keyof Reference, 'sample' | 'views' | 'voiceSample'>, label: string, area = false, limit = 240) => {
    const props = { value: r[key] || '', maxLength: limit, onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => edit({ [key]: e.target.value }) }
    return <label>{label}{area ? <Textarea rows={2} {...props} /> : <Input {...props} />}</label>
  }
  const boundViews = Object.values(r.views ?? {}).filter(Boolean).length
  const usableTalents = talentsQuery.data ?? []
  return <section className="fp-form">
    <div className="grid grid-cols-2 gap-3">{line('name', t('名称'), false, 50)}{actor ? line('identity', t('人物身份')) : line('scale', t('尺度与比例'))}</div>
    {!actor && line('intent', t('叙事作用'))}
    {line('detail', actor ? t('外貌、发型与服装') : set ? t('空间布局、光线与固定道具') : t('外观与材质'), true)}
    {line('anchors', t('固定特征'))}
    {actor ? <>{line('motive', t('人物动机'))}{line('arc', t('角色弧光'))}</> : line('variant', t('状态变化'), true)}
    {actor && <>
      {line('voice', t('声线、语速与口音'), false, 140)}
      {data.dubbing && <VoicePicker data={data} actor={r} onChange={voiceId => edit({ voiceId })} />}
      <div className="grid gap-2 border-t border-line pt-3 text-xs">
        <div className="flex items-center gap-2">
          <strong className="flex-1">{t('角色独立干声样音')}</strong>
          {r.voiceSample && <button type="button" className="text-mute hover:text-hot" onClick={() => edit({ voiceSample: undefined })}>{t('移除')}</button>}
          <label className="relative cursor-pointer rounded-md border border-line px-2 py-1 font-normal focus-within:bg-mark/10">
            {uploadingSample ? t('上传中') : r.voiceSample ? t('替换') : t('上传音轨')}
            <input aria-label={t('角色独立干声样音')} type="file" accept=".mp3,.wav" className="sr-only"
              onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void uploadVoiceSample(f) }} />
          </label>
        </div>
        <p className="font-normal leading-5 text-mute">{t('上传 3–30 秒干净人声 WAV/MP3，整剧跨集复用该声纹，无需依赖视频抽卡。')}</p>
        {r.voiceSample && <>
          <div className="truncate font-normal text-mute" title={r.voiceSample.name}>{r.voiceSample.name}</div>
          <audio className="h-8 w-full" src={normalizeMediaUrl(r.voiceSample.url)} preload="none" controls />
          {voiceMenu?.cloud?.clone && <div className="space-y-2 rounded-lg border border-line bg-panel/60 p-2.5">
            <label className="flex cursor-pointer items-start gap-2 font-normal leading-5 text-mute">
              <input type="checkbox" className="mt-1 accent-mark" checked={cloneConsent} onChange={e => setCloneConsent(e.target.checked)} />
              <span>{t('我确认拥有该音频样本的合法使用与声音克隆授权')}</span>
            </label>
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" disabled={cloning || !cloneConsent} onClick={cloneVoiceSample}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line bg-sheet px-2.5 text-xs font-medium hover:border-mark disabled:opacity-50">
                {cloning ? <LoaderCircle size={13} className="animate-spin" /> : <Sparkles size={13} />}
                {t('克隆为永久 Voice ID')}
              </button>
              {r.voiceId && <span className="truncate font-normal text-mark">{t('当前 Voice ID')} · {voiceName(r.voiceId, voiceMenu.labels)}</span>}
            </div>
            {clonePreview && <audio className="h-8 w-full" src={clonePreview} controls />}
          </div>}
        </>}
        {sampleError && <p role="alert" className="font-normal text-hot">{sampleError}</p>}
      </div>
    </>}
    {(actor ? [r.identity, r.detail, r.anchors, r.motive, r.arc, r.voice] : [r.intent, r.scale, r.detail, r.anchors, r.variant]).some(v => !v?.trim()) &&
      <Button size="sm" variant="outline" disabled={!r.name.trim() || pending || writing || ![data.premise, ...data.scenes.map(s => s.beat)].some(s => s.trim())}
      onClick={complete}><Sparkles />{writing ? t('生成中') : t('补全空白设定')} · {costLabel(estimateTool('generate_text', nodeDefaults(OP_BY_TOOL.generate_text, prefs)))}</Button>}
    <div className="grid gap-2 border-t border-line pt-4">
      <strong>{t('参考图')}</strong>
      {actor && usableTalents.length > 0 && <label className="grid gap-1 text-xs font-normal text-mute">
        {t('从演员库绑定多视角')}
        <FilmSelect label={t('从演员库绑定多视角')} value={r.talentId || ''} onChange={bindTalent}
          options={[['', t('手动选择参考图')], ...usableTalents.map((tal): [string, string] => [tal.id, tal.name + ' · ' + Object.keys(tal.views ?? {}).length + ' ' + t('视角')])]} />
      </label>}
      {actor && boundViews > 0 && <p className="text-xs font-normal text-mark">{t('多视角资产已绑定，将按场次站位朝向自动匹配参考图。')} ({boundViews})</p>}
      {picker('image', t('参考图'))}
    </div>
    {actor && <details><summary>{t('按景别选择参考图')}</summary>
      <div className="mt-2 grid grid-cols-2 gap-2"><label>{t('特写')}{picker('portrait', t('特写参考图'))}</label>
        <label>{t('全身')}{picker('fullBody', t('全身参考图'))}</label></div></details>}
    <details><summary>{t('设定图提示词')} · {r.imagePrompt ? t('自定义') : t('自动')}</summary>
      <Textarea className="my-2" rows={6} maxLength={3000} value={r.imagePrompt ?? prompt} onChange={e => edit({ imagePrompt: e.target.value || undefined })} />
      <Button size="sm" variant="outline" onClick={() => edit({ imagePrompt: undefined })}>{t('重置')}</Button>
    </details>
    <Button disabled={pending || !(r.detail.trim() || r.imagePrompt?.trim() || r.image) || !!r.image && !still(r.image)} onClick={generate}>
      <Sparkles />{pending ? t('生成中') : t('生成设定图')} · {costLabel(estimateTool('generate_image', params))}</Button>
    {(error || (op && op.kind === 'op' && op.status === 'error')) && <p role="alert" className="text-hot">{t('生成失败')}</p>}
    <Button variant="ghost" disabled={used || set && items.length === 1} onClick={() => confirm ? remove() : setConfirm(true)}>
      <Trash2 />{confirm ? t('确认删除') : t('删除')}</Button>
  </section>
}

export const scriptPages = ['时长仪表', '分集剧本', '场次总表', '台词本'] as const
export type ScriptPage = typeof scriptPages[number]
type Report = ReturnType<typeof episodeReport>
type Cue = Report['rows'][number]
const stamp = (n: number) => timecode(Math.round(n))

function Meter({ report }: { report: Report }) {
  const scale = 100 / Math.max(report.estimated, report.target * 1.22, 1)
  return <div className="fp-meter">
    <span style={{ width: report.speech * scale + '%' }} />
    <span style={{ width: report.action * scale + '%' }} />
    <i style={{ left: report.target * 0.85 * scale + '%', width: report.target * 0.3 * scale + '%' }} />
    <b style={{ left: report.target * scale + '%' }} />
  </div>
}

export function ScriptBook({ part, plans, select, page, show, active, pick, report }: Omit<Series, 'add'> & {
  page: ScriptPage; show: (page: ScriptPage) => void; active: EpisodeShot; pick: (cue: Cue) => void; report: Report
}) {
  const t = useT()
  const data = plans[part]
  const [selectedRole, filter] = useState('')
  const { estimated, target, speech, action, rows, roles, lines, onBudget } = report
  const role = roles.some(r => r.id === selectedRole) ? selectedRole : ''
  const delta = target ? Math.round(100 * (estimated - target) / target) : 0
  const exportBook = () => downloadBlob(new Blob([JSON.stringify(dialogueBook(data), null, 2)], { type: 'application/json' }), 'EP' + pad(part + 1) + '.json')
  function beat(c: Cue, dialogue = false) {
    return <button className="fp-beat" key={c.number} aria-current={active === c.shot} onClick={() => pick(c)}>
      <small>{c.number}</small><div>
        {!dialogue && <p>{c.shot.action || t('画面与动作')}</p>}
        {c.line && <div><b>{c.name || t('对白')}{c.offscreen && ' · ' + t('画外音')}</b>{c.line}</div>}
      </div><small>{(dialogue ? c.speech : c.total).toFixed(1)}s</small>
    </button>
  }
  return <div className="fp-spread">
    <div className="fp-heading"><div><small>EP {pad(part + 1)}　/　{data.title || t('剧本')}</small>
      <h1>{data.episodeName || t(page)}</h1></div>
      <Segmented aria-label={t('剧本')} value={page} onChange={show} options={scriptPages.map(p => ({ value: p, label: t(p) }))} /></div>
    {page === '时长仪表' ? <>
      <section className="fp-clock">
        <header><span>{t('预计时长')}</span><span>{t('目标时长')}　{stamp(target)}　 /　 ±15%</span></header>
        <div><strong>{stamp(estimated)}</strong><b data-ok={onBudget}>{delta > 0 ? '+' : ''}{delta}%</b></div>
        <Meter report={report} />
        <footer><span>{t('对白')}　{speech.toFixed(1)}s</span><span>{t('动作与停顿')}　{action.toFixed(1)}s</span>
          <span>{t('镜头时长')}　{stamp(report.scheduled)}</span></footer>
      </section>
      <div className="fp-heading"><h2>{t('分集时长')}</h2><small>{t('预计时长')}　/　{t('目标时长')}</small></div>
      {plans.map((e, i) => {
        const r = i === part ? report : episodeReport(e)
        return <button key={i} className="fp-runtime" aria-current={part === i} onClick={() => select(i)}>
          <small>EP {pad(i + 1)}</small><strong>{e.episodeName || t('分集剧本')}</strong>
          <Meter report={r} /><span>{stamp(r.estimated)}　/　{stamp(r.target)}</span>
        </button>
      })}
      {report.flagged.length > 0 && <>
        <div className="fp-heading"><h2>{t('台词检查')} <small> / {report.flagged.length}</small></h2></div>
        {report.flagged.map(c => <button className="fp-beat" key={c.number} onClick={() => pick(c)}>
          <small>{c.number}</small><span>{c.line}</span>
          <small>{!c.actor ? t('确认说话角色') : c.total > c.shot.seconds ? t('超出镜头时长') : t('单句超过 35 字')}</small>
        </button>)}
      </>}
    </> : page === '场次总表' ? <article className="fp-script">{data.scenes.map((scene, i) => {
      const cues = rows.filter(c => c.i === i)
      const set = data.sets.find(s => s.id === scene.location)
      return <button className="fp-beat" key={scene.id} aria-current={cues.some(c => c.shot === active)} onClick={() => pick(cues[0])}>
        <small>SC {pad(i + 1)}</small><div><b>{scene.beat || t('场次')}</b>{set?.name}
          <p>{[scene.lighting, ...data.cast.filter(r => !scene.excluded.includes(r.id)).map(r => r.name),
            ...data.props?.filter(r => Object.hasOwn(scene.props ?? {}, r.id)).map(r => r.name) ?? []].filter(Boolean).join('　/　')}</p>
          {scene.notes}</div><small>{cues.length} {t('镜头')}　·　{cues.reduce((a, c) => a + c.total, 0).toFixed(1)}s</small>
      </button>
    })}</article> : page === '分集剧本' ? <article className="fp-script">
      {rows.map(c => <div key={c.number}>
        {c.j === 0 && <h3><small>SC {pad(c.i + 1)}</small>{c.scene.beat || t('场次')}<span>{data.sets.find(s => s.id === c.scene.location)?.name}</span></h3>}
        {beat(c)}
      </div>)}
    </article> : <>
      <div className="fp-heading">
        <Segmented aria-label={t('说话角色')} value={role} onChange={filter} options={[{ value: '', label: t('全部') + ' ' + lines.length },
          ...roles.filter(r => r.id).map(r => ({ value: r.id, label: r.name + ' ' + r.takes.length }))]} />
        <Button variant="outline" size="sm" onClick={exportBook} disabled={!lines.length}><Download />{t('台词本')} · JSON</Button>
      </div>
      {!lines.length && <Button variant="outline" onClick={() => show('分集剧本')}>{t('分集剧本')}<ArrowUpRight /></Button>}
      {roles.filter(r => !role || r.id === role).map(r => <section className="fp-script" key={r.id}>
        <h3>{still(r.takes[0].actor?.image || '', 128) && <img alt="" src={still(r.takes[0].actor!.image, 128)} />}
          {r.name || t('说话角色')}<span>{r.voice}</span></h3>
        {r.takes.map(c => beat(c, true))}</section>)}
    </>}
  </div>
}

export function ScriptInspector({ data, patch, report, active, change, dashboard }: {
  data: Episode; patch: Patch; report: Report; active: EpisodeShot; change: (p: Partial<EpisodeShot>) => void; dashboard: boolean
}) {
  const t = useT()
  const c = report.rows.find(v => v.shot === active)!
  const number = (title: string, value: number | undefined, fallback: number, min: number, max: number, set: (n?: number) => void) =>
    <label>{title}<Input type="number" min={min} max={max} step={min === 0 ? 0.01 : 1} placeholder={String(fallback)} value={value ?? ''}
      onChange={e => set(!Number.isFinite(e.target.valueAsNumber) ? undefined : Math.max(min, Math.min(max, Math.round(e.target.valueAsNumber * (min ? 1 : 100)) / (min ? 1 : 100))))} /></label>
  return <section className="fp-form">
    {dashboard ? <>
      <div className="grid grid-cols-2 gap-3">
        {number(t('目标时长') + ' (s)', data.targetSeconds, report.scheduled, 1, 3600, targetSeconds => patch({ targetSeconds }))}
        {number(t('语速（字/秒）'), data.charsPerSecond, ['zh', 'ko', 'ja'].includes(data.language) ? 4 : 12, 1, 20, charsPerSecond => patch({ charsPerSecond }))}
      </div>
      <p>{t('按台词字数、动作和停顿估算。虚线区间为目标时长的 ±15%。')}</p>
      <label>{t('开场钩子')}<Input value={data.hook ?? ''} maxLength={140} onChange={e => patch({ hook: e.target.value })} /></label>
      {data.hook && <p>{report.hookFound ? t('前三拍已出现钩子原文') : t('前三拍未找到钩子原文')}</p>}
      <label>{t('结尾悬念')}<Textarea rows={3} value={data.ending ?? ''} maxLength={240} onChange={e => patch({ ending: e.target.value })} /></label>
      <div className="fp-stats">{[[t('场次'), data.scenes.length], [t('镜头'), report.rows.length], [t('对白'), report.lines.length], [t('说话角色'), report.roles.length]].map(([k, n]) =>
        <div key={k}>{k}<b>{n}</b></div>)}</div>
    </> : <>
      <strong>{t('镜头')}　{c.number}　/　{c.total.toFixed(1)}s</strong>
      <label>{t('画面与动作')}<Textarea rows={4} maxLength={ACTION_LIMIT} value={active.action} onChange={e => change({ action: e.target.value })} /></label>
      <div className="grid gap-2"><strong>{t('对白')}</strong><DialogueEditor data={data} shot={active} change={change} /></div>
      <div className="grid grid-cols-2 gap-3">
        {number(t('动作') + ' (s)', active.actionSeconds, c.action, 0, 60, actionSeconds => change({ actionSeconds }))}
        {number(t('停顿') + ' (s)', active.pauseSeconds, 0, 0, 60, pauseSeconds => change({ pauseSeconds }))}
      </div>
      <p>{t('预计时长')}　{c.total.toFixed(1)}s　 /　 {t('镜头时长')}　{active.seconds}s</p>
      <Meter report={{ ...report, target: active.seconds, estimated: c.total, speech: c.speech, action: c.action + c.pause }} />
    </>}
  </section>
}

export function Storyboard({ data, report, states, pick, scene, active }: {
  data: Episode; report: Report; scene?: number; active?: EpisodeShot
  states: ReturnType<typeof inspectScene>[]; pick: (cue: Cue) => void
}) {
  const t = useT()
  return <div className="fp-boards">{report.rows.filter(c => scene == null || scene === c.i).map(c => {
    const row = states[c.i].rows[c.j]
    const ref = c.actor?.portrait || c.actor?.image || data.sets.find(r => r.id === c.scene.location)?.image
    const url = row.image && row.ready ? row.image.url : ref && still(ref)
    return <button key={c.number} aria-pressed={c.shot === active} onClick={() => pick(c)}>
      <figure>
        {url ? <img alt="" loading="lazy" src={url} /> : <Film />}
        <span>{c.number}</span>
        <em>{row.ready && row.image ? t('关键帧') : url ? t('参考图') : t('待生成')}</em>
      </figure>
      <section>
        <header>{c.name || t('镜头')}<small>{c.shot.seconds}s</small></header>
        <p>{c.shot.action || t('画面与动作')}</p>
        {c.line && <q>{c.line}</q>}
      </section>
    </button>
  })}</div>
}
