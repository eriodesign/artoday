import { Aperture, ChevronDown, Images, Clapperboard, CodeXml } from 'lucide-react'
import type { ReactNode } from 'react'
import { imageSrc } from '@/lib/imageUrl'
import type { Assets, Fields, MarketFormSpec } from '@/lib/marketKit'
import { frameZone, storyLabel, storyOptics, storyOpticsArgs, storyOpticsLabel, storyOpticsNote, storyPrompt, storyRoles } from '@/lib/storyFrames'

type Props = {
  f: Fields
  assets: Assets
  spec: MarketFormSpec
  set: (key: string, value: unknown) => void
  upload: (key: string, label: string, max: number, required: boolean) => ReactNode
}

export function StoryEditor({ f, assets, spec, set, upload }: Props) {
  const story = spec.fields.find(field => field.n === 'story')!
  const shots: Fields[] = f.frames.slice(0, f.imageCount)
  const angles = spec.fields.find(field => field.n === 'frames')!.angles!
  const patch = (i: number, key: string, value: string) =>
    set('frames', f.frames.map((frame: Fields, j: number) => i === j ? { ...frame, [key]: value } : frame))
  return <>
    <label className="mk-field" data-field="story">{story.label} *
      <textarea rows={3} maxLength={1200} placeholder={story.placeholder} value={f.story} onChange={e => set('story', e.target.value)} />
    </label>
    <details className="mk-story-shared" open={spec.assets.some(slot => assets[slot.zone]?.length) || undefined}>
      <summary><Images size={15} /><strong>共用参考图</strong><span>选填</span><ChevronDown size={15} /></summary>
      <div className="space-y-4 pt-3">
        {storyRoles.map(({ key }) => {
          const shared = shots.flatMap((frame, i) => frame[key] === 'shared' ? [i + 1] : [])
          return <div key={key} className="space-y-1">
            {upload(key, storyLabel(key), 1, false)}
            <div className="text-xs text-mute">{shared.length ? '更换将影响镜头 ' + shared.join('、') : '当前没有镜头使用此图'} · 不会自动重跑</div>
          </div>
        })}
      </div>
    </details>
    <section className="space-y-3" data-field="frames" aria-label="逐镜安排">
      {shots.map((frame, i) => {
        const optics = storyOpticsArgs(frame)
        const summary = storyOpticsLabel(frame)
        const canApply = shots.some(shot => storyOptics.some(({ key }) => (shot[key] ?? 'auto') !== optics[key]))
        const refs = storyRoles.map(({ key, label }) => {
          const zone = frameZone(frame, i, key)
          return { key, label, zone, url: assets[zone]?.[0]?.url }
        })
        return <article key={i} className="mk-story-shot">
          <div className="mk-story-heading">
            <strong><Clapperboard size={15} />镜头 {String(i + 1).padStart(2, '0')}</strong>
            <select aria-label={'镜头 ' + (i + 1) + ' 机位'} value={frame.angle} onChange={e => patch(i, 'angle', e.target.value)}>
              {angles.map(a => <option key={a}>{a}</option>)}
            </select>
          </div>
          <textarea rows={2} maxLength={500} className="block w-full" value={frame.action} placeholder="描述镜头中的动作"
            aria-label={'镜头 ' + (i + 1) + ' 动作'} onChange={e => patch(i, 'action', e.target.value)} />
          <details className="text-xs">
            <summary><Aperture size={15} />焦距与光圈<span>{summary || '自动'}</span><ChevronDown size={15} /></summary>
            <div className="mk-story-roles mk-story-optics">
              {storyOptics.map(({ key, label, options }) => <label key={key}>{label}
                <select aria-label={'镜头 ' + (i + 1) + ' ' + label} value={optics[key]} onChange={e => patch(i, key, e.target.value)}>
                  {options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                </select>
              </label>)}
            </div>
            <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
              <span className="text-mute">由模型模拟镜头效果</span>
              {shots.length > 1 && <button type="button" disabled={!canApply} className="font-semibold disabled:opacity-40"
                onClick={() => set('frames', f.frames.map((shot: Fields, j: number) => j < shots.length ? { ...shot, ...optics } : shot))}>
                应用到全部 {shots.length} 镜
              </button>}
            </div>
          </details>
          <div className="mk-story-roles">{refs.map(({ key, label, url }) =>
            <label key={key} className="text-xs">
              <span className="flex h-6 items-center gap-1">{url && <img src={imageSrc(url, 128)} alt="" className="size-6 rounded object-cover" />}{label}</span>
              <select value={frame[key]} aria-label={'镜头 ' + (i + 1) + ' ' + label} onChange={e => patch(i, key, e.target.value)}>
                <option value="shared">共用</option><option value="own">独立</option><option value="off">停用</option>
              </select>
            </label>)}</div>
          {refs.filter(r => frame[r.key] === 'own').map(r => upload(r.zone, storyLabel(r.zone), 1, true))}
          <details className="text-xs text-mute">
            <summary><CodeXml size={15} />查看提示词<span>{refs.filter(r => r.url).length} 张参考</span><ChevronDown size={15} /></summary>
            {refs.filter(r => r.url).map((r, index) => <div key={r.key}>图 {index + 1} · {storyLabel(r.zone)}</div>)}
            <p className="mt-1 whitespace-pre-wrap break-words leading-relaxed">{[storyPrompt(f.story, frame), storyOpticsNote(frame)].filter(Boolean).join('\n')}</p>
          </details>
        </article>
      })}
    </section>
  </>
}
