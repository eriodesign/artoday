import { imageSrc } from '@/lib/imageUrl'
import { fetchLinkImport } from '@/lib/boardUpload'
import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { ArrowRight, Grid3x3, Link2, Loader2, Upload } from 'lucide-react'
import http from '@/lib/http'
import { listProjects, createProject } from '@/api/projects'
import { updateLibraryAsset } from '@/api/library'
import type { Project } from '@/types/project'
import { BookmarkletButton } from '@/components/BookmarkletButton'
import { Button } from '@/components/ui/button'
import { Chip } from '@/components/ui/chip'
import { Input } from '@/components/ui/input'
import {
  AppGrid, CoverActions, CoverHead, CoverPanel, CoverWrap, Crumb, FieldLabel, FormBlock, HistoryList, HistoryRow, PanelHead, PanelTitle, SubmitBar,
} from '@/components/ui/cover'
import { clearImportPayload, readImportPayload } from '@/lib/bookmarklet'
import type { LinkImport } from '@/lib/boardUpload'
import { useStudioUi } from '@/stores/studioUi'
import { cleanError } from '@/lib/brand'
import { showPageSuccess, toast } from '@/lib/toast'
import { cn } from '@/lib/utils'

const MAX = 24

type Tile = { w: number; h: number; failed: boolean }
type Method = 'canvas' | 'library'
const NEW_PROJECT = '__new__'

const selectCls = 'h-[39px] w-full rounded-md border border-field-line bg-field px-2.5 text-[13px] font-medium text-editor-text outline-none focus:border-mark'

/**
 * The bookmarklet sends product image URLs from a signed-in page. Choose images and their destination
 * here. The server validates, upgrades and deduplicates selected URLs. Show setup instructions when no
 * payload is available.
 */
