import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowUpRight, Check, CheckCircle2, ChevronLeft, ChevronRight, CircleDot, MapPin, MessageCircle, RotateCcw, Send, X } from 'lucide-react'
import { toast } from 'sonner'
import { newKey, teamWrite, useTeamAction, type Point, type TeamGroups } from '@/api/work'
import type { FlowValue } from '@/api/flows'
import { imageSrc, originalImageSrc } from '@/lib/imageUrl'
import { Face, person, when, who } from './common'
import '@/styles/imageReview.css'

type Decision = 'approved' | 'changes'
type Action = Decision | 'comment' | 'reply'
type Note = { id: string; actor_id: string; action: Action; body: string; point?: Point; created_at: string }
export type Picture = { image_key?: string; value: FlowValue; feedback?: Note[]; image_state?: Decision }
export type Tile = { key: string; url: string; state?: Action }
type Draft = { text?: string; point?: Point; request?: string }
const labels = { approved: '已通过', changes: '需修改', comment: '已点评', reply: '已回复' }
const at = (point: Point) => ({ left: point.x * 100 + '%', top: point.y * 100 + '%' })

export function ImageStrip({ tiles, current, select }: { tiles: Tile[]; current?: string; select: (key: string) => void }) {
  const rail = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (current) rail.current?.querySelector('[aria-current]')?.scrollIntoView({ inline: 'nearest', block: 'nearest' })
  }, [current])
  return <div className="ir-strip" ref={rail}>
    {tiles.map(({ key, url, state }, i) => <button key={key} onClick={() => select(key)}
      aria-current={current === key ? 'true' : undefined} aria-label={'第 ' + (i + 1) + ' 张 · ' + (state ? labels[state] : '查看图片')}>
      <img loading="lazy" alt="" src={imageSrc(url, 256) || url} />
      {state && <span className="ir-badge" data-state={state} title={labels[state]}>
        {state === 'approved' ? <Check size={13} /> : state === 'changes' ? <RotateCcw size={12} /> : <MessageCircle size={12} />}
      </span>}
    </button>)}
  </div>
}

