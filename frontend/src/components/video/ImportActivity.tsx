import { useEffect, useState } from 'react'
import { Check, Loader2 } from 'lucide-react'
import { useT } from '@/stores/locale'
import { downloadPercent, importStages, type ImportEvent } from '@/lib/videoImportProgress'

export type Activity = ImportEvent & { since: number }

export function withEvent(events: Activity[], event: ImportEvent, now: number) {
  const last = events.at(-1)
  const same = last?.stage === event.stage && last.attempt === event.attempt
  const update = { ...event, since: same ? last.since : now }
  // A second candidate replaces a failed attempt, which must not appear as completed.
  const previous = event.stage === 'download' ? events.filter(e => e.stage !== 'download' && e.stage !== 'probe')
    : same ? events.slice(0, -1) : events
  return [...previous, update]
}

function size(bytes: number) {
  return bytes < 1048576 ? Math.ceil(bytes / 1024) + ' KB' : (bytes / 1048576).toFixed(1) + ' MB'
}

export function ImportActivity({ events, state }: { events: Activity[]; state: 'active' | 'done' | 'failed' }) {
  const t = useT()
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (state !== 'active') { setNow(Date.now()); return }
    const timer = window.setInterval(() => setNow(Date.now()), 500)
    return () => clearInterval(timer)
  }, [state])
  const current = events.at(-1)!
  const elapsed = Math.max(0, Math.floor((now - events[0].since) / 1000))
  const pct = downloadPercent(current)
  const seconds = (now - current.since) / 1000
  const eta = current.bytes && current.total && seconds > 1 && current.total > current.bytes
    ? Math.ceil(seconds * (current.total - current.bytes) / current.bytes) : 0
  const title = state === 'done' ? t('已保存到素材库') : t(importStages[current.stage])
  return <section className="rounded-xl border border-line bg-panel/60 p-3.5 text-xs tabular-nums" data-import-stage={current.stage}>
    <div className="flex items-center justify-between gap-3">
      <strong className="flex items-center gap-2 text-[13px]" role="status">
        {state === 'active' ? <Loader2 className="animate-spin text-mark" size={15} /> : state === 'done' ? <Check size={15} className="text-mark" /> : null}
        {title}{state === 'active' && pct != null && <span className="text-mark">{pct}%</span>}
      </strong>
      <span className="shrink-0 text-mute">{t('已用时')} {elapsed}s</span>
    </div>
    {current.stage === 'download' && <div className="mt-2.5">
      {pct != null && <div role="progressbar" aria-label={title} aria-valuenow={pct} className="mb-2 h-1.5 overflow-hidden rounded-full bg-line">
        <div className="h-full rounded-full bg-mark transition-[width]" style={{ width: pct + '%' }} />
      </div>}
      <div className="flex justify-between gap-2 text-mute">
        <span>{(current.attempt ?? 1) > 1 && t('尝试备用地址') + ' ' + current.attempt + ' · '}{size(current.bytes || 0)}{current.total ? ' / ' + size(current.total) : ''}</span>
        {state === 'active' && eta > 0 && <span>{t('下载预计还需')} {eta}s</span>}
      </div>
    </div>}
    {events.length > 1 && <ol className="mt-3 flex flex-wrap gap-x-3 gap-y-1.5 border-t border-line pt-2.5 text-[11px] text-mute">
      {events.slice(0, state === 'done' ? events.length : -1).map(item =>
        <li key={item.stage} className="inline-flex items-center gap-1"><Check size={12} className="text-mark" />{t(importStages[item.stage])}
          {item.bytes ? ' · ' + size(item.bytes) : ''}</li>)}
    </ol>}
  </section>
}
