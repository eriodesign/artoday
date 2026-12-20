import { useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { ArrowRight, Folder, ImagePlus, Plus } from 'lucide-react'
import { createProject, listFolders } from '@/api/projects'
import { Cover, starters, TileInfo, TrailTitle } from '@/components/market/Trail'
import { DraftInput, DraftTextarea } from '@/components/ui/DraftField'
import { uploadFile } from '@/lib/media'
import { toast } from '@/lib/toast'
import { useAuthStore } from '@/stores/auth'
import { useStudioStore } from '@/stores/studio'
import { useStudioUi } from '@/stores/studioUi'
import { useWorkspaceDirectory } from '@/stores/workspacePrefs'
import '@/styles/creation.css'

const captions = ['封面、场景与商品特写', '多张画面统一人物', '为新品设计首发海报', '换装、换品与图片翻译']

export default function NewCanvas() {
  const [name, setName] = useState('')
  const [text, setText] = useState('')
  const [file, setFile] = useState<File>()
  const [busy, setBusy] = useState(false)
  const navigate = useNavigate()
  const [folder, setFolder] = useState('')
  const [preview, setPreview] = useState('')
  const [dragging, setDragging] = useState(false)
  const user = useAuthStore((s) => s.user?.id)
  const { selected } = useWorkspaceDirectory()
  const folders = useQuery({ queryKey: ['creation-folders', user, selected], queryFn: listFolders, retry: 1 })
  const hasContent = !!(file || text.trim())
  const choose = (image?: File) => {
    if (!image || busy) return
    if (!image.type.startsWith('image/')) return toast.error('请选择图片文件')
    setFile(image)
  }
  useEffect(() => {
    if (!file) {
      setPreview('')
      return
    }
    const url = URL.createObjectURL(file)
    setPreview(url)
    return () => URL.revokeObjectURL(url)
  }, [file])
  const create = async (blank: boolean) => {
    if (busy) return
    setBusy(true)
    try {
      const uploaded = !blank && file ? await uploadFile(file, null, file.name) : null
      const project = await createProject({ name: name.trim() || '未命名画布', folder_id: folder || null })
      if (uploaded)
        useStudioUi.getState().setPendingImport({
          title: '',
          text: '',
          source_url: '',
          images: [
            {
              url: uploaded.url,
              width: uploaded.width || 0,
              height: uploaded.height || 0,
              source_url: '',
            },
          ],
        })
      if (!blank && text.trim())
        useStudioStore.getState().queueLaunch({ draftOnly: true, projectId: project.id, prompt: text, mode: 'agent' })
      navigate('/projects/' + project.id)
    } catch {
      toast.error('创建失败，请检查素材与网络后重试')
      setBusy(false)
    }
  }
  useEffect(() => {
    const paste = (e: ClipboardEvent) => {
      const image = Array.from(e.clipboardData?.files ?? []).find((f) => f.type.startsWith('image/'))
      if (!image || busy) return
      e.preventDefault()
      setFile(image)
    }
    window.addEventListener('paste', paste)
    return () => window.removeEventListener('paste', paste)
  }, [busy])

  return (
    <div className="cape">
      <div className="page creation">
        <TrailTitle title="新建创作" sub="创建空白画布，或带上参考图和创作要求。">
          <Link to="/projects" className="action"><Folder size={16} />我的项目</Link>
        </TrailTitle>
        <fieldset className="creation-form" disabled={busy}>
          <div className="creation-meta">
            <label className="field">
              项目名称
              <DraftInput value={name} onCommit={setName} placeholder="未命名画布" maxLength={100} />
            </label>
            <label className="field">
              保存位置
              <select value={folder} onChange={(e) => setFolder(e.target.value)}>
                <option value="">我的项目</option>
                {folders.data?.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
              </select>
              {folders.isError && <small>文件夹加载失败，可保存到我的项目</small>}
            </label>
          </div>
          <div className="creation-brief">
            <div className="field">
              <div className="between">
                <b>参考图</b>
                {file ? <button type="button" onClick={() => setFile(undefined)}>移除参考图</button> : <small>选填</small>}
              </div>
              <label
                className="creation-drop"
                data-drag={dragging || undefined}
                onDragOver={(e) => { e.preventDefault(); setDragging(true) }}
                onDragLeave={() => setDragging(false)}
                onDrop={(e) => {
                  e.preventDefault()
                  setDragging(false)
                  choose(e.dataTransfer.files[0])
                }}
              >
                {preview ? <>
                  <img src={preview} alt={file?.name} />
                  <span className="replace-reference">更换参考图</span>
                </> : <>
                  <ImagePlus size={24} />
                  <b>点击上传或拖入图片</b>
                  <small>也可以直接粘贴图片</small>
                </>}
                <input aria-label="上传参考图" type="file" accept="image/*" onChange={(e) => {
                  choose(e.target.files?.[0])
                  e.target.value = ''
                }} />
              </label>
            </div>
            <label className="field">
              创作要求
              <DraftTextarea value={text} onCommit={setText} placeholder="描述主体、场景和风格，例如清晨窗边的香水瓶，柔和侧光…" />
            </label>
          </div>
          <div className="creation-actions">
            <small>创作要求会保存为助手草稿，不会自动生成。</small>
            <div className="row">
              {hasContent && <button className="action" onClick={() => void create(true)}>空白画布</button>}
              <button className="action primary" onClick={() => void create(!hasContent)}>
                {busy ? '正在创建…' : hasContent ? <>带入画布<ArrowRight size={16} /></> : <><Plus size={16} />创建空白画布</>}
              </button>
            </div>
          </div>
        </fieldset>
        <div className="between template-heading">
          <h2>从模板开始</h2>
          <Link to="/apps">全部应用<ArrowRight size={15} /></Link>
        </div>
        <div className="creation-templates">
          {starters.map((a, i) => (
            <Link className="tile" key={a.id} to={'/apps/' + a.id}>
              <Cover pic={a.picture} />
              <TileInfo title={a.title} sub={captions[i]} />
            </Link>
          ))}
        </div>
      </div>
    </div>
  )
}
