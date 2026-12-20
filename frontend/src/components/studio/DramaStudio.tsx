import { FilmSelect } from './FilmSelect'
import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, ArrowDown, ArrowUp, Check, Clapperboard, FileText, Film, Sparkles, MessageSquare, Plus, Trash2, Workflow } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { RatioCards } from '@/components/ui/RatioPicker'
import { Switch } from '@/components/ui/switch'
import {
  ACTION_LIMIT, DIALOGUE_LIMIT, DRAMA_RATIOS, MAX_CAST, MAX_SHOTS, dramaCast, dramaInstruction, dramaRecipe,
  emptyShot, exampleDrama, isDrama, newDrama, readScript, shotTooLong, type DramaDraft, type DramaShot,
} from '@/lib/drama'
import { visibleElements } from '@/lib/layers'
import { imageSrc } from '@/lib/imageUrl'
import { DeliveryControls, DramaModel } from './EpisodeVoices'
import { ShotControls } from './ShotControls'
import { TalentBoardButton } from './TalentBoardButton'
import { costLabel, estimateTool } from '@/lib/cost'
import { billableUsd } from '@/lib/models'
import { useEngineStore } from '@/stores/engine'
import { nodeDefaults } from '@/lib/creationDefaults'
import { useStudioStore } from '@/stores/studio'
import { OP_BY_TOOL } from '@/lib/opNodes'
import { studioActions } from '@/lib/studioActions'
import { useBoardStore } from '@/stores/board'
import { dubbedDrama, type Episode } from '@/lib/episode'
import { useLocale, useT } from '@/stores/locale'
import type { ImageElement } from '@/types/board'

const pad = (n: number) => String(n).padStart(2, '0')
const time = (sec: number) => pad(Math.floor(sec / 60)) + ':' + pad(sec % 60)
const field = 'w-full rounded-lg border border-line bg-sheet px-3 py-2 text-[13px] font-normal leading-5 outline-none transition-colors placeholder:text-faint focus:border-mark'

function initialState() {
  const board = useBoardStore.getState()
  const selected = board.selectedIds.map(board.get)
  const episode = selected.find(e => e?.kind === 'op' && e.tool === 'concat_video' && isDrama(e.drama))
  const original = episode?.kind === 'op' ? episode : undefined
  const images = visibleElements(board.elements).filter((e): e is ImageElement => e.kind === 'image')
  const script = selected.flatMap(e => e?.kind === 'text' ? [e.text] : []).join('\n')
  const refs = selected.flatMap(e => e?.kind === 'image' ? [e.id] : [])
  const key = board.draftScope ? 'artoday.drama.v1.' + board.draftScope + '.' + (original?.id ?? 'new') : null
  let draft = original?.drama ?? newDrama()
  let cast = original ? dramaCast(original, board.get) : []
  let paste = ''
  let premise = ''
  try {
    const saved = key && JSON.parse(sessionStorage.getItem(key) ?? 'null')
    if (saved && isDrama(saved.draft)) {
      draft = saved.draft
      if (Array.isArray(saved.cast)) cast = saved.cast
      if (typeof saved.premise === 'string') premise = saved.premise
      if (typeof saved.paste === 'string') paste = saved.paste
    }
  } catch { /* A disabled cache must not block editing. */ }
  const available = new Set(images.map(i => i.id))
  return {
    key, original, draft, images, premise, paste: script || paste, importing: !!script,
    cast: (refs.length ? refs : cast).filter(id => available.has(id)).slice(0, MAX_CAST),
  }
}

