import { imageSrc } from '@/lib/imageUrl'
import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Download, History } from 'lucide-react'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { snapshot, useBoardStore } from '@/stores/board'
import { useT } from '@/stores/locale'
import { readBoardDocument } from '@/lib/boardDocument'
import { Button } from '@/components/ui/button'
import { createProject } from '@/api/projects'
import http from '@/lib/http'
import { toast } from '@/lib/toast'
import { canvasToBlob, normalizeMediaUrl } from '@/lib/media'
import type { ImageElement } from '@/types/board'

interface Version {
  id: string
  label?: string
  created_at: string
}

export function BoardVersions({ recoveryId }: { recoveryId?: string }) {
  const t = useT()
  const navigate = useNavigate()
  const [open, setOpen] = useState(false)
  const [label, setLabel] = useState('')
  const [versions, setVersions] = useState<Version[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [reload, setReload] = useState(0)
  const id = useBoardStore((s) => recoveryId ?? s.canvasId)
  const path = '/canvas/' + id + '/versions'
  useEffect(() => {
    if (!open || !id) return
    let live = true
    setVersions(null)
    http
      .get<Version[], Version[]>(path)
      .then((rows) => {
        if (live) setVersions(rows)
      })
      .catch(() => {
        if (live) {
          setOpen(false)
          toast.error('读取版本失败')
        }
      })
    return () => {
      live = false
    }
  }, [open, id, path, reload])
  const save = async () => {
    if (busy || !id || recoveryId) return
    setBusy(true)
    try {
      const state = useBoardStore.getState()
      await http.post(path, { label: label.trim() || state.projectName || '未命名版本', doc_json: snapshot(state) })
      setLabel('')
      setReload((n) => n + 1)
      toast.success('已保存当前版本')
    } catch {
      toast.error('版本保存失败')
    } finally {
      setBusy(false)
    }
  }
  const copy = async (version: Version) => {
    if (!id || busy) return
    const session = useBoardStore.getState().session
    setBusy(true)
    try {
      const data = await http.get<unknown, { canvas_json: unknown }>(path + '/' + version.id)
      const doc = readBoardDocument(data.canvas_json)
      if (!doc) throw Error('unsupported')
      if (session !== useBoardStore.getState().session) return
      const project = await createProject({ name: (version.label || '画布') + ' · 副本' })
      await http.post('/projects/' + project.id + '/canvas/save', { canvas_json: doc })
      if (session !== useBoardStore.getState().session) return
      setOpen(false)
      navigate('/projects/' + project.id)
    } catch {
      toast.error('无法创建该版本的副本，原画布已保留')
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      {recoveryId ? (
        <Button onClick={() => setOpen(true)}><History />{t('从历史版本恢复')}</Button>
      ) : (
        <button title="版本记录" className="p-1.5" onClick={() => setOpen(true)}>
          <History size={17} />
        </button>
      )}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-[580px]">
          <DialogTitle>版本记录</DialogTitle>
          <DialogDescription>
            {t(recoveryId ? '历史版本会作为副本打开，原项目保持不变。' : '保存当前画布，历史版本可作为新项目打开，保留原作。')}
          </DialogDescription>
          <div className="cape">
            <div className="sheet col">
              {!recoveryId && <>
                <label className="field">
                  版本名称
                  <input
                    placeholder="例如，山野系列 · 初稿"
                    value={label}
                    maxLength={80}
                    onChange={(e) => setLabel(e.target.value)}
                  />
                </label>
                <button className="action primary" disabled={!id || busy} onClick={save}>
                  保存当前版本
                </button>
              </>}
              <div className="version-list max-h-[50dvh] overflow-y-auto">
                {versions === null ? <p>加载中…</p> : !versions.length && <p>{t('暂无历史版本')}</p>}
                {versions?.map((v) => (
                  <div className="setting" key={v.id}>
                    <div className="info">
                      <b>{v.label || '历史版本'}</b>
                      <small>{v.created_at}</small>
                    </div>
                    <button className="action" disabled={busy} onClick={() => void copy(v)}>
                      作为副本打开
                    </button>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  )
}

export function BatchExport({ ids, onClose }: { ids: string[]; onClose: () => void }) {
  const [images] = useState(() =>
    ids.map((id) => useBoardStore.getState().get(id)).filter((x): x is ImageElement => x?.kind === 'image'),
  )
  const [selected, setSelected] = useState(() => {
    const selection = useBoardStore.getState().selectedIds
    const chosen = images.filter((im) => selection.includes(im.id))
    return (chosen.length ? chosen : images).map((im) => im.id)
  })
  const [format, setFormat] = useState('png')
  const [thumb, setThumb] = useState(false)
  const [prefix, setPrefix] = useState(useBoardStore.getState().projectName.slice(0, 40))
  const [busy, setBusy] = useState(false)
  const chosen = images.filter((im) => selected.includes(im.id))
  const safe = prefix.replace(/[\\/:*?"<>|]/g, '_').trim() || 'Artoday'
  const filename = (i: number) => safe + '_' + String(i + 1).padStart(2, '0') + '.' + format
  const download = async () => {
    if (busy || !chosen.length) return
    setBusy(true)
    try {
      const { default: Zip } = await import('jszip')
      const zip = new Zip()
      for (const [i, image] of chosen.entries()) {
        const img = new Image()
        img.crossOrigin = 'anonymous'
        img.src = normalizeMediaUrl(image.url)
        await img.decode()
        const scale = thumb ? Math.min(1, 256 / Math.max(img.naturalWidth, img.naturalHeight)) : 1
        const canvas = document.createElement('canvas')
        canvas.width = Math.max(1, Math.round(img.naturalWidth * scale))
        canvas.height = Math.max(1, Math.round(img.naturalHeight * scale))
        const ctx = canvas.getContext('2d')
        if (!ctx) throw Error('canvas')
        if (format === 'jpg') {
          ctx.fillStyle = '#fff'
          ctx.fillRect(0, 0, canvas.width, canvas.height)
        }
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
        const mime = format === 'jpg' ? 'image/jpeg' : 'image/' + format
        const blob = await canvasToBlob(canvas, mime, 0.95)
        if (blob.type !== mime) throw Error('format')
        zip.file(filename(i), await blob.arrayBuffer())
        canvas.width = 0
      }
      const url = URL.createObjectURL(await zip.generateAsync({ type: 'blob' }))
      const link = document.createElement('a')
      link.href = url
      link.download = safe + '.zip'
      link.click()
      window.setTimeout(() => URL.revokeObjectURL(url), 15000)
      onClose()
    } catch {
      toast.error('未能导出，请检查原图是否可读取或更换图片格式')
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v && !busy) onClose()
      }}
    >
      <DialogContent className="max-h-[90dvh] max-w-[1100px] overflow-auto">
        <DialogTitle>导出作品</DialogTitle>
        <DialogDescription>选择需要下载的图片。视频可在导出菜单中下载原件。</DialogDescription>
        <div className="cape">
          <div className="page export-page">
            <div className="split">
              <div className="col">
                <button
                  className="blue"
                  disabled={busy}
                  onClick={() => setSelected(selected.length === images.length ? [] : images.map((im) => im.id))}
                >
                  全选 / 取消全选
                </button>
                <div className="two">
                  {images.map((im) => (
                    <label key={im.id} className="tile">
                      <div className="cover">
                        <img src={imageSrc(im.url, 128)} alt="" />
                      </div>
                      <div className="info">
                        <input
                          type="checkbox"
                          disabled={busy}
                          checked={selected.includes(im.id)}
                          onChange={(e) =>
                            setSelected(e.target.checked ? [...selected, im.id] : selected.filter((id) => id !== im.id))
                          }
                        />{' '}
                        {im.name || im.label}
                      </div>
                    </label>
                  ))}
                </div>
              </div>
              <div className="sheet col">
                <h2>批量导出</h2>
                <div className="between">
                  已选作品
                  <b>
                    {chosen.length} / {images.length} 张
                  </b>
                </div>
                <label className="field">
                  文件格式
                  <select disabled={busy} value={format} onChange={(e) => setFormat(e.target.value)}>
                    {['png', 'jpg', 'webp'].map((f) => (
                      <option key={f} value={f}>
                        {f.toUpperCase()}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  图片尺寸
                  <select
                    disabled={busy}
                    value={thumb ? 'thumb' : 'original'}
                    onChange={(e) => setThumb(e.target.value === 'thumb')}
                  >
                    <option value="original">原始尺寸</option>
                    <option value="thumb">缩略图 · 最长边 256 px</option>
                  </select>
                </label>
                <label className="field">
                  文件名前缀
                  <input disabled={busy} value={prefix} maxLength={40} onChange={(e) => setPrefix(e.target.value)} />
                </label>
                <div className="hint">命名预览　{filename(0)}</div>
                <button className="action primary" onClick={download} disabled={busy || !chosen.length}>
                  <Download size={16} />
                  {busy ? '正在打包…' : '下载 ' + chosen.length + ' 张作品'}
                </button>
              </div>
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
