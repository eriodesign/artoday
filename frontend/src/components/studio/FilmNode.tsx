import { memo } from 'react'
import { Handle, Position, type NodeProps } from '@xyflow/react'
import { ArrowUpRight, Clapperboard, Clock3 } from 'lucide-react'
import { useT } from '@/stores/locale'
import { useBoardStore } from '@/stores/board'
import { openFilm } from '@/stores/filmDesk'
import { duration, timecode } from '@/lib/episode'
import type { BoardNodeData } from './BoardNodes'

export const FilmNode = memo(function FilmNode({ data, selected }: NodeProps & { data: BoardNodeData }) {
  const t = useT()
  const viewer = useBoardStore(s => s.teamRole === 'viewer')
  if (data.el.kind !== 'film') return null
  const { id, plan } = data.el
  const series = [plan, ...data.el.chapters ?? []]
  const scenes = series.flatMap(e => e.scenes)
  const seconds = scenes.reduce((sum, scene) => sum + duration(scene), 0)
  const takes = scenes.flatMap(s => s.shots)
  const written = takes.filter(s => s.action.trim()).length
  return <article className={'film-node' + (selected ? ' board-media-selected' : '')}>
    <Handle type="target" position={Position.Left} id="references" style={{ top: '25%' }} isConnectable={false} className="board-handle" data-port-kind="image" />
    <Handle type="target" position={Position.Left} id="reels" style={{ top: '75%' }} isConnectable={false} className="board-handle" data-port-kind="video" />
    <header className="flex h-10 shrink-0 items-center gap-2 border-b border-line px-4 font-semibold">
      <Clapperboard size={16} className="text-mark" />{t('影视工作台')}
      <span className="ml-auto text-mute tabular-nums">{plan.ratio} · {plan.language.toUpperCase()}</span>
    </header>
    <div className="flex min-h-0 flex-1 flex-col justify-center gap-2 px-4">
      <h3 className="truncate text-base font-semibold">{plan.title || t('未命名短剧')}</h3>
      <div className="flex items-center gap-1.5 text-mute tabular-nums"><Clock3 size={13} />
        {timecode(seconds)} · {series.length > 1 && series.length + ' EP · '}{scenes.length} {t('场次')} · {takes.length} {t('镜头')}
      </div>
      <div className="film-reel" style={{ gap: Math.min(3, 120 / scenes.length) }}>
        {scenes.map(s => <i key={s.id} style={{ flex: duration(s) }} title={s.beat}
          className={s.shots.every(r => r.action.trim()) ? 'ready' : s.beat || s.shots.some(r => r.action.trim()) ? 'started' : ''} />)}
      </div>
    </div>
    <footer className="flex items-center justify-between gap-2 px-4 pb-3">
      <span className="min-w-0 truncate text-mute tabular-nums">{t('分镜脚本')}　{written} / {takes.length}</span>
      <button className="nodrag inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg bg-lime/20 px-3 font-semibold text-mark hover:bg-lime/35 disabled:opacity-50"
        disabled={viewer || data.locked} onClick={() => openFilm(undefined, id)}>
        {t('进入工作台')}<ArrowUpRight size={14} />
      </button>
    </footer>
  </article>
})
