import { ScrubField } from '@/components/ui/ScrubField'
import { FilmSelect } from './FilmSelect'
import { useEffect, useRef } from 'react'
import { ArrowUp, Camera, Check, CircleCheck, Clapperboard, Copy, Film, MapPin } from 'lucide-react'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { useT } from '@/stores/locale'
import { imageSrc } from '@/lib/imageUrl'
import { downloadBlob } from '@/lib/media'
import { pad, sceneReferences, timecode, type Blocking, type Episode, type Scene, type inspectScene } from '@/lib/episode'

type Status = ReturnType<typeof inspectScene>

export function downloadBreakdown(data: Episode, states: Status[]) {
  let at = 0
  const scenes = data.scenes.map((s, index) => ({
    ...s, scriptDraft: undefined,
    shots: states[index].rows.map(({ shot, approved, video, frame, clip }, i) => {
      const start = timecode(at)
      at += shot.seconds
      const { guide, images } = sceneReferences(data, s, shot)
      return { ...shot, number: pad(index + 1) + '-' + pad(i + 1), start, end: timecode(at), guide,
        images: images.map(r => r.image), approved, frame: frame?.id, clip: clip?.id, video: video?.id }
    }),
  }))
  const manifest = { ...data, outlineDraft: undefined, importDraft: undefined, scenes }
  downloadBlob(new Blob([JSON.stringify(manifest, null, 2)], { type: 'application/json' }), (data.title.trim() || 'film') + '.json')
}

interface TrackProps {
  data: Episode
  states: Status[]
  starts: number[]
  seconds: number
  reviewed: number
  count: number
  index: number
  focus: number
  busy: boolean
  selectScene: (index: number) => void
  selectShot: (index: number) => void
}

export function FilmTrack({ data, states, starts, seconds, reviewed, count, index, focus, busy, selectScene, selectShot }: TrackProps) {
  const t = useT()
  const rail = useRef<HTMLElement>(null)
  useEffect(() => {
    rail.current?.querySelectorAll('[aria-current="true"]').forEach(el => el.scrollIntoView({ block: 'nearest', inline: 'nearest' }))
  }, [index, focus])
  let at = starts[index]
  return <section data-film-desk="" ref={rail} className="film-track">
    <header>
      <Clapperboard size={15} /><strong>{t('分场大纲')}</strong><b>{timecode(seconds)}</b>
      <span>{states.length} {t('场次')} · {count} {t('镜头')}</span>
      <span className="ml-auto flex items-center gap-2 text-lime"><CircleCheck size={14} />{t('已审核')} {timecode(reviewed)}</span>
    </header>
    <div className="scene-strip">
      {states.map((state, i) => <button key={data.scenes[i].id} aria-current={index === i}
        disabled={busy} aria-label={t('场次') + ' ' + pad(i + 1)} onClick={() => selectScene(i)}
        title={timecode(starts[i]) + ' · ' + data.scenes[i].beat} style={{ flex: state.seconds }}
        className={state.approved ? 'approved' : state.synced ? 'synced' : ''}>
        {pad(i + 1)}{states.length <= 8 && <span className="truncate">{data.scenes[i].beat}</span>}
      </button>)}
    </div>
    <div className="shot-strip">
      {states[index].rows.map((r, i) => {
        const start = at
        at += r.shot.seconds
        return <button key={i} disabled={busy} aria-current={focus === i} style={{ flex: r.shot.seconds }}
          title={r.shot.action} aria-label={t('镜头') + ' ' + pad(i + 1)} onClick={() => selectShot(i)}>
          {r.image && <img alt="" src={imageSrc(r.image.url, 256, r.image.remoteUrl)} />}
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 font-mono"><b>{pad(index + 1)}-{pad(i + 1)}</b>{timecode(start)}
              {r.approved ? <Check className="text-lime" size={14} /> : r.done && <Film size={12} />}</div>
            <p className="truncate">{r.shot.dialogue || r.shot.action || t('待生成')} </p>
          </div>
        </button>
      })}
    </div>
  </section>
}

