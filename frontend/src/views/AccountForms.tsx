import { imageSrc } from '@/lib/imageUrl'
import { SettingsHeading } from './Preferences'
import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { Upload } from 'lucide-react'
import type { AuthUser } from '@/api/auth'
import type { BrandPresetValues } from '@/api/brandKits'
import { useAuthStore } from '@/stores/auth'
import { useBrandStore } from '@/stores/brand'
import { uploadFile, normalizeMediaUrl } from '@/lib/media'
import { toast } from '@/lib/toast'
import http from '@/lib/http'
import { initials, TrailLogo } from '@/components/market/Trail'

function PicturePicker({
  title,
  name,
  saved,
  file,
  select,
}: {
  title: string
  name?: string
  saved?: string | null
  file?: File
  select: (file: File) => void
}) {
  const [preview, setPreview] = useState('')
  useEffect(() => {
    if (!file) {
      setPreview('')
      return
    }
    const src = URL.createObjectURL(file)
    setPreview(src)
    return () => URL.revokeObjectURL(src)
  }, [file])
  const picker = (
    <label className="action">
      <Upload size={16} />
      {title}
      <input
        hidden
        type="file"
        accept="image/jpeg,image/png"
        onChange={(e) => {
          const f = e.target.files?.[0]
          if (f) select(f)
          e.target.value = ''
        }}
      />
    </label>
  )
  if (title === '上传标识')
    return (
      <>
        <div className="between">
          <h2>品牌标识</h2>
          {picker}
        </div>
        <div className="box">
          {saved || preview ? (
            <img
              className="max-h-16 max-w-full object-contain"
              src={imageSrc(preview || normalizeMediaUrl(saved!), 256)}
              alt="品牌标识"
            />
          ) : (
            <div className="row">
              <TrailLogo />
            </div>
          )}
        </div>
      </>
    )
  return (
    <div className="between">
      <div className="row gap">
        {preview || saved ? (
          <img className="profile-picture" src={imageSrc(preview || normalizeMediaUrl(saved!), 128)} alt={title} />
        ) : (
          <div className="bigface">{name ? initials(name) : <Upload size={22} />}</div>
        )}
        <div className="info">
          {name && <b>{name}</b>}
          <small>JPG 或 PNG，建议 400 × 400 像素</small>
        </div>
      </div>
      {picker}
    </div>
  )
}

export function ProfileForm({ user }: { user: AuthUser }) {
  const [name, setName] = useState(user.name ?? '')
  const [occupation, setOccupation] = useState(user.occupation ?? '')
  const [bio, setBio] = useState(user.bio ?? '')
  const [file, setFile] = useState<File>()
  const [busy, setBusy] = useState(false)
  const save = async () => {
    if (!name.trim() || busy) return
    setBusy(true)
    try {
      const image = file && (await uploadFile(file, null, file.name))
      const updated = await http.put<unknown, AuthUser>('/auth/me', { name, occupation, bio, avatar_id: image?.id })
      if (useAuthStore.getState().user?.id === user.id) useAuthStore.setState({ user: updated })
      setFile(undefined)
      toast.success('已保存个人资料')
    } catch {
      toast.error('个人资料未保存，请检查输入后重试')
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <SettingsHeading
        title="个人资料"
        section="profile"
        save={save}
        invalid={!name.trim()}
        busy={busy}
        reset={() => {
          setName(user.name ?? '')
          setOccupation(user.occupation ?? '')
          setBio(user.bio ?? '')
          setFile(undefined)
        }}
      />
      <div className="sheet">
        <div className="col">
          <PicturePicker
            title="更换头像"
            name={user.name || user.email}
            saved={user.avatar_url}
            file={file}
            select={setFile}
          />
          <div className="rule" />
          <div className="two">
            <label className="field">
              显示名称
              <input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} />
            </label>
            <label className="field">
              职业
              <select value={occupation} onChange={(e) => setOccupation(e.target.value)}>
                <option value="">选择职业</option>
                {['视觉设计师', '电商运营', '摄影师', '其他'].map((x) => (
                  <option key={x}>{x}</option>
                ))}
              </select>
            </label>
          </div>
          <label className="field">
            个人简介
            <textarea value={bio} onChange={(e) => setBio(e.target.value)} maxLength={500} />
          </label>
          <div className="setting">
            <div className="info">
              <b>邮箱</b>
              <small>{user.email}</small>
            </div>
            <Link className="action" to="/settings/security">
              管理账号
            </Link>
          </div>
        </div>
      </div>
    </>
  )
}

export function BrandForm({ manage }: { manage: () => void }) {
  const presets = useBrandStore((s) => s.presets)
  const [chosen, setChosen] = useState('')
  const preset = presets.find((p) => p.id === chosen) ?? presets.find((p) => p.metadata_json?.is_default) ?? presets[0]
  const [data, setData] = useState<BrandPresetValues>({})
  const [file, setFile] = useState<File>()
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    setData(preset?.metadata_json ?? {})
    setFile(undefined)
  }, [preset])
  const colors = data.colors ?? ['#D3F346', '#1d1e19', '#f6f6f2', '#d35b22']
  const save = async () => {
    if (busy) return
    setBusy(true)
    try {
      const logo = file && (await uploadFile(file, null, file.name))
      const res = await useBrandStore
        .getState()
        .save(preset?.id ?? null, preset?.name || '我的品牌', { ...data, colors, logo: logo?.url ?? data.logo })
      if (res) setChosen(res.id)
    } catch {
      toast.error('上传失败')
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <SettingsHeading
        title="品牌资产"
        section="brand"
        save={save}
        busy={busy}
        reset={() => {
          setData(preset?.metadata_json ?? {})
          setFile(undefined)
        }}
      />
      <div className="sheet">
        <div className="col">
          {!!presets.length && (
            <label className="field">
              当前预设
              <select value={preset.id} onChange={(e) => setChosen(e.target.value)}>
                {presets.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <PicturePicker title="上传标识" saved={data.logo} file={file} select={setFile} />
          <div className="rule" />
          <div className="sect">品牌色板</div>
          <div className="four">
            {colors.map((c, i) => (
              <label key={i} className="col">
                <input
                  type="color"
                  aria-label={'品牌色 ' + (i + 1)}
                  value={c}
                  onChange={(e) => setData({ ...data, colors: colors.map((x, j) => (i === j ? e.target.value : x)) })}
                />
                <small>{c.toUpperCase()}</small>
              </label>
            ))}
          </div>
          <label className="field">
            默认中文字体
            <select value={data.font ?? '系统默认'} onChange={(e) => setData({ ...data, font: e.target.value })}>
              {['系统默认', '苹方', '思源黑体'].map((x) => (
                <option key={x}>{x}</option>
              ))}
            </select>
          </label>
          <label className="field">
            品牌描述
            <textarea value={data.tone ?? ''} onChange={(e) => setData({ ...data, tone: e.target.value })} />
          </label>
          <button className="action" onClick={manage}>
            管理预设
          </button>
        </div>
      </div>
    </>
  )
}
