import { useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { ArrowLeft, Folder, ImagePlus, LoaderCircle, Plus, Sparkles, Upload, UserRound, Zap } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Segmented } from '@/components/ui/segmented'
import { Check } from '@/components/ui/switch'
import { AssetPicker } from '@/components/library/AssetPicker'
import { ModelPicker } from '@/components/studio/ModelPicker'
import { attachTalentAsset, createTalent, generateTalent, updateTalent, uploadTalentAsset, type Talent } from '@/api/talents'
import { useEngineStore } from '@/stores/engine'
import { useTalentStore } from '@/stores/talents'
import { useT } from '@/stores/locale'
import { callPrice } from '@/lib/cost'
import { formatCost } from '@/lib/models'
import { normalizeMediaUrl } from '@/lib/media'
import { showPageSuccess, toast } from '@/lib/toast'
import { cleanError } from '@/lib/brand'
import { TalentProfileFields, newTalentProfile, type TalentProfile } from './TalentProfileFields'
import { TalentPreview, type Portrait } from './TalentPreview'

const MAX_PHOTOS = 12
type Source = Talent['source']

// The server re-encodes every photo. Send a few at a time instead of one after another.
async function eachLimit<T>(items: T[], limit: number, fn: (item: T) => Promise<void>) {
  let next = 0
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) await fn(items[next++])
  }))
}

/** Accept local photos the browser can decode. Unsupported formats may include HEIC. */
async function readable(file: File) {
  if (file.type && !/^(image\/(jpe?g|png|webp|gif|bmp)|application\/octet-stream)$/i.test(file.type)) return false
  const url = URL.createObjectURL(file)
  try {
    const img = new Image()
    img.src = url
    await img.decode()
    return true
  } catch {
    return false
  } finally {
    URL.revokeObjectURL(url)
  }
}