export function Staging({ data, index, edit, mode }: { mode: 'floor' | 'controls' | 'both'; data: Episode; index: number; edit: (p: Partial<Scene>) => void }) {
  const t = useT()
  const scene = data.scenes[index]
  const last = data.scenes[index - 1]
  const { set, cast } = sceneReferences(data, scene)
  const update = (id: string, p: Blocking) => edit({ blocking: { ...scene.blocking, [id]: p } })
  const positions = cast.map((r, i): Blocking => scene.blocking?.[r.id] ??
    { x: Math.round((i + 1) * 100 / (cast.length + 1)), y: 50, angle: 180, pose: 'stand' })
  const clamp = (n: number) => Math.max(6, Math.min(94, Math.round(n)))
  const move = (i: number, x: number, y: number) => update(cast[i].id, { ...positions[i], x: clamp(x), y: clamp(y) })
  const overlap = positions.some((p, i) => positions.some((q, j) => j < i && Math.hypot(p.x - q.x, p.y - q.y) < 12))
  return <section className="film-blocking">
    <header className="flex items-center gap-2 font-semibold">
      <MapPin size={15} /><span className="mr-auto truncate">{set.name || t('场景')}</span>
      {last && <Button variant="outline" size="sm" onClick={() => edit({ blocking: last.blocking, lighting: last.lighting, props: last.props })}>
        <Copy />{t('沿用上一场')}</Button>}
    </header>
    {mode !== 'controls' && <>
    <p className="text-xs text-mute">{t('拖动角色设定站位，箭头表示朝向。虚线角色尚未定位。')}</p>
    <div className="film-floor">
      {cast.map((r, i) => {
        const p = positions[i]
        return <button key={r.id} aria-label={r.name || t('角色') + pad(i + 1)}
          data-placed={!!scene.blocking?.[r.id]} style={{ left: p.x + '%', top: p.y + '%' }}
          onPointerDown={e => {
            e.currentTarget.setPointerCapture(e.pointerId)
            update(r.id, p)
          }}
          onPointerMove={e => {
            if (!e.currentTarget.hasPointerCapture(e.pointerId)) return
            const box = e.currentTarget.parentElement!.getBoundingClientRect()
            move(i, (e.clientX - box.left) * 100 / box.width, (e.clientY - box.top) * 100 / box.height)
          }}
          onKeyDown={e => {
            if (!e.key.startsWith('Arrow')) return
            e.preventDefault()
            move(i, p.x + (e.key === 'ArrowLeft' ? -2 : e.key === 'ArrowRight' ? 2 : 0),
              p.y + (e.key === 'ArrowUp' ? -2 : e.key === 'ArrowDown' ? 2 : 0))
          }}>
          <ArrowUp size={17} style={{ transform: 'rotate(' + p.angle + 'deg) translateY(-23px)' }} />{pad(i + 1)}
        </button>
      })}
      <span><Camera size={14} />{t('机位')}</span>
    </div>
    {overlap && <p className="text-xs text-hot">{t('角色站位重叠')}</p>}
    </>}
    {mode !== 'floor' && cast.map((r, i) => {
      const p = positions[i]
      return <div key={r.id} className="flex items-center gap-2">
        <b className="mr-auto truncate">{pad(i + 1)}　{r.name || t('角色')}</b>
        <FilmSelect label={t('姿势')} className="w-24 shrink-0" value={p.pose} onChange={pose => update(r.id, { ...p, pose: pose as Blocking['pose'] })}
          options={[['stand', t('站立')], ['sit', t('坐下')], ['move', t('移动')]]} />
        <ScrubField className="w-1/3 shrink-0 self-stretch" label={t('朝向')} min={0} max={360} step={5}
          value={p.angle} suffix="°" onChange={angle => update(r.id, { ...p, angle })} />
      </div>
    })}
    {mode !== 'floor' && <>
    <label>{t('光线与时段')}<Input value={scene.lighting ?? ''} maxLength={180} onChange={e => edit({ lighting: e.target.value })} /></label>
    {data.props?.map(r => {
      const on = Object.hasOwn(scene.props ?? {}, r.id)
      return <div key={r.id} className="flex items-center gap-3">
        <button className="rounded-md border border-line px-3 py-2 aria-pressed:bg-lime aria-pressed:text-black" aria-pressed={on}
          onClick={() => {
            const props = { ...scene.props }
            if (on) delete props[r.id]
            else props[r.id] = ''
            edit({ props })
          }}>{r.name || t('道具')}</button>
        {on && <Input className="min-w-0 flex-1" aria-label={t('位置与状态')} placeholder={t('位置与状态')} maxLength={140} value={scene.props![r.id]}
          onChange={e => edit({ props: { ...scene.props, [r.id]: e.target.value } })} />}
      </div>
    })}
    {!data.props?.length && <p className="text-xs text-mute">{t('在全剧设定中添加道具后，可在这里记录每场的位置与状态。')}</p>}
    </>}
  </section>
}