export default function ImportView() {
  const navigate = useNavigate()
  const [link, setLink] = useState('')
  const [direct, setDirect] = useState<LinkImport | null>(null)
  const payload = useMemo(() => direct ? {
    page_url: direct.source_url, title: direct.title, images: direct.images.map(im => im.url),
  } : readImportPayload(), [direct])
  const [title, setTitle] = useState(payload?.title ?? '')
  const [tiles, setTiles] = useState<Record<string, Tile>>({})
  const [picked, setPicked] = useState<string[]>([])
  const [touched, setTouched] = useState(false)
  const [projects, setProjects] = useState<Project[]>([])
  const [projectId, setProjectId] = useState<string>(NEW_PROJECT)
  const [method, setMethod] = useState<Method>('canvas')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!payload) return
    listProjects().then(setProjects).catch(() => {})
  }, [payload])

  // Probe dimensions without a referrer. Select successfully loaded previews with a long edge of at least 300 px, matching the server threshold.
  useEffect(() => {
    if (!payload) return
    let alive = true
    for (const url of payload.images) {
      const img = new Image()
      img.referrerPolicy = 'no-referrer'
      const asset = direct?.images.find((item) => item.url === url)
      img.onload = () => alive && onTile(url, {
        w: asset?.width || img.naturalWidth, h: asset?.height || img.naturalHeight, failed: false,
      })
      img.onerror = () => alive && onTile(url, { w: 0, h: 0, failed: true })
      const preview = imageSrc(url, 480)
      if (preview) img.src = preview
      else onTile(url, { w: 0, h: 0, failed: true })
    }
    return () => { alive = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [payload])

  const onTile = (url: string, t: Tile) => {
    setTiles((m) => ({ ...m, [url]: t }))
    if (!t.failed && Math.max(t.w, t.h) >= 300) {
      setTouched((was) => {
        if (!was) setPicked((p) => (p.includes(url) || p.length >= MAX ? p : [...p, url]))
        return was
      })
    }
  }
  const toggle = (url: string) => {
    setTouched(true)
    setPicked((p) => (p.includes(url) ? p.filter((u) => u !== url) : p.length >= MAX ? (toast.message(`一次最多导入 ${MAX} 张`), p) : [...p, url]))
  }
  const ordered = payload ? payload.images.filter((u) => picked.includes(u)) : []

  const submit = async () => {
    if (!payload || !ordered.length) return
    setBusy(true)
    try {
      const toCanvas = method === 'canvas'
      let pid: string | null = null
      if (toCanvas) pid = projectId === NEW_PROJECT ? (await createProject({ name: (title || '商品导入').slice(0, 40) })).id : projectId
      const res = direct ? { ...direct, title, images:direct.images.filter(im => picked.includes(im.url)) } : await http.post<LinkImport, LinkImport>('/import/images', {
        page_url: payload.page_url, title, text: '', image_urls: ordered, ...(pid ? { project_id: pid } : {}),
      }, { timeout: 90000 })
      clearImportPayload()
      const skipped = ordered.length - res.images.length
      if (skipped > 0) toast.message(`导入了 ${res.images.length} 张，其余 ${skipped} 张太小、重复或下载不了`)
      if (toCanvas && pid) {
        useStudioUi.getState().setPendingImport(res)
        navigate(`/projects/${pid}`)
        return
      }
      // Group library-only imports under the product title.
      const group = (title || '商品导入').trim().slice(0, 60)
      // Each image includes an asset ID that the shared boardUpload type omits.
      const ids = res.images.map((im) => (im as { id?: string | number }).id).filter((x): x is string | number => x != null)
      await Promise.all(ids.map((id) => updateLibraryAsset(String(id), { group })))
      showPageSuccess(`已存进素材库「${group}」`)
      navigate('/assets')
    } catch (err: any) {
      toast.error(cleanError(err?.message) || '导入失败')
    } finally {
      setBusy(false)
    }
  }

  const head = (
    <>
      <Crumb items={[{ label: '工作区', to: '/' }, { label: '从商品页导入' }]} />
      <CoverHead title="从商品页导入" />
    </>
  )

  if (!payload) {
    return (
      <CoverWrap>
        {head}
        <div className="cape"><form className="sheet col" onSubmit={async e => {
          e.preventDefault()
          if (!link.trim() || busy) return
          setBusy(true)
          try {
            const result = await fetchLinkImport(link.trim())
            setTitle(result.title)
            setDirect(result)
          } catch (err: any) { toast.error(cleanError(err?.message) || '解析失败，请使用下方收藏夹工具') }
          finally { setBusy(false) }
        }}>
          <h2>商品链接</h2>
          <label className="field">商品详情页地址<input type="url" required placeholder="https://…" value={link} onChange={e => setLink(e.target.value)}/></label>
          <div className="hint">请仅导入你有权使用的素材。解析时图片会保存到素材库，再选择放入画布的内容。</div>
          <button className="action primary" disabled={busy || !link.trim()}>{busy ? '正在解析…' : '解析链接'}<ArrowRight size={16}/></button>
        </form></div>
        <CoverPanel className="mt-6" data-name="收藏夹导入">
          <PanelHead title="收藏夹导入" />
          <div className="p-4">
            <PanelTitle>安装收藏夹工具</PanelTitle>
            <p className="text-[13px] text-mute">将下面的工具拖到浏览器的书签栏。打开商品页后，点击书签导入商品图。</p>
            <CoverActions>
              <BookmarkletButton variant="primary" label="商品图导入工具" />
            </CoverActions>
            <p className="mt-2.5 text-xs text-faint">书签栏没显示时按 ⌘⇧B（Windows：Ctrl+Shift+B）。</p>
          </div>
          <FormBlock title="导入步骤" data-name="导入步骤">
            <HistoryList>
              <HistoryRow icon={<Link2 />} label="打开商品页" meta="淘宝、天猫、京东或 1688" />
              <HistoryRow icon={<Upload />} label="点击书签" meta="把可用商品图带到这里" />
              <HistoryRow icon={<Grid3x3 />} label="选择图片和项目" meta="确认后放入画布" />
            </HistoryList>
            <p className="text-xs leading-[1.6] text-mute">
              书签只在商品页上读取图片地址和标题，不读取登录信息、不提交任何东西；图片由 Artoday 服务器从平台的公开图片地址下载，缩略图会自动换成原图。
            </p>
          </FormBlock>
        </CoverPanel>
      </CoverWrap>
    )
  }

  let host = ''
  try { host = new URL(payload.page_url).hostname } catch { /* ignore */ }
  const usable = payload.images.filter((u) => !tiles[u]?.failed || picked.includes(u))
  const failedCount = payload.images.filter((u) => tiles[u]?.failed).length

  return (
    <CoverWrap>
      {head}
      <AppGrid variant="narrow">
        <CoverPanel data-name="商品图">
          <PanelHead
            title="商品图"
            right={(
              <>
                <Button variant="ghost" size="xs" onClick={() => { setTouched(true); setPicked(usable.filter((u) => !tiles[u]?.failed).slice(0, MAX)) }}>全选</Button>
                <Button variant="ghost" size="xs" onClick={() => { setTouched(true); setPicked([]) }}>全不选</Button>
                <Chip>已选 {ordered.length} / {usable.length}</Chip>
              </>
            )}
          />
          {payload.images.length === 0 ? (
            <p className="m-4 rounded-md border border-dashed border-line px-4 py-8 text-center text-[13px] text-mute">这个页面上没有找到商品图。回到商品页往下滚动，让主图和详情图加载出来，再点一次书签。</p>
          ) : (
            <div className="grid max-w-[1030px] grid-cols-[repeat(auto-fill,minmax(105px,1fr))] gap-[9px] p-4">
              {payload.images.map((u, i) => {
                const t = tiles[u]
                if (t?.failed && !picked.includes(u)) return null
                const n = ordered.indexOf(u)
                return (
                  <button
                    key={u}
                    type="button"
                    onClick={() => toggle(u)}
                    aria-pressed={n >= 0}
                    className={cn(
                      'relative flex min-w-0 flex-col items-start rounded-md border border-field-line bg-field p-[7px] text-left transition-colors hover:border-mark',
                      n >= 0 ? 'border-mark outline-2 outline-offset-1 outline-mark' : 'opacity-75 hover:opacity-100',
                    )}
                  >
                    <span className="relative mb-1.5 block size-[76px] max-w-full overflow-hidden rounded-[3px] bg-panel">
                      <img src={imageSrc(u, 480)} alt="" loading="lazy" referrerPolicy="no-referrer" draggable={false} className="block size-full object-cover object-[50%_30%]" />
                      {n >= 0 && <span className="mono absolute right-1 top-1 grid size-5 place-items-center rounded-sm bg-lime font-[650] text-lime-ink">{n + 1}</span>}
                    </span>
                    <strong className="block max-w-full truncate text-xs font-bold">图 {i + 1}{t && !t.failed ? <span className="mono ml-1 font-normal text-mute">{t.w}×{t.h}</span> : null}</strong>
                    <span className="block max-w-full truncate text-[10px] text-mute">{!t ? '加载中…' : t.failed ? '无法预览' : n >= 0 ? '已选择' : '未选择'}</span>
                  </button>
                )
              })}
            </div>
          )}
          <p className="border-t border-line px-[13px] py-2.5 text-xs leading-[1.6] text-mute">
            按选中的顺序导入。缩略图会自动换成原图；长边不到 300px 的、重复的会被跳过。一次最多 {MAX} 张{failedCount ? ` · ${failedCount} 张无法预览（多半是防盗链），默认不选` : ''}。
          </p>
        </CoverPanel>

        <CoverPanel data-name="放到哪里">
          <PanelHead title="放到哪里" />
          <FormBlock title={method === 'canvas' ? '目标项目' : '商品分组'} data-name="目标项目">
            {method === 'canvas' && (
              <FieldLabel label="项目">
                <select value={projectId} onChange={(e) => setProjectId(e.target.value)} className={selectCls}>
                  <option value={NEW_PROJECT}>新建项目</option>
                  {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
              </FieldLabel>
            )}
            <FieldLabel label={method === 'canvas' ? '商品标题' : '分组名称'} hint={host ? <a href={payload.page_url} target="_blank" rel="noreferrer" className="mono hover:underline">{host}</a> : undefined}>
              <Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="商品标题" />
            </FieldLabel>
          </FormBlock>
          <FormBlock title="导入方式" data-name="导入方式">
            <FieldLabel label="方式">
              <select value={method} onChange={(e) => setMethod(e.target.value as Method)} className={selectCls}>
                <option value="canvas">放到画布</option>
                <option value="library">只存进素材库</option>
              </select>
            </FieldLabel>
            <p className="text-xs leading-[1.6] text-mute">
              {method === 'canvas'
                ? '图片也会存进素材库；标题作为一张「商品信息」文本卡放在旁边，可以直接 @ 引用。'
                : '按商品标题放进一个商品分组，应用表单、画布里都能从素材库选。'}
              不消耗积分。
            </p>
          </FormBlock>
          <SubmitBar>
            <Button disabled={busy || !ordered.length} onClick={() => void submit()}>
              {busy ? <Loader2 className="animate-spin" /> : <ArrowRight />}
              {busy ? '正在下载原图…' : `确认导入${ordered.length ? ` ${ordered.length} 张` : ''}`}
            </Button>
          </SubmitBar>
        </CoverPanel>
      </AppGrid>
    </CoverWrap>
  )
}