export function DramaEditor({ back, created, dub }: { dub: (draft?: Episode) => void; back: () => void; created: (id: string) => void }) {
  const t = useT()
  const locale = useLocale()
  const hasEpisode = useBoardStore(s => s.elements.some(e => e.kind === 'film'))
  const [initial] = useState(initialState)
  const [draft, setDraft] = useState(initial.draft)
  const [cast, setCast] = useState(initial.cast)
  const [images, setImages] = useState(initial.images)
  const [paste, setPaste] = useState(initial.paste)
  const [mode, setMode] = useState<'shots' | 'paste' | 'write'>(initial.importing ? 'paste' : 'shots')
  const [premise, setPremise] = useState(initial.premise)
  const [count, setCount] = useState(initial.original ? draft.shots.length : Math.max(3, draft.shots.length))
  const [writing, setWriting] = useState(false)
  const [error, setError] = useState('')
  const prefs = useStudioStore(s => s.prefs)
  useEngineStore(s => s.models)
  const scriptDefaults = nodeDefaults(OP_BY_TOOL.generate_text, prefs)
  const imageModel = nodeDefaults(OP_BY_TOOL.generate_image, prefs).model
  const videoModel = draft.videoModel ?? String(nodeDefaults(OP_BY_TOOL.generate_video, prefs).model ?? '')
  const list = useRef<HTMLDivElement>(null)
  const patch = (changes: Partial<DramaDraft>) => setDraft(d => ({ ...d, ...changes }))
  const { shots } = draft
  const parsed = readScript(paste)
  const total = shots.reduce((sum, s) => sum + s.seconds, 0)
  const incomplete = shots.findIndex(s => !s.action.trim())
  const canImport = parsed.length >= 2 && parsed.length <= MAX_SHOTS && parsed.every(s => s.action && !shotTooLong(s))
  const price = shots.reduce((sum, s, index) => {
    const refs = !cast.length && index ? ['frame0'] : cast
    const frame = estimateTool('generate_image', { model: imageModel, count: 1, resolution: '2K', reference_images: refs })
    const clip = estimateTool('generate_video', { model: videoModel, duration: s.seconds, resolution: '720p' })
    return sum + billableUsd(frame.usd) + billableUsd(clip.usd)
  }, 0)
  const blank = !draft.title && !draft.direction && shots.every(s => !s.action && !s.dialogue)

  useEffect(() => {
    if (!initial.key) return
    try { sessionStorage.setItem(initial.key, JSON.stringify({ draft, cast, paste, premise })) } catch { /* Storage unavailable. */ }
  }, [initial.key, draft, cast, paste, premise])

  async function writeScript() {
    if (!premise.trim() || writing) return
    const board = useBoardStore.getState()
    if (board.teamRole === 'viewer') return
    setWriting(true)
    setError('')
    try {
      const id = studioActions.createOp('generate_text', { select: false })
      const op = board.get(id)
      if (!id || op?.kind !== 'op') throw new Error()
      board.updateElement(id, {
        name: t('AI 编剧'),
        args: { ...op.args, style: 'drama', instruction: dramaInstruction(premise, count, draft) },
      }, { history: false })
      const ok = await useStudioStore.getState().runOp(id)
      if (useBoardStore.getState().session !== board.session) return
      const writer = board.get(id)
      const result = writer?.kind === 'op' && board.get(writer.lastRun?.[0] ?? writer.outputIds.at(-1))
      if (!ok || !result || result.kind !== 'text' || !result.text.trim()) throw new Error()
      setPaste(result.text.trim())
      setMode('paste')
    } catch {
      setError(t('剧本未生成，请检查画布上的编剧节点。'))
    } finally {
      setWriting(false)
    }
  }

  function addToBoard() {
    const board = useBoardStore.getState()
    if (incomplete >= 0 || board.teamRole === 'viewer') return
    const ids = cast.filter(id => board.get(id)?.kind === 'image')
    const recipe = dramaRecipe(draft, ids.length, t)
    const final = studioActions.applyRecipe(recipe, {
      inputIds: ids, slotIds: Object.fromEntries(recipe.inputs.map((input, i) => [input.key, ids[i]])),
    }).at(-1)
    if (!final) return
    if (initial.key) {
      try { sessionStorage.removeItem(initial.key) } catch { /* Storage unavailable. */ }
    }
    created(final)
  }

  function focusShot(i: number) {
    requestAnimationFrame(() => {
      const el = list.current?.querySelectorAll('article')[i]
      el?.scrollIntoView({ block: 'nearest' })
      el?.querySelector('textarea')?.focus({ preventScroll: true })
    })
  }

  function move(i: number, to: number) {
    const next = shots.slice()
    next.splice(to, 0, ...next.splice(i, 1))
    patch({ shots: next })
    focusShot(to)
  }

  return <DialogContent className="native flex h-[min(810px,92dvh)] max-w-[1020px] flex-col gap-0 overflow-hidden bg-sheet! p-0">
    <header className="flex shrink-0 items-center gap-3 border-b border-line py-4 pl-5 pr-12">
      <Button size="icon" variant="ghost" aria-label={t('返回')} onClick={back}><ArrowLeft /></Button>
      <div className="grid size-10 shrink-0 place-items-center rounded-xl bg-onyx text-lime"><Clapperboard size={21} /></div>
      <div>
        <DialogTitle className="text-base">{t('视频短剧')}</DialogTitle>
        <DialogDescription className="mt-0.5 text-xs text-mute">
          {initial.original ? t('从原始剧本创建新版本，保留已有节点。') : t('逐镜生成关键帧和视频，最后按顺序拼接成片。')}
        </DialogDescription>
      </div>
    </header>
    <div className="grid min-h-0 flex-1 overflow-auto md:grid-cols-[32%_1fr] md:overflow-hidden">
      <aside className="flex min-w-0 flex-col gap-5 border-line p-5 text-[13px] font-semibold md:overflow-y-auto md:border-r">
        <label>{t('剧名')}
          <input className={field + ' mt-2'} value={draft.title} placeholder={t('未命名短剧')} maxLength={80} onChange={e => patch({ title: e.target.value })} />
        </label>
        <div className="space-y-2"><div>{t('画幅比例')}</div>
          <RatioCards label={t('画幅比例')} options={DRAMA_RATIOS} value={draft.ratio} onChange={ratio => patch({ ratio })} />
        </div>
        <label>{t('角色与视觉风格')}
          <textarea className={field + ' mt-2 block resize-y'} rows={4} maxLength={1200} placeholder={t('写下人物特征、服装、场景和光线，所有镜头共用。')}
            value={draft.direction} onChange={e => patch({ direction: e.target.value })} />
        </label>
        <div>
          <div className="flex justify-between gap-2">{t('角色参考图')}<span className="font-mono text-xs text-mute">{cast.length}/{MAX_CAST}</span></div>
          {images.length > 0 && <div className="mt-2 grid max-h-32 grid-cols-4 gap-1.5 overflow-auto p-0.5">
            {images.map(img => {
              const chosen = cast.includes(img.id)
              return <button key={img.id} aria-pressed={chosen} disabled={!chosen && cast.length >= MAX_CAST}
                className="relative aspect-square overflow-hidden rounded-lg border border-line bg-panel disabled:opacity-40 aria-pressed:ring-2 aria-pressed:ring-mark"
                onClick={() => setCast(chosen ? cast.filter(id => id !== img.id) : [...cast, img.id])}>
                <img className="size-full object-cover" loading="lazy" src={imageSrc(img.url, 128, img.remoteUrl)} alt={img.name || img.label || t('角色参考图')} />
                {chosen && <Check className="absolute right-1 top-1 size-4 rounded-full bg-lime p-0.5 text-lime-ink" />}
              </button>
            })}
          </div>}
          <div className="mt-2 font-normal">
            {/* Place library views on the canvas and use them as character references for the same person. */}
            <TalentBoardButton size="sm" disabled={cast.length >= MAX_CAST} views={(['front', '3q_left', 'full_body'] as const).slice(0, Math.max(1, MAX_CAST - cast.length))}
              onAdded={ids => {
                const added = ids.flatMap(id => { const el = useBoardStore.getState().get(id); return el?.kind === 'image' ? [el] : [] })
                setImages(cur => [...cur, ...added])
                setCast(cur => [...cur, ...added.map(el => el.id)].slice(0, MAX_CAST))
              }} />
          </div>
          <p className="mt-1.5 text-xs font-normal leading-5 text-mute">{t('可选画布上的图片或模特库的模特。留空时，后续镜头参考第一镜。')}</p>
        </div>
        <div className="space-y-3 border-t border-line pt-4 font-normal">
          <Button variant="outline" className="w-full" disabled={writing || mode !== 'shots'}
            onClick={() => dub(hasEpisode ? undefined : dubbedDrama(draft, cast, premise, locale))}>
            <MessageSquare />{hasEpisode ? t('继续编辑全剧配音') : t('带入全剧配音')}
          </Button>
          <DramaModel value={videoModel} change={videoModel => patch({ videoModel })} />
          <Switch label={t('同期对白')} description={t('让角色在镜头里开口说话。请选择支持同步生成声音的视频模型。')} checked={draft.audio} onChange={audio => patch({ audio })} />
          <Switch label={t('对白字幕')} description={t('拼接时将对白写入画面。')} checked={draft.subtitles} onChange={subtitles => patch({ subtitles })} />
          {!draft.audio && !draft.subtitles && shots.some(s => s.dialogue.trim()) &&
            <p className="text-xs text-mute">{t('音频和字幕均已关闭，对白仅保留在剧本中。')}</p>}
        </div>
      </aside>
      <section className="flex min-w-0 flex-col bg-panel md:min-h-0">
        <div className="flex shrink-0 flex-wrap items-center gap-2 px-5 pb-3 pt-4">
          <h3 className="mr-auto text-sm font-bold">{t('分镜脚本')} <span className="ml-1 font-mono text-xs text-mute">{pad(shots.length)}</span></h3>
          {mode === 'shots' ? <>
            {blank && <Button variant="ghost" size="sm" onClick={() => setDraft(exampleDrama(t))}>{t('使用示例')}</Button>}
            <Button size="sm" variant="outline" onClick={() => setMode('paste')}><FileText />{t('导入剧本')}</Button>
            <Button size="sm" variant="black" onClick={() => { setError(''); setMode('write') }}><Sparkles />{t('AI 编剧')}</Button>
          </> : <Button size="sm" variant="outline" disabled={writing} onClick={() => setMode('shots')}>{t('返回')}</Button>}
        </div>
        {mode === 'write' ? <div className="space-y-4 overflow-y-auto px-5 pb-5 text-[13px]">
          <label className="block font-semibold">{t('故事梗概')}
            <textarea className={field + ' mt-2 block'} rows={6} maxLength={2000} value={premise} disabled={writing}
              placeholder={t('写下故事的起因、冲突或结局，AI 会按镜头拆成画面与对白。')} onChange={e => setPremise(e.target.value)} />
          </label>
          <label className="flex items-center gap-3">{t('镜头数')}
            <FilmSelect label={t('镜头数')} className="w-24" value={String(count)} disabled={writing} onChange={v => setCount(Number(v))}
              options={Array.from({ length: MAX_SHOTS - 1 }, (_, i) => [String(i + 2), String(i + 2)])} />
          </label>
          <p className="text-xs leading-5 text-mute">{t('仅运行文本节点，剧本可预览和修改。')}</p>
          <Button disabled={writing || !premise.trim()} onClick={writeScript}><Sparkles />
            {writing ? t('正在写剧本…') : t('生成剧本')} · {costLabel(estimateTool('generate_text', scriptDefaults))}
          </Button>
          {error && <p role="alert" className="text-hot">{error}</p>}
        </div> : mode === 'paste' ? <div className="space-y-3 overflow-y-auto px-5 pb-5 text-[13px]">
          <p>{t('每行一个镜头，用竖线分隔画面和对白。可先选中画布上的文本再打开这里。')}</p>
          <textarea className={field + ' min-h-56'} rows={10} value={paste} onChange={e => setPaste(e.target.value)}
            aria-label={t('导入剧本')} placeholder={exampleDrama(t).shots.map(s => [s.action, s.dialogue].filter(Boolean).join(' | ')).join('\n')} />
          {parsed.some(shotTooLong) && <p role="alert" className="text-hot">{t('每镜画面最多 1800 字，对白最多 300 字。')}</p>}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs text-mute">{t('镜头数')} {parsed.length} / {MAX_SHOTS} · {t('每镜都要填写画面，限 2–12 镜。')}</span>
            <Button disabled={!canImport} onClick={() => { patch({ shots: parsed }); setMode('shots'); setPaste('') }}>{t('替换分镜')}</Button>
          </div>
        </div> : <>
          <div className="flex shrink-0 gap-1 px-5 pb-4">
            {shots.map((s, i) => <button key={i} style={{ flexGrow: s.seconds }} onClick={() => focusShot(i)}
              className="min-w-0 basis-0 rounded bg-onyx py-1 font-mono text-[11px] text-inverse transition-colors hover:bg-mark"
              aria-label={t('镜头') + ' ' + (i + 1)}>{pad(i + 1)}</button>)}
          </div>
          <div ref={list} className="space-y-3 px-5 pb-5 md:min-h-0 md:overflow-y-auto">
            {shots.map((shot, i) => {
              const start = shots.slice(0, i).reduce((sum, s) => sum + s.seconds, 0)
              const edit = (next: Partial<DramaShot>) => patch({ shots: shots.map((s, j) => i === j ? { ...s, ...next } : s) })
              return <article key={i} className="rounded-xl border border-line bg-sheet p-3.5 focus-within:border-mark/50">
                <div className="mb-3 flex flex-wrap items-center gap-2">
                  <span className="rounded-md bg-lime px-2 py-1 font-mono text-xs font-bold text-lime-ink">{pad(i + 1)}</span>
                  <span className="mr-auto font-mono text-[11px] text-mute">{time(start)} – {time(start + shot.seconds)}</span>
                  <div className="flex items-center">
                    <Button size="sm" variant="ghost" aria-label={t('上移镜头')} disabled={!i} onClick={() => move(i, i - 1)}><ArrowUp /></Button>
                    <Button size="sm" variant="ghost" aria-label={t('下移镜头')} disabled={i === shots.length - 1} onClick={() => move(i, i + 1)}><ArrowDown /></Button>
                    <Button size="sm" variant="ghost" aria-label={t('删除镜头')} disabled={shots.length <= 2} onClick={() => patch({ shots: shots.filter((_, j) => j !== i) })}><Trash2 /></Button>
                  </div>
                </div>
                <ShotControls shot={shot} index={i} change={edit} />
                <textarea rows={2} className={field + ' block resize-y'} aria-label={t('画面与动作')} placeholder={t('画面与动作')} maxLength={ACTION_LIMIT} value={shot.action}
                  onChange={e => edit({ action: e.target.value })} />
                <label className="mt-2 flex items-center gap-2 rounded-lg bg-panel px-3 focus-within:bg-mark/10">
                  <MessageSquare className="size-3.5 shrink-0 text-mute" />
                  <input value={shot.dialogue} className="min-w-0 flex-1 bg-transparent py-2 text-[13px] outline-none placeholder:text-mute" maxLength={DIALOGUE_LIMIT}
                    placeholder={t('角色名和对白（可选）')} aria-label={t('角色名和对白（可选）')} onChange={e => edit({ dialogue: e.target.value })} />
                </label>
                {draft.audio && !!shot.dialogue.trim() && <div className="mt-2"><DeliveryControls shot={shot} change={edit} /></div>}
              </article>
            })}
            <Button className="w-full border-dashed" variant="outline" disabled={shots.length >= MAX_SHOTS} onClick={() => {
              patch({ shots: [...shots, emptyShot()] })
              focusShot(shots.length)
            }}><Plus />{t('添加镜头')}</Button>
          </div>
        </>}
      </section>
    </div>
    {mode === 'shots' && <footer className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-t border-line px-5 py-3">
      <div className="mr-auto flex items-center gap-2 text-sm font-semibold">
        <span className="font-mono">{time(total)}</span><span className="text-xs text-mute">{draft.ratio} · 720p</span>
      </div>
      <span className="text-xs text-mute">{t('添加节点不扣积分，运行时计费。')}</span>
      <span className="text-xs font-semibold tabular-nums">{costLabel({ usd: price, calls: shots.length * 2 })}</span>
      <Button disabled={incomplete >= 0} onClick={addToBoard}><Workflow />{t('添加到画布')}</Button>
    </footer>}
  </DialogContent>
}
