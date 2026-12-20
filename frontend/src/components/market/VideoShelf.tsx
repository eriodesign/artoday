import { VideoEntryCard } from '@/components/video/VideoEntryCard'
import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { ArrowRight } from 'lucide-react'
import { useT } from '@/stores/locale'
import type { VideoEntry } from '@/components/video/entries'
import { VideoProjectDialog } from './VideoProjectDialog'
import { AppActions } from './AppPins'

export function VideoShelf({ entries, expand }: {
  entries: VideoEntry[]
  expand?: () => void
}) {
  const t = useT()
  const navigate = useNavigate()
  const [choice, choose] = useState<VideoEntry>()
  const openEntry = (entry: VideoEntry) => {
    if ('route' in entry && entry.route) {
      navigate(entry.route)
      return
    }
    choose(entry)
  }
  return <section className="space-y-3" aria-label={t('视频制作')}>
    <div className="between">
      <h2>{t('视频制作')}</h2>
      {expand && <button type="button" className="inline-flex items-center gap-1 text-sm hover:text-mark" onClick={expand}>
        {t('查看全部')} <ArrowRight size={15} />
      </button>}
    </div>
    <div className="native vt-shelf" data-featured={!!expand}>
      {(expand ? entries.slice(0, 4) : entries).map(entry => (
        <div key={entry.id} data-app-card>
          <VideoEntryCard entry={entry} onOpen={openEntry} />
          <AppActions id={'video:' + entry.id} title={entry.title} variant="video" />
        </div>
      ))}
    </div>
    <VideoProjectDialog choice={choice} close={() => choose(undefined)} />
  </section>
}
