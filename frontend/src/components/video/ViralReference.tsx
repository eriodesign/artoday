import type { RefObject } from 'react'
import { Expand, Film, FolderOpen, Layers, Link2, Loader2, Play, Plus, Scissors, X } from 'lucide-react'
import { useT } from '@/stores/locale'
import type { ViralVideoRef } from '@/lib/viralVideo'

type Props = {
  player: RefObject<HTMLVideoElement | null>
  clip: ViralVideoRef | null
  onDuration: (seconds: number) => void
  maxSeconds?: number
  busy: boolean
  upload: () => void
  link: () => void
  community: () => void
  library: () => void
  preview: () => void
  remove: () => void
  trim: () => void
}

export function ViralReference({ player, clip, onDuration, maxSeconds, busy, upload, link, community, library, preview, remove, trim }: Props) {
  const t = useT()
  const actions = [
    { label: '粘贴链接', icon: Link2, run: link },
    { label: '素材库', icon: FolderOpen, run: library },
    { label: '爆款社区', icon: Layers, run: community },
  ]
  return <section className="viral-reference">
    <div className="viral-heading">
      <h2>{t('参考视频')} <span className="text-hot" aria-label={t('必选')}>*</span></h2>
      {clip && !busy ? <button type="button" className="viral-inline" onClick={remove}>
        <X size={14} />{t('移除')}
      </button> : <span className="viral-note">MP4 · MOV · WebM</span>}
    </div>
    <div className="viral-stage" data-ready={!!clip && !busy}>
      {busy ? <span className="flex items-center gap-2"><Loader2 className="animate-spin" size={19} />{t('正在上传参考视频…')}</span>
        : clip ? <>
          <video controls playsInline ref={player} preload="metadata" poster={clip.posterUrl} src={clip.url}
            onLoadedMetadata={e => {
              const seconds = e.currentTarget.duration
              if (!clip.duration && Number.isFinite(seconds) && seconds > 0) onDuration(seconds)
            }} />
          <button type="button" className="viral-expand" aria-label={t('预览参考视频')} onClick={() => { player.current?.pause(); preview() }}>
            <Expand size={16} />
          </button>
        </> : <button type="button" onClick={upload} className="viral-drop">
          <span className="viral-film" aria-hidden="true"><span><Film size={44} strokeWidth={1.15} /></span><span><Play size={29} strokeWidth={1.4} fill="currentColor" /></span></span>
          <strong><Plus size={16} />{t('上传参考视频')}</strong>
          <small>{t('或拖入视频文件')}</small>
        </button>}
    </div>
    {clip && !busy && <div className="viral-video-info">
      <span className="truncate" title={clip.name}>{clip.name}</span>
      {clip.duration ? <span>{clip.duration.toFixed(1)}s</span> : null}
      {(clip.duration ?? 0) > 1 && <button type="button" className="viral-inline" onClick={() => { player.current?.pause(); trim() }}>
        <Scissors size={14} />{t('裁剪片段')}
      </button>}
    </div>}
    {maxSeconds && clip?.duration && clip.duration > maxSeconds + .001 ? <p className="viral-note my-2">
      {t('仅参考开头 {seconds} 秒，保留原速和声音。可裁剪其他片段。').replace('{seconds}', String(maxSeconds))}
    </p> : null}
    <div className="viral-imports">
      {clip && <button type="button" disabled={busy} title={t('替换视频')} aria-label={t('替换视频')} onClick={upload}><Plus size={16} /></button>}
      {actions.map(a => <button type="button" key={a.label} onClick={a.run} disabled={busy}><a.icon size={14} />{t(a.label)}</button>)}
    </div>
  </section>
}
