import { useRef, useState, type PointerEvent } from 'react'
import { Link } from 'react-router-dom'
import { ChevronLeft, ChevronRight, Download, MapPin, MousePointer2, Pencil, RefreshCw, Square, X } from 'lucide-react'
import { appWorkURL, useTeamQuery, type Anchor, type Point, type TeamGroups, type WorkDetail, type WorkNote, type WorkOutput } from '@/api/work'
import { canChange, Modal, when, who } from './common'
import { discussionURL, Discussion } from './Discussion'

export const redoURL = (work: WorkDetail, output: WorkOutput) => {
  const instance = work.instances.find(i => i.id === output.instance_id)
  if (!instance || instance.app_id === 'run-result' || !/^\d+:\d+$/.test(output.slot) || !canChange(work) || !work.permissions.propose || instance.project_id) return ''
  return appWorkURL(work.id, instance, { target: output.id, rendition: output.output_version_id, parent: output.run_id || '', proposal: work.permissions.edit ? '' : '1' })
}
const markers = [['point', '标点', MapPin], ['rect', '矩形', Square], ['stroke', '画笔', Pencil]] as const
const clamp = (v: number) => Math.min(1, Math.max(0, v))
function position(e: PointerEvent<SVGSVGElement>): Point {
  const b = e.currentTarget.getBoundingClientRect()
  return { x: clamp((e.clientX - b.left) / b.width), y: clamp((e.clientY - b.top) / b.height) }
}

function Mark({ anchor }: { anchor: Anchor }) {
  const points = anchor.points || []
  const [a,b] = points
  if (anchor.kind === 'point' && a) return <circle cx={a.x * 1000} cy={a.y * 1000} r="13" />
  if (anchor.kind === 'rect' && a && b) return <rect x={Math.min(a.x, b.x) * 1000} y={Math.min(a.y, b.y) * 1000}
    width={Math.abs(b.x - a.x) * 1000} height={Math.abs(b.y - a.y) * 1000} />
  if (anchor.kind === 'stroke') return <polyline points={points.map(p => p.x * 1000 + ',' + p.y * 1000).join(' ')} />
  return null
}

