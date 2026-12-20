import { imageSrc } from '@/lib/imageUrl'
import http from '@/lib/http'
import { useQuery } from '@tanstack/react-query'
import { downloadProof } from '@/lib/frameProof'
import { Camera, Check, CheckCircle2, Download, FileDown, Layers, MessageSquare, MousePointer2, Plus, ScanSearch, Share2 } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { FrameElement } from '@/types/board'
import { useBoardStore } from '@/stores/board'
import { composeLayers, elementsInFrame } from '@/lib/layers'
import { uploadFile } from '@/lib/media'
import { Button } from '@/components/ui/button'
import { toast } from '@/lib/toast'
import { intlLocaleFor } from '@/i18n'
import { currentLocale } from '@/stores/locale'

const board = useBoardStore.getState
type Version = NonNullable<FrameElement['reviews']>[number]

async function fingerprint(value: unknown) {
  const bytes = new TextEncoder().encode(JSON.stringify(value))
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))).join('-')
}

export function FrameReview({ frame, tools }: { frame: FrameElement; tools: ReactNode }) {
  const [busy, setBusy] = useState(false)
  const [index, setIndex] = useState<number>()
  const [point, setPoint] = useState<{ x: number; y: number }>()
  const [note, setNote] = useState('')
  const versions = frame.reviews ?? []
  const current = index ?? versions.length - 1
  const version = versions[current]
  const noteList = useRef<HTMLDivElement>(null)
  const [changed, setChanged] = useState(false)
  const elements = useBoardStore((s) => s.elements)
  const signature = () => fingerprint([frame.x, frame.y, frame.w, frame.h, frame.fill, elementsInFrame(frame, elements)])
  useEffect(() => {
    if (!version) return
    let active = true
    const timer = setTimeout(() => {
      signature().then((hash) => { if (active) setChanged(hash !== version.signature) }).catch(() => {})
    }, 200)
    return () => { active = false; clearTimeout(timer) }
  }, [version, elements])
  function save(reviews: Version[]) {
    board().updateElement(frame.id, { reviews }, { history: true })
  }
  async function capture() {
    const pid = board().projectId
    setBusy(true)
    try {
      const hash = await signature()
      const { blob } = await composeLayers(elementsInFrame(frame, elements), { clip: frame, background: frame.fill, maxSide: 2048 })
      const asset = await uploadFile(blob, pid, 'review-' + Date.now() + '.png')
      if (board().projectId !== pid || !board().get(frame.id)) return
      save([...versions, { url: asset.url, created: Date.now(), signature: hash, notes: [] }])
      switchVersion(versions.length)
      setShare(false)
    } catch (e: any) { toast.error(e.message || '捕获失败') }
    finally { setBusy(false) }
  }
  const [share, setShare] = useState(false)
  const [highlight, setHighlight] = useState<number>()
  const input = useRef<HTMLTextAreaElement>(null)
  function switchVersion(value: number) {
    setIndex(value)
    setPoint(undefined)
    setNote('')
    setHighlight(undefined)
    setChanged(false)
  }
  function addNote() {
    if (!version || version.approved || !point || !note.trim()) return
    save(versions.map((v) => v === version ? { ...v, notes: [...v.notes, { ...point, text: note.trim() }] } : v))
    setHighlight(version.notes.length)
    setNote('')
    setPoint(undefined)
  }
  return <div className="rd-layout">
    <div className="rd-preview">
      <div className="rd-tools">{tools}</div>
      <div className="rd-stage">
        {version ? <div className="rd-picture">
          <img src={imageSrc(version.url, 1280)} draggable={false} alt={'评审版本 ' + (current + 1)}
            className={version.approved ? '' : 'cursor-crosshair'}
            onClick={(e) => {
              if (version.approved || busy) return
              const box = e.currentTarget.getBoundingClientRect()
              setPoint({ x: (e.clientX - box.left) / box.width, y: (e.clientY - box.top) / box.height })
              setHighlight(undefined)
              setShare(false)
              requestAnimationFrame(() => input.current?.focus())
            }} />
          {version.notes.map((n, i) => <button key={i} className="rd-pin" data-active={highlight === i}
            aria-label={'查看批注 ' + (i + 1)} title={n.text} style={{ left: n.x * 100 + '%', top: n.y * 100 + '%' }}
            onClick={() => {
              setShare(false)
              setHighlight(i)
              requestAnimationFrame(() => noteList.current?.children[i]?.scrollIntoView({ block: 'nearest' }))
            }}>{i + 1}</button>)}
          {point && <span className="rd-pin pointer-events-none" data-active="true"
            style={{ left: point.x * 100 + '%', top: point.y * 100 + '%' }}>{version.notes.length + 1}</span>}
        </div> : <LiveFrame frame={frame} />}
      </div>
      <div className="rd-foot">
        {!version ? <><Layers size={15} />当前画板预览</> : version.approved
          ? <><CheckCircle2 size={15} />此版本已定稿</>
          : <><MousePointer2 size={15} />点击画面标记批注位置</>}
      </div>
    </div>
    <fieldset className="rd-side" disabled={busy}>
      <div className="rd-version">
        <div className="rd-row">
          <strong className="text-[15px]">版本评审</strong>
          <Button variant={version ? 'outline' : 'default'} onClick={capture}>
            <Camera />{busy ? '正在保存…' : '保存快照'}
          </Button>
        </div>
        {version && <>
          <select aria-label="评审版本" value={current} onChange={(e) => switchVersion(Number(e.target.value))}>
            {versions.map((v, i) => <option key={v.created} value={i}>
              V{i + 1}　{new Date(v.created).toLocaleString(intlLocaleFor(currentLocale()), { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}{v.approved ? ' · 已定稿' : ''}
            </option>).reverse()}
          </select>
          {changed && <div role="status" className="rounded-lg bg-amber-500/10 px-3 py-2 text-xs leading-relaxed">
            画板与此版快照不同。保存新快照后可评审最新画面。
          </div>}
        </>}
      </div>
      {!version ? <div className="rd-empty px-6">
        <Camera size={26} /><strong>还没有快照</strong>
        保存当前画板后，就可以标记位置、添加批注和分享评审链接。
      </div> : <>
        <div className="rd-tabs">
          <button aria-pressed={!share} onClick={() => setShare(false)}><MessageSquare size={15} />批注 {version.notes.length}</button>
          <button aria-pressed={share} onClick={() => setShare(true)}><Share2 size={15} />分享与导出</button>
        </div>
        <div className="rd-scroll" hidden={!share}>
          <div className="rd-share">
            <strong>只读评审 · V{current + 1}</strong>
            <ReviewLinks key={version.created} frame={frame.id} created={version.created} />
            <strong className="mt-3">导出文件</strong>
            <Button variant="outline" onClick={() => void downloadProof(frame.name || frame.title, current, version).catch((e) => toast.error(e.message))}>
              <FileDown />导出只读评审（含批注）
            </Button>
            <a href={version.url} download={'review-v' + (current + 1) + '.png'}><Download size={15} />下载 PNG</a>
          </div>
        </div>
        {!share && <>
          <div className="rd-scroll" ref={noteList}>
            {version.notes.map((n, i) => <button key={i} className="rd-note" aria-pressed={highlight === i}
              onClick={() => setHighlight(i)}>
              <span className="rd-pin" data-active={highlight === i}>{i + 1}</span>
              <span className="whitespace-pre-wrap">{n.text}</span>
            </button>)}
            {!version.notes.length && <div className="rd-empty">
              <MessageSquare size={24} strokeWidth={1.5} />{point ? '已标记位置，请填写意见' : '此版本暂无批注'}
            </div>}
          </div>
          {!version.approved && <div className="rd-compose">
            <textarea aria-label="批注意见" ref={input} rows={3} placeholder={point ? '输入批注意见…' : '先点击画面选择位置'} value={note} maxLength={500}
              onChange={(e) => setNote(e.target.value)} />
            <div className="rd-row">
              {point ? <button className="text-xs text-mute" onClick={() => { setPoint(undefined); setNote('') }}>取消标记</button> : <small>{note.length} / 500</small>}
              <Button variant="outline" disabled={!point || !note.trim()} onClick={addNote}><Plus />添加批注</Button>
            </div>
          </div>}
        </>}
        <div className="rd-actions">
          <Button variant="ghost" onClick={async () => {
            try { toast.message(await signature() === version.signature ? '当前画板与快照一致' : '画板内容已变化，请复核') }
            catch { toast.error('核对失败，请重试') }
          }}><ScanSearch />核对源图</Button>
          <Button disabled={version.approved || !!point || !!note.trim()} onClick={() => {
            save(versions.map((v) => v === version ? { ...v, approved: true } : v))
          }}><Check />{version.approved ? '已定稿' : '定稿此版'}</Button>
        </div>
      </>}
    </fieldset>
  </div>
}

function LiveFrame({ frame }: { frame: FrameElement }) {
  const [preview, setPreview] = useState('')
  const [error, setError] = useState('')
  useEffect(() => {
    let active = true
    let url = ''
    composeLayers(elementsInFrame(frame, board().elements), { clip: frame, background: frame.fill, maxSide: 1280 })
      .then(({ blob }) => {
        if (active) setPreview(url = URL.createObjectURL(blob))
      })
      .catch((e) => { if (active) setError(e.message || '预览加载失败') })
    return () => { active = false; if (url) URL.revokeObjectURL(url) }
  }, [frame])
  return preview ? <div className="rd-picture"><img src={preview} alt="当前画板" /></div>
    : <div className="rd-empty"><Layers size={26} />{error || '正在加载预览…'}</div>
}

type Grant = { id: string; frame: string; created: number; ttl: number }

export function useReviewLinks() {
  const pid = useBoardStore((s) => s.projectId)
  const owner = useBoardStore(s => !s.teamRole && !s.loading)
  const path = '/projects/' + pid + '/review-links'
  return useQuery({ queryKey: [path, owner], queryFn: () => http.get<any, Grant[]>(path), enabled: !!pid && owner, retry: false, staleTime: 30000 })
}

export function ReviewLinks({ frame, created }: { frame?: string; created?: number }) {
  const pid = useBoardStore((s) => s.projectId)
  const owner = useBoardStore(s => !s.teamRole && !s.loading)
  const path = '/projects/' + pid + '/review-links'
  const links = useReviewLinks()
  const [latest, setLatest] = useState<{ id: string; url: string }>()
  const [busy, setBusy] = useState(false)
  async function change(id?: string) {
    setBusy(true)
    try {
      if (id) {
        await http.delete(path + '/' + id)
        if (latest?.id === id) setLatest(undefined)
        toast.success('已撤销，链接无法再次打开')
      } else {
        await board().save()
        if (pid !== board().projectId) return
        const grant = await http.post<any, { token: string; id: string }>(path, { canvas: board().canvasId, frame, created })
        const url = location.origin + '/review#' + grant.token
        setLatest({ id: grant.id, url })
        try { await navigator.clipboard.writeText(url); toast.success('已复制只读链接') }
        catch { toast.success('已创建，请手动复制下方链接') }
      }
      await links.refetch()
    } catch (e: any) { toast.error(e.message || '操作失败') }
    finally { setBusy(false) }
  }
  if (!owner) return null
  return <div className="grid min-w-0 gap-2 border-t border-line pt-2">
    {frame && <>
    <p>任何持链接者均可查看此版快照和现有批注。后续修改不会同步，撤销无法收回已下载的副本。</p>
    <Button variant="outline" disabled={busy || !pid} onClick={() => void change()}>创建 7 天只读链接并复制</Button>
    {latest && <input className="min-w-0 rounded border p-2" readOnly aria-label="本次生成的链接，仅显示一次" value={latest.url} onFocus={(e) => e.target.select()} />}
    </>}
    {links.isError && <button onClick={() => void links.refetch()}>链接列表读取失败，点击重试</button>}
    {links.data?.filter((g) => !frame || (g.frame === frame && g.created === created)).map((g) => <div key={g.id} className="flex items-center justify-between">
      <span>{!frame && new Date(g.created).toLocaleString() + ' 快照 · '}链接 · {g.id.slice(-6)}　{new Date(links.dataUpdatedAt + g.ttl * 1000).toLocaleString()} 到期</span>
      <Button size="xs" variant="outline" disabled={busy} onClick={() => void change(g.id)}>撤销</Button>
    </div>)}
  </div>
}
