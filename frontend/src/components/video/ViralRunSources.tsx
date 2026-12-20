import { useState, type RefObject } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Play } from 'lucide-react'
import { getFlowRun, type FlowRun } from '@/api/flows'
import { useTeam } from '@/api/work'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { DisplayImage } from '@/components/ui/display-image'
import { viralPreviewId, viralRunSources } from '@/lib/viralHistory'
import { useClipUrl } from './ViralPlaybackState'
import { useT } from '@/stores/locale'

export function useViralRunSources(run: FlowRun) {
  const { uid, team } = useTeam()
  const id = viralPreviewId(run)
  const preview = useQuery({
    queryKey: ['viral-preview', uid, team, id],
    enabled: !!uid && !!id,
    queryFn: ({ signal }) => getFlowRun(id!, signal),
    retry: false, gcTime: 0, staleTime: Infinity,
  })
  return viralRunSources(run, preview.data)
}

export function ViralRunSources({ run, player }: { run: FlowRun; player: RefObject<HTMLVideoElement | null> }) {
  const t = useT()
  const [open, setOpen] = useState<string>()
  const sources = useViralRunSources(run)
  const preview = useClipUrl('source', sources?.cards.find(c => c.video)?.urls[0])
  if (!sources) return null
  const selected = sources.cards.find(c => c.label === open)
  return <div className="space-y-2" data-testid="viral-run-sources">
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2" role="group" aria-label={t('画面来源')}>
      {sources.cards.map(({ label, urls, video }) => (
        <button key={label} type="button" aria-haspopup="dialog"
          className="group flex items-center gap-2 text-xs font-medium hover:text-mark"
          onClick={() => { player.current?.pause(); setOpen(label) }}>
          <span className="relative grid size-12 shrink-0 place-items-center overflow-hidden rounded-lg border border-line bg-panel group-hover:border-mark">
            {video ? <>
              <video className="absolute size-full object-cover" muted playsInline preload="metadata" src={preview} />
              <span className="relative grid size-6 place-items-center rounded-full bg-black/60 text-white"><Play size={12} fill="currentColor" /></span>
            </> : <DisplayImage original={urls[0]} variant={128} alt="" className="absolute size-full object-cover" />}
            {urls.length > 1 && <span className="absolute bottom-0 right-0 rounded-tl-md bg-black/70 px-1 text-[10px] text-white">+{urls.length - 1}</span>}
          </span>
          {t(label)}
        </button>
      ))}
    </div>
    <p className="viral-note">{sources.firstFrame
      ? t('原片用于分析，视频生成只接收首帧和文字。')
      : t('原片参与视频生成，便于还原运镜和节奏。')}</p>
    <Dialog open={!!selected} onOpenChange={visible => { if (!visible) setOpen(undefined) }}>
      <DialogContent className="native max-w-2xl">
        <DialogTitle className="pr-8">{selected && t(selected.label)}</DialogTitle>
        {selected && <div className="flex max-h-[72dvh] items-center gap-2 overflow-auto">
          {selected.video
            ? <video className="mx-auto max-h-[72dvh] w-full rounded-lg bg-black object-contain" controls autoPlay playsInline src={preview} />
            : selected.urls.map(url => <DisplayImage key={url} original={url} alt={t(selected.label)}
                className="mx-auto max-h-[72dvh] min-w-0 rounded-lg object-contain" />)}
        </div>}
      </DialogContent>
    </Dialog>
  </div>
}