export function OutputViewer({ work, roster, outputs = work.outputs, index, version, close, change, initial }: {
  work: WorkDetail; roster: TeamGroups; outputs?: WorkOutput[]; index: number; version?: string; close: () => void
  change: (v: number) => void; initial?: WorkNote
}) {
  const output = outputs[index]
  const value = output.value
  const { data: notes = [] } = useTeamQuery<WorkNote[]>(discussionURL(work.id, output.output_version_id), value.kind === 'image')
  const marks = notes.filter(n => !n.parent_id && n.status !== 'resolved' && n.anchor.points?.length)
  const [show, toggle] = useState(true)
  const video = useRef<HTMLVideoElement>(null)
  const [tool, pick] = useState<'point' | 'rect' | 'stroke'>('point')
  const [anchor, setAnchor] = useState<Anchor | undefined>(initial?.anchor)
  const [start, setStart] = useState<number>(initial?.anchor.start || 0)
  const [end, setEnd] = useState<number>(initial?.anchor.end || 0)
  const dragging = useRef(false)
  const redo = !version || version === work.head_id ? redoURL(work, output) : ''
  const clear = () => { setAnchor(undefined); setStart(0); setEnd(0) }
  const focus = (note: WorkNote) => {
    setAnchor(note.anchor)
    if (note.anchor.kind === 'time') {
      setStart(note.anchor.start || 0)
      setEnd(note.anchor.end || 0)
      if (video.current) video.current.currentTime = note.anchor.start ?? 0
    }
  }
  const time = (a: number, b: number) => {
    const from = Math.max(0, a || 0)
    const until = Math.max(0, b || 0)
    setStart(from)
    setEnd(until)
    setAnchor({ kind: 'time', start: from, end: until })
  }
  const draw = (e: PointerEvent<SVGSVGElement>) => {
    if (!dragging.current || tool === 'point') return
    const p = position(e)
    setAnchor(prev => {
      if (!prev?.points?.length) return prev
      return { kind: tool, points: tool === 'rect' ? [prev.points[0], p] : [...prev.points.slice(0, 499), p] }
    })
  }
  return <Modal wide title={(value.label || work.title) + ' · ' + (index + 1) + ' / ' + outputs.length} close={close}>
    <div className="tw-viewer">
      <div className="tw-preview">
        <div className="tw-between tw-wrap">
          <div className="tw-line"><button className="tw-icon" aria-label="上一项" disabled={index === 0} onClick={() => change(index - 1)}><ChevronLeft size={18} /></button>
            <button className="tw-icon" aria-label="下一项" disabled={index + 1 === outputs.length} onClick={() => change(index + 1)}><ChevronRight size={18} /></button></div>
          {value.kind === 'image' && <div className="tw-tabs">{markers.map(([kind, label, Icon]) =>
            <button key={kind} aria-label={label} title={label} aria-pressed={tool === kind} onClick={() => { pick(kind); clear() }}><Icon size={15} />{label}</button>)}</div>}
          {!!marks.length && <button className="tw-link" aria-pressed={show} onClick={() => toggle(!show)}>{show ? '隐藏标记' : '显示标记'} {marks.length}</button>}
          <button className="tw-icon" aria-label="清除标记" disabled={!anchor} onClick={clear}><X size={16} /></button>
        </div>
        <div className="tw-stage">
          {value.kind === 'image' ? <div className="tw-image-wrap">
            <img src={value.url} draggable={false} alt={value.label || work.title} />
            <svg aria-label="图片批注" className="tw-ink" viewBox="0 0 1000 1000" preserveAspectRatio="none"
              onPointerDown={e => {
                if (e.button !== 0) return
                e.currentTarget.setPointerCapture(e.pointerId)
                dragging.current = true
                const p = position(e)
                setAnchor({ kind: tool, points: tool === 'point' ? [p] : [p, p] })
              }} onPointerMove={draw} onPointerUp={e => { draw(e); dragging.current = false }} onPointerCancel={() => { dragging.current = false }}>
              {show && marks.map(n => <g key={n.id} opacity={anchor ? .45 : .9}><Mark anchor={n.anchor} /></g>)}
              {anchor && <Mark anchor={anchor} />}
            </svg>
            {show && marks.map((n, i) => {
              const p = n.anchor.points![0]
              return <button key={n.id} className="tw-pin" title={n.body} aria-label={'批注 ' + (i + 1) + ' · ' + n.body}
                style={{ left: clamp(p.x) * 100 + '%', top: clamp(p.y) * 100 + '%' }}
                onClick={e => {
                  focus(n)
                  const note = e.currentTarget.closest('.tw-viewer')?.querySelector<HTMLElement>('#note-' + CSS.escape(n.id))
                  note?.scrollIntoView({ block: 'nearest' })
                  note?.querySelector('button')?.focus({ preventScroll: true })
                }}>{i + 1}</button>
            })}
          </div> : value.kind === 'video' ? <video ref={video} src={value.url} controls playsInline onLoadedMetadata={() => {
            if (video.current && start) video.current.currentTime = start
          }} onTimeUpdate={() => {
            if (end > start && video.current && video.current.currentTime >= end) video.current.pause()
          }} /> : <div data-i18n-skip className="tw-text-output" onMouseUp={e => {
            const sel = window.getSelection()
            const quote = sel?.toString().trim()
            if (quote && e.currentTarget.contains(sel?.anchorNode || null)) setAnchor({ kind: 'quote', quote: quote.slice(0, 1500) })
          }}>{value.text}</div>}
        </div>
        {value.kind === 'video' && <div className="tw-line tw-wrap tw-time">
          <button className="tw-btn" onClick={() => time(Number(video.current?.currentTime.toFixed(2)), 0)}>标记当前时间</button>
          <input type="number" aria-label="开始秒数" step=".1" min={0} value={start} onChange={e => time(+e.target.value, end)} /> –
          <input type="number" aria-label="结束秒数" step=".1" min={start} value={end || ''} onChange={e => time(start, +e.target.value)} /> s</div>}
        <div className="tw-between tw-wrap"><small>{who(roster, output.creator_id)} · {when(output.created_at)}</small>
          <div className="tw-line">
            {value.url && <a className="tw-btn" href={value.url} download={value.label || 'result'}><Download size={14} />下载</a>}
            {redo && <Link className="tw-btn tw-primary" to={redo}><RefreshCw size={14} />只重做这一项</Link>}
          </div></div>
      </div>
      <Discussion key={output.output_version_id} work={work} roster={roster} output={output} version={version}
        anchor={anchor} onSelect={focus} onPosted={clear} />
    </div>
  </Modal>
}
