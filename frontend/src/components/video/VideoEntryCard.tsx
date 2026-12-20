import { templateCovers, VideoTaskArt, entryArt } from './VideoTaskArt'
import type { VideoEntry } from './entries'
import '@/styles/videoStart.css'

export function VideoEntryCard({ entry, onOpen }: {
  entry: VideoEntry
  onOpen: (entry: VideoEntry) => void
}) {
  const seconds = 'recipe' in entry && entry.recipe.nodes.reduce((sum, node) =>
    node.tool === 'generate_video' ? sum + Number(node.args.duration) : sum, 0)
  const task = entryArt[entry.id]
  const duration = entry.id === 'episode' ? '30:00' : seconds ? seconds + 's' : null
  return <button type="button" className="vt-template" data-template={entry.id}
    aria-label={entry.title} aria-description={entry.desc} title={entry.desc} onClick={() => onOpen(entry)}>
    <span className="vt-thumb" data-task={task}>
      {task ? <VideoTaskArt task={task} /> : <img src={templateCovers[entry.id]} alt="" draggable={false} />}
      {duration && <span className="vt-duration">{duration}</span>}
    </span>
    <span className="vt-caption">
      <span>{entry.title}</span>
      <span>{entry.desc}</span>
    </span>
  </button>
}