export function ImageReview({ pictures, manager, author, path, roster, selected, select, tools, linked }: {
  pictures: Picture[]; manager: boolean; author: string; path: string; roster: TeamGroups
  selected: string; select: (key: string) => void; tools: (image: Picture) => ReactNode; linked: boolean
}) {
  const { busy, perform } = useTeamAction()
  const [drafts, setDrafts] = useState<Record<string, Draft>>({})
  const [focus, highlight] = useState('')
  const [hint, warn] = useState('')
  const [ratio, size] = useState(1)
  const [loaded, ready] = useState('')
  const [failed, fail] = useState('')
  const input = useRef<HTMLTextAreaElement>(null)
  const thread = useRef<HTMLDivElement>(null)
  const key = selected || pictures[0].image_key!
  const index = pictures.findIndex(p => p.image_key === key)
  const picture = pictures[index]
  const notes = picture?.feedback || []
  const draft = drafts[key] || {}
  const body = draft.text?.trim() || ''
  const canReply = !manager && !!notes.length
  const canWrite = manager || canReply
  const change = (patch: Draft) => {
    setDrafts(existing => ({ ...existing, [key]: { ...existing[key], ...patch, request: newKey() } }))
    warn('')
  }
  const go = (next: string) => {
    if (!busy && next && next !== key) {
      highlight('')
      warn('')
      ready('')
      select(next)
    }
  }
  const jump = (delta: number) => go(pictures[index + delta]?.image_key || '')
  const gallery = useRef<HTMLDivElement>(null)
  useEffect(() => {
    // Disabling the submit button can move focus back to the document.
    const arrows = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.isComposing || !(e.target instanceof HTMLElement)) return
      if (e.target.closest('input,textarea,select,[contenteditable=true]')) return
      const dialog = gallery.current?.closest('[role=dialog]')
      if (!dialog || dialog.closest('[aria-hidden=true]') || (e.target !== document.body && !dialog.contains(e.target))) return
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault()
        jump(e.key === 'ArrowLeft' ? -1 : 1)
      }
    }
    window.addEventListener('keydown', arrows)
    return () => window.removeEventListener('keydown', arrows)
  })
  useEffect(() => {
    const list = thread.current
    if (list) list.scrollTop = list.scrollHeight
  }, [key, notes.length])
  if (!picture) return <div className="tw-empty">这张图片已不可用<button className="tw-btn" onClick={() => go(pictures[0].image_key!)}>查看其他图片</button></div>
  const send = (action: Action) => {
    if (action !== 'approved' && !body) {
      warn(action === 'changes' ? '请写下需要修改的地方' : '请先填写内容')
      input.current?.focus()
      return
    }
    const request = draft.request || newKey()
    void perform(() => teamWrite(path + '/feedback', {
      image_key: key, action, body, point: draft.point, after_id: notes.at(-1)?.id, client_request_id: request,
    }), () => {
      setDrafts(old => ({ ...old, [key]: {} }))
      warn('')
      highlight('')
      toast.success(action === 'reply' ? '已回复点评人' : '已通知 ' + who(roster, author))
    })
  }
  const number = index + 1
  const tiles = pictures.map(p => ({ key: p.image_key!, url: p.value.url!, state: p.image_state || p.feedback?.at(-1)?.action }))
  const state = picture.image_state
  const name = who(roster, author)
  return <div className="ir-layout" ref={gallery}>
    <div className="ir-gallery">
      <div className="ir-bar">
        <div className="tw-line"><Face member={person(roster, author)} /><b data-i18n-skip>{name}</b>
          <small>{number} / {pictures.length}</small></div>
        <a href={originalImageSrc(picture.value.url!) || picture.value.url} target="_blank" rel="noreferrer" className="tw-link">查看原图<ArrowUpRight size={14} /></a>
      </div>
      <div className="ir-stage">
        {failed === key ? <button className="tw-btn" onClick={() => fail('')}>重新加载图片</button> :
          <div className="ir-photo" style={{ aspectRatio: ratio, width: 'min(100cqw, ' + (100 * ratio) + 'cqh)' }}>
            <img key={key} src={originalImageSrc(picture.value.url!) || picture.value.url} alt={'第 ' + number + ' 张生成图'} draggable={false}
              onLoad={e => { size(e.currentTarget.naturalWidth / e.currentTarget.naturalHeight); ready(key) }} onError={() => fail(key)} />
            {canWrite && loaded === key && <button className="ir-mark" aria-label="在图上标记位置" disabled={busy} onClick={e => {
              const box = e.currentTarget.getBoundingClientRect()
              const clamp = (x: number) => Math.min(1, Math.max(0, x))
              change({ point: e.detail ? { x: clamp((e.clientX - box.left) / box.width), y: clamp((e.clientY - box.top) / box.height) } : { x: .5, y: .5 } })
              input.current?.focus({ preventScroll: true })
            }} />}
            {notes.map((note, i) => note.point && <button className="ir-pin" key={note.id} data-active={focus === note.id}
              style={at(note.point)} aria-label={'定位点评 ' + (i + 1)} onClick={() => {
                highlight(note.id)
                thread.current?.children[i]?.scrollIntoView({ block: 'nearest' })
              }}>{i + 1}</button>)}
            {draft.point && <button className="ir-pin ir-pending" style={at(draft.point)} aria-label="取消标记" onClick={() => change({ point: undefined })}><X size={14} /></button>}
          </div>}
        {pictures.length > 1 && <>
          <button className="ir-prev" aria-label="上一张" disabled={busy || !index} onClick={() => jump(-1)}><ChevronLeft size={19} /></button>
          <button className="ir-next" aria-label="下一张" disabled={busy || number === pictures.length} onClick={() => jump(1)}><ChevronRight size={19} /></button>
        </>}
      </div>
      {pictures.length > 1 && <ImageStrip tiles={tiles} current={key} select={go} />}
      <div className="ir-foot">
        {canWrite && <small><MapPin size={14} />点击图片标记位置</small>}
        <div className="tw-line">{tools(picture)}</div>
      </div>
    </div>
    <section className="ir-side" aria-label="图片点评">
      <div className="ir-bar">
        <h3>图片点评{notes.length > 0 && <small>{notes.length}</small>}</h3>
        {state ? <span className="ir-decision" data-state={state}>{state === 'approved' ? <CheckCircle2 size={14} /> : <RotateCcw size={14} />}{labels[state]}</span>
          : manager && <small><CircleDot size={13} />待审核</small>}
      </div>
      <div className="ir-thread" ref={thread} aria-live="polite">
        {notes.map((n, i) => <article key={n.id} data-active={focus === n.id}>
          <div className="ir-who"><Face member={person(roster, n.actor_id)} /><b data-i18n-skip>{who(roster, n.actor_id)}</b><small>{when(n.created_at)}</small></div>
          <div className="ir-note">
            {n.point && <button className="ir-pin" aria-label={'查看标记 ' + (i + 1)} onClick={() => highlight(focus === n.id ? '' : n.id)}>{i + 1}</button>}
            {(n.action === 'changes' || n.action === 'approved') && <b data-state={n.action}>{n.action === 'changes' ? '要求修改' : '审核通过'}</b>}
            {n.body && <p data-i18n-skip>{n.body}</p>}
          </div>
        </article>)}
        {!notes.length && <div className="ir-empty"><MessageCircle size={23} strokeWidth={1.5} />
          <b>还没有点评</b>{manager && <small>写下意见，或直接通过这张图</small>}</div>}
      </div>
      {canWrite && <div className="ir-compose">
        {draft.point && <button className="tw-link" onClick={() => change({ point: undefined })}><MapPin size={13} />已标记位置<X size={13} /></button>}
        <textarea ref={input} maxLength={2000} aria-label={manager ? '点评内容' : '回复内容'} disabled={busy} value={draft.text || ''}
          placeholder={manager ? '写下点评或修改要求…' : '回复这张图的点评…'}
          onChange={e => change({ text: e.target.value })}
          onKeyDown={e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.nativeEvent.isComposing) send(manager ? 'comment' : 'reply') }} />
        {hint && <small className="ir-warning" role="alert">{hint}</small>}
        <div className="ir-send">
          <small>{manager ? <>通知 <b data-i18n-skip>{name}</b></> : '通知点评人'}</small>
          <button className={'tw-btn tw-small' + (manager ? '' : ' tw-primary')} disabled={busy || !body} onClick={() => send(manager ? 'comment' : 'reply')}>
            <Send size={13} />{manager ? '发送点评' : '回复'}</button>
        </div>
        {manager && <div className="ir-verdict">
          <button className="tw-btn" disabled={busy} onClick={() => send('changes')}><RotateCcw size={15} />要求修改</button>
          <button className="tw-btn tw-primary" disabled={busy || state === 'approved' || loaded !== key || failed === key} onClick={() => send('approved')}><Check size={17} />{state === 'approved' ? '已通过' : '通过'}</button>
        </div>}
        {manager && linked && <small>仅审核当前图片，工作单仍需单独验收。</small>}
      </div>}
    </section>
  </div>
}