export function CreateTalentPage({ tab, onTabChange, onClose }: {
  tab: Source
  onTabChange: (tab: Source) => void
  onClose: () => void
}) {
  const navigate = useNavigate()
  const t = useT()
  const ai = tab === 'ai'
  const [profiles, setProfiles] = useState(() => ({ ai: newTalentProfile(), real: newTalentProfile() }))
  const { name, notes: brief, attributes, base_hair } = profiles[tab]
  const changeProfile = (profile: TalentProfile) => setProfiles(prev => ({ ...prev, [tab]: profile }))
  const [model, setModel] = useState<string>()
  const models = useEngineStore(s => s.models)
  const cost = callPrice('text', undefined, models) + callPrice('image', model, models, '2K') * 4
  const [consent, setConsent] = useState(false)
  const [photos, setPhotos] = useState<Portrait[]>([])
  const [dragging, setDragging] = useState(false)
  const [picking, setPicking] = useState(false)
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [retries, setRetries] = useState<Partial<Record<Source, { id?: string; error: string }>>>({})
  const retry = retries[tab]
  const fileRef = useRef<HTMLInputElement>(null)
  const nameRef = useRef<HTMLInputElement>(null)
  const full = photos.length >= MAX_PHOTOS
  const uploaded = photos.filter(p => p.uploaded).length

  const addPhotos = async (files: File[]) => {
    if (busy || loading || full) return
    setLoading(true)
    try {
      const fresh = files.filter(file => !photos.some(p => p.file && p.file.name === file.name && p.file.size === file.size && p.file.lastModified === file.lastModified))
      if (fresh.length < files.length) toast.message('已跳过重复照片')
      const room = MAX_PHOTOS - photos.length
      if (fresh.length > room) toast.message('最多上传 12 张照片')
      // Check all chosen photos at once rather than decoding them one after another.
      const ok = await Promise.all(fresh.slice(0, room).map(readable))
      const added = fresh.slice(0, room).filter((_, i) => ok[i])
      if (added.length < ok.length) toast.error('照片无法读取，请使用 JPG、PNG、WebP、GIF 或 BMP')
      setPhotos(prev => [...prev, ...added.map(file => ({ key: `file:${file.name}:${file.size}:${file.lastModified}`, name: file.name, file }))].slice(0, MAX_PHOTOS))
    } finally {
      setLoading(false)
    }
  }

  // Library photos are already on the server. Show their thumbnail now and copy them when the
  // profile is created, instead of downloading every original and uploading it again.
  const pickFromLibrary = (assets: Array<{ id: string; url: string; name?: string }>) => {
    const fresh = assets.map(asset => ({ key: 'asset:' + asset.id, name: asset.name || '素材库照片', url: normalizeMediaUrl(asset.url) }))
      .filter(p => !photos.some(q => q.key === p.key))
    if (fresh.length < assets.length) toast.message('已跳过重复照片')
    setPhotos(prev => [...prev, ...fresh].slice(0, MAX_PHOTOS))
  }

  const submit = async () => {
    if (busy || loading) return
    if (!name.trim()) {
      nameRef.current?.focus()
      return toast.message('给模特起个名字')
    }
    if (!ai && !photos.length) return toast.message('至少上传 1 张模特照片')
    if (!ai && !consent) return toast.message('需要模特同意其肖像由第三方 AI 服务处理')
    setBusy(true)
    let id = retry?.id
    try {
      const body = {
        name: name.trim(), source: tab,
        attributes, notes: brief.trim(), base_hair: base_hair.trim(),
        ...(!ai && { consent: { third_party_ai_processing: consent } }),
      }
      // The profile may already exist if generation or a later photo failed.
      const talent = id ? await updateTalent(id, body) : await createTalent(body)
      id = talent.id
      useTalentStore.getState().upsert(talent)
      if (ai) {
        await generateTalent(talent.id, { kind: 'candidates', brief: brief.trim(), model })
        showPageSuccess('正在生成身份描述和 4 张正面候选，大约 1–2 分钟')
      } else {
        await eachLimit(photos.filter(p => !p.uploaded), 3, async (photo) => {
          if (photo.url) await attachTalentAsset(talent.id, { url: photo.url, view: 'source_photo', status: 'approved' })
          else if (photo.file) await uploadTalentAsset(talent.id, photo.file, 'source_photo')
          setPhotos(prev => prev.map(p => p.key === photo.key ? { ...p, uploaded: true } : p))
        })
        showPageSuccess('已建档，下一步：选一张正面照作为基准，再生成标准视图')
      }
      navigate('/talents/' + talent.id, { replace: true })
    } catch (err) {
      const error = cleanError(err instanceof Error ? err.message : '') || '创建失败'
      setRetries(prev => ({ ...prev, [tab]: { id, error } }))
    } finally {
      setBusy(false)
    }
  }

  return (
    <main className="talent-create">
      <button type="button" className="talent-back" onClick={onClose} disabled={busy}><ArrowLeft size={15} />模特库</button>
      <div className="talent-header">
        <div>
          <h1>新建模特</h1>
          <p>{ai ? '描述人物，生成 4 张正面候选照，选一张作为基准。' : '上传已获授权的照片，建档后选一张正面照作为基准。'}</p>
        </div>
        <Segmented<Source> aria-label="模特类型" value={tab} onChange={onTabChange} className="talent-tabs" options={[
          { value: 'ai', label: 'AI 模特', icon: <Sparkles />, disabled: busy || loading },
          { value: 'real', label: '真人模特', icon: <UserRound />, disabled: busy || loading },
        ]} />
      </div>

      <form onSubmit={event => { event.preventDefault(); void submit() }} aria-busy={busy || loading}>
        <fieldset className="talent-grid" disabled={busy}>
          <div className="talent-fields">
            <TalentProfileFields value={profiles[tab]} onChange={changeProfile} nameRef={nameRef} busy={busy} source={tab} />
            {!ai && <>
              <div>
                <div className="flex items-center justify-between">
                  <span className="talent-label">原始照片</span>
                  <span className="text-xs tabular-nums text-mute">{photos.length} / {MAX_PHOTOS}</span>
                </div>
                <div className="talent-drop" data-dragging={dragging}
                  onDragOver={e => { e.preventDefault(); setDragging(!busy && !loading && !full) }}
                  onDragLeave={e => { if (!(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget))) setDragging(false) }}
                  onDrop={e => { e.preventDefault(); setDragging(false); void addPhotos(Array.from(e.dataTransfer.files)) }}>
                  <label htmlFor="talent-upload">
                    {loading ? <LoaderCircle size={25} className="animate-spin" /> : <ImagePlus size={25} />}
                    <strong>{full ? '最多上传 12 张照片' : '拖放照片到这里'}</strong>
                    <p>建议包含正面、侧面和半身照，无遮挡、光线均匀。</p>
                  </label>
                  <div className="mt-3 flex flex-wrap justify-center gap-2">
                    <Button type="button" disabled={loading || full} variant="outline" onClick={() => fileRef.current?.click()}><Upload />上传照片</Button>
                    <Button type="button" disabled={loading || full} variant="outline" onClick={() => setPicking(true)}><Folder />素材库</Button>
                  </div>
                  <input id="talent-upload" ref={fileRef} disabled={loading || full} type="file" accept="image/jpeg,image/png,image/webp,image/gif,image/bmp" multiple hidden
                    onChange={e => { void addPhotos(Array.from(e.target.files ?? [])); e.target.value = '' }} />
                </div>
              </div>
              <div>
                <span className="talent-label">肖像授权</span>
                <Check label="我已获得模特的肖像授权，并确认其同意由第三方 AI 服务处理照片"
                  description="生成图会经过模型服务商，生成结果在服务商处有公开链接" checked={consent} onChange={setConsent} />
              </div>
            </>}
          </div>

          <TalentPreview loading={loading} key={ai || !photos.length ? 'example' : 'original'} photos={ai ? [] : photos}
            onRemove={key => setPhotos(prev => prev.filter(p => p.key !== key))} />

          <div className="talent-submit">
            {!busy && retry && <div className="talent-error" role="alert">
              <span>{retry.error}</span>
              {retry.id && <Link to={'/talents/' + retry.id}>查看已建档案</Link>}
            </div>}
            {ai ? <>
              <ModelPicker modalities={['image']} value={model ? [model] : []} onChange={codes => setModel(codes[0])}
                fieldLabel={t('生成模型')} autoLabel={t('默认模型')} side="top" resolution="2K" />
              <div className="talent-cost">
                <span><Zap size={13} />≈ {formatCost(cost)}</span>
                <span>1–2 分钟</span>
              </div>
            </> : <p aria-live="polite">{busy || uploaded > 0 ? <>{t('已上传')} {uploaded} / {photos.length}</> : '建档后可生成标准视图'}</p>}
            <Button type="submit" size="lg" disabled={busy || loading || attributes.age === ''}>
              {busy ? <LoaderCircle className="animate-spin" /> : ai ? <Sparkles /> : <Plus />}
              {busy ? '正在创建…' : retry ? '重试' : ai ? '生成正面候选' : '建立档案'}
            </Button>
          </div>
        </fieldset>
      </form>
      <AssetPicker open={picking} max={MAX_PHOTOS - photos.length} onOpenChange={setPicking} label="原始照片" onPick={pickFromLibrary} />
    </main>
  )
}
