import { useMemo, useRef, useState, type FormEvent } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Check, Folder, Images, Link2, Loader2, PanelsTopLeft, Upload, X } from 'lucide-react'
import { communityCanvas, publishPost, type CommunityAccess, type CommunityMedia } from '@/api/community'
import { uploadAsset } from '@/api/engine'
import { listProjects } from '@/api/projects'
import { AssetPicker } from '@/components/library/AssetPicker'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { useAuthStore } from '@/stores/auth'
import { useWorkspace } from '@/stores/workspacePrefs'
import { readBoardDocument } from '@/lib/boardDocument'
import { fetchLinkImport } from '@/lib/boardUpload'
import { libraryKind } from '@/lib/libraryMedia'
import { isMediaElement } from '@/types/board'
import { PostMedia } from './PostMedia'

const accessOptions: [CommunityAccess, string][] = [['reference', '仅供参考'], ['free', '免费复刻'], ['paid', '积分复刻']]

export default function PublishPost({ initialProject, management, close, published }: {
  initialProject?: string
  management: boolean
  close: () => void
  published: (id: string) => void
}) {
  const user = useAuthStore(s => s.user?.id)
  const workspace = useWorkspace()
  const [canvas, setCanvas] = useState(!!initialProject)
  const [id, setId] = useState(initialProject ?? '')
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [link, setLink] = useState('')
  const [access, setAccess] = useState<CommunityAccess>('reference')
  const [price, setPrice] = useState('')
  const [consent, setConsent] = useState(false)
  const [media, setMedia] = useState<CommunityMedia[]>([])
  const [imported, setImported] = useState<CommunityMedia[]>([])
  const [selected, setSelected] = useState<string[]>([])
  const [picker, setPicker] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const file = useRef<HTMLInputElement>(null)
  const projects = useQuery({
    queryKey: ['community-projects', user, workspace.id], queryFn: () => listProjects(),
    enabled: canvas, refetchOnMount: 'always',
  })
  const owned = projects.data?.filter(p => p.user_id === user)
  const project = owned?.find(p => p.id === id)
  const board = useQuery({
    queryKey: ['community-canvas', user, project?.id], queryFn: () => communityCanvas(id), enabled: !!project,
    gcTime: 0, retry: false, refetchOnWindowFocus: false, refetchOnReconnect: false,
  })
  const doc = board.data?.canvas_json
  const elements = useMemo(() => doc?.schema === 'creator.board' && doc.version === 1
    ? readBoardDocument(doc)?.elements : undefined, [doc])
  const candidates = useMemo(() => {
    const outputs = new Set(elements?.flatMap(el => el.kind === 'op' ? el.outputIds : []))
    return Array.from(new Map((elements ?? []).filter(isMediaElement).filter(el => !el.hidden)
      .sort((a, b) => Number(outputs.has(b.id)) - Number(outputs.has(a.id)))
      .map(el => [el.url, { url: el.url, type: el.kind, output: outputs.has(el.id) }])).values())
  }, [elements])
  const preview = canvas ? selected : media.map(item => item.url)
  const choices: (CommunityMedia & { output?: boolean })[] = canvas ? candidates : imported
  const postTitle = title.trim() || project?.name.slice(0, 100) || ''
  const remix = canvas && access !== 'reference'
  const ready = postTitle && consent && (preview.length || body.trim() || link.trim()) &&
    (!canvas || (!!project && !!elements?.length && !board.isFetching)) &&
    (access !== 'paid' || (Number.isInteger(+price) && +price >= 1 && +price <= 100000))

  function resetPermission() {
    setConsent(false)
    setAccess('reference')
    setPrice('')
    setError('')
    setSelected([])
  }

  function togglePreview(item: CommunityMedia) {
    setConsent(false)
    if (canvas) {
      setSelected(selected.includes(item.url) ? selected.filter(u => u !== item.url) : [...selected, item.url])
    } else {
      setMedia(preview.includes(item.url) ? media.filter(m => m.url !== item.url) : [...media, item])
    }
  }

  async function upload(files: File[]) {
    if (!files.length || busy) return
    if (files.length + media.length > 9) return setError('最多展示 9 张图片或视频')
    setBusy(true)
    setConsent(false)
    setError('')
    try {
      for (const f of files) {
        const item = await uploadAsset(f)
        if (item.type !== 'image' && item.type !== 'video') throw new Error('请选择图片或视频')
        const { type, url } = item
        setMedia(current => [...current, { type, url }])
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : '上传失败')
    } finally {
      setBusy(false)
    }
  }

  async function importLink() {
    if (busy || !link.trim()) return
    setBusy(true)
    setConsent(false)
    setError('')
    try {
      const result = await fetchLinkImport(link.trim())
      if (!title.trim()) setTitle(result.title.slice(0, 100))
      if (!body.trim()) setBody(result.text.slice(0, 4000))
      const images = result.images.map(({ url }) => ({ type: 'image' as const, url }))
      setImported(images)
      if (!media.length) setMedia(images.slice(0, 1))
    } catch (e) {
      setError(e instanceof Error ? e.message : '导入失败')
    } finally {
      setBusy(false)
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (busy || !ready) return
    setBusy(true)
    setError('')
    try {
      const item = await publishPost({
        title: postTitle, body, link, preview, consent, access, price: access === 'paid' ? +price : 0,
        ...(remix && { project_id: id, revision: board.data?.revision }),
      }, management)
      published(item.id)
    } catch (e) {
      setError(e instanceof Error ? e.message : '发布失败')
      if (remix && (e as { status?: number }).status === 409) {
        setConsent(false)
        setSelected([])
        void board.refetch()
      }
      setBusy(false)
    }
  }

  return <Dialog open onOpenChange={open => { if (!open && !busy) close() }}>
    <DialogContent className="cm-dialog cm-publish">
      <DialogTitle>{management ? '系统采集' : '发布到爆款社区'}</DialogTitle>
      <DialogDescription>所有登录用户都能查看标题、正文、链接和展示素材。</DialogDescription>
      <form onSubmit={submit}>
        <fieldset disabled={busy}>
          <div className="cm-switch">
            <button type="button" aria-pressed={!canvas} onClick={() => { setCanvas(false); setId(''); resetPermission() }}>
              <Images size={16} />采集参考
            </button>
            <button type="button" aria-pressed={canvas} onClick={() => { if (!canvas) { setCanvas(true); resetPermission() } }}>
              <PanelsTopLeft size={16} />Artoday 画布
            </button>
          </div>
          {canvas && <>
            <label>选择我的画布
              <select value={id} onChange={e => { setId(e.target.value); resetPermission() }} data-i18n-skip="">
                <option value="">—</option>
                {owned?.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </label>
            {projects.isError || board.isError ? <button type="button" onClick={() => void (projects.isError ? projects : board).refetch()}>重试</button>
              : projects.isFetching || board.isFetching ? <Loader2 className="animate-spin" size={18} />
              : !owned?.length || (id && !project) ? <small>当前空间没有可发布的自有项目</small>
              : project && !elements?.length ? <small>请使用已保存且结构完整的 Artoday 画布</small> : null}
          </>}
          <div className="cm-link-input">
            <label>来源链接（选填）<input type="url" maxLength={1024} placeholder="https://" value={link}
              onChange={e => { setLink(e.target.value); setImported([]); setConsent(false) }} /></label>
            {!canvas && <Button type="button" variant="outline" onClick={() => void importLink()} disabled={!link.trim() || !!imported.length}>
              <Link2 />从链接导入
            </Button>}
          </div>
          {!canvas && !!link.trim() && <small>导入的图片存入素材库，发布前可挑选展示内容。</small>}
          {!!choices.length && <>
            <div>选择公开展示的素材 <small>{preview.length} / 9</small></div>
            <div className="cm-picks">
              {choices.map((item, i) => {
                const index = preview.indexOf(item.url)
                return <button type="button" key={item.url} aria-pressed={index !== -1} aria-label={String(i + 1)}
                  disabled={index === -1 && preview.length >= 9} onClick={() => togglePreview(item)}>
                  <PostMedia item={item} />
                  {canvas && <span>{item.output ? '输出' : '素材'}</span>}
                  {index !== -1 && <b>{index + 1}</b>}
                </button>
              })}
            </div>
          </>}
          {!canvas && <div className="cm-attachments">
            {media.map(item => <button key={item.url} type="button" aria-label="移除素材"
              onClick={() => togglePreview(item)}>
              <PostMedia item={item} /><X size={17} />
            </button>)}
            {media.length < 9 && <>
              <Button type="button" variant="outline" onClick={() => file.current?.click()}><Upload />上传图片或视频</Button>
              <Button type="button" variant="outline" onClick={() => setPicker(true)}><Folder />素材库</Button>
            </>}
            <input type="file" hidden multiple ref={file} accept="image/jpeg,image/png,image/webp,image/gif,video/mp4,video/webm"
              onChange={e => { void upload(Array.from(e.target.files ?? [])); e.target.value = '' }} />
          </div>}
          <label>作品标题<input maxLength={100} value={title} placeholder={project?.name} data-i18n-skip="" onChange={e => setTitle(e.target.value)} /></label>
          <label>正文与参考要点<textarea maxLength={4000} rows={3} value={body} onChange={e => setBody(e.target.value)} /></label>
          {canvas && <>
            <div className="cm-switch">
              {accessOptions.map(([value, label]) => <button type="button" key={value} aria-pressed={access === value}
                onClick={() => { setAccess(value); setConsent(false) }}>
                {access === value && <Check size={14} />}{label}
              </button>)}
            </div>
            {access === 'paid' && <label>复刻积分<input type="number" min={1} max={100000} step={1} required placeholder="1 – 100000" value={price}
              onChange={e => { setPrice(e.target.value); setConsent(false) }} /></label>}
            {remix && <div className="cm-caution">
              <strong>将共享整张画布</strong> · {elements?.length || 0} 个元素
              <p>包括未展示和隐藏的素材、提示词、连线、所有输入与输出。请先移除敏感内容。</p>
              {access === 'paid' && <p>每位用户只扣一次积分，作者自用免费。积分由平台扣收。</p>}
            </div>}
          </>}
          {!preview.length && !body.trim() && !link.trim() && <small>请至少添加一份展示素材、正文或来源链接。</small>}
          <label className="cm-consent"><input type="checkbox" checked={consent} onChange={e => setConsent(e.target.checked)} />
            {remix ? '我有权发布并授权他人复制整张画布及所含素材。' : '我有权公开分享以上内容。'}
          </label>
          {error && <p role="alert" className="text-hot">{error}</p>}
        </fieldset>
        <footer>
          <Button type="button" variant="ghost" disabled={busy} onClick={close}>取消</Button>
          <Button type="submit" disabled={!ready || busy}>{busy && <Loader2 className="animate-spin" />}{management ? '系统发布' : '发布'}</Button>
        </footer>
      </form>
      <AssetPicker open={picker} onOpenChange={setPicker} max={9 - media.length} allowVideo onPick={items => {
        const next = [...media]
        for (const item of items) if (!next.some(m => m.url === item.url)) {
          next.push({ type: libraryKind(item) === 'video' ? 'video' : 'image', url: item.url })
        }
        setMedia(next)
        setConsent(false)
      }} />
    </DialogContent>
  </Dialog>
}
